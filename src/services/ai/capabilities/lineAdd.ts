/**
 * add_line — a new fixture or equipment row.
 *
 * Migrated from the validator's branch with no behaviour change.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability } from "./types";
import { toFiniteNumber } from "./lineMatching";

type Op = Extract<PendingOp, { type: "add_line" }>;

export const addLine: Capability<Op> = {
  id: "add_line",
  stages: ["add_line"],
  target: "line",
  /**
   * Both chats. Pricing is the form's whole subject, and since P2 a pricing
   * edit made on the quote lands on the sheet too — so offering it in one
   * place only would make the same change possible from one screen and not
   * the other for no reason anybody could see.
   */
  surfaces: ["sheet", "proposal"],
  fieldWhitelist: [
    "kind",
    "description",
    "ledRetrofit",
    "qty",
    "laborCostPer",
    "laborMinutesPerFixture",
    "materialCostPer",
    "recyclingCostPer",
    "unitPrice",
    "wattsBefore",
    "wattsAfter",
  ],
  schema: z.object({
    type: z.literal("add_line"),
    tempId: z.string().min(1),
    kind: z.enum(["fixture", "equipment"]),
    description: z.string().min(1),
    ledRetrofit: z.string().nullable(),
    qty: z.number().positive(),
    laborCostPer: z.number().nullable(),
    laborMinutesPerFixture: z.number().nullable(),
    materialCostPer: z.number().nullable(),
    recyclingCostPer: z.number().nullable(),
    unitPrice: z.number().nullable(),
    wattsBefore: z.number().nullable(),
    wattsAfter: z.number().nullable(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    const description =
      typeof raw.description === "string" ? raw.description.trim() : "";
    if (!description) {
      ctx.warn("skipped an addition with no description");
      return [];
    }
    const qtyRaw = toFiniteNumber(raw.qty);
    return [
      {
        type: "add_line",
        tempId:
          typeof raw.tempId === "string" && raw.tempId.trim()
            ? raw.tempId.trim()
            : `new-${Math.random().toString(36).slice(2, 10)}`,
        kind: raw.kind === "equipment" ? "equipment" : "fixture",
        description,
        ledRetrofit:
          typeof raw.ledRetrofit === "string" ? raw.ledRetrofit : null,
        // Measured quantities (LF, SF) keep up to 4dp — see `sheetQty`.
        qty:
          qtyRaw != null && qtyRaw > 0
            ? Math.round(qtyRaw * 10_000) / 10_000
            : 1,
        laborCostPer: toFiniteNumber(raw.laborCostPer),
        laborMinutesPerFixture: toFiniteNumber(raw.laborMinutesPerFixture),
        // A labor-only quote prices no material, by design.
        materialCostPer: ctx.isLaborOnly
          ? 0
          : toFiniteNumber(raw.materialCostPer),
        recyclingCostPer: toFiniteNumber(raw.recyclingCostPer),
        unitPrice: toFiniteNumber(raw.unitPrice),
        wattsBefore: toFiniteNumber(raw.wattsBefore),
        wattsAfter: toFiniteNumber(raw.wattsAfter),
      },
    ];
  },

  summarize: (op) => `Add ${op.kind} "${op.description}" × ${op.qty}`,

  apply: async (op, ctx) => {
    /**
     * An added line becomes a real row on the sheet, so it survives the next
     * form save and appears on the project form — which is what "Lumen added
     * a line" ought to mean and previously did not.
     *
     * An EQUIPMENT line has no sheet row: it is an additional overall item,
     * the same thing somebody types into the budgets panel by hand. Its price
     * is `unitPrice` × qty, since the projection always gives an equipment
     * line a quantity of 1.
     */
    if (op.kind === "equipment") {
      ctx.emitSheetOp({
        type: "upsert_additional_item",
        id: `item-lumen-${op.tempId}`,
        label: op.description,
        amount: (op.unitPrice ?? 0) * Math.max(1, op.qty),
        notes: "",
      });
      ctx.audit({
        opType: "add_line",
        targetId: null,
        field: null,
        oldValue: null,
        newValue: op.description,
        description: `Added equipment: "${op.description}" × ${op.qty}`,
      });
      return;
    }

    /**
     * The sheet stores install time in MINUTES.
     *
     * When the request named minutes ("20 minutes labour"), they are used as
     * given — converting them to dollars and back at the labour rate is
     * lossy, and lands 20 in the grid as 19.998, which reads as a bug to the
     * estimator reviewing it. Only when labour arrives as $/fixture (which is
     * how the quote talks about it) is it converted, and a project with no
     * labour rate cannot express that at all, so the op is refused with the
     * fix rather than silently dropping the figure.
     */
    const rowId = ctx.newRowId();
    const { laborMinutesForCost } = await import("@/lib/sheetModel");
    const laborMinutes =
      op.laborMinutesPerFixture != null
        ? op.laborMinutesPerFixture
        : op.laborCostPer
          ? laborMinutesForCost(op.laborCostPer, ctx.laborRate)
          : 0;

    ctx.emitSheetOp({
      type: "add_row",
      rowId,
      values: {
        description: op.description,
        ledRetrofit: op.ledRetrofit ?? "",
        qty: op.qty,
        laborMinutes,
        materialCost: op.materialCostPer ?? 0,
        recyclingCost: op.recyclingCostPer ?? 0,
        wattsBefore: op.wattsBefore,
        wattsAfter: op.wattsAfter,
      },
    });
    ctx.audit({
      opType: "add_line",
      targetId: null,
      field: null,
      oldValue: null,
      newValue: op.description,
      description: `Added ${op.kind}: "${op.description}" × ${op.qty}`,
    });
  },
  promptDoc: `Add a new line item:
{"type":"add_line","tempId":"new-<short-unique-string>","kind":"fixture"|"equipment","description":"<text>","ledRetrofit":"<text or null>","qty":<number>,"laborMinutesPerFixture":<number or null>,"laborCostPer":<number or null>,"materialCostPer":<number or null>,"recyclingCostPer":<number or null>,"unitPrice":<number or null>,"wattsBefore":<number or null>,"wattsAfter":<number or null>}
- Use kind="equipment" with unitPrice for a lift, dumpster or haul-off.
- If the user gives install time in MINUTES ("20 minutes each", "half an hour
  a fixture"), send laborMinutesPerFixture and leave laborCostPer null. Only
  send laborCostPer when they gave a DOLLAR amount per fixture. Do not convert
  between the two yourself — the rounding shows up in the estimator's sheet.`,
};
