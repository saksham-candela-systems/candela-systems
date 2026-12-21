/**
 * src/services/db/projectIntakeService.ts
 *
 * The New Project intake form's server side.
 *
 *   createProjectFromIntake  — form ➜ project + quote + line items (first save)
 *   getProjectIntake         — project ➜ the form again, exactly as it was typed
 *   updateProjectFromIntake  — edited form ➜ same project, quote rebuilt
 *
 * Line items are a LOSSY projection of the form: labor minutes collapse into a
 * $/fixture rate, budgets flatten into equipment-row descriptions, custom
 * formula columns are persisted as their computed result. So every save also
 * stores the raw form as JSON on `projects.intakeSnapshot` — that snapshot is
 * what makes "Edit intake" reopen the form with every field intact. Projects
 * created before the snapshot existed fall back to `reconstructSnapshot()`,
 * which rebuilds a best-effort form from the stored columns and line items.
 */

import { createServerFn } from "@tanstack/react-start";
import { normalizeTaxMode } from "@/lib/itemTax";
import { normalizeSalesTaxPct } from "@/lib/pricing";
import {
  additionalRowId,
  BUDGET_LABEL,
  type BudgetKey,
  budgetRowId,
  type ProjectedLineItem,
  restoredItemId,
  restoredRowId,
  splitLabelNotes,
} from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type CustomColumn = {
  key: string;
  label: string;
  /** "text" (manual entry), "number" (manual numeric entry), or "formula" (computed). */
  type?: "text" | "number" | "formula";
  /** Free-form arithmetic expression (only meaningful when type === "formula"). */
  formula?: string;
  /** Display format applied to number/formula columns. */
  format?: "number" | "currency";
  /** Formula-friendly variable name derived from the label, e.g. "incentive_ft". */
  identifier?: string;
  /**
   * What this column feeds on the quote. Present on the sheet's seeded columns
   * (renamed or not), absent on user-added ones — which is exactly how the
   * quote document tells the two apart when listing extra columns.
   */
  role?: import("@/lib/sheetColumns").SheetColumnRole;
  /** Width in pixels, set by dragging the column's edge on the intake sheet. */
  width?: number;
};

export type AdditionalItem = {
  /**
   * The sheet row's own id, persisted since the projection started writing
   * it. Absent on rows stored before that, which is the only reason the
   * positional fallback in `reconstructSnapshot` still exists.
   */
  id?: string;
  label: string;
  amount: number;
  notes?: string | null;
};

export type IntakeLineItem = {
  description: string; // Existing Fixture Type
  ledRetrofit: string; // Proposed Retrofit Solution
  qty: number;
  /**
   * Per-fixture wattage, or `null` when nobody has measured it.
   *
   * **Null is not zero**, all the way into `line_items`: a `wattsAfter` of 0 is
   * a fixture being removed and earns the full reduction, while a null is a
   * line the quote has no wattage for and must say so about rather than
   * silently contributing a 0 W "reduction".
   */
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutesPerFixture: number | null;
  materialCostPer: number | null;
  materialMarkupPct: number | null; // percent, e.g. 25 = 25%
  miscCostPer: number | null;
  /** Disposal/recycling per fixture, typed on the sheet's Recycling/ea column. */
  recyclingCostPer: number | null;
  incentivePerFixture: number | null;
  customFields: Record<string, string>;
  /** Internal per-line note (never printed on the client-facing summary PDF). */
  notes?: string | null;
  /**
   * Price per fixture as the sheet calculated it, sent only when the user
   * rewrote one of the pricing formulas. Null means "use the standard
   * labor + material sell + misc arithmetic", which is the normal case.
   */
  unitPriceOverride?: number | null;
};

/**
 * The intake form's own state, stored verbatim so it can be reopened later.
 * Identical to a draft's payload — the same form produces both, and sharing the
 * type means a field that isn't persisted is a compile error in both places.
 */
export type IntakeSnapshot = DraftPayload;

/**
 * Bumped when `IntakeSnapshot`'s shape changes in a way old snapshots can't
 * satisfy — most often a new seeded column, which `ensureSeededColumns` then
 * tops older sheets up with (and only older ones, so a column somebody removed
 * on purpose stays removed).
 *
 * 3 — the Watts Before / Watts After / Recycling/ea columns.
 * 4 — Material Cost relabelled "Material cost/ea (before markup)".
 */
export const INTAKE_SNAPSHOT_VERSION = 4;

export type ProjectIntakePayload = {
  // Project-level
  name: string | null;
  customer: string;
  address: string;
  buildingUnit: string | null;
  city: string;
  state: string;
  postalCode: string | null;
  country: string | null;
  estimatorName: string | null;
  /** Email of whoever created the estimate — printed in the quote letterhead. */
  estimatorEmail: string | null;
  notes: string | null;

  /**
   * Customer-facing details for the quote's Project Information block.
   *
   * Project-level, not sheet-level — `SHEET_FIELDS` has none of them and
   * `projectColumnsFromSheet` does not write them, so they are written here
   * on create and merged explicitly on rebuild.
   *
   * `contactEmail` is the CUSTOMER's; `estimatorEmail` above is the
   * letterhead contact. Two different people.
   */
  contactPerson: string | null;
  contactEmail: string | null;
  buildingType: string | null;
  utilityCompany: string | null;
  scope: string | null;

  internalLaborRate: number;
  /** JSON `EstimateMarkup[]`. */
  estimateMarkups?: string;
  materialSupplyMode: "material_supply" | "labor_only" | "mix";

  incentivesEnabled: boolean;
  incentiveAmount: number | null;
  incentiveProgramName: string | null;

  equipmentBudget: number | null;
  equipmentBudgetNotes: string | null;
  dumpsterBudget: number | null;
  dumpsterBudgetNotes: string | null;
  sampleBudget: number | null;
  sampleBudgetNotes: string | null;
  miscCostsBudget: number | null;
  miscCostsNotes: string | null;
  additionalItems: AdditionalItem[];

  // Pricing grid
  customColumns: CustomColumn[];
  lineItems: IntakeLineItem[];

  // Optional file attachments (one or many)
  auditFiles?: { base64: string; filename: string; mimeType: string }[] | null;

  /**
   * Files already uploaded to storage before this call — i.e. attachments that
   * were saved with a draft. They just need `files` rows pointing at the
   * existing object; re-uploading the bytes would be pure waste. Entries that
   * already have a `fileId` are existing rows and are left untouched.
   */
  existingFiles?:
    | {
        s3Key: string | null;
        filename: string;
        size: number;
        mimeType: string;
        fileId?: number | null;
      }[]
    | null;

  /**
   * The raw form state, kept so "Edit intake" can reopen it exactly. Optional
   * only for backwards compatibility with any caller that doesn't send it.
   */
  intakeSnapshot?: IntakeSnapshot | null;

  /**
   * The AI draft this sheet started from, if any (`ai_suggestions.id`).
   *
   * Recorded so the suggestion can be compared against what was actually
   * submitted — the accepted/edited/rejected signal the business wants for
   * training. Never affects the project itself.
   */
  aiSuggestionId?: number | null;
  /**
   * Lumen incomplete drafts: create the quote with no line items when the
   * sheet has none, instead of the "New Fixture" placeholder row. A draft
   * must never show a fabricated fixture as if it were part of the job.
   */
  allowEmptyQuote?: boolean;

  /**
   * The draft this form was being saved as, if it was one.
   *
   * Sent for one reason: the form's Lumen conversation is keyed to the draft
   * while nothing has been saved, and the draft is about to stop existing.
   * Without this the estimator watches the chat they were just having empty
   * itself the moment they press Create Project. Never affects the project.
   */
  draftId?: number | null;
};

export type ProjectIntakeResult = {
  projectId: number;
  quoteId: number;
  referenceCode: string;
  /**
   * Documents that couldn't be saved to storage. The project is still created
   * — losing a whole form because one attachment failed would be worse — but
   * the user is told which ones didn't make it.
   */
  failedAttachments?: string[];
};

// ---------------------------------------------------------------------------
// Reference code generator  IL-20260427-ASA
// ---------------------------------------------------------------------------
/**
 * `on` defaults to today, and is only ever passed by the demo seeder, which
 * backdates a project's creation and has to give it the reference code it
 * would have been issued on that day — twelve demo projects all stamped with
 * the date the demo was seeded is the kind of detail that gets noticed on a
 * screen share.
 */
export function generateReferenceCode(
  city: string,
  on: Date = new Date(),
): string {
  const datePart = on.toISOString().slice(0, 10).replace(/-/g, "");
  const cityPart = city
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  return `IL-${datePart}-${cityPart}`;
}

function safeMoney(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : 0;
}

function safeNonNegMoney(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

/**
 * A per-project rate on its way into a nullable column.
 *
 * Null and 0 are different answers here — "no rate set for this job" versus
 * "a rate of zero" — so a blank must not collapse to 0 the way a budget's
 * blank does.
 */
function projectRate(v: unknown, decimals: number): string | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n.toFixed(decimals) : null;
}

/**
 * A sales-tax rate on its way into `projects.sales_tax_pct`.
 *
 * Validated by the pricing engine's own rule rather than a second one
 * written here: negative, non-numeric, non-finite and over 100 all come back
 * as null, i.e. no sales tax. A rate `computeQuote` would refuse to apply
 * must not be a rate this column is allowed to hold.
 */
function salesTaxColumn(v: unknown): string | null {
  const pct = normalizeSalesTaxPct(v as string | number | null | undefined);
  return pct == null ? null : pct.toFixed(4);
}

function projectHours(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** A typed-then-cleared text field is empty, not an empty string. */
function blankToNull(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ---------------------------------------------------------------------------
// Shared builders — used by both create and rebuild so the two can never drift
// ---------------------------------------------------------------------------

/** The `projects` columns that the intake form owns. */
function projectColumnsFromIntake(data: ProjectIntakePayload) {
  const laborRate = num(data.internalLaborRate);
  const fixtureCount = data.lineItems.reduce(
    (sum, li) =>
      sum +
      ((li as { unit?: string | null }).unit &&
      String((li as { unit?: string | null }).unit).toUpperCase() !== "EA"
        ? 0
        : Number(li.qty) || 0),
    0,
  );
  return {
    name: data.name?.trim() || data.customer,
    customer: data.customer,
    address: data.address,
    buildingUnit: data.buildingUnit?.trim() || null,
    city: data.city,
    state: data.state,
    postalCode: data.postalCode?.trim() || null,
    country: data.country?.trim() || null,
    model: (data.materialSupplyMode === "labor_only" ? "labor" : "turnkey") as
      | "labor"
      | "turnkey",
    fixtureCount,
    notes: data.notes,
    // The customer-facing details the quote prints. Trimmed to null so a
    // blank input leaves the column empty rather than storing "".
    contactPerson: blankToNull(data.contactPerson),
    contactEmail: blankToNull(data.contactEmail),
    buildingType: blankToNull(data.buildingType),
    utilityCompany: blankToNull(data.utilityCompany),
    scope: blankToNull(data.scope),
    createdBy: data.estimatorName,
    internalLaborRate: laborRate > 0 ? laborRate.toFixed(2) : null,
    estimateMarkups: data.estimateMarkups || "[]",
    materialSupplyMode: data.materialSupplyMode,
    incentivesEnabled: data.incentivesEnabled,
    incentiveAmount:
      data.incentivesEnabled && data.incentiveAmount != null
        ? safeMoney(data.incentiveAmount).toFixed(2)
        : null,
    incentiveProgramName: data.incentivesEnabled
      ? data.incentiveProgramName
      : null,
    /**
     * This project's own energy and incentive rates. Null throughout means
     * "use the workspace default", which is what every project created
     * before these existed has — so no total moves.
     */
    energyRatePerKwh: projectRate(data.intakeSnapshot?.energyRatePerKwh, 5),
    annualOperatingHours: projectHours(
      data.intakeSnapshot?.annualOperatingHours,
    ),
    incentivePerWatt: projectRate(data.intakeSnapshot?.incentivePerWatt, 4),
    /**
     * Optional sales tax, as a percentage. Null is no tax, which is what
     * every project created before this column had — so no stored total
     * moves.
     */
    salesTaxPct: salesTaxColumn(data.intakeSnapshot?.salesTaxPct),
    /** Absent on legacy snapshots → "project", so their totals never move. */
    taxMode: normalizeTaxMode(data.intakeSnapshot?.taxMode),
    equipmentBudget:
      data.equipmentBudget != null
        ? safeNonNegMoney(data.equipmentBudget).toFixed(2)
        : null,
    equipmentBudgetNotes: data.equipmentBudgetNotes,
    dumpsterBudget:
      data.dumpsterBudget != null
        ? safeNonNegMoney(data.dumpsterBudget).toFixed(2)
        : null,
    dumpsterBudgetNotes: data.dumpsterBudgetNotes,
    sampleBudget:
      data.sampleBudget != null
        ? safeNonNegMoney(data.sampleBudget).toFixed(2)
        : null,
    sampleBudgetNotes: data.sampleBudgetNotes,
    miscCostsBudget:
      data.miscCostsBudget != null
        ? safeNonNegMoney(data.miscCostsBudget).toFixed(2)
        : null,
    miscCostsNotes: data.miscCostsNotes,
    additionalItems: JSON.stringify(data.additionalItems ?? []),
    intakeSnapshot: data.intakeSnapshot
      ? JSON.stringify({ ...data.intakeSnapshot, attachedFiles: [] })
      : null,
    intakeSnapshotVersion: data.intakeSnapshot ? INTAKE_SNAPSHOT_VERSION : null,
  };
}

/**
 * The sheet a submitted form represents.
 *
 * The form always sends its own state as `intakeSnapshot`, and that IS the
 * sheet — same type, same fields. The fallback below exists only for a caller
 * that predates the snapshot; it rebuilds a sheet from the flat payload so
 * such a caller still gets line items rather than an error.
 *
 * Note the two naming conventions the payload carries side by side
 * (`name`/`projectName`, `materialSupplyMode`/`materialMode`,
 * `notes`/`note`). The snapshot's spelling wins, because the snapshot is what
 * gets stored and re-read.
 */
export function sheetFromIntake(data: ProjectIntakePayload): IntakeSnapshot {
  if (data.intakeSnapshot) {
    return { ...data.intakeSnapshot, attachedFiles: [] };
  }
  return {
    projectName: data.name ?? "",
    customer: data.customer ?? "",
    estimatorName: data.estimatorName ?? "",
    estimatorEmail: data.estimatorEmail ?? "",
    address: data.address ?? "",
    buildingUnit: data.buildingUnit ?? "",
    city: data.city ?? "",
    state: data.state ?? "IL",
    postalCode: data.postalCode ?? "",
    country: data.country ?? "United States",
    contactPerson: data.contactPerson ?? "",
    contactEmail: data.contactEmail ?? "",
    buildingType: data.buildingType ?? "",
    utilityCompany: data.utilityCompany ?? "",
    scope: data.scope ?? "",
    internalLaborRate: num(data.internalLaborRate),
    materialMode: data.materialSupplyMode,
    incentivesEnabled: Boolean(data.incentivesEnabled),
    incentiveAmount: num(data.incentiveAmount),
    incentiveProgramName: data.incentiveProgramName ?? "",
    energyRatePerKwh: null,
    annualOperatingHours: null,
    incentivePerWatt: null,
    salesTaxPct: null,
    equipmentBudget: num(data.equipmentBudget),
    equipmentBudgetNotes: data.equipmentBudgetNotes ?? "",
    dumpsterBudget: num(data.dumpsterBudget),
    dumpsterBudgetNotes: data.dumpsterBudgetNotes ?? "",
    sampleBudget: num(data.sampleBudget),
    sampleBudgetNotes: data.sampleBudgetNotes ?? "",
    miscCostsBudget: num(data.miscCostsBudget),
    miscCostsNotes: data.miscCostsNotes ?? "",
    additionalItems: (data.additionalItems ?? []).map((item, i) => ({
      id: `item-payload-${i}`,
      label: item.label ?? "",
      amount: num(item.amount),
      notes: item.notes ?? "",
    })),
    note: data.notes ?? "",
    columns: (data.customColumns ?? []).map((c) => ({
      key: c.key,
      label: c.label,
      type: c.type ?? "text",
      formula: c.formula ?? "",
      format: c.format ?? "number",
      ...(c.role ? { role: c.role } : {}),
      ...(c.width ? { width: c.width } : {}),
    })),
    rows: (data.lineItems ?? []).map((li, i) => ({
      id: `row-payload-${i}`,
      description: li.description ?? "",
      ledRetrofit: li.ledRetrofit ?? "",
      qty: num(li.qty),
      wattsBefore: li.wattsBefore ?? null,
      wattsAfter: li.wattsAfter ?? null,
      laborMinutes: num(li.laborMinutesPerFixture),
      materialCost: num(li.materialCostPer),
      markupPct: num(li.materialMarkupPct),
      miscCost: num(li.miscCostPer),
      recyclingCost: num(li.recyclingCostPer),
      incentivePerFixture: num(li.incentivePerFixture),
      customFields: li.customFields ?? {},
      notes: li.notes ?? "",
    })),
    attachedFiles: [],
  };
}

/**
 * The single line a completely empty form still produces.
 *
 * A quote with no rows at all renders as a broken document rather than an
 * empty one, so there has always been a guaranteed fallback. It carries a
 * `sheetRowId` like everything else, so the next projection matches it
 * instead of deleting and reinserting it.
 */
function fallbackProjectedRow(): ProjectedLineItem {
  return {
    sheetRowId: "row-fallback",
    kind: "fixture",
    unit: null,
    sortOrder: 1,
    description: "New Fixture",
    ledRetrofit: "LED Retrofit",
    qty: 1,
    laborCostPer: "0.00",
    materialCostPer: "0.00",
    recyclingCostPer: "0.00",
    wattsBefore: null,
    wattsAfter: null,
    laborMinutesPerFixture: null,
    miscCostPer: "0.00",
    materialMarkupPct: null,
    incentivePerFixture: null,
    unitPrice: null,
    unitPriceOverride: null,
    customFields: "{}",
    notes: null,
    taxChoice: null,
    taxRatePct: null,
  };
}

/**
 * Uploads newly picked files and links ones already in storage. Every file is
 * handled independently — an attachment must never fail a project save.
 */
/**
 * @returns the filenames that could NOT be stored, so the caller can tell the
 * user. Creating a project must not fail over an attachment, but the user has
 * to know a document didn't make it — silently dropping it is how someone
 * discovers weeks later that their audit was never saved.
 */
async function attachIntakeFiles(
  data: ProjectIntakePayload,
  projectId: number,
): Promise<string[]> {
  const { getDb } = await import("@/server/dbHandle");
  const { files } = await import("@/server/db/schema");
  const db = await getDb();

  /** Collected so the whole batch can be queued for analysis in one go. */
  const attached: { s3Key: string | null; filename: string; fileId: number }[] =
    [];
  const failed: string[] = [];

  const attachments = data.auditFiles ?? [];
  for (let i = 0; i < attachments.length; i++) {
    const attachment = attachments[i];
    if (!attachment?.base64 || !attachment.filename) continue;
    try {
      const buffer = Buffer.from(attachment.base64, "base64");
      const size = buffer.length;

      // `i` keeps keys unique when several files land in the same millisecond.
      // A storage failure throws, and the per-file catch below records it —
      // attaching a document must never silently produce an un-openable row.
      const { storeUploadedFile } = await import("@/server/storageHealth");
      const s3Key = await storeUploadedFile(
        `uploads/${projectId}/${Date.now()}-${i}-${attachment.filename}`,
        buffer,
        attachment.mimeType,
        "attachIntakeFiles",
      );

      const [row] = await db
        .insert(files)
        .values({
          projectId,
          filename: attachment.filename,
          type: "audit",
          size,
          s3Key,
        })
        .returning();
      if (row) attached.push({ s3Key, filename: row.filename, fileId: row.id });
    } catch (err) {
      // Never fail the save over an attachment — but do report it.
      console.error(
        `[storage] attachIntakeFiles: dropped "${attachment.filename}": ${err instanceof Error ? err.message : String(err)}`,
      );
      failed.push(attachment.filename);
    }
  }

  // Files already uploaded with a draft: the S3 object exists, so this only
  // creates the `files` row. Entries carrying a `fileId` are already rows on
  // this project (an edit that kept them) and must not be duplicated.
  for (const existing of data.existingFiles ?? []) {
    if (!existing?.filename || existing.fileId) continue;
    try {
      // A drawing read on the unfinished form already registered this
      // document; adopt that row (it holds the read) rather than duplicate it.
      if (data.draftId && existing.s3Key) {
        const { and, eq } = await import("drizzle-orm");
        const [owned] = await db
          .update(files)
          .set({ projectId, draftId: null })
          .where(
            and(
              eq(files.draftId, data.draftId),
              eq(files.s3Key, existing.s3Key),
            ),
          )
          .returning();
        if (owned) {
          attached.push({
            s3Key: existing.s3Key,
            filename: owned.filename,
            fileId: owned.id,
          });
          continue;
        }
      }
      const [row] = await db
        .insert(files)
        .values({
          projectId,
          filename: existing.filename,
          type: "audit",
          size: existing.size,
          s3Key: existing.s3Key,
        })
        .returning();
      if (row)
        attached.push({
          s3Key: existing.s3Key,
          filename: row.filename,
          fileId: row.id,
        });
    } catch (err) {
      console.error(
        `[storage] attachIntakeFiles: could not link "${existing.filename}": ${err instanceof Error ? err.message : String(err)}`,
      );
      failed.push(existing.filename);
    }
  }

  // Queue the batch for reading if the workspace has auto-analysis on. No-ops
  // when it's off, and never fails project creation.
  if (attached.length > 0) {
    const { autoQueueAnalysis } = await import("@/server/analysisQueue");
    const { getCurrentUser } = await import("@/server/currentUser");
    const user = await getCurrentUser();
    await autoQueueAnalysis(
      attached.map((a) => ({ ...a, projectId })),
      user.ownerKey,
      user.name,
    );
  }

  return failed;
}

/** Recomputes and persists this quote's totals from whatever rows it now has. */
async function recomputeQuoteTotals(
  quoteId: number,
  model: "turnkey" | "labor",
) {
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
  // The project's own rates, so the STORED totals match every screen.
  const [project] = await db
    .select({
      energyRatePerKwh: projects.energyRatePerKwh,
      annualOperatingHours: projects.annualOperatingHours,
      incentivePerWatt: projects.incentivePerWatt,
      // The stored `grand_total` is tax-inclusive, so the recompute reads the
      // rate too — without it every rebuild would strip the tax back out.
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

  return summary.net;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export const createProjectFromIntake = createServerFn({ method: "POST" })
  .inputValidator((payload: ProjectIntakePayload) => payload)
  .handler(async ({ data }): Promise<ProjectIntakeResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("create a project");

    // Arithmetic entries: evaluated here, independently. A new project's
    // line items come from the same form numbers, so a number that does not
    // match its own raw entry (or an invalid entry) refuses the create.
    if (data.intakeSnapshot) {
      const { normalizeSheetExpressions } = await import(
        "@/lib/sheetExpressions"
      );
      const res = normalizeSheetExpressions(data.intakeSnapshot as never);
      if (res.errors.length > 0)
        throw new Error(
          `${res.errors[0].where}: ${res.errors[0].error} Nothing was saved.`,
        );
      const nums = (s: {
        rows: { qty: unknown; materialCost: unknown; laborMinutes: unknown }[];
        internalLaborRate?: unknown;
        estimateMarkups?: unknown;
      }) =>
        JSON.stringify([
          s.rows.map((r) => [r.qty, r.materialCost, r.laborMinutes]),
          Number(s.internalLaborRate) || 0,
          s.estimateMarkups ?? null,
        ]);
      if (nums(res.sheet as never) !== nums(data.intakeSnapshot as never))
        throw new Error(
          "A calculated value did not match its entry. Reload the form and re-enter it. Nothing was saved.",
        );
    }

    {
      const { sheetTaxErrors } = await import("@/lib/sheetModel");
      const taxErrors = sheetTaxErrors(sheetFromIntake(data));
      if (taxErrors.length > 0) {
        throw new Error(
          `Sales tax on line ${taxErrors[0].index + 1}: ${taxErrors[0].message}`,
        );
      }
    }

    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems, pricingSettings } = await import(
      "@/server/db/schema"
    );
    const db = await getDb();

    // A Lumen form draft that already became a project (a retried Create
    // Project): return that project rather than creating a second one.
    if (data.draftId) {
      const { quoteDraftStates } = await import("@/server/db/schema");
      const { and, eq, isNotNull } = await import("drizzle-orm");
      const [done] = await db
        .select()
        .from(quoteDraftStates)
        .where(
          and(
            eq(quoteDraftStates.sourceDraftId, data.draftId),
            eq(quoteDraftStates.targetKind, "quote"),
            isNotNull(quoteDraftStates.projectId),
          ),
        )
        .limit(1);
      if (done?.projectId && done.quoteId) {
        const [p] = await db
          .select({ referenceCode: projects.referenceCode })
          .from(projects)
          .where(eq(projects.id, done.projectId))
          .limit(1);
        if (p)
          return {
            projectId: done.projectId,
            quoteId: done.quoteId,
            referenceCode: p.referenceCode,
            failedAttachments: [],
          };
      }
    }

    // Ensure a pricing-settings singleton row exists (needed to compute totals below).
    const existingSettings = await db.select().from(pricingSettings).limit(1);
    if (existingSettings.length === 0) {
      await db.insert(pricingSettings).values({});
    }

    // 1. Create project
    //
    //    `sheetRevision`/`projectedRevision` both start at 1: the line items
    //    below are projected from this exact sheet, so the project is born
    //    consistent and `ensureSheetIdentity` has nothing to repair.
    const referenceCode = generateReferenceCode(data.city);
    const columns = projectColumnsFromIntake(data);
    const [project] = await db
      .insert(projects)
      .values({
        ...columns,
        referenceCode,
        status: "new",
        sheetRevision: 1,
        projectedRevision: 1,
      })
      .returning();

    // 2. Create quote
    const quoteNumber = `Q-${String(project.id).padStart(5, "0")}`;
    const validUntil = new Date();
    validUntil.setDate(validUntil.getDate() + 90);

    const [quote] = await db
      .insert(quotes)
      .values({
        projectId: project.id,
        quoteNumber,
        status: "draft",
        estimatorName: data.estimatorName,
        estimatorEmail: data.estimatorEmail,
        validUntil: validUntil.toISOString().slice(0, 10),
        notes: data.notes,
        customColumns: JSON.stringify(data.customColumns ?? []),
      })
      .returning();

    // 2b. A Lumen form draft's completeness travels with it: open issues
    //     become the new quote's readiness state (so send/finalize stays
    //     guarded), and its source documents become the project's. Not
    //     best-effort — losing this would make an incomplete quote look
    //     ready, so a failure fails the creation.
    if (data.draftId) {
      const { transferDraftCompleteness } = await import(
        "@/server/quoteReadiness"
      );
      await transferDraftCompleteness({
        draftId: data.draftId,
        projectId: project.id,
        quoteId: quote.id,
      });
    }

    // 3. Fixture + equipment line items, projected from the sheet.
    //
    //    The same `projectLineItems` the server uses for every later write,
    //    so a project's first line items and its hundredth are produced by
    //    identical code — and each carries the `sheet_row_id` that keeps its
    //    database id stable from here on.
    const { projectLineItems } = await import("@/lib/sheetModel");
    const projected = projectLineItems(sheetFromIntake(data));
    const toInsert =
      projected.length > 0
        ? projected
        : data.allowEmptyQuote
          ? []
          : [fallbackProjectedRow()];
    if (toInsert.length > 0)
      await db.insert(lineItems).values(
        toInsert.map((row) => ({
          quoteId: quote.id,
          sheetRowId: row.sheetRowId,
          kind: row.kind,
          sortOrder: row.sortOrder,
          description: row.description,
          ledRetrofit: row.ledRetrofit,
          qty: row.qty,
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
          rateStatus: (row.rateStatus ?? null) as never,
          tab: (row.tab ?? null) as never,
          sectionPath: row.sectionPath ?? null,
        })),
      );

    // 4. Attachments
    const failedAttachments = await attachIntakeFiles(data, project.id);

    // 5. Totals
    const grandTotal = await recomputeQuoteTotals(quote.id, columns.model);

    /**
     * 5b. Open the history.
     *
     * Without this the log began at the first edit, so a quote whose figures
     * were questioned later could show who changed a number and never what
     * it was created as, by whom, or on what basis — and a project nobody
     * had edited yet had an empty history, which reads as "nothing is being
     * recorded" rather than "nothing has changed".
     *
     * Best-effort, like every other write in this function after the project
     * row itself: a history that fails must never fail the project.
     */
    const { writeAuditChangeSet } = await import("@/server/auditLog");
    const { projectCreationEntries } = await import("@/lib/auditEntries");
    await writeAuditChangeSet({
      quoteId: quote.id,
      source: "form",
      entries: projectCreationEntries(sheetFromIntake(data), {
        referenceCode,
        quoteNumber,
        lineCount: projected.length,
        grandTotal,
      }),
    });

    // 6. If this sheet started from an AI draft, record what was actually
    //    submitted against it. Best-effort: instrumentation must never be able
    //    to fail a project the estimator just created.
    if (data.aiSuggestionId) {
      const { attachSuggestionOutcome } = await import(
        "@/server/aiSuggestionLog"
      );
      await attachSuggestionOutcome({
        suggestionId: data.aiSuggestionId,
        projectId: project.id,
        finalValue: {
          lineItems: data.lineItems,
          additionalItems: data.additionalItems,
          materialSupplyMode: data.materialSupplyMode,
          internalLaborRate: data.internalLaborRate,
        },
      });
    }

    /**
     * Carry the form's chat over from the draft to the project.
     *
     * Last, and deliberately un-awaited for correctness rather than speed:
     * `adoptDraftChat` swallows its own failures, because a conversation that
     * doesn't follow is a pity and a project that doesn't get created because
     * of one is a disaster.
     */
    if (data.draftId) {
      // Drawing reads made on the form, and the PDFs they read, move to the
      // project with their review state intact.
      try {
        const { files, takeoffRuns } = await import("@/server/db/schema");
        const { eq } = await import("drizzle-orm");
        await db
          .update(files)
          .set({ projectId: project.id, draftId: null })
          .where(eq(files.draftId, data.draftId));
        await db
          .update(takeoffRuns)
          .set({ projectId: project.id, draftId: null })
          .where(eq(takeoffRuns.draftId, data.draftId));
      } catch (err) {
        console.error("[createProjectFromIntake] drawing reads not moved", err);
      }
      const { adoptDraftChat } = await import("@/services/db/lumenChatService");
      await adoptDraftChat({ draftId: data.draftId, projectId: project.id });
    }

    return {
      projectId: project.id,
      quoteId: quote.id,
      referenceCode,
      failedAttachments,
    };
  });

// ---------------------------------------------------------------------------
// Load the form again for an existing project
// ---------------------------------------------------------------------------

export type ProjectIntakeForEdit = {
  projectId: number;
  projectName: string;
  quoteId: number;
  quoteNumber: string;
  /** True when the quote has already been sent — rebuilding is blocked then. */
  quoteSent: boolean;
  snapshot: IntakeSnapshot;
  /**
   * The version the snapshot was saved at. The form uses it to top the sheet up
   * with columns added since, without reinstating any the user removed. A
   * reconstructed snapshot reports version 1, since the columns it is rebuilt
   * from were stored by whatever version created the project.
   */
  snapshotVersion: number;
  /**
   * True when no saved form existed and the values below were rebuilt from the
   * project's stored columns and line items instead — close, but the exact
   * keystrokes (blank rows, formula text on custom columns) can't be recovered.
   */
  reconstructed: boolean;
  /**
   * The sheet revision this form was loaded at.
   *
   * Sent straight back as `baseRevision` when the form is saved, so a save
   * built on a sheet somebody has since changed on the quote is refused
   * instead of silently reverting them.
   */
  sheetRevision: number;
  /**
   * Set when this project's sheet was rebuilt to match its quote, so the form
   * can say "Updated to match changes made on the quote." once.
   */
  reconciledAt: string | null;
};

/**
 * Which side wins when the project's own columns and its line items disagree.
 *
 *  - `"projectColumns"` (the default) — the columns win. Right for a project
 *    with no snapshot at all: the columns ARE the form's last saved state, and
 *    the line items were projected from them.
 *  - `"lineItems"` — the LINES win, for every value they can express. Used by
 *    reconciliation, where the two have provably diverged because somebody
 *    edited the quote after the last form save. The quote is what the customer
 *    may have been sent, so a budget changed there must not be reverted to the
 *    stale project column, and an equipment line added there must not vanish.
 */
export type SnapshotPreference = "projectColumns" | "lineItems";

export type ReconstructOptions = {
  prefer?: SnapshotPreference;
};

/**
 * Which `sheet_row_id` the rebuilt sheet gives each line item.
 *
 * Built DURING reconstruction, because that is the only point at which the
 * mapping is known for certain — the alternative, stamping by position after
 * the fact, silently mis-assigns ids whenever the stored order differs from
 * projection order (equipment interleaved between fixtures is enough) and
 * gives up entirely whenever the counts differ.
 *
 * Keyed by line item id. A line absent from this map could not be mapped at
 * all, and reconciliation must never delete one — see `ensureSheetIdentity`.
 */
export type SheetRowIdentity = Map<number, string>;

export type ReconstructedSnapshot = {
  snapshot: IntakeSnapshot;
  identity: SheetRowIdentity;
};

/**
 * Best-effort form for a project saved before intake snapshots existed. Every
 * value here comes from a real column or line item, so the numbers are right;
 * what can't be recovered is anything the form never persisted (an empty grid
 * row, a formula column's expression).
 *
 * Exported as `reconstructIntakeSnapshot` because `ensureSheetIdentity` needs
 * it for the two legacy cases: a project with no snapshot at all, and one
 * whose snapshot has diverged from its quote. Its row ids
 * (`row-restored-<lineItemId>` / `item-restored-<lineItemId>`) are derived
 * from the line items themselves, which is exactly what makes them usable as
 * `sheet_row_id`s — the sheet it produces already matches the rows it came
 * from.
 */
export function reconstructIntakeSnapshot(
  project: Parameters<typeof reconstructSnapshot>[0],
  quote: Parameters<typeof reconstructSnapshot>[1],
  items: Parameters<typeof reconstructSnapshot>[2],
  opts?: ReconstructOptions,
): IntakeSnapshot {
  return reconstructSnapshot(project, quote, items, opts).snapshot;
}

/**
 * The same reconstruction, plus the line-item → `sheet_row_id` map.
 *
 * Separate entry point rather than a changed return type so the many callers
 * that only want the form keep reading as they did.
 */
export function reconstructIntakeSnapshotWithIdentity(
  project: Parameters<typeof reconstructSnapshot>[0],
  quote: Parameters<typeof reconstructSnapshot>[1],
  items: Parameters<typeof reconstructSnapshot>[2],
  opts?: ReconstructOptions,
): ReconstructedSnapshot {
  return reconstructSnapshot(project, quote, items, opts);
}

/**
 * The line-item shape reconstruction reads. Named so the two helpers below
 * and `ensureSheetIdentity`'s rescue path share one definition.
 */
export type RestorableLineItem = {
  id: number;
  kind: string;
  description: string;
  ledRetrofit: string | null;
  qty: number;
  laborCostPer: string | null;
  laborMinutesPerFixture: string | number | null;
  materialCostPer: string | null;
  materialMarkupPct: string | null;
  miscCostPer: string | null;
  recyclingCostPer: string | null;
  wattsBefore: number | null;
  wattsAfter: number | null;
  incentivePerFixture: string | null;
  unitPrice: string | null;
  customFields: string;
  notes: string | null;
  /** Optional so older callers/tests that build this by hand still compile. */
  taxChoice?: string | null;
  taxRatePct?: string | null;
  csi?: string | null;
  dwg?: string | null;
  details?: string | null;
  calcText?: string | null;
  unitHours?: string | null;
  rateSource?: string | null;
  rateStatus?: string | null;
  tab?: string | null;
  sectionPath?: string | null;
};

/**
 * One fixture line read back into a grid row.
 *
 * Exported because reconciliation's rescue path needs to turn a line it could
 * not otherwise place into a row, and two copies of this mapping would drift.
 */
export function restoredRowFromLineItem(
  li: RestorableLineItem,
  laborRate: number,
): IntakeSnapshot["rows"][number] {
  let customFields: Record<string, string> = {};
  try {
    customFields = JSON.parse(li.customFields) as Record<string, string>;
  } catch {
    // Unreadable custom values — the row opens with those cells blank.
  }
  // Labor minutes weren't always stored; derive them back from the $ rate.
  //
  // Kept to 2dp rather than rounded: the quote's Labor $/ea edits land here as
  // fractional minutes ($104 at $100/hr is 62.4), and rounding would silently
  // move the figure the estimator typed.
  const minutes =
    li.laborMinutesPerFixture != null
      ? num(li.laborMinutesPerFixture)
      : laborRate > 0
        ? Math.round((num(li.laborCostPer) / laborRate) * 60 * 100) / 100
        : 0;
  return {
    id: restoredRowId(li.id),
    description: li.description ?? "",
    ledRetrofit: li.ledRetrofit ?? "",
    qty: num(li.qty),
    // Read straight back, nulls intact — so wattage entered on the quote (or
    // by Lumen) is still there when the form is reopened, instead of being
    // blanked by the next save.
    wattsBefore: li.wattsBefore ?? null,
    wattsAfter: li.wattsAfter ?? null,
    laborMinutes: minutes,
    materialCost: num(li.materialCostPer),
    // Stored as a decimal (0.25), shown in the form as a percentage (25).
    markupPct:
      li.materialMarkupPct != null
        ? Math.round(num(li.materialMarkupPct) * 10000) / 100
        : 0,
    miscCost: num(li.miscCostPer),
    recyclingCost: num(li.recyclingCostPer),
    incentivePerFixture: num(li.incentivePerFixture),
    customFields,
    notes: li.notes ?? "",
    ...(li.tab === "electrical" ||
    li.tab === "fire_alarm" ||
    li.tab === "communications"
      ? {
          tab: li.tab,
          csi: li.csi ?? null,
          dwg: li.dwg ?? null,
          details: li.details ?? null,
          calcText: li.calcText ?? null,
          rateSource: li.rateSource ?? null,
          rateStatus: (li.rateStatus ??
            null) as IntakeSnapshot["rows"][number]["rateStatus"],
          sectionPath: li.sectionPath ?? null,
          laborMinutes:
            li.unitHours != null
              ? Math.round(num(li.unitHours) * 60 * 10000) / 10000
              : minutes,
          unresolvedRates: [
            li.materialCostPer == null ? "materialCost" : "",
            li.unitHours == null && li.laborMinutesPerFixture == null
              ? "laborMinutes"
              : "",
          ]
            .filter(Boolean)
            .join(","),
        }
      : {}),
    ...(li.taxChoice === "none"
      ? { taxChoice: "none" as const }
      : li.taxChoice === "custom"
        ? { taxChoice: "custom" as const, taxRatePct: li.taxRatePct ?? null }
        : {}),
  };
}

/** One equipment line read back into an additional overall item. */
export function restoredItemFromLineItem(
  li: RestorableLineItem,
): IntakeSnapshot["additionalItems"][number] {
  const [label, notes] = splitLabelNotes(li.description ?? "");
  return {
    id: restoredItemId(li.id),
    label,
    amount: num(li.unitPrice) * (num(li.qty) || 1),
    notes,
  };
}

function reconstructSnapshot(
  project: {
    name: string;
    customer: string;
    address: string;
    buildingUnit: string | null;
    city: string;
    state: string;
    postalCode: string | null;
    country: string | null;
    createdBy: string | null;
    notes: string | null;
    contactPerson: string | null;
    contactEmail: string | null;
    buildingType: string | null;
    utilityCompany: string | null;
    scope: string | null;
    internalLaborRate: string | null;
    estimateMarkups?: string | null;
    materialSupplyMode: string | null;
    incentivesEnabled: boolean;
    incentiveAmount: string | null;
    incentiveProgramName: string | null;
    energyRatePerKwh: string | null;
    annualOperatingHours: number | null;
    incentivePerWatt: string | null;
    salesTaxPct: string | null;
    taxMode?: string | null;
    equipmentBudget: string | null;
    equipmentBudgetNotes: string | null;
    dumpsterBudget: string | null;
    dumpsterBudgetNotes: string | null;
    sampleBudget: string | null;
    sampleBudgetNotes: string | null;
    miscCostsBudget: string | null;
    miscCostsNotes: string | null;
    additionalItems: string;
  },
  quote: {
    estimatorName: string | null;
    estimatorEmail: string | null;
    customColumns: string;
  },
  items: {
    id: number;
    kind: string;
    description: string;
    ledRetrofit: string | null;
    qty: number;
    laborCostPer: string | null;
    laborMinutesPerFixture: string | number | null;
    materialCostPer: string | null;
    materialMarkupPct: string | null;
    miscCostPer: string | null;
    recyclingCostPer: string | null;
    wattsBefore: number | null;
    wattsAfter: number | null;
    incentivePerFixture: string | null;
    unitPrice: string | null;
    customFields: string;
    notes: string | null;
  }[],
  opts: ReconstructOptions = {},
): ReconstructedSnapshot {
  const preferLines = opts.prefer === "lineItems";
  const laborRate = num(project.internalLaborRate) || 100;
  /** line item id → the `sheet_row_id` the sheet below gives it. */
  const identity: SheetRowIdentity = new Map();

  let columns: IntakeSnapshot["columns"] = [];
  try {
    const parsed = JSON.parse(quote.customColumns) as CustomColumn[];
    columns = (parsed ?? []).map((c) => ({
      key: c.key,
      label: c.label,
      type: c.type ?? "text",
      formula: c.formula ?? "",
      format: c.format ?? "number",
      // Kept so a reopened sheet still knows which column feeds what. A quote
      // saved before columns were configurable has none, and the form seeds
      // the standard set back in when it loads.
      ...(c.role ? { role: c.role } : {}),
      // The width the column was dragged to, so a reopened sheet looks the
      // same as it was left.
      ...(c.width ? { width: c.width } : {}),
    }));
  } catch {
    // Unreadable column config — the grid just opens without custom columns.
  }

  const rows: IntakeSnapshot["rows"] = items
    .filter((li) => li.kind === "fixture")
    .map((li) => {
      // A fixture row's id IS its `sheet_row_id` (see `projectLineItems`), so
      // this mapping is exact whatever order the stored rows happen to be in.
      // Recorded even for a qty-0 line: the row stays on the sheet so the
      // estimator can see it, and the projection skipping it is correct.
      identity.set(li.id, restoredRowId(li.id));
      return restoredRowFromLineItem(li, laborRate);
    });

  // Equipment rows are budgets/extra items flattened at create time. Match the
  // four known budget labels back to their fields; anything else was an
  // "additional overall item".
  const budgetLabels: Record<string, keyof IntakeSnapshot> = {
    "Equipment Budget": "equipmentBudget",
    "Dumpster Budget": "dumpsterBudget",
    "Sample Budget": "sampleBudget",
    "Misc. Costs": "miscCostsBudget",
  };
  const notesFieldFor: Record<string, keyof IntakeSnapshot> = {
    "Equipment Budget": "equipmentBudgetNotes",
    "Dumpster Budget": "dumpsterBudgetNotes",
    "Sample Budget": "sampleBudgetNotes",
    "Misc. Costs": "miscCostsNotes",
  };

  /** Label ➜ budget key, so a budget line can be given its `budget:<key>` id. */
  const budgetKeyFor: Record<string, BudgetKey> = {};
  for (const key of Object.keys(BUDGET_LABEL) as BudgetKey[]) {
    budgetKeyFor[BUDGET_LABEL[key]] = key;
  }

  const budgets: Record<string, number> = {};
  const budgetNotes: Record<string, string> = {};
  /** Non-budget equipment lines, each still paired with the line it came from. */
  const scraped: {
    lineId: number;
    item: IntakeSnapshot["additionalItems"][number];
  }[] = [];
  /** Equipment lines whose budget label was already claimed by another line. */
  const takenBudgets = new Set<BudgetKey>();

  for (const li of items) {
    if (li.kind !== "equipment") continue;
    const restored = restoredItemFromLineItem(li);
    const { label, amount, notes } = restored;
    const budgetKey = budgetKeyFor[label];
    /**
     * A budget label seen twice can only be mapped once — `budget:<key>` is
     * derived from the field, not the row, so the second line has no id of
     * its own. Rather than let it fall out of the sheet and be deleted, it is
     * carried as an additional item, which keeps both its amount and its id.
     */
    if (budgetKey && !takenBudgets.has(budgetKey)) {
      takenBudgets.add(budgetKey);
      budgets[String(budgetLabels[label])] = amount;
      budgetNotes[String(notesFieldFor[label])] = notes;
      identity.set(li.id, budgetRowId(budgetKey));
    } else {
      scraped.push({ lineId: li.id, item: restored });
      identity.set(li.id, additionalRowId(restored.id));
    }
  }

  // Anything the project stored directly wins over what we scraped off the
  // rows — except under `prefer: "lineItems"`, where the lines ARE the answer.
  let storedAdditional: IntakeSnapshot["additionalItems"] = [];
  try {
    const parsed = JSON.parse(project.additionalItems) as AdditionalItem[];
    storedAdditional = (parsed ?? []).map((it, i) => ({
      /**
       * The stored id, when there is one.
       *
       * It is what the matching line item's `sheet_row_id` was derived from
       * (`additional:<id>`), so keeping it is what lets a rebuilt sheet line
       * up with the rows it projected. `item-stored-<index>` is the fallback
       * for rows written before the id was persisted — it matches nothing,
       * but it is stable within one rebuild, which is all it ever was.
       */
      id: it.id || `item-stored-${i}`,
      label: it.label ?? "",
      amount: num(it.amount),
      notes: it.notes ?? "",
    }));
  } catch {
    // Unreadable list — fall back to what the equipment rows told us.
  }

  /**
   * The additional items the sheet will actually carry, and the ids the lines
   * behind them must be stamped with.
   *
   * When the stored list wins, its ids are the ones the projection will emit,
   * so each scraped line has to be re-pointed at the stored item it became —
   * matched on label and amount, first unclaimed wins. A scraped line that
   * matches nothing stored is APPENDED rather than dropped: the alternative is
   * an unmapped line, which the projection would delete.
   */
  const useStoredAdditional = !preferLines && storedAdditional.length > 0;
  const finalAdditional: IntakeSnapshot["additionalItems"] = useStoredAdditional
    ? [...storedAdditional]
    : scraped.map((s) => s.item);

  if (useStoredAdditional) {
    const claimed = new Set<number>();
    for (const { lineId, item } of scraped) {
      const match = finalAdditional.findIndex(
        (stored, i) =>
          !claimed.has(i) &&
          stored.label === item.label &&
          Math.abs(stored.amount - item.amount) < 0.005,
      );
      if (match === -1) {
        // Nothing stored corresponds to this line, so the line is the only
        // record of it. Keep it (and its own id, already in `identity`).
        finalAdditional.push(item);
        continue;
      }
      claimed.add(match);
      identity.set(lineId, additionalRowId(finalAdditional[match].id));
    }
  }

  const mode = (project.materialSupplyMode ??
    "material_supply") as IntakeSnapshot["materialMode"];

  /**
   * A budget amount, from whichever side wins.
   *
   * Under `prefer: "lineItems"` the budget-labelled equipment lines are the
   * answer even when there is no such line — a budget removed on the quote is
   * genuinely 0 now, and falling back to the stale project column is exactly
   * the revert this option exists to stop.
   */
  const budgetAmount = (field: string, column: string | null): number => {
    if (preferLines) return budgets[field] ?? 0;
    return column != null ? num(column) : (budgets[field] ?? 0);
  };
  const budgetNote = (field: string, column: string | null): string => {
    if (preferLines) return budgetNotes[field] ?? column ?? "";
    return column ?? budgetNotes[field] ?? "";
  };

  const snapshot: IntakeSnapshot = {
    projectName: project.name ?? "",
    customer: project.customer ?? "",
    estimatorName: quote.estimatorName ?? project.createdBy ?? "",
    estimatorEmail: quote.estimatorEmail ?? "",
    address: project.address ?? "",
    buildingUnit: project.buildingUnit ?? "",
    city: project.city ?? "",
    state: project.state ?? "IL",
    postalCode: project.postalCode ?? "",
    country: project.country ?? "United States",
    contactPerson: project.contactPerson ?? "",
    contactEmail: project.contactEmail ?? "",
    buildingType: project.buildingType ?? "",
    utilityCompany: project.utilityCompany ?? "",
    scope: project.scope ?? "",
    internalLaborRate: laborRate,
    estimateMarkups: project.estimateMarkups ?? "[]",
    materialMode: mode,
    incentivesEnabled: Boolean(project.incentivesEnabled),
    incentiveAmount: num(project.incentiveAmount),
    incentiveProgramName: project.incentiveProgramName ?? "",
    /**
     * Read straight back, nulls intact: a project with no override has none,
     * and collapsing that to 0 would silently re-price it at $0.00/W.
     */
    energyRatePerKwh:
      project.energyRatePerKwh != null ? num(project.energyRatePerKwh) : null,
    annualOperatingHours:
      project.annualOperatingHours != null
        ? num(project.annualOperatingHours)
        : null,
    incentivePerWatt:
      project.incentivePerWatt != null ? num(project.incentivePerWatt) : null,
    /** Null stays null: no rate set is not a rate of zero. */
    salesTaxPct: project.salesTaxPct != null ? num(project.salesTaxPct) : null,
    taxMode: project.taxMode === "item" ? "item" : "project",
    equipmentBudget: budgetAmount("equipmentBudget", project.equipmentBudget),
    equipmentBudgetNotes: budgetNote(
      "equipmentBudgetNotes",
      project.equipmentBudgetNotes,
    ),
    dumpsterBudget: budgetAmount("dumpsterBudget", project.dumpsterBudget),
    dumpsterBudgetNotes: budgetNote(
      "dumpsterBudgetNotes",
      project.dumpsterBudgetNotes,
    ),
    sampleBudget: budgetAmount("sampleBudget", project.sampleBudget),
    sampleBudgetNotes: budgetNote(
      "sampleBudgetNotes",
      project.sampleBudgetNotes,
    ),
    miscCostsBudget: budgetAmount("miscCostsBudget", project.miscCostsBudget),
    miscCostsNotes: budgetNote("miscCostsNotes", project.miscCostsNotes),
    additionalItems: finalAdditional,
    note: project.notes ?? "",
    columns,
    rows,
    attachedFiles: [],
  };

  return { snapshot, identity };
}

export const getProjectIntake = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<ProjectIntakeForEdit> => {
    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems, files } = await import(
      "@/server/db/schema"
    );
    const { eq, asc } = await import("drizzle-orm");
    const db = await getDb();

    /**
     * Bring the project up to the sheet-owns-pricing model before reading it.
     *
     * This is what makes reopening the form show the quote's current values:
     * a project whose quote was edited before this shipped has its sheet
     * rebuilt from the quote here, and a project whose projection lagged a
     * torn write is re-projected. Idempotent and cheap once done, so the
     * common case costs two reads.
     *
     * Best-effort: a project that cannot be reconciled must still open in the
     * form. It would open with stale values, which is what happened before —
     * not worse.
     */
    try {
      const { ensureSheetIdentity } = await import(
        "@/services/db/sheetWriteService"
      );
      await ensureSheetIdentity(projectId);
    } catch (err) {
      console.error("[getProjectIntake] ensureSheetIdentity failed", err);
    }

    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) throw new Error(`Project ${projectId} not found`);

    const [quote] = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, projectId))
      .orderBy(asc(quotes.id))
      .limit(1);
    if (!quote) throw new Error(`Project ${projectId} has no quote yet`);

    const items = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.quoteId, quote.id))
      .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

    let snapshot: IntakeSnapshot | null = null;
    let reconstructed = true;
    // A reconstructed sheet is built from `quotes.customColumns`, which was
    // written by whatever version created the project, so it reads as the
    // oldest version and gets topped up with any columns added since.
    let snapshotVersion = 1;
    if (project.intakeSnapshot) {
      try {
        snapshot = JSON.parse(project.intakeSnapshot) as IntakeSnapshot;
        reconstructed = false;
        // A snapshot written before versioning existed reads as version 1.
        snapshotVersion = project.intakeSnapshotVersion ?? 1;
      } catch {
        // Corrupt snapshot — fall back to rebuilding from the real rows rather
        // than opening an empty form over a real project.
        snapshot = null;
      }
    }
    if (!snapshot) {
      snapshot = reconstructSnapshot(project, quote, items).snapshot;
    }

    /**
     * The five customer-facing details always come from the PROJECT ROW,
     * never the snapshot — the same rule as the attachments below.
     *
     * They are editable on the quote page as well as here, so the columns
     * are the live truth and the snapshot is only this form's last memory
     * of them. Reading the snapshot would reopen the form showing a value
     * the quote has since moved on from.
     */
    const { PROJECT_DETAIL_FIELDS } = await import("@/lib/projectDetails");
    for (const field of PROJECT_DETAIL_FIELDS) {
      snapshot[field] = (project[field] as string | null) ?? "";
    }

    // Attachments always come from the live `files` rows, never the snapshot:
    // files can be added or removed elsewhere (the Audits page) after a save.
    const projectFiles = await db
      .select()
      .from(files)
      .where(eq(files.projectId, projectId));
    snapshot.attachedFiles = projectFiles.map((f) => ({
      fileId: f.id,
      s3Key: f.s3Key,
      filename: f.filename,
      size: f.size,
      mimeType: "application/octet-stream",
    }));

    // A restored grid must always have at least one editable row.
    if (!snapshot.rows || snapshot.rows.length === 0) {
      snapshot.rows = [
        {
          id: "row-restored-empty",
          description: "",
          ledRetrofit: "",
          qty: 1,
          wattsBefore: null,
          wattsAfter: null,
          laborMinutes: 0,
          materialCost: 0,
          markupPct: 15,
          miscCost: 0,
          recyclingCost: 0,
          incentivePerFixture: 0,
          customFields: {},
          notes: "",
        },
      ];
    }

    return {
      projectId: project.id,
      projectName: project.name,
      quoteId: quote.id,
      quoteNumber: quote.quoteNumber,
      quoteSent: quote.status === "sent",
      snapshot,
      snapshotVersion,
      reconstructed,
      sheetRevision: project.sheetRevision,
      reconciledAt: project.sheetReconciledAt
        ? new Date(project.sheetReconciledAt).toISOString()
        : null,
    };
  });

// ---------------------------------------------------------------------------
// Rebuild an existing project + quote from the edited form
// ---------------------------------------------------------------------------

export type UpdateProjectIntakeInput = {
  projectId: number;
  /** Idempotency key for the sheet write + its change history. */
  requestId?: string | null;
  payload: ProjectIntakePayload;
  /** Attachments the user removed while editing — deleted from the project. */
  removedFileIds?: number[];
  /**
   * The sheet revision the form was opened at.
   *
   * The form is the one editor that works on a whole copy of the sheet
   * offline, so it is the one that can be stale. Sending it back lets the
   * save be refused when somebody has changed the quote in the meantime,
   * instead of silently reverting them — the exact bug this whole change
   * exists to fix, in the opposite direction.
   *
   * Optional only for a caller that predates it; without it the save wins
   * unconditionally, which is the old behaviour.
   */
  baseRevision?: number | null;
};

export const updateProjectFromIntake = createServerFn({ method: "POST" })
  .inputValidator((input: UpdateProjectIntakeInput) => input)
  .handler(async ({ data }): Promise<ProjectIntakeResult> => {
    const { requireViewer } = await import("@/server/viewer");
    /**
     * The acting user, from the session. The audit row below used to be
     * stamped with `payload.estimatorName` — a field the request body
     * chooses, which is the same defect as trusting a client-supplied
     * `userName`.
     */
    const access = await requireViewer("rebuild a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, files } = await import("@/server/db/schema");
    const { eq, asc, inArray } = await import("drizzle-orm");
    const db = await getDb();

    // Reconcile before anything else, so the revision compared against below
    // is the one the form will be measured by, and a legacy project's sheet
    // exists to be replaced.
    const { applySheetOpsToProject, ensureSheetIdentity, viewerActor } =
      await import("@/services/db/sheetWriteService");
    await ensureSheetIdentity(data.projectId);

    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, data.projectId))
      .limit(1);
    if (!project) throw new Error(`Project ${data.projectId} not found`);

    const [quote] = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, data.projectId))
      .orderBy(asc(quotes.id))
      .limit(1);
    if (!quote) throw new Error(`Project ${data.projectId} has no quote`);

    /**
     * Refuse a stale save BEFORE doing anything at all.
     *
     * `applySheetOpsToProject` checks this too — it has to, since it is the
     * single write path — but by then a version snapshot would already have
     * been taken below, leaving a spurious entry in Version history for a
     * save that never happened.
     */
    if (
      data.baseRevision != null &&
      data.baseRevision !== project.sheetRevision
    ) {
      const { SheetChangedError } = await import(
        "@/services/db/sheetWriteService"
      );
      const { quoteAuditLog } = await import("@/server/db/schema");
      const { desc } = await import("drizzle-orm");
      const [latest] = await db
        .select()
        .from(quoteAuditLog)
        .where(eq(quoteAuditLog.quoteId, quote.id))
        .orderBy(desc(quoteAuditLog.createdAt))
        .limit(1);
      throw new SheetChangedError({
        changedBy: latest?.userName ?? null,
        changedAt: latest?.createdAt
          ? new Date(latest.createdAt).toISOString()
          : null,
        currentRevision: project.sheetRevision,
        baseRevision: data.baseRevision,
      });
    }

    // 1. Keep a version of the quote as it stands, so a rebuild is undoable
    //    from the existing Version history panel. Never blocks the rebuild.
    try {
      const { saveQuoteSnapshotFor } = await import(
        "@/services/db/snapshotService"
      );
      await saveQuoteSnapshotFor(quote.id);
    } catch (err) {
      console.error("[updateProjectFromIntake] snapshot failed", err);
    }

    // 2. Project columns are written by the sheet write in step 4, which
    //    derives them from the sheet itself — one place, so the project row
    //    and the snapshot cannot say different things about the labour rate.

    // 3. Quote header
    await db
      .update(quotes)
      .set({
        estimatorName: data.payload.estimatorName,
        estimatorEmail: data.payload.estimatorEmail,
        notes: data.payload.notes,
        customColumns: JSON.stringify(data.payload.customColumns ?? []),
        updatedAt: new Date(),
      })
      .where(eq(quotes.id, quote.id));

    // 4. Replace the sheet, and let the projection update the line items.
    //
    //    This used to be `DELETE every line, then INSERT from the payload`,
    //    which handed every line item a brand-new id on every save — orphaning
    //    any pending Lumen op, audit row or approval pointing at one — and,
    //    because the payload came from a snapshot nothing on the quote side
    //    updated, silently reverted every quote-side edit made since the form
    //    was opened. Now the sheet is written first and `line_items` are
    //    UPSERTed from it by `sheet_row_id`, so ids survive and the revision
    //    guard above refuses a save built on a stale sheet.
    /**
     * The five customer-facing details are merged BEFORE the sheet write,
     * so the snapshot it stores carries the resolved value.
     *
     * Without this the snapshot keeps the form's stale copy while the
     * column holds the quote-side edit, and the form reopens showing
     * something the quote disagrees with.
     */
    const priorSnapshot = (() => {
      if (!project.intakeSnapshot) return null;
      try {
        return JSON.parse(project.intakeSnapshot) as Partial<IntakeSnapshot>;
      } catch {
        return null;
      }
    })();
    const { changedProjectDetails, PROJECT_DETAIL_FIELDS } = await import(
      "@/lib/projectDetails"
    );
    const detailChanges = changedProjectDetails(data.payload, priorSnapshot);
    const resolvedDetails: Record<string, string> = {};
    for (const field of PROJECT_DETAIL_FIELDS) {
      resolvedDetails[field] =
        field in detailChanges
          ? (detailChanges[field] ?? "")
          : ((project[field] as string | null) ?? "");
    }

    await applySheetOpsToProject({
      projectId: data.projectId,
      ops: [],
      replaceSheet: {
        ...sheetFromIntake(data.payload),
        ...(resolvedDetails as Pick<
          IntakeSnapshot,
          (typeof PROJECT_DETAIL_FIELDS)[number]
        >),
      },
      baseRevision: data.baseRevision ?? null,
      source: "form",
      userName: access.name,
      actor: viewerActor(access),
      requestId: data.requestId ?? null,
      description:
        "Saved the project form (costing sheet replaced; line items re-projected).",
    });

    /**
     * 4b. Write the five details the sheet does not own.
     *
     * `projectColumnsFromSheet` writes only `SHEET_FIELDS`, so the sheet
     * write above cannot carry these. They are also editable on the quote
     * page, which is why only the fields the FORM changed are written —
     * see `changedProjectDetails`.
     */
    if (Object.keys(detailChanges).length > 0) {
      await db
        .update(projects)
        .set(detailChanges)
        .where(eq(projects.id, data.projectId));
    }

    // 5. Attachments: remove the ones dropped in the form, add the new ones.
    const removed = (data.removedFileIds ?? []).filter((id) =>
      Number.isFinite(id),
    );
    if (removed.length > 0) {
      const rows = await db
        .select()
        .from(files)
        .where(inArray(files.id, removed));
      for (const row of rows) {
        if (row.projectId !== data.projectId || !row.s3Key) continue;
        try {
          const { deleteFile } = await import("@/server/s3/client");
          await deleteFile(row.s3Key);
        } catch {
          // Object already gone or storage unavailable — ignore.
        }
      }
      await db.delete(files).where(inArray(files.id, removed));
    }
    const failedAttachments = await attachIntakeFiles(
      data.payload,
      data.projectId,
    );

    // 6. Totals and the audit entry are both written by the sheet write in
    //    step 4 — one change-set per save, from the one place that knows what
    //    the projection actually did.

    return {
      projectId: project.id,
      quoteId: quote.id,
      referenceCode: project.referenceCode,
      failedAttachments,
    };
  });
