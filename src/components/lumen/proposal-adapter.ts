/**
 * src/components/lumen/proposal-adapter.ts
 *
 * The quote's chat, as an adapter.
 *
 * Every behaviour here is what `LumenChatPanel` did inline before it was
 * extracted: ask the proposer, stage the result in `quote_pending_changes`,
 * and let the existing banner approve it. Nothing about the quote's flow
 * changes — the point of the adapter is that the FORM can now have a
 * different one without either of them growing a branch.
 */

import type { PendingChangeBatch } from "@/lib/pendingOps";
import type { QuoteAnalysis } from "@/lib/quoteAnalyzer";
import { askLumenProposer } from "@/services/ai/lumenProposer";
import { savePendingBatch } from "@/services/db/pendingChangesService";
import type {
  ChatAdapter,
  ChatInsight,
  StoredConversationAdapter,
} from "./types";

/** The analyzer's findings, in the panel's neutral shape. */
export function insightsFromAnalysis(
  analysis: QuoteAnalysis,
  stage: (insight: {
    instruction: string;
    summary: string;
    ops: NonNullable<QuoteAnalysis["suggestions"][number]["ops"]>;
  }) => Promise<void>,
): ChatInsight[] {
  return analysis.suggestions.map((s) => ({
    id: s.id,
    tone:
      s.category === "anomaly"
        ? "problem"
        : s.category === "incentive"
          ? "opportunity"
          : s.category === "margin"
            ? "warning"
            : "info",
    headline: s.headline,
    detail: s.detail,
    action:
      s.actionLabel && s.ops
        ? {
            label: s.actionLabel,
            run: () =>
              stage({
                instruction: s.actionLabel ?? s.headline.replace(/\*\*/g, ""),
                summary: s.headline.replace(/\*\*/g, ""),
                ops: s.ops ?? [],
              }),
          }
        : null,
  }));
}

export function buildProposalAdapter(input: {
  projectId: number;
  quoteId: number;
  quoteNumber: string;
  pendingBatches: PendingChangeBatch[];
  userName: string | null;
  insights: ChatInsight[];
  canEdit: boolean;
  onStaged: () => void;
}): ChatAdapter & StoredConversationAdapter {
  return {
    surface: "proposal",
    subtitle: "Candela Systems AI",
    badge: input.quoteNumber,
    historyKey: { surface: "proposal", quoteId: input.quoteId },
    canEdit: input.canEdit,
    cannotEditReason:
      "You can ask questions and look up past pricing, but you don't have permission to change this quote.",
    insights: input.insights,
    /**
     * The quote's approvals live in this panel, pinned above the composer —
     * not in a banner over the document, where they used to be.
     */
    reviewHint: "Review the pending changes in this chat.",
    starters: [],
    ask: async (messages) =>
      askLumenProposer({
        data: {
          surface: "proposal",
          projectId: input.projectId,
          messages,
          pendingBatches: input.pendingBatches,
        },
      }),
    stage: async (proposal) => {
      await savePendingBatch({
        data: {
          quoteId: input.quoteId,
          instruction: proposal.instruction,
          summary: proposal.summary,
          ops: proposal.ops,
          createdBy: input.userName,
        },
      });
      input.onStaged();
    },
  };
}
