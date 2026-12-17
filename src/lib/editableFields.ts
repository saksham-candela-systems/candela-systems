/**
 * Field contracts of the editable tables that accept arithmetic entry and
 * record change history. Shared by the browser (preview/validation) and the
 * server (authoritative evaluation), so both use one grammar and one set of
 * unit/range/precision rules.
 */
import type { NumericFieldSpec } from "@/lib/numericExpression";
import { QTY_BASES, TAKEOFF_UNITS } from "@/lib/takeoff/types";

export type TextFieldSpec = {
  kind: "text";
  label: string;
  nullable: boolean;
  maxLength: number;
  options?: readonly string[];
};
export type NumberFieldSpec = NumericFieldSpec & { kind: "number" };
export type EditableFieldSpec = TextFieldSpec | NumberFieldSpec;

export const EDITABLE_TABLES = {
  /** Proposed takeoff rows (Takeoff → Estimate → Proposed rows). */
  takeoff_rows: {
    label: "Takeoff rows",
    fields: {
      qty: {
        kind: "number",
        unit: "quantity",
        label: "Quantity",
        nullable: true,
        min: 0,
        max: 10_000_000,
        decimals: 4,
      },
      materialRate: {
        kind: "number",
        unit: "usd",
        label: "Material $/unit",
        nullable: true,
        min: 0,
        max: 10_000_000,
        decimals: 4,
        suffix: "$",
      },
      laborHours: {
        kind: "number",
        unit: "hours",
        label: "Labour hours/unit",
        nullable: true,
        min: 0,
        max: 100_000,
        decimals: 4,
        suffix: "h",
      },
      description: {
        kind: "text",
        label: "Description",
        nullable: false,
        maxLength: 500,
      },
      unit: {
        kind: "text",
        label: "Unit",
        nullable: false,
        maxLength: 12,
        options: TAKEOFF_UNITS,
      },
      qtyBasis: {
        kind: "text",
        label: "Basis",
        nullable: false,
        maxLength: 40,
        options: QTY_BASES,
      },
      spec: {
        kind: "text",
        label: "Specification",
        nullable: true,
        maxLength: 2000,
      },
      assumptions: {
        kind: "text",
        label: "Assumptions",
        nullable: true,
        maxLength: 4000,
      },
    },
  },
  /** Company cost-book versions (Cost books → entry → New company version). */
  cost_book_company_rates: {
    label: "Company cost book",
    fields: {
      material: {
        kind: "number",
        unit: "usd",
        label: "Material $/unit",
        nullable: true,
        min: 0,
        max: 10_000_000,
        decimals: 4,
        suffix: "$",
      },
      laborHours: {
        kind: "number",
        unit: "hours",
        label: "Hours/unit",
        nullable: true,
        min: 0,
        max: 100_000,
        decimals: 4,
        suffix: "h",
      },
    },
  },
} as const satisfies Record<
  string,
  { label: string; fields: Record<string, EditableFieldSpec> }
>;

export type EditableTable = keyof typeof EDITABLE_TABLES;

export function fieldSpec(
  table: EditableTable,
  field: string,
): EditableFieldSpec | null {
  const f = (
    EDITABLE_TABLES[table].fields as Record<string, EditableFieldSpec>
  )[field];
  return f ?? null;
}

const EXTRA_LABELS: Record<string, string> = { reviewStatus: "Review status" };

export function fieldLabel(table: string, field: string | null): string {
  if (!field || field === "*") return "Row";
  if (EXTRA_LABELS[field]) return EXTRA_LABELS[field];
  const t = (
    EDITABLE_TABLES as Record<
      string,
      { fields: Record<string, EditableFieldSpec> }
    >
  )[table];
  return t?.fields[field]?.label ?? field;
}

/** JSON-typed value stored in history. */
export type TypedValue = { n: number } | { s: string } | null;
export const typed = (v: unknown): TypedValue =>
  v === null || v === undefined
    ? null
    : typeof v === "number"
      ? { n: v }
      : { s: String(v) };
