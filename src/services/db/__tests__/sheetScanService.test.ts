import { describe, expect, it } from "vitest";
import {
  fixtureColumnsFor,
  laborMinutesFor,
} from "@/services/db/sheetScanService";

describe("laborMinutesFor", () => {
  it("uses a time the document actually stated", () => {
    // Stated wins even when a labor cost is also present and disagrees.
    expect(laborMinutesFor(30, 100, 92)).toEqual({
      minutes: 30,
      derived: false,
    });
  });

  it("rounds a fractional stated time", () => {
    expect(laborMinutesFor(22.4, 0, 92)).toEqual({
      minutes: 22,
      derived: false,
    });
  });

  it("derives minutes from the labor cost at the project's own rate", () => {
    // $50 at $100/hr is half an hour.
    expect(laborMinutesFor(null, 50, 100)).toEqual({
      minutes: 30,
      derived: true,
    });
  });

  it("marks a derived figure as derived, so the review step can say so", () => {
    expect(laborMinutesFor(null, 38, 92).derived).toBe(true);
  });

  it("rounds a derived figure to whole minutes", () => {
    // 38 / 92 * 60 = 24.78
    expect(laborMinutesFor(null, 38, 92).minutes).toBe(25);
  });

  it("gives zero rather than dividing by a missing rate", () => {
    expect(laborMinutesFor(null, 50, 0)).toEqual({
      minutes: 0,
      derived: false,
    });
  });

  it("gives zero when the page states neither a time nor a cost", () => {
    expect(laborMinutesFor(null, 0, 92)).toEqual({
      minutes: 0,
      derived: false,
    });
  });

  it("ignores a nonsense stated time and falls back to the cost", () => {
    expect(laborMinutesFor(0, 50, 100)).toEqual({ minutes: 30, derived: true });
    expect(laborMinutesFor(-5, 50, 100)).toEqual({
      minutes: 30,
      derived: true,
    });
  });

  it("agrees with the derivation used when reopening an old project", () => {
    // `reconstructSnapshot` computes minutes the same way; a scanned line and a
    // rebuilt line must not disagree about the same numbers.
    const rate = 92;
    const cost = 46;
    const reconstructed = Math.round((cost / rate) * 60);
    expect(laborMinutesFor(null, cost, rate).minutes).toBe(reconstructed);
  });
});

describe("fixtureColumnsFor", () => {
  it("keeps the existing fixture and the new product in their own columns", () => {
    expect(
      fixtureColumnsFor({
        description: "2x4 3-Lamp Fluorescent Troffer, 96 W",
        existingLamp: "F32T8",
        ledRetrofit: "2x4 LED Troffer 40 W 3500 K",
      }),
    ).toEqual({
      existing: "2x4 3-Lamp Fluorescent Troffer, 96 W",
      retrofit: "2x4 LED Troffer 40 W 3500 K",
      lampNote: "Existing lamp: F32T8",
    });
  });

  it("recovers the existing fixture when the model described the retrofit twice", () => {
    // Observed live: the model wrote the NEW product into `description` and put
    // the real existing fixture in `existingLamp`. Read literally, BOTH sheet
    // columns then said "LED Troffer" and the existing fixture was lost.
    expect(
      fixtureColumnsFor({
        description:
          "2x4 LED Troffer 40W 3500K (replacing 3-lamp T8 fluorescent)",
        existingLamp: "2x4 Fluorescent Troffer 3-lamp T8",
        ledRetrofit: "2x4 LED Troffer 40W 3500K",
      }),
    ).toEqual({
      existing: "2x4 Fluorescent Troffer 3-lamp T8",
      retrofit: "2x4 LED Troffer 40W 3500K",
      lampNote: "",
    });
  });

  it("ignores case when spotting a restated retrofit", () => {
    expect(
      fixtureColumnsFor({
        description: "led wall pack 40w (replacing 175W MH)",
        existingLamp: "Wall Pack 175W MH",
        ledRetrofit: "LED Wall Pack 40W",
      }).existing,
    ).toBe("Wall Pack 175W MH");
  });

  it("falls back to the lamp detail when there is no description", () => {
    expect(
      fixtureColumnsFor({
        description: "",
        existingLamp: "26 W CFL Downlight",
        ledRetrofit: "LED Downlight 15 W",
      }),
    ).toEqual({
      existing: "26 W CFL Downlight",
      retrofit: "LED Downlight 15 W",
      lampNote: "",
    });
  });

  it("keeps a description that merely mentions the retrofit later on", () => {
    // Only a description that STARTS with the retrofit is a restatement; one
    // that names the existing fixture first is the real thing.
    expect(
      fixtureColumnsFor({
        description: "400W Metal Halide High Bay, to become LED High Bay 150W",
        existingLamp: "",
        ledRetrofit: "LED High Bay 150W",
      }).existing,
    ).toBe("400W Metal Halide High Bay, to become LED High Bay 150W");
  });

  it("handles missing and null fields without throwing", () => {
    expect(fixtureColumnsFor({})).toEqual({
      existing: "",
      retrofit: "",
      lampNote: "",
    });
    expect(
      fixtureColumnsFor({
        description: null,
        existingLamp: null,
        ledRetrofit: null,
      }),
    ).toEqual({ existing: "", retrofit: "", lampNote: "" });
  });

  it("trims surrounding whitespace", () => {
    expect(
      fixtureColumnsFor({
        description: "  2x4 Troffer  ",
        ledRetrofit: "  LED Troffer  ",
      }),
    ).toEqual({
      existing: "2x4 Troffer",
      retrofit: "LED Troffer",
      lampNote: "",
    });
  });
});
