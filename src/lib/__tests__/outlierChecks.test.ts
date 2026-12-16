/**
 * src/lib/__tests__/outlierChecks.test.ts
 *
 * "An estimator typing 10 where every comparable line in the business says
 * 150 should be told before the quote is sent, not after."
 *
 * Two properties matter more than the detection itself, and most of this
 * file is about them:
 *
 *  - **It says the numbers.** A warning reading "this looks unusual" is
 *    ignored; one reading "$10.00 looks like $150.00 entered 15× low — every
 *    comparable line is $120–$165 (median $150, 7 projects)" is checked. So
 *    the assertions are on the wording, not on a category.
 *  - **It stays quiet.** Below the sample floor, on an empty cell, on a
 *    value that matches, and on anything already waved away. A warning that
 *    turns out to be wrong teaches people to ignore the next one, and the
 *    next one is the real one.
 */

import { describe, expect, it } from "vitest";
import {
  BAND_MADS,
  bandFor,
  dismissalKey,
  findOutliers,
  isDismissed,
  MIN_OBSERVATIONS,
  MIN_PROJECTS,
  type OutlierFinding,
  type SheetRowValues,
} from "@/lib/outlierChecks";
import type { FieldStats, FixtureSuggestion } from "@/lib/fixtureLibrary";
import type { DraftGridRow } from "@/services/db/draftService";

let seed = 0;
function row(over: Partial<DraftGridRow> = {}): DraftGridRow {
  seed += 1;
  return {
    id: `row-${seed}`,
    description: "2x4 T8 Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit",
    qty: 10,
    wattsBefore: 96,
    wattsAfter: 40,
    laborMinutes: 30,
    materialCost: 150,
    markupPct: 15,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
    ...over,
  };
}

/** Observations spread tightly around a median, from N separate projects. */
function stats(over: Partial<FieldStats> = {}): FieldStats {
  return {
    median: 150,
    mad: 8,
    count: 7,
    projectCount: 7,
    low: 120,
    high: 165,
    ...over,
  };
}

function suggestion(
  fields: Partial<Record<string, FieldStats>>,
  projectName = "ASA Rogers Park",
): FixtureSuggestion {
  return {
    value: { description: "2x4 T8 Fluorescent Troffer" },
    source: "history",
    evidence: [{ label: "Last quoted", detail: projectName, projectId: 42 }],
    timesUsed: 7,
    stats: fields as FixtureSuggestion["stats"],
  };
}

function entry(
  r: DraftGridRow,
  values: SheetRowValues["values"],
): SheetRowValues {
  return { row: r, qty: Number(r.qty) || 0, values };
}

const find = (
  rows: SheetRowValues[],
  s: FixtureSuggestion | null,
): OutlierFinding[] => findOutliers(rows, () => s);

// ---------------------------------------------------------------------------

describe("the band", () => {
  it("stays silent below the sample floor", () => {
    expect(bandFor(stats({ count: MIN_OBSERVATIONS - 1 }))).toBeNull();
    expect(bandFor(stats({ projectCount: MIN_PROJECTS - 1 }))).toBeNull();
    expect(bandFor(undefined)).toBeNull();
  });

  it("is generous, so ordinary price movement never trips it", () => {
    const band = bandFor(stats({ median: 150, mad: 8 }));
    // Six MADs is $48 either side, and the floor is 35% of the median.
    expect(band?.low).toBeLessThanOrEqual(100);
    expect(band?.high).toBeGreaterThanOrEqual(200);
    // A 10% supplier increase is not news.
    expect(165).toBeLessThan(band?.high ?? 0);
  });

  it("has a floor, so a fixture always quoted identically is not a hair-trigger", () => {
    // Every observation the same gives a MAD of 0, and without the floor
    // any difference at all would be "out of band".
    const band = bandFor(stats({ median: 100, mad: 0 }));
    expect(band?.low).toBeLessThan(100);
    expect(band?.high).toBeGreaterThan(100);
    expect(band?.high).toBeGreaterThanOrEqual(130);
  });

  it("widens with the spread rather than ignoring it", () => {
    const tight = bandFor(stats({ mad: 2 }));
    const loose = bandFor(stats({ mad: 40 }));
    expect((loose?.high ?? 0) - (loose?.low ?? 0)).toBeGreaterThan(
      (tight?.high ?? 0) - (tight?.low ?? 0),
    );
    expect(loose?.high).toBeCloseTo(150 + 40 * BAND_MADS, 5);
  });
});

describe("a figure well outside the usual range", () => {
  it("names the value, the range, the median and the projects", () => {
    const r = row({ materialCost: 10 });
    const [f] = find(
      [entry(r, { materialCost: 10 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f).toBeDefined();
    expect(f.message).toContain("$10.00");
    expect(f.message).toContain("$150.00");
    expect(f.message).toContain("7 projects");
    expect(f.suggested).toBe(150);
  });

  it("links to a project the claim can be checked against", () => {
    const r = row({ materialCost: 10 });
    const [f] = find(
      [entry(r, { materialCost: 10 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f.evidenceProjectId).toBe(42);
    expect(f.evidenceProjectName).toBe("ASA Rogers Park");
  });

  it("says nothing when the value matches the median", () => {
    const r = row({ materialCost: 150 });
    expect(
      find(
        [entry(r, { materialCost: 150 })],
        suggestion({ materialCost: stats() }),
      ),
    ).toEqual([]);
  });

  it("says nothing with only two comparable observations", () => {
    const r = row({ materialCost: 10 });
    expect(
      find(
        [entry(r, { materialCost: 10 })],
        suggestion({ materialCost: stats({ count: 2, projectCount: 2 }) }),
      ),
    ).toEqual([]);
  });

  it("says nothing about an empty cell", () => {
    // That is the existing missing-data check, which has its own wording.
    const r = row({ materialCost: 0 });
    expect(
      find(
        [entry(r, { materialCost: null })],
        suggestion({ materialCost: stats() }),
      ),
    ).toEqual([]);
  });

  it("says nothing at all when there is no history", () => {
    const r = row({ materialCost: 10 });
    expect(find([entry(r, { materialCost: 10 })], null)).toEqual([]);
  });
});

describe("a decimal point in the wrong place", () => {
  it("names the figure it thinks was meant", () => {
    const r = row({ materialCost: 15, qty: 1 });
    const [f] = find(
      [entry(r, { materialCost: 15 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f.kind).toBe("decimal-slip");
    expect(f.message).toContain("$150.00");
    expect(f.message).toContain("10× low");
  });

  it("catches a hundredfold slip too", () => {
    const r = row({ materialCost: 1.5, qty: 1 });
    const [f] = find(
      [entry(r, { materialCost: 1.5 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f.kind).toBe("decimal-slip");
    expect(f.message).toContain("100× low");
  });

  it("catches one in the other direction", () => {
    const r = row({ materialCost: 1500, qty: 1 });
    const [f] = find(
      [entry(r, { materialCost: 1500 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f.kind).toBe("decimal-slip");
    expect(f.message).toContain("10× high");
  });
});

describe("a line total typed into a per-fixture cell", () => {
  /**
   * The most expensive version of the mistake and the easiest to miss: the
   * number is entirely plausible on its own, and only the quantity beside
   * it gives it away.
   */
  it("is named specifically, because the figure looks fine alone", () => {
    const r = row({ qty: 10, materialCost: 1500 });
    const [f] = find(
      [entry(r, { materialCost: 1500 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f.kind).toBe("line-total");
    expect(f.message).toContain("line total");
    expect(f.message).toContain("$150.00 × 10");
    expect(f.suggested).toBe(150);
  });

  it("is not claimed on a line of one, where there is no difference", () => {
    const r = row({ qty: 1, materialCost: 1500 });
    const [f] = find(
      [entry(r, { materialCost: 1500 })],
      suggestion({ materialCost: stats() }),
    );
    expect(f.kind).not.toBe("line-total");
  });
});

describe("one sheet disagreeing with itself", () => {
  it("flags the same fixture priced two ways", () => {
    const a = row({ id: "a", materialCost: 150 });
    const b = row({ id: "b", materialCost: 90 });
    const found = findOutliers(
      [entry(a, { materialCost: 150 }), entry(b, { materialCost: 90 })],
      () => null,
    );
    const within = found.filter((f) => f.kind === "within-sheet");
    expect(within).toHaveLength(1);
    expect(within[0].rowId).toBe("b");
    expect(within[0].message).toContain("$90.00");
    expect(within[0].message).toContain("$150.00");
  });

  it("needs no history, so it works on a brand-new workspace", () => {
    const a = row({ id: "a", materialCost: 150 });
    const b = row({ id: "b", materialCost: 90 });
    expect(
      findOutliers(
        [entry(a, { materialCost: 150 }), entry(b, { materialCost: 90 })],
        () => null,
      ).some((f) => f.kind === "within-sheet"),
    ).toBe(true);
  });

  it("leaves a line alone when a note explains it", () => {
    const a = row({ id: "a", materialCost: 150 });
    const b = row({ id: "b", materialCost: 90, notes: "Owner supplying." });
    expect(
      findOutliers(
        [entry(a, { materialCost: 150 }), entry(b, { materialCost: 90 })],
        () => null,
      ).filter((f) => f.kind === "within-sheet"),
    ).toEqual([]);
  });

  it("says nothing about two genuinely different fixtures", () => {
    const a = row({ id: "a", description: "2x4 Troffer", materialCost: 150 });
    const b = row({ id: "b", description: "Wall pack", materialCost: 90 });
    expect(
      findOutliers(
        [entry(a, { materialCost: 150 }), entry(b, { materialCost: 90 })],
        () => null,
      ).filter((f) => f.kind === "within-sheet"),
    ).toEqual([]);
  });
});

describe("a retrofit that cannot save power", () => {
  it("flags an after wattage above the before", () => {
    const r = row({ wattsBefore: 40, wattsAfter: 96 });
    const [f] = findOutliers([entry(r, {})], () => null);
    expect(f.kind).toBe("impossible-wattage");
    expect(f.message).toContain("40 W before and 96 W after");
    expect(f.message).toContain("swapped");
  });

  it("flags the two being equal, which earns no incentive", () => {
    const r = row({ wattsBefore: 64, wattsAfter: 64 });
    const [f] = findOutliers([entry(r, {})], () => null);
    expect(f.kind).toBe("impossible-wattage");
    expect(f.message).toContain("no load reduction");
  });

  it("leaves a delamp alone", () => {
    // An after of 0 is a real answer: the fixture is being removed.
    const r = row({ wattsBefore: 64, wattsAfter: 0 });
    expect(findOutliers([entry(r, {})], () => null)).toEqual([]);
  });

  it("says nothing when a wattage is simply missing", () => {
    const r = row({ wattsBefore: null, wattsAfter: null });
    expect(findOutliers([entry(r, {})], () => null)).toEqual([]);
  });
});

describe("dismissing a warning", () => {
  const flagged = () => {
    const r = row({ materialCost: 10 });
    const [f] = find(
      [entry(r, { materialCost: 10 })],
      suggestion({ materialCost: stats() }),
    );
    return { r, f };
  };

  it("stays dismissed for that value", () => {
    const { r, f } = flagged();
    const dismissed = {
      ...r,
      dismissedChecks: [dismissalKey(f.field, f.entered)],
    };
    expect(isDismissed(dismissed, f)).toBe(true);
  });

  it("comes back when the figure changes again", () => {
    // A new answer is a new question — the dismissal is against the value,
    // not the cell, which is what stops it silencing the next typo.
    const { r, f } = flagged();
    const dismissed = { ...r, dismissedChecks: [dismissalKey(f.field, 10)] };
    const next: OutlierFinding = { ...f, entered: 12 };
    expect(isDismissed(dismissed, next)).toBe(false);
  });

  it("does not silence a different field on the same row", () => {
    const { r, f } = flagged();
    const dismissed = {
      ...r,
      dismissedChecks: [dismissalKey("laborMinutes", 10)],
    };
    expect(isDismissed(dismissed, f)).toBe(false);
  });

  it("reads a row saved before dismissals existed as nothing dismissed", () => {
    const { r, f } = flagged();
    const legacy = { ...r };
    legacy.dismissedChecks = undefined;
    expect(isDismissed(legacy, f)).toBe(false);
  });
});

describe("ordering", () => {
  it("puts the most expensive mistake first", () => {
    const small = row({ id: "small", qty: 1, materialCost: 10 });
    const big = row({ id: "big", qty: 200, materialCost: 10 });
    const found = find(
      [entry(small, { materialCost: 10 }), entry(big, { materialCost: 10 })],
      suggestion({ materialCost: stats() }),
    );
    expect(found[0].rowId).toBe("big");
  });
});

describe("how many are shown", () => {
  /**
   * The cap lives in the form, which composes the panel, but the ORDER it
   * caps by comes from here — so what matters to assert in this file is
   * that the ordering puts the expensive ones in the first three.
   */
  it("orders so that the three shown are the three worth looking at", () => {
    const rows = [10, 200, 1, 50, 400].map((qty, i) =>
      entry(row({ id: `r${i}`, qty, materialCost: 10 }), { materialCost: 10 }),
    );
    const found = find(rows, suggestion({ materialCost: stats() }));
    const top3 = found.slice(0, 3).map((f) => f.rowId);
    // 400, 200 and 50 fixtures — the three that move the most money.
    expect(top3).toEqual(["r4", "r1", "r3"]);
  });

  it("reports nothing on a sheet where every figure is ordinary", () => {
    const rows = [row({ id: "a" }), row({ id: "b" })].map((r) =>
      entry(r, { materialCost: 150, laborMinutes: 30 }),
    );
    expect(
      find(
        rows,
        suggestion({
          materialCost: stats(),
          laborMinutes: stats({ median: 30, mad: 2 }),
        }),
      ),
    ).toEqual([]);
  });
});
