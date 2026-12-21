/**
 * Workbook cell edits applied to estimate lines (pure). The latest edit per
 * line + field wins; an edit with an empty expression reverts to the
 * reader/Price Book value. The typed expression is kept for display ("1+1")
 * while every calculation uses its value (2).
 */
import type { EstimateLine } from "./workbook";

export type EditField = "qty" | "materialRate" | "hoursPerUnit";

export type LineEdit = {
  id: number;
  lineId: string;
  field: EditField;
  expression: string;
  value: number | null;
  prevExpression: string | null;
  prevValue: number | null;
  actor: string | null;
  at: string;
};

export type EditedLine = EstimateLine & {
  /** Saved expressions per field (only fields that were edited). */
  expressions?: Partial<Record<EditField, string>>;
  /** Reader / Price Book value before the edit, per edited field. */
  original?: Partial<Record<EditField, number | null>>;
};

export const EDIT_SPECS = {
  qty: {
    unit: "quantity",
    label: "Quantity",
    nullable: true,
    min: 0,
    max: 10_000_000,
    decimals: 4,
  },
  materialRate: {
    unit: "usd",
    label: "Unit material",
    nullable: true,
    min: 0,
    max: 10_000_000,
    decimals: 4,
    suffix: "$",
  },
  hoursPerUnit: {
    unit: "hours",
    label: "Unit labor (hours)",
    nullable: true,
    min: 0,
    max: 100_000,
    decimals: 6,
    suffix: "h",
  },
} as const;

/** Latest edit per line+field (edits must be in ascending id order). */
export function latestEdits(edits: LineEdit[]): Map<string, LineEdit> {
  const out = new Map<string, LineEdit>();
  for (const e of [...edits].sort((a, b) => a.id - b.id))
    out.set(`${e.lineId}|${e.field}`, e);
  return out;
}

export function applyLineEdits(
  lines: EstimateLine[],
  edits: LineEdit[],
): EditedLine[] {
  if (!edits.length) return lines;
  const latest = latestEdits(edits);
  return lines.map((l) => {
    if (!l.id) return l;
    let out: EditedLine | null = null;
    for (const field of ["qty", "materialRate", "hoursPerUnit"] as const) {
      const e = latest.get(`${l.id}|${field}`);
      if (!e || e.expression === "") continue;
      out ??= { ...l, expressions: {}, original: {} };
      (out.original as Record<string, number | null>)[field] = l[field];
      (out.expressions as Record<string, string>)[field] = e.expression;
      out[field] = e.value;
      if (field === "hoursPerUnit") out.laborOverride = true;
      out.source = `${out.source} · ${field} edited by ${e.actor ?? "estimator"} ${e.at.slice(0, 10)} (${e.expression})`;
    }
    if (!out) return l;
    // An estimator-entered quantity is a complete count.
    if (out.expressions?.qty !== undefined) out.qtyComplete = undefined;
    out.status =
      out.qty === null
        ? "QUANTITY UNKNOWN"
        : out.qtyComplete === false
          ? "MINIMUM QUANTITY"
          : out.materialRate === null || out.hoursPerUnit === null
            ? "NO RATE"
            : "priced";
    return out;
  });
}
