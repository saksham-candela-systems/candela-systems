/**
 * add_summary_row — a one-off row on this proposal only.
 * Printed exactly as given and never changes a total. Migrated unchanged.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";

type Op = Extract<PendingOp, { type: "add_summary_row" }>;

export const addSummaryRow: Capability<Op> = {
  id: "add_summary_row",
  stages: ["add_summary_row"],
  target: "proposal",
  /**
   * The quote's chat only. This changes how the PROPOSAL reads, which has no
   * meaning on the costing sheet — the form's chat declines it and says
   * where to ask instead.
   */
  surfaces: ["proposal"],
  fieldWhitelist: ["label", "value", "position"],
  schema: z.object({
    type: z.literal("add_summary_row"),
    tempId: z.string().min(1),
    label: z.string().min(1),
    value: z.string(),
    position: z.enum(["before_total", "after_total"]),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const label =
      typeof raw.label === "string"
        ? raw.label.replace(/\s+/g, " ").trim().slice(0, 80)
        : "";
    if (!label) {
      ctx.warn("skipped a new proposal row with no name");
      return [];
    }
    const value =
      typeof raw.value === "string"
        ? raw.value.replace(/\s+/g, " ").trim().slice(0, 120)
        : typeof raw.value === "number"
          ? String(raw.value)
          : "";
    return [
      {
        type: "add_summary_row",
        tempId:
          typeof raw.tempId === "string" && raw.tempId.trim()
            ? raw.tempId.trim().slice(0, 64)
            : `row-${Math.random().toString(36).slice(2, 10)}`,
        label,
        value,
        position:
          raw.position === "after_total" ? "after_total" : "before_total",
      },
    ];
  },

  summarize: (op) =>
    `Add "${op.label}${op.value ? `: ${op.value}` : ""}" to the proposal`,

  apply: async (op, ctx) => {
    ctx.stagePresentationOp(op);
    ctx.audit({
      opType: "add_summary_row",
      targetId: null,
      field: null,
      oldValue: null,
      newValue: `${op.label}: ${op.value}`,
      description: `Proposal summary: added row "${op.label}"`,
    });
  },

  promptDoc: `Add a one-off row to the proposal (value is free text, printed as given; position "before_total" sits with the costs, "after_total" under the total):
{"type":"add_summary_row","tempId":"row-<short-unique-string>","label":"Permit fee","value":"$450","position":"before_total"}`,
};
