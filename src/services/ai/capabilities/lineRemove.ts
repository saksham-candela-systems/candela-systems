/**
 * remove_line — take a row off the quote.
 *
 * This is the capability we told Todd the assistant didn't have. It has
 * existed since it shipped; what was missing was any single place that said
 * so. Migrated with no behaviour change.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { resolveLineItemId, toFiniteNumber } from "./lineMatching";

type Op = Extract<PendingOp, { type: "remove_line" }>;

export const removeLine: Capability<Op> = {
  id: "remove_line",
  stages: ["remove_line"],
  target: "line",
  /**
   * Both chats. Pricing is the form's whole subject, and since P2 a pricing
   * edit made on the quote lands on the sheet too — so offering it in one
   * place only would make the same change possible from one screen and not
   * the other for no reason anybody could see.
   */
  surfaces: ["sheet", "proposal"],
  fieldWhitelist: [],
  schema: z.object({
    type: z.literal("remove_line"),
    lineItemId: z.number().int(),
    lineDescription: z.string(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const warnings: string[] = [];
    const lineDescription =
      typeof raw.lineDescription === "string" ? raw.lineDescription : "";
    const resolvedId = resolveLineItemId(
      toFiniteNumber(raw.lineItemId),
      lineDescription,
      ctx.items,
      warnings,
    );
    for (const w of warnings) ctx.warn(w);
    if (resolvedId == null) return [];
    const match = ctx.items.find((l) => l.id === resolvedId);
    return [
      {
        type: "remove_line",
        lineItemId: resolvedId,
        lineDescription:
          lineDescription || match?.description || `line ${resolvedId}`,
      },
    ];
  },

  summarize: (op) => `Remove line "${op.lineDescription}"`,

  apply: async (op, ctx) => {
    /**
     * Removing a line means removing what it is the projection OF, and that
     * differs by kind: a fixture is a sheet row, an additional item is a list
     * entry, and a budget is a field that has to be zeroed (there is no row
     * to delete). `sheetOpsForRemoval` holds that mapping so it is written
     * once rather than guessed here.
     */
    const sheetRowId = ctx.sheetRowIdFor(op.lineItemId);
    if (!sheetRowId) {
      throw new Error(
        `"${op.lineDescription}" isn't linked to the costing sheet, so it can't be removed.`,
      );
    }
    const { parseSheetRowId, sheetOpsForRemoval } = await import(
      "@/lib/sheetModel"
    );
    const ref = parseSheetRowId(sheetRowId);
    if (!ref) {
      throw new Error(`"${op.lineDescription}" has an unreadable sheet link.`);
    }
    for (const sheetOp of sheetOpsForRemoval(ref)) ctx.emitSheetOp(sheetOp);
    ctx.audit({
      opType: "remove_line",
      targetId: op.lineItemId,
      field: null,
      oldValue: op.lineDescription,
      newValue: null,
      description: `Removed line: "${op.lineDescription}"`,
    });
  },
  promptDoc: `Remove a line item:
{"type":"remove_line","lineItemId":<number>,"lineDescription":"<text>"}`,
};
