import { describe, expect, it } from "vitest";
import {
  customFieldKey,
  librarySuggestions,
  mergeSuggestions,
  normalizeColumnLabel,
  normalizeFixtureName,
  rankFixtureSuggestions,
  suggestionOrigin,
  valueNumber,
  valueText,
  type FixtureSuggestion,
} from "@/lib/fixtureLibrary";

/** The description a suggestion carries — its values are per-column now. */
const desc = (s: FixtureSuggestion) => valueText(s.value, "description");
const retrofit = (s: FixtureSuggestion) => valueText(s.value, "ledRetrofit");

/**
 * A history suggestion. The values live under `value`; everything beside it
 * is the justification for them — see `@/lib/fixtureLibrary`.
 */
function hist(
  description: string,
  overrides: Partial<FixtureSuggestion> = {},
  values: Partial<FixtureSuggestion["value"]> = {},
): FixtureSuggestion {
  return {
    value: {
      description,
      ledRetrofit: "LED Thing",
      laborMinutes: 20,
      materialCost: 30,
      ...values,
    },
    source: "history",
    evidence: [],
    timesUsed: 1,
    ...overrides,
  };
}

describe("normalizeFixtureName", () => {
  it("ignores case, punctuation and extra spacing", () => {
    expect(normalizeFixtureName("2x4  3-Lamp   Fluorescent!")).toBe(
      "2x4 3 lamp fluorescent",
    );
  });
});

describe("normalizeColumnLabel", () => {
  it("ignores case and spacing, so two sheets can agree on a column", () => {
    expect(normalizeColumnLabel("  Fixtures   Per Run ")).toBe(
      "fixtures per run",
    );
    expect(customFieldKey("Zone")).toBe("custom:zone");
  });

  it("keeps punctuation, unlike a fixture name", () => {
    // "Zone / Area" and "Zone Area" are two different columns to whoever
    // named them; merging them would pour one column's values into the other.
    expect(normalizeColumnLabel("Zone / Area")).not.toBe(
      normalizeColumnLabel("Zone Area"),
    );
  });
});

describe("suggestionOrigin", () => {
  it("names the project and the month, for the line that says what just happened", () => {
    expect(
      suggestionOrigin(
        hist("Troffer", {
          evidence: [
            {
              label: "from",
              detail: "ASA Tower",
              projectId: 3,
              occurredAt: new Date("2026-03-04").toISOString(),
            },
          ],
        }),
      ),
    ).toBe("ASA Tower (Mar 2026)");
  });

  it("names the project alone when the line carried no date", () => {
    expect(
      suggestionOrigin(
        hist("Troffer", {
          evidence: [{ label: "from", detail: "ASA Tower", projectId: 3 }],
        }),
      ),
    ).toBe("ASA Tower");
  });

  it("falls back to the source rather than inventing a project", () => {
    expect(suggestionOrigin(librarySuggestions()[0])).toBe("starter library");
  });
});

describe("librarySuggestions", () => {
  it("provides a usable starter set on a workspace with no history", () => {
    const lib = librarySuggestions();
    expect(lib.length).toBeGreaterThan(20);
    expect(lib.every((e) => e.source === "library")).toBe(true);
    expect(lib.every((e) => e.timesUsed === 0)).toBe(true);
  });

  it("gives every entry a retrofit, a time and a cost to prefill from", () => {
    for (const e of librarySuggestions()) {
      expect(retrofit(e).length).toBeGreaterThan(0);
      expect(valueNumber(e.value, "laborMinutes")).toBeGreaterThan(0);
      expect(valueNumber(e.value, "materialCost")).toBeGreaterThan(0);
    }
  });

  it("has no duplicate fixtures", () => {
    const names = librarySuggestions().map((e) =>
      normalizeFixtureName(desc(e)),
    );
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("rankFixtureSuggestions", () => {
  const all = mergeSuggestions([]);

  it("matches on any word, in any order", () => {
    const byOrder = rankFixtureSuggestions(all, "troffer 2x4");
    expect(byOrder.length).toBeGreaterThan(0);
    expect(desc(byOrder[0])).toContain("2x4");
    expect(desc(byOrder[0])).toContain("Troffer");
  });

  it("matches part of a word, so it works while still typing", () => {
    const partial = rankFixtureSuggestions(all, "wall pa");
    expect(partial.some((s) => desc(s).includes("Wall Pack"))).toBe(true);
  });

  it("returns something for an empty query, not nothing", () => {
    expect(rankFixtureSuggestions(all, "").length).toBeGreaterThan(0);
  });

  it("returns nothing when the query matches nothing", () => {
    expect(rankFixtureSuggestions(all, "hovercraft")).toEqual([]);
  });

  it("puts the company's own fixtures above the built-in library", () => {
    const merged = mergeSuggestions([hist("Warehouse Special High Bay")]);
    const ranked = rankFixtureSuggestions(merged, "high bay");
    expect(ranked[0].source).toBe("history");
    expect(desc(ranked[0])).toBe("Warehouse Special High Bay");
  });

  it("prefers a match at the start of the name", () => {
    const merged = mergeSuggestions([
      hist("Atrium Zeta Pendant", { timesUsed: 5 }),
      hist("Zeta Pendant", { timesUsed: 5 }),
    ]);
    const ranked = rankFixtureSuggestions(merged, "zeta");
    expect(desc(ranked[0])).toBe("Zeta Pendant");
  });

  it("finds nothing in the fixture column for a retrofit name", () => {
    // No EXISTING fixture is an LED wall pack — matching the wrong field here
    // is what made the retrofit column useless before `field` existed.
    expect(rankFixtureSuggestions(all, "led wall pack")).toEqual([]);
  });

  it("suggests retrofits when asked to match the retrofit field", () => {
    const ranked = rankFixtureSuggestions(all, "led wall pack", {
      field: "ledRetrofit",
    });
    expect(ranked.length).toBeGreaterThan(0);
    expect(retrofit(ranked[0])).toContain("Wall Pack");
  });

  it("offers each retrofit only once, however many fixtures use it", () => {
    const ranked = rankFixtureSuggestions(all, "", {
      field: "ledRetrofit",
      limit: 50,
    });
    const names = ranked.map((s) => normalizeFixtureName(retrofit(s)));
    expect(new Set(names).size).toBe(names.length);
  });

  it("prefers the fixture quoted more often", () => {
    const merged = mergeSuggestions([
      hist("Zeta Fixture", { timesUsed: 2 }),
      hist("Zeta Fixture Deluxe", { timesUsed: 9 }),
    ]);
    const ranked = rankFixtureSuggestions(merged, "zeta");
    expect(desc(ranked[0])).toBe("Zeta Fixture Deluxe");
  });

  it("honours the limit", () => {
    expect(rankFixtureSuggestions(all, "", { limit: 3 })).toHaveLength(3);
  });
});

describe("mergeSuggestions", () => {
  it("lets a quoted fixture replace the library's version of it", () => {
    const merged = mergeSuggestions([
      hist(
        "2x4 3-Lamp Fluorescent Troffer",
        {},
        {
          laborMinutes: 42,
          materialCost: 61,
          ledRetrofit: "Our Standard Kit",
        },
      ),
    ]);
    const matches = merged.filter(
      (s) =>
        normalizeFixtureName(desc(s)) ===
        normalizeFixtureName("2x4 3-Lamp Fluorescent Troffer"),
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].source).toBe("history");
    expect(valueNumber(matches[0].value, "laborMinutes")).toBe(42);
    expect(retrofit(matches[0])).toBe("Our Standard Kit");
  });

  it("matches the library loosely, so punctuation differences still replace", () => {
    const merged = mergeSuggestions([hist("2x4 3 lamp fluorescent troffer")]);
    const matches = merged.filter((s) =>
      normalizeFixtureName(desc(s)).includes("2x4 3 lamp fluorescent"),
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].source).toBe("history");
  });

  it("keeps the whole library when there is no history", () => {
    expect(mergeSuggestions([])).toHaveLength(librarySuggestions().length);
  });

  it("keeps a fixture the library has never heard of", () => {
    const merged = mergeSuggestions([hist("Bespoke Atrium Pendant")]);
    expect(merged.some((s) => desc(s) === "Bespoke Atrium Pendant")).toBe(true);
  });
});
