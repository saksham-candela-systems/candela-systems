/**
 * src/lib/quickQuoteTables.ts
 *
 * Reading pasted fixture tables reliably. Pure.
 *
 *   - `annotateTableUnits`: Markdown, pipe-separated and tab-separated
 *     tables state units once, in the header ("Material Cost / Fixture").
 *     Each header's unit is written next to the numbers in ITS column only,
 *     so unit detection reads a table the way a person does.
 *   - `verifyCollapsedRows`: a table copied from a web page often loses every
 *     separator: "…Retrofit10$120$4522x2 Fluorescent…". The AI's reading of
 *     each row is accepted only if its cells reproduce the text exactly,
 *     anchored on the row numbers. Where a boundary could be read two ways,
 *     the row is refused and the user is asked to paste separated rows —
 *     amounts are never guessed, and never inferred from expected totals.
 */

import type { CostUnit, NumField, RateKey } from "@/lib/quickQuote";

export function headerUnit(header: string): CostUnit | null {
  const h = header.toLowerCase();
  if (/(per\s*(hr|hour)\b|\/\s*(hr|hour)\b|hourly)/.test(h)) return "per_hour";
  if (
    /(per\s*(fixture|unit|light|lamp|each|ea)\b|\/\s*(fixture|unit|light|ea|each)|\beach\b|\bea\b|\bunit\s+(cost|price)\b)/.test(
      h,
    )
  ) {
    return "per_fixture";
  }
  if (/(\btotal\b|lump\s*sum|\bextended\b)/.test(h)) return "total";
  return null;
}

const UNIT_PHRASE: Record<CostUnit, string> = {
  per_fixture: "per fixture",
  per_hour: "per hour",
  total: "total",
  unknown: "",
};

function cellsOf(line: string): string[] | null {
  if (line.includes("\t")) {
    const cells = line.split("\t").map((c) => c.trim());
    return cells.length >= 2 ? cells : null;
  }
  if (line.includes("|")) {
    // "\|" is a literal pipe inside a cell (written by `gridToMarkdown`).
    const cells = line
      .trim()
      .replace(/^\||(?<!\\)\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((c) => c.replace(/\\\|/g, "|").trim());
    return cells.length >= 2 ? cells : null;
  }
  return null;
}

/** The cells of one table line (tab- or pipe-separated), or null. */
export { cellsOf as tableLineCells };

/**
 * Writes each column header's unit beside the numbers under it. Used only
 * for reading units; the stored request is never changed.
 */
export function annotateTableUnits(text: string): string {
  let header: (CostUnit | null)[] | null = null;
  return text
    .split(/\r?\n/)
    .map((line) => {
      const cells = cellsOf(line);
      if (!cells) {
        // A blank line inside a table (e.g. after the header) doesn't end it.
        if (line.trim() !== "") header = null;
        return line;
      }
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) return line;
      if (!header) {
        header = cells.map(headerUnit);
        return line;
      }
      const units = header;
      return cells
        .map((c, i) => {
          const u = units[i];
          return u && /\d/.test(c) && headerUnit(c) === null
            ? `${c} ${UNIT_PHRASE[u]}`
            : c;
        })
        .join(" | ");
    })
    .join("\n");
}

// ---------------------------------------------------------------------------
// Collapsed tables
// ---------------------------------------------------------------------------

export type RowReading = {
  existingFixture?: string | null;
  product: string | null;
  quantity: number | null;
  material: { amount: number | null };
  labor: { amount: number | null };
};

export type RowCheck = { ok: true } | { ok: false; reason: string };

export type CollapsedCheck =
  | { collapsed: false }
  | {
      collapsed: true;
      /** One per reading, in order; null for readings with no name (not rows). */
      rows: (RowCheck | null)[];
      units: { material: CostUnit | null; labor: CostUnit | null };
      /** A short excerpt showing the run-together text. */
      sample: string;
      allOk: boolean;
    };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function moneyPattern(a: number): string {
  const alts = new Set([
    String(a),
    a.toFixed(2),
    a.toLocaleString("en-US", { maximumFractionDigits: 2 }),
    a.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }),
  ]);
  return String.raw`\$\s*(?:${[...alts].map(esc).join("|")})`;
}

/** The line holding a run-together table: many amounts, no separators. */
export function collapsedLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (line.includes("|") || line.includes("\t")) continue;
    // Run-together cells put an amount straight after another number
    // ("…Retrofit10$120$45…"). Ordinary prose — "4ft", "96W", "$54
    // material, $48 labor" — always has a space or word before each "$".
    if ((line.match(/\$\s*\d/g) ?? []).length >= 4 && /\d\$\d/.test(line)) {
      return line;
    }
  }
  return null;
}

function rowBody(r: RowReading, index: string | null): string | null {
  const parts: string[] = [];
  if (r.existingFixture) parts.push(esc(r.existingFixture));
  if (r.product) parts.push(esc(r.product));
  if (r.quantity !== null) parts.push(String(r.quantity));
  if (r.material.amount !== null) parts.push(moneyPattern(r.material.amount));
  if (r.labor.amount !== null) parts.push(moneyPattern(r.labor.amount));
  if (parts.length < 2) return null;
  return `${index ? `${index}\\s*` : ""}${parts.join(String.raw`\s*`)}`;
}

function firstCell(r: RowReading): string | null {
  return r.existingFixture || r.product || null;
}

/**
 * Checks the AI's row readings against a run-together table. A row passes
 * only if its cells, in order, account for exactly the text between its row
 * number and the next row's (or the end of the line).
 */
export function verifyCollapsedRows(
  source: string,
  readings: RowReading[],
): CollapsedCheck {
  const line = collapsedLine(source);
  if (!line) return { collapsed: false };
  const firstDollar = line.search(/\$\s*\d/);
  const sample = line
    .slice(Math.max(0, firstDollar - 25), firstDollar + 20)
    .trim();

  const named = readings
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => firstCell(r) !== null);

  // Are rows numbered (a "#" column)? Decided by whether row 1 is.
  const first = named[0]?.r;
  const numbered = first
    ? new RegExp(`(?<!\\d)1\\s*${esc(firstCell(first) as string)}`).test(line)
    : false;

  const rows: (RowCheck | null)[] = readings.map(() => null);
  let rowsStart = line.length;
  named.forEach(({ r, i }, k) => {
    const body = rowBody(r, numbered ? String(k + 1) : null);
    if (!body) {
      rows[i] = { ok: false, reason: "too little of the row could be read" };
      return;
    }
    const next = named[k + 1]?.r;
    const nextStart = next
      ? `(?=\\s*${numbered ? String(k + 2) : ""}\\s*${esc(firstCell(next) as string)})`
      : String.raw`(?=\s*$)`;
    const re = new RegExp(
      `${numbered && k === 0 ? "(?<!\\d)" : ""}${body}${nextStart}`,
    );
    const m = re.exec(line);
    if (!m) {
      rows[i] = { ok: false, reason: "its cells don't match the pasted text" };
      return;
    }
    if (k === 0) rowsStart = m.index;
    // Without row numbers, an amount followed by a row that starts with a
    // digit could have absorbed it ("$45" + "2x2" vs "$452" + "x2").
    if (
      !numbered &&
      next &&
      /^\d/.test(firstCell(next) as string) &&
      r.labor.amount !== null
    ) {
      rows[i] = {
        ok: false,
        reason:
          "its last amount runs straight into the next row, which starts with a number",
      };
      return;
    }
    // A name ending in a digit runs into the quantity ("…T810" = T8 + 10?).
    const lastName = r.product ?? r.existingFixture ?? "";
    if (r.quantity !== null && /\d$/.test(lastName)) {
      rows[i] = {
        ok: false,
        reason: "the product name ends in a number that runs into the quantity",
      };
      return;
    }
    rows[i] = { ok: true };
  });

  const header = line.slice(0, rowsStart);
  const mi = header.search(/material/i);
  const li = header.search(/labou?r/i);
  const slice = (from: number, to: number) =>
    from < 0 ? "" : header.slice(from, to < 0 || to < from ? undefined : to);
  const units = {
    material: mi < 0 ? null : headerUnit(slice(mi, li > mi ? li : -1)),
    labor: li < 0 ? null : headerUnit(slice(li, mi > li ? mi : -1)),
  };
  const checked = rows.filter((r): r is RowCheck => r !== null);
  return {
    collapsed: true,
    rows,
    units,
    sample,
    allOk: checked.length > 0 && checked.every((r) => r.ok),
  };
}

// ---------------------------------------------------------------------------
// Structured fixture rows
// ---------------------------------------------------------------------------
//
// A fixture table (Markdown, pipe- or tab-separated) or a semicolon-separated
// paragraph list is read into explicit rows: each cell keeps its heading, its
// unit and the row it came from. Validation then compares the model's reading
// field by field against the SAME row — a number that merely appears
// somewhere in the request is never evidence for a particular cell.

export type RowField =
  | "existingFixture"
  | "product"
  | "quantity"
  | "material"
  | "labor"
  | "laborMinutes"
  | "laborHours"
  | "misc"
  | "recycling"
  | "wattsBefore"
  | "wattsAfter";

export const ROW_FIELD_LABEL: Record<RowField, string> = {
  existingFixture: "existing fixture",
  product: "replacement",
  quantity: "quantity",
  material: "material cost",
  labor: "labor",
  laborMinutes: "labor minutes",
  laborHours: "labor hours",
  misc: "miscellaneous",
  recycling: "recycling",
  wattsBefore: "existing watts",
  wattsAfter: "proposed watts",
};

export type SourceCell = {
  /** The cell as written. */
  raw: string;
  /** Text for descriptions; a number for numeric fields; null = unreadable. */
  value: string | number | null;
  /** Unit stated in the heading or next to the value; null = not stated. */
  unit: CostUnit | null;
  /** The column heading (table) or phrase (paragraph) it was read from. */
  heading: string;
  /**
   * Collapsed tables only: the cell's text supports more than one reading.
   * `value` is then null and these are the possible values, for a question.
   */
  candidates?: number[];
};

export type SourceRow = {
  /** 1-based position among the fixture rows. */
  index: number;
  /** "table row 3" / "list item 3" — shown when a value is questioned. */
  ref: string;
  text: string;
  cells: Partial<Record<RowField, SourceCell>>;
  /** Collapsed tables only: why none of this row's values could be read. */
  unresolved?: string;
};

export type SourceRows = {
  kind: "table" | "paragraph";
  rows: SourceRow[];
  /** Table only: each heading and the field it maps to (null = ignored). */
  columns?: { heading: string; field: RowField | "index" | null }[];
  /** Set when the rows were read from a table whose separators were lost. */
  collapsed?: { sample: string; headerRead: boolean };
};

const NUMERIC_FIELDS = new Set<RowField>([
  "quantity",
  "material",
  "labor",
  "laborMinutes",
  "laborHours",
  "misc",
  "recycling",
  "wattsBefore",
  "wattsAfter",
]);

const bare = (s: string) =>
  s
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Maps a column heading to a row field, tolerating spelling variations. */
export function mapHeading(heading: string): RowField | "index" | null {
  const h = bare(heading)
    .toLowerCase()
    .replace(/[.:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!h) return null;
  if (/^(#|no|nbr|num|number|row|line|item|ref)$/.test(h)) return "index";
  const watts = /\b(w|watts?|wattage)\b/;
  if (watts.test(h) && !/\$/.test(h)) {
    if (/\b(old|existing|exist|before|current|pre)\b/.test(h))
      return "wattsBefore";
    if (/\b(new|proposed|after|led|post|replacement)\b/.test(h))
      return "wattsAfter";
  }
  if (
    /^(qty|quantity|count|units?|fixtures?|#\s*of\s*\w+|no\s+of\s+\w+)$/.test(h)
  )
    return "quantity";
  if (/\b(qty|quantity)\b/.test(h)) return "quantity";
  if (/\b(misc\w*|sundr\w*|consumables?)\b/.test(h)) return "misc";
  if (/\b(recycl\w*|dispos\w*)\b/.test(h)) return "recycling";
  if (/\b(labou?r|install\w*)\b/.test(h) && /\b(min|mins|minutes?)\b/.test(h))
    return "laborMinutes";
  if (
    /\b(labou?r|install\w*)\b/.test(h) &&
    /\b(hr|hrs|hours?)\b/.test(h) &&
    !/\$|\/\s*(hr|hour)|per\s+(hr|hour)/.test(h)
  )
    return "laborHours";
  if (/^(min|mins|minutes)$/.test(h)) return "laborMinutes";
  if (/\bmaterials?\b/.test(h)) return "material";
  if (/\b(labou?r|install\w*)\b/.test(h)) return "labor";
  if (
    /\b(replacement|proposed|new fixture|led retrofit|retrofit|replace\w*|product|led fixture)\b/.test(
      h,
    )
  )
    return "product";
  if (
    /\b(existing|current|old)\b/.test(h) ||
    /^(fixture|fixture type|description|type)$/.test(h)
  )
    return "existingFixture";
  return null;
}

/** A plain number from a cell ("$1,234.50", "**120**", "96 W"); null otherwise. */
export function cellNumber(raw: string): number | null {
  const t = bare(raw)
    .replace(/^\$\s*/, "")
    .replace(/\s*(w|watts?|min|mins|minutes|hrs?|hours?)$/i, "")
    .replace(/,(?=\d{3}\b)/g, "");
  return /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
}

function isSeparatorRow(cells: string[]) {
  return cells.every((c) => /^:?-{2,}:?$/.test(c.trim()) || c.trim() === "");
}

/**
 * Reads the first fixture table in `text` into structured rows. A table
 * qualifies only when its headings map to a quantity and at least one
 * description column. Totals and instruction rows (no quantity) are skipped.
 */
export function parseTableRows(text: string): SourceRows | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const headCells = cellsOf(lines[i]);
    if (!headCells) continue;
    const columns = headCells.map((h) => ({
      heading: bare(h),
      field: mapHeading(h),
    }));
    const has = (f: RowField) => columns.some((c) => c.field === f);
    if (!has("quantity") || !(has("existingFixture") || has("product")))
      continue;
    const units = headCells.map((h) => headerUnit(bare(h)));
    const rows: SourceRow[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j];
      if (line.trim() === "") {
        if (rows.length === 0) continue;
        break;
      }
      const cells = cellsOf(line);
      if (!cells) break;
      if (isSeparatorRow(cells)) continue;
      const row: SourceRow = {
        index: rows.length + 1,
        ref: "",
        text: line.trim(),
        cells: {},
      };
      columns.forEach((col, k) => {
        if (!col.field || col.field === "index") return;
        const raw = (cells[k] ?? "").trim();
        if (!raw) return;
        const numeric = NUMERIC_FIELDS.has(col.field);
        row.cells[col.field] = {
          raw,
          value: numeric ? cellNumber(raw) : bare(raw),
          unit:
            col.field === "laborMinutes" || col.field === "laborHours"
              ? null
              : units[k],
          heading: col.heading,
        };
      });
      const desc =
        (row.cells.existingFixture?.value as string | undefined) ??
        (row.cells.product?.value as string | undefined) ??
        "";
      // Totals, subtotals and instruction rows are not fixtures.
      if (/^(sub)?totals?\b|^grand total/i.test(desc)) continue;
      if (row.cells.quantity === undefined || !desc) continue;
      const idxCol = columns.findIndex((c) => c.field === "index");
      const label = idxCol >= 0 ? bare(cells[idxCol] ?? "") : "";
      row.ref = `table row ${label && /^\d+$/.test(label) ? label : row.index}`;
      rows.push(row);
    }
    if (rows.length >= 2) return { kind: "table", rows, columns };
    i = j;
  }
  return null;
}

const PARA_ROW =
  /(?:^|\.\s+|\b(?:add|and|include|plus)\s+)(\d[\d,]*)\s+(.+?)\s+(?:replaced\s+(?:with|by)|to\s+be\s+replaced\s+(?:with|by)|→|->)\s+(.+?)\s+at\s+(.+?)\s*\.?\s*$/i;

function paraAmount(
  attrs: string,
  word: RegExp,
): { value: number; unit: CostUnit | null; raw: string } | null {
  const re = new RegExp(
    String.raw`\$\s*(\d[\d,]*(?:\.\d+)?)\s*(?:of\s+)?(?:${word.source})(?:\s+(?:cost|costs|amount))?(\s*(?:per|\/|a)\s*(?:fixture|unit|each|ea)\b|\s+each\b)?`,
    "i",
  );
  const m = re.exec(attrs);
  if (!m) return null;
  return {
    value: Number(m[1].replace(/,/g, "")),
    unit: m[2] ? "per_fixture" : null,
    raw: m[0].trim(),
  };
}

/**
 * Reads a paragraph that lists fixtures separated by semicolons, e.g.
 * "120 2×4 Troffers replaced with 2×4 LED Panels at $54 material cost, 30
 * labor minutes, $48 labor per fixture, $4 miscellaneous per fixture, 96W
 * existing and 36W proposed; 80 …". Ordinary prose never qualifies: each
 * row needs a quantity, a "replaced with" pair and at least one priced or
 * measured attribute, and there must be at least two such rows.
 */
export function parseParagraphRows(text: string): SourceRows | null {
  const rows: SourceRow[] = [];
  for (const para of text.split(/\r?\n/)) {
    if (!/replaced\s+(?:with|by)|→|->/i.test(para)) continue;
    for (const piece of para.split(";")) {
      const m = PARA_ROW.exec(bare(piece));
      if (!m) continue;
      const [, qtyRaw, existing, product, attrs] = m;
      const row: SourceRow = {
        index: rows.length + 1,
        ref: `list item ${rows.length + 1}`,
        text: bare(piece),
        cells: {},
      };
      const heading = (h: string) => h;
      row.cells.quantity = {
        raw: qtyRaw,
        value: Number(qtyRaw.replace(/,/g, "")),
        unit: null,
        heading: heading("quantity"),
      };
      row.cells.existingFixture = {
        raw: existing,
        value: existing.trim(),
        unit: null,
        heading: "existing fixture",
      };
      row.cells.product = {
        raw: product,
        value: product.trim(),
        unit: null,
        heading: "replacement",
      };
      const put = (
        f: RowField,
        a: { value: number; unit: CostUnit | null; raw: string } | null,
      ) => {
        if (a)
          row.cells[f] = {
            raw: a.raw,
            value: a.value,
            unit: a.unit,
            heading: f,
          };
      };
      put("material", paraAmount(attrs, /materials?/));
      put("labor", paraAmount(attrs, /labou?r|installation/));
      put("misc", paraAmount(attrs, /misc\w*\.?|miscellaneous/));
      put("recycling", paraAmount(attrs, /recycl\w*|disposal/));
      const min =
        /(\d+(?:\.\d+)?)\s*(?:labou?r\s+|install\w*\s+)?(?:minutes?|mins?)\b/i.exec(
          attrs,
        );
      if (min)
        row.cells.laborMinutes = {
          raw: min[0],
          value: Number(min[1]),
          unit: null,
          heading: "labor minutes",
        };
      const w =
        /(\d+(?:\.\d+)?)\s*W\b(?:\s+(?:existing|before|old))?\s*(?:and|to|→|->)\s*(\d+(?:\.\d+)?)\s*W\b/i.exec(
          attrs,
        );
      if (w) {
        row.cells.wattsBefore = {
          raw: `${w[1]}W`,
          value: Number(w[1]),
          unit: null,
          heading: "existing watts",
        };
        row.cells.wattsAfter = {
          raw: `${w[2]}W`,
          value: Number(w[2]),
          unit: null,
          heading: "proposed watts",
        };
      }
      const priced = [
        "material",
        "labor",
        "misc",
        "laborMinutes",
        "wattsBefore",
      ].some((f) => row.cells[f as RowField]);
      if (priced) rows.push(row);
    }
  }
  return rows.length >= 2 ? { kind: "paragraph", rows } : null;
}

/** Tables first (they carry headings), then a paragraph list. */
export function parseSourceRows(text: string): SourceRows | null {
  return parseTableRows(text) ?? parseParagraphRows(text);
}

// ---------------------------------------------------------------------------
// Collapsed tables, read column by column
// ---------------------------------------------------------------------------
//
// A table copied without its separators ("#Existing FixtureReplacementQty…
// 1Troffer ALED Panel A10$4020$30…") is read with the same column model as a
// separated table: the run-together header is split into headings and mapped
// with `mapHeading`, then every row's text is matched against the full column
// order. The AI's reading is used only to locate rows (its names must appear
// verbatim in the text); every number comes from the row's own text. Where
// the text allows more than one split (“$4020” = $40 + 20 min, or $402 +
// 0 min), every possible reading is kept and the field stays unresolved —
// nothing is guessed, and nothing is looked up elsewhere in the request.

type ColKind = "index" | "text" | "money" | "int" | "number";

const PLAIN_SUFFIX: Partial<Record<RowField, RegExp>> = {
  laborMinutes: /^\s*(?:minutes|mins|min)(?![a-z])/,
  laborHours: /^\s*(?:hours|hrs|hr)(?![a-z])/,
  wattsBefore: /^\s*(?:watts|W)(?![a-z])/,
  wattsAfter: /^\s*(?:watts|W)(?![a-z])/,
};

function colKind(field: RowField | "index"): ColKind {
  if (field === "index") return "index";
  if (field === "existingFixture" || field === "product") return "text";
  if (
    field === "material" ||
    field === "labor" ||
    field === "misc" ||
    field === "recycling"
  )
    return "money";
  if (field === "quantity") return "int";
  return "number";
}

/** Splits a run-together header at the case changes where cells were joined. */
function headerPieces(header: string): string[] {
  return header
    .split(
      /(?<=[a-z0-9)\].%])(?=[A-Z#(])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=#)(?=\S)/,
    )
    .map((p) => p.trim())
    .filter(Boolean);
}

type CollapsedColumn = {
  heading: string;
  field: RowField | "index";
  kind: ColKind;
  unit: CostUnit | null;
};

/** The columns, when every heading maps to a known field exactly once. */
function collapsedColumns(header: string): CollapsedColumn[] | null {
  const pieces = headerPieces(header);
  // Leading words that aren't headings ("Fixtures:") are dropped.
  for (let start = 0; start < pieces.length; start++) {
    const cols = pieces.slice(start).map((h) => ({ h, f: mapHeading(h) }));
    if (cols.some((c) => c.f === null)) continue;
    const fields = cols.map((c) => c.f as RowField | "index");
    if (new Set(fields).size !== fields.length) return null;
    if (!fields.includes("quantity")) return null;
    if (!fields.includes("existingFixture") && !fields.includes("product"))
      return null;
    return cols.map(({ h, f }) => {
      const field = f as RowField | "index";
      const kind = colKind(field);
      return {
        heading: h,
        field,
        kind,
        unit: kind === "money" ? headerUnit(h) : null,
      };
    });
  }
  return null;
}

const MONEY_RE =
  /^(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d{1,2})?$|^0?\.\d{2}$/;
// At most two decimals, as written in costing tables ("1.5", "0.75").
const NUMBER_RE = /^(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d{1,2})?$/;
const INT_RE = /^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)$/;

type Token = { start: number; end: number; value: number | string };

/** Every way a cell of this column can start at `pos`. */
function tokensAt(
  seg: string,
  pos: number,
  col: CollapsedColumn,
  expect: { index: string | null; text: string | null },
): Token[] {
  let p = pos;
  while (p < seg.length && /\s/.test(seg[p])) p++;
  const start = p;
  if (col.kind === "index") {
    return expect.index && seg.startsWith(expect.index, p)
      ? [{ start, end: p + expect.index.length, value: Number(expect.index) }]
      : [];
  }
  if (col.kind === "text") {
    return expect.text && seg.startsWith(expect.text, p)
      ? [{ start, end: p + expect.text.length, value: expect.text }]
      : [];
  }
  if (col.kind === "money") {
    const m = /^\$\s*/.exec(seg.slice(p));
    if (!m) return [];
    p += m[0].length;
  }
  const run = /^[\d.,]+/.exec(seg.slice(p))?.[0] ?? "";
  const re =
    col.kind === "money" ? MONEY_RE : col.kind === "int" ? INT_RE : NUMBER_RE;
  const out: Token[] = [];
  for (let len = 1; len <= run.length; len++) {
    const raw = run.slice(0, len);
    if (!re.test(raw)) continue;
    const value = Number(raw.replace(/,/g, ""));
    const end = p + len;
    out.push({ start, end, value });
    const suffix = PLAIN_SUFFIX[col.field as RowField];
    const sm = suffix?.exec(seg.slice(end));
    if (sm) out.push({ start, end: end + sm[0].length, value });
  }
  return out;
}

const MAX_PARSES = 256;

/** Every complete reading of one row's text against the column order. */
function parseRow(
  seg: string,
  cols: CollapsedColumn[],
  expect: (col: CollapsedColumn) => {
    index: string | null;
    text: string | null;
  },
): { parses: Token[][]; overflow: boolean } {
  const parses: Token[][] = [];
  let overflow = false;
  const walk = (c: number, pos: number, acc: Token[]) => {
    if (overflow) return;
    if (c === cols.length) {
      if (seg.slice(pos).trim() === "") {
        if (parses.length >= MAX_PARSES) overflow = true;
        else parses.push([...acc]);
      }
      return;
    }
    for (const t of tokensAt(seg, pos, cols[c], expect(cols[c]))) {
      acc.push(t);
      walk(c + 1, t.end, acc);
      acc.pop();
    }
  };
  walk(0, 0, []);
  return { parses, overflow };
}

type CollapsedReading = {
  existingFixture?: string | null;
  product: string | null;
};

/**
 * Reads a table whose separators were lost into the shared row structure.
 * Returns null when the request has no run-together table.
 *
 * Every row position the text supports is returned, in order: a row is
 * either fully read, partly read (ambiguous fields carry `candidates`), or
 * marked `unresolved` with its text kept for the question.
 */
export function parseCollapsedRows(
  text: string,
  readings: CollapsedReading[],
): SourceRows | null {
  const line = collapsedLine(text);
  if (!line) return null;
  const firstDollar = line.search(/\$\s*\d/);
  const sample = line
    .slice(Math.max(0, firstDollar - 25), firstDollar + 20)
    .trim();

  const named = readings
    .map((r) => ({
      existing: r.existingFixture?.trim() || null,
      product: r.product?.trim() || null,
    }))
    .filter((r) => r.existing || r.product);
  const firstCellOf = (r: (typeof named)[number]) =>
    (r.existing ?? r.product) as string;

  // Header: everything before the first row's name (and its row number).
  let columns: CollapsedColumn[] | null = null;
  let rowsFrom = -1;
  if (named.length) {
    const at = line.indexOf(firstCellOf(named[0]));
    if (at > 0) {
      const lead = line.slice(0, at);
      const numbered = /(?<!\d)1\s*$/.exec(lead);
      if (numbered) {
        const cols = collapsedColumns(lead.slice(0, numbered.index));
        if (cols && cols[0].field === "index") {
          columns = cols;
          rowsFrom = numbered.index;
        }
      }
      if (!columns) {
        const cols = collapsedColumns(lead);
        if (cols && !cols.some((c) => c.field === "index")) {
          columns = cols;
          rowsFrom = at;
        }
      }
    }
  }
  const numbered = columns?.[0]?.field === "index";
  const firstCol = columns?.find((c) => c.kind === "text");
  // The model's name for the first text column decides where each row
  // begins; names that don't appear verbatim are not row starts.
  const startName = (r: (typeof named)[number]) =>
    firstCol?.field === "product"
      ? r.product
      : firstCol?.field === "existingFixture"
        ? r.existing
        : firstCellOf(r);

  type Anchor = {
    reading: (typeof named)[number];
    start: number;
    index: number;
  };
  const anchors: Anchor[] = [];
  let cursor = rowsFrom >= 0 ? rowsFrom : 0;
  let lastIndex = 0;
  for (const r of named) {
    const name = startName(r);
    if (!name) continue;
    let found: Anchor | null = null;
    // A numbered row may follow a row the model skipped: try the next few.
    for (let gap = 1; gap <= (numbered ? 3 : 1) && !found; gap++) {
      const idx = lastIndex + gap;
      const needle = numbered ? `${idx}` : "";
      const re = new RegExp(`${esc(needle)}\\s*${esc(name)}`, "g");
      re.lastIndex = cursor;
      const m = re.exec(line);
      if (m && (anchors.length > 0 || !numbered || m.index === rowsFrom))
        found = { reading: r, start: m.index, index: idx };
    }
    if (!found) continue;
    anchors.push(found);
    cursor = found.start + 1;
    lastIndex = found.index;
  }

  const rows: SourceRow[] = [];
  const pushPlaceholder = (index: number, reason: string, textOf = "") =>
    rows.push({
      index,
      ref: `table row ${index}`,
      text: textOf,
      cells: {},
      unresolved: reason,
    });

  anchors.forEach((a, k) => {
    const next = anchors[k + 1];
    const seg = line.slice(a.start, next ? next.start : undefined).trim();
    const rowIndex = numbered ? a.index : k + 1;
    // Row numbers the model skipped are still rows of the table.
    if (numbered) {
      const prev = k === 0 ? 0 : anchors[k - 1].index;
      for (let n = prev + 1; n < a.index; n++)
        pushPlaceholder(
          n,
          "this row couldn't be located in the run-together text",
        );
    }
    const row: SourceRow = {
      index: rowIndex,
      ref: `table row ${rowIndex}`,
      text: seg,
      cells: {},
    };
    if (a.reading.existing && seg.includes(a.reading.existing))
      row.cells.existingFixture = {
        raw: a.reading.existing,
        value: a.reading.existing,
        unit: null,
        heading: "existing fixture",
      };
    if (a.reading.product && seg.includes(a.reading.product))
      row.cells.product = {
        raw: a.reading.product,
        value: a.reading.product,
        unit: null,
        heading: "replacement",
      };
    if (!columns) {
      row.unresolved = "the table's column headings couldn't be identified";
      rows.push(row);
      return;
    }
    const cols = columns;
    const { parses, overflow } = parseRow(seg, cols, (col) => ({
      index: col.field === "index" ? String(rowIndex) : null,
      text:
        col.field === "existingFixture"
          ? a.reading.existing
          : col.field === "product"
            ? a.reading.product
            : null,
    }));
    if (parses.length === 0 || overflow) {
      row.unresolved =
        parses.length === 0
          ? "its text doesn't fit the table's columns"
          : "its text can be split into too many different readings";
      rows.push(row);
      return;
    }
    // A name ending in digits, or a next row starting with digits, can absorb
    // part of an adjacent number: those numbers have more possible values.
    const nextFirst = next ? (startName(next.reading) ?? "") : "";
    cols.forEach((col, c) => {
      if (col.field === "index") return;
      const field = col.field;
      const toks = parses.map((p) => p[c]);
      const values = [...new Set(toks.map((t) => t.value))];
      const lo = Math.min(...toks.map((t) => t.start));
      const hi = Math.max(...toks.map((t) => t.end));
      const raw = seg.slice(lo, hi);
      if (col.kind === "text") return; // names were checked above
      const candidates = new Set(values as number[]);
      let ambiguous = candidates.size > 1;
      const prevCol = cols[c - 1];
      const prevTok = parses[0][c - 1];
      if (
        prevCol?.kind === "text" &&
        /\d$/.test(String(prevTok.value)) &&
        prevTok.end === toks[0].start
      ) {
        const digits = /\d+$/.exec(String(prevTok.value))?.[0] ?? "";
        for (let j = 0; j < digits.length; j++)
          candidates.add(Number(`${digits.slice(j)}${raw}`.replace(/,/g, "")));
        ambiguous = true;
      }
      // The row's last number touches the next row. The digits that follow
      // could belong to it when what remains still starts the next row
      // (its row number, if numbered, then a name): "$45" + "2" + "2x2 …"
      // can also be "$452" + "2" + "x2 …".
      if (
        c === cols.length - 1 &&
        next &&
        hi === seg.length &&
        /\d$/.test(seg)
      ) {
        const digits = raw.replace(/^\$\s*/, "").replace(/,/g, "");
        const follow = `${numbered ? next.index : ""}${nextFirst}`;
        const lead = /^\d+/.exec(follow)?.[0] ?? "";
        for (let j = 1; j <= lead.length; j++) {
          const rest = follow.slice(j);
          const restartsRow = numbered
            ? rest.startsWith(String(next.index)) &&
              rest.length > String(next.index).length
            : rest.length > 0;
          if (!restartsRow) continue;
          candidates.add(Number(`${digits}${lead.slice(0, j)}`));
          ambiguous = true;
        }
      }
      const cell: SourceCell = {
        raw,
        value: ambiguous ? null : values[0],
        unit: col.unit,
        heading: col.heading,
      };
      if (ambiguous)
        cell.candidates = [...candidates].filter((v) => Number.isFinite(v));
      row.cells[field] = cell;
    });
    rows.push(row);
  });

  return {
    kind: "table",
    rows,
    ...(columns
      ? {
          columns: columns.map((c) => ({ heading: c.heading, field: c.field })),
        }
      : {}),
    collapsed: { sample, headerRead: columns !== null },
  };
}

/**
 * Units that a shared statement outside the rows gives a whole field —
 * "Material cost is per fixture", "the Misc./Fixture amount", "Labor/Fixture".
 * A sentence naming miscellaneous counts for misc only (so "misc includes
 * small materials" can't set material's unit). Dollar amounts with their own
 * unit ("$96/hour") are removed first so a rate never lends its unit.
 */
export function sharedFieldUnits(
  text: string,
  rows: SourceRows | null,
): Record<"material" | "labor" | "misc", CostUnit | null> {
  const rowTexts = new Set((rows?.rows ?? []).map((r) => r.text));
  const out: Record<"material" | "labor" | "misc", Set<CostUnit>> = {
    material: new Set(),
    labor: new Set(),
    misc: new Set(),
  };
  for (const line of text.split(/\r?\n/)) {
    if (cellsOf(line)) continue; // table rows and headers carry their own units
    for (const sentenceRaw of line.split(/;|[.!?](?=\s|$)/)) {
      const sentence = bare(sentenceRaw);
      if (!sentence || rowTexts.has(sentence)) continue;
      if (PARA_ROW.test(sentence)) continue;
      const s = sentence
        .toLowerCase()
        .replace(/\$\s*[\d,.]+\s*(?:\/|per)\s*[a-z]+/g, " ")
        .replace(/\$\s*[\d,.]+/g, " ");
      const per =
        /(per[\s-]+(fixture|unit|each)|\/\s*(fixture|unit|ea|each)\b|\beach\b)/.test(
          s,
        );
      const total = /\b(lump\s*sum|line total|total for the line)\b/.test(s);
      if (!per && !total) continue;
      const unit: CostUnit = per ? "per_fixture" : "total";
      if (/\b(misc\w*|miscellaneous)\b/.test(s)) out.misc.add(unit);
      else {
        if (/\bmaterials?\b/.test(s)) out.material.add(unit);
        if (/\blabou?r\b/.test(s)) out.labor.add(unit);
      }
    }
  }
  const one = (s: Set<CostUnit>) => (s.size === 1 ? [...s][0] : null);
  return {
    material: one(out.material),
    labor: one(out.labor),
    misc: one(out.misc),
  };
}

/**
 * Project rates stated outright — "Labor rate: $96/hour", "$0.13/kWh
 * electricity rate", "5,200 annual operating hours", "Incentive Rate:
 * $0.00/W". Explicit values; they win over defaults and previous quotes.
 */
export function projectRates(
  inputs: string,
): Partial<Record<RateKey, NumField>> {
  const t = inputs.replace(/[*_`]+/g, "").replace(/\s+/g, " ");
  const num = (s: string | undefined) =>
    s === undefined ? null : Number(s.replace(/,/g, ""));
  const first = (...res: RegExp[]) => {
    for (const re of res) {
      const m = re.exec(t);
      if (m) return num(m[1]);
    }
    return null;
  };
  const N = String.raw`(\d[\d,]*(?:\.\d+)?|\.\d+)`;
  const out: Partial<Record<RateKey, NumField>> = {};
  const set = (k: RateKey, v: number | null) => {
    if (v !== null && Number.isFinite(v)) out[k] = { value: v, source: "user" };
  };
  set(
    "internalLaborRate",
    first(
      new RegExp(
        String.raw`\blabou?r\s+rate\b[^$\n.;]{0,20}\$\s*${N}\s*(?:\/|per\s+)\s*(?:hr|hour)\b`,
        "i",
      ),
      new RegExp(
        String.raw`\$\s*${N}\s*(?:\/|per\s+)\s*(?:hr|hour)\s+labou?r\s+rate\b`,
        "i",
      ),
    ),
  );
  set(
    "energyRatePerKwh",
    first(
      new RegExp(
        String.raw`\b(?:electricity|electric|energy|utility|power)\s+rate\b[^$\n;]{0,20}\$\s*${N}\s*(?:\/|per\s+)\s*kwh\b`,
        "i",
      ),
      new RegExp(
        String.raw`\$\s*${N}\s*(?:\/|per\s+)\s*kwh\b(?:\s+(?:electricity|electric|energy|utility|power)\s+rate)?`,
        "i",
      ),
    ),
  );
  set(
    "annualOperatingHours",
    first(
      new RegExp(String.raw`${N}\s+annual\s+operating\s+hours\b`, "i"),
      new RegExp(
        String.raw`\b(?:annual\s+)?operating\s+hours\b[^\d\n;$,]{0,20}${N}(?!\s*\/\s*w)`,
        "i",
      ),
      new RegExp(
        String.raw`${N}\s+(?:annual\s+)?(?:operating\s+)?(?:hours|hrs)(?:\s*\/\s*|\s+per\s+|\s+a\s+)(?:year|yr)\b`,
        "i",
      ),
      new RegExp(String.raw`${N}\s+annual\s+operating\s+hours\b`, "i"),
    ),
  );
  set(
    "incentivePerWatt",
    first(
      new RegExp(
        String.raw`\bincentive\s+rate\b[^$\n;]{0,20}\$\s*${N}\s*(?:\/|per\s+)\s*w(?:att)?\b`,
        "i",
      ),
      new RegExp(
        String.raw`\$\s*${N}\s*(?:\/|per\s+)\s*w(?:att)?\s+incentive\b`,
        "i",
      ),
    ),
  );
  return out;
}
