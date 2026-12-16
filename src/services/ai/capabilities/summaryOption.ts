/**
 * set_summary_option — show or hide a row on the one-page proposal.
 *
 * Presentation only: it changes what the customer READS, never what they are
 * charged. Migrated with no behaviour change, alias resolution included.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import {
  DEFAULT_SUMMARY_LABELS,
  type SummaryLabelKey,
} from "@/lib/summaryOptions";
import type { Capability } from "./types";
import { resolveSummaryOptionKey } from "./summaryKeys";

type Op = Extract<PendingOp, { type: "set_summary_option" }>;

export const setSummaryOption: Capability<Op> = {
  id: "set_summary_option",
  stages: ["set_summary_option"],
  target: "proposal",
  /**
   * The quote's chat only. This changes how the PROPOSAL reads, which has no
   * meaning on the costing sheet — the form's chat declines it and says
   * where to ask instead.
   */
  surfaces: ["proposal"],
  fieldWhitelist: ["visible"],
  schema: z.object({
    type: z.literal("set_summary_option"),
    key: z.string().min(1),
    rowLabel: z.string(),
    visible: z.boolean(),
    oldVisible: z.boolean(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const key = resolveSummaryOptionKey(raw.key ?? raw.row ?? raw.rowLabel);
    if (!key) {
      ctx.warn(
        `I don't have a "${String(raw.key ?? raw.row ?? "that")}" row on the proposal summary`,
      );
      return [];
    }
    const labelOf = (k: SummaryLabelKey) =>
      ctx.presentation?.labels[k] ?? DEFAULT_SUMMARY_LABELS[k];
    return [
      {
        type: "set_summary_option",
        key,
        rowLabel: labelOf(key),
        visible: raw.visible === true || raw.show === true,
        oldVisible: ctx.presentation?.options[key] ?? true,
      },
    ];
  },

  summarize: (op) =>
    `${op.visible ? "Show" : "Hide"} "${op.rowLabel}" on the proposal`,

  apply: async (op, ctx) => {
    // Folded with the other presentation ops and written once.
    ctx.stagePresentationOp(op);
    ctx.audit({
      opType: "set_summary_option",
      targetId: null,
      field: op.key,
      oldValue: op.oldVisible ? "shown" : "hidden",
      newValue: op.visible ? "shown" : "hidden",
      description: `Proposal summary: ${op.visible ? "showed" : "hid"} "${op.rowLabel}"`,
    });
  },

  promptDoc: `Hide or show a row on the one-page proposal (key= comes from the proposal-summary list below):
{"type":"set_summary_option","key":"showLoadReduction","visible":false}
- Never changes a price. The customer name and the final total cannot be hidden.`,
};
