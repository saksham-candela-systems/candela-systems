/**
 * What a suggestion learns from past quotes.
 *
 * `buildHistorySuggestions` is pure, so this needs no database: the SQL's only
 * job is to hand over the fixture lines. The cases that matter are the ones
 * where learning the wrong thing would put a confident number into a price —
 * a zero nobody typed, a calculated column, or two unrelated columns merged
 * because their keys collided.
 */
import { describe, expect, it } from "vitest";
import { valueNumber, valueText } from "@/lib/fixtureLibrary";
import {
  buildHistorySuggestions,
  type HistoryLine,
} from "../fixtureSuggestionService";

/** A sheet's stored column list, as `quotes.custom_columns` holds it. */
function columns(
  ...cols: { key: string; label: string; type: string; role?: string }[]
) {
  return JSON.stringify(
    cols.map((c) => ({ formula: "", format: "number", ...c })),
  );
}

function line(overrides: Partial<HistoryLine> = {}): HistoryLine {
  return {
    description: "2x4 3-Lamp Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W",
    laborMinutes: "30.0000",
    laborCostPer: "50.00",
    materialCostPer: "48.00",
    recyclingCostPer: "0.00",
    miscCostPer: "0.00",
    materialMarkupPct: null,
    wattsBefore: 96,
    wattsAfter: 40,
    customFields: "{}",
    customColumns: "[]",
    usedAt: new Date("2026-03-04"),
    quoteId: 11,
    projectId: 1,
    projectName: "ASA Tower",
    ...overrides,
  };
}

/** The single suggestion a set of lines for one fixture produces. */
function only(lines: HistoryLine[]) {
  const learned = buildHistorySuggestions(lines).filter(
    (s) => s.source === "history",
  );
  expect(learned).toHaveLength(1);
  return learned[0];
}

describe("what history teaches", () => {
  it("carries the wattages it used to throw away", () => {
    const s = only([line(), line({ wattsBefore: 100, wattsAfter: 44 })]);
    expect(valueNumber(s.value, "wattsBefore")).toBe(98);
    expect(valueNumber(s.value, "wattsAfter")).toBe(42);
  });

  it("counts a measured 0 as a wattage, not as a blank", () => {
    // A delamped fixture draws nothing afterwards. Dropping those zeros would
    // make the median of "0, 0, 40" come out as 40.
    const s = only([
      line({ wattsAfter: 0 }),
      line({ wattsAfter: 0 }),
      line({ wattsAfter: 40 }),
    ]);
    expect(valueNumber(s.value, "wattsAfter")).toBe(0);
  });

  it("says nothing about a column no line ever carried", () => {
    // Absent, not 0 — the accepting sheet has to be able to tell the
    // difference between "nothing to suggest" and "suggest nothing".
    const s = only([line({ wattsBefore: null, wattsAfter: null })]);
    expect(s.value.wattsBefore).toBeUndefined();
    expect(s.value.wattsAfter).toBeUndefined();
    expect(s.value.recyclingCost).toBeUndefined();
    expect(s.value.miscCost).toBeUndefined();
    expect(s.value.markupPct).toBeUndefined();
  });

  it("learns recycling, misc and markup where a job actually charged them", () => {
    const s = only([
      line({
        recyclingCostPer: "2.00",
        miscCostPer: "5.00",
        materialMarkupPct: "0.2500",
      }),
      line({
        recyclingCostPer: "4.00",
        miscCostPer: "7.00",
        materialMarkupPct: "0.3500",
      }),
    ]);
    expect(valueNumber(s.value, "recyclingCost")).toBe(3);
    expect(valueNumber(s.value, "miscCost")).toBe(6);
    // Stored as a decimal on the line, typed as a percentage on the sheet.
    expect(valueNumber(s.value, "markupPct")).toBe(30);
  });

  it("ignores the zeros the projection writes for an uncharged cost", () => {
    const s = only([
      line({ recyclingCostPer: "0.00" }),
      line({ recyclingCostPer: "0.00" }),
      line({ recyclingCostPer: "3.00" }),
    ]);
    expect(valueNumber(s.value, "recyclingCost")).toBe(3);
  });

  it("still learns the time and the price it always did", () => {
    const s = only([
      line({ laborMinutes: "20.0000", materialCostPer: "44.00" }),
      line({ laborMinutes: "40.0000", materialCostPer: "52.00" }),
    ]);
    expect(valueNumber(s.value, "laborMinutes")).toBe(30);
    expect(valueNumber(s.value, "materialCost")).toBe(48);
    expect(valueText(s.value, "ledRetrofit")).toBe("LED Retrofit Kit, 40W");
  });

  it("converts an older line's labour dollars back into minutes", () => {
    const olderLines = [
      line({ laborMinutes: null, laborCostPer: "50.00" }),
      line({ laborMinutes: null, laborCostPer: "50.00" }),
    ];
    const withRate = buildHistorySuggestions(olderLines, { laborRate: 100 })[0];
    expect(valueNumber(withRate.value, "laborMinutes")).toBe(30);

    // With no rate to convert with, it teaches no time rather than a wrong one.
    expect(only(olderLines).value.laborMinutes).toBeUndefined();
  });
});

describe("the company's own columns", () => {
  const zoneSheet = columns(
    {
      key: "col_description",
      label: "Existing Fixture Type",
      type: "text",
      role: "description",
    },
    { key: "col_zone", label: "Zone", type: "text" },
    { key: "col_fixtures", label: "Fixtures per run", type: "number" },
  );

  it("learns an added column by its name, across sheets that keyed it differently", () => {
    const s = only([
      line({
        quoteId: 11,
        customColumns: zoneSheet,
        customFields: JSON.stringify({ col_zone: "North Wing" }),
      }),
      line({
        // Another project, same column name, a completely unrelated key.
        quoteId: 12,
        customColumns: columns({ key: "c7", label: " zone ", type: "text" }),
        customFields: JSON.stringify({ c7: "North Wing" }),
      }),
    ]);
    expect(valueText(s.value, "custom:zone")).toBe("North Wing");
  });

  it("takes the median of a number column and the mode of a text one", () => {
    const s = only([
      line({
        customColumns: zoneSheet,
        customFields: JSON.stringify({ col_zone: "North", col_fixtures: "4" }),
      }),
      line({
        customColumns: zoneSheet,
        customFields: JSON.stringify({ col_zone: "North", col_fixtures: "6" }),
      }),
      line({
        customColumns: zoneSheet,
        customFields: JSON.stringify({ col_zone: "South", col_fixtures: "8" }),
      }),
    ]);
    expect(valueNumber(s.value, "custom:fixtures per run")).toBe(6);
    expect(valueText(s.value, "custom:zone")).toBe("North");
  });

  it("never learns a calculated column", () => {
    // Its stored value is the answer to a formula belonging to the sheet it
    // was written on; filling another sheet's cell with it would be a number
    // that formula never produced — and `writeCell` refuses it anyway.
    const s = only([
      line({
        customColumns: columns({
          key: "col_kw",
          label: "kW reduced",
          type: "formula",
        }),
        customFields: JSON.stringify({ col_kw: "1.4" }),
      }),
    ]);
    expect(s.value["custom:kw reduced"]).toBeUndefined();
  });

  it("ignores a column nobody named, and a blank cell", () => {
    const s = only([
      line({
        customColumns: columns(
          { key: "col_blank", label: "   ", type: "text" },
          { key: "col_zone", label: "Zone", type: "text" },
        ),
        customFields: JSON.stringify({ col_blank: "x", col_zone: "  " }),
      }),
    ]);
    expect(Object.keys(s.value).some((k) => k.startsWith("custom:"))).toBe(
      false,
    );
  });

  it("survives a malformed column list or value record", () => {
    const s = only([
      line({ customColumns: "not json", customFields: "also not json" }),
    ]);
    expect(valueText(s.value, "description")).toBe("2x4 3-Lamp Troffer");
  });

  it("learns nothing custom from a line whose quote was deleted", () => {
    // No quote means no column list, so there is no way to know what the
    // stored keys were ever called.
    const s = only([
      line({
        quoteId: null,
        customColumns: null,
        customFields: JSON.stringify({ col_zone: "North Wing" }),
      }),
    ]);
    expect(Object.keys(s.value).some((k) => k.startsWith("custom:"))).toBe(
      false,
    );
  });
});

describe("grouping", () => {
  it("groups on the fixture name, ignoring case and punctuation", () => {
    const s = only([
      line({ description: "2x4 3-Lamp Troffer" }),
      line({ description: "2X4  3 lamp troffer" }),
    ]);
    expect(s.timesUsed).toBe(2);
    // The spelling used most often wins; a tie keeps the first seen.
    expect(valueText(s.value, "description")).toBe("2x4 3-Lamp Troffer");
  });

  it("skips a line with no fixture name", () => {
    expect(
      buildHistorySuggestions([line({ description: "  " })]).filter(
        (s) => s.source === "history",
      ),
    ).toEqual([]);
  });

  it("still merges the starter library in behind it", () => {
    const all = buildHistorySuggestions([line()]);
    expect(all.some((s) => s.source === "library")).toBe(true);
  });
});
