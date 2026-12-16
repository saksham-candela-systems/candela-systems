import { describe, expect, it } from "vitest";
import {
  CALCULATED_COLUMN_NOTE,
  defaultSheetColumns,
  isCalculatedColumn,
  type SheetRow,
  standardRoleValues,
} from "@/lib/sheetColumns";
import { FIELD_HELP, ROLE_HELP, columnHelpText } from "@/lib/fieldHelp";

import {
  type CalcLineItem,
  type CalcSettings,
  computeQuote,
  type FixtureCalc,
  withLineCalcs,
} from "@/lib/pricing";
import {
  DEFAULT_SUMMARY_OPTIONS,
  type ProposalPresentation,
} from "@/lib/summaryOptions";
import {
  type FixtureTableView,
  fixtureMoneyColumns,
  fixtureReconcilingColumns,
  fixtureTableFootnote,
  lineTotalBreakdown,
  materialCostHelp,
  materialSellHelp,
  ROUNDING_NOTE,
  roundingShows,
} from "@/lib/lineBreakdown";
import { buildSummaryFinance } from "@/lib/summaryRows";

/**
 * The invariant: what a row shows must add up to the total that row shows.
 *
 * Three shapes of the same defect were live at once —
 *   a fixture row printing labor + material COST + recycling beside a total
 *   that also contained the markup, the misc charge, or a sheet-supplied
 *   price; and the cost lines above the subtotal not summing to it because
 *   `misc` and `unitPriceAdjustment` had no rows.
 * Each was invisible because the renderer chose a subset of the terms and
 * the engine computed the total from all of them.
 *
 * Everything below is driven from `computeQuote` output rather than
 * hand-written numbers: a test that restates the expected figures can only
 * ever prove the test agrees with itself.
 */

const SETTINGS: CalcSettings = {
  materialMarkupPct: "0.1500",
  depositPct: "0.3000",
  incentivePerWatt: "0.8000",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
};

const presentation = (
  over: Partial<ProposalPresentation> = {},
): ProposalPresentation => ({
  options: { ...DEFAULT_SUMMARY_OPTIONS, ...(over.options ?? {}) },
  labels: over.labels ?? {},
  customRows: over.customRows ?? [],
});

const cents = (n: number) => Math.round(n * 100) / 100;

/** Every shape a fixture row can take, including the reported three. */
const CASES: Record<string, CalcLineItem[]> = {
  plain: [
    {
      kind: "fixture",
      qty: 10,
      laborCostPer: "60.00",
      materialCostPer: "80.00",
      recyclingCostPer: "2.00",
    },
  ],
  // Q-00012: the global markup and a misc charge, neither of them printed.
  "global markup and misc": [
    {
      kind: "fixture",
      qty: 100,
      laborCostPer: "60.00",
      materialCostPer: "80.00",
      recyclingCostPer: "2.00",
      miscCostPer: "5.00",
    },
  ],
  // Q-00004: a line-level markup override.
  "line-level markup": [
    {
      kind: "fixture",
      qty: 13,
      laborCostPer: "86.67",
      materialCostPer: "138.52",
      materialMarkupPct: "0.15",
    },
  ],
  // Q-00002: a rewritten pricing formula on the intake sheet.
  "sheet-formula override": [
    {
      kind: "fixture",
      qty: 100,
      laborCostPer: "116.92",
      materialCostPer: "0",
      unitPriceOverride: "127.50",
    },
  ],
  "labor only": [
    {
      kind: "fixture",
      qty: 20,
      laborCostPer: "45.00",
      materialCostPer: "300.00",
      recyclingCostPer: "1.50",
      miscCostPer: "2.00",
    },
  ],
  "zero markup": [
    {
      kind: "fixture",
      qty: 5,
      laborCostPer: "10.00",
      materialCostPer: "20.00",
      materialMarkupPct: "0",
    },
  ],
  // Equipment between two fixtures: the ordering that made the second
  // fixture row print $0.00 when the calc was looked up by filtered index.
  "equipment between fixtures": [
    {
      kind: "fixture",
      qty: 10,
      laborCostPer: "60.00",
      materialCostPer: "80.00",
      miscCostPer: "1.00",
    },
    { kind: "equipment", qty: 1, unitPrice: "1500.00" },
    {
      kind: "fixture",
      qty: 5,
      laborCostPer: "40.00",
      materialCostPer: "20.00",
      recyclingCostPer: "3.00",
    },
  ],
  "everything at once": [
    {
      kind: "fixture",
      qty: 7,
      laborCostPer: "60.00",
      materialCostPer: "80.00",
      recyclingCostPer: "2.00",
      miscCostPer: "5.00",
      materialMarkupPct: "0.25",
    },
    { kind: "equipment", qty: 2, unitPrice: "750.00" },
    {
      kind: "fixture",
      qty: 3,
      laborCostPer: "20.00",
      materialCostPer: "10.00",
      unitPriceOverride: "99.99",
    },
    { kind: "equipment", qty: 1, unitPrice: "-420.00" },
  ],
};

const MODELS = ["turnkey", "labor"] as const;

describe("a fixture row's components produce that row's own total", () => {
  for (const [name, items] of Object.entries(CASES)) {
    for (const model of MODELS) {
      it(`${name} (${model})`, () => {
        const summary = computeQuote(items, SETTINGS, model);
        const fixtures = withLineCalcs(items, summary.lineCalcs).filter(
          (r) => r.item.kind === "fixture",
        );
        expect(fixtures.length).toBeGreaterThan(0);

        for (const { item, calc } of fixtures) {
          expect(calc?.kind).toBe("fixture");
          const c = calc as FixtureCalc;

          // (a) the material figure the table shows IS cost × the markup it
          //     also shows — not the raw cost, which is what used to sit
          //     beside a total that included the markup.
          expect(cents(c.materialCostPer * c.lineMarkupFactor)).toBe(
            cents(c.materialSellPer),
          );

          // (b) the four printed components produce the price per fixture.
          const components =
            c.laborCostPer +
            c.materialSellPer +
            c.recyclingCostPer +
            c.miscCostPer;
          expect(cents(components)).toBe(cents(c.standardPricePerFixture));

          // (c) …which is the price charged, unless a sheet formula replaced
          //     it — and then the row says so rather than quietly differing.
          if (c.hasOverride) {
            expect(cents(c.pricePerFixture)).not.toBe(
              cents(c.standardPricePerFixture),
            );
          } else {
            expect(cents(c.pricePerFixture)).toBe(cents(components));
          }

          // (d) price per fixture × qty is the line total that gets printed.
          expect(cents(c.pricePerFixture * Number(item.qty))).toBe(
            cents(c.lineTotal),
          );
        }

        // A labor-only quote charges no material, so the column is absent
        // rather than showing a figure the total does not contain.
        if (model === "labor") {
          for (const { calc } of fixtures) {
            expect((calc as FixtureCalc).materialSellPer).toBe(0);
          }
        }
      });
    }
  }

  it("pairs each row with its own calc, whatever the item order", () => {
    // The failure this guards: filter first, then index `lineCalcs` by the
    // filtered position, and the fixture after an equipment line picks up
    // the equipment's calc — printing $0.00.
    const items = CASES["equipment between fixtures"];
    const summary = computeQuote(items, SETTINGS);
    const paired = withLineCalcs(items, summary.lineCalcs);
    for (const { item, calc } of paired) {
      expect(calc?.kind).toBe(item.kind);
    }
    const totals = paired
      .filter((r) => r.item.kind === "fixture")
      .map((r) => r.calc?.lineTotal ?? 0);
    expect(totals.every((t) => t > 0)).toBe(true);
  });
});

/**
 * The invariant above holds on the MODEL, and held while the bug was on
 * screen — because the model was never wrong. What was wrong is that the
 * read-only view **rendered a subset**: `isTurnkey && editing` meant the
 * Material sell column existed only while editing, so the document a person
 * checks before sending printed cost beside a total charging sell, short by
 * the markup.
 *
 * So the assertion has to be made against the columns each view actually
 * draws, taken from the shared `fixtureMoneyColumns` rather than restated
 * here. Hiding a column that participates in the total now fails a test.
 */
describe("every view renders a row that adds up", () => {
  const VIEWS: FixtureTableView[] = [
    "read-only",
    "reviewing",
    "editing",
    "pdf",
  ];

  /** The printed value of one money column on one row. */
  const cellOf = (c: FixtureCalc, column: string): number => {
    switch (column) {
      case "laborCostPer":
        return c.laborCostPer;
      case "materialCostPer":
        return c.materialCostPer;
      case "materialSellPer":
        return c.materialSellPer;
      case "recyclingCostPer":
        return c.recyclingCostPer;
      case "miscCostPer":
        return c.miscCostPer;
      default:
        throw new Error(`unknown money column "${column}"`);
    }
  };

  for (const view of VIEWS) {
    for (const [name, items] of Object.entries(CASES)) {
      for (const model of MODELS) {
        it(`${view}: ${name} (${model})`, () => {
          const isTurnkey = model === "turnkey";
          const summary = computeQuote(items, SETTINGS, model);
          const fixtures = withLineCalcs(items, summary.lineCalcs).filter(
            (r) => r.item.kind === "fixture",
          );
          const columns = fixtureReconcilingColumns(view, isTurnkey);

          for (const { item, calc } of fixtures) {
            const c = calc as FixtureCalc;
            const printed = columns.reduce(
              (sum, col) => sum + cellOf(c, col),
              0,
            );
            // A row priced by a rewritten sheet formula is the one case the
            // components legitimately do not produce — and every view
            // flags it with a star and says so in the footnote.
            if (c.hasOverride) continue;
            expect(
              cents(printed),
              `${view}: "${item.description ?? "row"}" prints ${columns.join(
                " + ",
              )} = ${printed}, but its price per fixture is ${c.pricePerFixture}`,
            ).toBe(cents(c.pricePerFixture));
          }
        });
      }
    }
  }

  it("shows a material column on every turnkey view, and none on labor-only", () => {
    for (const view of VIEWS) {
      expect(
        fixtureMoneyColumns(view, true),
        `${view} must print the material figure its line total charges`,
      ).toContain("materialSellPer");
      expect(fixtureMoneyColumns(view, false)).toEqual([
        "laborCostPer",
        "recyclingCostPer",
        "miscCostPer",
      ]);
    }
  });

  /**
   * The specific regression: read-only showing cost and not sell. Stated as
   * its own case so a failure names the bug rather than an arithmetic gap.
   */
  it("never prints material at cost without also printing sell", () => {
    for (const view of VIEWS) {
      const cols = fixtureMoneyColumns(view, true);
      if (cols.includes("materialCostPer")) {
        expect(cols, `${view} prints cost without sell`).toContain(
          "materialSellPer",
        );
      }
    }
  });

  it("shows cost beside sell only where a cost is being entered or reviewed", () => {
    expect(fixtureMoneyColumns("editing", true)).toContain("materialCostPer");
    expect(fixtureMoneyColumns("reviewing", true)).toContain("materialCostPer");
    expect(fixtureMoneyColumns("read-only", true)).not.toContain(
      "materialCostPer",
    );
    expect(fixtureMoneyColumns("pdf", true)).not.toContain("materialCostPer");
  });

  /**
   * The screen and the PDF print the same sentence under the same table.
   * They were written separately — the PDF in print, the screen in a hover —
   * which is how one came to explain a table the other was not showing.
   */
  it("gives the read-only screen and the PDF the same footnote", () => {
    const args = { isTurnkey: true, hasOverrides: false, anyRounds: false };
    expect(fixtureTableFootnote({ view: "read-only", ...args })).toBe(
      fixtureTableFootnote({ view: "pdf", ...args }),
    );
    expect(fixtureTableFootnote({ view: "read-only", ...args })).toContain(
      "Material is shown at sell price (cost × markup).",
    );
  });

  it("says something different where both columns are on the page", () => {
    const args = { isTurnkey: true, hasOverrides: false, anyRounds: false };
    const editing = fixtureTableFootnote({ view: "editing", ...args });
    expect(editing).toContain("material sell is cost × markup");
    expect(editing).not.toBe(fixtureTableFootnote({ view: "pdf", ...args }));
  });

  it("never claims a material column on a labor-only quote", () => {
    for (const view of VIEWS) {
      expect(
        fixtureTableFootnote({
          view,
          isTurnkey: false,
          hasOverrides: false,
          anyRounds: false,
        }),
      ).not.toContain("Material");
    }
  });
});

describe("the finance rows produce the subtotal they sit above", () => {
  const rowsFor = (items: CalcLineItem[], model: "turnkey" | "labor") => {
    const summary = computeQuote(items, SETTINGS, model);
    const block = buildSummaryFinance({
      presentation: presentation(),
      isTurnkey: model === "turnkey",
      summary,
      incentivePerWatt: Number(SETTINGS.incentivePerWatt),
      madeInIllinoisBonusPct: Number(SETTINGS.madeInIllinoisBonusPct),
      depositPct: Number(SETTINGS.depositPct),
      formatCurrency: (n) => `$${n.toFixed(2)}`,
      formatCredit: (n) => `(${n.toFixed(2)})`,
    });
    return { summary, block };
  };

  for (const [name, items] of Object.entries(CASES)) {
    for (const model of MODELS) {
      it(`${name} (${model})`, () => {
        const { summary, block } = rowsFor(items, model);
        const amountOf = (key: string) =>
          block.rows.find((r) => r.key === key)?.amount ?? 0;

        // The block starts at the subtotal: no Materials/Labor/Equipment rows.
        const keys = block.rows.map((r) => r.key);
        expect(keys).not.toContain("showMaterials");
        expect(keys).not.toContain("showLabor");
        expect(keys).not.toContain("showEquipmentRecycling");
        expect(cents(amountOf("showSubtotal"))).toBe(cents(summary.subtotal));

        // And the credits carry it down to the net.
        const credits = block.rows
          .filter((r) => r.kind === "credit")
          .reduce((sum, r) => sum + (r.amount ?? 0), 0);
        expect(cents(summary.subtotal - credits)).toBe(cents(summary.net));
        expect(cents(amountOf("net"))).toBe(cents(summary.net));
      });
    }
  }

  it("shows a row for every non-zero component of the subtotal", () => {
    const { summary, block } = rowsFor(CASES["everything at once"], "turnkey");
    const shown = new Set(block.rows.map((r) => r.key));
    // These two are what the reported quotes were missing.
    expect(summary.misc).toBeGreaterThan(0);
    expect(summary.unitPriceAdjustment).not.toBe(0);
    expect(shown.has("showMisc")).toBe(true);
    expect(shown.has("showSheetAdjustment")).toBe(true);
  });

  it("leaves both rows out when there is nothing in them", () => {
    const { summary, block } = rowsFor(CASES.plain, "turnkey");
    expect(summary.misc).toBe(0);
    expect(summary.unitPriceAdjustment).toBe(0);
    const keys = block.rows.map((r) => r.key);
    expect(keys).not.toContain("showMisc");
    expect(keys).not.toContain("showSheetAdjustment");
  });

  it("keeps a negative sheet adjustment visible", () => {
    // A rewritten formula can price a line BELOW the standard calculation,
    // and `> 0` would have hidden the row that explains the difference.
    const under: CalcLineItem[] = [
      {
        kind: "fixture",
        qty: 4,
        laborCostPer: "50.00",
        materialCostPer: "100.00",
        unitPriceOverride: "120.00",
      },
    ];
    const { summary, block } = rowsFor(under, "turnkey");
    expect(summary.unitPriceAdjustment).toBeLessThan(0);
    const row = block.rows.find((r) => r.key === "showSheetAdjustment");
    expect(row).toBeDefined();
    expect(cents(row?.amount ?? 0)).toBe(cents(summary.unitPriceAdjustment));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The breakdown a reader is shown under a Line Total
// ─────────────────────────────────────────────────────────────────────────────

describe("the Line Total breakdown", () => {
  const calcFor = (
    items: CalcLineItem[],
    model: "turnkey" | "labor" = "turnkey",
  ) => {
    const summary = computeQuote(items, SETTINGS, model);
    return summary.lineCalcs[0] as FixtureCalc;
  };

  it("lists the terms that produce the price, and the price × qty", () => {
    const items = CASES["global markup and misc"];
    const calc = calcFor(items);
    const text = lineTotalBreakdown(calc, Number(items[0].qty));
    // Every term the price is made of, including the two that used to be
    // missing from the table entirely.
    expect(text).toContain("Labor          $60.00");
    expect(text).toContain("Material sell  $92.00   ($80.00 × 1.15)");
    expect(text).toContain("Recycling      $2.00");
    expect(text).toContain("Misc           $5.00");
    expect(text).toContain("Price/fixture  $159.00   × 100 = $15,900.00");
    // …and they do add up, which is the point.
    expect(60 + 92 + 2 + 5).toBe(calc.pricePerFixture);
  });

  it("says a sheet formula priced the row, and what the standard sum was", () => {
    const items = CASES["sheet-formula override"];
    const calc = calcFor(items);
    const text = lineTotalBreakdown(calc, Number(items[0].qty));
    expect(text).toContain("Priced by a formula on the costing sheet");
    expect(text).toContain("$127.50 per fixture");
    expect(text).toContain("standard calculation: $116.92");
    // It must NOT list terms that don't produce the printed price.
    expect(text).not.toContain("Price/fixture");
  });

  it("admits when the printed figures are rounded", () => {
    // $138.52 × 1.15 = $159.298 shown as $159.30 — three cents over 13.
    const items = CASES["line-level markup"];
    const calc = calcFor(items);
    expect(roundingShows(calc, 13)).toBe(true);
    expect(lineTotalBreakdown(calc, 13)).toContain(ROUNDING_NOTE);
  });

  it("stays quiet when they are exact", () => {
    const items = CASES["global markup and misc"];
    const calc = calcFor(items);
    expect(roundingShows(calc, 100)).toBe(false);
    expect(lineTotalBreakdown(calc, 100)).not.toContain(ROUNDING_NOTE);
  });

  it("names the markup the quote actually used", () => {
    const rows = withLineCalcs(
      CASES["everything at once"],
      computeQuote(CASES["everything at once"], SETTINGS).lineCalcs,
    ).filter((r) => r.item.kind === "fixture");
    // Two different markups on this quote (a 0.25 line and a global 0.15).
    expect(materialSellHelp(rows)).toContain("run from ×1.15 to ×1.25");
    const single = withLineCalcs(
      CASES.plain,
      computeQuote(CASES.plain, SETTINGS).lineCalcs,
    );
    expect(materialSellHelp(single)).toContain("Material cost × 1.15");
  });

  /**
   * The quote prints material at COST, while the Line Total charges it at
   * cost × markup — so the row is short by the markup and the heading has to
   * say so. Silence here is the "$60.00 + $80.00 + $2.00 = $159.00" bug.
   */
  it("warns that the cost column does not add up to the Line Total", () => {
    const rows = withLineCalcs(
      CASES.plain,
      computeQuote(CASES.plain, SETTINGS).lineCalcs,
    );
    const help = materialCostHelp(rows);
    expect(help).toContain("before markup");
    expect(help).toContain("× 1.15 on this quote");
    expect(help).toContain("comes up short by the markup");
  });

  it("names the range when lines carry different markups", () => {
    const rows = withLineCalcs(
      CASES["everything at once"],
      computeQuote(CASES["everything at once"], SETTINGS).lineCalcs,
    ).filter((r) => r.item.kind === "fixture");
    expect(materialCostHelp(rows)).toContain("runs from 1.15 to 1.25");
  });

  it("still explains itself when there is no fixture row to read", () => {
    const help = materialCostHelp([]);
    expect(help).toContain("before markup");
    expect(help).toContain("comes up short by the markup");
    expect(help).not.toContain("NaN");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// One breakdown, two surfaces
//
// The quote's Line Total and the costing sheet's Unit Price explain the same
// arithmetic. They now go through `lineTotalBreakdown`, so the sheet cannot
// tell an estimator one story and the quote another — which is exactly how the
// incentive caption came to describe half of the figure beside it.
// ─────────────────────────────────────────────────────────────────────────────

describe("the sheet and the quote explain a unit price identically", () => {
  /** The sheet's view of a row, in the shape the shared helper takes. */
  const fromSheet = (row: SheetRow, formula?: string) => {
    const ctx = {
      laborRate: 100,
      isLaborOnly: false,
      incentivesEnabled: false,
    };
    const std = standardRoleValues(row, ctx);
    return {
      laborCostPer: std.laborCost,
      materialCostPer: std.materialCost,
      lineMarkupFactor: 1 + Number(row.markupPct) / 100,
      materialSellPer: std.materialSell,
      recyclingCostPer: std.recyclingCost,
      miscCostPer: std.miscCost,
      pricePerFixture: std.unitPrice,
      standardPricePerFixture: std.unitPrice,
      hasOverride: false,
      lineTotal: std.subtotal,
      ...(formula ? { formulaExpression: formula } : {}),
    };
  };

  const sheetRow: SheetRow = {
    id: "r1",
    description: "2x4 3-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W",
    qty: 100,
    wattsBefore: 96,
    wattsAfter: 40,
    laborMinutes: 36,
    materialCost: 80,
    markupPct: 15,
    miscCost: 5,
    recyclingCost: 2,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
  };

  it("produces the same text for the same numbers", () => {
    // Q-00012's row, priced both ways: 36 min at $100/hr is the $60 labour the
    // quote carries, and the rest matches term for term.
    const viaQuote = computeQuote(
      [
        {
          kind: "fixture",
          qty: 100,
          laborCostPer: "60.00",
          materialCostPer: "80.00",
          recyclingCostPer: "2.00",
          miscCostPer: "5.00",
        },
      ],
      SETTINGS,
      "turnkey",
    ).lineCalcs[0];
    if (viaQuote.kind !== "fixture") throw new Error("expected fixture");

    expect(lineTotalBreakdown(fromSheet(sheetRow), 100)).toBe(
      lineTotalBreakdown(viaQuote, 100),
    );
  });

  it("states the price, the terms and the multiplication", () => {
    const text = lineTotalBreakdown(fromSheet(sheetRow), 100);
    expect(text).toContain("$92.00   ($80.00 × 1.15)");
    expect(text).toContain("$159.00");
    expect(text).toContain("× 100 = $15,900.00");
  });

  it("names a rewritten formula instead of printing a sum it didn't produce", () => {
    // The sheet's Unit Price is editable arithmetic — NOT a unitPriceOverride.
    // Printing "labour + material + recycling + misc" beside a figure that
    // formula never produced would be the original defect in a new place.
    const parts = fromSheet(sheetRow, "unit_price * 1.1");
    const text = lineTotalBreakdown(
      { ...parts, pricePerFixture: 174.9, lineTotal: 17490 },
      100,
    );
    expect(text).toContain("Priced by this column's own formula");
    expect(text).toContain("unit_price * 1.1");
    expect(text).toContain("standard calculation: $159.00");
  });

  it("gives the ordinary breakdown when a formula matches the standard sum", () => {
    // A seeded formula IS the standard arithmetic, so the presence of a
    // formula alone must not switch the wording.
    const text = lineTotalBreakdown(
      fromSheet(
        sheetRow,
        "labor_cost + material_sell + recycling_cost + misc_cost",
      ),
      100,
    );
    expect(text).not.toContain("own formula");
    expect(text).toContain("Price/fixture");
  });
});

describe("a calculated column says it cannot be typed into", () => {
  it("leads with that, for every calculated role", () => {
    for (const col of defaultSheetColumns()) {
      const help = columnHelpText(col);
      if (isCalculatedColumn(col)) {
        expect(help.startsWith(CALCULATED_COLUMN_NOTE)).toBe(true);
      } else {
        expect(help).not.toContain(CALCULATED_COLUMN_NOTE);
      }
    }
  });

  it("says it for a user-made formula column too", () => {
    expect(
      columnHelpText({
        key: "c1",
        label: "Waste",
        type: "formula",
        formula: "qty * 2",
        format: "number",
      }),
    ).toContain(CALCULATED_COLUMN_NOTE);
  });
});

describe("the incentive columns state where the money comes off", () => {
  it("says the subtotal, not the unit price", () => {
    for (const text of [
      ROLE_HELP.incentivePerFixture,
      FIELD_HELP.incentivePerWatt,
    ]) {
      expect(text).toContain("subtotal");
      expect(text.toLowerCase()).toContain("net = subtotal");
    }
  });

  it("says the per-fixture rebate does not touch the line total", () => {
    expect(ROLE_HELP.incentivePerFixture).toContain("line total");
    expect(ROLE_HELP.incentivePerFixture).toContain("labor-only");
  });

  it("no longer points at the field that does nothing", () => {
    // It used to say "on top of any job-wide incentive amount" — a field that
    // is disabled precisely because no calculation reads it.
    expect(ROLE_HELP.incentivePerFixture).not.toContain("job-wide");
  });
});
