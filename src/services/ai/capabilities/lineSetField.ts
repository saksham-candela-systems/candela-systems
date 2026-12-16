/**
 * set_line_field — a spec number on one line: the wattages, the install
 * minutes.
 *
 * Separate from `update_line_field` so every field has exactly ONE owning
 * capability; that one owns the pricing numbers, this one the physical facts.
 * Todd's request needs it: "run that starting wattage as this, ending wattage
 * as this" was previously impossible from chat, which is why the incentive
 * could not be worked out either.
 *
 * This is also what `bulk_update_lines` expands into, one op per matched row.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { resolveLineItemId, toFiniteNumber } from "./lineMatching";

type Op = Extract<PendingOp, { type: "set_line_field" }>;

const FIELDS = ["wattsBefore", "wattsAfter", "laborMinutesPerFixture"] as const;

const FIELD_LABEL: Record<Op["field"], string> = {
  wattsBefore: "watts before",
  wattsAfter: "watts after",
  laborMinutesPerFixture: "install minutes",
};

export const setLineField: Capability<Op> = {
  id: "set_line_field",
  stages: ["set_line_field"],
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
    type: z.literal("set_line_field"),
    lineItemId: z.number().int(),
    lineDescription: z.string(),
    field: z.enum(FIELDS),
    oldValue: z.number().nullable(),
    newValue: z.number().int().nonnegative(),
    fromBulk: z.boolean().optional(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const field = typeof raw.field === "string" ? raw.field : "";
    if (!(FIELDS as readonly string[]).includes(field)) {
      ctx.warn(
        `skipped a change to "${field || "?"}" — I can only set ${FIELDS.join(", ")} on a line`,
      );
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
    if (newValue == null || newValue < 0) {
      ctx.warn(
        `skipped a ${FIELD_LABEL[field as Op["field"]]} change with no usable value`,
      );
      return [];
    }
    const match = ctx.items.find((l) => l.id === resolvedId);
    const currentValue =
      field === "wattsBefore"
        ? (match?.wattsBefore ?? null)
        : field === "wattsAfter"
          ? (match?.wattsAfter ?? null)
          : null;

    /**
     * A change that changes nothing is not a change.
     *
     * Asked to "run the incentive with 96W before and 40W after" on a line
     * that already says 96 and 40, the model proposed setting each value to
     * itself: four staged edits, four audit rows reading "96 → 96", and an
     * estimator reviewing noise. Dropping it with a reason also tells the
     * user what they actually wanted to know — the numbers are already right,
     * so the answer is the arithmetic, not an edit.
     */
    if (currentValue != null && Math.round(newValue) === currentValue) {
      ctx.warn(
        `"${match?.description ?? `line ${resolvedId}`}" already has ${
          FIELD_LABEL[field as Op["field"]]
        } of ${currentValue}, so I left it alone`,
      );
      return [];
    }

    return [
      {
        type: "set_line_field",
        lineItemId: resolvedId,
        lineDescription:
          (typeof raw.lineDescription === "string" && raw.lineDescription) ||
          match?.description ||
          `line ${resolvedId}`,
        field: field as Op["field"],
        oldValue: toFiniteNumber(raw.oldValue) ?? currentValue,
        newValue: Math.round(newValue),
        ...(raw.fromBulk === true ? { fromBulk: true } : {}),
      },
    ];
  },

  summarize: (op) =>
    `Set ${FIELD_LABEL[op.field]} on "${op.lineDescription}" to ${op.newValue}${
      op.oldValue != null ? ` (was ${op.oldValue})` : ""
    }`,

  apply: async (op, ctx) => {
    /**
     * Wattages and install minutes are ordinary sheet cells, so this is a
     * sheet operation like any other edit. `laborMinutesPerFixture` maps to
     * the sheet's `laborMinutes`; the two wattages keep their names.
     */
    const sheetRowId = ctx.sheetRowIdFor(op.lineItemId);
    if (!sheetRowId) {
      throw new Error(
        `"${op.lineDescription}" isn't linked to the costing sheet, so it can't be changed.`,
      );
    }
    const { parseSheetRowId } = await import("@/lib/sheetModel");
    const ref = parseSheetRowId(sheetRowId);
    if (!ref || ref.kind !== "fixture") {
      throw new Error(
        `"${op.lineDescription}" is not a fixture line, so it has no wattage or install time.`,
      );
    }
    const FIELD_TO_ROW = {
      wattsBefore: "wattsBefore",
      wattsAfter: "wattsAfter",
      laborMinutesPerFixture: "laborMinutes",
    } as const;
    ctx.emitSheetOp({
      type: "set_row_field",
      rowId: ref.rowId,
      field: FIELD_TO_ROW[op.field],
      value: op.newValue,
    });
    ctx.audit({
      opType: "set_line_field",
      targetId: op.lineItemId,
      field: op.field,
      oldValue: op.oldValue != null ? String(op.oldValue) : null,
      newValue: String(op.newValue),
      description: `Updated ${FIELD_LABEL[op.field]} on "${op.lineDescription}": ${
        op.oldValue ?? "—"
      } → ${op.newValue}`,
    });
  },
  promptDoc: `Set a physical spec on one line — the wattages or the install minutes:
{"type":"set_line_field","lineItemId":<number>,"lineDescription":"<text>","field":"wattsBefore"|"wattsAfter"|"laborMinutesPerFixture","oldValue":<current number or null>,"newValue":<number>}
- The wattages drive the ComEd incentive and the energy savings, so set both when the user gives both.`,
};
