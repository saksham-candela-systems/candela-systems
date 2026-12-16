/**
 * src/lib/sheetSuggestionFill.ts
 *
 * Taking a suggestion: which cells of THIS row it fills, and which it must
 * leave alone.
 *
 * ---------------------------------------------------------------------------
 * The question this answers
 * ---------------------------------------------------------------------------
 *
 * "Would it fill everything out to the right of it? … how that works if the
 * columns aren't all there." Two rules, and everything here follows from them:
 *
 *   1. MATCHING, NEVER POSITION. A value is addressed by the column's role —
 *      or, for a column the user added, by its normalised label — so the
 *      column can be renamed, reordered or deleted and the value still lands
 *      where it belongs, or nowhere at all. A sheet whose columns are in a
 *      different order does not get its prices shuffled; a sheet missing a
 *      column simply has nowhere to put that value; a sheet with a column
 *      history has never seen gets nothing for it and stays blank.
 *
 *   2. ONLY EMPTY CELLS. A suggestion is a shortcut for the blank parts of a
 *      line, never a licence to overwrite a decision somebody made. If the
 *      estimator has typed 45 minutes, picking a fixture must not quietly put
 *      it back to 30.
 *
 * Pure and dependency-free on purpose: this is the whole rule, so it is worth
 * being able to state it in a test without a sheet, a row of inputs or a
 * database.
 */

import {
  customFieldKey,
  type FixtureValues,
  type SheetFieldKey,
} from "@/lib/fixtureLibrary";
import {
  cellField,
  isNullableNumericColumn,
  parseNumericCell,
  readCell,
  writeCell,
  type SheetColumn,
  type SheetRow,
} from "@/lib/sheetColumns";

/** One cell a suggestion filled, for the "what just happened" line. */
export type FilledCell = {
  /** How a sheet op addresses it: `"materialCost"`, `"custom:col_7"`. */
  field: string;
  /** The column's key, so the grid can outline the cell it changed. */
  columnKey: string;
  /** What the column is called on screen. */
  label: string;
};

export type SuggestionFillResult = {
  /** The row as it should now be. Same object when nothing was filled. */
  row: SheetRow;
  /** Every cell that changed, in column order. */
  filled: FilledCell[];
};

/**
 * Which of a suggestion's values this column would take.
 *
 * `null` for a calculated column: its value is worked out from the others on
 * every render, so a value written there would be overwritten before anybody
 * saw it — and `writeCell`'s own contract refuses one anyway.
 */
export function suggestionKeyForColumn(col: SheetColumn): SheetFieldKey | null {
  if (col.type === "formula") return null;
  if (col.role) return col.role;
  const key = customFieldKey(col.label);
  // `custom:` with nothing after it is a column nobody named; it cannot be
  // matched to a column on another sheet, so it is never filled.
  return key.endsWith(":") ? null : key;
}

/**
 * Is there room for a suggested value in this cell?
 *
 * The wattage pair is the one place where **0 is a real answer** — a fixture
 * being removed, or one that draws nothing afterwards — so only a genuinely
 * blank cell counts as empty there. Everywhere else numeric, the row model
 * has no way to hold "unknown": a cell nobody has touched reads as 0, which
 * is exactly why today's rule treats 0 as empty for labour and material, and
 * why the same has to be true of the other per-fixture costs. A text cell is
 * empty when it is blank.
 */
export function isCellEmpty(row: SheetRow, col: SheetColumn): boolean {
  const raw = readCell(row, col);
  if (raw.trim() === "") return true;
  if (col.type !== "number") return false;
  // A typed 0 is a measurement in a wattage column and a blank in every other
  // numeric one.
  if (isNullableNumericColumn(col)) return false;
  return parseNumericCell(raw) === 0;
}

/**
 * Applies a suggestion to one row.
 *
 * `overwrite` names the columns the estimator chose in — the cell they picked
 * the suggestion from, and which is therefore meant to be replaced with what
 * they picked. Everything else is filled only where it is empty.
 */
export function fillRowFromSuggestion(
  row: SheetRow,
  columns: SheetColumn[],
  value: FixtureValues,
  options: { overwrite?: string[] } = {},
): SuggestionFillResult {
  const overwrite = new Set(options.overwrite ?? []);
  let next = row;
  const filled: FilledCell[] = [];

  for (const col of columns) {
    const key = suggestionKeyForColumn(col);
    if (!key) continue;

    // No value for this column: leave the cell exactly as it is. This is the
    // rule that keeps "unknown" out of the sheet — never a 0, never a guess.
    const proposed = value[key];
    if (proposed == null || proposed === "") continue;

    const forced = overwrite.has(col.key);
    if (!forced && !isCellEmpty(next, col)) continue;

    const raw = String(proposed);
    // Nothing to report when the cell already says this.
    if (readCell(next, col) === raw) continue;

    next = { ...next, ...writeCell(next, col, raw) };
    filled.push({
      field: cellField(col) ?? col.key,
      columnKey: col.key,
      label: col.label?.trim() || col.key,
    });
  }

  return { row: next, filled };
}
