/**
 * Structural import of an estimate workbook (XLSX or ODS) as a template and
 * rate source.
 *
 * Reads cells and formulas directly from the parsed workbook — never via CSV —
 * so the column mapping, the markup formulas and their bases can be shown to
 * the estimator for confirmation. Template QUANTITIES are kept as comparison
 * data only (`referenceQty`); they are never used as takeoff results.
 *
 * Pure apart from the `xlsx` parse, which the caller passes in, so this runs
 * in tests without a server.
 */
import { extractSheetRefs } from "./sheetIds";
import type { AdjustmentBasis, TakeoffAdjustment } from "./estimate";
import { isQuotePlaceholder } from "./rates";
import type { Discipline } from "./types";

export type TemplateColumn =
  | "sr"
  | "dwg"
  | "details"
  | "csi"
  | "description"
  | "qty"
  | "calc"
  | "unit"
  | "materialRate"
  | "materialTotal"
  | "laborHours"
  | "laborTotal";

const HEADER_PATTERNS: [TemplateColumn, RegExp][] = [
  ["materialTotal", /\$\s*\/?\s*total\s*mat|total\s*mat/i],
  [
    "materialRate",
    /\$\s*\/?\s*unit\s*mat|unit\s*mat|mat(?:erial)?\.?\s*(?:rate|\$)/i,
  ],
  ["laborTotal", /total\s*lab/i],
  ["laborHours", /unit\s*lab|lab(?:ou?r)?\.?\s*(?:hrs?|hours|unit)/i],
  ["description", /^desc/i],
  ["details", /^details?$/i],
  ["csi", /csi/i],
  ["dwg", /^dwg|drawing/i],
  ["qty", /^qty|quantity/i],
  ["calc", /^calc/i],
  ["unit", /^unit\.?$|^uom$/i],
  ["sr", /^s\.?\s*r\.?\s*(no\.?)?$|^item\s*#?$/i],
];

export type CellValue = { v: unknown; f?: string; t?: string };
export type GridSheet = {
  name: string;
  /** cells[row][col] (0-based). */
  cells: (CellValue | null)[][];
};

export type ImportedRate = {
  tab: Discipline | null;
  sheetName: string;
  sourceRow: number;
  csi: string | null;
  dwg: string | null;
  description: string;
  unit: string | null;
  materialRate: number | null;
  laborHours: number | null;
  referenceQty: number | null;
  isPlaceholder: boolean;
};

export type ImportedMarkup = TakeoffAdjustment & {
  sheetName: string;
  sourceRow: number;
  formula: string | null;
  /** Label and formula disagree, or the basis could not be worked out. */
  warning: string | null;
};

export type TemplateImport = {
  sheets: {
    name: string;
    tab: Discipline | null;
    headerRow: number | null;
    mapping: Partial<Record<TemplateColumn, number>>;
    rowCount: number;
    unmappedHeaders: string[];
  }[];
  rates: ImportedRate[];
  markups: ImportedMarkup[];
  laborRate: { value: number; sheetName: string; sourceRow: number } | null;
  drawingRefs: string[];
  warnings: string[];
};

export function tabForSheetName(name: string): Discipline | null {
  const n = name.toLowerCase();
  if (/\bfa\b|fire/.test(n)) return "fire_alarm";
  if (/comm|data|tele|low\s*volt/.test(n)) return "communications";
  if (/elec/.test(n)) return "electrical";
  return null;
}

function text(c: CellValue | null | undefined): string {
  if (!c || c.v === null || c.v === undefined) return "";
  return String(c.v).trim();
}

function number(c: CellValue | null | undefined): number | null {
  if (!c) return null;
  if (typeof c.v === "number" && Number.isFinite(c.v)) return c.v;
  if (typeof c.v === "string") {
    const t = c.v.replace(/[$,\s]/g, "");
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  }
  return null;
}

function findHeader(sheet: GridSheet): {
  row: number;
  mapping: Partial<Record<TemplateColumn, number>>;
  unmapped: string[];
} | null {
  const limit = Math.min(sheet.cells.length, 40);
  for (let r = 0; r < limit; r++) {
    const row = sheet.cells[r] ?? [];
    const mapping: Partial<Record<TemplateColumn, number>> = {};
    const unmapped: string[] = [];
    row.forEach((c, ci) => {
      const h = text(c);
      if (!h) return;
      const hit = HEADER_PATTERNS.find(
        ([k, re]) => mapping[k] === undefined && re.test(h),
      );
      if (hit) mapping[hit[0]] = ci;
      else unmapped.push(h);
    });
    if (mapping.description !== undefined && Object.keys(mapping).length >= 4) {
      return { row: r, mapping, unmapped };
    }
  }
  return null;
}

const MARKUP_RE =
  /overhead|o\s*&\s*p|profit|insurance|bond|project\s*manag|\bp\.?m\.?\b|management\s*fee|contingency|escalation|sales\s*tax|\btax\b/i;

/** A1 reference → 0-based [row, col]. */
function parseA1(a1: string): [number, number] | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(a1.toUpperCase());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, col - 1];
}

function rowLabel(sheet: GridSheet, r: number): string {
  return (sheet.cells[r] ?? [])
    .map(text)
    .filter((t) => t && !/^-?[\d.,$%]+$/.test(t))
    .join(" ");
}

function basisFromLabel(label: string): AdjustmentBasis {
  const l = label.toLowerCase();
  if (/lab/.test(l) && !/mat/.test(l)) return "labor_cost";
  if (/mat/.test(l) && !/lab/.test(l)) return "material";
  if (/sub\s*-?total|running/.test(l)) return "running_subtotal";
  if (/direct|total\s*cost|mat.*lab|lab.*mat/.test(l)) return "direct";
  return "unknown";
}

function analyseMarkup(sheet: GridSheet, r: number): ImportedMarkup | null {
  const row = sheet.cells[r] ?? [];
  const label = rowLabel(sheet, r);
  if (!MARKUP_RE.test(label)) return null;

  let pct: number | null = null;
  let formula: string | null = null;
  for (const c of row) {
    if (!c) continue;
    if (c.f && !formula) formula = c.f.replace(/^=/, "");
    const v = number(c);
    const t = text(c);
    if (v !== null && v > 0 && v < 1 && pct === null) pct = v;
    if (pct === null && /^\d+(\.\d+)?\s*%$/.test(t))
      pct = Number(t.replace("%", "")) / 100;
  }
  // A constant inside the formula ("L51*0.1") is the rate when no cell held one.
  if (pct === null && formula) {
    const m = /\*\s*(0?\.\d+|\d+(?:\.\d+)?%)/.exec(formula);
    if (m)
      pct = m[1].endsWith("%") ? Number(m[1].slice(0, -1)) / 100 : Number(m[1]);
  }

  // Basis from what the formula actually references, not what the label says.
  let basis: AdjustmentBasis = "unknown";
  let warning: string | null = null;
  if (formula) {
    const refs = [...formula.matchAll(/\$?[A-Z]{1,3}\$?\d+/g)]
      .map((m) => parseA1(m[0]))
      .filter((x): x is [number, number] => x !== null && x[0] !== r);
    const labels = refs.map(([rr]) => rowLabel(sheet, rr)).filter(Boolean);
    const bases = [...new Set(labels.map(basisFromLabel))].filter(
      (b) => b !== "unknown",
    );
    if (bases.length === 1) basis = bases[0];
    else if (bases.length > 1)
      warning = `Formula references several bases (${labels.join(" / ")}) — confirm the basis.`;
    else
      warning =
        "Could not tell what this formula applies to — confirm the basis.";
  } else {
    warning = "No formula found — confirm the basis.";
  }
  const labelBasis = basisFromLabel(label);
  if (labelBasis !== "unknown" && basis !== "unknown" && labelBasis !== basis) {
    warning = `Label suggests ${labelBasis.replace("_", " ")} but the formula applies to ${basis.replace("_", " ")} — flagged; the formula's basis is used.`;
  }
  return {
    id: `markup-${sheet.name}-${r + 1}`,
    label: label.slice(0, 120),
    pct,
    basis,
    source: `Template ${sheet.name}!row ${r + 1}${formula ? ` =${formula}` : ""}`,
    sheetName: sheet.name,
    sourceRow: r + 1,
    formula,
    warning,
  };
}

export function importTemplate(sheets: GridSheet[]): TemplateImport {
  const out: TemplateImport = {
    sheets: [],
    rates: [],
    markups: [],
    laborRate: null,
    drawingRefs: [],
    warnings: [],
  };
  const refs = new Set<string>();
  for (const sheet of sheets) {
    const tab = tabForSheetName(sheet.name);
    const header = findHeader(sheet);
    out.sheets.push({
      name: sheet.name,
      tab,
      headerRow: header ? header.row + 1 : null,
      mapping: header?.mapping ?? {},
      rowCount: sheet.cells.length,
      unmappedHeaders: header?.unmapped ?? [],
    });

    for (let r = 0; r < sheet.cells.length; r++) {
      const label = rowLabel(sheet, r);
      if (
        !out.laborRate &&
        /lab(?:ou?r)?\s*rate|\$\s*\/\s*h(?:ou)?r|per\s*hour/i.test(label)
      ) {
        const v = (sheet.cells[r] ?? [])
          .map(number)
          .find((x) => x !== null && x > 1);
        if (v)
          out.laborRate = { value: v, sheetName: sheet.name, sourceRow: r + 1 };
      }
    }

    if (!header) {
      out.warnings.push(
        `“${sheet.name}”: no estimate header row found — not used for rates.`,
      );
      continue;
    }
    const m = header.mapping;
    const col = (row: (CellValue | null)[], k: TemplateColumn) =>
      m[k] === undefined ? null : (row[m[k] as number] ?? null);

    for (
      let r = header.row + 1;
      r < sheet.cells.length && r < header.row + 5000;
      r++
    ) {
      const row = sheet.cells[r] ?? [];
      const markup = analyseMarkup(sheet, r);
      if (markup) {
        out.markups.push(markup);
        continue;
      }
      const description = text(col(row, "description"));
      if (!description) continue;
      const dwg = text(col(row, "dwg")) || null;
      for (const ref of extractSheetRefs(dwg)) refs.add(ref);
      const materialRate = number(col(row, "materialRate"));
      const laborHours = number(col(row, "laborHours"));
      const qty = number(col(row, "qty"));
      // A heading line ("LIGHTING FIXTURES") has no qty/rate/unit — skip it.
      if (
        materialRate === null &&
        laborHours === null &&
        qty === null &&
        !text(col(row, "unit"))
      ) {
        continue;
      }
      out.rates.push({
        tab,
        sheetName: sheet.name,
        sourceRow: r + 1,
        csi: text(col(row, "csi")) || null,
        dwg,
        description: description.slice(0, 500),
        unit: text(col(row, "unit")) || null,
        materialRate,
        laborHours,
        referenceQty: qty,
        isPlaceholder: isQuotePlaceholder(description),
      });
    }
  }
  out.drawingRefs = [...refs];
  return out;
}

/** Converts a SheetJS workbook into plain grids (keeps formulas). */
export function gridsFromSheetJs(
  wb: { SheetNames: string[]; Sheets: Record<string, Record<string, unknown>> },
  decodeRange: (r: string) => {
    s: { r: number; c: number };
    e: { r: number; c: number };
  },
  encodeCell: (c: { r: number; c: number }) => string,
): GridSheet[] {
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const range =
      typeof ws["!ref"] === "string" ? decodeRange(ws["!ref"] as string) : null;
    const cells: (CellValue | null)[][] = [];
    if (range) {
      const maxR = Math.min(range.e.r, 10_000);
      const maxC = Math.min(range.e.c, 60);
      for (let r = 0; r <= maxR; r++) {
        const row: (CellValue | null)[] = [];
        for (let c = 0; c <= maxC; c++) {
          const cell = ws[encodeCell({ r, c })] as
            | { v?: unknown; f?: string; t?: string }
            | undefined;
          row.push(cell ? { v: cell.v ?? null, f: cell.f, t: cell.t } : null);
        }
        cells.push(row);
      }
    }
    return { name, cells };
  });
}
