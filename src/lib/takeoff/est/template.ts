/**
 * Row-7 estimate template headers and the named historical reference rate
 * set. The reference set is comparison data: it is used only when a caller
 * selects it by id, and its quantities are never a takeoff fallback.
 */
import { normalizeUnit } from "./quantities";

export type ColumnRole =
  | "serial"
  | "drawing"
  | "detail"
  | "csi"
  | "description"
  | "raw_qty"
  | "unit"
  | "waste"
  | "adj_qty"
  | "unit_material"
  | "material"
  | "labor_rate_per_hour"
  | "hours_per_unit"
  | "total_hours"
  | "labor_cost"
  | "unit_cost"
  | "total_cost";

const RULES: [RegExp, ColumnRole][] = [
  [/^SR\.?\s*NO\.?$|^SERIAL/, "serial"],
  [/^DWG\.?\s*NO\.?$|^DRAWING/, "drawing"],
  [/^DETAIL/, "detail"],
  [/^CSI/, "csi"],
  [/^DESCRIPTION/, "description"],
  [/^QTY\s*WITH\s*WASTAGE|^ADJUSTED\s*QTY/, "adj_qty"],
  [/^QUANTITY$|^QTY$|^RAW\s*QTY/, "raw_qty"],
  [/^UNIT$|^UOM$/, "unit"],
  [/^WASTAGE|^WASTE/, "waste"],
  [/^UNIT\s*MATERIAL\s*COST/, "unit_material"],
  [/^MATERIAL\s*COST/, "material"],
  // $/hour — must be checked before any "MANHOURS" rule
  [
    /^MANHOUR\s*RATE|^PREVAILING\s*WAGE\s*RATE|^LABOU?R\s*RATE|^HOURLY/,
    "labor_rate_per_hour",
  ],
  [
    /^UNIT\s*MAN\s*-?HOURS?|^HOURS\s*PER\s*UNIT|^UNIT\s*LABOU?R\s*HOURS/,
    "hours_per_unit",
  ],
  [/^TOTAL\s*MAN\s*-?HOURS|^TOTAL\s*LABOU?R\s*HOURS/, "total_hours"],
  [/^MAN\s*-?HOURS\s*COST|^LABOU?R\s*COST/, "labor_cost"],
  [/^UNIT\s*COST/, "unit_cost"],
  [/^TOTAL\s*COST/, "total_cost"],
];

/** Header cells (line breaks allowed) → column index by role. */
export function mapHeaders(
  cells: (string | null | undefined)[],
): Partial<Record<ColumnRole, number>> {
  const out: Partial<Record<ColumnRole, number>> = {};
  cells.forEach((c, i) => {
    const h = (c ?? "").replace(/\s+/g, " ").trim().toUpperCase();
    if (!h) return;
    for (const [re, role] of RULES)
      if (re.test(h)) {
        if (out[role] === undefined) out[role] = i;
        return;
      }
  });
  return out;
}

/** The application stores labor as minutes per unit; convert exactly once. */
export function hoursToMinutes(h: number): number {
  return h * 60;
}

export type ReferenceRow = {
  row: number;
  scope: string;
  section: string;
  description: string;
  rawQty: number | null;
  unit: string;
  waste: number | null;
  materialRate: number | null;
  laborRate: number | null;
  hoursPerUnit: number | null;
  record: "item" | "section" | "quote_control";
  cached: {
    material: number | null;
    hours: number | null;
    labor: number | null;
    total: number | null;
  };
};

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const num = (s: string | undefined) =>
  s === undefined || s.trim() === "" ? null : Number(s);

/** Parses the electrical-detail appendix CSV. Blank cells stay null (not zero). */
export function parseReferenceCsv(csv: string): ReferenceRow[] {
  const [head, ...rows] = csv.trim().split(/\r?\n/);
  const h = splitCsv(head);
  const ix = (n: string) => h.indexOf(n);
  return rows.map(splitCsv).map((c) => ({
    row: Number(c[ix("row")]),
    scope: c[ix("reference_scope")],
    section: c[ix("section")],
    description: c[ix("description")],
    rawQty: num(c[ix("raw_qty")]),
    unit: normalizeUnit(c[ix("unit")] ?? ""),
    waste: num(c[ix("waste_fraction")]),
    materialRate: num(c[ix("material_per_unit")]),
    laborRate: num(c[ix("labor_dollars_per_hour")]),
    hoursPerUnit: num(c[ix("hours_per_unit")]),
    record: c[ix("record")] as ReferenceRow["record"],
    cached: {
      material: num(c[ix("cached_material")]),
      hours: num(c[ix("cached_hours")]),
      labor: num(c[ix("cached_labor")]),
      total: num(c[ix("cached_line_total")]),
    },
  }));
}

export type ReferenceRateSet = {
  id: string;
  title: string;
  note: string;
  policy: {
    laborRate: number;
    overhead: number;
    profit: number;
    profitBase: "direct";
    bond: number;
    allowance: number;
    waste: "material_and_labor";
  };
  rates: {
    description: string;
    unit: string;
    materialRate: number | null;
    hoursPerUnit: number | null;
    source: string;
  }[];
};

/**
 * Historical ConstructEm estimate for NY10502 (Ardsley). Rates are supplied
 * historical estimating inputs — not prices read from drawings and not
 * verified current market prices. Selection must be explicit.
 */
export const ARDSLEY_REFERENCE: ReferenceRateSet = {
  id: "ref-ardsley-constructem-2025",
  title: "NY10502 Ardsley Middle School — ConstructEm reference (historical)",
  note: "Historical comparison set. Never applied automatically; quantities are not a takeoff fallback.",
  policy: {
    laborRate: 162,
    overhead: 0.2,
    profit: 0.2,
    profitBase: "direct",
    bond: 0.0365,
    allowance: 125000,
    waste: "material_and_labor",
  },
  rates: [
    ['4"C EMT', "FT", 19.99, 0.2, 11],
    ['3"C EMT', "FT", 14.77, 0.16, 11],
    ['2"C EMT', "FT", 7.31, 0.1, 15],
    ['1-1/4"C EMT', "FT", 5.04, 0.08, 20],
    ['1"C EMT', "FT", 3.24, 0.07, 228],
    ['3/4"C EMT', "FT", 1.77, 0.062, 23],
    ["#12 THHN SOLID", "FT", 0.17888, 0.00727, 130],
    ["#10 THHN", "FT", 0.2796, 0.008, 47],
    ["#12/3C SOLID MC CABLE", "FT", 1.397, 0.02392, 115],
    ["CAT6 CABLE", "FT", 0.23, 0.01, 232],
    ["DUPLEX RECEPTACLE", "EA", 10.5, 0.24, 139],
    ["GFCI, DUPLEX RECEPTACLE", "EA", 26.5, 0.26, 165],
    ["WP, GFCI DUPLEX RECEPTACLE", "EA", 36.5, 0.35, 140],
    ["JUNCTION BOX", "EA", 40, 0.2, 168],
    ["20A/1P CIRCUIT BREAKER", "EA", 22, 0.18, 72],
    ["SINGLE POLE SWITCH", "EA", 8.2, 0.16, 210],
    ["DIMMER SWITCH", "EA", 28.74, 0.3, 211],
    [
      "DUAL TECHNOLOGY OCCUPANCY SENSOR, CEILING MOUNTED",
      "EA",
      168.57,
      0.55,
      209,
    ],
    ["PHOTOCELL", "EA", 46.5, 0.45, 218],
    ["WIRELESS ACCESS POINT", "EA", 315.2, 0.65, 239],
    ["DATA OUTLET", "EA", 28.65, 0.24, 237],
    ["CLOCK", "EA", 295.62, 1, 255],
    ["WALL MOUNTED PUBLIC ADDRESS SPEAKER", "EA", 245.2, 0.75, 256],
    ["SMOKE DETECTOR", "EA", 85.62, 0.55, 273],
    ["HEAT DETECTOR", "EA", 61.2, 0.45, 275],
    ["FIRE ALARM MANUAL PULL STATION", "EA", 91.2, 0.4, 281],
    ["FIRE ALARM DOOR RELEASE", "EA", 121.57, 0.6, 282],
    ["CARD READER", "EA", 145.62, 0.45, 301],
    ["DOOR CONTACT", "EA", 33.21, 0.3, 302],
    ["CEILING MOUNTED MOTION DETECTOR", "EA", 125, 0.55, 307],
    ["BACK BOX", "EA", 4.5, 0.19, 287],
  ].map(([d, u, m, h, r]) => ({
    description: d as string,
    unit: u as string,
    materialRate: m as number,
    hoursPerUnit: h as number,
    source: `Electrical - AMS row ${r} (reference workbook)`,
  })),
};

export const REFERENCE_SETS: Record<string, ReferenceRateSet> = {
  [ARDSLEY_REFERENCE.id]: ARDSLEY_REFERENCE,
};

/** Explicit selection only — unknown or absent id returns null. */
export function selectReferenceSet(
  id: string | null | undefined,
): ReferenceRateSet | null {
  return id ? (REFERENCE_SETS[id] ?? null) : null;
}
