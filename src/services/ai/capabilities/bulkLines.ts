/**
 * bulk_update_lines — one field across many lines.
 *
 * "set wattsAfter to 40 on all 2x4 troffers" used to mean one op per row,
 * which the model got wrong as often as right on a long schedule.
 *
 * It EXPANDS at validation time into one ordinary per-line op per matched row
 * — never staged as a single opaque "bulk" record. That is deliberate: the
 * estimator approving the change sees every row it will touch, the audit log
 * gets one entry per line, and undo works per line like any other edit. A
 * bulk op that hid its own blast radius behind one summary line would be the
 * easiest way to get a wrong number onto a customer quote.
 */

import { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { Capability, CapabilityLineRef } from "./types";
import { normalizeText, toFiniteNumber } from "./lineMatching";
import { setLineField } from "./lineSetField";
import { updateLineField } from "./lineUpdate";

/** The fields a bulk request may set, and which capability owns each one. */
const FIELD_OWNER = {
  wattsBefore: "set_line_field",
  wattsAfter: "set_line_field",
  laborMinutesPerFixture: "set_line_field",
  materialCostPer: "update_line_field",
} as const;

type BulkField = keyof typeof FIELD_OWNER;

/** How many rows one request may touch, so a stray match can't rewrite a schedule. */
const MAX_MATCHES = 60;

/** Rows matched by explicit ids, else by description/retrofit substring. */
function matchLines(
  raw: Record<string, unknown>,
  items: CapabilityLineRef[],
): { matches: CapabilityLineRef[]; how: string } {
  const ids = Array.isArray(raw.lineItemIds)
    ? raw.lineItemIds.map(toFiniteNumber).filter((n): n is number => n != null)
    : [];
  if (ids.length > 0) {
    return {
      matches: items.filter((i) => ids.includes(i.id)),
      how: `${ids.length} listed line${ids.length === 1 ? "" : "s"}`,
    };
  }

  const needleRaw =
    typeof raw.descriptionContains === "string"
      ? raw.descriptionContains
      : typeof raw.match === "string"
        ? raw.match
        : "";
  const needle = normalizeText(needleRaw);
  if (!needle) return { matches: [], how: "" };

  /**
   * EVERY word of the request must appear in the row, in any order.
   *
   * A literal substring test would fail the phrasing people actually use:
   * "all 2x4 troffers" is not a substring of "2x4 3-Lamp Fluorescent
   * Troffer", and a bulk edit that silently matched nothing would be the
   * worst outcome here. Matching all terms is stricter than matching one and
   * still handles case, punctuation and word order.
   */
  const terms = needle.split(" ").filter(Boolean);
  const matches = items.filter((item) => {
    const haystack = `${normalizeText(item.description)} ${normalizeText(
      item.ledRetrofit ?? "",
    )}`;
    return terms.every((term) => haystack.includes(term));
  });
  return { matches, how: `lines matching "${needleRaw.trim()}"` };
}

export const bulkUpdateLines: Capability = {
  id: "bulk_update_lines",
  stages: ["set_line_field", "update_line_field"],
  target: "line",
  /**
   * Both chats. Pricing is the form's whole subject, and since P2 a pricing
   * edit made on the quote lands on the sheet too — so offering it in one
   * place only would make the same change possible from one screen and not
   * the other for no reason anybody could see.
   */
  surfaces: ["sheet", "proposal"],
  fieldWhitelist: Object.keys(FIELD_OWNER),
  // The staged ops are ordinary line ops, each validated by its own
  // capability's schema; there is no "bulk" shape in a batch to validate.
  schema: z.never() as unknown as z.ZodType<PendingOp>,

  repair: (raw, ctx) => {
    const field = typeof raw.field === "string" ? raw.field : "";
    if (!(field in FIELD_OWNER)) {
      ctx.warn(
        `skipped a bulk change to "${field || "?"}" — I can only bulk-set ${Object.keys(
          FIELD_OWNER,
        ).join(", ")}`,
      );
      return [];
    }
    const typedField = field as BulkField;

    if (ctx.isLaborOnly && typedField === "materialCostPer") {
      ctx.warn(
        "skipped a bulk material-cost change — this is a labor-only quote",
      );
      return [];
    }

    const newValue = toFiniteNumber(raw.newValue ?? raw.value);
    if (newValue == null || newValue < 0) {
      ctx.warn("skipped a bulk change with no usable value");
      return [];
    }

    const { matches, how } = matchLines(raw, ctx.items);
    if (matches.length === 0) {
      ctx.warn(
        `no lines on this quote match ${
          how || "that description"
        }, so nothing was changed`,
      );
      return [];
    }
    if (matches.length > MAX_MATCHES) {
      ctx.warn(
        `that would have changed ${matches.length} lines at once — too many to propose safely, so please narrow it down`,
      );
      return [];
    }

    // Delegate each expanded row to the capability that OWNS the field, so a
    // bulk edit is validated by exactly the same rules as a single one.
    const owner =
      FIELD_OWNER[typedField] === "set_line_field"
        ? setLineField
        : updateLineField;

    const staged: PendingOp[] = [];
    for (const item of matches) {
      staged.push(
        ...(owner.repair(
          {
            type: owner.id,
            lineItemId: item.id,
            lineDescription: item.description,
            field: typedField,
            newValue,
            fromBulk: true,
          },
          ctx,
        ) as PendingOp[]),
      );
    }
    return staged;
  },

  // Never staged, so never summarized or applied as itself — the expanded
  // per-line ops carry their own descriptions.
  summarize: () => "Bulk line change",
  apply: async () => {
    throw new Error(
      "bulk_update_lines expands into per-line ops and is never applied directly",
    );
  },

  promptDoc: `Set one field across many lines at once:
{"type":"bulk_update_lines","field":"wattsBefore"|"wattsAfter"|"laborMinutesPerFixture"|"materialCostPer","newValue":<number>,"descriptionContains":"<text>"}
or, to name the rows exactly:
{"type":"bulk_update_lines","field":"wattsAfter","newValue":40,"lineItemIds":[12,13,14]}
- Use this instead of many separate ops when the user says "all", "every" or
  names a type of fixture. It is expanded into one change per matching line,
  so the estimator still reviews every row before anything is applied.`,
};
