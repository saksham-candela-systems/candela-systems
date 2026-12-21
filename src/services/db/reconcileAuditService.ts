/**
 * src/services/db/reconcileAuditService.ts
 *
 * Checking up on reconciliation, after the fact — and finishing a delete that
 * stopped half-way.
 *
 * ---------------------------------------------------------------------------
 * Why this exists
 * ---------------------------------------------------------------------------
 *
 * `ensureSheetIdentity` reconciles a pre-P2 project the first time anybody
 * opens it, and for a while it did so wrongly: it took budgets and additional
 * items from the project's own columns rather than from the quote's lines, and
 * it stamped `sheet_row_id`s by position. So a budget changed on the quote was
 * reverted, and an equipment line added on the quote was dropped from the
 * rebuilt sheet and then deleted by the projection — along with its itemised
 * `equipment_breakdown`. That is fixed, but reconciliation runs automatically
 * on first access, so wherever the old build was published the damage is
 * already done and nothing on screen says so.
 *
 * The other defect in the same release left `projects` rows with no quote:
 * `deleteProject` removed the quote chain and then failed on the form chat's
 * foreign key. Those projects cannot be opened and cannot be deleted from the
 * projects list, so they need finishing off from somewhere.
 *
 * ---------------------------------------------------------------------------
 * Read-only until somebody asks
 * ---------------------------------------------------------------------------
 *
 * Nothing here repairs anything on its own. An automatic second rewrite of a
 * quote that may already be in front of a customer is the same mistake again,
 * one level up — so the check reports, a person reads it, and only then does
 * `restoreReconciledEquipmentLines` put the missing lines back (as additional
 * items, through the one sheet write path, audited as "system").
 */

import { createServerFn } from "@tanstack/react-start";
import {
  additionalRowId,
  restoredItemId,
  splitLabelNotes,
} from "@/lib/sheetModel";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ReconcileLine = {
  /** The line item id as it was in the saved version. */
  lineItemId: number | null;
  kind: "fixture" | "equipment";
  description: string;
  qty: number;
  /** The comparison amount — see `lineAmount`. */
  amount: number;
};

export type ReconcileChangedLine = ReconcileLine & {
  /** What the same line is worth now. */
  amountNow: number;
};

export type ReconciledProjectReport = {
  projectId: number;
  projectName: string;
  referenceCode: string;
  quoteId: number;
  quoteNumber: string;
  reconciledAt: string;
  /** The version the quote was compared against, if there is one. */
  version: {
    id: number;
    label: string | null;
    createdAt: string;
    lineCount: number;
  } | null;
  /**
   * False when there is no usable saved version from before the
   * reconciliation. Not the same as "nothing changed": it means this project
   * cannot be checked, and reporting it as clean would be a guess.
   */
  comparable: boolean;
  /** Lines in that version that the quote no longer has. */
  removed: ReconcileLine[];
  /** Lines still present whose amount differs from the version. */
  changed: ReconcileChangedLine[];
  /** How many of `removed` this app can put back (equipment lines). */
  restorable: number;
};

export type OrphanProject = {
  projectId: number;
  projectName: string;
  referenceCode: string;
  createdAt: string;
  /** Rows still hanging off it, so whoever deletes knows what goes with it. */
  fileCount: number;
  chatMessageCount: number;
};

// ---------------------------------------------------------------------------
// The comparison
// ---------------------------------------------------------------------------

function n(v: unknown): number {
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * What one line is worth, for the purpose of spotting a change.
 *
 * Deliberately NOT the quote's price. Markup, incentives and the workspace's
 * pricing settings all sit between a line's stored costs and what a customer
 * pays, and re-deriving that here would be a second pricing engine that could
 * disagree with `computeQuote`. This is a fingerprint: the figures the SHEET
 * owns, per line, so that a budget or a cost that moved is visible.
 */
function lineAmount(row: Record<string, unknown>): number {
  const qty = n(row.qty);
  if (row.kind === "equipment") {
    // An equipment line's unit price IS the budget or item amount.
    return round2(n(row.unitPrice) * (qty || 1));
  }
  const perFixture =
    row.unitPriceOverride != null
      ? n(row.unitPriceOverride)
      : n(row.laborCostPer) +
        n(row.materialCostPer) +
        n(row.miscCostPer) +
        n(row.recyclingCostPer);
  return round2(perFixture * qty);
}

function toReconcileLine(row: Record<string, unknown>): ReconcileLine {
  return {
    lineItemId: typeof row.id === "number" ? row.id : null,
    kind: row.kind === "equipment" ? "equipment" : "fixture",
    description: String(row.description ?? ""),
    qty: n(row.qty),
    amount: lineAmount(row),
  };
}

/**
 * Compares a saved version's lines against the quote's lines now.
 *
 * Matched on line item id, because that is what reconciliation was supposed to
 * preserve and what the whole projection model depends on. A line whose id is
 * gone was deleted and reinserted, which for this purpose is the same as
 * removed — its `equipment_breakdown` went with it either way.
 *
 * Exported so it can be tested without a database.
 */
export function compareAgainstVersion(
  versionLines: Record<string, unknown>[],
  currentLines: Record<string, unknown>[],
): { removed: ReconcileLine[]; changed: ReconcileChangedLine[] } {
  const currentById = new Map<number, Record<string, unknown>>();
  const currentByRowId = new Map<string, Record<string, unknown>>();
  for (const row of currentLines) {
    if (typeof row.id === "number") currentById.set(row.id, row);
    if (typeof row.sheetRowId === "string") {
      currentByRowId.set(row.sheetRowId, row);
    }
  }

  const removed: ReconcileLine[] = [];
  const changed: ReconcileChangedLine[] = [];

  for (const row of versionLines) {
    const before = toReconcileLine(row);
    /**
     * By id first, then by the id a RESTORE would have given it.
     *
     * The repair below re-adds a missing line as `item-restored-<lineId>`, so
     * the new row has a different database id but an identity derived from
     * the old one. Without this second lookup a repaired project would go on
     * reporting the same line as missing forever, and the panel would never
     * converge on "nothing to do" — which is the only signal that says the
     * repair worked.
     */
    const now =
      before.lineItemId != null
        ? (currentById.get(before.lineItemId) ??
          currentByRowId.get(
            additionalRowId(restoredItemId(before.lineItemId)),
          ))
        : undefined;
    if (!now) {
      removed.push(before);
      continue;
    }
    const amountNow = lineAmount(now);
    // Half a cent, the same tolerance the sheet comparison uses: a numeric
    // column round-trips through a string and must not register as a change.
    if (Math.abs(amountNow - before.amount) >= 0.005) {
      changed.push({ ...before, amountNow });
    }
  }

  return { removed, changed };
}

function parseVersionLines(json: string): Record<string, unknown>[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  } catch {
    // An unreadable version can't be compared against. Reported as
    // "can't be checked" rather than as "nothing changed".
    return [];
  }
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

/**
 * The report, as a plain function.
 *
 * The restore below needs it too, and a server function calling another over
 * HTTP to reach code in the same process is a round trip for nothing.
 * Permission is the caller's responsibility — both entry points check it.
 */
async function buildReconciledReports(): Promise<ReconciledProjectReport[]> {
  const { getDb } = await import("@/server/dbHandle");
  const { projects, quotes, lineItems, quoteSnapshots } = await import(
    "@/server/db/schema"
  );
  const { and, asc, desc, eq, isNotNull, lt } = await import("drizzle-orm");
  const db = await getDb();

  const rows = await db
    .select({
      projectId: projects.id,
      projectName: projects.name,
      referenceCode: projects.referenceCode,
      reconciledAt: projects.sheetReconciledAt,
    })
    .from(projects)
    .where(isNotNull(projects.sheetReconciledAt))
    .orderBy(desc(projects.sheetReconciledAt));

  const reports: ReconciledProjectReport[] = [];

  for (const row of rows) {
    if (!row.reconciledAt) continue;

    const [quote] = await db
      .select({ id: quotes.id, quoteNumber: quotes.quoteNumber })
      .from(quotes)
      .where(eq(quotes.projectId, row.projectId))
      .orderBy(asc(quotes.id))
      .limit(1);
    // No quote means the OTHER defect — see `listProjectsWithoutQuote`.
    if (!quote) continue;

    /**
     * The last version saved before reconciliation ran.
     *
     * Reconciliation now saves one immediately beforehand, so for anything
     * reconciled by the current build this is exactly the pre-reconcile state.
     * For a project reconciled by the build that shipped without that, the
     * nearest earlier version is the best record that exists — older, so a
     * difference it shows may predate the reconciliation. Its date is reported
     * alongside for exactly that reason.
     */
    const [version] = await db
      .select()
      .from(quoteSnapshots)
      .where(
        and(
          eq(quoteSnapshots.quoteId, quote.id),
          lt(quoteSnapshots.createdAt, row.reconciledAt),
        ),
      )
      .orderBy(desc(quoteSnapshots.createdAt), desc(quoteSnapshots.id))
      .limit(1);

    const current = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.quoteId, quote.id))
      .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

    const versionLines = version
      ? parseVersionLines(version.lineItemsJson)
      : [];
    const comparable = Boolean(version) && versionLines.length > 0;
    const { removed, changed } = comparable
      ? compareAgainstVersion(
          versionLines,
          current as unknown as Record<string, unknown>[],
        )
      : {
          removed: [] as ReconcileLine[],
          changed: [] as ReconcileChangedLine[],
        };

    reports.push({
      projectId: row.projectId,
      projectName: row.projectName,
      referenceCode: row.referenceCode,
      quoteId: quote.id,
      quoteNumber: quote.quoteNumber,
      reconciledAt: new Date(row.reconciledAt).toISOString(),
      version: version
        ? {
            id: version.id,
            label: version.label,
            createdAt: new Date(version.createdAt).toISOString(),
            lineCount: versionLines.length,
          }
        : null,
      comparable,
      removed,
      changed,
      restorable: removed.filter((line) => line.kind === "equipment").length,
    });
  }

  return reports;
}

export const listReconciledProjects = createServerFn({ method: "GET" }).handler(
  async (): Promise<ReconciledProjectReport[]> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("check projects reconciled from the quote");
    return buildReconciledReports();
  },
);

// ---------------------------------------------------------------------------
// The repair, on request only
// ---------------------------------------------------------------------------

export type RestoreResult = {
  projectId: number;
  restored: string[];
  /** The version the amounts came from, for the confirmation message. */
  versionLabel: string | null;
};

export const restoreReconciledEquipmentLines = createServerFn({
  method: "POST",
})
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<RestoreResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("restore lines removed when a project was reconciled");

    /**
     * Re-derived here rather than taken from the request.
     *
     * The browser has the same list, but trusting it would let a caller name
     * any label and any amount and have it written to a quote as a "restore".
     * The only thing this takes from outside is which project.
     */
    const reports = await buildReconciledReports();
    const report = reports.find((r) => r.projectId === projectId);
    if (!report) {
      throw new Error(
        "This project isn't listed as reconciled from the quote, so there is nothing to restore.",
      );
    }

    const missing = report.removed.filter((line) => line.kind === "equipment");
    if (missing.length === 0) {
      return { projectId, restored: [], versionLabel: null };
    }

    const { applySheetOpsToProject } = await import(
      "@/services/db/sheetWriteService"
    );

    /**
     * Each missing line goes back as an additional overall item.
     *
     * Not as a budget, even for one that started as one: the four budgets are
     * single fields, and a budget line that went missing may be a SECOND one
     * whose field is already occupied by whatever the quote carries now.
     * An additional item holds any label and any amount and is the one shape
     * that cannot overwrite something.
     *
     * The id follows the same `item-restored-<lineId>` convention
     * reconstruction uses, so pressing this twice updates the item rather than
     * adding a duplicate.
     */
    const ops = missing.map((line) => {
      const [label, notes] = splitLabelNotes(line.description);
      return {
        type: "upsert_additional_item" as const,
        id:
          line.lineItemId != null
            ? restoredItemId(line.lineItemId)
            : `item-restored-${label.toLowerCase().replace(/\W+/g, "-")}`,
        label,
        amount: line.amount,
        notes,
      };
    });

    const versionLabel = report.version?.label ?? null;
    await applySheetOpsToProject({
      projectId,
      ops,
      // The app repairing its own earlier mistake, not a person making a
      // pricing decision — so it must not be attributed to whoever happened
      // to press the button in Settings.
      source: "system",
      userName: null,
      description: `Restored ${missing.length} equipment line${missing.length === 1 ? "" : "s"} removed when the costing sheet was reconciled${versionLabel ? ` (from ${versionLabel})` : ""}.`,
    });

    return {
      projectId,
      restored: missing.map((line) => line.description),
      versionLabel,
    };
  });

// ---------------------------------------------------------------------------
// Projects left behind by a half-finished delete
// ---------------------------------------------------------------------------

export const listProjectsWithoutQuote = createServerFn({
  method: "GET",
}).handler(async (): Promise<OrphanProject[]> => {
  const { requireViewer } = await import("@/server/viewer");
  await requireViewer("list unfinished deletions");

  const { getDb } = await import("@/server/dbHandle");
  const { projects, quotes, files, lumenMessages } = await import(
    "@/server/db/schema"
  );
  const { count, eq } = await import("drizzle-orm");
  const db = await getDb();

  /**
   * Every project this app creates gets a quote in the same call, so a project
   * without one was never finished being deleted.
   *
   * Two list reads and a diff, rather than a per-project existence check: the
   * number of projects is small and the number of orphans is normally zero, so
   * the per-project reads below almost never run.
   */
  const [allProjects, quotedIds] = await Promise.all([
    db
      .select({
        projectId: projects.id,
        projectName: projects.name,
        referenceCode: projects.referenceCode,
        createdAt: projects.createdAt,
      })
      .from(projects),
    db.select({ projectId: quotes.projectId }).from(quotes),
  ]);

  const hasQuote = new Set(quotedIds.map((q) => q.projectId));
  const orphans: OrphanProject[] = [];

  for (const row of allProjects) {
    if (hasQuote.has(row.projectId)) continue;

    // Counted because "Delete" against a list of names, with no indication of
    // what goes with them, is not a decision anybody can make.
    const [[fileCount], [chatCount]] = await Promise.all([
      db
        .select({ value: count() })
        .from(files)
        .where(eq(files.projectId, row.projectId)),
      db
        .select({ value: count() })
        .from(lumenMessages)
        .where(eq(lumenMessages.projectId, row.projectId)),
    ]);

    orphans.push({
      projectId: row.projectId,
      projectName: row.projectName,
      referenceCode: row.referenceCode,
      createdAt: new Date(row.createdAt).toISOString(),
      fileCount: Number(fileCount.value),
      chatMessageCount: Number(chatCount.value),
    });
  }

  return orphans;
});
