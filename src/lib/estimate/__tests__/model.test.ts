import { describe, expect, it } from "vitest";
import {
  buildEstimate,
  type EstimateMarkup,
  type EstimateSourceRow,
  lineMaths,
  toEstimateLines,
} from "@/lib/estimate/model";
import {
  type CalcSettings,
  computeQuote,
  isEstimateQuote,
} from "@/lib/pricing";
import { DEFAULT_SUMMARY_OPTIONS } from "@/lib/summaryOptions";
import { buildSummaryFinance } from "@/lib/summaryRows";

const SETTINGS: CalcSettings = {
  materialMarkupPct: 0,
  depositPct: 0.3,
  incentivePerWatt: 0.8,
  energyRatePerKwh: 0.12,
  annualOperatingHours: 4000,
  madeInIllinoisBonusPct: 0.1,
};

const row = (over: Partial<EstimateSourceRow>): EstimateSourceRow => ({
  id: over.id ?? "r",
  description: "Item",
  qty: 1,
  unit: "EA",
  materialCost: 0,
  laborMinutes: 0,
  tab: "electrical",
  ...over,
});

describe("line maths", () => {
  it("blank labour rate shows hours only", () => {
    const m = lineMaths({ qty: 4, matUnit: 10, unitHours: 0.5 }, null);
    expect(m).toMatchObject({
      totalMat: 40,
      totalHrs: 2,
      laborDollars: null,
      lineTotal: 40,
      partial: true,
    });
  });

  it("blank qty leaves every computed cell blank, never $0.00", () => {
    const m = lineMaths({ qty: null, matUnit: 10, unitHours: 0.5 }, 81);
    expect(m).toMatchObject({
      totalMat: null,
      totalHrs: null,
      laborDollars: null,
      lineTotal: null,
    });
  });

  it("decimal LF quantities multiply exactly", () => {
    const m = lineMaths({ qty: 12.5, matUnit: 1.2, unitHours: 0.04 }, 81);
    expect(m).toMatchObject({
      totalMat: 15,
      totalHrs: 0.5,
      laborDollars: 40.5,
      lineTotal: 55.5,
      partial: false,
    });
  });
});

describe("subtotals", () => {
  const rows = [
    row({ id: "a", csi: "26 24 16", materialCost: 100, laborMinutes: 60 }),
    row({ id: "b", csi: "26 24 16", materialCost: 50, laborMinutes: 30 }),
    row({ id: "c", csi: "26 05 19", qty: 100, unit: "LF", materialCost: 1 }),
    row({ id: "d", tab: "fire_alarm", materialCost: 200, laborMinutes: 120 }),
  ];
  const markups: EstimateMarkup[] = [
    {
      id: "m1",
      tab: "electrical",
      kind: "overhead",
      label: "Overhead",
      basis: "subtotal",
      pct: 10,
    },
  ];
  const est = buildEstimate(toEstimateLines(rows, 80), markups);

  it("section subtotals equal the sum of their rows", () => {
    for (const tab of est.tabs)
      for (const div of tab.divisions)
        for (const sec of div.sections) {
          const all = [...sec.lines, ...sec.subgroups.flatMap((g) => g.lines)];
          const sum = all.reduce((s, l) => s + (l.maths.lineTotal ?? 0), 0);
          expect(sec.totals.total).toBeCloseTo(sum, 2);
        }
  });

  it("the same item under two sections is never merged", () => {
    const same = [
      row({ id: "x", description: "Ground rod", csi: "26 05 26" }),
      row({ id: "y", description: "Ground rod", csi: "26 41 00" }),
    ];
    const e = buildEstimate(toEstimateLines(same, 80), []);
    expect(e.tabs[0].lineCount).toBe(2);
  });

  it("grand total is the sum of the tab totals, markups included", () => {
    const electrical = est.tabs.find((t) => t.tab === "electrical");
    expect(electrical?.markupTotal).toBeCloseTo(
      (electrical?.subtotal.total ?? 0) * 0.1,
      2,
    );
    expect(est.grandTotal).toBeCloseTo(
      est.tabs.reduce((s, t) => s + t.total, 0),
      2,
    );
  });
});

describe("an old retrofit project", () => {
  const items = [
    {
      kind: "fixture" as const,
      qty: 10,
      description: "2x4 troffer",
      laborCostPer: "20",
      materialCostPer: "50",
      wattsBefore: 128,
      wattsAfter: 40,
      unitPriceOverride: "99",
    },
  ];

  it("keeps its stored total", () => {
    const q = computeQuote(items, SETTINGS);
    expect(isEstimateQuote(q)).toBe(false);
    expect(q.lineCalcs[0]).toMatchObject({ pricePerFixture: 99 });
    const lines = toEstimateLines(
      [row({ tab: null, qty: 10, legacyLineTotal: 990 })],
      null,
    );
    expect(lines[0]).toMatchObject({ legacy: true, description: "Item" });
    expect(lines[0].maths.lineTotal).toBe(990);
  });

  it("shows no $0.00 placeholders or incentive rows", () => {
    const lines = toEstimateLines(
      [
        row({
          tab: null,
          qty: 3,
          unresolvedRates: "materialCost,laborMinutes",
        }),
      ],
      null,
    );
    expect(lines[0].maths.lineTotal).toBeNull();
    expect(lines[0].maths.totalMat).toBeNull();
    const finance = buildSummaryFinance({
      presentation: {
        options: { ...DEFAULT_SUMMARY_OPTIONS, showIncentive: true },
        labels: {},
        customRows: [],
      },
      isTurnkey: true,
      summary: computeQuote(
        [{ kind: "fixture", qty: 2, laborCostPer: 5, materialCostPer: 5 }],
        SETTINGS,
      ),
      incentivePerWatt: 0.8,
      madeInIllinoisBonusPct: 0.1,
      depositPct: 0.3,
      formatCurrency: (n) => `$${n.toFixed(2)}`,
      formatCredit: (n) => `($${n.toFixed(2)})`,
    });
    expect(finance.rows.some((r) => r.kind === "credit")).toBe(false);
    expect(finance.rows.some((r) => r.value === "$0.00")).toBe(false);
  });

  it("an estimate quote is flagged so watt and kWh blocks are hidden", () => {
    const q = computeQuote(
      [{ kind: "fixture", qty: 2, laborCostPer: 81, tab: "electrical" }],
      SETTINGS,
    );
    expect(isEstimateQuote(q)).toBe(true);
    expect(q.net).toBeCloseTo(162, 2);
  });
});
