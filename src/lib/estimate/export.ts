/**
 * Estimate export: one worksheet per tab, section headers and subtotals as
 * rows, markups at the bottom, numbers as numbers, formulas for Total mat,
 * Total hrs, Labor $ and Line total, header row frozen. CSV follows the same
 * layout (one block per tab) with computed values.
 */
import {
  type Cell,
  type Sheet,
  colName,
  writeXlsx,
} from "@/lib/takeoff/xlsxWriter";
import {
  type EstimateTotals,
  MARKUP_BASIS_LABEL,
  RATE_STATUS_LABEL,
  type SectionNode,
  TAB_LABEL,
  type EstimateLine,
} from "./model";

const HEAD = [
  "#",
  "DWG",
  "CSI no.",
  "Description",
  "Qty",
  "Calc",
  "Unit",
  "$/Unit mat",
  "$ Total mat",
  "Unit hrs",
  "Total hrs",
  "Labor $",
  "Line total",
  "Source",
  "Status",
];
// 0-based column positions used in formulas.
const C = {
  qty: 4,
  mat: 7,
  totMat: 8,
  hrs: 9,
  totHrs: 10,
  labor: 11,
  line: 12,
};

const s = (v: string | null | undefined): Cell => (v ? { t: "s", v } : null);
const num = (v: number | null, style: "money" | "decimal" = "decimal"): Cell =>
  v === null ? null : { t: "n", v, s: style };

type Ctx = { rows: Cell[][]; lineRows: number[] };

function lineRow(l: EstimateLine, row1: number, rateCell: string): Cell[] {
  const r = (c: number) => `${colName(c)}${row1}`;
  const has = (v: number | null) => v !== null;
  return [
    { t: "n", v: l.index + 1 },
    s(l.dwg),
    s(l.csi),
    s(l.description),
    num(l.qty),
    s(l.calcText),
    s(l.unit),
    num(l.matUnit, "money"),
    has(l.qty) && has(l.matUnit)
      ? {
          t: "f",
          f: `${r(C.qty)}*${r(C.mat)}`,
          cached: l.maths.totalMat,
          s: "money",
        }
      : null,
    num(l.unitHours),
    has(l.qty) && has(l.unitHours)
      ? {
          t: "f",
          f: `${r(C.qty)}*${r(C.hrs)}`,
          cached: l.maths.totalHrs,
          s: "decimal",
        }
      : null,
    has(l.qty) && has(l.unitHours)
      ? {
          t: "f",
          f: `IF(${rateCell}="","",${r(C.totHrs)}*${rateCell})`,
          cached: l.maths.laborDollars ?? "",
          s: "money",
        }
      : null,
    l.maths.lineTotal === null
      ? null
      : {
          t: "f",
          f: `N(${r(C.totMat)})+N(${r(C.labor)})`,
          cached: l.maths.lineTotal,
          s: "money",
        },
    s(l.rateSource),
    s(l.rateStatus ? RATE_STATUS_LABEL[l.rateStatus] : null),
  ];
}

/** SUM over explicit line cells (chunked under Excel's 255-argument limit). */
function sumOf(col: number, rows: number[]): string {
  const refs = rows.map((r) => `${colName(col)}${r}`);
  const chunks: string[] = [];
  for (let i = 0; i < refs.length; i += 200)
    chunks.push(`SUM(${refs.slice(i, i + 200).join(",")})`);
  return chunks.length > 1 ? `SUM(${chunks.join(",")})` : chunks[0];
}

function sumRow(
  label: string,
  lineRows: number[],
  cached: { mat: number; hrs: number; labor: number; total: number },
  style: "bold" | "title" = "bold",
): Cell[] {
  const cell = (c: number, v: number): Cell =>
    lineRows.length
      ? {
          t: "f",
          f: sumOf(c, lineRows),
          cached: v,
          s: c === C.totHrs ? "totalDecimal" : "totalMoney",
        }
      : null;
  const row: Cell[] = Array(HEAD.length).fill(null);
  row[3] = { t: "s", v: label, s: style };
  row[C.totMat] = cell(C.totMat, cached.mat);
  row[C.totHrs] = cell(C.totHrs, cached.hrs);
  row[C.labor] = cell(C.labor, cached.labor);
  row[C.line] = cell(C.line, cached.total);
  return row;
}

function sectionRows(sec: SectionNode, ctx: Ctx, rateCell: string) {
  ctx.rows.push([null, null, null, { t: "s", v: sec.title, s: "bold" }]);
  const mine: number[] = [];
  const pushLines = (lines: EstimateLine[]) => {
    for (const l of lines) {
      const row1 = ctx.rows.length + 1;
      ctx.rows.push(lineRow(l, row1, rateCell));
      ctx.lineRows.push(row1);
      mine.push(row1);
    }
  };
  pushLines(sec.lines);
  for (const g of sec.subgroups) {
    ctx.rows.push([null, null, null, { t: "s", v: g.title, s: "note" }]);
    pushLines(g.lines);
  }
  ctx.rows.push(sumRow(`Subtotal — ${sec.title}`, mine, sec.totals));
}

export function estimateWorkbook(
  totals: EstimateTotals,
  laborRate: number | null,
  projectName: string,
): Uint8Array {
  const sheets: Sheet[] = totals.tabs
    .filter((t) => t.lineCount > 0 || t.markups.length > 0)
    .map((t) => {
      const ctx: Ctx = { rows: [], lineRows: [] };
      ctx.rows.push(HEAD.map((h) => ({ t: "s", v: h, s: "header" }) as Cell));
      ctx.rows.push([
        null,
        null,
        null,
        {
          t: "s",
          v: "Labour rate ($/hr) — Labor $ = Total hrs × rate",
          s: "note",
        },
        laborRate === null ? null : { t: "n", v: laborRate, s: "inputMoney" },
      ]);
      const rateCell = "$E$2";
      for (const d of t.divisions) {
        ctx.rows.push([null, null, null, { t: "s", v: d.title, s: "title" }]);
        for (const sec of d.sections) sectionRows(sec, ctx, rateCell);
      }
      const subtotalRow1 = ctx.rows.length + 1;
      ctx.rows.push(
        sumRow(
          `${TAB_LABEL[t.tab]} subtotal`,
          ctx.lineRows,
          t.subtotal,
          "title",
        ),
      );
      const lineRef = `${colName(C.line)}${subtotalRow1}`;
      const matRef = `${colName(C.totMat)}${subtotalRow1}`;
      const labRef = `${colName(C.labor)}${subtotalRow1}`;
      const markupRefs: string[] = [];
      for (const m of t.markups) {
        const row1 = ctx.rows.length + 1;
        const base =
          m.basis === "material"
            ? matRef
            : m.basis === "labor"
              ? labRef
              : m.basis === "subtotal"
                ? lineRef
                : [lineRef, ...markupRefs].join("+");
        const row: Cell[] = Array(HEAD.length).fill(null);
        row[3] = { t: "s", v: `${m.label} (${MARKUP_BASIS_LABEL[m.basis]})` };
        row[C.qty] =
          m.pct === null ? null : { t: "n", v: m.pct / 100, s: "percent" };
        row[C.line] =
          m.pct === null
            ? null
            : {
                t: "f",
                f: `(${base})*${colName(C.qty)}${row1}`,
                cached: m.amount,
                s: "money",
              };
        ctx.rows.push(row);
        if (m.pct !== null) markupRefs.push(`${colName(C.line)}${row1}`);
      }
      const totalRow: Cell[] = Array(HEAD.length).fill(null);
      totalRow[3] = { t: "s", v: `${TAB_LABEL[t.tab]} total`, s: "title" };
      totalRow[C.line] = {
        t: "f",
        f: [lineRef, ...markupRefs].join("+"),
        cached: t.total,
        s: "totalMoney",
      };
      ctx.rows.push(totalRow);
      return {
        name: TAB_LABEL[t.tab],
        rows: ctx.rows,
        freezeRow: 2,
        colWidths: [6, 10, 12, 48, 10, 18, 7, 12, 13, 10, 11, 12, 13, 36, 12],
        landscape: true,
      };
    });
  if (!sheets.length)
    sheets.push({
      name: "Estimate",
      rows: [HEAD.map((h) => ({ t: "s", v: h, s: "header" }) as Cell)],
      freezeRow: 2,
    });
  const summary: Cell[][] = [
    [{ t: "s", v: projectName, s: "title" }],
    [
      { t: "s", v: "Tab", s: "header" },
      { t: "s", v: "Total", s: "header" },
    ],
    ...totals.tabs.map((t) => [
      { t: "s", v: TAB_LABEL[t.tab] } as Cell,
      { t: "n", v: t.total, s: "money" } as Cell,
    ]),
    [
      { t: "s", v: "Grand total", s: "bold" },
      { t: "n", v: totals.grandTotal, s: "totalMoney" },
    ],
    [
      {
        t: "s",
        v: "Labour is hours × the labour rate. Catalogue rates are historical or sample inputs, not supplier quotes.",
        s: "note",
      },
    ],
  ];
  sheets.push({
    name: "Summary",
    rows: summary,
    colWidths: [28, 16],
    freezeRow: 3,
  });
  return writeXlsx(sheets, { title: projectName });
}

const csvCell = (v: string | number | null | undefined) => {
  if (v === null || v === undefined) return "";
  const t = String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export function estimateCsv(
  totals: EstimateTotals,
  laborRate: number | null,
): string {
  const out: (string | number | null)[][] = [];
  const blank = () => Array<string | number | null>(HEAD.length).fill(null);
  for (const t of totals.tabs) {
    if (!t.lineCount && !t.markups.length) continue;
    out.push([TAB_LABEL[t.tab]]);
    out.push(HEAD);
    for (const d of t.divisions) {
      out.push([null, null, null, d.title]);
      for (const sec of d.sections) {
        out.push([null, null, null, sec.title]);
        const all = [...sec.lines, ...sec.subgroups.flatMap((g) => g.lines)];
        for (const l of all)
          out.push([
            l.index + 1,
            l.dwg,
            l.csi,
            l.description,
            l.qty,
            l.calcText,
            l.unit,
            l.matUnit,
            l.maths.totalMat,
            l.unitHours,
            l.maths.totalHrs,
            l.maths.laborDollars,
            l.maths.lineTotal,
            l.rateSource,
            l.rateStatus ? RATE_STATUS_LABEL[l.rateStatus] : null,
          ]);
        const r = blank();
        r[3] = `Subtotal — ${sec.title}`;
        r[C.totMat] = sec.totals.mat;
        r[C.totHrs] = sec.totals.hrs;
        r[C.labor] = sec.totals.labor;
        r[C.line] = sec.totals.total;
        out.push(r);
      }
    }
    const sub = blank();
    sub[3] = `${TAB_LABEL[t.tab]} subtotal`;
    sub[C.totMat] = t.subtotal.mat;
    sub[C.totHrs] = t.subtotal.hrs;
    sub[C.labor] = t.subtotal.labor;
    sub[C.line] = t.subtotal.total;
    out.push(sub);
    for (const m of t.markups) {
      const r = blank();
      r[3] = `${m.label} (${MARKUP_BASIS_LABEL[m.basis]})`;
      r[C.qty] = m.pct === null ? null : `${m.pct}%`;
      r[C.line] = m.amount;
      out.push(r);
    }
    const tot = blank();
    tot[3] = `${TAB_LABEL[t.tab]} total`;
    tot[C.line] = t.total;
    out.push(tot);
    out.push([]);
  }
  out.push([
    null,
    null,
    null,
    "Grand total",
    null,
    null,
    null,
    null,
    totals.grandMat,
    null,
    totals.grandHrs,
    totals.grandLabor,
    totals.grandTotal,
  ]);
  out.push([
    null,
    null,
    null,
    `Labour rate ($/hr): ${laborRate ?? "not set — hours only"}`,
  ]);
  return out.map((r) => r.map(csvCell).join(",")).join("\n");
}
