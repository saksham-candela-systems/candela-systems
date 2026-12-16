import { describe, expect, it } from "vitest";
import {
  cellRangeToTsv,
  isSingleCell,
  normalizeRange,
  rangeContains,
  rangeSize,
} from "@/lib/sheetRange";
import { parseClipboardGrid } from "@/lib/sheetPaste";

const range = (ar: number, ac: number, fr: number, fc: number) => ({
  anchor: { row: ar, col: ac },
  focus: { row: fr, col: fc },
});

describe("normalizeRange", () => {
  it("orders the corners when dragged down-right", () => {
    expect(normalizeRange(range(1, 2, 4, 5))).toEqual({
      top: 1,
      left: 2,
      bottom: 4,
      right: 5,
    });
  });

  it("orders the corners when dragged up-left", () => {
    expect(normalizeRange(range(4, 5, 1, 2))).toEqual({
      top: 1,
      left: 2,
      bottom: 4,
      right: 5,
    });
  });
});

describe("rangeContains", () => {
  const r = range(1, 1, 3, 3);
  it("includes a cell inside", () => {
    expect(rangeContains(r, 2, 2)).toBe(true);
  });
  it("includes the corners", () => {
    expect(rangeContains(r, 1, 1)).toBe(true);
    expect(rangeContains(r, 3, 3)).toBe(true);
  });
  it("excludes a cell outside", () => {
    expect(rangeContains(r, 0, 2)).toBe(false);
    expect(rangeContains(r, 2, 4)).toBe(false);
  });
  it("is false with no range at all", () => {
    expect(rangeContains(null, 0, 0)).toBe(false);
  });
});

describe("rangeSize / isSingleCell", () => {
  it("measures a block", () => {
    expect(rangeSize(range(2, 1, 4, 3))).toEqual({ rows: 3, cols: 3 });
  });
  it("treats one cell as one cell", () => {
    expect(isSingleCell(range(2, 2, 2, 2))).toBe(true);
    expect(isSingleCell(null)).toBe(true);
    expect(isSingleCell(range(2, 2, 3, 2))).toBe(false);
  });
});

describe("cellRangeToTsv", () => {
  it("joins cells with tabs and rows with newlines", () => {
    expect(
      cellRangeToTsv([
        ["a", "b"],
        ["c", "d"],
      ]),
    ).toBe("a\tb\nc\td");
  });

  it("quotes a value containing a tab", () => {
    expect(cellRangeToTsv([["a\tb", "c"]])).toBe('"a\tb"\tc');
  });

  it("quotes a value containing a newline", () => {
    expect(cellRangeToTsv([["line1\nline2", "x"]])).toBe('"line1\nline2"\tx');
  });

  it("doubles inner quotes", () => {
    expect(cellRangeToTsv([['24" pendant']])).toBe('"24"" pendant"');
  });

  it("leaves an ordinary value alone", () => {
    expect(cellRangeToTsv([["2x4 Troffer, 3 lamp", "120"]])).toBe(
      "2x4 Troffer, 3 lamp\t120",
    );
  });

  it("round-trips back through the paste parser", () => {
    // Copying out of the sheet and pasting back in must give the same cells,
    // including the awkward ones.
    const cells = [
      ["2x4 Troffer, 3 lamp", "120", 'needs 24" clearance'],
      ["note\nover two lines", "40", "a\tb"],
    ];
    expect(parseClipboardGrid(cellRangeToTsv(cells))).toEqual(cells);
  });
});
