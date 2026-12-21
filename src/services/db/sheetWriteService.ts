/**
 * src/services/db/sheetWriteService.ts
 *
 * THE ONLY PLACE `line_items` IS WRITTEN.
 *
 * ---------------------------------------------------------------------------
 * What this replaces
 * ---------------------------------------------------------------------------
 *
 * Eight code paths used to write `line_items` directly — five in
 * `lineItemService` and four Lumen capabilities — while the intake form was
 * rebuilt from `projects.intake_snapshot`, which none of them touched. The
 * result was the bug the customer asked about on the Sept 17 call: change
 * material $8 → $9 on the quote, reopen the form, it shows $8, save, and the
 * $9 is silently gone. Worse, the rebuild was a DELETE of every line followed
 * by an INSERT, so every line item got a new id on every save, orphaning any
 * pending Lumen op, audit row or approval that referenced one.
 *
 * Now there is one direction: an edit anywhere becomes an operation on the
 * sheet, the sheet is saved, and the line items are recomputed from it.
 *
 * ---------------------------------------------------------------------------
 * The write order, and why it is that order
 * ---------------------------------------------------------------------------
 *
 *   1. ensureSheetIdentity — every line has a `sheet_row_id` to match on
 *   2. apply the ops to the snapshot           (pure, in memory)
 *   3. WRITE THE SNAPSHOT, sheet_revision N → N+1, ONLY IF it is still N
 *   4. project: UPSERT line_items by sheet_row_id
 *   5. recompute totals, projected_revision = sheet_revision
 *   6. one audit change-set for the whole call
 *
 * Step 3 before step 4 is the whole recovery story. Neon's HTTP driver has no
 * interactive transactions (`db.batch` exists, `db.transaction` does not), so
 * a crash mid-write is possible and cannot be rolled back. Saving the sheet
 * first means the worst case is `projected_revision < sheet_revision` — line
 * items that lag a sheet that is correct — which `ensureSheetIdentity` spots
 * and repairs on the next access. Because `projectLineItems` is pure, redoing
 * it is always safe. The other order would lose the edit entirely.
 *
 * ---------------------------------------------------------------------------
 * Why step 3 is a compare-and-swap
 * ---------------------------------------------------------------------------
 *
 * It used to be `WHERE id = $id` with no revision check, so two overlapping
 * writes both read N and both wrote N+1 — and the second silently threw the
 * first away. That covers a quote save racing a Lumen approval, two users,
 * two tabs, and the window between the form's `baseRevision` check and its
 * own write.
 *
 * The swap is `WHERE id = $id AND sheet_revision = $N`, so exactly one of two
 * racing writers wins. The loser's recovery depends on what it was doing:
 *
 *  - **Op-based** (a quote edit, a Lumen approval): reload the sheet and
 *    re-apply the SAME ops to it, up to `MAX_WRITE_ATTEMPTS` times. Ops are
 *    field-level, so re-applying them to newer state is correct — that is the
 *    whole reason edits are described as operations rather than as a sheet.
 *  - **Whole-sheet replace** (the intake form): there is nothing to re-apply
 *    the change to, because the change IS the sheet. Refuse it as
 *    `SheetChangedError`, exactly as a stale `baseRevision` is refused.
 *
 * Only the caller that won the swap projects, recomputes and writes the audit
 * row — a loser that carried on would project a sheet it never stored.
 */

import { createServerFn } from "@tanstack/react-start";
import { type AuditDraft, sheetChangeEntries } from "@/lib/auditEntries";
import { normalizeSalesTaxPct } from "@/lib/pricing";
import { markSheetChanged } from "@/lib/sheetConflict";
import { diffSheets } from "@/lib/sheetDiff";
import {
  dropRawForNumericOps,
  normalizeSheetExpressions,
  type SheetEvent,
  sheetEvents,
} from "@/lib/sheetExpressions";
import {
  additionalRowId,
  applySheetOps,
  countsAsFixture,
  budgetRowId,
  parseSheetRowId,
  projectLineItems,
  type ProjectedLineItem,
  restoredRowId,
  type SheetOp,
  SheetOpError,
  sheetTaxErrors,
} from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";
import type { SheetRowIdentity } from "@/services/db/projectIntakeService";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Who made the change, for the audit trail.
 *
 * `"system"` is the app itself acting without being asked — reconciliation on
 * first access, and the repair that restores a line reconciliation removed
 * before it was fixed. Attributing either to whoever happened to open the page
 * would put their name on a change they never made.
 */
export type SheetWriteSource = "manual" | "lumen" | "form" | "system";

/**
 * How many times an op-based write re-reads and re-applies before giving up.
 *
 * Three, because each attempt only loses to a write that landed in the
 * milliseconds between one read and one update — losing three in a row means
 * the project is under genuinely continuous edit, and an unbounded retry
 * would hold the request open rather than say so.
 */
const MAX_WRITE_ATTEMPTS = 3;

export type ApplySheetOpsInput = {
  projectId: number;
  ops: SheetOp[];
  source: SheetWriteSource;
  /**
   * The revision the caller's sheet was loaded at.
   *
   * Only the intake form sends this, because only the form edits the whole
   * sheet offline and can therefore be working from a stale copy. A quote-side
   * or Lumen edit is a targeted operation against whatever the sheet says now,
   * so it does not need — and must not have — a version guard.
   */
  baseRevision?: number | null;
  /**
   * Replaces the whole sheet rather than applying ops. Used by the form save.
   *
   * A replace cannot be retried against a sheet that moved underneath it —
   * the change IS the sheet — so a lost compare-and-swap raises
   * `SheetChangedError` instead.
   */
  replaceSheet?: DraftPayload | null;
  /**
   * Shown in the audit row.
   *
   * Resolved on the SERVER from the caller's session by whichever entry point
   * checked permission. Never passed through from a request body.
   */
  userName?: string | null;
  /** One line describing the change, for the audit row. */
  description?: string | null;
  /**
   * The chat instruction behind the change, recorded against every entry.
   *
   * Lumen only. It is what the history panel prints as the group's heading,
   * so an approved proposal reads as the sentence the estimator typed rather
   * than as "Manual edit".
   */
  instruction?: string | null;
  /**
   * Groups these entries with ones written elsewhere in the same action.
   *
   * Omitted, one is generated. Supplied by `applyAllProposals`, whose
   * capability-level entries and this sheet write are two halves of a single
   * approval and must read as one group.
   */
  changeSetId?: string | null;
  /**
   * Whether to write one entry per changed field (the default) or a single
   * summary row.
   *
   * `false` for the Lumen path only, which already records each approved op
   * with its own before-and-after as the capability applies it. Writing both
   * would log every change twice, which is worse than logging it vaguely.
   */
  detailedAudit?: boolean;
  /**
   * Who/what made the change, for the append-only change history. Resolved
   * on the SERVER (session for people; job/import id for systems). Absent =
   * attributed to the write source (system / Lumen), never to a person.
   */
  actor?: SheetActor | null;
  /**
   * Idempotency key: a retried request with the same id is applied once and
   * logs its history once.
   */
  requestId?: string | null;
};

export type SheetActor = {
  kind: "user" | "system" | "ai" | "import" | "rebuild";
  id: string | null;
  name: string | null;
  email: string | null;
  sourceRef?: string | null;
};

function defaultActor(input: ApplySheetOpsInput): SheetActor {
  if (input.actor) return input.actor;
  if (input.source === "lumen")
    return { kind: "ai", id: "lumen", name: "Lumen (AI)", email: null };
  return {
    kind: "system",
    id: `system:${input.source}`,
    name: null,
    email: null,
    sourceRef: input.description?.slice(0, 200) ?? input.source,
  };
}

export const sheetScopeKey = (projectId: number) =>
  `sheet:project:${projectId}`;

export type ApplySheetOpsResult = {
  addedRowIds: string[];
  projectId: number;
  quoteId: number;
  sheetRevision: number;
  /** Line items after the projection, so a caller can avoid a re-read. */
  lineItemCount: number;
  /** A retried request that was already applied (nothing written again). */
  duplicate?: boolean;
};

/**
 * A timestamp as a person would say it.
 *
 * The raw ISO string is unreadable in a sentence, and this message is the one
 * the estimator uses to decide whether to reload or to go and ask a
 * colleague what they changed.
 */
function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    day: "numeric",
    month: "short",
  });
}

/**
 * Raised when the sheet moved under a form that was open.
 *
 * Carries who changed it and when, because "someone changed this" with no
 * name is not actionable — the estimator needs to know whether to reload or
 * to go and talk to a colleague.
 */
export class SheetChangedError extends Error {
  readonly code = "SHEET_CHANGED" as const;
  readonly changedBy: string | null;
  readonly changedAt: string | null;
  readonly currentRevision: number;
  readonly baseRevision: number;

  constructor(input: {
    changedBy: string | null;
    changedAt: string | null;
    currentRevision: number;
    baseRevision: number;
  }) {
    super(
      markSheetChanged(
        input.changedBy
          ? `Changed on the quote by ${input.changedBy}${
              input.changedAt ? ` at ${formatWhen(input.changedAt)}` : ""
            } since you opened this form.`
          : "This project changed on the quote since you opened this form.",
      ),
    );
    this.name = "SheetChangedError";
    this.changedBy = input.changedBy;
    this.changedAt = input.changedAt;
    this.currentRevision = input.currentRevision;
    this.baseRevision = input.baseRevision;
  }
}

/** The shape a client receives when a save is refused as stale. */
export type SheetChangedPayload = {
  code: "SHEET_CHANGED";
  message: string;
  changedBy: string | null;
  changedAt: string | null;
  currentRevision: number;
};

export function isSheetChangedPayload(
  value: unknown,
): value is SheetChangedPayload {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { code?: unknown }).code === "SHEET_CHANGED"
  );
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

type LoadedProject = {
  project: Record<string, unknown> & {
    id: number;
    sheetRevision: number;
    projectedRevision: number;
    intakeSnapshot: string | null;
    intakeSnapshotVersion: number | null;
    materialSupplyMode: string | null;
    additionalItems: string;
  };
  quoteId: number;
};

async function loadProjectAndQuote(projectId: number): Promise<LoadedProject> {
  const { getDb } = await import("@/server/dbHandle");
  const { projects, quotes } = await import("@/server/db/schema");
  const { eq, asc } = await import("drizzle-orm");
  const db = await getDb();

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error(`Project ${projectId} not found`);

  const [quote] = await db
    .select({ id: quotes.id })
    .from(quotes)
    .where(eq(quotes.projectId, projectId))
    .orderBy(asc(quotes.id))
    .limit(1);
  if (!quote) throw new Error(`Project ${projectId} has no quote`);

  return {
    project: project as LoadedProject["project"],
    quoteId: quote.id,
  };
}

/**
 * The stored sheet, with its columns brought up to the current model.
 *
 * Returns null when the project has no snapshot at all — a project created
 * before snapshots existed, which `ensureSheetIdentity` rebuilds from its
 * line items instead.
 */
async function readSheet(
  project: LoadedProject["project"],
): Promise<DraftPayload | null> {
  if (!project.intakeSnapshot) return null;
  const { ensureSeededColumns } = await import("@/lib/sheetColumns");
  try {
    const parsed = JSON.parse(project.intakeSnapshot) as DraftPayload;
    return {
      ...parsed,
      columns: ensureSeededColumns(
        parsed.columns,
        project.intakeSnapshotVersion ?? 1,
      ) as DraftPayload["columns"],
      rows: parsed.rows ?? [],
      additionalItems: parsed.additionalItems ?? [],
      attachedFiles: [],
    };
  } catch {
    return null;
  }
}

/** Read-only: the current costing sheet and its revision (for previews). */
export async function readProjectSheet(
  projectId: number,
): Promise<{ sheet: DraftPayload; revision: number }> {
  const { project } = await loadProjectAndQuote(projectId);
  const sheet = await readSheet(project);
  if (!sheet) throw new Error("This project has no costing sheet yet.");
  return { sheet, revision: project.sheetRevision };
}

// ---------------------------------------------------------------------------
// The projection
// ---------------------------------------------------------------------------

type ExistingRow = {
  id: number;
  sheetRowId: string | null;
  equipmentBreakdown: string | null;
};

/**
 * Writes the line items this sheet projects to, keeping ids stable.
 *
 * UPSERT by `sheet_row_id`: a row that still exists is UPDATED in place, a new
 * one is inserted, and one whose sheet row has gone is deleted. This is the
 * part that stops every line item being renumbered on every save.
 *
 * Returns the number of rows the quote now has, and whether anything actually
 * changed — the latter is what lets a repeat projection be a no-op instead of
 * a pointless round of writes.
 */
async function projectToLineItems(
  quoteId: number,
  sheet: DraftPayload,
): Promise<{
  count: number;
  wrote: boolean;
  /**
   * Sheet row id → the line item it writes to, as it stood BEFORE this
   * projection. Used only to point an audit entry at the line it is about; a
   * row created by this same save has no id here, which is correct and costs
   * nothing — the entry still records what changed.
   */
  rowIds: Map<string, number>;
}> {
  const { getDb } = await import("@/server/dbHandle");
  const { lineItems } = await import("@/server/db/schema");
  const { eq, inArray, asc } = await import("drizzle-orm");
  const db = await getDb();

  const projected = projectLineItems(sheet);
  const existing: ExistingRow[] = await db
    .select({
      id: lineItems.id,
      sheetRowId: lineItems.sheetRowId,
      equipmentBreakdown: lineItems.equipmentBreakdown,
    })
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId))
    .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

  const byRowId = new Map<string, ExistingRow>();
  for (const row of existing) {
    if (row.sheetRowId && !byRowId.has(row.sheetRowId)) {
      byRowId.set(row.sheetRowId, row);
    }
  }

  const keptIds = new Set<number>();
  const updates: { id: number; values: Record<string, unknown> }[] = [];
  const inserts: Record<string, unknown>[] = [];

  for (const row of projected) {
    const match = byRowId.get(row.sheetRowId);
    const values = toColumnValues(row);
    if (match) {
      keptIds.add(match.id);
      // `equipmentBreakdown` is not part of the sheet — it is an itemised
      // cost list that only ever lived on the line item. Carrying it forward
      // rather than overwriting it is what stops a form save wiping a lift
      // rental's breakdown, which is what the old delete-and-reinsert did.
      updates.push({ id: match.id, values });
    } else {
      inserts.push({ quoteId, ...values });
    }
  }

  const removedIds = existing
    .filter((row) => !keptIds.has(row.id))
    .map((row) => row.id);

  let wrote = false;

  // Only write a row whose values actually differ, so re-projecting an
  // unchanged sheet costs reads and nothing else.
  const changedUpdates = await filterChangedUpdates(quoteId, updates);
  if (changedUpdates.length > 0) {
    wrote = true;
    await Promise.all(
      changedUpdates.map(({ id, values }) =>
        db
          .update(lineItems)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(lineItems.id, id)),
      ),
    );
  }
  if (inserts.length > 0) {
    wrote = true;
    await db.insert(lineItems).values(inserts as never);
  }
  if (removedIds.length > 0) {
    wrote = true;
    await db.delete(lineItems).where(inArray(lineItems.id, removedIds));
  }

  return {
    count: projected.length,
    wrote,
    rowIds: new Map([...byRowId].map(([rowId, row]) => [rowId, row.id])),
  };
}

/** The `line_items` columns a projected row sets. */
function toColumnValues(row: ProjectedLineItem): Record<string, unknown> {
  return {
    sheetRowId: row.sheetRowId,
    kind: row.kind,
    sortOrder: row.sortOrder,
    description: row.description,
    ledRetrofit: row.ledRetrofit,
    qty: row.qty,
    unit: row.unit,
    laborCostPer: row.laborCostPer,
    materialCostPer: row.materialCostPer,
    recyclingCostPer: row.recyclingCostPer,
    wattsBefore: row.wattsBefore,
    wattsAfter: row.wattsAfter,
    laborMinutesPerFixture: row.laborMinutesPerFixture,
    miscCostPer: row.miscCostPer,
    materialMarkupPct: row.materialMarkupPct,
    incentivePerFixture: row.incentivePerFixture,
    unitPrice: row.unitPrice,
    unitPriceOverride: row.unitPriceOverride,
    taxChoice: row.taxChoice,
    taxRatePct: row.taxRatePct,
    customFields: row.customFields,
    notes: row.notes,
    csi: row.csi ?? null,
    dwg: row.dwg ?? null,
    details: row.details ?? null,
    calcText: row.calcText ?? null,
    unitHours: row.unitHours ?? null,
    rateSource: row.rateSource ?? null,
    rateStatus: row.rateStatus ?? null,
    tab: row.tab ?? null,
    sectionPath: row.sectionPath ?? null,
  };
}

/**
 * Drops updates that would write the values a row already has.
 *
 * Without this, "project the same sheet twice" performs a full round of
 * UPDATEs the second time — harmless to the data, but it bumps `updated_at`
 * on every line and makes the recovery re-projection look like a real edit in
 * anything watching timestamps.
 */
async function filterChangedUpdates(
  quoteId: number,
  updates: { id: number; values: Record<string, unknown> }[],
): Promise<{ id: number; values: Record<string, unknown> }[]> {
  if (updates.length === 0) return [];
  const { getDb } = await import("@/server/dbHandle");
  const { lineItems } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();

  const current = await db
    .select()
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId));
  const byId = new Map(current.map((row) => [row.id, row]));

  return updates.filter(({ id, values }) => {
    const row = byId.get(id) as Record<string, unknown> | undefined;
    if (!row) return true;
    return Object.entries(values).some(([key, value]) => {
      const existing = row[key];
      if (existing == null && value == null) return false;
      if (existing == null || value == null) return true;
      // Numerics come back as strings; compare numerically so "8.00" and
      // "8.0000" are not treated as a change on every single projection.
      const a = Number(existing);
      const b = Number(value);
      if (Number.isFinite(a) && Number.isFinite(b)) return a !== b;
      return String(existing) !== String(value);
    });
  });
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

/**
 * Recomputes and persists the quote's totals from whatever rows it now has.
 *
 * The project is looked up here rather than passed in by each of the three
 * callers. One extra read, in exchange for the guarantee that these STORED
 * totals are priced at the same rates as every screen — a project's own
 * energy rate applied on the quote page but not here would leave the
 * dashboard quoting a different number for the same job.
 */
async function recomputeTotals(quoteId: number, model: "turnkey" | "labor") {
  const { getDb } = await import("@/server/dbHandle");
  const { quotes, projects, lineItems, pricingSettings } = await import(
    "@/server/db/schema"
  );
  const { eq, asc } = await import("drizzle-orm");
  const { computeQuote, effectivePricingSettings } = await import(
    "@/lib/pricing"
  );
  const db = await getDb();

  const items = await db
    .select()
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId))
    .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));
  const [settingsRow] = await db.select().from(pricingSettings).limit(1);
  const [project] = await db
    .select({
      energyRatePerKwh: projects.energyRatePerKwh,
      annualOperatingHours: projects.annualOperatingHours,
      incentivePerWatt: projects.incentivePerWatt,
      // The stored `grand_total` is tax-inclusive, so the recompute has to
      // see the rate or every sheet write would quietly strip the tax back
      // out of it.
      salesTaxPct: projects.salesTaxPct,
      taxMode: projects.taxMode,
    })
    .from(projects)
    .innerJoin(quotes, eq(quotes.projectId, projects.id))
    .where(eq(quotes.id, quoteId))
    .limit(1);
  const summary = computeQuote(
    items,
    effectivePricingSettings(settingsRow, project),
    model,
  );

  await db
    .update(quotes)
    .set({
      materialTotal: summary.materials.toFixed(2),
      laborTotal: summary.labor.toFixed(2),
      recyclingTotal: summary.recycling.toFixed(2),
      equipmentTotal: summary.equipment.toFixed(2),
      grandTotal: summary.net.toFixed(2),
      updatedAt: new Date(),
    })
    .where(eq(quotes.id, quoteId));
}

/**
 * A sales-tax rate on its way into `projects.sales_tax_pct`.
 *
 * Validated by the pricing engine's own rule, not a second one written here:
 * out of range, non-numeric and blank all become null, which is "no sales
 * tax". A rate the engine would refuse to apply must not be a rate the
 * column is allowed to hold, or the saved quote and the live form would
 * disagree about whether there is tax at all.
 */
function salesTaxColumn(v: unknown): string | null {
  const pct = normalizeSalesTaxPct(v as string | number | null | undefined);
  return pct == null ? null : pct.toFixed(4);
}

/** The project columns the sheet owns, so a sheet write keeps them in step. */
async function projectColumnsFromSheet(sheet: DraftPayload) {
  const fixtureCount = (sheet.rows ?? []).reduce(
    (sum, row) =>
      sum +
      (countsAsFixture({ kind: row.itemKind ?? "fixture", unit: row.unit })
        ? Number(row.qty) || 0
        : 0),
    0,
  );
  const laborRate = Number(sheet.internalLaborRate) || 0;
  const money = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0
      ? (Math.round(n * 100) / 100).toFixed(2)
      : null;
  };
  /**
   * A per-project rate override, or null for "use the workspace default".
   *
   * Deliberately NOT `money()`: that treats a blank as absent, which is right
   * for a budget, and treats 0 as a value, which is also right for a budget.
   * Here a blank and a 0 are genuinely different answers — no rate set versus
   * a rate of zero — so the null check comes first and 0 survives.
   */
  const rate = (v: unknown, decimals: number) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n.toFixed(decimals) : null;
  };
  const hours = (v: unknown) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };
  return {
    name: sheet.projectName?.trim() || sheet.customer,
    customer: sheet.customer,
    address: sheet.address,
    buildingUnit: sheet.buildingUnit?.trim() || null,
    city: sheet.city,
    state: sheet.state,
    postalCode: sheet.postalCode?.trim() || null,
    country: sheet.country?.trim() || null,
    model: (sheet.materialMode === "labor_only" ? "labor" : "turnkey") as
      | "labor"
      | "turnkey",
    fixtureCount,
    notes: sheet.note ?? null,
    internalLaborRate: laborRate > 0 ? laborRate.toFixed(2) : null,
    ...(sheet.estimateMarkups !== undefined
      ? { estimateMarkups: sheet.estimateMarkups || "[]" }
      : {}),
    materialSupplyMode: sheet.materialMode,
    incentivesEnabled: Boolean(sheet.incentivesEnabled),
    incentiveAmount: sheet.incentivesEnabled
      ? money(sheet.incentiveAmount)
      : null,
    incentiveProgramName: sheet.incentivesEnabled
      ? sheet.incentiveProgramName || null
      : null,
    /**
     * This project's own rates. Written even when incentives are switched
     * off: the energy rate and operating hours drive the savings figures,
     * which a labor-only or no-incentive job still shows.
     */
    energyRatePerKwh: rate(sheet.energyRatePerKwh, 5),
    annualOperatingHours: hours(sheet.annualOperatingHours),
    incentivePerWatt: rate(sheet.incentivePerWatt, 4),
    /**
     * Sales tax, as a percentage. `rate()` for the same reason: blank is no
     * tax and 0 is no tax, but only a blank may be written as null — and
     * neither may be turned into "the field was not sent".
     */
    salesTaxPct: salesTaxColumn(sheet.salesTaxPct),
    /** Absent (legacy sheet) = "project": an old sheet's totals never move on save. */
    taxMode: (sheet.taxMode === "item" ? "item" : "project") as
      | "project"
      | "item",
    equipmentBudget: money(sheet.equipmentBudget),
    equipmentBudgetNotes: sheet.equipmentBudgetNotes ?? null,
    dumpsterBudget: money(sheet.dumpsterBudget),
    dumpsterBudgetNotes: sheet.dumpsterBudgetNotes ?? null,
    sampleBudget: money(sheet.sampleBudget),
    sampleBudgetNotes: sheet.sampleBudgetNotes ?? null,
    miscCostsBudget: money(sheet.miscCostsBudget),
    miscCostsNotes: sheet.miscCostsNotes ?? null,
    /**
     * The id goes in the JSON too.
     *
     * Without it, anything rebuilding the sheet from these columns had to
     * invent `item-stored-<index>` ids — which no line's `sheet_row_id`
     * (`additional:<id>`) matches, so the rebuilt row and the line item it
     * came from were strangers, and the projection would delete and reinsert
     * it.
     */
    additionalItems: JSON.stringify(
      (sheet.additionalItems ?? []).map((item) => ({
        id: item.id,
        label: item.label,
        amount: item.amount,
        notes: item.notes || null,
      })),
    ),
  };
}

// ---------------------------------------------------------------------------
// ensureSheetIdentity
// ---------------------------------------------------------------------------

export type EnsureSheetIdentityResult = {
  /** True when the sheet was rebuilt from the quote because the two diverged. */
  reconciled: boolean;
  sheetRevision: number;
};

/**
 * Brings a project up to the sheet-owns-pricing model, idempotently.
 *
 * Runs at the top of `getProjectIntake` and of every sheet write, so it must
 * be cheap once a project is done — the common case is two cheap reads and no
 * writes at all.
 *
 * Four states:
 *
 *  - **Already consistent** — every line has a `sheet_row_id` and
 *    `projected_revision == sheet_revision`. Nothing to do.
 *  - **Torn write** — `projected_revision < sheet_revision`. The snapshot is
 *    right and the line items lag it, so re-project. Safe to repeat.
 *  - **Legacy, no snapshot** — rebuild the sheet from the line items with
 *    `reconstructSnapshot` (whose ids are already derived from the line-item
 *    ids), save it, and stamp them.
 *  - **Legacy, snapshot present** — compare what the snapshot projects to
 *    against the rows actually stored. If they match, stamp the ids
 *    positionally. If they have DIVERGED, the quote was edited after the last
 *    form save — the case reproduced on the call — and **the quote wins**,
 *    because it is what the customer may have been sent. The rows are rebuilt
 *    from the quote while the old snapshot's columns, formulas and
 *    project-level fields are kept, and `sheet_reconciled_at` is stamped so
 *    the form can say so once.
 */
export async function ensureSheetIdentity(
  projectId: number,
): Promise<EnsureSheetIdentityResult> {
  const { getDb } = await import("@/server/dbHandle");
  const { projects, lineItems, quotes } = await import("@/server/db/schema");
  const { and, eq, asc } = await import("drizzle-orm");
  const db = await getDb();

  const { project, quoteId } = await loadProjectAndQuote(projectId);
  const items = await db
    .select()
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId))
    .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

  const allStamped =
    items.length === 0 || items.every((row) => row.sheetRowId != null);

  // ── Already consistent ─────────────────────────────────────────────────
  if (allStamped && project.projectedRevision === project.sheetRevision) {
    return { reconciled: false, sheetRevision: project.sheetRevision };
  }

  // ── Torn write: the sheet is right, the projection lags ────────────────
  if (allStamped && project.projectedRevision < project.sheetRevision) {
    const sheet = await readSheet(project);
    if (sheet) {
      await projectToLineItems(quoteId, sheet);
      const model =
        project.materialSupplyMode === "labor_only" ? "labor" : "turnkey";
      await recomputeTotals(quoteId, model);
      // Guarded on the revision we actually projected: if a real write landed
      // while we were repairing, its snapshot is newer than the one these
      // rows came from and claiming the projection is caught up would hide a
      // second torn write from the next caller.
      await db
        .update(projects)
        .set({ projectedRevision: project.sheetRevision })
        .where(
          and(
            eq(projects.id, projectId),
            eq(projects.sheetRevision, project.sheetRevision),
          ),
        );
      return { reconciled: false, sheetRevision: project.sheetRevision };
    }
  }

  // ── Legacy: no `sheet_row_id`s yet ─────────────────────────────────────
  const [quoteRow] = await db
    .select()
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .limit(1);

  const stored = await readSheet(project);
  const { reconstructIntakeSnapshotWithIdentity } = await import(
    "@/services/db/projectIntakeService"
  );

  let sheet: DraftPayload;
  let reconciled = false;
  /**
   * line item id ➜ the `sheet_row_id` the rebuilt sheet gives it.
   *
   * Null for the one branch where there is nothing to rebuild — a stored sheet
   * that already matches its rows — and only there is stamping positional.
   */
  let identity: SheetRowIdentity | null = null;

  if (!stored) {
    /**
     * Nothing to compare against — the quote is all there is, so the default
     * reconstruction (project columns win) is right, exactly as before. Its
     * identity map is used rather than position, because position is wrong the
     * moment equipment is interleaved between fixtures.
     */
    const rebuilt = reconstructIntakeSnapshotWithIdentity(
      project as never,
      quoteRow as never,
      items as never,
    );
    sheet = rebuilt.snapshot;
    identity = rebuilt.identity;
  } else if (sheetMatchesRows(stored, items)) {
    sheet = stored;
  } else {
    /**
     * Diverged: somebody edited the quote after the last form save.
     *
     * The quote wins COMPLETELY — `prefer: "lineItems"` takes the budgets and
     * the additional items from the equipment lines rather than from the
     * project columns, which is what stops a budget changed on the quote being
     * reverted and an equipment line added there being dropped. Only what the
     * projection genuinely cannot recover is kept from the old sheet: its
     * columns, their formulas, and the project-level fields.
     */
    const rebuilt = reconstructIntakeSnapshotWithIdentity(
      project as never,
      quoteRow as never,
      items as never,
      { prefer: "lineItems" },
    );
    const fromQuote = rebuilt.snapshot;
    sheet = {
      ...stored,
      rows: fromQuote.rows,
      additionalItems: fromQuote.additionalItems,
      equipmentBudget: fromQuote.equipmentBudget,
      equipmentBudgetNotes: fromQuote.equipmentBudgetNotes,
      dumpsterBudget: fromQuote.dumpsterBudget,
      dumpsterBudgetNotes: fromQuote.dumpsterBudgetNotes,
      sampleBudget: fromQuote.sampleBudget,
      sampleBudgetNotes: fromQuote.sampleBudgetNotes,
      miscCostsBudget: fromQuote.miscCostsBudget,
      miscCostsNotes: fromQuote.miscCostsNotes,
    };
    identity = rebuilt.identity;
    reconciled = true;
  }

  // A line the rebuild could not place is carried onto the sheet rather than
  // left for the projection to delete. Reconciliation must never be able to
  // remove something the customer may have been sent.
  if (identity) {
    sheet = await rescueUnmappedLines(sheet, identity, items);
  }

  /**
   * The record of what was there before, written BEFORE the sheet is replaced.
   *
   * Reconciliation rewrites a quote nobody asked it to rewrite, on the first
   * access after this shipped, so it leaves a version to compare against and
   * an audit row saying it happened. Best-effort on purpose: failing to write
   * the history would leave the project un-reconciled and still wrong, which
   * is worse than an unrecorded repair.
   */
  if (reconciled) {
    await recordReconciliation(quoteId);
  }

  const { INTAKE_SNAPSHOT_VERSION } = await import(
    "@/services/db/projectIntakeService"
  );
  const nextRevision = project.sheetRevision + 1;

  /**
   * The project columns the sheet owns, but only when it was rebuilt from the
   * quote.
   *
   * Reconciliation is the one branch where a value genuinely moved — a budget
   * raised on the quote — and leaving `projects.equipment_budget` on the old
   * figure would mean the sheet and the column it is supposed to own disagree
   * from the moment the repair finishes. The other two branches produce a
   * sheet that already matches those columns, so they are left untouched and
   * behave exactly as before.
   */
  const columns = reconciled ? await projectColumnsFromSheet(sheet) : {};

  /**
   * The same compare-and-swap the real write uses.
   *
   * Reconciliation runs at the top of every sheet write and every form load,
   * so two requests arriving together on a legacy project would both rebuild
   * it and both bump the revision. Losing the swap is not a failure here:
   * another request has already reconciled this project, so there is nothing
   * left to do but re-read where it got to and carry on.
   */
  const claimed = await db
    .update(projects)
    .set({
      ...columns,
      intakeSnapshot: JSON.stringify({ ...sheet, attachedFiles: [] }),
      intakeSnapshotVersion: INTAKE_SNAPSHOT_VERSION,
      sheetRevision: nextRevision,
      ...(reconciled ? { sheetReconciledAt: new Date() } : {}),
    })
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.sheetRevision, project.sheetRevision),
      ),
    )
    .returning({ id: projects.id });

  if (claimed.length === 0) {
    const { project: fresh } = await loadProjectAndQuote(projectId);
    return { reconciled: false, sheetRevision: fresh.sheetRevision };
  }

  // Stamp the existing rows BEFORE projecting.
  //
  // Without this the projection finds no `sheet_row_id` to match on, treats
  // every line as new, and deletes-then-inserts the lot — handing every line
  // item a fresh id on the very first access after this shipped, which is the
  // exact renumbering the whole change exists to stop.
  //
  // From the explicit map wherever the sheet was rebuilt from these rows, so
  // the pairing is the one reconstruction actually made. Positional only for
  // the stored-sheet-matches branch, which has already proved the order
  // matches (`sheetMatchesRows` compares them in order, row by row).
  if (identity) await stampRowIdsFromIdentity(identity, items);
  else await stampRowIdsPositionally(sheet, items);

  await projectToLineItems(quoteId, sheet);
  const model =
    project.materialSupplyMode === "labor_only" ? "labor" : "turnkey";
  await recomputeTotals(quoteId, model);
  await db
    .update(projects)
    .set({ projectedRevision: nextRevision })
    .where(
      and(eq(projects.id, projectId), eq(projects.sheetRevision, nextRevision)),
    );

  return { reconciled, sheetRevision: nextRevision };
}

/**
 * The audit description reconciliation writes. Exported so the repair panel
 * and its tests name the same thing.
 */
export const RECONCILE_DESCRIPTION =
  "Costing sheet updated to match changes made on the quote.";

/**
 * Saves a quote version and records the reconciliation in the audit log.
 *
 * Neither is allowed to stop the repair: a reconciliation that refuses to run
 * because a snapshot failed leaves the project's sheet disagreeing with its
 * own quote, which is the defect. So both are best-effort and loud.
 */
async function recordReconciliation(quoteId: number): Promise<void> {
  try {
    const { saveQuoteSnapshotFor } = await import(
      "@/services/db/snapshotService"
    );
    await saveQuoteSnapshotFor(quoteId);
  } catch (err) {
    console.error(
      `[sheetWriteService] reconcile: could not save a version of quote ${quoteId}`,
      err,
    );
  }

  try {
    const { getDb } = await import("@/server/dbHandle");
    const { quoteAuditLog } = await import("@/server/db/schema");
    const db = await getDb();
    await db.insert(quoteAuditLog).values({
      quoteId,
      changeSetId: crypto.randomUUID(),
      // Nobody asked for this change — the app made it on first access — so
      // it is attributed to the system rather than to whoever happened to
      // open the page.
      source: "system",
      userName: null,
      opType: "sheet_reconcile",
      description: RECONCILE_DESCRIPTION,
    });
  } catch (err) {
    console.error("[sheetWriteService] reconcile audit log failed", err);
  }
}

/**
 * Puts a line the rebuild could not place back onto the sheet.
 *
 * An unmapped line is one the projection would delete, and deleting a line is
 * the one thing reconciliation must never do — it is a figure that may already
 * be in front of the customer. An equipment line becomes an additional item, a
 * fixture line becomes a row, and either way the line keeps its own id.
 *
 * In practice this should find nothing: reconstruction maps every line it is
 * given. It exists so that if that ever stops being true, the consequence is a
 * warning in the log rather than a line quietly leaving a quote.
 */
async function rescueUnmappedLines(
  sheet: DraftPayload,
  identity: SheetRowIdentity,
  items: Record<string, unknown>[],
): Promise<DraftPayload> {
  const unmapped = items.filter((row) => !identity.has(Number(row.id)));
  const projected = new Set(
    projectLineItems(sheet).map((row) => row.sheetRowId),
  );

  // Mapped, but the sheet does not project it — a $0 budget or additional
  // item, or a qty-0 fixture row (which the projection correctly skips and the
  // sheet still shows). Reported for equipment only, where it means money.
  for (const row of items) {
    const rowId = identity.get(Number(row.id));
    if (!rowId || projected.has(rowId) || row.kind !== "equipment") continue;
    console.warn(
      `[sheetWriteService] reconcile: equipment line ${row.id} maps to "${rowId}", which this sheet does not produce (amount ${row.unitPrice ?? "?"}).`,
    );
  }

  if (unmapped.length === 0) return sheet;

  const { restoredItemFromLineItem, restoredRowFromLineItem } = await import(
    "@/services/db/projectIntakeService"
  );

  const laborRate = Number(sheet.internalLaborRate) || 100;
  const rows = [...(sheet.rows ?? [])];
  const additionalItems = [...(sheet.additionalItems ?? [])];

  for (const row of unmapped) {
    const line = row as never as Parameters<typeof restoredRowFromLineItem>[0];
    if (row.kind === "equipment") {
      const item = restoredItemFromLineItem(line);
      additionalItems.push(item);
      identity.set(line.id, additionalRowId(item.id));
      console.warn(
        `[sheetWriteService] reconcile: equipment line ${line.id} ("${item.label}") could not be matched to the rebuilt sheet; kept as an additional item.`,
      );
      continue;
    }
    rows.push(restoredRowFromLineItem(line, laborRate));
    identity.set(line.id, restoredRowId(line.id));
    console.warn(
      `[sheetWriteService] reconcile: fixture line ${line.id} could not be matched to the rebuilt sheet; kept as a row.`,
    );
  }

  return { ...sheet, rows, additionalItems };
}

/**
 * Gives each stored line the `sheet_row_id` reconstruction paired it with.
 *
 * Explicit, so it does not care what order the stored rows are in or how many
 * of them there are — the two things that made positional stamping mis-assign
 * ids (equipment interleaved between fixtures) or give up entirely (a line
 * added on the quote changing the count).
 */
async function stampRowIdsFromIdentity(
  identity: SheetRowIdentity,
  items: { id: number; sheetRowId: string | null }[],
): Promise<void> {
  const pending: { id: number; sheetRowId: string }[] = [];
  for (const row of items) {
    const sheetRowId = identity.get(row.id);
    if (sheetRowId && row.sheetRowId !== sheetRowId) {
      pending.push({ id: row.id, sheetRowId });
    }
  }
  if (pending.length === 0) return;

  const { getDb } = await import("@/server/dbHandle");
  const { lineItems } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();

  await Promise.all(
    pending.map((row) =>
      db
        .update(lineItems)
        .set({ sheetRowId: row.sheetRowId })
        .where(eq(lineItems.id, row.id)),
    ),
  );
}

/**
 * Gives each stored line the `sheet_row_id` of the row it corresponds to.
 *
 * Only when the counts agree — if they don't, the two have diverged in a way
 * position cannot describe, and guessing would attach a line to the wrong
 * sheet row, which is worse than letting the projection rebuild it.
 *
 * Used for exactly one case now: a stored sheet that `sheetMatchesRows` has
 * already compared, in order, against these rows.
 */
async function stampRowIdsPositionally(
  sheet: DraftPayload,
  items: { id: number; sheetRowId: string | null }[],
): Promise<void> {
  const projected = projectLineItems(sheet);
  if (projected.length !== items.length) return;

  const { getDb } = await import("@/server/dbHandle");
  const { lineItems } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();

  const pending = items
    .map((row, i) => ({ id: row.id, sheetRowId: projected[i].sheetRowId }))
    .filter((row, i) => items[i].sheetRowId !== row.sheetRowId);
  if (pending.length === 0) return;

  await Promise.all(
    pending.map((row) =>
      db
        .update(lineItems)
        .set({ sheetRowId: row.sheetRowId })
        .where(eq(lineItems.id, row.id)),
    ),
  );
}

/**
 * Whether what this sheet projects to matches the rows actually stored.
 *
 * Compared in order, on the mapped fields only — the things a quote-side edit
 * could have changed. `unitPrice` is included for equipment (that IS the
 * budget amount) and excluded for fixtures (the quote engine ignores it
 * there). A length mismatch is a divergence on its own: a line added or
 * removed on the quote is exactly the case this is looking for.
 */
function sheetMatchesRows(
  sheet: DraftPayload,
  items: Record<string, unknown>[],
): boolean {
  const projected = projectLineItems(sheet);
  if (projected.length !== items.length) return false;

  const near = (a: unknown, b: unknown) => {
    const x = Number(a ?? 0);
    const y = Number(b ?? 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return Math.abs(x - y) < 0.005;
  };

  for (let i = 0; i < projected.length; i++) {
    const p = projected[i];
    const row = items[i];
    if (p.kind !== row.kind) return false;
    if (String(p.description) !== String(row.description ?? "")) return false;
    if (Number(p.qty) !== Number(row.qty ?? 0)) return false;
    if ((p.unit ?? null) !== ((row.unit as string | null) ?? null))
      return false;

    if (p.kind === "equipment") {
      if (!near(p.unitPrice, row.unitPrice)) return false;
      continue;
    }

    if ((p.ledRetrofit ?? "") !== ((row.ledRetrofit as string) ?? "")) {
      return false;
    }
    if (!near(p.laborCostPer, row.laborCostPer)) return false;
    if (!near(p.materialCostPer, row.materialCostPer)) return false;
    if (!near(p.recyclingCostPer, row.recyclingCostPer)) return false;
    if (!near(p.miscCostPer, row.miscCostPer)) return false;
    if ((p.wattsBefore ?? null) !== ((row.wattsBefore as number) ?? null)) {
      return false;
    }
    if ((p.wattsAfter ?? null) !== ((row.wattsAfter as number) ?? null)) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

/**
 * Applies sheet operations (or replaces the whole sheet) and re-projects.
 *
 * A plain exported function, not a server function: `applyProposalService`
 * and `projectIntakeService` both call it from the server, and a server
 * function calling another over HTTP to reach code in the same process is a
 * round trip for nothing.
 *
 * Permission is the CALLER's responsibility — every entry point already calls
 * `requireQuoteEdit`, and checking again here would be a second place for the
 * rule to drift.
 */
export async function applySheetOpsToProject(
  input: ApplySheetOpsInput,
): Promise<ApplySheetOpsResult> {
  const { getDb } = await import("@/server/dbHandle");
  const { projects } = await import("@/server/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();

  // 1. Identity first, so the projection has something to match on.
  await ensureSheetIdentity(input.projectId);

  const replacesSheet = !!input.replaceSheet;
  const writeId =
    input.requestId && /^[A-Za-z0-9_-]{8,80}$/.test(input.requestId)
      ? input.requestId
      : crypto.randomUUID().replace(/-/g, "");
  if (input.requestId && (await requestApplied(writeId))) {
    const { project, quoteId } = await loadProjectAndQuote(input.projectId);
    return {
      projectId: input.projectId,
      addedRowIds: [],
      quoteId,
      sheetRevision: project.sheetRevision,
      lineItemCount: 0,
      duplicate: true,
    };
  }

  /**
   * Who is writing, resolved once.
   *
   * A whole-sheet replace can only come from the form, and the form's whole
   * edit IS the sheet — there is nothing to re-apply to a newer one. An
   * op-based call describes field-level changes, which are correct against
   * whatever the sheet says now, so it may retry.
   */
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const { project, quoteId } = await loadProjectAndQuote(input.projectId);

    // 2. Version guard, for the one caller that edits the sheet offline.
    if (
      input.baseRevision != null &&
      input.baseRevision !== project.sheetRevision
    ) {
      throw await sheetChanged(quoteId, project.sheetRevision, input);
    }

    const current = await readSheet(project);
    if (!current && !replacesSheet) {
      throw new Error(
        `Project ${input.projectId} has no sheet to change. Reopen the form and save it once.`,
      );
    }

    // 3. Apply — pure, so a bad op throws before anything is written.
    //    On a retry this re-applies the SAME ops to the sheet as it is NOW,
    //    which is what makes the retry correct rather than a replay of stale
    //    values.
    const appliedSheet = input.replaceSheet
      ? { ...input.replaceSheet, attachedFiles: [] }
      : (dropRawForNumericOps(
          applySheetOps(current as DraftPayload, input.ops) as never,
          input.ops as never,
        ) as unknown as DraftPayload);

    // Arithmetic entries: the server evaluates every raw cell itself and
    // writes the numbers; an invalid entry refuses the whole save.
    const normalized = normalizeSheetExpressions(appliedSheet as never);
    if (normalized.errors.length > 0) {
      const e = normalized.errors[0];
      throw new Error(
        `${e.where}: ${e.error}${
          normalized.errors.length > 1
            ? ` (and ${normalized.errors.length - 1} more)`
            : ""
        } Nothing was saved.`,
      );
    }
    const nextSheet = normalized.sheet as unknown as DraftPayload;

    // Item-level tax: an invalid custom rate must never be saved as "no tax"
    // or quietly fall back to the default.
    const taxErrors = sheetTaxErrors(nextSheet);
    if (taxErrors.length > 0) {
      const first = taxErrors[0];
      throw new Error(
        `Sales tax on line ${first.index + 1}: ${first.message}${
          taxErrors.length > 1 ? ` (and ${taxErrors.length - 1} more)` : ""
        }`,
      );
    }

    const { INTAKE_SNAPSHOT_VERSION } = await import(
      "@/services/db/projectIntakeService"
    );
    const baseRevision = project.sheetRevision;
    const nextRevision = baseRevision + 1;
    const columns = await projectColumnsFromSheet(nextSheet);

    // 4. THE SOURCE OF TRUTH, FIRST — and only if nobody moved it since we
    //    read it. Everything after this is recoverable; a lost swap here
    //    means nothing at all was written.
    //    The change-history rows ride in the SAME transaction, conditional
    //    on this writer having won (last_write_id), so data and history
    //    cannot disagree.
    const updateQ = db
      .update(projects)
      .set({
        ...columns,
        intakeSnapshot: JSON.stringify({ ...nextSheet, attachedFiles: [] }),
        intakeSnapshotVersion: INTAKE_SNAPSHOT_VERSION,
        sheetRevision: nextRevision,
        lastWriteId: writeId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(projects.id, input.projectId),
          eq(projects.sheetRevision, baseRevision),
        ),
      )
      .returning({ id: projects.id });
    const events = sheetEvents((current as never) ?? null, nextSheet as never);
    // (In-memory test doubles have no `execute`; Neon HTTP always does.)
    const historyW =
      events.length &&
      typeof (db as { execute?: unknown }).execute === "function"
        ? await historyInsert({
            projectId: input.projectId,
            writeId,
            nextRevision,
            actor: defaultActor(input),
            events,
          })
        : null;
    const historyQ = historyW ? historyW.q : null;
    let won: { id: number }[];
    if (historyQ && typeof (db as { batch?: unknown }).batch === "function") {
      const res = (await db.batch([updateQ, historyQ] as never)) as unknown[];
      won = res[0] as { id: number }[];
    } else {
      won = await updateQ;
      if (historyQ && won.length) await historyQ;
    }

    if (won.length === 0) {
      // Somebody else's write landed between our read and our write.
      if (replacesSheet) {
        // The form. Refuse it exactly as a stale `baseRevision` is refused —
        // this is also what closes the gap between that check and this write.
        const { project: fresh } = await loadProjectAndQuote(input.projectId);
        throw await sheetChanged(quoteId, fresh.sheetRevision, input);
      }
      continue;
    }

    // 5. Project, recompute, then mark the projection caught up. Only the
    //    winner gets here, so there is exactly one projection per revision.
    const { count, rowIds } = await projectToLineItems(quoteId, nextSheet);
    await recomputeTotals(quoteId, columns.model);
    await db
      .update(projects)
      .set({ projectedRevision: nextRevision })
      .where(
        and(
          eq(projects.id, input.projectId),
          eq(projects.sheetRevision, nextRevision),
        ),
      );

    // 5b. Lumen draft completeness: an edit that fills an open "Needs
    //     details" cell resolves it (no-op for quotes without draft state).
    {
      const { reconcileDraftAfterSheetWrite } = await import(
        "@/server/quoteReadiness"
      );
      await reconcileDraftAfterSheetWrite(input.projectId, current, nextSheet);
    }

    /**
     * 6. The history.
     *
     * One change-set per call, never one per op — approving a batch of
     * fifteen Lumen edits is one decision and reads as one group — but one
     * ROW per thing that actually changed, each carrying the field, what it
     * said before and what it says now.
     *
     * Derived by comparing the sheet we read against the sheet we wrote,
     * rather than by describing `input.ops`. That is what makes a whole-form
     * save (which carries no ops at all) and a single cell edited on the
     * quote produce the same kind of entry, and what stopped this writing
     * "3 changes to the costing sheet" with every detail column left null.
     *
     * `userName` comes from the SESSION, resolved by the entry point that
     * checked permission. It is never taken from the request body: an audit
     * trail a client can sign with somebody else's name is not an audit
     * trail.
     *
     * Best-effort throughout: a history that cannot be written must never
     * undo a change that already has been.
     */
    try {
      const detailed = input.detailedAudit !== false;
      const entries = detailed
        ? sheetChangeEntries(
            current as DraftPayload,
            nextSheet,
            diffSheets(current as DraftPayload, nextSheet),
          )
        : [];
      await writeAuditEntries({
        quoteId,
        changeSetId: input.changeSetId ?? null,
        source: input.source,
        userName: input.userName ?? null,
        instruction: input.instruction ?? null,
        entries,
        rowIds,
        /**
         * A caller-supplied description is a deliberate headline — "Restored
         * 1 equipment line from 3 Sep", "Applied 4 changes proposed in chat"
         * — and says something the field-by-field entries cannot. It leads
         * the group. A save that passes none gets no headline, because
         * "2 changes to the costing sheet" above two entries that each name
         * their change is noise.
         */
        headline: input.description ?? null,
        /**
         * A save that changed nothing still bumped the revision, so it will
         * refuse somebody else's in-flight save. One row keeps that refusal
         * able to name who did it.
         */
        fallbackDescription: describeOps(input.ops, !!input.replaceSheet),
      });
    } catch (err) {
      console.error("[sheetWriteService] audit log failed", err);
    }

    return {
      projectId: input.projectId,
      addedRowIds: nextSheet.rows
        .filter((r) => !current?.rows.some((old) => old.id === r.id))
        .map((r) => r.id),
      quoteId,
      sheetRevision: nextRevision,
      lineItemCount: count,
    };
  }

  throw new Error(
    "Too many simultaneous changes — try again. Somebody else is editing this project right now.",
  );
}

async function requestApplied(requestId: string): Promise<boolean> {
  const { getDb } = await import("@/server/dbHandle");
  const { changeEvents } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  const [hit] = await db
    .select({ id: changeEvents.id })
    .from(changeEvents)
    .where(eq(changeEvents.requestId, requestId))
    .limit(1);
  return !!hit;
}

/**
 * INSERT … SELECT … WHERE the project row carries this write's id — so the
 * events exist only if (and only when) the sheet write itself committed.
 */
async function historyInsert(o: {
  projectId: number;
  writeId: string;
  nextRevision: number;
  actor: SheetActor;
  events: SheetEvent[];
}) {
  const { getDb } = await import("@/server/dbHandle");
  const { sql } = await import("drizzle-orm");
  const db = await getDb();
  const scope = sheetScopeKey(o.projectId);
  const j = (v: unknown) => (v === null ? null : JSON.stringify(v));
  const values = o.events.map(
    (e) => sql`(${o.projectId}::int, ${scope}, ${e.entityTable}, ${e.rowId},
      ${e.rowLabel.slice(0, 300)}, ${e.field}, ${e.operation},
      ${e.beforeRaw}::text, ${e.afterRaw}::text, ${j(e.beforeValue)}::text,
      ${j(e.afterValue)}::text, ${e.unit}::text, ${o.actor.kind},
      ${o.actor.id}::text, ${o.actor.name}::text, ${o.actor.email}::text,
      ${o.actor.sourceRef ?? null}::text, ${o.nextRevision}::int,
      ${o.writeId}, ${o.writeId})`,
  );
  // Wrapped: the query is a thenable, and returning it bare from an async
  // function would run it immediately instead of inside the batch.
  return {
    q: db.execute(sql`
    INSERT INTO change_events (project_id, scope_key, entity_table, row_id,
      row_label, field, operation, before_raw, after_raw, before_value,
      after_value, unit, actor_kind, actor_id, actor_name, actor_email,
      source_ref, source_revision, batch_id, request_id)
    SELECT v.* FROM (VALUES ${sql.join(values, sql`, `)}) AS v(project_id,
      scope_key, entity_table, row_id, row_label, field, operation,
      before_raw, after_raw, before_value, after_value, unit, actor_kind,
      actor_id, actor_name, actor_email, source_ref, source_revision,
      batch_id, request_id)
    WHERE EXISTS (SELECT 1 FROM projects WHERE id = ${o.projectId}
      AND last_write_id = ${o.writeId} AND sheet_revision = ${o.nextRevision})`),
  };
}

/** The stale-save error, with whoever last moved the sheet named on it. */
async function sheetChanged(
  quoteId: number,
  currentRevision: number,
  input: ApplySheetOpsInput,
): Promise<SheetChangedError> {
  const latest = await latestChange(quoteId);
  return new SheetChangedError({
    changedBy: latest.userName,
    changedAt: latest.at,
    currentRevision,
    baseRevision: input.baseRevision ?? currentRevision,
  });
}

/** Who last changed this quote, for the stale-save message. */
async function latestChange(
  quoteId: number,
): Promise<{ userName: string | null; at: string | null }> {
  try {
    const { getDb } = await import("@/server/dbHandle");
    const { quoteAuditLog } = await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    const [row] = await db
      .select()
      .from(quoteAuditLog)
      .where(eq(quoteAuditLog.quoteId, quoteId))
      .orderBy(desc(quoteAuditLog.createdAt))
      .limit(1);
    if (!row) return { userName: null, at: null };
    return {
      userName: row.userName ?? null,
      at: row.createdAt ? new Date(row.createdAt).toISOString() : null,
    };
  } catch {
    // The guard must still refuse the save even if we can't name who moved it.
    return { userName: null, at: null };
  }
}

/**
 * Writes a change-set to `quote_audit_log`.
 *
 * One row per entry, all sharing a change-set id so the panel groups them as
 * the single save they were. `sheetRowId` is resolved to the line item it
 * writes to where one exists, so an entry can be pointed back at its line.
 *
 * With nothing to say it still writes one row: the revision moved, which will
 * refuse somebody else's in-flight save, and that refusal names whoever moved
 * it by reading this table. A silent no-op save would make that message read
 * "changed by somebody" with no name.
 */
async function writeAuditEntries(input: {
  quoteId: number;
  changeSetId: string | null;
  source: SheetWriteSource;
  userName: string | null;
  instruction: string | null;
  entries: AuditDraft[];
  rowIds: Map<string, number>;
  headline: string | null;
  fallbackDescription: string;
}): Promise<void> {
  const { getDb } = await import("@/server/dbHandle");
  const { quoteAuditLog } = await import("@/server/db/schema");
  const db = await getDb();

  const changeSetId = input.changeSetId ?? crypto.randomUUID();
  const common = {
    quoteId: input.quoteId,
    changeSetId,
    source: input.source,
    instruction: input.instruction,
    userName: input.userName,
  };

  const rows: Record<string, unknown>[] = [];
  if (input.headline || input.entries.length === 0) {
    rows.push({
      ...common,
      opType: "sheet_write",
      description: input.headline ?? input.fallbackDescription,
    });
  }
  for (const entry of input.entries) {
    rows.push({
      ...common,
      opType: entry.opType,
      targetId: entry.sheetRowId
        ? (input.rowIds.get(entry.sheetRowId) ?? null)
        : null,
      field: entry.field,
      oldValue: entry.oldValue,
      newValue: entry.newValue,
      description: entry.description,
    });
  }

  await db.insert(quoteAuditLog).values(rows as never);
}

function describeOps(ops: SheetOp[], replaced: boolean): string {
  if (replaced) return "Saved the project form (costing sheet replaced).";
  if (ops.length === 0) return "No change.";
  if (ops.length === 1) return describeOp(ops[0]);
  return `${ops.length} changes to the costing sheet.`;
}

function describeOp(op: SheetOp): string {
  switch (op.type) {
    case "set_row_field":
      return `Set ${op.field} on a costing line.`;
    case "add_row":
      return "Added a costing line.";
    case "remove_row":
      return "Removed a costing line.";
    case "move_row":
      return "Reordered a costing line.";
    case "set_sheet_field":
      return `Set ${op.field} on the project.`;
    case "upsert_additional_item":
      return "Changed an additional item.";
    case "remove_additional_item":
      return "Removed an additional item.";
    case "add_column":
      return "Added a sheet column.";
    case "set_column":
      return "Changed a sheet column.";
    case "remove_column":
      return "Removed a sheet column.";
    default:
      return "Changed the costing sheet.";
  }
}

// ---------------------------------------------------------------------------
// The client-callable adapter
// ---------------------------------------------------------------------------

/**
 * Applies sheet operations from the browser.
 *
 * The quote page's line editor calls this. A `SheetOpError` is a bad request
 * from a client that should know better, so it comes back as a plain message
 * rather than a stack trace.
 *
 * The acting user is taken from the SESSION — the same access lookup that
 * grants permission to be here — and never from the request body. The name on
 * an audit row is also the name shown in "Changed on the quote by <name>", so
 * a client able to choose it could pin its own edit on a colleague.
 */
export const applySheetOpsFromClient = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      ops: SheetOp[];
      /**
       * @deprecated Ignored. The acting user is resolved on the server.
       * Still accepted so a tab left open across the release does not error.
       */
      userName?: string | null;
      description?: string | null;
      requestId?: string | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const access = await requireViewer("edit a costing line");

    try {
      return await applySheetOpsToProject({
        projectId: data.projectId,
        ops: data.ops,
        source: "manual",
        userName: access.name,
        description: data.description ?? null,
        actor: viewerActor(access),
        requestId: data.requestId ?? null,
      });
    } catch (err) {
      if (err instanceof SheetOpError) throw new Error(err.message);
      throw err;
    }
  });

/** The signed-in person as a history actor (never from the request body). */
export function viewerActor(v: {
  name?: string | null;
  email?: string | null;
  subjectId?: string | null;
}): SheetActor {
  const email = v.email ? v.email.toLowerCase() : null;
  const id = email ?? (v.subjectId ? `subject:${v.subjectId}` : null);
  return { kind: "user", id, name: v.name ?? null, email };
}

/** The `sheet_row_id` of every budget, for a caller building ops by hand. */
export const BUDGET_SHEET_ROW_IDS = {
  equipment: budgetRowId("equipment"),
  dumpster: budgetRowId("dumpster"),
  sample: budgetRowId("sample"),
  misc: budgetRowId("misc"),
} as const;

export { parseSheetRowId };
