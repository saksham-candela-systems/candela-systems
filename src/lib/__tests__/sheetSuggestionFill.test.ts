/**
 * What accepting a suggestion fills, and — more importantly — what it does
 * not.
 *
 * The customer's question was "would it fill everything out to the right of
 * it… how does that work if the columns aren't all there", so the cases worth
 * pinning are the ones where the sheet and the suggestion disagree about
 * which columns exist: a renamed column, a reordered one, a missing one, and
 * a column history has never seen.
 */
import { describe, expect, it } from "vitest";
import type { FixtureValues } from "@/lib/fixtureLibrary";
import {
  defaultSheetColumns,
  readCell,
  type SheetColumn,
  type SheetRow,
} from "@/lib/sheetColumns";
import {
  fillRowFromSuggestion,
  isCellEmpty,
  suggestionKeyForColumn,
} from "@/lib/sheetSuggestionFill";

function blankRow(overrides: Partial<SheetRow> = {}): SheetRow {
  return {
    id: "row-1",
    description: "",
    ledRetrofit: "",
    qty: 1,
    wattsBefore: null,
    wattsAfter: null,
    laborMinutes: 0,
    materialCost: 0,
    markupPct: 0,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
    ...overrides,
  };
}

/** The suggestion a well-used fixture produces: every column it knows. */
const FULL: FixtureValues = {
  description: "2x4 3-Lamp Fluorescent Troffer",
  ledRetrofit: "LED Retrofit Kit, 40W",
  laborMinutes: 30,
  materialCost: 48,
  wattsBefore: 96,
  wattsAfter: 40,
  recyclingCost: 2,
};

const customColumn = (key: string, label: string, type: "text" | "number") =>
  ({ key, label, type, formula: "", format: "number" }) as SheetColumn;

const columnFor = (role: string) =>
  defaultSheetColumns().find((c) => c.role === role) as SheetColumn;

describe("suggestionKeyForColumn", () => {
  it("addresses a seeded column by its role, whatever it is called", () => {
    const renamed = { ...columnFor("qty"), label: "How many?" };
    expect(suggestionKeyForColumn(renamed)).toBe("qty");
  });

  it("addresses a user-added column by its normalised name", () => {
    expect(
      suggestionKeyForColumn(customColumn("col_a", "  Zone   Area ", "text")),
    ).toBe("custom:zone area");
  });

  it("never addresses a calculated column", () => {
    // Its value is worked out from the others on every render, so anything
    // written there is gone before it is read.
    expect(suggestionKeyForColumn(columnFor("subtotal"))).toBeNull();
  });

  it("never addresses a column nobody named", () => {
    expect(suggestionKeyForColumn(customColumn("col_b", "   ", "text"))).toBe(
      null,
    );
  });
});

describe("isCellEmpty", () => {
  it("treats a typed 0 as a real wattage, not a blank", () => {
    // A fixture being removed draws 0 afterwards. That is an answer.
    const row = blankRow({ wattsAfter: 0 });
    expect(isCellEmpty(row, columnFor("wattsAfter"))).toBe(false);
    expect(isCellEmpty(blankRow(), columnFor("wattsAfter"))).toBe(true);
  });

  it("treats 0 as empty everywhere else numeric", () => {
    // The row model has no way to say "unknown" for these: an untouched cell
    // reads as 0, so 0 is what "nobody has filled this in" looks like.
    const row = blankRow();
    for (const role of ["laborMinutes", "materialCost", "recyclingCost"]) {
      expect(isCellEmpty(row, columnFor(role))).toBe(true);
    }
  });

  it("treats whitespace as empty and text as filled", () => {
    expect(isCellEmpty(blankRow({ notes: "   " }), columnFor("notes"))).toBe(
      true,
    );
    expect(
      isCellEmpty(blankRow({ notes: "LED kit" }), columnFor("notes")),
    ).toBe(false);
  });
});

describe("fillRowFromSuggestion", () => {
  const columns = defaultSheetColumns();

  it("fills the blank columns of a row that only has a description", () => {
    const { row, filled } = fillRowFromSuggestion(
      blankRow({ description: "2x4 3-lamp" }),
      columns,
      FULL,
      { overwrite: [columnFor("description").key] },
    );

    expect(row.laborMinutes).toBe(30);
    expect(row.materialCost).toBe(48);
    expect(row.wattsBefore).toBe(96);
    expect(row.wattsAfter).toBe(40);
    expect(row.recyclingCost).toBe(2);
    expect(row.ledRetrofit).toBe("LED Retrofit Kit, 40W");
    // The cell they picked in is replaced — that is what picking means.
    expect(row.description).toBe("2x4 3-Lamp Fluorescent Troffer");
    expect(filled).toHaveLength(7);
  });

  it("leaves a value somebody already typed alone", () => {
    const { row, filled } = fillRowFromSuggestion(
      blankRow({ description: "2x4", laborMinutes: 45 }),
      columns,
      FULL,
      { overwrite: [columnFor("description").key] },
    );
    expect(row.laborMinutes).toBe(45);
    expect(filled.map((c) => c.field)).not.toContain("laborMinutes");
  });

  it("never overwrites a wattage of 0", () => {
    const { row } = fillRowFromSuggestion(
      blankRow({ wattsAfter: 0 }),
      columns,
      FULL,
    );
    expect(row.wattsAfter).toBe(0);
    expect(row.wattsBefore).toBe(96);
  });

  it("writes nothing at all into a column the suggestion knows nothing about", () => {
    // The whole point: unknown is not zero, and a column with no value must
    // come out of this exactly as it went in.
    const { row, filled } = fillRowFromSuggestion(blankRow(), columns, {
      description: "Bare Lamp",
    });
    expect(row.miscCost).toBe(0);
    expect(row.markupPct).toBe(0);
    expect(row.wattsBefore).toBeNull();
    expect(filled.map((c) => c.field)).toEqual(["description"]);
  });

  it("fills a renamed column, because it matches on role", () => {
    const renamed = columns.map((c) =>
      c.role === "materialCost" ? { ...c, label: "Parts cost" } : c,
    );
    const { row } = fillRowFromSuggestion(blankRow(), renamed, FULL);
    expect(row.materialCost).toBe(48);
  });

  it("is unaffected by the order of the columns", () => {
    const reversed = [...columns].reverse();
    const forwards = fillRowFromSuggestion(blankRow(), columns, FULL).row;
    const backwards = fillRowFromSuggestion(blankRow(), reversed, FULL).row;
    expect(backwards).toEqual(forwards);
  });

  it("simply has nowhere to put a value whose column has been removed", () => {
    const withoutMaterial = columns.filter((c) => c.role !== "materialCost");
    const { row, filled } = fillRowFromSuggestion(
      blankRow(),
      withoutMaterial,
      FULL,
    );
    expect(filled.map((c) => c.field)).not.toContain("materialCost");
    // And nothing has shifted into the gap.
    expect(row.laborMinutes).toBe(30);
    expect(row.wattsBefore).toBe(96);
  });

  it("fills a user-added column that shares a name with history", () => {
    const zone = customColumn("col_zone", "Zone", "text");
    const { row, filled } = fillRowFromSuggestion(
      blankRow(),
      [...columns, zone],
      { ...FULL, "custom:zone": "North Wing" },
    );
    expect(row.customFields.col_zone).toBe("North Wing");
    expect(filled.map((c) => c.field)).toContain("custom:col_zone");
  });

  it("matches a user-added column however it was capitalised and spaced", () => {
    const zone = customColumn("col_zone", "  ZONE  Area ", "text");
    const { row } = fillRowFromSuggestion(blankRow(), [...columns, zone], {
      "custom:zone area": "North Wing",
    });
    expect(row.customFields.col_zone).toBe("North Wing");
  });

  it("leaves a user-added column history has never seen blank", () => {
    const mystery = customColumn("col_x", "Circuit", "text");
    const { row, filled } = fillRowFromSuggestion(
      blankRow(),
      [...columns, mystery],
      FULL,
    );
    expect(row.customFields.col_x).toBeUndefined();
    expect(filled.map((c) => c.columnKey)).not.toContain("col_x");
  });

  it("never writes into a calculated column", () => {
    const derived: SheetColumn = {
      key: "col_kw",
      label: "kW reduced",
      type: "formula",
      formula: "(watts_before - watts_after) * qty / 1000",
      format: "number",
    };
    const { row } = fillRowFromSuggestion(blankRow(), [...columns, derived], {
      ...FULL,
      "custom:kw reduced": 1.4,
    });
    expect(row.customFields.col_kw).toBeUndefined();
  });

  it("reports nothing when the row already says all of it", () => {
    const once = fillRowFromSuggestion(blankRow(), columns, FULL, {
      overwrite: [columnFor("description").key],
    });
    const twice = fillRowFromSuggestion(once.row, columns, FULL, {
      overwrite: [columnFor("description").key],
    });
    expect(twice.filled).toEqual([]);
    expect(twice.row).toBe(once.row);
  });

  it("names the columns it filled, as they are called on this sheet", () => {
    const renamed = columns.map((c) =>
      c.role === "laborMinutes" ? { ...c, label: "Install time" } : c,
    );
    const { filled } = fillRowFromSuggestion(blankRow(), renamed, {
      laborMinutes: 30,
    });
    expect(filled).toEqual([
      {
        field: "laborMinutes",
        columnKey: "col_labor_minutes",
        label: "Install time",
      },
    ]);
  });

  it("leaves the row object untouched", () => {
    const row = blankRow();
    const result = fillRowFromSuggestion(row, columns, FULL);
    expect(row.laborMinutes).toBe(0);
    expect(readCell(result.row, columnFor("laborMinutes"))).toBe("30");
  });
});
