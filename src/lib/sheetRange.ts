/**
 * src/lib/sheetRange.ts
 *
 * Cell ranges on the Job Costing sheet: the rectangle between the cell a
 * selection started at and the cell it currently reaches, and turning that
 * rectangle into something Excel will accept on the clipboard.
 *
 * A range is stored as its two corners rather than normalised, because which
 * corner the user started from is what decides which way Shift+arrow extends.
 * `normalizeRange` is applied at the point of use.
 */

/** A cell, addressed by its position on screen rather than by id. */
export type CellAddress = {
  row: number;
  col: number;
};

/** The two corners of a selection: where it began, and where it reaches. */
export type CellRange = {
  anchor: CellAddress;
  focus: CellAddress;
};

/** Top-left and bottom-right, whichever way round the range was made. */
export function normalizeRange(range: CellRange): {
  top: number;
  left: number;
  bottom: number;
  right: number;
} {
  return {
    top: Math.min(range.anchor.row, range.focus.row),
    bottom: Math.max(range.anchor.row, range.focus.row),
    left: Math.min(range.anchor.col, range.focus.col),
    right: Math.max(range.anchor.col, range.focus.col),
  };
}

/** True when a cell falls inside the range. */
export function rangeContains(
  range: CellRange | null,
  row: number,
  col: number,
): boolean {
  if (!range) return false;
  const r = normalizeRange(range);
  return row >= r.top && row <= r.bottom && col >= r.left && col <= r.right;
}

/** How many cells a range covers. */
export function rangeSize(range: CellRange): { rows: number; cols: number } {
  const r = normalizeRange(range);
  return { rows: r.bottom - r.top + 1, cols: r.right - r.left + 1 };
}

/** True when the range is a single cell, i.e. not really a selection at all. */
export function isSingleCell(range: CellRange | null): boolean {
  if (!range) return true;
  const { rows, cols } = rangeSize(range);
  return rows === 1 && cols === 1;
}

/**
 * Renders a block of cell values as the tab-separated text a spreadsheet
 * expects on the clipboard.
 *
 * Quoting follows the same convention the parser reads back (see
 * `sheetPaste.ts`): a value containing a tab, a newline or a quote is wrapped
 * in quotes with inner quotes doubled. Without that, a line note containing a
 * newline would silently become extra rows when pasted anywhere.
 */
export function cellRangeToTsv(cells: string[][]): string {
  return cells
    .map((row) =>
      row
        .map((cell) => {
          const value = cell ?? "";
          return /[\t\n"]/.test(value)
            ? `"${value.replace(/"/g, '""')}"`
            : value;
        })
        .join("\t"),
    )
    .join("\n");
}
