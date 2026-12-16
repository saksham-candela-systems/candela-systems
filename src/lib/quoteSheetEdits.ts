/**
 * src/lib/quoteSheetEdits.ts
 *
 * Turning an edit made on the QUOTE into operations on the SHEET.
 *
 * The quote's line editor works on `line_items`-shaped rows: labour as
 * $/fixture, markup as a decimal, an equipment line as a description and a
 * unit price. The sheet stores labour as minutes, markup as a percentage, and
 * has no equipment rows at all — a budget is a field and an additional item is
 * a list entry. This module is the one place that translation lives, so the
 * quote page stays a view and the mapping can be unit-tested without a
 * database or a browser.
 *
 * Kept out of the route file, and pure, for the same reason as
 * `@/lib/sheetModel`: the translation has to be checkable in isolation. The
 * labour conversion in particular is the one that can silently move money.
 */

import {
  parseSheetRowId,
  type QuoteEditableField,
  QuoteEditError,
  type SheetOp,
  sheetOpsForQuoteField,
  sheetOpsForRemoval,
} from "@/lib/sheetModel";

/** The parts of a line item this module reads. Structural, so no schema import. */
export type EditableQuoteLine = {
  id: number;
  sheetRowId: string | null;
  kind: string;
  description: string;
  ledRetrofit: string | null;
  qty: number;
  laborCostPer: string | number | null;
  materialCostPer: string | number | null;
  recyclingCostPer: string | number | null;
  miscCostPer: string | number | null;
  unitPrice: string | number | null;
};

/**
 * Fields the quote's editor can change, in the order they appear on a row.
 *
 * Only what actually has an input today. Adding an editor for, say, wattage is
 * one entry here plus the cell — `sheetOpsForQuoteField` already knows the
 * mapping for every field the sheet holds.
 */
const FIXTURE_FIELDS: QuoteEditableField[] = [
  "description",
  "ledRetrofit",
  "qty",
  "laborCostPer",
  "materialCostPer",
  "recyclingCostPer",
  "miscCostPer",
];

const EQUIPMENT_FIELDS: (QuoteEditableField | "unitPrice")[] = [
  "description",
  "unitPrice",
];

/** True when two cell values differ, comparing money numerically. */
function changed(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return false;
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return Math.abs(x - y) > 0.0001;
  return String(a ?? "") !== String(b ?? "");
}

function readField(
  row: EditableQuoteLine,
  field: QuoteEditableField | "unitPrice",
): string | number | null {
  switch (field) {
    case "description":
      return row.description;
    case "ledRetrofit":
      return row.ledRetrofit;
    case "qty":
      return row.qty;
    case "laborCostPer":
      return row.laborCostPer;
    case "materialCostPer":
      return row.materialCostPer;
    case "recyclingCostPer":
      return row.recyclingCostPer;
    case "miscCostPer":
      return row.miscCostPer;
    case "unitPrice":
      return row.unitPrice;
    default:
      return null;
  }
}

export type QuoteEditDiff = {
  original: EditableQuoteLine[];
  edited: EditableQuoteLine[];
  removedIds: number[];
  laborRate: number;
};

/**
 * Sheet operations for one round of quote-side editing.
 *
 * Only CHANGED fields produce an op, so saving an edit session in which
 * nothing moved writes nothing — which is what lets the revision counter mean
 * something.
 *
 * A line with no `sheet_row_id` is refused rather than skipped. Skipping would
 * silently drop the estimator's edit, which is the class of bug this whole
 * change exists to remove; `ensureSheetIdentity` runs on every read and every
 * write, so in practice this cannot happen and the message says as much.
 */
export function sheetOpsForEdits(diff: QuoteEditDiff): SheetOp[] {
  const byId = new Map(diff.original.map((row) => [row.id, row]));
  const ops: SheetOp[] = [];

  for (const row of diff.edited) {
    const before = byId.get(row.id);
    if (!before) continue;

    const ref = parseSheetRowId(row.sheetRowId);
    if (!ref) {
      throw new QuoteEditError(
        `"${row.description}" isn't linked to the costing sheet yet. Reopen this quote and try again.`,
      );
    }

    const fields = row.kind === "equipment" ? EQUIPMENT_FIELDS : FIXTURE_FIELDS;
    for (const field of fields) {
      const next = readField(row, field);
      if (!changed(readField(before, field), next)) continue;
      if (
        row.kind === "equipment" &&
        ref.kind === "fixture" &&
        field === "unitPrice"
      ) {
        for (const [key, value] of Object.entries({
          materialCost: Number(next),
          laborMinutes: 0,
          markupPct: 0,
          miscCost: 0,
          recyclingCost: 0,
          unresolvedRates: "",
        })) {
          ops.push({
            type: "set_row_field",
            rowId: ref.rowId,
            field: key,
            value,
          });
        }
        continue;
      }
      ops.push(
        ...sheetOpsForQuoteField({
          ref,
          field,
          value: next,
          laborRate: diff.laborRate,
        }),
      );
    }
  }

  for (const id of diff.removedIds) {
    const row = byId.get(id);
    if (!row) continue;
    const ref = parseSheetRowId(row.sheetRowId);
    if (!ref) {
      throw new QuoteEditError(
        `"${row.description}" isn't linked to the costing sheet yet. Reopen this quote and try again.`,
      );
    }
    ops.push(...sheetOpsForRemoval(ref));
  }

  return ops;
}

/**
 * One line for the audit trail, naming what the save actually did.
 *
 * `opCount` counts the LINE operations only. A quote save also carries the
 * project details the sheet owns (name, customer, the address) as
 * `set_sheet_field` ops in the same call, and folding those into the line
 * count would report "3 change(s) to costing lines" for a save that only
 * corrected a postcode.
 */
export function describeQuoteEdit(
  opCount: number,
  removedCount: number,
  projectFieldCount = 0,
): string {
  const parts: string[] = [];
  const edited = opCount - removedCount;
  if (edited > 0) parts.push(`${edited} ${plural(edited, "costing line")}`);
  if (removedCount > 0) {
    parts.push(`${removedCount} ${plural(removedCount, "line")} removed`);
  }
  if (projectFieldCount > 0) {
    parts.push(
      `${projectFieldCount} project ${plural(projectFieldCount, "detail")}`,
    );
  }
  return `Edited the quote: ${parts.join(", ") || "no change"}.`;
}

/**
 * Pluralised properly, because this is the heading of a history group.
 *
 * It used to read "1 change(s) to costing lines" — tolerable in a log file
 * and not in a panel somebody reads to reconstruct what happened to a quote.
 */
function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}

/**
 * Whether a change to this line will still leave it on the quote.
 *
 * Qty 0 is allowed — the row stays on the form and simply stops being priced,
 * because the projection skips a zero-quantity line. That is a deliberate
 * choice rather than a rejection, but it has to be SAID: a line silently
 * disappearing from the quote after a save reads as data loss.
 */
export function willLeaveQuote(
  row: Pick<EditableQuoteLine, "kind" | "qty">,
): boolean {
  return row.kind === "fixture" && Number(row.qty ?? 0) <= 0;
}

export { QuoteEditError };
