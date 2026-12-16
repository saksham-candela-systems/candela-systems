/**
 * src/server/quoteReadiness.ts
 *
 * Server-only: the saved completeness of a draft quote, and the ONE check
 * every send/finalize path calls (`assertQuoteSendable`). A disabled button
 * is a hint; this is the rule. Quotes without a `quote_draft_states` row
 * (everything created before the Lumen draft flow, and every quote made in
 * the New Project form) are complete by definition.
 */

import type { DraftIssue, Readiness } from "@/lib/draftIntake";

export class QuoteNotReadyError extends Error {
  readonly code = "QUOTE_NOT_READY" as const;
  constructor(
    message: string,
    readonly readiness: Readiness,
  ) {
    super(message);
    this.name = "QuoteNotReadyError";
  }
}

/** What a completeness record is about — validated, never a bare id. */
export type DraftTarget =
  | { kind: "form_draft"; draftId: number }
  | { kind: "quote"; projectId: number };

export function parseDraftTarget(input: unknown): DraftTarget {
  const t = input as { kind?: unknown; draftId?: unknown; projectId?: unknown };
  const id = (v: unknown) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error("Invalid target.");
    return n;
  };
  if (t?.kind === "form_draft")
    return { kind: "form_draft", draftId: id(t.draftId) };
  if (t?.kind === "quote") return { kind: "quote", projectId: id(t.projectId) };
  throw new Error("Invalid target.");
}

export const targetLookup = (t: DraftTarget) =>
  t.kind === "form_draft" ? { draftId: t.draftId } : { projectId: t.projectId };

export async function loadDraftStateFor(by: {
  quoteId?: number;
  projectId?: number;
  draftId?: number;
}) {
  const { getDb } = await import("@/lib/db");
  const { quoteDraftStates } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  const where =
    by.quoteId != null
      ? eq(quoteDraftStates.quoteId, by.quoteId)
      : by.projectId != null
        ? eq(quoteDraftStates.projectId, by.projectId)
        : by.draftId != null
          ? eq(quoteDraftStates.draftId, by.draftId)
          : null;
  if (!where) return null;
  const [row] = await db.select().from(quoteDraftStates).where(where).limit(1);
  return row ?? null;
}

export async function readinessFor(by: {
  quoteId?: number;
  projectId?: number;
}): Promise<Readiness> {
  const { evaluateReadiness, parseIssues } = await import("@/lib/draftIntake");
  const row = await loadDraftStateFor(by);
  return evaluateReadiness(row ? parseIssues(row.issues) : []);
}

/** Throws a readable error when the quote has open blocking issues. */
export async function assertQuoteSendable(by: {
  quoteId?: number;
  projectId?: number;
}): Promise<void> {
  const { readinessError } = await import("@/lib/draftIntake");
  const r = await readinessFor(by);
  const msg = readinessError(r);
  if (msg) throw new QuoteNotReadyError(msg, r);
}

/**
 * Rewrites a draft's issue list with optimistic concurrency on `revision`,
 * retrying against the latest list so two tabs never overwrite each other.
 */
export async function updateDraftIssues(
  target: DraftTarget | number,
  change: (
    issues: DraftIssue[],
    asked: string[],
  ) => { issues: DraftIssue[]; asked?: string[] } | null,
): Promise<{ issues: DraftIssue[]; asked: string[] } | null> {
  const { getDb } = await import("@/lib/db");
  const { quoteDraftStates } = await import("@/server/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const { parseIssues } = await import("@/lib/draftIntake");
  const db = await getDb();
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = await loadDraftStateFor(
      typeof target === "number" ? { projectId: target } : targetLookup(target),
    );
    if (!row) return null;
    const asked = (() => {
      try {
        const v = JSON.parse(row.askedIssueIds);
        return Array.isArray(v) ? (v as string[]) : [];
      } catch {
        return [];
      }
    })();
    const next = change(parseIssues(row.issues), asked);
    if (!next) return { issues: parseIssues(row.issues), asked };
    const [won] = await db
      .update(quoteDraftStates)
      .set({
        issues: JSON.stringify(next.issues),
        askedIssueIds: JSON.stringify(next.asked ?? asked),
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(quoteDraftStates.id, row.id),
          eq(quoteDraftStates.revision, row.revision),
        ),
      )
      .returning({ id: quoteDraftStates.id });
    if (won) return { issues: next.issues, asked: next.asked ?? asked };
  }
  throw new Error("The draft's details changed while saving. Try again.");
}

/**
 * Called after every sheet write (manual, form, Lumen): edits that fill an
 * open issue's cell resolve it, so Lumen never asks for it again. Never
 * throws — the sheet write has already happened.
 */
export async function reconcileDraftAfterSheetWrite(
  target: DraftTarget | number,
  before: unknown,
  after: unknown,
  /** Cells the user explicitly filled (even with a value equal to the placeholder). */
  touchedCells: string[] = [],
): Promise<void> {
  try {
    if (!before || !after) return;
    const previous = before as {
      rows?: import("@/services/db/draftService").DraftGridRow[];
    };
    const nextSheet = after as {
      rows?: import("@/services/db/draftService").DraftGridRow[];
    };
    const projectId =
      typeof target === "number"
        ? target
        : target.kind === "quote"
          ? target.projectId
          : null;
    const draftLib = await import("@/lib/draftIntake");
    const { resolveByEdit } = draftLib;
    type S = Parameters<typeof resolveByEdit>[1];
    await updateDraftIssues(target, (issues) => {
      if (!issues.some((i) => i.status === "open")) return null;
      const { resolveTouchedCells } = draftLib;
      const next = resolveTouchedCells(
        resolveByEdit(issues, before as S, after as S),
        touchedCells,
      );
      const changed = next.some((n, idx) => n.status !== issues[idx]?.status);
      return changed ? { issues: next } : null;
    });
    if (
      projectId &&
      [...(previous.rows ?? []), ...(nextSheet.rows ?? [])].some(
        (r) => r.drawingSource,
      )
    ) {
      await syncDrawingPricing(projectId, nextSheet.rows ?? []);
    }
  } catch (err) {
    console.error("[quoteReadiness] couldn't reconcile draft issues", err);
  }
}

/** Drawing items use the existing Needs details / pricing completion workflow. */
async function syncDrawingPricing(
  projectId: number,
  rows: import("@/services/db/draftService").DraftGridRow[],
) {
  const { drawingPricingIssues } = await import("@/lib/takeoff/sheetAdapter");
  const issues = drawingPricingIssues(rows);
  const { getDb } = await import("@/lib/db");
  const { quotes, quoteDraftStates } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  if (issues.length) {
    const [quote] = await db
      .select({ id: quotes.id })
      .from(quotes)
      .where(eq(quotes.projectId, projectId));
    if (!quote) return;
    await db
      .insert(quoteDraftStates)
      .values({
        projectId,
        quoteId: quote.id,
        targetKind: "quote",
        creationRequestId: `drawing-pricing:${projectId}`,
        ownerKey: "drawing-reader",
        originalRequest: "Complete pricing for reviewed drawing items.",
      })
      .onConflictDoNothing();
  }
  await updateDraftIssues(projectId, (current) => ({
    issues: [
      ...current.filter((i) => !i.id.startsWith("drawing-rate:")),
      ...issues,
    ],
  }));
}

/**
 * Create Project: moves a form draft's completeness record (and its Lumen
 * source documents) onto the new project/quote, before the draft is deleted.
 * Idempotent: a record already moved is left alone.
 */
export async function transferDraftCompleteness(input: {
  draftId: number;
  projectId: number;
  quoteId: number;
}): Promise<boolean> {
  const { getDb } = await import("@/lib/db");
  const { quoteDraftStates, lumenDraftAttachments } = await import(
    "@/server/db/schema"
  );
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();
  const moved = await db
    .update(quoteDraftStates)
    .set({
      targetKind: "quote",
      projectId: input.projectId,
      quoteId: input.quoteId,
      // Cleared so deleting the spent draft can't cascade to this record.
      draftId: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(quoteDraftStates.draftId, input.draftId),
        eq(quoteDraftStates.targetKind, "form_draft"),
      ),
    )
    .returning({ id: quoteDraftStates.id });
  await db
    .update(lumenDraftAttachments)
    .set({ projectId: input.projectId, updatedAt: new Date() })
    .where(eq(lumenDraftAttachments.draftId, input.draftId));
  return moved.length > 0;
}
