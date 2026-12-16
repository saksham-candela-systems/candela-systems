import { describe, it, expect } from "vitest";
import {
  DEFAULT_SUMMARY_OPTIONS,
  parseProposalPresentation,
  parseSummaryOptions,
  type ProposalPresentation,
} from "@/lib/summaryOptions";
import {
  buildEnergyStats,
  buildSummaryFinance,
  buildSummaryInfo,
  buildSummaryScope,
  describeIncentiveRows,
  type SummaryFinanceRow,
  type SummaryFinanceSummary,
} from "@/lib/summaryRows";
import { roundHalfUp } from "@/lib/round";
import {
  type CalcLineItem,
  type CalcSettings,
  computeQuote,
} from "@/lib/pricing";

const presentation = (
  over: Partial<ProposalPresentation> = {},
): ProposalPresentation => ({
  options: { ...DEFAULT_SUMMARY_OPTIONS, ...(over.options ?? {}) },
  labels: over.labels ?? {},
  customRows: over.customRows ?? [],
});

const money = (n: number) => `$${n.toFixed(2)}`;
const credit = (n: number) => `(${money(n)})`;
const cents = (n: number) => Math.round(n * 100) / 100;

const RATES = {
  incentivePerWatt: 0.8,
  madeInIllinoisBonusPct: 0.1,
  depositPct: 0.3,
};

// 180 of the 200 incentive is watt-based, 20 is per-fixture — so the rows
// below exercise the split rather than collapsing back into one figure.
const SUMMARY: SummaryFinanceSummary = {
  materials: 1000,
  labor: 500,
  equipmentAndRecycling: 250,
  subtotal: 1750,
  misc: 0,
  unitPriceAdjustment: 0,
  wattIncentive: 180,
  manualIncentive: 20,
  manualIncentiveRates: [{ rate: 2, qty: 10 }],
  incentive: 200,
  bonus: 18,
  // No sales tax on this fixture, so the pre-tax investment and the total
  // are the same figure — exactly the shape of every quote that existed
  // before the rate did.
  preTaxNet: 1532,
  salesTaxPct: 0,
  salesTax: 0,
  net: 1532,
  deposit: 459.6,
  wattsReduced: 225,
  fixtureLineCount: 1,
  linesMissingWattage: 0,
  allWattageMissing: false,
};

const finance = (
  p: ProposalPresentation,
  isTurnkey = true,
  summary: SummaryFinanceSummary = SUMMARY,
) =>
  buildSummaryFinance({
    presentation: p,
    isTurnkey,
    summary,
    ...RATES,
    formatCurrency: money,
    formatCredit: credit,
  });

const labels = (
  p: ProposalPresentation,
  isTurnkey = true,
  summary: SummaryFinanceSummary = SUMMARY,
) => finance(p, isTurnkey, summary).rows.map((r) => r.label);

describe("buildSummaryFinance", () => {
  it("prints the full breakdown by default", () => {
    expect(labels(presentation())).toEqual([
      "Subtotal",
      "ComEd Incentive",
      "Per-fixture Incentive",
      "Made-in-IL Bonus",
      "Net Project Investment",
      "Deposit",
    ]);
  });

  it("states each incentive row's own arithmetic beneath it", () => {
    const rows = finance(presentation()).rows;
    const note = (key: string) => rows.find((r) => r.key === key)?.note;
    expect(note("showIncentive")).toBe("225 W reduced × $0.80/W");
    expect(note("showManualIncentive")).toBe("$2.00 × 10 fixtures");
    expect(note("showBonus")).toBe("10% of the ComEd Incentive");
    // The percentage moved out of the label into a caption that names the
    // figure it is a percentage of.
    expect(note("showDeposit")).toBe("30% of Net Project Investment");
  });

  it("suppresses an incentive row with nothing in it", () => {
    const rows = labels(presentation(), true, {
      ...SUMMARY,
      manualIncentive: 0,
      manualIncentiveRates: [],
      incentive: 180,
    });
    expect(rows).toContain("ComEd Incentive");
    expect(rows).not.toContain("Per-fixture Incentive");
  });

  it("collapses the split when the estimator switches the row off", () => {
    const rows = labels(
      presentation({
        options: {
          ...DEFAULT_SUMMARY_OPTIONS,
          showManualIncentive: false,
        },
      }),
    );
    expect(rows).toContain("ComEd Incentive");
    expect(rows).not.toContain("Per-fixture Incentive");
  });

  it("takes the quote's own wording for the per-fixture row", () => {
    const rows = finance(
      presentation({
        labels: { showManualIncentive: "Utility per-lamp rebate" },
      }),
    ).rows;
    expect(rows.map((r) => r.label)).toContain("Utility per-lamp rebate");
    // The bonus caption names the utility row as this quote prints it, so a
    // rename can't leave it pointing at a row the reader can't find.
    expect(rows.find((r) => r.key === "showBonus")?.note).toBe(
      "10% of the ComEd Incentive",
    );
  });

  it("hides the rows the meeting asked about, keeping the total", () => {
    const rows = labels(
      presentation({
        options: {
          ...DEFAULT_SUMMARY_OPTIONS,
          showEquipmentRecycling: false,
          showDeposit: false,
        },
      }),
    );
    expect(rows).not.toContain("Equipment & Recycling");
    expect(rows.some((l) => l.startsWith("Deposit"))).toBe(false);
    expect(rows).toContain("Net Project Investment");
  });

  it("reads as a plain Total once every cost line is hidden", () => {
    const block = finance(
      presentation({
        options: {
          ...DEFAULT_SUMMARY_OPTIONS,
          showMaterials: false,
          showLabor: false,
          showEquipmentRecycling: false,
          showSubtotal: false,
          showIncentive: false,
          showManualIncentive: false,
          showBonus: false,
          showDeposit: false,
        },
      }),
    );
    expect(block.rows.map((r) => r.label)).toEqual(["Total"]);
    expect(block.visibleBreakdownRows).toBe(0);
  });

  it("never prints materials or a watt-based incentive on a labor-only quote", () => {
    const rows = labels(presentation(), false);
    expect(rows).not.toContain("Materials");
    expect(rows).not.toContain("ComEd Incentive");
    expect(rows).not.toContain("Made-in-IL Bonus");
    expect(rows).toContain("Subtotal");
  });

  it("still prints a per-fixture rebate on a labor-only quote", () => {
    // `computeQuote` does not zero this one for labor-only, so `net` deducts
    // it — a hidden row would leave the summary not adding up.
    const rows = labels(presentation(), false);
    expect(rows).toContain("Per-fixture Incentive");
  });

  it("uses the quote's own wording for a renamed row", () => {
    const rows = labels(
      presentation({
        labels: { showDeposit: "Down payment", net: "Total due" },
      }),
    );
    expect(rows).toContain("Down payment");
    expect(rows).toContain("Total due");
  });

  it("places one-off rows either side of the total, exactly as typed", () => {
    const block = finance(
      presentation({
        customRows: [
          {
            id: "a",
            label: "Permit fee",
            value: "$450",
            position: "before_total",
          },
          {
            id: "b",
            label: "Payment terms",
            value: "Net 30",
            position: "after_total",
          },
        ],
      }),
    );
    const order = block.rows.map((r) => r.label);
    expect(order.indexOf("Permit fee")).toBeLessThan(
      order.indexOf("Net Project Investment"),
    );
    expect(order.indexOf("Payment terms")).toBeGreaterThan(
      order.indexOf("Net Project Investment"),
    );
    expect(block.rows.find((r) => r.label === "Payment terms")?.value).toBe(
      "Net 30",
    );
  });

  it("leaves the total alone when a one-off row is added", () => {
    const before = finance(presentation());
    const after = finance(
      presentation({
        customRows: [
          {
            id: "a",
            label: "Permit fee",
            value: "$450",
            position: "before_total",
          },
        ],
      }),
    );
    const netOf = (b: ReturnType<typeof finance>) =>
      b.rows.find((r) => r.kind === "net")?.value;
    expect(netOf(after)).toBe(netOf(before));
    expect(netOf(after)).toBe(money(SUMMARY.net));
  });

  it("still calls the figure 'Net' when only a custom row sits above it", () => {
    const block = finance(
      presentation({
        options: {
          ...DEFAULT_SUMMARY_OPTIONS,
          showMaterials: false,
          showLabor: false,
          showEquipmentRecycling: false,
          showSubtotal: false,
          showIncentive: false,
          showManualIncentive: false,
          showBonus: false,
          showDeposit: false,
        },
        customRows: [
          {
            id: "a",
            label: "Permit fee",
            value: "$450",
            position: "before_total",
          },
        ],
      }),
    );
    expect(block.rows.map((r) => r.label)).toEqual([
      "Permit fee",
      "Net Project Investment",
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A caption must state the arithmetic of the figure it sits under
//
// These read the caption as printed and evaluate it, rather than comparing it
// against a parallel structure — the failure being guarded against is a
// sentence that describes something other than the number beside it, and only
// the printed text can show that.
// ─────────────────────────────────────────────────────────────────────────────

/** Every number in a caption, in order: "$44.80 × 100" → [44.8, 100]. */
const numbersIn = (note: string): number[] =>
  (note.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) =>
    Number(n.replace(/,/g, "")),
  );

/**
 * What a caption's own numbers come to.
 *
 * "A × B" and "A × B + C × D" multiply and sum. "N% of <something>" needs
 * the figure it is a percentage OF, which the caption names but does not
 * print, so the caller supplies it.
 */
const evaluateNote = (note: string, percentOf?: number): number => {
  if (/^\s*[\d.]+% of /.test(note)) {
    const [pct] = numbersIn(note);
    return (pct / 100) * (percentOf ?? Number.NaN);
  }
  return note
    .split(" + ")
    .reduce(
      (sum, term) =>
        sum + numbersIn(term).reduce((product, n) => product * n, 1),
      0,
    );
};

/** The Q-00012 line: 100 fixtures, 56 W each, $44.80 rebate each, $521 each. */
const Q12_LINE: CalcLineItem = {
  kind: "fixture",
  qty: 100,
  laborCostPer: "200.00",
  materialCostPer: "321.00",
  wattsBefore: 96,
  wattsAfter: 40,
  incentivePerFixture: "44.80",
};

const Q12_SETTINGS: CalcSettings = {
  materialMarkupPct: "0",
  depositPct: "0.3000",
  incentivePerWatt: "0.8600",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
};

const q12Rows = (
  items: CalcLineItem[] = [Q12_LINE],
  model: "turnkey" | "labor" = "turnkey",
  p: ProposalPresentation = presentation(),
): SummaryFinanceRow[] =>
  buildSummaryFinance({
    presentation: p,
    isTurnkey: model === "turnkey",
    summary: computeQuote(items, Q12_SETTINGS, model),
    incentivePerWatt: Number(Q12_SETTINGS.incentivePerWatt),
    madeInIllinoisBonusPct: Number(Q12_SETTINGS.madeInIllinoisBonusPct),
    depositPct: Number(Q12_SETTINGS.depositPct),
    formatCurrency: money,
    formatCredit: credit,
  }).rows;

describe("a row's caption and its figure", () => {
  it("evaluates to that row's own value, for every captioned row", () => {
    const rows = q12Rows();
    const amountOf = (key: string) =>
      rows.find((r) => r.key === key)?.amount ?? Number.NaN;
    // Only the two percentage captions name a figure without printing it.
    const percentOf: Record<string, number> = {
      showBonus: amountOf("showIncentive"),
      showDeposit: amountOf("net"),
    };

    const captioned = rows.filter((r) => r.note);
    expect(captioned.map((r) => r.key)).toEqual([
      "showIncentive",
      "showManualIncentive",
      "showBonus",
      "showDeposit",
    ]);
    for (const row of captioned) {
      expect(
        cents(evaluateNote(row.note ?? "", percentOf[row.key])),
        `${row.label}: "${row.note}" does not come to ${row.value}`,
      ).toBe(cents(row.amount ?? Number.NaN));
    }
  });

  it("splits the incentive into two rows that sum to the quote's own total", () => {
    const summary = computeQuote([Q12_LINE], Q12_SETTINGS);
    const rows = q12Rows();
    const amountOf = (key: string) =>
      rows.find((r) => r.key === key)?.amount ?? 0;

    expect(cents(amountOf("showIncentive"))).toBe(4816);
    expect(cents(amountOf("showManualIncentive"))).toBe(4480);
    expect(
      cents(amountOf("showIncentive") + amountOf("showManualIncentive")),
    ).toBe(cents(summary.incentive));
    // The figures the report quoted, unmoved.
    expect(cents(summary.incentive)).toBe(9296);
    expect(cents(summary.bonus)).toBe(481.6);
    expect(cents(summary.net)).toBe(42322.4);
  });

  it("prints the numbers the arithmetic actually used", () => {
    expect(
      q12Rows()
        .filter((r) => r.note)
        .map((r) => r.note),
    ).toEqual([
      // Watts, not kW: "5.6 kW × $0.86/W" reads as $4.82 to anyone checking.
      "5,600 W reduced × $0.86/W",
      "$44.80 × 100 fixtures",
      "10% of the ComEd Incentive",
      "30% of Net Project Investment",
    ]);
  });

  it("shows only the utility row when nothing is entered per fixture", () => {
    const rows = q12Rows([{ ...Q12_LINE, incentivePerFixture: null }]);
    expect(rows.filter((r) => r.kind === "credit").map((r) => r.label)).toEqual(
      ["ComEd Incentive", "Made-in-IL Bonus"],
    );
  });

  it("shows only the manual row on a labor-only job with no wattage", () => {
    // The watt rebate and the bonus are both zero here, so both rows are
    // suppressed — but `net` still deducts the per-fixture rebate, so that
    // row has to appear even though the job is labor-only.
    const rows = q12Rows(
      [{ ...Q12_LINE, wattsBefore: null, wattsAfter: null }],
      "labor",
    );
    expect(rows.filter((r) => r.kind === "credit").map((r) => r.label)).toEqual(
      ["Per-fixture Incentive"],
    );
    const summary = computeQuote(
      [{ ...Q12_LINE, wattsBefore: null, wattsAfter: null }],
      Q12_SETTINGS,
      "labor",
    );
    expect(summary.wattIncentive).toBe(0);
    expect(summary.bonus).toBe(0);
    expect(cents(summary.manualIncentive)).toBe(4480);
  });

  it("states one product per distinct per-fixture rate", () => {
    const rows = q12Rows([
      Q12_LINE,
      { ...Q12_LINE, qty: 40, incentivePerFixture: "30.00" },
    ]);
    const row = rows.find((r) => r.key === "showManualIncentive");
    expect(row?.note).toBe("$44.80 × 100 fixtures + $30.00 × 40 fixtures");
    expect(cents(evaluateNote(row?.note ?? ""))).toBe(cents(row?.amount ?? 0));
  });

  it("counts only the fixtures that actually earn a rebate", () => {
    const rows = q12Rows([
      Q12_LINE,
      { ...Q12_LINE, qty: 900, incentivePerFixture: null },
    ]);
    expect(rows.find((r) => r.key === "showManualIncentive")?.note).toBe(
      "$44.80 × 100 fixtures",
    );
  });

  it("gives the footnote the same sums as the rows above it", () => {
    expect(describeIncentiveRows(q12Rows(), money)).toEqual([
      {
        label: "ComEd Incentive",
        note: "5,600 W reduced × $0.86/W",
        value: "$4816.00",
      },
      {
        label: "Per-fixture Incentive",
        note: "$44.80 × 100 fixtures",
        value: "$4480.00",
      },
      {
        label: "Made-in-IL Bonus",
        note: "10% of the ComEd Incentive",
        value: "$481.60",
      },
    ]);
  });

  it("reads a quote saved before the key existed as showing the row", () => {
    // `parseSummaryOptions` defaults anything missing to visible, which is
    // the safe direction for a document a customer reads — assert it rather
    // than assume it.
    const storedBeforeTheSplit = JSON.stringify({
      version: 2,
      options: { showIncentive: true, showBonus: false },
      labels: {},
      customRows: [],
    });
    expect(parseSummaryOptions(storedBeforeTheSplit).showManualIncentive).toBe(
      true,
    );

    const p = parseProposalPresentation(storedBeforeTheSplit);
    expect(p.options.showManualIncentive).toBe(true);
    // …and the row really does print for that quote.
    const labels = q12Rows([Q12_LINE], "turnkey", p).map((r) => r.label);
    expect(labels).toContain("Per-fixture Incentive");
    expect(labels).not.toContain("Made-in-IL Bonus");
  });
});

describe("buildSummaryInfo", () => {
  const base = {
    customer: "Lavin Family Pavilion",
    contactPerson: "Dana Reyes",
    contactEmail: "dana@example.com",
    siteAddress: "160 E Pearson St, Chicago, IL",
    buildingType: "Office",
    utilityCompany: null,
    scope: null,
  };

  it("always prints the customer and never invents a utility", () => {
    const info = buildSummaryInfo({ presentation: presentation(), ...base });
    expect(info.fields[0]).toMatchObject({ label: "Customer" });
    expect(info.fields.find((f) => f.label === "Utility")?.value).toBe("—");
  });

  it("omits the scope line entirely when there is no scope", () => {
    expect(
      buildSummaryInfo({ presentation: presentation(), ...base }).scope,
    ).toBeNull();
    expect(
      buildSummaryInfo({
        presentation: presentation(),
        ...base,
        scope: "3rd floor relamp",
      })?.scope?.value,
    ).toBe("3rd floor relamp");
  });

  it("drops the fields that are switched off", () => {
    const info = buildSummaryInfo({
      presentation: presentation({
        options: {
          ...DEFAULT_SUMMARY_OPTIONS,
          showEmail: false,
          showBuildingType: false,
        },
      }),
      ...base,
    });
    expect(info.fields.map((f) => f.label)).toEqual([
      "Customer",
      "Contact",
      "Site",
      "Utility",
    ]);
  });
});

describe("buildSummaryScope", () => {
  const base = {
    narrative: "Candela Systems proposes…",
    fixtureCount: "1,141",
    loadReduction: "27.5 kW",
    projectModel: "turnkey",
  };

  it("shows all three figures by default", () => {
    expect(
      buildSummaryScope({ presentation: presentation(), ...base }).stats.map(
        (s) => s.label,
      ),
    ).toEqual(["Fixture count", "Load reduction", "Project model"]);
  });

  it("drops load reduction when the job isn't sold on energy savings", () => {
    const block = buildSummaryScope({
      presentation: presentation({
        options: { ...DEFAULT_SUMMARY_OPTIONS, showLoadReduction: false },
      }),
      ...base,
    });
    expect(block.stats.map((s) => s.label)).not.toContain("Load reduction");
  });

  it("reads the project model the same way on screen and in the PDF", () => {
    expect(
      buildSummaryScope({ presentation: presentation(), ...base }).stats[2]
        .value,
    ).toBe("Turnkey");
    expect(
      buildSummaryScope({
        presentation: presentation(),
        ...base,
        projectModel: "labor",
      }).stats[2].value,
    ).toBe("Labor-only");
  });

  it("keeps the narrative out when the scope description is hidden", () => {
    expect(
      buildSummaryScope({
        presentation: presentation({
          options: { ...DEFAULT_SUMMARY_OPTIONS, showScopeOfWork: false },
        }),
        ...base,
      }).narrative,
    ).toBeNull();
  });

  it("carries the missing-wattage caveat on the load reduction", () => {
    const stat = buildSummaryScope({
      presentation: presentation(),
      ...base,
      loadReductionNote: "wattage missing on 12 of 40 lines",
    }).stats.find((s) => s.key === "showLoadReduction");
    expect(stat?.note).toBe("wattage missing on 12 of 40 lines");
  });

  it("attaches no note when every line has its wattage", () => {
    const stat = buildSummaryScope({
      presentation: presentation(),
      ...base,
      loadReductionNote: null,
    }).stats.find((s) => s.key === "showLoadReduction");
    expect(stat?.note).toBeUndefined();
  });

  it("hides the caveat with the row it belongs to", () => {
    // The visibility toggles still decide whether the figure appears at all —
    // a note about a figure nobody is being shown is just confusing.
    const block = buildSummaryScope({
      presentation: presentation({
        options: { ...DEFAULT_SUMMARY_OPTIONS, showLoadReduction: false },
      }),
      ...base,
      loadReductionNote: "wattage missing on 12 of 40 lines",
    });
    expect(block.stats.some((s) => s.note)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The energy cards
// ---------------------------------------------------------------------------

/**
 * Reported as: the quote displays 4.8 kW and computes its annual kWh from
 * 4.85. Two faults in one card — `toFixed(1)` rounds 4.85 DOWN, because the
 * binary value is 4.8499…, and the sentence underneath was then built from a
 * figure the reader could not see.
 *
 * Both are the same rule as the finance rows: a caption has to evaluate to
 * the figure it sits under, in the numbers it prints.
 */
const energyStats = (
  watts: number,
  over: Partial<Parameters<typeof buildEnergyStats>[0]> = {},
) =>
  buildEnergyStats({
    summary: {
      wattsReduced: watts,
      totalWattsBefore: watts * 2,
      // Deliberately the UNROUNDED engine figures, as the real caller passes
      // them — the card is responsible for printing a consistent chain.
      kwhPerYear: (watts / 1000) * 5160,
      billSavingsPerYear: (watts / 1000) * 5160 * 0.239,
      simplePaybackYears: 3.25,
      fixtureLineCount: 5,
      linesMissingWattage: 0,
      allWattageMissing: false,
    },
    energyRatePerKwh: 0.239,
    annualOperatingHours: 5160,
    formatCurrency: money,
    ...over,
  });

const statBy = (stats: ReturnType<typeof buildEnergyStats>, key: string) => {
  const found = stats.find((s) => s.key === key);
  if (!found) throw new Error(`no energy stat "${key}"`);
  return found;
};

describe("the energy cards", () => {
  it("rounds half-up, so 4,850 W is not printed as 4.8 kW", () => {
    // The exact figure from the report. `(4850 / 1000).toFixed(1)` is "4.8".
    expect(statBy(energyStats(4850), "loadReduced").value).toBe("4.85 kW");
    expect(statBy(energyStats(4851), "loadReduced").value).toBe("4.85 kW");
    expect(statBy(energyStats(5600), "loadReduced").value).toBe("5.60 kW");
  });

  /**
   * Compared AT THE PRINTED PRECISION, which is the only honest comparison
   * to make: "2.46 kW × 5,160 hrs/yr" comes to 12,693.6, and the card above
   * it shows whole kWh. Requiring exact equality would fail a card that is
   * telling the truth; requiring none would pass the bug this is here for.
   */
  it("evaluates each caption to the figure it sits under", () => {
    const shownDp = (printed: string) => (printed.split(".")[1] ?? "").length;
    for (const watts of [4850, 5600, 13800, 2455, 37, 999, 1, 123456]) {
      const stats = energyStats(watts);
      for (const key of ["energySaved", "billSavings"] as const) {
        const stat = statBy(stats, key);
        const shown = numbersIn(stat.value)[0];
        const dp = shownDp(stat.value);
        expect(
          roundHalfUp(evaluateNote(stat.note), dp),
          `${watts} W — ${stat.label}: "${stat.note}" does not come to ${stat.value}`,
        ).toBe(shown);
      }
    }
  });

  it("carries the kW it printed into the kWh sentence", () => {
    const stats = energyStats(4850);
    expect(statBy(stats, "energySaved").note).toBe("4.85 kW × 5,160 hrs/yr");
    // 4.85 × 5,160 = 25,026, which is what the card above must say.
    expect(statBy(stats, "energySaved").value).toBe("25,026 kWh");
  });

  it("says nothing measurable when no line carries a wattage", () => {
    const stats = energyStats(0, {
      summary: {
        wattsReduced: 0,
        totalWattsBefore: 0,
        kwhPerYear: 0,
        billSavingsPerYear: 0,
        simplePaybackYears: null,
        fixtureLineCount: 3,
        linesMissingWattage: 3,
        allWattageMissing: true,
      },
    });
    expect(statBy(stats, "loadReduced").value).toBe("—");
    expect(statBy(stats, "energySaved").value).toBe("—");
    expect(statBy(stats, "billSavings").value).toBe("—");
  });

  it("marks a rate the project set for itself", () => {
    const stats = energyStats(4850, {
      rates: {
        annualOperatingHours: "project",
        energyRatePerKwh: "project",
        incentivePerWatt: "workspace",
        anyOverridden: true,
      },
    });
    expect(statBy(stats, "energySaved").note).toContain("(this project)");
    expect(statBy(stats, "billSavings").note).toContain("(this project)");
  });
});
