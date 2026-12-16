/**
 * src/lib/sheetPaste.ts
 *
 * Turning a block of cells copied out of Excel (or Google Sheets, or a CSV)
 * into something the Job Costing sheet can write into itself.
 *
 * Excel puts tab-separated text on the clipboard, quoting any field that
 * contains a tab, a newline or a quote — so this is a real RFC 4180-style
 * tokenizer rather than a `split("\t")`, otherwise a fixture description with
 * a comma or a note spanning two lines would silently shear the grid apart.
 *
 * Kept out of the route file so the parsing rules can be unit-tested on their
 * own, without a browser or a clipboard.
 */

/** A rectangular block of raw cell strings, row-major. */
export type ClipboardGrid = string[][];

/**
 * Refuses to paste more than this many rows in one go. A runaway paste (say a
 * whole 50,000-row workbook) would mount an input per cell and lock the tab up,
 * so it's reported as an error instead of being attempted.
 */
export const MAX_PASTE_ROWS = 1000;

/**
 * Which delimiter the clipboard text uses.
 *
 * A tab anywhere wins, because that is what every spreadsheet puts on the
 * clipboard and a tab is not a character anyone types into a description — so
 * a description containing a comma can't be mistaken for a column break.
 * Comma is only assumed when there is no tab at all (someone pasting raw CSV).
 */
export function detectDelimiter(text: string): "\t" | "," {
  return text.includes("\t") ? "\t" : ",";
}

/**
 * Splits delimited text into rows of fields, honouring double-quoted fields
 * (including `""` as an escaped quote and delimiters/newlines inside quotes).
 */
export function parseDelimitedGrid(
  text: string,
  delimiter: string,
): ClipboardGrid {
  // Normalise every line-ending convention to \n first, so \r never ends up
  // inside a value (which would make "12\r" parse as 12 but compare unequal).
  const src = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  const rows: ClipboardGrid = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let quotedField = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];

    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    // A quote only opens a quoted field at the very start of that field —
    // mid-field it is a literal (e.g. a 2×4 fixture written as `2'x4'"`).
    if (ch === '"' && field === "") {
      inQuotes = true;
      quotedField = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      quotedField = false;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      quotedField = false;
      continue;
    }
    field += ch;
  }
  row.push(field);
  rows.push(row);

  // A copied range ends with a newline, which leaves one trailing row holding
  // a single empty field. Drop it — but never drop a genuinely quoted "".
  const last = rows[rows.length - 1];
  if (rows.length > 1 && last.length === 1 && last[0] === "" && !quotedField) {
    rows.pop();
  }

  return padToRectangle(rows);
}

/** Pads short rows so callers can treat the block as a rectangle. */
function padToRectangle(rows: ClipboardGrid): ClipboardGrid {
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  return rows.map((r) =>
    r.length === width ? r : [...r, ...Array(width - r.length).fill("")],
  );
}

/**
 * Parses whatever is on the clipboard into a grid. Returns an empty array for
 * text that holds nothing at all, so a caller can fall through to the
 * browser's own paste handling.
 */
export function parseClipboardGrid(text: string): ClipboardGrid {
  if (!text) return [];
  const grid = parseDelimitedGrid(text, detectDelimiter(text));
  // Entirely blank (e.g. a copied empty range) — nothing to write.
  if (grid.every((row) => row.every((cell) => cell.trim() === ""))) return [];
  return grid;
}

/**
 * True when the block covers more than one cell, i.e. when it should be spread
 * across the sheet rather than dropped into the focused cell as plain text.
 */
export function isMultiCellGrid(grid: ClipboardGrid): boolean {
  if (grid.length === 0) return false;
  return grid.length > 1 || (grid[0]?.length ?? 0) > 1;
}

/** Comparison form for matching a pasted heading against a column name. */
export function normalizeHeaderLabel(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * True when the block's first row looks like the column headings that were
 * copied along with the data.
 *
 * Worth detecting: without it, copying a range in Excel *including* its header
 * row writes "Qty" into a numeric cell, which parses to 0 — a silently wrong
 * first line that is easy to miss. Matching is done against the labels of the
 * columns actually being pasted into, so it can't misfire on a data row.
 */
export function looksLikeHeaderRow(
  firstRow: string[],
  targetLabels: string[],
): boolean {
  if (firstRow.length === 0) return false;
  const wanted = new Set(
    targetLabels.map(normalizeHeaderLabel).filter((l) => l.length > 0),
  );
  if (wanted.size === 0) return false;

  let matched = 0;
  let nonEmpty = 0;
  for (const cell of firstRow) {
    const norm = normalizeHeaderLabel(cell);
    if (norm.length === 0) continue;
    nonEmpty += 1;
    if (wanted.has(norm)) matched += 1;
  }
  if (nonEmpty === 0) return false;
  // Two independent matches is strong evidence. With a single-column paste one
  // exact match is all there can be, so allow it.
  if (matched >= 2) return true;
  return nonEmpty === 1 && matched === 1;
}

/**
 * Where each column of a pasted block should go.
 *
 * `null` means that column of the paste has nowhere to land and is dropped —
 * either because its heading matches no column on the sheet, or because a
 * positional paste has run off the right-hand end.
 */
export type PasteColumnMap = (string | null)[];

/**
 * Matches a pasted block's heading row to the sheet's columns **by name**.
 *
 * This is what lets a real spreadsheet be pasted in as-is. Filling
 * left-to-right from the focused cell only works when the source happens to be
 * laid out in the same order as the sheet, and a real underwriting workbook
 * isn't — its Notes column sits in the middle, so a positional paste would
 * drop audit notes into a price column.
 *
 * Returns `null` when the headings don't identify enough columns to be trusted,
 * so the caller can fall back to positional pasting rather than quietly
 * discarding most of the block.
 */
export function mapColumnsByHeader(
  headerRow: string[],
  /**
   * The sheet's pasteable columns, in sheet order.
   *
   * `aliases` are other headings that mean this column — in practice the
   * labels a seeded column used to ship with (`columnHeaderAliases`). A
   * column's own label always wins over any alias, so renaming a column to
   * something another column used to be called cannot steal its paste.
   */
  targets: { key: string; label: string; aliases?: string[] }[],
): PasteColumnMap | null {
  const byLabel = new Map<string, string[]>();
  const add = (label: string, key: string) => {
    const norm = normalizeHeaderLabel(label);
    if (!norm) return;
    const existing = byLabel.get(norm);
    if (existing) existing.push(key);
    else byLabel.set(norm, [key]);
  };
  // Labels first, then aliases, so a heading that is some column's real name
  // is never claimed by a different column's old one.
  for (const t of targets) add(t.label, t.key);
  for (const t of targets) {
    for (const alias of t.aliases ?? []) add(alias, t.key);
  }

  const used = new Set<string>();
  const map: PasteColumnMap = [];
  let matched = 0;
  for (const cell of headerRow) {
    const norm = normalizeHeaderLabel(cell);
    // Two columns can legitimately share a name (nothing stops a user calling
    // two of them "Cost"), so take the first not already claimed.
    const candidates = norm ? (byLabel.get(norm) ?? []) : [];
    const key = candidates.find((k) => !used.has(k));
    if (key) {
      used.add(key);
      map.push(key);
      matched += 1;
    } else {
      map.push(null);
    }
  }

  // One match could be a coincidence; below two, a positional paste is the
  // safer reading of what the user meant.
  return matched >= 2 ? map : null;
}
