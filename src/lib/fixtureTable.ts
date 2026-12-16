/**
 * src/lib/fixtureTable.ts
 *
 * Fixture tables, end to end. Pure; shared by the composer, the confirmation
 * dialog's review step, the server's draft creation and the tests.
 *
 *   1. Paste → rows and cells: clipboard HTML tables (spreadsheets, web
 *      pages), CSV (quoted cells, "$1,000"), tab-separated text and Markdown
 *      tables become a grid; `gridToMarkdown` writes it into the request as a
 *      pipe table so the structure is never flattened into a sentence.
 *   2. Request → `FixtureReview`: the ONE validated representation of the
 *      table shown for review, sent with the confirmation, stored with the
 *      request and turned into the draft's lines. Already-collapsed text is
 *      recovered with `parseCollapsedRows`: only values the text supports
 *      are filled; the rest are ambiguous, with their excerpt and readings.
 *   3. `reviewProblems` decides whether the table may be confirmed; the
 *      server repeats the same check before creating anything.
 *   4. `linesFromReview` makes the intake lines — no AI re-reading.
 */

import { z } from "zod";
import type {
  AiExtraction,
  Cost,
  CostUnit,
  FieldEvidence,
  LaborHours,
  QuickQuoteLine,
} from "@/lib/quickQuote";
import {
  cellNumber,
  collapsedLine,
  headerUnit,
  mapHeading,
  parseCollapsedRows,
  ROW_FIELD_LABEL,
  type RowField,
  sharedFieldUnits,
  tableLineCells,
} from "@/lib/quickQuoteTables";

export type Grid = string[][];

// ---------------------------------------------------------------------------
// 1. Pasted data → grid
// ---------------------------------------------------------------------------

const clean = (s: string) =>
  s
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The first table in clipboard HTML, as text cells. Only `textContent` is
 * read — no markup, script or style survives. `colspan` cells are repeated
 * as empty cells so columns stay aligned.
 */
export function gridFromHtml(html: string): Grid | null {
  if (!/<table[\s>]/i.test(html) || typeof DOMParser === "undefined")
    return null;
  // Inert parse of sanitised markup: active content and handlers are removed
  // before parsing (some DOM implementations run scripts while parsing), and
  // only cell text is read afterwards.
  const safe = html
    .replace(
      /<(script|style|iframe|object|embed|noscript|template)\b[\s\S]*?<\/\1\s*>/gi,
      "",
    )
    .replace(/<\/?(script|iframe|object|embed)\b[^>]*>/gi, "")
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  const doc = new DOMParser().parseFromString(safe, "text/html");
  for (const el of doc.querySelectorAll("script,style,template")) el.remove();
  const table = doc.querySelector("table");
  if (!table) return null;
  const grid: Grid = [];
  for (const tr of table.querySelectorAll("tr")) {
    const row: string[] = [];
    for (const cell of tr.querySelectorAll("th,td")) {
      row.push(clean(cell.textContent ?? ""));
      const span = Number(cell.getAttribute("colspan") ?? 1);
      for (let i = 1; i < Math.min(span, 50); i++) row.push("");
    }
    if (row.length) grid.push(row);
  }
  return normalizeGrid(grid);
}

/** RFC 4180 CSV (or another delimiter): quoted cells, "" escapes, newlines. */
export function parseDelimited(text: string, delimiter: string): Grid {
  const rows: Grid = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map(clean)).filter((r) => r.some((c) => c !== ""));
}

/** Pads rows to one width; null unless it has a header and a data row. */
function normalizeGrid(grid: Grid): Grid | null {
  const rows = grid.filter((r) => r.some((c) => c !== ""));
  if (rows.length < 2) return null;
  const width = Math.max(...rows.map((r) => r.length));
  if (width < 2) return null;
  return rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
}

/** A header row that names a quantity and a fixture (not ordinary prose). */
function isFixtureHeader(cells: string[]): boolean {
  const f = cells.map((c) => mapHeading(c));
  return (
    f.includes("quantity") &&
    (f.includes("existingFixture") || f.includes("product"))
  );
}

/** Tab-separated or CSV text that is a fixture table, as a grid. */
export function gridFromText(
  text: string,
): { grid: Grid; kind: "tsv" | "csv" } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  if (lines.filter((l) => l.includes("\t")).length >= 2) {
    const grid = normalizeGrid(parseDelimited(text, "\t"));
    if (grid) return { grid, kind: "tsv" };
  }
  if (lines.every((l) => l.includes(","))) {
    const grid = normalizeGrid(parseDelimited(text, ","));
    if (grid && isFixtureHeader(grid[0])) return { grid, kind: "csv" };
  }
  return null;
}

/** A grid as a Markdown pipe table; "|" inside a cell is escaped. */
export function gridToMarkdown(grid: Grid): string {
  const esc = (c: string) => clean(c).replace(/\|/g, "\\|");
  const line = (r: string[]) => `| ${r.map(esc).join(" | ")} |`;
  return [
    line(grid[0]),
    `|${grid[0].map(() => " --- ").join("|")}|`,
    ...grid.slice(1).map(line),
  ].join("\n");
}

/**
 * What to insert for a paste: a Markdown table when the clipboard holds a
 * table (HTML from a spreadsheet or web page, or tab/CSV text), else null
 * (let the browser paste normally).
 */
export function tableFromClipboard(data: {
  html?: string | null;
  text?: string | null;
}): string | null {
  const fromHtml = data.html ? gridFromHtml(data.html) : null;
  if (fromHtml) return gridToMarkdown(fromHtml);
  const fromText = data.text ? gridFromText(data.text) : null;
  return fromText ? gridToMarkdown(fromText.grid) : null;
}

// ---------------------------------------------------------------------------
// 2. The review model
// ---------------------------------------------------------------------------

export const MONEY_FIELDS = ["material", "labor", "misc", "recycling"] as const;
type MoneyField = (typeof MONEY_FIELDS)[number];
const isMoney = (f: RowField | "index" | null): f is MoneyField =>
  !!f && (MONEY_FIELDS as readonly string[]).includes(f);
const isText = (f: RowField | "index" | null) =>
  f === "existingFixture" || f === "product";

export type ReviewCellStatus =
  /** Read from a clearly separated cell, or the only reading of the text. */
  | "read"
  /** The text supports more than one value; `candidates` lists them. */
  | "ambiguous"
  /** The cell has text that isn't a number this column needs. */
  | "unreadable"
  /** Empty in the source. */
  | "missing"
  /** Entered or chosen by the user in the review. */
  | "user";

export type ReviewCell = {
  /** As written (or the user's entry). */
  raw: string;
  status: ReviewCellStatus;
  candidates?: number[];
  /** The source text a value was recovered from (collapsed tables). */
  excerpt?: string;
  /** The user confirmed this value was never supplied: leave it unknown. */
  acknowledged?: boolean;
};

export type ReviewColumn = {
  heading: string;
  field: RowField | "index" | null;
  /** Money columns: per fixture / per hour / total; null = not stated yet. */
  unit: CostUnit | null;
  /** The heading itself states the unit (no question needed). */
  unitFromHeading: boolean;
};

export type ReviewRow = { ref: string; cells: ReviewCell[] };

export type FixtureReview = {
  version: 1;
  /** Where the structure came from. */
  kind: "markdown" | "csv" | "tsv" | "collapsed";
  columns: ReviewColumn[];
  rows: ReviewRow[];
  /** False when a collapsed table's rows couldn't be located reliably. */
  rowsRecovered: boolean;
  /** The table text in the request, kept as written. */
  sourceText: string;
};

const LIMITS = { rows: 300, cols: 24, cell: 300, source: 20000 };

const cellSchema = z
  .object({
    raw: z.string().max(LIMITS.cell),
    status: z.enum(["read", "ambiguous", "unreadable", "missing", "user"]),
    candidates: z.array(z.number().finite()).max(40).optional(),
    excerpt: z
      .string()
      .max(LIMITS.cell * 2)
      .optional(),
    acknowledged: z.boolean().optional(),
  })
  .strict();
const ROW_FIELDS = Object.keys(ROW_FIELD_LABEL) as [RowField, ...RowField[]];
export const fixtureReviewSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(["markdown", "csv", "tsv", "collapsed"]),
    columns: z
      .array(
        z
          .object({
            heading: z.string().max(LIMITS.cell),
            field: z.enum([...ROW_FIELDS, "index"]).nullable(),
            unit: z
              .enum(["per_fixture", "per_hour", "total", "unknown"])
              .nullable(),
            unitFromHeading: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(LIMITS.cols),
    rows: z
      .array(
        z
          .object({
            ref: z.string().max(40),
            cells: z.array(cellSchema).max(LIMITS.cols),
          })
          .strict(),
      )
      .max(LIMITS.rows),
    rowsRecovered: z.boolean(),
    sourceText: z.string().max(LIMITS.source),
  })
  .strict()
  .refine((r) => r.rows.every((row) => row.cells.length === r.columns.length), {
    message: "Every row needs one cell per column.",
  });

/** Status of a cell's text for the column's field. */
export function cellStatus(
  raw: string,
  field: RowField | "index" | null,
): ReviewCellStatus {
  if (raw.trim() === "") return "missing";
  if (!field || field === "index" || isText(field)) return "read";
  const n = cellNumber(raw);
  if (n === null) return "unreadable";
  if (field === "quantity" && !Number.isInteger(n)) return "unreadable";
  return "read";
}

function column(heading: string): ReviewColumn {
  const field = mapHeading(heading);
  const unit = isMoney(field) ? headerUnit(heading) : null;
  return { heading, field, unit, unitFromHeading: unit !== null };
}

/** A structured grid (header + rows) as a review. */
export function reviewFromGrid(
  grid: Grid,
  kind: FixtureReview["kind"],
  sourceText: string,
): FixtureReview {
  const columns = grid[0].map(column);
  const idx = columns.findIndex((c) => c.field === "index");
  const rows = grid
    .slice(1)
    .filter((r) => !/^(sub)?totals?\b|^grand total/i.test(r.join(" ").trim()))
    .map((r, k) => ({
      ref: `Row ${idx >= 0 && /^\d+$/.test(r[idx] ?? "") ? r[idx] : k + 1}`,
      cells: r.map((raw, c) => ({
        raw,
        status: cellStatus(raw, columns[c].field),
      })),
    }));
  return { version: 1, kind, columns, rows, rowsRecovered: true, sourceText };
}

/** The first fixture table written in the request (pipe/tab, then CSV). */
function structuredTableIn(
  request: string,
): { grid: Grid; kind: FixtureReview["kind"]; text: string } | null {
  const lines = request.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = tableLineCells(lines[i]);
    if (!head || !isFixtureHeader(head)) continue;
    const block = [lines[i]];
    const grid: Grid = [head];
    for (let j = i + 1; j < lines.length; j++) {
      const cells = tableLineCells(lines[j]);
      if (!cells) break;
      block.push(lines[j]);
      if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === "")) continue;
      grid.push(cells);
    }
    const g = normalizeGrid(grid);
    if (g)
      return {
        grid: g,
        kind: lines[i].includes("\t") ? "tsv" : "markdown",
        text: block.join("\n"),
      };
  }
  // CSV written straight into the request.
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes(",")) continue;
    let j = i;
    while (j < lines.length && lines[j].includes(",") && lines[j].trim()) j++;
    if (j - i < 2) continue;
    const text = lines.slice(i, j).join("\n");
    const t = gridFromText(text);
    if (t?.kind === "csv") return { grid: t.grid, kind: "csv", text };
    i = j;
  }
  return null;
}

/** The request contains a table whose separators were lost. */
export function hasCollapsedTable(request: string): boolean {
  return !structuredTableIn(request) && collapsedLine(request) !== null;
}

/**
 * The review for a request's fixture table, or null when it has none.
 * Structured tables need nothing else. A collapsed table needs the model's
 * row names (`aiLines`) to locate rows; every number still comes from the
 * row's own text, and the names must appear in it verbatim.
 */
export function reviewFromRequest(
  request: string,
  aiLines: Pick<
    AiExtraction["lines"][number],
    "existingFixture" | "product"
  >[] = [],
): FixtureReview | null {
  const s = structuredTableIn(request);
  if (s)
    return withStatedUnits(reviewFromGrid(s.grid, s.kind, s.text), request);
  const line = collapsedLine(request);
  if (!line) return null;
  const parsed = parseCollapsedRows(request, aiLines);
  if (!parsed?.columns || !parsed.collapsed?.headerRead || !parsed.rows.length)
    return {
      version: 1,
      kind: "collapsed",
      columns: [],
      rows: [],
      rowsRecovered: false,
      sourceText: line,
    };
  const columns = parsed.columns.map((c) => column(c.heading));
  const rows: ReviewRow[] = parsed.rows.map((r) => ({
    ref: `Row ${r.index}`,
    cells: columns.map((col) => {
      if (col.field === "index")
        return { raw: String(r.index), status: "read" };
      const c = col.field ? r.cells[col.field] : undefined;
      if (r.unresolved || !c)
        return {
          raw: "",
          status: r.unresolved && col.field ? "ambiguous" : "missing",
          excerpt: r.text || undefined,
        };
      if (c.candidates)
        return {
          raw: "",
          status: "ambiguous",
          candidates: c.candidates,
          excerpt: r.text,
        };
      return { raw: String(c.value ?? c.raw), status: "read" };
    }),
  }));
  return withStatedUnits(
    {
      version: 1,
      kind: "collapsed",
      columns,
      rows,
      rowsRecovered: !parsed.rows.some(
        (r) => r.unresolved && !r.cells.existingFixture && !r.cells.product,
      ),
      sourceText: line,
    },
    request,
  );
}

/**
 * Units the request states for a whole column outside the table ("Material
 * cost is per fixture", "Labor/Fixture") fill columns whose heading doesn't
 * say — the user still sees and can change them in the review.
 */
function withStatedUnits(r: FixtureReview, request: string): FixtureReview {
  const stated = sharedFieldUnits(request.replace(r.sourceText, ""), null);
  return {
    ...r,
    columns: r.columns.map((c) =>
      c.unit === null &&
      (c.field === "material" || c.field === "labor" || c.field === "misc") &&
      stated[c.field]
        ? { ...c, unit: stated[c.field] }
        : c,
    ),
  };
}

// ---------------------------------------------------------------------------
// 3. May it be confirmed?
// ---------------------------------------------------------------------------

export type ReviewProblem =
  | { kind: "rows"; message: string }
  | { kind: "column"; col: number; message: string }
  | { kind: "unit"; col: number; message: string }
  | {
      kind: "cell";
      row: number;
      col: number;
      status: ReviewCellStatus;
      message: string;
    };

/** Everything that blocks "Confirm and create draft". Empty = may confirm. */
export function reviewProblems(r: FixtureReview): ReviewProblem[] {
  const out: ReviewProblem[] = [];
  if (!r.rowsRecovered || r.rows.length === 0)
    out.push({
      kind: "rows",
      message:
        "The table's rows couldn't be recovered reliably from the pasted text. Paste the table again so its rows and columns are kept.",
    });
  const seen = new Map<string, number>();
  r.columns.forEach((c, i) => {
    if (!c.field) return;
    const prev = seen.get(c.field);
    if (prev !== undefined)
      out.push({
        kind: "column",
        col: i,
        message: `“${c.heading}” and “${r.columns[prev].heading}” are both mapped to ${c.field === "index" ? "row number" : ROW_FIELD_LABEL[c.field]}. Choose one.`,
      });
    else seen.set(c.field, i);
  });
  const fields = r.columns.map((c) => c.field);
  if (!fields.includes("quantity"))
    out.push({
      kind: "column",
      col: -1,
      message: "No column is mapped to quantity.",
    });
  if (!fields.includes("existingFixture") && !fields.includes("product"))
    out.push({
      kind: "column",
      col: -1,
      message: "No column is mapped to the existing fixture or replacement.",
    });
  r.columns.forEach((c, i) => {
    if (!isMoney(c.field)) return;
    const used = r.rows.some(
      (row) => row.cells[i]?.raw.trim() || row.cells[i]?.status === "ambiguous",
    );
    if (used && (!c.unit || c.unit === "unknown"))
      out.push({
        kind: "unit",
        col: i,
        message: `Is “${c.heading}” per fixture, per hour or a total for the line?`,
      });
    if (c.unit === "per_hour" && c.field !== "labor")
      out.push({
        kind: "unit",
        col: i,
        message: `${ROW_FIELD_LABEL[c.field]} can't be per hour — choose per fixture or total.`,
      });
  });
  r.rows.forEach((row, ri) => {
    row.cells.forEach((cell, ci) => {
      const field = r.columns[ci]?.field;
      if (!field || field === "index") return;
      const status =
        cell.status === "ambiguous" && !cell.raw.trim()
          ? "ambiguous"
          : cellStatus(cell.raw, field);
      if (status === "read") return;
      if (status === "missing" && cell.acknowledged) return;
      const label = ROW_FIELD_LABEL[field];
      out.push({
        kind: "cell",
        row: ri,
        col: ci,
        status,
        message:
          status === "ambiguous"
            ? `${row.ref}: the ${label} can be read more than one way.`
            : status === "unreadable"
              ? `${row.ref}: the ${label} “${cell.raw}” isn't a number.`
              : `${row.ref}: no ${label} was supplied — enter it or confirm it's not available.`,
      });
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// 4. Reviewed table → intake lines (no AI)
// ---------------------------------------------------------------------------

/**
 * The intake lines for a confirmed review, one per row, in order. Values are
 * exactly the reviewed cells; an acknowledged missing value stays null
 * (unknown), and an explicit 0 stays 0.
 */
export function linesFromReview(r: FixtureReview): QuickQuoteLine[] {
  return r.rows.map((row, k) => {
    const get = (f: RowField) => {
      const i = r.columns.findIndex((c) => c.field === f);
      return i < 0 ? null : { col: r.columns[i], cell: row.cells[i] };
    };
    const evidence: Partial<Record<RowField, FieldEvidence>> = {};
    const num = (f: RowField): number | null => {
      const g = get(f);
      if (g && !g.cell.raw.trim() && g.cell.acknowledged)
        evidence[f] = {
          ref: row.ref.toLowerCase().replace(/^row/, "table row"),
          heading: g.col.heading,
          raw: "",
          missing: true,
        };
      if (!g || !g.cell.raw.trim()) return null;
      const n = cellNumber(g.cell.raw);
      if (n === null) return null;
      evidence[f] = {
        ref: row.ref.toLowerCase().replace(/^row/, "table row"),
        heading: g.col.heading,
        raw:
          g.cell.status === "user"
            ? `${g.cell.raw} (confirmed in review)`
            : g.cell.raw,
      };
      return n;
    };
    const text = (f: RowField) => {
      const g = get(f);
      return g?.cell.raw.trim() ? clean(g.cell.raw) : null;
    };
    const unitOf = (f: MoneyField): CostUnit => get(f)?.col.unit ?? "unknown";
    const cost = (f: MoneyField): Cost => {
      const v = num(f);
      return v === null
        ? { amount: null, unit: null, source: "missing" }
        : { amount: v, unit: unitOf(f), source: "user" };
    };
    const qty = num("quantity");
    const labor = cost("labor");
    const minutes = num("laborMinutes");
    const hours = num("laborHours");
    const time = minutes ?? hours;
    const laborHours: LaborHours =
      time === null
        ? { value: null, basis: null }
        : {
            value: time,
            basis: labor.unit === "total" ? "total" : "per_fixture",
            unit: minutes !== null ? "minutes" : "hours",
          };
    const line: QuickQuoteLine = {
      id: `line_review_${k}`,
      existingFixture: text("existingFixture"),
      product: text("product"),
      quantity: qty !== null && Number.isInteger(qty) ? qty : null,
      material: cost("material"),
      labor,
      laborHours,
      evidence,
    };
    for (const f of ["misc", "recycling"] as const) {
      const c = cost(f);
      if (c.amount !== null) line[f] = c;
    }
    const wb = num("wattsBefore");
    const wa = num("wattsAfter");
    if (wb !== null) line.wattsBefore = { value: wb, source: "user" };
    if (wa !== null) line.wattsAfter = { value: wa, source: "user" };
    return line;
  });
}

/** Fields the user confirmed were never supplied, for Lumen to explain. */
export function acknowledgedMissing(r: FixtureReview): string[] {
  const out: string[] = [];
  for (const row of r.rows)
    row.cells.forEach((cell, i) => {
      const f = r.columns[i]?.field;
      if (cell.acknowledged && f && f !== "index" && !cell.raw.trim())
        out.push(`${row.ref} ${ROW_FIELD_LABEL[f]}`);
    });
  return out;
}
