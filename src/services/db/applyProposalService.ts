/**
 * src/services/db/applyProposalService.ts
 *
 * Applies pending proposed ops to the real quote, writes the audit log, saves
 * a snapshot, and clears the applied rows out of the staging table — all in
 * one atomic-ish server action.
 *
 * TWO entry points, ONE path. `applyAllProposals` takes everything pending;
 * `applyPendingChange` takes a single op by its stable id. They both call
 * `applyPendingChanges` below, so an individually approved change goes
 * through exactly the same capability dispatch, sheet write, recompute, audit
 * and snapshot as a whole batch does. A second application path is how the
 * two would end up writing different history for the same op.
 */

import { createServerFn } from "@tanstack/react-start";
import type { PendingChangeBatch, PendingOp } from "@/lib/pendingOps";
import type { SheetOp } from "@/lib/sheetModel";

export type ApplyPendingResult = {
  /** How many staged ops were applied by this call. */
  applied: number;
  /** How many are still pending on the quote afterwards. */
  remaining: number;
};

/**
 * The shared application path.
 *
 * @param selection `null` applies everything pending; a set of change ids
 *   applies only those, in their original order.
 *
 * Not a server function: both callers below establish the viewer first and
 * hand the resolved name in, which is what keeps the acting user out of the
 * request body.
 */
async function applyPendingChanges(opts: {
  quoteId: number;
  userName: string | null;
  selection: Set<string> | null;
}): Promise<ApplyPendingResult> {
  const { quoteId, userName, selection } = opts;

  const { getDb } = await import("@/server/dbHandle");
  const {
    quotes,
    lineItems,
    projects,
    quotePendingChanges,
    quoteAuditLog,
    pricingSettings,
  } = await import("@/server/db/schema");
  const { eq, asc } = await import("drizzle-orm");
  const {
    normalizePendingOpIds,
    flattenPendingChanges,
    pendingChangeDependencies,
    describeDependencyBlock,
  } = await import("@/lib/pendingOps");
  const db = await getDb();

  // 1. Load all pending batches
  const pendingRows = await db
    .select()
    .from(quotePendingChanges)
    .where(eq(quotePendingChanges.quoteId, quoteId))
    .orderBy(asc(quotePendingChanges.createdAt), asc(quotePendingChanges.id));
  if (pendingRows.length === 0) return { applied: 0, remaining: 0 };

  const allBatches: PendingChangeBatch[] = pendingRows.map((r) => {
    const ops = JSON.parse(r.ops) as PendingOp[];
    return {
      id: r.id,
      quoteId: r.quoteId,
      instruction: r.instruction,
      summary: r.summary,
      ops,
      opIds: normalizePendingOpIds(r.id, ops.length, r.opIds),
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy,
    };
  });

  const allChanges = flattenPendingChanges(allBatches);

  /**
   * 1b. Which ops this call is actually applying.
   *
   * An id that is no longer pending is NOT an error: it is the second of two
   * clicks on the same button, or a retry of a call that already landed.
   * Reporting "nothing to do" is the only answer that cannot apply a change
   * twice.
   */
  const selected =
    selection === null
      ? allChanges
      : allChanges.filter((c) => selection.has(c.id));
  if (selected.length === 0) {
    return { applied: 0, remaining: allChanges.length };
  }

  /**
   * 1c. Ordering.
   *
   * A change written on top of another pending change cannot be applied
   * alone — its before-value is the other one's after-value. Refused with the
   * same sentence the button's tooltip shows, rather than quietly dragging
   * the prerequisite along: "nothing applies without user approval" includes
   * the one they did not click.
   */
  if (selection !== null) {
    const dependencies = pendingChangeDependencies(allChanges);
    const byId = new Map(allChanges.map((c) => [c.id, c]));
    for (const change of selected) {
      const unmet = (dependencies.get(change.id)?.requires ?? []).filter(
        (id) => !selection.has(id),
      );
      if (unmet.length === 0) continue;
      const blocked = describeDependencyBlock(
        "accept",
        change,
        new Map([[change.id, { requires: unmet, requiredBy: [] }]]),
        byId,
      );
      throw new Error(blocked ?? "That change depends on another one.");
    }
  }

  const selectedIds = new Set(selected.map((c) => c.id));

  // 2. Load current state
  const quote = await db
    .select()
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .then((r) => r[0]);
  if (!quote) throw new Error(`Quote ${quoteId} not found`);

  // 3. One changeSetId groups all ops approved together
  const changeSetId = crypto.randomUUID();

  type AuditRow = {
    quoteId: number;
    changeSetId: string;
    source: "lumen" | "manual" | "form";
    instruction: string | null;
    userName: string | null;
    opType: string;
    targetId: number | null;
    field: string | null;
    oldValue: string | null;
    newValue: string | null;
    description: string;
  };
  const auditRows: AuditRow[] = [];
  /**
   * Ops that change how the one-page proposal reads rather than what the job
   * costs. Collected here and applied together, because they all write to a
   * single JSON column on the quote.
   */
  const presentationOps: PendingOp[] = [];
  /**
   * Every change to the costing sheet this batch implies.
   *
   * Collected rather than applied per op, then handed to
   * `applySheetOpsToProject` ONCE at step 4c: one approval is one decision,
   * so it should be one sheet revision and one audit change-set, not
   * fifteen of each. It also means a batch is applied to the sheet
   * atomically from the sheet's point of view — ops are validated together
   * and either all take effect or none do.
   */
  const sheetOps: SheetOp[] = [];

  // 4. Apply ops in order
  //
  //    `ensureSheetIdentity` first, so every line has a `sheet_row_id` for
  //    `sheetRowIdFor` to return. Without it a Lumen edit to a legacy
  //    project would refuse rather than reconcile.
  const { applySheetOpsToProject, ensureSheetIdentity } = await import(
    "@/services/db/sheetWriteService"
  );
  await ensureSheetIdentity(quote.projectId);

  const itemsForIdentity = await db
    .select({ id: lineItems.id, sheetRowId: lineItems.sheetRowId })
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId));
  const sheetRowById = new Map(
    itemsForIdentity.map((row) => [row.id, row.sheetRowId]),
  );

  const [projectRow] = await db
    .select({ internalLaborRate: projects.internalLaborRate })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .limit(1);
  const laborRate = Number(projectRow?.internalLaborRate ?? 0) || 0;

  let sortOrderBase = itemsForIdentity.length + 1;
  let addedRowSeed = 0;

  /**
   * Every op is applied by the capability that owns it
   * (`@/services/ai/capabilities`) — dispatch, not a switch. A new
   * capability brings its own write and its own audit line, so this loop
   * never needs a branch added and can never quietly skip an op type it has
   * not heard of.
   *
   * It walks `allChanges`, i.e. the flattened list in proposal order, and
   * skips anything outside the selection — so a single approved op is
   * applied in the position it would have had inside its batch.
   */
  const { capabilityForOp } = await import("@/services/ai/capabilities");

  /** Ops that genuinely took effect, so only they are cleared afterwards. */
  const appliedIds = new Set<string>();

  for (const change of allChanges) {
    if (!selectedIds.has(change.id)) continue;
    const op = change.op;
    const capability = capabilityForOp(op);
    if (!capability) {
      // A staged op whose capability has since been removed. Louder than
      // silence: it is recorded, not applied.
      console.error(
        `[applyProposal] no capability for staged op "${op.type}" — skipped`,
      );
      continue;
    }
    await capability.apply(op, {
      // biome-ignore lint/suspicious/noExplicitAny: drizzle handle
      db: db as any,
      quoteId,
      projectId: quote.projectId,
      audit: (row) =>
        auditRows.push({
          quoteId,
          changeSetId,
          source: "lumen",
          instruction: change.instruction,
          userName,
          ...row,
        }),
      stagePresentationOp: (presentationOp) =>
        presentationOps.push(presentationOp),
      nextSortOrder: () => sortOrderBase++,
      emitSheetOp: (sheetOp) => sheetOps.push(sheetOp),
      sheetRowIdFor: (lineItemId) => sheetRowById.get(lineItemId) ?? null,
      newRowId: () => `row-lumen-${changeSetId}-${addedRowSeed++}`,
      laborRate,
    });
    appliedIds.add(change.id);
  }

  if (appliedIds.size === 0) {
    return { applied: 0, remaining: allChanges.length };
  }

  /**
   * 4c. One sheet write for the whole approved batch.
   *
   * This is what makes a change accepted in chat visible on the project
   * form. It used to write `line_items` per op, leaving the form's snapshot
   * untouched — so the next form save silently reverted everything the
   * estimator had just approved.
   *
   * No `baseRevision`: these ops were validated against the quote as it is
   * now, and a chat approval is not an offline edit that can be stale.
   */
  if (sheetOps.length > 0) {
    await applySheetOpsToProject({
      projectId: quote.projectId,
      ops: sheetOps,
      source: "lumen",
      userName,
      description: `Applied ${sheetOps.length} change(s) proposed in chat.`,
      /**
       * Same group as the capability entries below, and no second set of
       * them. Each approved op already records its own before-and-after as
       * it is applied; letting the sheet write derive them again would log
       * every approved change twice under two headings.
       */
      changeSetId,
      detailedAudit: false,
    });
  }

  // 4b. Fold the proposal-presentation ops onto the quote's settings.
  // These change wording and visibility only — no price, no total.
  let summaryOptionsJson: string | null = null;
  if (presentationOps.length > 0) {
    const { applyPresentationOps } = await import("@/lib/pendingOps");
    const { parseProposalPresentation, serializeProposalPresentation } =
      await import("@/lib/summaryOptions");

    const before = parseProposalPresentation(quote.summaryOptions);
    const after = applyPresentationOps(before, presentationOps);
    summaryOptionsJson = serializeProposalPresentation(after);

    // The audit rows for these were written by each capability's `apply`
    // as it staged itself, so nothing more is needed here.
  }

  // 5. Recompute and persist totals
  const [settings] = await db.select().from(pricingSettings).limit(1);
  const project = await db
    .select()
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .then((r) => r[0]);
  const updatedItems = await db
    .select()
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId))
    .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

  const { computeQuote, effectivePricingSettings } = await import(
    "@/lib/pricing"
  );
  const summary = computeQuote(
    updatedItems,
    effectivePricingSettings(
      settings ?? {
        materialMarkupPct: 0.15,
        depositPct: 0.3,
        incentivePerWatt: 0.8,
        energyRatePerKwh: 0.123,
        annualOperatingHours: 4160,
        madeInIllinoisBonusPct: 0.1,
      },
      project,
    ),
    project.model,
  );

  const fixCount = updatedItems
    .filter((i) => i.kind === "fixture")
    .reduce((s, i) => s + i.qty, 0);

  /**
   * When a sheet write ran it already recomputed the totals and the fixture
   * count from the rows it projected, so re-writing them here would be a
   * second writer for the same numbers — and the two can differ by a
   * rounding step. Only the presentation column still needs writing in that
   * case; a presentation-only batch (renaming a summary row) never touches
   * the sheet and still needs its totals left exactly as they were.
   */
  if (sheetOps.length === 0) {
    await db
      .update(quotes)
      .set({
        materialTotal: String(summary.materials),
        laborTotal: String(summary.labor),
        recyclingTotal: String(summary.recycling),
        equipmentTotal: String(summary.equipment),
        grandTotal: String(summary.net),
        ...(summaryOptionsJson != null
          ? { summaryOptions: summaryOptionsJson }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(quotes.id, quoteId));

    await db
      .update(projects)
      .set({ fixtureCount: fixCount, updatedAt: new Date() })
      .where(eq(projects.id, quote.projectId));
  } else if (summaryOptionsJson != null) {
    await db
      .update(quotes)
      .set({ summaryOptions: summaryOptionsJson, updatedAt: new Date() })
      .where(eq(quotes.id, quoteId));
  }

  // 6. Write audit log
  if (auditRows.length > 0) {
    await db.insert(quoteAuditLog).values(auditRows);
  }

  // 7. Save snapshot
  const { saveQuoteSnapshot } = await import("@/services/db/snapshotService");
  await saveQuoteSnapshot({ data: quoteId });

  /**
   * 8. Clear ONLY what was applied.
   *
   * A whole-batch approval still empties the table, because every id was
   * selected. An individual approval rewrites the row it came from and
   * leaves the estimator's other three changes exactly where they were — the
   * reason this is a rewrite rather than the old blanket delete.
   */
  for (const batch of allBatches) {
    const keptOps: PendingOp[] = [];
    const keptIds: string[] = [];
    batch.ops.forEach((op, i) => {
      if (appliedIds.has(batch.opIds[i])) return;
      keptOps.push(op);
      keptIds.push(batch.opIds[i]);
    });
    if (keptOps.length === batch.ops.length) continue;
    if (keptOps.length === 0) {
      await db
        .delete(quotePendingChanges)
        .where(eq(quotePendingChanges.id, batch.id));
    } else {
      await db
        .update(quotePendingChanges)
        .set({ ops: JSON.stringify(keptOps), opIds: JSON.stringify(keptIds) })
        .where(eq(quotePendingChanges.id, batch.id));
    }
  }

  return {
    applied: appliedIds.size,
    remaining: allChanges.length - appliedIds.size,
  };
}

// ── Apply all pending proposals ───────────────────────────────────────────────

export const applyAllProposals = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      /**
       * @deprecated Ignored. The acting user is resolved on the server from
       * the session. Still accepted so a tab left open across the release
       * does not error.
       */
      userName?: string | null;
    }) => input,
  )
  .handler(async ({ data: { quoteId } }): Promise<ApplyPendingResult> => {
    const { requireViewer } = await import("@/server/viewer");
    /**
     * Who is applying this, from the session — not from the request body.
     * Every audit row below is stamped with it, and that name is what the
     * next person reads in "Changed on the quote by <name>".
     */
    const { name: userName } = await requireViewer("apply changes to a quote");
    return applyPendingChanges({ quoteId, userName, selection: null });
  });

// ── Apply ONE staged change ───────────────────────────────────────────────────

/**
 * Approves a single staged op, by the stable id it was reviewed under.
 *
 * Everything else the estimator has pending stays pending. Clicking twice is
 * safe: the second call finds no such id still staged and returns
 * `applied: 0` rather than applying whatever has since taken its place.
 */
export const applyPendingChange = createServerFn({ method: "POST" })
  .inputValidator((input: { quoteId: number; changeId: string }) => input)
  .handler(
    async ({ data: { quoteId, changeId } }): Promise<ApplyPendingResult> => {
      const { requireViewer } = await import("@/server/viewer");
      const { name: userName } = await requireViewer(
        "apply changes to a quote",
      );
      return applyPendingChanges({
        quoteId,
        userName,
        selection: new Set([changeId]),
      });
    },
  );

/**
 * `writeManualAuditLog` was removed.
 *
 * The quote's Edit mode used to diff its line items in the BROWSER and post
 * the result here. It covered five numeric fields and nothing else — a
 * changed description, misc cost, wattage, note, custom cell, budget or
 * project field was recorded nowhere at all — and it let the client choose
 * the before-and-after it wanted written.
 *
 * Every save now goes through `applySheetOpsToProject`, which derives the
 * history by comparing the sheet it read against the sheet it wrote. Do not
 * reintroduce a second writer: two of them is how the log ended up with one
 * vague row beside five detailed ones for the same save.
 */
