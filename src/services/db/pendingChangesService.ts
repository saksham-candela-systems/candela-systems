/**
 * src/services/db/pendingChangesService.ts
 *
 * CRUD for the quote_pending_changes staging table.
 *
 * A row here is one chat request. The unit of APPROVAL, though, is a single
 * op inside it — see `PendingChange` in `@/lib/pendingOps` — so every write
 * below keeps `ops` and `op_ids` the same length and in the same order, and
 * removing one op rewrites the row rather than deleting it.
 */

import { createServerFn } from "@tanstack/react-start";
import type { PendingChangeBatch, PendingOp } from "@/lib/pendingOps";

// ── Load all pending batches for a quote (oldest first) ──────────────────────

export const getPendingChanges = createServerFn({ method: "GET" })
  .inputValidator((quoteId: number) => quoteId)
  .handler(async ({ data: quoteId }): Promise<PendingChangeBatch[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { quotePendingChanges } = await import("@/server/db/schema");
    const { eq, asc } = await import("drizzle-orm");
    const { normalizePendingOpIds } = await import("@/lib/pendingOps");
    const db = await getDb();
    const rows = await db
      .select()
      .from(quotePendingChanges)
      .where(eq(quotePendingChanges.quoteId, quoteId))
      .orderBy(asc(quotePendingChanges.createdAt), asc(quotePendingChanges.id));
    return rows.map((r) => {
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
  });

// ── Save a new batch ──────────────────────────────────────────────────────────

export const savePendingBatch = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      instruction: string;
      summary: string;
      ops: PendingOp[];
      createdBy: string | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("stage changes to a quote");

    const { getDb } = await import("@/server/dbHandle");
    const { quotePendingChanges } = await import("@/server/db/schema");
    const { newPendingOpId } = await import("@/lib/pendingOps");
    const db = await getDb();
    const [row] = await db
      .insert(quotePendingChanges)
      .values({
        quoteId: data.quoteId,
        instruction: data.instruction,
        summary: data.summary,
        ops: JSON.stringify(data.ops),
        // One id per op, written at the same moment as the ops themselves so
        // the two can never be out of step for a row staged from now on.
        opIds: JSON.stringify(data.ops.map(() => newPendingOpId())),
        createdBy: data.createdBy,
      })
      .returning();
    return row.id;
  });

// ── Discard a single batch ────────────────────────────────────────────────────

export const discardPendingBatch = createServerFn({ method: "POST" })
  .inputValidator((batchId: number) => batchId)
  .handler(async ({ data: batchId }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("discard staged changes");

    const { getDb } = await import("@/server/dbHandle");
    const { quotePendingChanges } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .delete(quotePendingChanges)
      .where(eq(quotePendingChanges.id, batchId));
  });

// ── Discard ONE staged change ─────────────────────────────────────────────────

export type DiscardPendingChangeResult = {
  /** False when the change was already gone — a second click, not an error. */
  discarded: boolean;
  /** How many changes are still pending on this quote afterwards. */
  remaining: number;
};

/**
 * Removes a single op from its batch, leaving the rest of the batch pending.
 *
 * Resolving by id rather than position is the whole point: by the time a
 * click arrives, another change may have been accepted and the op that was
 * third may be second. Clicking twice is safe — the second call finds no such
 * id and reports `discarded: false` instead of taking the one that moved into
 * its place.
 */
export const discardPendingChange = createServerFn({ method: "POST" })
  .inputValidator((input: { quoteId: number; changeId: string }) => input)
  .handler(
    async ({
      data: { quoteId, changeId },
    }): Promise<DiscardPendingChangeResult> => {
      const { requireViewer } = await import("@/server/viewer");
      await requireViewer("discard staged changes");

      const { getDb } = await import("@/server/dbHandle");
      const { quotePendingChanges } = await import("@/server/db/schema");
      const { eq, asc } = await import("drizzle-orm");
      const {
        normalizePendingOpIds,
        flattenPendingChanges,
        pendingChangeDependencies,
        describeDependencyBlock,
      } = await import("@/lib/pendingOps");
      const db = await getDb();

      const rows = await db
        .select()
        .from(quotePendingChanges)
        .where(eq(quotePendingChanges.quoteId, quoteId))
        .orderBy(
          asc(quotePendingChanges.createdAt),
          asc(quotePendingChanges.id),
        );

      const batches: PendingChangeBatch[] = rows.map((r) => {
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

      const changes = flattenPendingChanges(batches);
      const target = changes.find((c) => c.id === changeId);
      if (!target) {
        return { discarded: false, remaining: changes.length };
      }

      /**
       * A later change written on top of this one would be left resting on
       * something that never happened, so it is refused rather than silently
       * orphaned — in the same words the button's tooltip used.
       */
      const blocked = describeDependencyBlock(
        "discard",
        target,
        pendingChangeDependencies(changes),
        new Map(changes.map((c) => [c.id, c])),
      );
      if (blocked) throw new Error(blocked);

      const batch = batches.find((b) => b.id === target.batchId);
      if (!batch) return { discarded: false, remaining: changes.length };

      const keptOps: PendingOp[] = [];
      const keptIds: string[] = [];
      batch.ops.forEach((op, i) => {
        if (batch.opIds[i] === changeId) return;
        keptOps.push(op);
        keptIds.push(batch.opIds[i]);
      });

      if (keptOps.length === 0) {
        await db
          .delete(quotePendingChanges)
          .where(eq(quotePendingChanges.id, batch.id));
      } else {
        // The ids are written back too, so a legacy row that was carrying
        // derived `legacy:<row>:<index>` ids stops being index-shaped the
        // first time anything removes an op from it.
        await db
          .update(quotePendingChanges)
          .set({ ops: JSON.stringify(keptOps), opIds: JSON.stringify(keptIds) })
          .where(eq(quotePendingChanges.id, batch.id));
      }

      return { discarded: true, remaining: changes.length - 1 };
    },
  );

// ── Discard all pending changes for a quote ───────────────────────────────────

export const discardAllPending = createServerFn({ method: "POST" })
  .inputValidator((quoteId: number) => quoteId)
  .handler(async ({ data: quoteId }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("discard staged changes");

    const { getDb } = await import("@/server/dbHandle");
    const { quotePendingChanges } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .delete(quotePendingChanges)
      .where(eq(quotePendingChanges.quoteId, quoteId));
  });
