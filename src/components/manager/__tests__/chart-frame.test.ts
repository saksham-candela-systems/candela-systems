/**
 * src/components/manager/__tests__/chart-frame.test.ts
 *
 * The spoken label every Manager View plot carries.
 *
 * This is the only thing a screen reader hears about the chart itself, so
 * the cap, the tail and the handling of rows that decline to name themselves
 * are all load-bearing — and none of them is visible on screen, which is
 * exactly the kind of behaviour that rots without a test.
 */

import { describe, expect, it } from "vitest";
import { buildPlotLabel } from "@/components/manager/chart-frame";

describe("buildPlotLabel", () => {
  it("reads as a sentence", () => {
    expect(
      buildPlotLabel("Open value by estimator", [
        "Scott Bell $21,700",
        "Todd Marks $5,000",
      ]),
    ).toBe("Open value by estimator: Scott Bell $21,700, Todd Marks $5,000.");
  });

  it("names five and counts the rest", () => {
    const rows = ["a 1", "b 2", "c 3", "d 4", "e 5", "f 6", "g 7"];
    expect(buildPlotLabel("T", rows)).toBe(
      "T: a 1, b 2, c 3, d 4, e 5, and 2 others.",
    );
  });

  it("says 'other' for exactly one", () => {
    expect(buildPlotLabel("T", ["a", "b", "c", "d", "e", "f"])).toContain(
      "and 1 other.",
    );
  });

  it("adds no tail when everything fits", () => {
    expect(buildPlotLabel("T", ["a", "b"])).not.toContain("other");
  });

  it("skips rows that decline to name themselves but still counts them", () => {
    // The activity chart returns null for a week in which nothing happened.
    // Without this the label opened with five empty weeks and the weeks that
    // actually had activity fell off the end.
    expect(
      buildPlotLabel("Change-sets per week", [
        null,
        null,
        "Jul 6 1 change-set",
        null,
        "Jul 20 2 change-sets",
      ]),
    ).toBe(
      "Change-sets per week: Jul 6 1 change-set, Jul 20 2 change-sets, and 3 others.",
    );
  });

  it("never implies the chart has fewer bars than it does", () => {
    // Six named plus four unnamed is ten bars: five spoken, five counted.
    const label = buildPlotLabel("T", [
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      null,
      null,
      null,
      null,
    ]);
    expect(label).toContain("and 5 others.");
  });

  it("says so plainly when there is nothing to describe", () => {
    expect(buildPlotLabel("T", [])).toBe("T: no data.");
    expect(buildPlotLabel("T", [null, null])).toBe("T: no data.");
  });

  it("describes what is on screen, not what was queried", () => {
    // Filtering an estimator out must take them out of the label too — the
    // whole reason this is built from the rows on every render.
    const all = ["Scott Bell $21,700", "Todd Marks $5,000"];
    const filtered = all.slice(0, 1);
    expect(buildPlotLabel("Open value by estimator", filtered)).toBe(
      "Open value by estimator: Scott Bell $21,700.",
    );
  });
});
