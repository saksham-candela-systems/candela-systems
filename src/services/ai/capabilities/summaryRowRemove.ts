/**
 * remove_summary_row — take a one-off row back off this proposal.
 * Migrated unchanged, including matching a row by its wording.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { normalizeText } from "./lineMatching";

type Op = Extract<PendingOp, { type: "remove_summary_row" }>;

export const removeSummaryRow: Capability<Op> = {
  id: "remove_summary_row",
  stages: ["remove_summary_row"],
  target: "proposal",
  /**
   * The quote's chat only. This changes how the PROPOSAL reads, which has no
   * meaning on the costing sheet — the form's chat declines it and says
   * where to ask instead.
   */
  surfaces: ["proposal"],
  fieldWhitelist: [],
  schema: z.object({
    type: z.literal("remove_summary_row"),
    rowId: z.string().min(1),
    label: z.string(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const wanted =
      typeof raw.rowId === "string"
        ? raw.rowId
        : typeof raw.label === "string"
          ? raw.label
          : "";
    const existing = ctx.presentation?.customRows ?? [];
    const match =
      existing.find((r) => r.id === wanted) ??
      existing.find(
        (r) => normalizeText(r.label) === normalizeText(String(wanted)),
      );
    if (!match) {
      ctx.warn(`there is no extra row called "${wanted}" on this proposal`);
      return [];
    }
    return [
      { type: "remove_summary_row", rowId: match.id, label: match.label },
    ];
  },

  summarize: (op) => `Remove "${op.label}" from the proposal`,

  apply: async (op, ctx) => {
    ctx.stagePresentationOp(op);
    ctx.audit({
      opType: "remove_summary_row",
      targetId: null,
      field: null,
      oldValue: op.label,
      newValue: null,
      description: `Proposal summary: removed row "${op.label}"`,
    });
  },

  promptDoc: `Remove a one-off row added earlier (rowId comes from the list below):
{"type":"remove_summary_row","rowId":"<rowId>","label":"Permit fee"}`,
};
