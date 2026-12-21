/**
 * Customer-facing scope sheet: WHAT is included, never what it costs.
 *
 * Built from the same prepared estimate lines as the priced workbook, but
 * by WHITELIST: each output row is constructed from item, drawing, CSI,
 * description, quantity, unit and a fixed responsibility phrase. Rates,
 * hours, wages, markups, supplier/package names, sources, statuses and
 * generated adjustment/allowance rows are never read into the output.
 * Text is written as inline strings (never formulas), with no comments,
 * hidden sheets or defined names.
 */
import { type Cell, type Sheet, writeXlsx } from "../xlsxWriter";
import {
  SECTION_ORDER,
  type EstimateLine,
  type EstimateSettings,
} from "./workbook";

export type ScopeRow = {
  item: number;
  drawing: string;
  csi: string;
  description: string;
  quantity: number | null;
  unit: string;
  inclusion: string;
};

export type ScopeGroup = {
  building: string;
  scope: string;
  section: string;
  rows: ScopeRow[];
};

const INCLUSION: Record<EstimateLine["responsibility"], string> = {
  included: "Furnished and installed",
  quoted: "Included — supply under a separate package",
  by_others: "By others — not included",
  existing: "Existing to remain — not included",
};

/** Words/patterns that must never reach a customer file. */
const DENY_TERMS = [
  /\$\s*-?[\d,]+(?:\.\d+)?/g,
  /-?[\d,]+(?:\.\d+)?\s*(?:USD|dollars?)\b/gi,
  /\b(?:wages?|markups?|overhead|profit|contingenc(?:y|ies)|budget(?:ary)?|allowances?|quot(?:e|es|ed|ation)|labou?r\s*rates?|man-?hours?|bid\s*security|bond\s*premium)\b/gi,
];

/** Known supplier/rep names (supply quotes are internal commercial terms). */
export const DEFAULT_SUPPLIER_NAMES = [
  "Quality Lighting",
  "Aura",
  "JCI",
  "RKL",
  "Edward Simon",
];

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function scrubText(text: string, suppliers: string[]): string {
  let out = text;
  for (const re of DENY_TERMS) out = out.replace(re, "");
  for (const name of suppliers)
    if (name.trim())
      out = out.replace(new RegExp(`\\b${escapeRe(name.trim())}\\b`, "gi"), "");
  out = out
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;)])/g, "$1")
    .trim();
  // Formula-looking literals: written as inline strings (never evaluated);
  // additionally a leading apostrophe-free space keeps copy/paste inert.
  if (/^[=+\-@\t\r]/.test(out)) out = ` ${out}`;
  return out;
}

const isInternal = (l: EstimateLine) =>
  !!l.generated ||
  /ALLOWANCE/i.test(l.section) ||
  /^UNRESOLVED/i.test(l.section);

export function buildScopeGroups(
  lines: EstimateLine[],
  st: Pick<EstimateSettings, "buildings" | "alternates">,
  suppliers: string[] = DEFAULT_SUPPLIER_NAMES,
): ScopeGroup[] {
  const buildingOrder = st.buildings.map((b) => b.code);
  const altOrder = st.alternates.map((a) => a.id);
  const secIdx = (sec: string) => {
    const i = (SECTION_ORDER as readonly string[]).indexOf(sec);
    return i < 0 ? SECTION_ORDER.length : i;
  };
  const kept = lines.filter((l) => !isInternal(l));
  const key = (l: EstimateLine) =>
    `${l.building}\u0000${l.scope}\u0000${l.section}`;
  const map = new Map<string, EstimateLine[]>();
  for (const l of kept) {
    const k = key(l);
    const list = map.get(k) ?? [];
    list.push(l);
    map.set(k, list);
  }
  const ord = (arr: string[], v: string) => {
    const i = arr.indexOf(v);
    return i < 0 ? arr.length : i;
  };
  const groups = [...map.values()].sort((a, b) => {
    const x = a[0];
    const y = b[0];
    return (
      ord(buildingOrder, x.building) - ord(buildingOrder, y.building) ||
      (x.scope === "BASE" ? -1 : ord(altOrder, x.scope)) -
        (y.scope === "BASE" ? -1 : ord(altOrder, y.scope)) ||
      secIdx(x.section) - secIdx(y.section) ||
      x.section.localeCompare(y.section)
    );
  });
  let item = 0;
  return groups.map((list) => ({
    building: list[0].building,
    scope: list[0].scope,
    section: scrubText(list[0].section, suppliers),
    rows: list.map((l) => ({
      item: ++item,
      drawing: scrubText(l.dwg, suppliers),
      csi: scrubText(l.csi, suppliers),
      description: scrubText(l.description, suppliers),
      // unknown stays blank; a confirmed zero stays zero
      quantity: l.qty === null || !Number.isFinite(l.qty) ? null : l.qty,
      unit: scrubText(l.unit, suppliers),
      inclusion: INCLUSION[l.responsibility] ?? "To be confirmed",
    })),
  }));
}

const HEAD = [
  "ITEM",
  "DRAWING",
  "CSI",
  "DESCRIPTION",
  "QUANTITY",
  "UNIT",
  "INCLUSION / RESPONSIBILITY",
];

export function buildCustomerScopeSheets(
  lines: EstimateLine[],
  st: Pick<EstimateSettings, "buildings" | "alternates" | "projectName">,
  suppliers: string[] = DEFAULT_SUPPLIER_NAMES,
): Sheet[] {
  const groups = buildScopeGroups(lines, st, suppliers);
  const s = (
    v: string,
    style?: "wrap" | "bold" | "title" | "header" | "note",
  ): Cell => ({
    t: "s",
    v,
    s: style,
  });
  const rows: Cell[][] = [
    [s(`SCOPE OF WORK — ${scrubText(st.projectName, suppliers)}`, "title")],
    [
      s(
        "Quantities and inclusions only. This sheet contains no pricing. Blank quantity = not yet determined.",
        "note",
      ),
    ],
    [],
    HEAD.map((h) => s(h, "header")),
  ];
  const bName = (code: string) =>
    st.buildings.find((b) => b.code === code)?.name ?? code;
  const altName = (id: string) =>
    id === "BASE"
      ? "BASE BID"
      : (st.alternates.find((a) => a.id === id)?.id ?? id);
  let last = "";
  for (const g of groups) {
    const head = `${bName(g.building)} — ${altName(g.scope)}`;
    if (head !== last) {
      rows.push([]);
      rows.push([
        null,
        null,
        null,
        s(scrubText(head.toUpperCase(), suppliers), "bold"),
      ]);
      last = head;
    }
    rows.push([null, null, null, s(g.section, "bold")]);
    for (const r of g.rows)
      rows.push([
        { t: "n", v: r.item },
        s(r.drawing),
        s(r.csi),
        s(r.description, "wrap"),
        r.quantity === null ? null : { t: "n", v: r.quantity, s: "decimal" },
        s(r.unit),
        s(r.inclusion, "wrap"),
      ]);
  }
  if (!groups.length) rows.push([null, null, null, s("No scope lines.")]);
  return [
    {
      name: "Scope of Work",
      rows,
      colWidths: [7, 14, 10, 60, 12, 8, 34],
      freezeRow: 5,
      landscape: true,
      footer: "&LScope of work (no pricing)&RPage &P of &N",
    },
  ];
}

export function writeCustomerScopeWorkbook(
  lines: EstimateLine[],
  st: Pick<EstimateSettings, "buildings" | "alternates" | "projectName">,
  suppliers: string[] = DEFAULT_SUPPLIER_NAMES,
): Uint8Array {
  return writeXlsx(buildCustomerScopeSheets(lines, st, suppliers), {
    title: "Scope of work",
    creator: "",
  });
}
