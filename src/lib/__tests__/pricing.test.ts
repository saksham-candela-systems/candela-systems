import { describe, it, expect } from "vitest";
import { computeQuote, wattageCoverage, withWattageCoverage } from "../pricing";
import type { CalcLineItem, CalcSettings } from "../pricing";

// ---------------------------------------------------------------------------
// Shared test settings (match the app's DB defaults)
// ---------------------------------------------------------------------------
const SETTINGS: CalcSettings = {
  materialMarkupPct: "0.1500", // 15 %
  depositPct: "0.3000", // 30 %
  incentivePerWatt: "0.8000", // $0.80 / W
  energyRatePerKwh: "0.12300", // $0.123 / kWh
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000", // 10 %
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Markup factor
// ---------------------------------------------------------------------------
describe("markupFactor", () => {
  it("is 1 + materialMarkupPct", () => {
    const { markupFactor } = computeQuote([], SETTINGS);
    expect(markupFactor).toBe(1.15);
  });

  it("handles zero markup", () => {
    const { markupFactor } = computeQuote([], {
      ...SETTINGS,
      materialMarkupPct: "0",
    });
    expect(markupFactor).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Fixture rows
// ---------------------------------------------------------------------------
describe("fixture row", () => {
  const fixture: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    materialCostPer: "100.00", // raw cost
    laborCostPer: "45.00",
    recyclingCostPer: "3.50",
    wattsBefore: 96,
    wattsAfter: 40,
  };

  it("computes materialSellPer = material × markupFactor", () => {
    const { lineCalcs } = computeQuote([fixture], SETTINGS);
    const calc = lineCalcs[0];
    expect(calc.kind).toBe("fixture");
    if (calc.kind === "fixture") {
      // 100 × 1.15 = 115
      expect(round2(calc.materialSellPer)).toBe(115);
    }
  });

  it("computes pricePerFixture = labor + materialSell + recycling", () => {
    const { lineCalcs } = computeQuote([fixture], SETTINGS);
    const calc = lineCalcs[0];
    if (calc.kind === "fixture") {
      // 45 + 115 + 3.50 = 163.50
      expect(round2(calc.pricePerFixture)).toBe(163.5);
    }
  });

  it("computes lineTotal = pricePerFixture × qty", () => {
    const { lineCalcs } = computeQuote([fixture], SETTINGS);
    const calc = lineCalcs[0];
    if (calc.kind === "fixture") {
      // 163.50 × 10 = 1635
      expect(round2(calc.lineTotal)).toBe(1635);
    }
  });

  it("accumulates materials as marked-up material sell", () => {
    const { materials } = computeQuote([fixture], SETTINGS);
    // 115 × 10 = 1150
    expect(round2(materials)).toBe(1150);
  });

  it("accumulates materialCost as raw cost (no markup)", () => {
    const { materialCost } = computeQuote([fixture], SETTINGS);
    // 100 × 10 = 1000
    expect(round2(materialCost)).toBe(1000);
  });

  it("accumulates labor correctly", () => {
    const { labor } = computeQuote([fixture], SETTINGS);
    // 45 × 10 = 450
    expect(round2(labor)).toBe(450);
  });

  it("accumulates recycling correctly", () => {
    const { recycling } = computeQuote([fixture], SETTINGS);
    // 3.50 × 10 = 35
    expect(round2(recycling)).toBe(35);
  });

  it("accumulates wattage correctly", () => {
    const { totalWattsBefore, totalWattsAfter, wattsReduced } = computeQuote(
      [fixture],
      SETTINGS,
    );
    expect(totalWattsBefore).toBe(960); // 96 × 10
    expect(totalWattsAfter).toBe(400); // 40 × 10
    expect(wattsReduced).toBe(560);
  });
});

// ---------------------------------------------------------------------------
// Equipment rows
// ---------------------------------------------------------------------------
describe("equipment row", () => {
  const equip: CalcLineItem = {
    kind: "equipment",
    qty: 3,
    unitPrice: "250.00",
  };

  it("computes lineTotal = unitPrice × qty", () => {
    const { lineCalcs } = computeQuote([equip], SETTINGS);
    const calc = lineCalcs[0];
    expect(calc.kind).toBe("equipment");
    if (calc.kind === "equipment") {
      expect(round2(calc.lineTotal)).toBe(750);
    }
  });

  it("adds equipment total to equipmentAndRecycling", () => {
    const { equipment, equipmentAndRecycling } = computeQuote(
      [equip],
      SETTINGS,
    );
    expect(round2(equipment)).toBe(750);
    expect(round2(equipmentAndRecycling)).toBe(750);
  });

  it("does not affect materials or labor", () => {
    const { materials, labor } = computeQuote([equip], SETTINGS);
    expect(materials).toBe(0);
    expect(labor).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Incentive & bonus (turnkey)
// ---------------------------------------------------------------------------
describe("incentive and bonus (turnkey)", () => {
  const fixture: CalcLineItem = {
    kind: "fixture",
    qty: 100,
    materialCostPer: "100",
    laborCostPer: "38",
    recyclingCostPer: "3",
    wattsBefore: 96,
    wattsAfter: 40,
  };

  it("computes incentive = wattsReduced × incentivePerWatt", () => {
    const { incentive, wattsReduced } = computeQuote([fixture], SETTINGS);
    // wattsReduced = (96-40)*100 = 5600
    expect(wattsReduced).toBe(5600);
    // incentive = 5600 * 0.80 = 4480
    expect(round2(incentive)).toBe(4480);
  });

  it("computes bonus = incentive × madeInIllinoisBonusPct", () => {
    const { bonus } = computeQuote([fixture], SETTINGS);
    // 4480 * 0.10 = 448
    expect(round2(bonus)).toBe(448);
  });

  it("net = subtotal - incentive - bonus", () => {
    const { net, subtotal, incentive, bonus } = computeQuote(
      [fixture],
      SETTINGS,
    );
    expect(round2(net)).toBe(round2(subtotal - incentive - bonus));
  });
});

// ---------------------------------------------------------------------------
// Null / zero edge cases
// ---------------------------------------------------------------------------
describe("null field handling", () => {
  it("treats null fields as 0", () => {
    const item: CalcLineItem = {
      kind: "fixture",
      qty: 2,
      materialCostPer: null,
      laborCostPer: null,
      recyclingCostPer: null,
    };
    const { lineCalcs } = computeQuote([item], SETTINGS);
    expect(lineCalcs[0].lineTotal).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Model field on QuoteSummary
// ---------------------------------------------------------------------------
describe("summary.model", () => {
  it("defaults to 'turnkey' when model is omitted", () => {
    const { model } = computeQuote([], SETTINGS);
    expect(model).toBe("turnkey");
  });

  it("echoes 'turnkey' when passed explicitly", () => {
    const { model } = computeQuote([], SETTINGS, "turnkey");
    expect(model).toBe("turnkey");
  });

  it("echoes 'labor' when passed", () => {
    const { model } = computeQuote([], SETTINGS, "labor");
    expect(model).toBe("labor");
  });
});

// ---------------------------------------------------------------------------
// Labor-only model
// The ESCO supplies all materials; Candela bills labor + equipment only.
// ---------------------------------------------------------------------------
describe("labor-only model", () => {
  const LABOR_FIXTURE: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    materialCostPer: "100.00", // stored in DB but must be ignored
    laborCostPer: "38.00",
    recyclingCostPer: "3.00",
    wattsBefore: 96,
    wattsAfter: 40,
  };

  it("zeroes out materials in labor-only mode", () => {
    const { materials, materialCost } = computeQuote(
      [LABOR_FIXTURE],
      SETTINGS,
      "labor",
    );
    expect(materials).toBe(0);
    expect(materialCost).toBe(0);
  });

  it("zeroes out incentive in labor-only mode", () => {
    const { incentive, bonus } = computeQuote(
      [LABOR_FIXTURE],
      SETTINGS,
      "labor",
    );
    expect(incentive).toBe(0);
    expect(bonus).toBe(0);
  });

  it("still bills labor and recycling", () => {
    const { labor, recycling } = computeQuote(
      [LABOR_FIXTURE],
      SETTINGS,
      "labor",
    );
    expect(round2(labor)).toBe(380); // 38 × 10
    expect(round2(recycling)).toBe(30); // 3 × 10
  });

  it("net = labor + recycling for labor-only (no materials or incentives)", () => {
    const { net, labor, recycling } = computeQuote(
      [LABOR_FIXTURE],
      SETTINGS,
      "labor",
    );
    expect(round2(net)).toBe(round2(labor + recycling));
  });
});

// ---------------------------------------------------------------------------
// Energy savings
// ---------------------------------------------------------------------------
describe("energy savings", () => {
  const fixture: CalcLineItem = {
    kind: "fixture",
    qty: 100,
    materialCostPer: "100",
    laborCostPer: "38",
    recyclingCostPer: "3",
    wattsBefore: 96,
    wattsAfter: 40,
  };

  it("computes kwhPerYear = (wattsReduced/1000) × annualOperatingHours", () => {
    const { kwhPerYear, wattsReduced } = computeQuote([fixture], SETTINGS);
    // 5600W → 5.6kW → 5.6 × 4160 = 23296
    expect(round2(kwhPerYear)).toBe(round2((wattsReduced / 1000) * 4160));
  });

  it("computes billSavingsPerYear = kwhPerYear × energyRate", () => {
    const { kwhPerYear, billSavingsPerYear } = computeQuote(
      [fixture],
      SETTINGS,
    );
    expect(round2(billSavingsPerYear)).toBe(round2(kwhPerYear * 0.123));
  });

  it("simplePaybackYears = net / billSavingsPerYear", () => {
    const { net, billSavingsPerYear, simplePaybackYears } = computeQuote(
      [fixture],
      SETTINGS,
    );
    expect(simplePaybackYears).not.toBeNull();
    if (simplePaybackYears !== null) {
      expect(round2(simplePaybackYears)).toBe(round2(net / billSavingsPerYear));
    }
  });
});

// ---------------------------------------------------------------------------
// Material markup (NOT margin on the sale price)
// ---------------------------------------------------------------------------
describe("material markup", () => {
  const fixture: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    materialCostPer: "100",
    laborCostPer: "38",
    recyclingCostPer: "3",
    wattsBefore: 0,
    wattsAfter: 0,
  };

  it("margin = materials - materialCost", () => {
    const { margin, materials, materialCost } = computeQuote(
      [fixture],
      SETTINGS,
    );
    expect(round2(margin)).toBe(round2(materials - materialCost));
  });

  it("markupPct = margin / materialCost", () => {
    const { markupPct, margin, materialCost } = computeQuote(
      [fixture],
      SETTINGS,
    );
    expect(markupPct).not.toBeNull();
    if (markupPct !== null) {
      expect(round2(markupPct)).toBe(round2(margin / materialCost));
    }
  });

  /**
   * The worked example that pins WHICH figure this is.
   *
   * It was printed as "MARGIN %" while being divided by cost, so a quote
   * showing 15.0% had a material margin of 13.0%. The number is the markup
   * — the same quantity as the markup setting, the one the project's target
   * is compared against, and the one the analyser tells people to change —
   * so the label moved to match it. If this ever has to become margin on
   * the sale price, it is `margin / materials`, every stored
   * `margin_target_pct` means something stricter, and this test is the
   * thing that should fail first.
   */
  it("is markup on cost: $8,000 of material sold for $9,200 is 15%, not 13%", () => {
    const { materials, materialCost, margin, markupPct } = computeQuote(
      [{ kind: "fixture", qty: 100, materialCostPer: "80" }],
      SETTINGS,
    );
    expect(round2(materialCost)).toBe(8000);
    expect(round2(materials)).toBe(9200);
    expect(round2(margin)).toBe(1200);

    // Markup: what you added, over what it cost.
    expect(round2((markupPct ?? 0) * 100)).toBe(15);
    // Margin on the sale price is the other figure, and it is NOT this one.
    expect(round2((margin / materials) * 100)).toBe(13.04);

    // It is exactly the configured markup rate, which is why comparing the
    // project's target against it — and telling people to raise that rate
    // to close the gap — is coherent.
    expect(round2(markupPct ?? 0)).toBe(
      round2(Number(SETTINGS.materialMarkupPct)),
    );
  });

  it("reports the realised markup when a line overrides the rate", () => {
    // Two lines, 15% and 25%, weighted by cost — so it is not simply the
    // setting echoed back.
    const { markupPct } = computeQuote(
      [
        { kind: "fixture", qty: 1, materialCostPer: "100" },
        {
          kind: "fixture",
          qty: 1,
          materialCostPer: "100",
          materialMarkupPct: "0.25",
        },
      ],
      SETTINGS,
    );
    expect(round2((markupPct ?? 0) * 100)).toBe(20);
  });

  it("is null when there is no material to mark up", () => {
    const { markupPct } = computeQuote(
      [{ kind: "fixture", qty: 5, laborCostPer: "50" }],
      SETTINGS,
    );
    expect(markupPct).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Misc/fixture — used to be charged on each line but missing from the subtotal
// ---------------------------------------------------------------------------
describe("misc cost per fixture", () => {
  const withMisc: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    laborCostPer: "50",
    materialCostPer: "40",
    recyclingCostPer: "0",
    miscCostPer: "5",
  };

  it("is included in the price per fixture", () => {
    const { lineCalcs } = computeQuote([withMisc], SETTINGS);
    const calc = lineCalcs[0];
    expect(calc.kind).toBe("fixture");
    if (calc.kind === "fixture") {
      // 50 labor + (40 × 1.15) material sell + 5 misc
      expect(round2(calc.pricePerFixture)).toBe(101);
      expect(round2(calc.lineTotal)).toBe(1010);
    }
  });

  it("is reported on its own", () => {
    const { misc } = computeQuote([withMisc], SETTINGS);
    expect(round2(misc)).toBe(50);
  });

  it("is included in the subtotal", () => {
    const { subtotal } = computeQuote([withMisc], SETTINGS);
    expect(round2(subtotal)).toBe(1010);
  });

  it("keeps the subtotal equal to the sum of the line totals", () => {
    const items: CalcLineItem[] = [
      withMisc,
      {
        kind: "fixture",
        qty: 4,
        laborCostPer: "20",
        materialCostPer: "10",
        miscCostPer: "2.5",
      },
      { kind: "equipment", qty: 1, unitPrice: "1500" },
    ];
    const { subtotal, lineCalcs } = computeQuote(items, SETTINGS);
    const sumOfLines = lineCalcs.reduce((s, c) => s + c.lineTotal, 0);
    expect(round2(subtotal)).toBe(round2(sumOfLines));
  });
});

// ---------------------------------------------------------------------------
// Sheet-supplied price per fixture (customised intake formula)
// ---------------------------------------------------------------------------
describe("unit price override", () => {
  const base: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    laborCostPer: "50",
    materialCostPer: "40",
    recyclingCostPer: "0",
    miscCostPer: "5",
  };

  it("replaces the standard price when supplied", () => {
    const { lineCalcs, subtotal } = computeQuote(
      [{ ...base, unitPriceOverride: "111" }],
      SETTINGS,
    );
    const calc = lineCalcs[0];
    if (calc.kind === "fixture") {
      expect(round2(calc.pricePerFixture)).toBe(111);
      expect(round2(calc.lineTotal)).toBe(1110);
    }
    expect(round2(subtotal)).toBe(1110);
  });

  it("reports the difference from the standard price", () => {
    const { unitPriceAdjustment } = computeQuote(
      [{ ...base, unitPriceOverride: "111" }],
      SETTINGS,
    );
    expect(round2(unitPriceAdjustment)).toBe(100); // (111 - 101) × 10
  });

  it("is ignored when absent, null or blank", () => {
    for (const value of [undefined, null, ""]) {
      const { subtotal } = computeQuote(
        [{ ...base, unitPriceOverride: value }],
        SETTINGS,
      );
      expect(round2(subtotal)).toBe(1010);
    }
  });

  it("still nets off incentives", () => {
    const { net } = computeQuote(
      [{ ...base, unitPriceOverride: "111", incentivePerFixture: "2" }],
      SETTINGS,
    );
    expect(round2(net)).toBe(1090); // 1110 - (2 × 10)
  });

  it("leaves the material margin reporting untouched", () => {
    const { materials, materialCost, margin } = computeQuote(
      [{ ...base, unitPriceOverride: "111" }],
      SETTINGS,
    );
    expect(round2(materials)).toBe(460);
    expect(round2(materialCost)).toBe(400);
    expect(round2(margin)).toBe(60);
  });
});

// ---------------------------------------------------------------------------
// Missing wattage
//
// A fixture line's wattage is optional, and a line without it contributes 0 to
// the reduction — as it always has, so no total moves. What is new is that the
// quote can now count those lines and say so, instead of printing "0.0 kW"
// with the same confidence as a measured figure.
// ---------------------------------------------------------------------------
describe("missing wattage", () => {
  const measured: CalcLineItem = {
    kind: "fixture",
    qty: 40,
    laborCostPer: "0",
    materialCostPer: "0",
    wattsBefore: 64,
    wattsAfter: 29,
  };
  const unmeasured: CalcLineItem = {
    kind: "fixture",
    qty: 10,
    laborCostPer: "0",
    materialCostPer: "0",
    wattsBefore: null,
    wattsAfter: null,
  };

  it("counts a line with either wattage missing", () => {
    const summary = computeQuote(
      [
        measured,
        unmeasured,
        // Half-measured is still unusable: a before with no after says
        // nothing about the reduction.
        { ...measured, wattsAfter: null },
        { ...measured, wattsBefore: null },
        // Absent fields, as an older stored row has them.
        { kind: "fixture", qty: 1 },
      ],
      SETTINGS,
    );
    expect(summary.fixtureLineCount).toBe(5);
    expect(summary.linesMissingWattage).toBe(4);
    expect(summary.allWattageMissing).toBe(false);
  });

  it("does not count a typed 0 as missing — a removed fixture is measured", () => {
    const summary = computeQuote(
      [{ ...measured, wattsBefore: 64, wattsAfter: 0 }],
      SETTINGS,
    );
    expect(summary.linesMissingWattage).toBe(0);
    // And it earns the full reduction: 64 × 40 = 2,560 W.
    expect(summary.wattsReduced).toBe(2560);
  });

  it("ignores equipment rows, which have no wattage to be missing", () => {
    const summary = computeQuote(
      [measured, { kind: "equipment", qty: 1, unitPrice: "500" }],
      SETTINGS,
    );
    expect(summary.fixtureLineCount).toBe(1);
    expect(summary.linesMissingWattage).toBe(0);
  });

  it("flags a quote where no line has any wattage", () => {
    const summary = computeQuote([unmeasured, unmeasured], SETTINGS);
    expect(summary.allWattageMissing).toBe(true);
    expect(summary.wattsReduced).toBe(0);
  });

  it("is not 'all missing' when there are no fixture lines at all", () => {
    // An all-equipment job (holiday lighting, a lift rental) has nothing to
    // report on — it must not read as a quote with absent wattage.
    const summary = computeQuote(
      [{ kind: "equipment", qty: 1, unitPrice: "500" }],
      SETTINGS,
    );
    expect(summary.allWattageMissing).toBe(false);
    expect(wattageCoverage(summary).note).toBeNull();
  });

  it("leaves every total exactly as a missing wattage always left it", () => {
    // The guarantee for existing projects: null contributed 0 before this
    // change and contributes 0 now, so the money is untouched.
    const withNulls = computeQuote([unmeasured], SETTINGS);
    const withoutWattageFields = computeQuote(
      [{ kind: "fixture", qty: 10, laborCostPer: "0", materialCostPer: "0" }],
      SETTINGS,
    );
    expect(withNulls.wattsReduced).toBe(0);
    expect(withNulls.incentive).toBe(0);
    expect(withNulls.bonus).toBe(0);
    expect(withNulls.kwhPerYear).toBe(0);
    expect(withNulls.billSavingsPerYear).toBe(0);
    expect(withNulls.net).toBe(withoutWattageFields.net);
  });

  it("prices the verification case: 64 → 29 W on 40 fixtures", () => {
    const summary = computeQuote([measured], SETTINGS);
    // (64 − 29) × 40 = 1,400 W = 1.4 kW.
    expect(summary.wattsReduced).toBe(1400);
    // …and the watt incentive is 35 W × 40 × $0.80.
    expect(round2(summary.incentive)).toBe(round2(35 * 40 * 0.8));
    expect(round2(summary.bonus)).toBe(round2(35 * 40 * 0.8 * 0.1));
  });
});

// ---------------------------------------------------------------------------
// How the missing wattage is described
// ---------------------------------------------------------------------------
describe("wattageCoverage", () => {
  const coverage = (missing: number, total: number) =>
    wattageCoverage({
      linesMissingWattage: missing,
      fixtureLineCount: total,
      allWattageMissing: total > 0 && missing === total,
    });

  it("says nothing when every line has its wattage", () => {
    expect(coverage(0, 40)).toEqual({
      missing: 0,
      total: 40,
      note: null,
      noneKnown: false,
    });
  });

  it("names how many lines are missing it", () => {
    expect(coverage(12, 40).note).toBe("wattage missing on 12 of 40 lines");
  });

  it("reads correctly for a single-line quote", () => {
    expect(coverage(1, 1).note).toBe("wattage missing on 1 of 1 line");
  });

  it("shows a dash instead of a figure when nothing is known", () => {
    expect(withWattageCoverage("0.0 kW", coverage(40, 40))).toBe(
      "— · wattage missing on 40 of 40 lines",
    );
  });

  it("keeps the figure and adds the caveat when only some lines are missing", () => {
    expect(withWattageCoverage("18.4 kW", coverage(12, 40))).toBe(
      "18.4 kW · wattage missing on 12 of 40 lines",
    );
  });

  it("prints the figure alone when the schedule is complete", () => {
    expect(withWattageCoverage("18.4 kW", coverage(0, 40))).toBe("18.4 kW");
  });
});
