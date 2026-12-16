/**
 * update_line_field — a pricing number on one line.
 *
 * Migrated from the validator's hand-written branch with no behaviour change:
 * the same five fields, the same id repair, the same labor-only refusal, the
 * same warnings. Its tests in `lumenProposer.test.ts` pass untouched.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { resolveLineItemId, toFiniteNumber } from "./lineMatching";

type Op = Extract<PendingOp, { type: "update_line_field" }>;

/** The pricing fields this op owns. Anything else is rejected. */
const FIELDS = [
  "qty",
  "laborCostPer",
  "materialCostPer",
  "recyclingCostPer",
  "unitPrice",
] as const;

export const updateLineField: Capability<Op> = {
  id: "update_line_field",
  stages: ["update_line_field"],
  target: "line",
  /**
   * Both chats. Pricing is the form's whole subject, and since P2 a pricing
   * edit made on the quote lands on the sheet too — so offering it in one
   * place only would make the same change possible from one screen and not
   * the other for no reason anybody could see.
   */
  surfaces: ["sheet", "proposal"],
  fieldWhitelist: FIELDS,
  schema: z.object({
    type: z.literal("update_line_field"),
    lineItemId: z.number().int(),
    lineDescription: z.string(),
    field: z.enum(FIELDS),
    oldValue: z.number(),
    newValue: z.number(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const field = typeof raw.field === "string" ? raw.field : "";
    if (!(FIELDS as readonly string[]).includes(field)) {
      ctx.warn(
        `skipped an edit with an unrecognized field ("${field || "?"}")`,
      );
      return [];
    }
    if (ctx.isLaborOnly && field === "materialCostPer") {
      ctx.warn("skipped a material-cost change — this is a labor-only quote");
      return [];
    }
    const warnings: string[] = [];
    const resolvedId = resolveLineItemId(
      toFiniteNumber(raw.lineItemId),
      typeof raw.lineDescription === "string" ? raw.lineDescription : "",
      ctx.items,
      warnings,
    );
    for (const w of warnings) ctx.warn(w);
    if (resolvedId == null) return [];

    const newValue = toFiniteNumber(raw.newValue);
    if (newValue == null) {
      ctx.warn(
        `skipped an edit with no valid new value for "${
          (typeof raw.lineDescription === "string" && raw.lineDescription) ||
          resolvedId
        }"`,
      );
      return [];
    }
    const match = ctx.items.find((l) => l.id === resolvedId);
    return [
      {
        type: "update_line_field",
        lineItemId: resolvedId,
        lineDescription:
          (typeof raw.lineDescription === "string" && raw.lineDescription) ||
          match?.description ||
          `line ${resolvedId}`,
        field: field as Op["field"],
        oldValue: toFiniteNumber(raw.oldValue) ?? 0,
        newValue,
      },
    ];
  },

  summarize: (op) =>
    `Set ${op.field} on "${op.lineDescription}" to ${op.newValue}`,

  apply: async (op, ctx) => {
    /**
     * A sheet operation, not a table write.
     *
     * `unitPrice` is the interesting case. On an EQUIPMENT line it is the
     * budget or additional-item amount, which the sheet does hold. On a
     * FIXTURE line the quote engine ignores it entirely (the price comes from
     * labour + material sell + recycling + misc), so there is nothing to
     * write and `sheetOpsForQuoteField` returns no ops — the same no-op it
     * has always been, now visible instead of a silent column write.
     */
    const sheetRowId = ctx.sheetRowIdFor(op.lineItemId);
    if (!sheetRowId) {
      throw new Error(
        `"${op.lineDescription}" isn't linked to the costing sheet, so it can't be changed.`,
      );
    }
    const { parseSheetRowId, sheetOpsForQuoteField } = await import(
      "@/lib/sheetModel"
    );
    const ref = parseSheetRowId(sheetRowId);
    if (!ref) {
      throw new Error(`"${op.lineDescription}" has an unreadable sheet link.`);
    }
    for (const sheetOp of sheetOpsForQuoteField({
      ref,
      field: op.field,
      value: op.newValue,
      laborRate: ctx.laborRate,
    })) {
      ctx.emitSheetOp(sheetOp);
    }
    ctx.audit({
      opType: "update_line_field",
      targetId: op.lineItemId,
      field: op.field,
      oldValue: String(op.oldValue),
      newValue: String(op.newValue),
      description: `Updated ${op.field} on "${op.lineDescription}": ${op.oldValue} → ${op.newValue}`,
    });
  },
  promptDoc: `Update a pricing number on an existing line item:
{"type":"update_line_field","lineItemId":<number>,"lineDescription":"<text>","field":"qty"|"laborCostPer"|"materialCostPer"|"recyclingCostPer"|"unitPrice","oldValue":<current number>,"newValue":<proposed number>}
- oldValue must be the CURRENT value from the fixture schedule below.
- On a labor-only quote, materialCostPer cannot be changed.`,
};
