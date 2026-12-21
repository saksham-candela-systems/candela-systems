/**
 * Reference (historical / customer) estimate workbook import.
 *
 * Detects the detail header row per sheet (row 7 building workbooks, row 22
 * trade workbooks, or wherever the header actually is), maps header roles
 * by TEXT, and keeps every value with its sheet/cell coordinate, formula and
 * cached result. Ambiguous header mappings are returned for review rather
 * than guessed silently. Derived amounts use decimal-safe arithmetic.
 *
 * Unit rules: MANHOUR / PREVAILING WAGE RATE is $/hour; UNIT MANHOURS is
 * hours per unit ("minutes" headers are divided by 60 exactly once); TOTAL
 * MANHOURS is already extended and is never multiplied by quantity again.
 */
import { dec, mul, nAdd, nMul, nNum, type Dec } from "../estimating/decimal";
import { type RawCell, type RawSheet, readXlsx } from "./xlsxRead";

export type RefRole =
  | "item"
  | "drawing"
  | "detail"
  | "csi"
  | "description"
  | "qty"
  | "unit"
  | "waste"
  | "adj_qty"
  | "unit_material"
  | "ext_material"
  | "wage"
  | "unit_hours"
  | "total_hours"
  | "ext_labor"
  | "unit_combined"
  | "ext_combined"
  | "status";

const RULES: [RegExp, RefRole][] = [
  [/^(ITEM|SR\.? ?NO\.?|SERIAL|NO\.?)\b/, "item"],
  [/^(DWG|DRAWING)/, "drawing"],
  [/^(DETAIL|REFERENCE|REF\.?)\b/, "detail"],
  [/^CSI/, "csi"],
  [/^(ITEM )?DESCRIPTION/, "description"],
  [
    /QTY WITH WAST|^ADJ(USTED|\.)? ?QTY|^PURCHASE QTY|^QUANTITY WITH WAST/,
    "adj_qty",
  ],
  [/^(QUANTITY|QTY|RAW QTY|INSTALLED QTY)$/, "qty"],
  [/^(UNIT|UOM|U\/M)$/, "unit"],
  [/^WAST/, "waste"],
  [/^UNIT MATERIAL/, "unit_material"],
  [/^(EXTENDED |TOTAL )?MATERIAL( COST)?$|^EXTENDED MATERIAL/, "ext_material"],
  // $/hour — checked before any MANHOURS rule
  [
    /MANHOUR RATE|MAN-HOUR RATE|PREVAILING WAGE|LABOU?R RATE|HOURLY|WAGE|\$ ?\/ ?H/,
    "wage",
  ],
  [
    /^TOTAL MAN ?-?HOURS|^TOTAL LABOU?R HOURS|^EXTENDED (MAN ?-?)?HOURS/,
    "total_hours",
  ],
  [
    /^UNIT MAN ?-?(HOURS?|MIN)|^UNIT LABOU?R|HOURS PER UNIT|MINUTES PER UNIT|H ?\/ ?UNIT/,
    "unit_hours",
  ],
  [
    /^MAN ?-?HOURS? COST|^LABOU?R COST|^EXTENDED LABOU?R|^TOTAL LABOU?R COST/,
    "ext_labor",
  ],
  [/^UNIT (COMBINED )?COST|^UNIT COMBINED/, "unit_combined"],
  [/^TOTAL COST|^EXTENDED (COMBINED|COST)|^TOTAL COMBINED/, "ext_combined"],
  [/^(STATUS|SOURCE|NOTE)/, "status"],
];

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();

export function roleOf(header: string): RefRole | null {
  const h = norm(header);
  if (!h) return null;
  for (const [re, role] of RULES) if (re.test(h)) return role;
  return null;
}

export type HeaderMap = {
  row: number;
  roles: Partial<Record<RefRole, number>>;
  /** Header text per mapped column (A1 coordinate kept). */
  headers: { col: number; ref: string; text: string; role: RefRole | null }[];
  /** Roles claimed by more than one column: first is used, all listed. */
  ambiguous: { role: RefRole; columns: string[] }[];
  /** Unit-hours header says minutes → divided by 60 once. */
  unitHoursInMinutes: boolean;
};

function cellText(c: RawCell | undefined): string {
  if (!c || c.v === null) return "";
  return String(c.v);
}

export function detectHeader(sheet: RawSheet, maxScan = 60): HeaderMap | null {
  let best: HeaderMap | null = null;
  let bestScore = 0;
  for (let r = 1; r <= Math.min(maxScan, sheet.maxRow); r++) {
    const row = sheet.grid.get(r);
    if (!row) continue;
    const headers: HeaderMap["headers"] = [];
    const seen = new Map<RefRole, string[]>();
    for (const c of [...row.values()].sort((a, b) => a.col - b.col)) {
      if (typeof c.v !== "string") continue;
      const role = roleOf(c.v);
      headers.push({ col: c.col, ref: c.ref, text: c.v, role });
      if (role) seen.set(role, [...(seen.get(role) ?? []), c.ref]);
    }
    if (!seen.has("description") || !(seen.has("qty") || seen.has("unit")))
      continue;
    const score = seen.size;
    if (score > bestScore) {
      bestScore = score;
      const roles: HeaderMap["roles"] = {};
      for (const h of headers)
        if (h.role && roles[h.role] === undefined) roles[h.role] = h.col;
      const uh = headers.find((h) => h.role === "unit_hours");
      best = {
        row: r,
        roles,
        headers,
        ambiguous: [...seen.entries()]
          .filter(([, cols]) => cols.length > 1)
          .map(([role, columns]) => ({ role, columns })),
        unitHoursInMinutes: !!uh && /MIN/i.test(uh.text),
      };
    }
  }
  return best;
}

export type RefValue = {
  v: string | number | boolean | null;
  ref: string | null;
  f?: string;
};

export type ReferenceLine = {
  sheet: string;
  row: number;
  kind: "detail" | "material_list";
  building: string | null;
  trade: string | null;
  /** "BASE" or the alternate label read from the section header. */
  scope: string;
  section: string;
  item: RefValue;
  drawing: string;
  csi: string;
  description: string;
  unit: string;
  qty: number | null;
  waste: number | null;
  unitMaterial: number | null;
  wage: number | null;
  /** Hours per unit (minutes already converted). */
  unitHours: number | null;
  /** Raw values of every mapped role, with coordinate/formula/cached value. */
  cells: Partial<Record<RefRole, RefValue>>;
  /** Values computed here, decimal-safe. null = an input is unknown. */
  computed: {
    adjQty: number | null;
    material: number | null;
    hours: number | null;
    labor: number | null;
    direct: number | null;
  };
  /** Values the workbook itself states/caches (extended columns). */
  stated: {
    adjQty: number | null;
    material: number | null;
    hours: number | null;
    labor: number | null;
    direct: number | null;
  };
  /** Stated vs computed disagreements (> 0.01). */
  checks: string[];
};

export type ParsedSheet = {
  name: string;
  hidden: boolean;
  kind: "detail" | "material_list" | "summary" | "unrecognized";
  layout: "building_row7" | "trade_row22" | "other" | null;
  header: HeaderMap | null;
  lines: number;
};

export type ParsedReference = {
  sha256: string | null;
  sheets: ParsedSheet[];
  lines: ReferenceLine[];
  /** Header roles needing a human decision. */
  review: string[];
};

const num = (c: RawCell | undefined): number | null =>
  c && typeof c.v === "number" && Number.isFinite(c.v) ? c.v : null;

const TRADE_RE =
  /^(ELECTRICAL|AV|AUDIO ?\/? ?VISUAL|THEATRICAL LIGHTING|RIGGING|LOW VOLTAGE|FIRE ALARM)/i;

export function classifySheet(name: string): ParsedSheet["kind"] {
  if (/MATERIAL/i.test(name)) return "material_list";
  if (/RECAP|SUMMARY|READINESS|COVER|NOTES/i.test(name)) return "summary";
  return "detail";
}

function buildingOf(name: string): string | null {
  const m = /\s[-–]\s(.+)$/.exec(name);
  return m ? m[1].trim().toUpperCase() : null;
}

const toDec = (n: number | null) => (n === null ? null : dec(n));
const SKIP_ROW =
  /^(TOTAL|SUBTOTAL|GRAND TOTAL|BASE\s*[—-]|LINES NOT|PROJECT COST)/i;
const ALT_ID_RE = /\b(EC-\d+|ALT\.?\s*[-#]?\s*\d+)\b/i;
const ALT_WORD_RE = /\bALTERNATE\b(?:\s+(?:NO\.?\s*)?([A-Z0-9-]+))?/i;
function altScope(desc: string): string | null {
  const id = ALT_ID_RE.exec(desc);
  if (id) return id[1].toUpperCase().replace(/\s+/g, "");
  const w = ALT_WORD_RE.exec(desc);
  if (w) return w[1] ? `ALTERNATE ${w[1].toUpperCase()}` : "ALTERNATE";
  return null;
}

export function parseSheets(
  raw: RawSheet[],
  sha256: string | null = null,
): ParsedReference {
  const sheets: ParsedSheet[] = [];
  const lines: ReferenceLine[] = [];
  const review: string[] = [];
  for (const sh of raw) {
    let kind = classifySheet(sh.name);
    const header = kind === "summary" ? null : detectHeader(sh);
    if (!header && kind !== "summary") kind = "unrecognized";
    const layout = header
      ? header.row === 7
        ? "building_row7"
        : header.row === 22
          ? "trade_row22"
          : "other"
      : null;
    const before = lines.length;
    if (header && (kind === "detail" || kind === "material_list")) {
      for (const a of header.ambiguous)
        review.push(
          `${sh.name}: header "${a.role}" matched by ${a.columns.join(", ")} — first column used; confirm.`,
        );
      const R = header.roles;
      const trade = TRADE_RE.exec(sh.name)?.[1]?.toUpperCase() ?? null;
      const building = layout === "trade_row22" ? null : buildingOf(sh.name);
      let section = "";
      let scope = "BASE";
      for (let r = header.row + 1; r <= sh.maxRow; r++) {
        const row = sh.grid.get(r);
        if (!row) continue;
        const at = (role: RefRole) =>
          R[role] === undefined ? undefined : row.get(R[role] as number);
        const desc = cellText(at("description")).trim();
        if (!desc) continue;
        const qtyC = at("qty");
        const hasNumbers = (
          ["qty", "unit_material", "unit_hours", "adj_qty"] as RefRole[]
        ).some((k) => num(at(k)) !== null);
        const unitTxt = cellText(at("unit")).trim();
        if (SKIP_ROW.test(desc)) continue;
        if (!hasNumbers && !unitTxt && typeof at("item")?.v !== "number") {
          section = desc;
          const alt = altScope(desc);
          if (alt) scope = alt;
          else if (/^BASE\b/i.test(desc)) scope = "BASE";
          continue;
        }
        const cells: ReferenceLine["cells"] = {};
        for (const role of Object.keys(R) as RefRole[]) {
          const c = at(role);
          cells[role] = c
            ? { v: c.v, ref: `${sh.name}!${c.ref}`, ...(c.f ? { f: c.f } : {}) }
            : { v: null, ref: null };
        }
        const qty = num(qtyC);
        const waste = num(at("waste"));
        const unitMaterial = num(at("unit_material"));
        const wage = num(at("wage"));
        const uhRaw = num(at("unit_hours"));
        const unitHours =
          uhRaw === null
            ? null
            : header.unitHoursInMinutes
              ? nNum((dec(uhRaw) * 100_000_000n) / dec(60))
              : uhRaw;
        const stated = {
          adjQty: num(at("adj_qty")),
          material: num(at("ext_material")),
          hours: num(at("total_hours")),
          labor: num(at("ext_labor")),
          direct: num(at("ext_combined")),
        };
        const dQty = toDec(qty);
        const dAdj: Dec | null =
          dQty === null
            ? null
            : mul(dQty, dec(1) + (waste === null ? 0n : dec(waste)));
        const dMat = nMul(dAdj, toDec(unitMaterial));
        // TOTAL MANHOURS is already extended: used as-is, never × qty.
        const dHrs =
          unitHours !== null
            ? nMul(dAdj, toDec(unitHours))
            : stated.hours !== null
              ? dec(stated.hours)
              : null;
        const dLab = nMul(dHrs, toDec(wage));
        // A side whose columns the workbook does not have counts as 0; a
        // side whose inputs are blank is unknown and makes direct unknown.
        const noMat = R.unit_material === undefined;
        const noLab =
          R.wage === undefined &&
          R.unit_hours === undefined &&
          R.total_hours === undefined;
        const dDir = nAdd(noMat ? 0n : dMat, noLab ? 0n : dLab);
        const computed = {
          adjQty: nNum(dAdj),
          material: nNum(dMat),
          hours: nNum(dHrs),
          labor: nNum(dLab),
          direct: nNum(dDir),
        };
        const checks: string[] = [];
        for (const k of Object.keys(stated) as (keyof typeof stated)[]) {
          const s = stated[k];
          const c = computed[k];
          if (s !== null && c !== null && Math.abs(s - c) > 0.01)
            checks.push(`${k}: workbook ${s} vs recomputed ${c}`);
        }
        lines.push({
          sheet: sh.name,
          row: r,
          kind: kind as "detail" | "material_list",
          building,
          trade,
          scope,
          section,
          item: cells.item ?? { v: null, ref: null },
          drawing: cellText(at("drawing")).trim(),
          csi: cellText(at("csi")).trim(),
          description: desc,
          unit: unitTxt.toUpperCase(),
          qty,
          waste,
          unitMaterial,
          wage,
          unitHours,
          cells,
          computed,
          stated,
          checks,
        });
      }
    }
    sheets.push({
      name: sh.name,
      hidden: sh.hidden,
      kind,
      layout,
      header,
      lines: lines.length - before,
    });
  }
  if (!lines.length)
    review.push(
      "No detail header (DESCRIPTION + QUANTITY/UNIT) was found on any sheet.",
    );
  return { sha256, sheets, lines, review };
}

export function parseReferenceWorkbook(
  bytes: Uint8Array,
  sha256: string | null = null,
): ParsedReference {
  return parseSheets(readXlsx(bytes), sha256);
}
