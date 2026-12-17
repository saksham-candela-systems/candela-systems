/**
 * Arithmetic entry + change history for the Estimate (job costing) sheet.
 *
 * The sheet is a JSON snapshot whose numeric fields stay numbers
 * (`qty`, `materialCost`, `laborMinutes`, `internalLaborRate`, markup `pct`).
 * What the estimator typed is kept beside them as literal text:
 *   row.cellInputs        = { qty?: "1+1", matUnit?: "12*2", unitHours?: ".5+.25" }
 *   sheet.estimateInputs  = { laborRate?: "80+5" }
 *   markup.pctRaw         = "10+5"
 * The SERVER re-evaluates every raw entry with the shared grammar and
 * overwrites the numbers (a caller-supplied number is never trusted).
 * Shared by the browser preview and the server.
 */
import type { TypedValue } from "@/lib/editableFields";
import { evaluateCell, type NumericFieldSpec } from "@/lib/numericExpression";

export const ESTIMATE_SPECS = {
  qty: {
    unit: "quantity",
    label: "Quantity",
    nullable: true,
    min: 0,
    max: 10_000_000,
    decimals: 4,
  },
  matUnit: {
    unit: "usd",
    label: "$/Unit mat",
    nullable: true,
    min: 0,
    max: 10_000_000,
    decimals: 4,
    suffix: "$",
  },
  unitHours: {
    unit: "hours",
    label: "Unit hrs",
    nullable: true,
    min: 0,
    max: 100_000,
    decimals: 4,
    suffix: "h",
  },
  laborRate: {
    unit: "usd",
    label: "Labour rate ($/hr)",
    nullable: true,
    min: 0,
    max: 100_000,
    decimals: 2,
    suffix: "$",
  },
  /** Markup % is stored in percent units on this sheet (10 = 10%). */
  markupPct: {
    unit: "percent",
    label: "Markup %",
    nullable: true,
    min: -100,
    max: 1000,
    decimals: 4,
  },
} as const satisfies Record<string, NumericFieldSpec>;

export type RowExprField = "qty" | "matUnit" | "unitHours";
export const ROW_EXPR_FIELDS: RowExprField[] = ["qty", "matUnit", "unitHours"];

type Row = {
  id: string;
  description: string;
  qty: number | null;
  materialCost: number;
  laborMinutes: number;
  unresolvedRates?: string;
  cellInputs?: Partial<Record<RowExprField, string>>;
  [k: string]: unknown;
};
type Markup = {
  id: string;
  label?: string;
  pct: number | null;
  pctRaw?: string | null;
  [k: string]: unknown;
};
type Sheet = {
  rows: Row[];
  internalLaborRate?: number | string | null;
  estimateInputs?: { laborRate?: string } | null;
  estimateMarkups?: string;
  [k: string]: unknown;
};

const r4 = (n: number) => Math.round(n * 10000) / 10000;
function unresolved(row: Row, f: string) {
  return (row.unresolvedRates ?? "").split(",").includes(f);
}
function withUnresolved(row: Row, f: string, on: boolean) {
  const set = new Set((row.unresolvedRates ?? "").split(",").filter(Boolean));
  if (on) set.add(f);
  else set.delete(f);
  return [...set].join(",") || undefined;
}

/** Display-unit value of a row field (null = blank). */
export function rowFieldValue(row: Row, f: RowExprField): number | null {
  if (f === "qty")
    return typeof row.qty === "number" && Number.isFinite(row.qty)
      ? row.qty
      : null;
  if (f === "matUnit")
    return unresolved(row, "materialCost") ? null : row.materialCost;
  return unresolved(row, "laborMinutes") ? null : r4(row.laborMinutes / 60);
}

/** Writes a display-unit value into the row's numeric storage (once). */
function setRowField(row: Row, f: RowExprField, v: number | null): Row {
  if (f === "qty") return { ...row, qty: v ?? 0 };
  if (f === "matUnit")
    return {
      ...row,
      materialCost: v ?? 0,
      unresolvedRates: withUnresolved(row, "materialCost", v === null),
    };
  return {
    ...row,
    laborMinutes: v === null ? 0 : r4(v * 60),
    unresolvedRates: withUnresolved(row, "laborMinutes", v === null),
  };
}

/**
 * The saved raw entry to SHOW for a cell, or null to show the number.
 * A raw entry is shown only while it still evaluates to the stored value
 * (a later rate pick / Lumen / rebuild value makes it stale).
 */
export function liveRaw(
  raw: string | null | undefined,
  value: number | null,
  spec: NumericFieldSpec,
): string | null {
  if (raw === null || raw === undefined) return null;
  const r = evaluateCell(raw, spec);
  if (!r.ok) return null;
  return r.stored === value ? raw : null;
}

export function parseMarkups(json: string | undefined | null): Markup[] {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? (v as Markup[]) : [];
  } catch {
    return [];
  }
}

export type SheetExprError = { where: string; error: string };

/**
 * Server-authoritative: evaluates every raw entry and writes the numbers.
 * Returns errors instead of guessing; callers must refuse to save then.
 */
export function normalizeSheetExpressions<S extends Sheet>(
  sheet: S,
): { sheet: S; errors: SheetExprError[] } {
  const errors: SheetExprError[] = [];
  const rows = sheet.rows.map((row, i) => {
    if (!row.cellInputs || typeof row.cellInputs !== "object") return row;
    let next: Row = { ...row };
    const kept: Partial<Record<RowExprField, string>> = {};
    for (const f of ROW_EXPR_FIELDS) {
      const raw = row.cellInputs[f];
      if (raw === undefined || raw === null) continue;
      if (typeof raw !== "string") {
        errors.push({ where: `Line ${i + 1}`, error: "Enter text." });
        continue;
      }
      const res = evaluateCell(raw, ESTIMATE_SPECS[f]);
      if (!res.ok) {
        errors.push({
          where: `Line ${i + 1} ${ESTIMATE_SPECS[f].label}`,
          error: res.error,
        });
        continue;
      }
      next = setRowField(next, f, res.stored);
      if (res.raw !== "") kept[f] = res.raw;
    }
    next.cellInputs = Object.keys(kept).length ? kept : undefined;
    if (!next.cellInputs) delete next.cellInputs;
    return next;
  });
  let out: S = { ...sheet, rows };
  const lr = sheet.estimateInputs?.laborRate;
  if (typeof lr === "string") {
    const res = evaluateCell(lr, ESTIMATE_SPECS.laborRate);
    if (!res.ok) errors.push({ where: "Labour rate", error: res.error });
    else
      out = {
        ...out,
        internalLaborRate: res.stored ?? 0,
        estimateInputs: res.raw ? { laborRate: res.raw } : null,
      };
  }
  if (sheet.estimateMarkups !== undefined) {
    const ms = parseMarkups(sheet.estimateMarkups).map((m) => {
      if (typeof m.pctRaw !== "string") return m;
      const res = evaluateCell(m.pctRaw, ESTIMATE_SPECS.markupPct);
      if (!res.ok) {
        errors.push({
          where: `Markup “${m.label ?? m.id}”`,
          error: res.error,
        });
        return m;
      }
      return { ...m, pct: res.stored, pctRaw: res.raw || null };
    });
    out = { ...out, estimateMarkups: JSON.stringify(ms) };
  }
  return { sheet: out, errors };
}

/** Op-based writes that set a number directly invalidate its raw entry. */
export function dropRawForNumericOps(
  sheet: Sheet,
  ops: { type: string; rowId?: string; field?: string }[],
): Sheet {
  const map: Record<string, RowExprField> = {
    qty: "qty",
    materialCost: "matUnit",
    laborMinutes: "unitHours",
  };
  const hits = ops.filter(
    (o) => o.type === "set_row_field" && o.field && map[o.field],
  );
  if (!hits.length) return sheet;
  return {
    ...sheet,
    rows: sheet.rows.map((r) => {
      const fs = hits
        .filter((h) => h.rowId === r.id)
        .map((h) => map[h.field as string]);
      if (!fs.length || !r.cellInputs) return r;
      const ci = { ...r.cellInputs };
      for (const f of fs) delete ci[f];
      const next: Row = { ...r, cellInputs: ci };
      if (!Object.keys(ci).length) delete next.cellInputs;
      return next;
    }),
  };
}

// ── History ────────────────────────────────────────────────────────────────

export type SheetEvent = {
  entityTable: "estimate_rows" | "estimate_markups" | "estimate_settings";
  rowId: string;
  rowLabel: string;
  field: string;
  operation: "update" | "create" | "delete";
  beforeRaw: string | null;
  afterRaw: string | null;
  beforeValue: TypedValue;
  afterValue: TypedValue;
  unit: string | null;
};

const TEXT_FIELDS = [
  "description",
  "dwg",
  "csi",
  "calcText",
  "unit",
  "tab",
  "rateSource",
] as const;
const UNIT: Record<RowExprField, string> = {
  qty: "",
  matUnit: "USD",
  unitHours: "h",
};
const tv = (v: unknown): TypedValue =>
  v === null || v === undefined || v === ""
    ? null
    : typeof v === "number"
      ? { n: v }
      : { s: String(v) };
const same = (a: TypedValue, b: TypedValue) =>
  JSON.stringify(a) === JSON.stringify(b);
const label = (r: Row | undefined, fallback: string) =>
  (r?.description ?? "").trim() || fallback;

/** One event per changed field (raw text changes count even at equal value). */
export function sheetEvents(before: Sheet | null, after: Sheet): SheetEvent[] {
  const out: SheetEvent[] = [];
  const b = new Map((before?.rows ?? []).map((r) => [r.id, r]));
  const a = new Map(after.rows.map((r) => [r.id, r]));
  const rawOf = (r: Row | undefined, f: RowExprField) =>
    r?.cellInputs?.[f] ?? null;
  after.rows.forEach((r, i) => {
    const old = b.get(r.id);
    const lbl = label(r, `Line ${i + 1}`);
    if (!old) {
      if (!r.description.trim() && !rowFieldValue(r, "qty")) return;
      out.push({
        entityTable: "estimate_rows",
        rowId: r.id,
        rowLabel: lbl,
        field: "*",
        operation: "create",
        beforeRaw: null,
        afterRaw: null,
        beforeValue: null,
        afterValue: tv(r.description),
        unit: null,
      });
    }
    for (const f of ROW_EXPR_FIELDS) {
      const bv = old ? tv(rowFieldValue(old, f)) : null;
      const av = tv(rowFieldValue(r, f));
      const br = old ? rawOf(old, f) : null;
      const ar = rawOf(r, f);
      if (!old && av === null) continue;
      if (same(bv, av) && br === ar) continue;
      out.push({
        entityTable: "estimate_rows",
        rowId: r.id,
        rowLabel: lbl,
        field: f,
        operation: "update",
        beforeRaw: br ?? (bv && "n" in bv ? String(bv.n) : null),
        afterRaw: ar ?? (av && "n" in av ? String(av.n) : null),
        beforeValue: bv,
        afterValue: av,
        unit: (f === "qty" ? String(r.unit ?? "EA") : UNIT[f]) || null,
      });
    }
    for (const f of TEXT_FIELDS) {
      const bv = old ? tv(old[f]) : null;
      const av = tv(r[f]);
      if (!old && (av === null || f === "description")) continue;
      if (same(bv, av)) continue;
      out.push({
        entityTable: "estimate_rows",
        rowId: r.id,
        rowLabel: lbl,
        field: f,
        operation: "update",
        beforeRaw: null,
        afterRaw: null,
        beforeValue: bv,
        afterValue: av,
        unit: "text",
      });
    }
  });
  (before?.rows ?? []).forEach((r, i) => {
    if (a.has(r.id)) return;
    if (!r.description.trim() && !rowFieldValue(r, "qty")) return;
    out.push({
      entityTable: "estimate_rows",
      rowId: r.id,
      rowLabel: label(r, `Line ${i + 1}`),
      field: "*",
      operation: "delete",
      beforeRaw: null,
      afterRaw: null,
      beforeValue: tv(
        `${r.description} — qty ${rowFieldValue(r, "qty") ?? "blank"}`,
      ),
      afterValue: null,
      unit: null,
    });
  });

  // Labour rate.
  const lrB = before ? Number(before.internalLaborRate) || null : null;
  const lrA = Number(after.internalLaborRate) || null;
  const lrRawB = before?.estimateInputs?.laborRate ?? null;
  const lrRawA = after.estimateInputs?.laborRate ?? null;
  if (before && (lrB !== lrA || lrRawB !== lrRawA))
    out.push({
      entityTable: "estimate_settings",
      rowId: "laborRate",
      rowLabel: "Labour rate",
      field: "laborRate",
      operation: "update",
      beforeRaw: lrRawB ?? (lrB === null ? null : String(lrB)),
      afterRaw: lrRawA ?? (lrA === null ? null : String(lrA)),
      beforeValue: tv(lrB),
      afterValue: tv(lrA),
      unit: "USD/h",
    });

  // Markups.
  if (after.estimateMarkups !== undefined) {
    const mb = new Map(
      parseMarkups(before?.estimateMarkups).map((m) => [m.id, m]),
    );
    const ma = parseMarkups(after.estimateMarkups);
    for (const m of ma) {
      const old = mb.get(m.id);
      const lbl = `${m.label ?? "Markup"} (${m.tab ?? ""})`;
      if (!old) {
        out.push({
          entityTable: "estimate_markups",
          rowId: m.id,
          rowLabel: lbl,
          field: "*",
          operation: "create",
          beforeRaw: null,
          afterRaw: null,
          beforeValue: null,
          afterValue: tv(m.label),
          unit: null,
        });
      }
      const bv = old ? tv(old.pct) : null;
      const av = tv(m.pct);
      const br = old?.pctRaw ?? null;
      const ar = m.pctRaw ?? null;
      if ((old || av !== null) && (!same(bv, av) || br !== ar))
        out.push({
          entityTable: "estimate_markups",
          rowId: m.id,
          rowLabel: lbl,
          field: "pct",
          operation: "update",
          beforeRaw: br ?? (bv && "n" in bv ? String(bv.n) : null),
          afterRaw: ar ?? (av && "n" in av ? String(av.n) : null),
          beforeValue: bv,
          afterValue: av,
          unit: "%",
        });
      for (const f of ["label", "kind", "basis"]) {
        if (!old) continue;
        if (same(tv(old[f]), tv(m[f]))) continue;
        out.push({
          entityTable: "estimate_markups",
          rowId: m.id,
          rowLabel: lbl,
          field: f,
          operation: "update",
          beforeRaw: null,
          afterRaw: null,
          beforeValue: tv(old[f]),
          afterValue: tv(m[f]),
          unit: "text",
        });
      }
    }
    const ids = new Set(ma.map((m) => m.id));
    for (const m of mb.values())
      if (!ids.has(m.id))
        out.push({
          entityTable: "estimate_markups",
          rowId: m.id,
          rowLabel: `${m.label ?? "Markup"} (${m.tab ?? ""})`,
          field: "*",
          operation: "delete",
          beforeRaw: null,
          afterRaw: null,
          beforeValue: tv(`${m.label} ${m.pct ?? "blank"}%`),
          afterValue: null,
          unit: null,
        });
  }
  return out;
}
