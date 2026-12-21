/**
 * src/services/db/quoteOutcomeService.ts
 *
 * Recording what the customer did.
 *
 * ## Three columns, and nothing else
 *
 * This writes `quotes.outcome`, `quotes.outcomeReason` and
 * `quotes.decidedAt`. It does **not** touch pricing, line items, the intake
 * snapshot, `sheet_revision` or `projects.updatedAt` — and that is a
 * requirement, not an accident of implementation. An outcome is a fact
 * about a conversation with a customer; a sheet write is a change to what
 * the job costs. Routing this through `applySheetOpsToProject` would take a
 * version snapshot, re-project every line item and bump the revision guard,
 * so marking a quote won would make the estimator's next form save fail as
 * "changed by somebody else" — and would put "recorded outcome" in a
 * version history that is supposed to be about money.
 *
 * `quotes.updatedAt` does move, because the quote row did change. Nothing
 * reads it as a signal about the sheet.
 *
 * ## It goes through the audit trail like every other write
 *
 * Same table, `source: "manual"`, and the acting user resolved from the
 * session rather than taken from the request body — see `applyAllProposals`
 * for why that matters: the name written here is what the next person reads
 * in "changed by", so a client that could choose it could pin its own edit
 * on a colleague.
 */

import { createServerFn } from "@tanstack/react-start";
import type { QuoteOutcome } from "@/lib/managerReport";

export type RecordOutcomeInput = {
  quoteId: number;
  /** `null` reopens the quote — see the note on re-deciding, below. */
  outcome: QuoteOutcome | null;
  /**
   * Free text, already composed by the dialog via `composeLossReason` so
   * the chosen label leads the string. Null clears it.
   */
  reason?: string | null;
};

const VALID: QuoteOutcome[] = ["won", "lost", "no_decision"];

export const recordQuoteOutcome = createServerFn({ method: "POST" })
  .inputValidator((input: RecordOutcomeInput) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const { name: userName } = await requireViewer("record a quote outcome");

    const { getDb } = await import("@/server/dbHandle");
    const { quotes, quoteAuditLog } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const { OUTCOME_LABEL } = await import("@/lib/managerReport");
    const db = await getDb();

    if (data.outcome !== null && !VALID.includes(data.outcome)) {
      throw new Error(`"${data.outcome}" is not an outcome.`);
    }

    const [quote] = await db
      .select({
        id: quotes.id,
        quoteNumber: quotes.quoteNumber,
        sentAt: quotes.sentAt,
        outcome: quotes.outcome,
        outcomeReason: quotes.outcomeReason,
        decidedAt: quotes.decidedAt,
      })
      .from(quotes)
      .where(eq(quotes.id, data.quoteId))
      .limit(1);

    if (!quote) throw new Error("That quote no longer exists.");

    /**
     * An outcome before the quote was sent is not a late entry, it is a
     * mistake — there is nothing for the customer to have decided about.
     * Refused rather than allowed-and-ignored, because a control that
     * silently does nothing is worse than one that explains itself.
     */
    if (!quote.sentAt && data.outcome !== null) {
      throw new Error(
        "This quote hasn't been sent yet, so there's no outcome to record.",
      );
    }

    const reason = data.outcome === null ? null : data.reason?.trim() || null;

    /**
     * When the decision is dated.
     *
     * Only moved when the ANSWER changes. Correcting a typo in the reason,
     * or adding one afterwards, is not a new decision — and re-stamping the
     * date would quietly move the win into a different reporting period,
     * so a manager who fixed a spelling would watch last month's win rate
     * change.
     */
    const outcomeChanged = quote.outcome !== data.outcome;
    const decidedAt =
      data.outcome === null
        ? null
        : outcomeChanged || !quote.decidedAt
          ? new Date()
          : quote.decidedAt;

    const [updated] = await db
      .update(quotes)
      .set({
        outcome: data.outcome,
        outcomeReason: reason,
        decidedAt,
        updatedAt: new Date(),
      })
      .where(eq(quotes.id, data.quoteId))
      .returning({
        outcome: quotes.outcome,
        outcomeReason: quotes.outcomeReason,
        decidedAt: quotes.decidedAt,
      });

    // One change-set, one or two rows — the outcome, and the reason when it
    // moved. Written even when only the reason changed: "why we lost" is the
    // field somebody will later dispute, and an unattributed edit to it is
    // exactly the thing an audit trail is for.
    const describe = (value: string | null) =>
      value ? (OUTCOME_LABEL[value as QuoteOutcome] ?? value) : "Undecided";

    const ops: {
      field: string;
      oldValue: string | null;
      newValue: string | null;
      description: string;
    }[] = [];

    if (outcomeChanged) {
      ops.push({
        field: "outcome",
        oldValue: quote.outcome,
        newValue: data.outcome,
        description:
          data.outcome === null
            ? `Reopened ${quote.quoteNumber}: outcome cleared`
            : `Recorded ${quote.quoteNumber} as ${describe(data.outcome)}`,
      });
    }
    if ((quote.outcomeReason ?? null) !== reason) {
      ops.push({
        field: "outcomeReason",
        oldValue: quote.outcomeReason,
        newValue: reason,
        description: reason
          ? `Reason for ${describe(data.outcome)}: ${reason}`
          : "Cleared the outcome reason",
      });
    }

    if (ops.length > 0) {
      const changeSetId = crypto.randomUUID();
      await db.insert(quoteAuditLog).values(
        ops.map((op) => ({
          quoteId: data.quoteId,
          changeSetId,
          source: "manual" as const,
          instruction: null,
          userName,
          opType: "record_outcome",
          targetId: null,
          field: op.field,
          oldValue: op.oldValue,
          newValue: op.newValue,
          description: op.description,
        })),
      );
    }

    return {
      outcome: updated?.outcome ?? null,
      outcomeReason: updated?.outcomeReason ?? null,
      decidedAt: updated?.decidedAt ? updated.decidedAt.toISOString() : null,
    };
  });
