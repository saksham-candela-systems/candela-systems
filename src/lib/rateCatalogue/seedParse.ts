/**
 * Parse rate-catalogue seed files (xlsx workbook or the JSON exports) into
 * normalised rows. Pure — no database access — so it is unit-testable.
 *
 * Rates in the seed are already per ONE unit. A per-unit cell is only
 * computed (total ÷ units in basis) when the cached value is MISSING; an
 * existing per-unit value is never divided again.
 */
import type { CrosswalkMatchClass, RateSourceType } from "@/server/db/schema";

export type SourceSeed = {
  code: string;
  title: string;
  editionYear: number | null;
  rateType: RateSourceType;
  fileName: string | null;
  notes: string | null;
};

export type CatalogueSeed = {
  itemCode: string;
  sourceCode: string;
  section: string | null;
  description: string;
  unit: string | null;
  originalUnit: string | null;
  unitsInBasis: number | null;
  materialRate: number | null;
  laborHours: number | null;
  laborDollars: number | null;
  directRate: number | null;
  editionYear: number | null;
  rateType: RateSourceType | null;
  rateClass: string | null;
  crewCode: string | null;
  pageRef: string | null;
  assumptions: string | null;
  sourceAudit: string | null;
  status: string;
};

export type CrosswalkSeed = {
  projectId: number | null;
  takeoffRowId: string | null;
  sampleDescription: string | null;
  itemCode: string;
  matchClass: CrosswalkMatchClass;
  note: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
};

export type SkipReport = Record<string, number>;

export type ParsedSeed = {
  sources: SourceSeed[];
  catalogue: CatalogueSeed[];
  crosswalk: CrosswalkSeed[];
  rowsRead: number;
  skipped: SkipReport;
};

export function emptySeed(): ParsedSeed {
  return {
    sources: [],
    catalogue: [],
    crosswalk: [],
    rowsRead: 0,
    skipped: {},
  };
}

export function skip(report: SkipReport, reason: string) {
  report[reason] = (report[reason] ?? 0) + 1;
}

/** "$1,234.50" → 1234.5; blanks, dashes and text → null. */
export function parseMoney(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v)
    .trim()
    .replace(/[$,\s]/g, "");
  if (!s || !/^-?\d*\.?\d+(e-?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function year(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  const m = String(v ?? "").match(/\b(19|20)\d{2}\b/);
  return m ? Number(m[0]) : null;
}

function rateType(v: unknown): RateSourceType | null {
  const s = String(v ?? "").toLowerCase();
  if (s.includes("publish")) return "published";
  if (s.includes("preview")) return "preview";
  if (s.includes("sample")) return "sample";
  return null;
}

function matchClass(v: unknown): CrosswalkMatchClass {
  const s = String(v ?? "").toLowerCase();
  if (s === "close" || s === "conditional" || s === "none") return s;
  return "unreviewed";
}

const norm = (h: unknown) =>
  String(h ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9$/]+/g, " ")
    .trim();

/** Per-unit value, or total ÷ units in basis only when per-unit is missing. */
export function perUnit(
  perUnitValue: unknown,
  total: unknown,
  unitsInBasis: number | null,
): number | null {
  const v = parseMoney(perUnitValue);
  if (v !== null) return v;
  const t = parseMoney(total);
  if (t === null || !unitsInBasis) return null;
  return t / unitsInBasis;
}

// ─── JSON ──────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function pick(o: Obj, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return null;
}

export function parseSourcesJson(rows: Obj[], out: ParsedSeed) {
  for (const o of rows) {
    const code = str(pick(o, "code", "source_code", "source_id"));
    if (!code) {
      skip(out.skipped, "source without a code");
      continue;
    }
    out.sources.push({
      code,
      title: str(pick(o, "title", "name")) ?? code,
      editionYear: year(pick(o, "edition_year", "edition")),
      rateType: rateType(pick(o, "rate_type")) ?? "sample",
      fileName: str(pick(o, "file_name", "file")),
      notes: str(pick(o, "notes", "note")),
    });
  }
}

export function catalogueFromObject(
  o: Obj,
  out: ParsedSeed,
): CatalogueSeed | null {
  out.rowsRead++;
  const itemCode = str(pick(o, "item_code"));
  const description = str(pick(o, "description"));
  const sourceCode = str(pick(o, "source_code"));
  if (!itemCode && !description) {
    skip(out.skipped, "blank row");
    return null;
  }
  if (!itemCode) {
    skip(out.skipped, "missing item code");
    return null;
  }
  if (!description) {
    skip(out.skipped, "missing description");
    return null;
  }
  if (!sourceCode) {
    skip(out.skipped, "missing source");
    return null;
  }
  const unitsInBasis = parseMoney(pick(o, "units_in_basis"));
  const audit: Obj = {};
  for (const [k, v] of Object.entries(o))
    if (k.startsWith("source_") && k !== "source_code" && v !== null)
      audit[k] = v;
  return {
    itemCode,
    sourceCode,
    section: str(pick(o, "section")),
    description,
    unit: str(pick(o, "unit")),
    originalUnit: str(pick(o, "original_unit")),
    unitsInBasis,
    materialRate: perUnit(
      pick(o, "material_rate"),
      pick(o, "material_total"),
      unitsInBasis,
    ),
    laborHours: perUnit(
      pick(o, "labor_hours"),
      pick(o, "labor_hours_total"),
      unitsInBasis,
    ),
    laborDollars: parseMoney(pick(o, "labor_dollars")),
    directRate: parseMoney(pick(o, "direct_rate")),
    editionYear: year(pick(o, "edition_year")),
    rateType: rateType(pick(o, "rate_type")),
    rateClass: str(pick(o, "rate_class")),
    crewCode: str(pick(o, "crew_code")),
    pageRef: str(pick(o, "page_ref")),
    assumptions: str(pick(o, "assumptions")),
    sourceAudit: Object.keys(audit).length ? JSON.stringify(audit) : null,
    status: str(pick(o, "status")) ?? "active",
  };
}

export function parseCatalogueJson(rows: Obj[], out: ParsedSeed) {
  for (const o of rows) {
    const r = catalogueFromObject(o, out);
    if (r) out.catalogue.push(r);
  }
}

export function parseCrosswalkJson(rows: Obj[], out: ParsedSeed) {
  for (const o of rows) {
    const itemCode = str(
      pick(o, "catalogue_item_code", "item_code", "catalogue_item_id"),
    );
    if (!itemCode) {
      skip(out.skipped, "crosswalk row without a catalogue item");
      continue;
    }
    const at = str(pick(o, "reviewed_at"));
    const pid = parseMoney(pick(o, "project_id"));
    out.crosswalk.push({
      projectId: pid !== null && Number.isInteger(pid) ? pid : null,
      takeoffRowId: str(pick(o, "takeoff_row_id")),
      sampleDescription: str(pick(o, "sample_description", "description")),
      itemCode,
      matchClass: matchClass(pick(o, "match_class")),
      note: str(pick(o, "note", "notes")),
      reviewedBy: str(pick(o, "reviewed_by")),
      reviewedAt: at && !Number.isNaN(Date.parse(at)) ? new Date(at) : null,
    });
  }
}

/** Route a JSON file by name or by shape. */
export function parseJsonFile(name: string, text: string, out: ParsedSeed) {
  const data = JSON.parse(text) as unknown;
  const rows = (Array.isArray(data) ? data : []) as Obj[];
  const n = name.toLowerCase();
  const first = rows[0] ?? {};
  if (n.includes("crosswalk") || "match_class" in first)
    parseCrosswalkJson(rows, out);
  else if (n.includes("source") && !("item_code" in first))
    parseSourcesJson(rows, out);
  else parseCatalogueJson(rows, out);
}

// ─── XLSX ──────────────────────────────────────────────────────────────────

type Cell = { v?: unknown; f?: string } | undefined;
type Grid = Cell[][];

function findHeader(grid: Grid, mustHave: string): number {
  for (let i = 0; i < Math.min(grid.length, 30); i++)
    if (grid[i]?.some((c) => norm(c?.v) === mustHave)) return i;
  return -1;
}

function columnFinder(header: Cell[]) {
  const names = header.map((c) => norm(c?.v));
  return (...tests: ((h: string) => boolean)[]) => {
    for (const t of tests) {
      const i = names.findIndex(t);
      if (i >= 0) return i;
    }
    return -1;
  };
}

const is = (s: string) => (h: string) => h === s;
const has =
  (...parts: string[]) =>
  (h: string) =>
    parts.every((p) => h.includes(p));

export function parseSourcesGrid(grid: Grid, out: ParsedSeed) {
  let h = findHeader(grid, "source id");
  if (h < 0) h = findHeader(grid, "code");
  if (h < 0) return;
  const col = columnFinder(grid[h]);
  const cCode = col(is("source id"), is("code"));
  const cTitle = col(is("title"), has("title"), is("name"), has("book"));
  const cYear = col(has("edition"), has("year"));
  const cType = col(is("rate type"), has("type"));
  const cFile = col(has("file"));
  const cNotes = col(has("note"));
  const v = (r: Cell[], i: number) => (i >= 0 ? r[i]?.v : null);
  for (const r of grid.slice(h + 1)) {
    const code = str(v(r, cCode));
    if (!code) continue;
    out.sources.push({
      code,
      title: str(v(r, cTitle)) ?? code,
      editionYear: year(v(r, cYear)),
      rateType: rateType(v(r, cType)) ?? "sample",
      fileName: str(v(r, cFile)),
      notes: str(v(r, cNotes)),
    });
  }
}

export function parseCatalogueGrid(grid: Grid, out: ParsedSeed) {
  const h = findHeader(grid, "item id");
  if (h < 0)
    throw new Error('No "Item ID" header in the "Rate catalogue" sheet.');
  const col = columnFinder(grid[h]);
  const perUnitCol = (h: string) => /\/\s*unit|per unit/.test(h);
  const c = {
    item: col(is("item id")),
    section: col(is("section")),
    name: col(is("item name"), is("description")),
    unit: col(is("unit")),
    mat: col(is("material $/unit"), (x) => has("material")(x) && perUnitCol(x)),
    hrs: col(
      is("install hours/unit"),
      (x) => has("hour")(x) && perUnitCol(x) && !x.includes("$"),
    ),
    matTotal: col((x) => has("material")(x) && !perUnitCol(x)),
    hrsTotal: col((x) => has("hour")(x) && !perUnitCol(x) && !x.includes("$")),
    origUnit: col(is("original unit")),
    basis: col(is("units in original basis"), has("basis")),
    edition: col(is("edition"), has("edition")),
    type: col(is("rate type")),
    source: col(is("source id")),
    page: col(is("page"), has("page")),
    laborDollars: col(
      (x) =>
        (has("labor")(x) || has("labour")(x) || has("install")(x)) &&
        x.includes("$"),
    ),
    direct: col(has("direct")),
    rateClass: col(is("rate class"), has("class")),
    crew: col(has("crew")),
    assumptions: col(has("assumption"), has("note")),
    status: col(is("status")),
  };
  const used = new Set(Object.values(c));
  const header = grid[h];
  for (const r of grid.slice(h + 1)) {
    const v = (i: number) => (i >= 0 ? r[i]?.v : null);
    const itemRaw = norm(v(c.item));
    if (itemRaw === "item id") {
      skip(out.skipped, "repeated header row");
      continue;
    }
    if (r.every((x) => x?.v === undefined || x?.v === null || x?.v === "")) {
      continue; // fully blank rows aren't data rows
    }
    const audit: Obj = {};
    header.forEach((hc, i) => {
      const val = r[i]?.v;
      if (
        !used.has(i) &&
        hc?.v &&
        val !== undefined &&
        val !== null &&
        val !== ""
      )
        audit[`source_${norm(hc.v).replace(/\s+/g, "_")}`] = val;
    });
    const unitsInBasis = parseMoney(v(c.basis));
    const row = catalogueFromObject(
      {
        item_code: v(c.item),
        section: v(c.section),
        description: v(c.name),
        unit: v(c.unit),
        original_unit: v(c.origUnit),
        units_in_basis: unitsInBasis,
        material_rate: v(c.mat),
        material_total: v(c.matTotal),
        labor_hours: v(c.hrs),
        labor_hours_total: v(c.hrsTotal),
        labor_dollars: v(c.laborDollars),
        direct_rate: v(c.direct),
        edition_year: v(c.edition),
        rate_type: v(c.type),
        rate_class: v(c.rateClass),
        crew_code: v(c.crew),
        page_ref: v(c.page),
        assumptions: v(c.assumptions),
        status: v(c.status),
        source_code: v(c.source),
        ...audit,
      },
      out,
    );
    if (row) out.catalogue.push(row);
  }
}

/** Read the "Sources" and "Rate catalogue" sheets (cached formula values). */
export async function parseWorkbook(bytes: Uint8Array, out: ParsedSeed) {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(bytes, { type: "array", cellFormula: true });
  const grid = (name: string): Grid | null => {
    const key = wb.SheetNames.find(
      (n) => n.trim().toLowerCase() === name.toLowerCase(),
    );
    if (!key) return null;
    const ws = wb.Sheets[key];
    if (!ws["!ref"]) return [];
    const range = XLSX.utils.decode_range(ws["!ref"]);
    const g: Grid = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: Cell[] = [];
      for (let col = range.s.c; col <= range.e.c; col++)
        row.push(ws[XLSX.utils.encode_cell({ r, c: col })] as Cell);
      g.push(row);
    }
    return g;
  };
  const sources = grid("Sources");
  if (sources) parseSourcesGrid(sources, out);
  const cat = grid("Rate catalogue");
  if (!cat) throw new Error('The workbook has no "Rate catalogue" sheet.');
  parseCatalogueGrid(cat, out);
}

/** Within one upload, the first occurrence of an item code wins. */
export function dedupe(out: ParsedSeed) {
  const seen = new Set<string>();
  out.catalogue = out.catalogue.filter((r) => {
    if (seen.has(r.itemCode)) {
      skip(out.skipped, "duplicate item code in file");
      return false;
    }
    seen.add(r.itemCode);
    return true;
  });
  // Same item in several editions (same description and unit): keep only
  // the latest edition, so the catalogue has one rate per item.
  const itemKey = (r: CatalogueSeed) =>
    `${r.description.trim().toLowerCase().replace(/\s+/g, " ")}|${(r.unit ?? "").toUpperCase()}`;
  const latest = new Map<string, CatalogueSeed>();
  for (const r of out.catalogue) {
    const k = itemKey(r);
    const cur = latest.get(k);
    if (!cur || (r.editionYear ?? 0) >= (cur.editionYear ?? 0))
      latest.set(k, r);
  }
  out.catalogue = out.catalogue.filter((r) => {
    if (latest.get(itemKey(r)) === r) return true;
    skip(out.skipped, "older edition of the same item");
    return false;
  });
  const codes = new Set<string>();
  out.sources = out.sources.filter((s) => {
    if (codes.has(s.code)) return false;
    codes.add(s.code);
    return true;
  });
}
