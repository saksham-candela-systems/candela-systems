/**
 * set_summary_label — reword a row on the one-page proposal.
 * Presentation only. Migrated with no behaviour change.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import {
  DEFAULT_SUMMARY_LABELS,
  type SummaryLabelKey,
} from "@/lib/summaryOptions";
import type { Capability } from "./types";
import { resolveSummaryLabelKey } from "./summaryKeys";

type Op = Extract<PendingOp, { type: "set_summary_label" }>;

export const setSummaryLabel: Capability<Op> = {
  id: "set_summary_label",
  stages: ["set_summary_label"],
  target: "proposal",
  /**
   * The quote's chat only. This changes how the PROPOSAL reads, which has no
   * meaning on the costing sheet — the form's chat declines it and says
   * where to ask instead.
   */
  surfaces: ["proposal"],
  fieldWhitelist: ["label"],
  schema: z.object({
    type: z.literal("set_summary_label"),
    key: z.string().min(1),
    label: z.string().min(1),
    oldLabel: z.string(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const key = resolveSummaryLabelKey(raw.key ?? raw.row ?? raw.oldLabel);
    if (!key) {
      ctx.warn(
        `I don't have a "${String(raw.key ?? raw.row ?? "that")}" row on the proposal summary`,
      );
      return [];
    }
    const label =
      typeof raw.label === "string"
        ? raw.label.replace(/\s+/g, " ").trim().slice(0, 80)
        : "";
    if (!label) {
      ctx.warn("skipped a rename with no new wording");
      return [];
    }
    const labelOf = (k: SummaryLabelKey) =>
      ctx.presentation?.labels[k] ?? DEFAULT_SUMMARY_LABELS[k];
    return [{ type: "set_summary_label", key, label, oldLabel: labelOf(key) }];
  },

  summarize: (op) => `Rename "${op.oldLabel}" to "${op.label}" on the proposal`,

  apply: async (op, ctx) => {
    ctx.stagePresentationOp(op);
    ctx.audit({
      opType: "set_summary_label",
      targetId: null,
      field: op.key,
      oldValue: op.oldLabel,
      newValue: op.label,
      description: `Proposal summary: renamed "${op.oldLabel || DEFAULT_SUMMARY_LABELS[op.key]}" to "${op.label}"`,
    });
  },

  promptDoc: `Reword a row on the one-page proposal:
{"type":"set_summary_label","key":"showDeposit","label":"Down payment"}`,
};
