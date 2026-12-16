import { describe, expect, it } from "vitest";
import {
  detectDelimiter,
  isMultiCellGrid,
  looksLikeHeaderRow,
  mapColumnsByHeader,
  normalizeHeaderLabel,
  parseClipboardGrid,
  parseDelimitedGrid,
} from "@/lib/sheetPaste";

describe("detectDelimiter", () => {
  it("prefers tab, which is what every spreadsheet copies with", () => {
    expect(detectDelimiter("a\tb\nc\td")).toBe("\t");
  });

  it("only falls back to comma when there is no tab at all", () => {
    expect(detectDelimiter("a,b\nc,d")).toBe(",");
  });

  it("does not treat a comma inside a tabbed field as a column break", () => {
    // A real fixture description: "2x4 Troffer, 3 lamp".
    const grid = parseClipboardGrid("2x4 Troffer, 3 lamp\t120");
    expect(grid).toEqual([["2x4 Troffer, 3 lamp", "120"]]);
  });
});

describe("parseDelimitedGrid", () => {
  it("splits a plain tab-separated block", () => {
    expect(parseDelimitedGrid("a\tb\nc\td", "\t")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("handles CRLF and lone CR line endings", () => {
    expect(parseDelimitedGrid("a\tb\r\nc\td\rE\tf", "\t")).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["E", "f"],
    ]);
  });

  it("drops the trailing empty row a copied range leaves behind", () => {
    expect(parseDelimitedGrid("a\tb\nc\td\n", "\t")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("keeps a quoted field containing the delimiter in one cell", () => {
    expect(parseDelimitedGrid('"Troffer, 3 lamp",120', ",")).toEqual([
      ["Troffer, 3 lamp", "120"],
    ]);
  });

  it("keeps a quoted field containing a newline in one cell", () => {
    expect(parseDelimitedGrid('"line one\nline two"\t5', "\t")).toEqual([
      ["line one\nline two", "5"],
    ]);
  });

  it("unescapes a doubled quote", () => {
    expect(parseDelimitedGrid("\"2''x4'' unit\"\t1", "\t")).toEqual([
      ["2''x4'' unit", "1"],
    ]);
  });

  it("treats a quote in the middle of a field as a literal character", () => {
    // 24" pendant — the quote is an inch mark, not a quoted field.
    expect(parseDelimitedGrid('24" pendant\t3', "\t")).toEqual([
      ['24" pendant', "3"],
    ]);
  });

  it("pads short rows so the block is rectangular", () => {
    expect(parseDelimitedGrid("a\tb\tc\nd", "\t")).toEqual([
      ["a", "b", "c"],
      ["d", "", ""],
    ]);
  });
});

describe("parseClipboardGrid", () => {
  it("returns nothing for empty text", () => {
    expect(parseClipboardGrid("")).toEqual([]);
  });

  it("returns nothing for a block of only blanks", () => {
    expect(parseClipboardGrid("\t\t\n\t\t")).toEqual([]);
  });

  it("parses a realistic Excel range", () => {
    const clipboard =
      "2x4 3L Fluorescent\tLED Retrofit Kit\t120\t30\t40\n" +
      "BR30 Can\tLED Downlight\t40\t15\t18\n";
    expect(parseClipboardGrid(clipboard)).toEqual([
      ["2x4 3L Fluorescent", "LED Retrofit Kit", "120", "30", "40"],
      ["BR30 Can", "LED Downlight", "40", "15", "18"],
    ]);
  });
});

describe("isMultiCellGrid", () => {
  it("is false for a single value, so the browser can paste it natively", () => {
    expect(isMultiCellGrid([["12.5"]])).toBe(false);
  });

  it("is false for nothing", () => {
    expect(isMultiCellGrid([])).toBe(false);
  });

  it("is true for a single column of several rows", () => {
    expect(isMultiCellGrid([["1"], ["2"]])).toBe(true);
  });

  it("is true for a single row of several columns", () => {
    expect(isMultiCellGrid([["1", "2"]])).toBe(true);
  });
});

describe("normalizeHeaderLabel", () => {
  it("ignores case, spacing and punctuation", () => {
    expect(normalizeHeaderLabel("Labor Min/fixture")).toBe("laborminfixture");
    expect(normalizeHeaderLabel("  QTY  ")).toBe("qty");
    expect(normalizeHeaderLabel("Markup %")).toBe("markup");
  });
});

describe("looksLikeHeaderRow", () => {
  const labels = ["Existing Fixture Type", "Qty", "Labor Min/fixture"];

  it("spots headings copied along with the data", () => {
    expect(looksLikeHeaderRow(["Existing Fixture Type", "Qty"], labels)).toBe(
      true,
    );
  });

  it("matches regardless of case and spacing", () => {
    expect(looksLikeHeaderRow(["qty", "labor min/fixture"], labels)).toBe(true);
  });

  it("does not fire on a row of real data", () => {
    expect(
      looksLikeHeaderRow(["2x4 3L Fluorescent", "120", "30"], labels),
    ).toBe(false);
  });

  it("needs two matches, so one coincidence is not enough", () => {
    // "Qty" alone alongside other data must not swallow a real row.
    expect(looksLikeHeaderRow(["Qty", "120", "30"], labels)).toBe(false);
  });

  it("accepts a single exact match when only one cell was pasted", () => {
    expect(looksLikeHeaderRow(["Qty"], labels)).toBe(true);
  });

  it("is false when there are no target labels to compare against", () => {
    expect(looksLikeHeaderRow(["Qty"], [])).toBe(false);
  });

  it("is false for an entirely blank row", () => {
    expect(looksLikeHeaderRow(["", "  "], labels)).toBe(false);
  });
});

describe("mapColumnsByHeader", () => {
  /** A realistic sheet: Notes sits at the far right here. */
  const targets = [
    { key: "col_description", label: "Existing Fixture Type" },
    { key: "col_led_retrofit", label: "Proposed Retrofit Solution" },
    { key: "col_qty", label: "Qty" },
    { key: "col_labor_minutes", label: "Labor Min/fixture" },
    { key: "col_material_cost", label: "Material Cost" },
    { key: "col_notes", label: "Notes" },
  ];

  it("maps a source sheet whose columns are in a different order", () => {
    // An underwriting sheet with Notes in the MIDDLE — the case a positional
    // paste gets wrong, dropping audit notes into a price column.
    const header = ["Existing Fixture Type", "Notes", "Qty", "Material Cost"];
    expect(mapColumnsByHeader(header, targets)).toEqual([
      "col_description",
      "col_notes",
      "col_qty",
      "col_material_cost",
    ]);
  });

  it("ignores case and punctuation when matching", () => {
    expect(mapColumnsByHeader(["qty", "material cost"], targets)).toEqual([
      "col_qty",
      "col_material_cost",
    ]);
  });

  it("drops a source column the sheet has no home for", () => {
    const header = ["Qty", "Floor", "Notes"];
    expect(mapColumnsByHeader(header, targets)).toEqual([
      "col_qty",
      null,
      "col_notes",
    ]);
  });

  it("falls back to positional when only one heading matches", () => {
    // One match could easily be a coincidence in a row of real data.
    expect(mapColumnsByHeader(["Qty", "1200", "x"], targets)).toBeNull();
  });

  it("falls back to positional when nothing matches", () => {
    expect(mapColumnsByHeader(["A", "B", "C"], targets)).toBeNull();
  });

  it("never sends two source columns to the same sheet column", () => {
    const header = ["Qty", "Qty", "Notes"];
    const map = mapColumnsByHeader(header, targets);
    expect(map).toEqual(["col_qty", null, "col_notes"]);
  });

  it("gives duplicate sheet names one source column each", () => {
    // Nothing stops a user naming two columns the same thing.
    const dupes = [
      { key: "a", label: "Cost" },
      { key: "b", label: "Cost" },
    ];
    expect(mapColumnsByHeader(["Cost", "Cost"], dupes)).toEqual(["a", "b"]);
  });

  it("skips a blank heading rather than matching an unnamed column", () => {
    const withBlank = [...targets, { key: "col_blank", label: "  " }];
    expect(mapColumnsByHeader(["Qty", "", "Notes"], withBlank)).toEqual([
      "col_qty",
      null,
      "col_notes",
    ]);
  });
});

describe("a column that answers to an old heading", () => {
  /**
   * Material Cost was relabelled "Material cost/ea (before markup)" after a
   * project was quoted 15% over because the sell column had been pasted into
   * it. The estimator's own spreadsheets still say "Material Cost", and a
   * rename that stopped those pasting by name would have traded one silent
   * failure for another.
   */
  const targets = [
    { key: "col_qty", label: "Qty" },
    {
      key: "col_material_cost",
      label: "Material cost/ea (before markup)",
      aliases: ["Material Cost"],
    },
    { key: "col_notes", label: "Notes" },
  ];

  it("matches the heading the column used to have", () => {
    expect(mapColumnsByHeader(["Qty", "Material Cost"], targets)).toEqual([
      "col_qty",
      "col_material_cost",
    ]);
  });

  it("still matches the heading it has now", () => {
    expect(
      mapColumnsByHeader(["Qty", "Material cost/ea (before markup)"], targets),
    ).toEqual(["col_qty", "col_material_cost"]);
  });

  it("gives a real name priority over another column's old one", () => {
    // Nothing stops somebody renaming a column to what a different one used
    // to be called. The heading must go to the column that answers to it
    // today, not to the one that used to.
    const clashing = [
      { key: "col_qty", label: "Qty" },
      { key: "col_zone", label: "Material Cost" },
      {
        key: "col_material_cost",
        label: "Material cost/ea (before markup)",
        aliases: ["Material Cost"],
      },
    ];
    expect(mapColumnsByHeader(["Qty", "Material Cost"], clashing)).toEqual([
      "col_qty",
      "col_zone",
    ]);
  });

  it("does not let an alias claim a column twice", () => {
    expect(
      mapColumnsByHeader(
        ["Material Cost", "Material cost/ea (before markup)", "Qty"],
        targets,
      ),
    ).toEqual(["col_material_cost", null, "col_qty"]);
  });
});
