/**
 * Price Book parsing and normalisation (pure).
 *
 * The Lumen starter book is historical material / unit-labour / budget data
 * supplied by the estimator, not verified current prices. Every field is kept
 * verbatim in `raw` next to the normalised value; an empty cell stays null
 * (never a firm zero) and an explicit "0" stays 0.
 */

export type CostBookSystem =
  | "electrical"
  | "fire_alarm"
  | "communications"
  | "security"
  | "av"
  | "theatrical"
  | "rigging";

export type CostBookAction =
  | "install"
  | "remove"
  | "reinstall"
  | "relocate"
  | "allowance";

export type SizeKind = "wire" | "conduit" | "amps" | "kva";

export type SizeInfo = {
  /** Text after "@" in the key, verbatim ("1/0", "0.75", "225"). */
  label: string;
  kind: SizeKind;
  /** Comparable magnitude: kcmil for wire, inches, amps or kVA. */
  order: number;
};

export type RawCostBookRow = Record<
  | "key"
  | "trade"
  | "csi"
  | "description"
  | "unit"
  | "material"
  | "labor_hours"
  | "package"
  | "budget_equipment"
  | "source"
  | "notes",
  string
>;

export type CostBookEntryInput = {
  key: string;
  family: string;
  trade: string;
  csi: string | null;
  description: string;
  /** Unit as written in the source (EA / LF / LS). */
  unit: string;
  /** Internal unit: LF becomes FT. */
  unitNormalized: "EA" | "FT" | "LS";
  /** Dollars per stated unit; null when blank. */
  material: number | null;
  /** Hours PER UNIT; null when blank. */
  laborHours: number | null;
  package: string | null;
  /** Historical/provisional package budget per unit; never a vendor quote. */
  budgetEquipment: number | null;
  source: string | null;
  notes: string | null;
  system: CostBookSystem;
  action: CostBookAction;
  size: SizeInfo | null;
  /** 1-based CSV line (header = line 1). */
  sourceRow: number;
  raw: RawCostBookRow;
};

export const COST_BOOK_HEADERS = [
  "key",
  "trade",
  "csi",
  "description",
  "unit",
  "material",
  "labor_hours",
  "package",
  "budget_equipment",
  "source",
  "notes",
] as const;

/** RFC 4180 CSV: quoted fields, doubled quotes, embedded commas/newlines. */
export function parseCsv(text: string): { cells: string[]; line: number }[] {
  const out: { cells: string[]; line: number }[] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  let line = 1;
  let rowLine = 1;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else {
        if (c === "\n") line++;
        cell += c;
      }
      continue;
    }
    if (c === '"') q = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\r") {
      // swallowed; \n ends the row
    } else if (c === "\n") {
      row.push(cell);
      out.push({ cells: row, line: rowLine });
      row = [];
      cell = "";
      line++;
      rowLine = line;
    } else cell += c;
  }
  if (q)
    throw new Error(`Unterminated quoted field starting on line ${rowLine}.`);
  if (cell !== "" || row.length) {
    row.push(cell);
    out.push({ cells: row, line: rowLine });
  }
  return out.filter((r) => !(r.cells.length === 1 && r.cells[0] === ""));
}

/** Blank → null; "0" → 0; anything non-numeric is an error. */
export function parseAmount(v: string, field: string): number | null {
  const t = v.trim();
  if (t === "") return null;
  if (!/^-?\d+(\.\d+)?$/.test(t))
    throw new Error(`${field} "${v}" is not a number.`);
  return Number(t);
}

/** Circular-mil area (kcmil) of a copper size label: "14", "1/0", "250". */
export function wireKcmil(label: string): number | null {
  const ought = /^([1-4])\/0$/.exec(label);
  const awg = ought
    ? 1 - Number(ought[1])
    : /^\d+$/.test(label)
      ? Number(label)
      : null;
  if (awg === null) return null;
  // AWG sizes run 4/0 (= -3) … 40; larger plain numbers are kcmil.
  if (!ought && awg >= 250) return awg;
  if (awg > 40) return null;
  const dMils = 5 * 92 ** ((36 - awg) / 39);
  return (dMils * dMils) / 1000;
}

const FAMILY_SIZE: Record<string, SizeKind> = {
  wire_cu: "wire",
  conduit_emt: "conduit",
  conduit_pvc: "conduit",
  panelboard: "amps",
  disconnect: "amps",
  breaker: "amps",
  equipment_connection: "amps",
  transformer: "kva",
};

/**
 * Families whose entries are size BRACKETS described in the source ("up to
 * 100A", "125-225A", "over 1200A"): a request fits the smallest bracket at or
 * above it. Wire and conduit sizes are discrete and must match exactly.
 */
export const BRACKET_FAMILIES = new Set([
  "panelboard",
  "disconnect",
  "breaker",
  "equipment_connection",
  "transformer",
]);

/** Implicit sizes for un-suffixed keys, read from their own description. */
const IMPLICIT_SIZE: Record<string, string> = { equipment_connection: "30" };

export function sizeFromKey(key: string): {
  family: string;
  size: SizeInfo | null;
} {
  const at = key.indexOf("@");
  const family = at < 0 ? key : key.slice(0, at);
  const label = at < 0 ? IMPLICIT_SIZE[key] : key.slice(at + 1);
  const kind = FAMILY_SIZE[family];
  if (!kind || label === undefined) return { family, size: null };
  const order = kind === "wire" ? wireKcmil(label) : Number(label);
  if (order === null || !Number.isFinite(order))
    throw new Error(`Size "${label}" in key ${key} is not understood.`);
  return { family, size: { label, kind, order } };
}

export function systemOf(
  trade: string,
  csi: string | null,
  key = "",
): CostBookSystem {
  const t = trade.trim().toLowerCase();
  // Removal rows share CSI 260505; their key names the system removed.
  if (/^demo_fa_/.test(key)) return "fire_alarm";
  if (/^demo_comm_/.test(key)) return "communications";
  if (/^demo_av_/.test(key)) return "av";
  if (/^demo_security_/.test(key)) return "security";
  if (t === "av") return "av";
  if (t === "theatrical lighting") return "theatrical";
  if (t === "rigging") return "rigging";
  const c = csi ?? "";
  if (/^2831/.test(c)) return "fire_alarm";
  if (/^28(13|15|20)/.test(c)) return "security";
  if (/^2741/.test(c)) return "av";
  if (/^27/.test(c)) return "communications";
  return "electrical";
}

const ALLOWANCE_KEYS = new Set([
  "temp_power",
  "testing",
  "grounding",
  "hangers",
  "firestopping",
  "demo_misc",
]);

export function actionOf(key: string): CostBookAction {
  if (ALLOWANCE_KEYS.has(key)) return "allowance";
  if (key.startsWith("remove_reinstall_")) return "reinstall";
  if (key.startsWith("relocate_")) return "relocate";
  if (key.startsWith("demo_")) return "remove";
  return "install";
}

export function normalizeUnit(u: string): "EA" | "FT" | "LS" {
  const t = u.trim().toUpperCase();
  if (t === "EA") return "EA";
  if (t === "LF" || t === "FT") return "FT";
  if (t === "LS") return "LS";
  throw new Error(`Unit "${u}" is not EA, LF/FT or LS.`);
}

export type HeaderMapping = Partial<
  Record<(typeof COST_BOOK_HEADERS)[number], number>
>;

/** Map header names (case/space-insensitive) to columns; all 11 required. */
export function mapHeaders(header: string[]): {
  mapping: HeaderMapping;
  missing: string[];
} {
  const norm = header.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const mapping: HeaderMapping = {};
  const missing: string[] = [];
  for (const h of COST_BOOK_HEADERS) {
    const i = norm.indexOf(h);
    if (i < 0) missing.push(h);
    else mapping[h] = i;
  }
  return { mapping, missing };
}

export type ParseResult = {
  entries: CostBookEntryInput[];
  errors: { line: number; message: string }[];
  duplicates: { key: string; lines: number[] }[];
};

/** Parse a header + rows grid into validated entries. */
export function parseCostBookRows(
  grid: { cells: string[]; line: number }[],
  explicitMapping?: HeaderMapping,
): ParseResult {
  const [head, ...body] = grid;
  if (!head)
    return {
      entries: [],
      errors: [{ line: 1, message: "Empty file." }],
      duplicates: [],
    };
  const { mapping, missing } = explicitMapping
    ? {
        mapping: explicitMapping,
        missing: COST_BOOK_HEADERS.filter(
          (h) => explicitMapping[h] === undefined,
        ),
      }
    : mapHeaders(head.cells);
  if (missing.length)
    return {
      entries: [],
      errors: [
        {
          line: head.line,
          message: `Missing column(s): ${missing.join(", ")}.`,
        },
      ],
      duplicates: [],
    };
  const entries: CostBookEntryInput[] = [];
  const errors: ParseResult["errors"] = [];
  const seen = new Map<string, number[]>();
  for (const r of body) {
    const raw = Object.fromEntries(
      COST_BOOK_HEADERS.map((h) => [h, r.cells[mapping[h] as number] ?? ""]),
    ) as RawCostBookRow;
    try {
      const key = raw.key.trim();
      if (!key) throw new Error("key is blank.");
      if (!raw.description.trim()) throw new Error("description is blank.");
      seen.set(key, [...(seen.get(key) ?? []), r.line]);
      const { family, size } = sizeFromKey(key);
      const csi = raw.csi.trim() || null;
      entries.push({
        key,
        family,
        trade: raw.trade.trim(),
        csi,
        description: raw.description,
        unit: raw.unit.trim(),
        unitNormalized: normalizeUnit(raw.unit),
        material: parseAmount(raw.material, "material"),
        laborHours: parseAmount(raw.labor_hours, "labor_hours"),
        package: raw.package.trim() || null,
        budgetEquipment: parseAmount(raw.budget_equipment, "budget_equipment"),
        source: raw.source === "" ? null : raw.source,
        notes: raw.notes === "" ? null : raw.notes,
        system: systemOf(raw.trade, csi, key),
        action: actionOf(key),
        size,
        sourceRow: r.line,
        raw,
      });
    } catch (e) {
      errors.push({
        line: r.line,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }
  const duplicates = [...seen]
    .filter(([, l]) => l.length > 1)
    .map(([key, lines]) => ({ key, lines }));
  return { entries, errors, duplicates };
}

export function parseCostBookCsv(
  text: string,
  mapping?: HeaderMapping,
): ParseResult {
  return parseCostBookRows(parseCsv(text), mapping);
}

export const LUMEN_SET = {
  code: "lumen-historical-v1",
  title: "Lumen historical starter book (v1)",
  label: "Historical starter data — requires review",
  sourceFileName: "costbook.csv (Lumen starter book)",
  sourceSha256:
    "e1672633515b54d358517645c45f5a2bb2d0b9d52862435e74b89f28fbc2d21d",
  expectedRows: 156,
} as const;
