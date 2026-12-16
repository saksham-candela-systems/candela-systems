/**
 * set_line_tax — the item-level sales tax choice on one fixture line:
 * project default, a custom rate, or no tax.
 *
 * Goes through the same validated proposal → approval → sheet-op path as
 * every other line edit, so it is staged, previewed, audited and permission
 * checked exactly like them. The rate is validated here (0–100, explicit 0
 * allowed) and again by the sheet op (`coerceRowValue`) and the sheet write
 * (`sheetTaxErrors`), so an invalid rate can never become "no tax".
 */

import { z } from "zod";
import {
  normalizeTaxChoice,
  parseTaxRatePct,
  taxChoiceLabel,
} from "@/lib/itemTax";
import type { PendingOp } from "@/lib/pendingOps";
import { resolveLineItemId, toFiniteNumber } from "./lineMatching";
import type { Capability } from "./types";

type Op = Extract<PendingOp, { type: "set_line_tax" }>;

const CHOICES = ["default", "custom", "none"] as const;

function newLabel(op: Pick<Op, "taxChoice" | "taxRatePct">): string {
  if (op.taxChoice === "none") return "No tax";
  if (op.taxChoice === "default") return "Use project default";
  return `Custom ${op.taxRatePct}%`;
}

export const setLineTax: Capability<Op> = {
  id: "set_line_tax",
  stages: ["set_line_tax"],
  target: "line",
  surfaces: ["sheet", "proposal"],
  fieldWhitelist: ["taxChoice", "taxRatePct"],
  schema: z.object({
    type: z.literal("set_line_tax"),
    lineItemId: z.number().int(),
    lineDescription: z.string(),
    taxChoice: z.enum(CHOICES),
    taxRatePct: z.number().min(0).max(100).nullable(),
    oldLabel: z.string(),
    fromBulk: z.boolean().optional(),
  }) as unknown as z.ZodType<Op>,

  repair: (raw, ctx) => {
    if (ctx.current?.taxMode !== "item") {
      ctx.warn(
        "this project uses one project-wide sales tax rate — switch it to item-level tax on the project form before setting tax per line",
      );
      return [];
    }
    const rawChoice = typeof raw.taxChoice === "string" ? raw.taxChoice : "";
    if (!(CHOICES as readonly string[]).includes(rawChoice)) {
      ctx.warn(
        `skipped a sales tax change — the choice must be default, custom or none`,
      );
      return [];
    }
    const taxChoice = rawChoice as Op["taxChoice"];
    let taxRatePct: number | null = null;
    if (taxChoice === "custom") {
      const parsed = parseTaxRatePct(
        raw.taxRatePct as string | number | null | undefined,
      );
      if (!parsed.ok) {
        ctx.warn(`skipped a custom sales tax rate: ${parsed.error}`);
        return [];
      }
      taxRatePct = parsed.value;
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
    const match = ctx.items.find((l) => l.id === resolvedId);
    if (match?.kind && match.kind !== "fixture") {
      ctx.warn(
        `"${match.description}" is a project-level charge — it is taxed at the project default, not per line`,
      );
      return [];
    }

    const currentChoice = normalizeTaxChoice(match?.taxChoice);
    const currentRate =
      currentChoice === "custom"
        ? parseTaxRatePct(match?.taxRatePct ?? null)
        : null;
    if (
      currentChoice === taxChoice &&
      (taxChoice !== "custom" ||
        (currentRate?.ok && currentRate.value === taxRatePct))
    ) {
      ctx.warn(
        `"${match?.description ?? `line ${resolvedId}`}" already uses that sales tax, so I left it alone`,
      );
      return [];
    }

    return [
      {
        type: "set_line_tax",
        lineItemId: resolvedId,
        lineDescription:
          (typeof raw.lineDescription === "string" && raw.lineDescription) ||
          match?.description ||
          `line ${resolvedId}`,
        taxChoice,
        taxRatePct,
        oldLabel: taxChoiceLabel(
          match?.taxChoice,
          match?.taxRatePct ?? null,
          ctx.current?.salesTaxPct ?? null,
        ),
        ...(raw.fromBulk === true ? { fromBulk: true } : {}),
      },
    ];
  },

  summarize: (op) =>
    `Set sales tax on "${op.lineDescription}" to ${newLabel(op)} (was ${op.oldLabel})`,

  apply: async (op, ctx) => {
    const sheetRowId = ctx.sheetRowIdFor(op.lineItemId);
    if (!sheetRowId) {
      throw new Error(
        `"${op.lineDescription}" isn't linked to the costing sheet, so its tax can't be changed.`,
      );
    }
    const { parseSheetRowId } = await import("@/lib/sheetModel");
    const ref = parseSheetRowId(sheetRowId);
    if (!ref || ref.kind !== "fixture") {
      throw new Error(
        `"${op.lineDescription}" is not a fixture line, so it has no tax choice of its own.`,
      );
    }
    if (op.taxChoice === "custom") {
      ctx.emitSheetOp({
        type: "set_row_field",
        rowId: ref.rowId,
        field: "taxRatePct",
        value: op.taxRatePct,
      });
    }
    ctx.emitSheetOp({
      type: "set_row_field",
      rowId: ref.rowId,
      field: "taxChoice",
      value: op.taxChoice,
    });
    ctx.audit({
      opType: "set_line_tax",
      targetId: op.lineItemId,
      field: "taxChoice",
      oldValue: op.oldLabel,
      newValue: newLabel(op),
      description: `Updated sales tax on "${op.lineDescription}": ${op.oldLabel} → ${newLabel(op)}`,
    });
  },

  promptDoc: `Set the sales tax choice on one fixture line (ONLY when the project's sales tax mode is ITEM-LEVEL, and only when the user explicitly asks):
{"type":"set_line_tax","lineItemId":<number>,"lineDescription":"<text>","taxChoice":"default"|"custom"|"none","taxRatePct":<percentage number for custom, e.g. 8.25; null otherwise>}
- "default" = use the project's default rate; "none" = explicitly no tax (0%); "custom" needs taxRatePct (0 is an explicit 0%).
- Emit one op per line when the user names several lines.`,
};
