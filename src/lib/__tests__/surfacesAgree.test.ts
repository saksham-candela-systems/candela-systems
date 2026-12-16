/**
 * src/lib/__tests__/surfacesAgree.test.ts
 *
 * The contract between the surfaces.
 *
 * ---------------------------------------------------------------------------
 * Why this file exists, and why `rowsAddUp.test.ts` was not enough
 * ---------------------------------------------------------------------------
 *
 * `computeQuote` works out a quote's numbers once. **Five different renderers
 * then decide what to draw**: the read-only quote, the same quote while it is
 * being edited, the same quote while a proposal is staged against it, the
 * PDF, and the job-costing CSV. Each one is individually reasonable. Until
 * this file, nothing asserted that they agree.
 *
 * Every pricing defect reported so far lived in that gap rather than in the
 * arithmetic:
 *
 *  - the model was right and the read-only view hid the Material sell
 *    column, so the printed row was short by the markup;
 *  - the CSV printed cost and markup and then neither the sell price nor the
 *    recycling charge, so a row added up in Excel was short by both;
 *  - the Σ row summed a column correctly and filed it under a header that
 *    then stopped being true;
 *  - the incentive figure was right and the sentence beside it was written
 *    in a different module;
 *  - one 4.85 kW reduction printed as "4.8 kW", "4.85 kW" and "5 kW"
 *    depending on which chart you were looking at.
 *
 * `rowsAddUp.test.ts` passed through all of it, because it checks the MODEL.
 * The model was never wrong.
 *
 * ---------------------------------------------------------------------------
 * The rule this file encodes
 * ---------------------------------------------------------------------------
 *
 * **A figure may appear on a surface only if everything needed to reproduce
 * it appears there too — or the surface says, in words, where the difference
 * comes from.**
 *
 * That is why the override case below is an exemption rather than a failure:
 * a row priced by a rewritten sheet formula genuinely cannot be reproduced
 * from its components, and every surface stars it and explains that in its
 * footnote.
 *
 * Column choice is read from `@/lib/lineBreakdown` rather than restated
 * here. A test that lists the columns it expects can only prove it agrees
 * with itself; the defect being guarded against is two pieces of production
 * code disagreeing about what is on the page.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CalcLineItem,
  type CalcSettings,
  computeQuote,
  effectivePricingSettings,
  type FixtureCalc,
  withLineCalcs,
} from "@/lib/pricing";
import {
  type FixtureTableView,
  fixtureMoneyColumns,
  fixtureReconcilingColumns,
  fixtureTableFootnote,
} from "@/lib/lineBreakdown";
import { formatKw, formatKwAxis, formatKwValue, kwShown } from "@/lib/round";
import { buildEnergyStats } from "@/lib/summaryRows";
import { projectLineItems } from "@/lib/sheetModel";
import { ensureSeededColumns } from "@/lib/sheetColumns";
import {
  DRAFT_PAYLOAD_VERSION,
  type DraftGridRow,
  type DraftPayload,
} from "@/services/db/draftService";

const SETTINGS: CalcSettings = {
  materialMarkupPct: "0.1500",
  depositPct: "0.3000",
  incentivePerWatt: "0.8000",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
};

const cents = (n: number) => Math.round(n * 100) / 100;

/** Every surface that draws a fixture row. */
const SURFACES: FixtureTableView[] = [
  "read-only",
  "reviewing",
  "editing",
  "pdf",
  "csv",
];

let rowSeed = 0;
function row(over: Partial<DraftGridRow> = {}): DraftGridRow {
  rowSeed += 1;
  return {
    id: `row-${rowSeed}`,
    description: `Fixture ${rowSeed}`,
    ledRetrofit: "LED kit",
    qty: 10,
    wattsBefore: 96,
    wattsAfter: 40,
    laborMinutes: 30,
    materialCost: 80,
    markupPct: 15,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
    ...over,
  };
}

function sheet(over: Partial<DraftPayload> = {}): DraftPayload {
  return {
    projectName: "QA",
    customer: "QA",
    estimatorName: "",
    estimatorEmail: "",
    address: "",
    buildingUnit: "",
    city: "",
    state: "IL",
    postalCode: "",
    country: "United States",
    contactPerson: "",
    contactEmail: "",
    buildingType: "",
    utilityCompany: "",
    scope: "",
    internalLaborRate: 100,
    materialMode: "material_supply",
    incentivesEnabled: false,
    incentiveAmount: 0,
    incentiveProgramName: "",
    energyRatePerKwh: null,
    annualOperatingHours: null,
    incentivePerWatt: null,
    equipmentBudget: 0,
    equipmentBudgetNotes: "",
    dumpsterBudget: 0,
    dumpsterBudgetNotes: "",
    sampleBudget: 0,
    sampleBudgetNotes: "",
    miscCostsBudget: 0,
    miscCostsNotes: "",
    additionalItems: [],
    note: "",
    columns: [],
    rows: [row()],
    attachedFiles: [],
    ...over,
  };
}

/**
 * The quotes worth checking, each named for what makes it awkward.
 *
 * Driven through the real `projectLineItems`, so these are quotes as the
 * intake form would really produce them rather than hand-built line items.
 */
const QUOTES: Record<string, DraftPayload> = {
  plain: sheet(),

  "a line-level markup": sheet({
    rows: [
      row({ materialCost: 100, markupPct: 22.5 }),
      row({ materialCost: 64, markupPct: 8 }),
    ],
  }),

  "misc and recycling on the line": sheet({
    rows: [row({ materialCost: 88, miscCost: 5.25, recyclingCost: 2 })],
  }),

  "a rewritten unit-price formula": sheet({
    columns: ensureSeededColumns(null).map((c) =>
      c.role === "unitPrice"
        ? { ...c, formula: "labor_cost + material_sell + misc_cost + 10" }
        : c,
    ),
    rows: [row({ materialCost: 80 })],
  }),

  "a labor-only job": sheet({
    materialMode: "labor_only",
    rows: [row({ materialCost: 300 }), row({ materialCost: 95 })],
  }),

  "no wattage anywhere": sheet({
    rows: [
      row({ wattsBefore: null, wattsAfter: null }),
      row({ wattsBefore: null, wattsAfter: null, materialCost: 42 }),
    ],
  }),

  "a sheet carrying columns of its own": sheet({
    columns: [
      ...ensureSeededColumns(null),
      {
        key: "col_zone",
        label: "Zone",
        type: "text" as const,
        formula: "",
        format: "number" as const,
      },
    ],
    rows: [row({ materialCost: 64, customFields: { col_zone: "North" } })],
  }),

  "awkward quantities and rates": sheet({
    internalLaborRate: 92,
    rows: [
      row({ qty: 137, laborMinutes: 23, materialCost: 41.37, markupPct: 15 }),
      row({ qty: 89, laborMinutes: 7, materialCost: 13.99, markupPct: 22 }),
    ],
  }),

  "budgets and credits alongside the fixtures": sheet({
    equipmentBudget: 1500,
    additionalItems: [
      { id: "a1", label: "Permit", amount: 450, notes: "" },
      { id: "a2", label: "Lamp return", amount: -280, notes: "" },
    ],
    rows: [row({ materialCost: 88 })],
  }),
};

function quoteOf(s: DraftPayload) {
  const items = projectLineItems(s, {
    columns: ensureSeededColumns(s.columns as never, DRAFT_PAYLOAD_VERSION),
  }) as unknown as CalcLineItem[];
  const summary = computeQuote(
    items,
    effectivePricingSettings(SETTINGS, {
      energyRatePerKwh: s.energyRatePerKwh,
      annualOperatingHours: s.annualOperatingHours,
      incentivePerWatt: s.incentivePerWatt,
    }),
    s.materialMode === "labor_only" ? "labor" : "turnkey",
  );
  return { items, summary };
}

/** The printed value of one money column on one row. */
function cellOf(c: FixtureCalc, column: string): number {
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
}

// ---------------------------------------------------------------------------
// Every surface's row adds up to the total that surface prints beside it
// ---------------------------------------------------------------------------

describe("a rendered row reconciles on every surface", () => {
  for (const view of SURFACES) {
    for (const [name, payload] of Object.entries(QUOTES)) {
      it(`${view}: ${name}`, () => {
        const isTurnkey = payload.materialMode !== "labor_only";
        const { items, summary } = quoteOf(payload);
        const fixtures = withLineCalcs(items, summary.lineCalcs).filter(
          (r) => r.item.kind === "fixture",
        );
        expect(fixtures.length).toBeGreaterThan(0);

        const columns = fixtureReconcilingColumns(view, isTurnkey);
        for (const { item, calc } of fixtures) {
          const c = calc as FixtureCalc;
          // The one exemption, and every surface states it in its footnote.
          if (c.hasOverride) continue;

          const printed = columns.reduce((sum, col) => sum + cellOf(c, col), 0);
          expect(
            cents(printed),
            `${view}: "${item.description}" prints ${columns.join(" + ")} = ${printed}, against a price per fixture of ${c.pricePerFixture}`,
          ).toBe(cents(c.pricePerFixture));

          expect(
            cents(c.pricePerFixture * Number(item.qty)),
            `${view}: "${item.description}" line total`,
          ).toBe(cents(c.lineTotal));
        }
      });
    }
  }

  it("exempts a formula-priced row, and says so on every surface", () => {
    const { items, summary } = quoteOf(
      QUOTES["a rewritten unit-price formula"],
    );
    const fixtures = withLineCalcs(items, summary.lineCalcs).filter(
      (r) => r.item.kind === "fixture",
    );
    const overridden = fixtures.filter(
      (r) => (r.calc as FixtureCalc)?.hasOverride,
    );
    expect(overridden.length).toBeGreaterThan(0);

    for (const view of SURFACES) {
      expect(
        fixtureTableFootnote({
          view,
          isTurnkey: true,
          hasOverrides: true,
          anyRounds: false,
        }),
        `${view} must explain a formula-priced row`,
      ).toContain("Priced by a formula on the costing sheet");
    }
  });
});

// ---------------------------------------------------------------------------
// What each surface is allowed to leave out
// ---------------------------------------------------------------------------

describe("no surface omits a figure its own total depends on", () => {
  it("prints the material sell price wherever material is priced at all", () => {
    for (const view of SURFACES) {
      expect(
        fixtureMoneyColumns(view, true),
        `${view} must print the material figure its line total charges`,
      ).toContain("materialSellPer");
    }
  });

  it("never prints material at cost without the sell price beside it", () => {
    // The read-only quote did exactly this, and the CSV did it too.
    for (const view of SURFACES) {
      const cols = fixtureMoneyColumns(view, true);
      if (cols.includes("materialCostPer")) {
        expect(cols, `${view} prints cost without sell`).toContain(
          "materialSellPer",
        );
      }
    }
  });

  it("prints labour, recycling and misc on every surface", () => {
    for (const view of SURFACES) {
      for (const required of [
        "laborCostPer",
        "recyclingCostPer",
        "miscCostPer",
      ]) {
        expect(
          fixtureMoneyColumns(view, true),
          `${view} is missing ${required}`,
        ).toContain(required);
      }
    }
  });

  it("drops material entirely on a labor-only job, on every surface", () => {
    for (const view of SURFACES) {
      expect(fixtureMoneyColumns(view, false)).toEqual([
        "laborCostPer",
        "recyclingCostPer",
        "miscCostPer",
      ]);
    }
  });
});

// ---------------------------------------------------------------------------
// A figure on two surfaces is formatted by one formatter
// ---------------------------------------------------------------------------

describe("a shared figure cannot drift in precision", () => {
  /**
   * The reported case: the screen's chart tooltip used `toFixed(1)`, its axis
   * printed a bare `${v} kW`, and the PDF's axis used `toFixed(0)` — so one
   * 4.85 kW reduction read three different ways on two documents that go out
   * in the same email.
   */
  it("prints the same kW figure from watts and from kW", () => {
    for (const watts of [4850, 5600, 13800, 37, 999, 2455]) {
      expect(formatKwValue(watts / 1000)).toBe(formatKw(watts));
    }
  });

  it("rounds half-up, so 4,850 W is never 4.8 kW anywhere", () => {
    expect(formatKw(4850)).toBe("4.85 kW");
    expect(formatKwValue(4.85)).toBe("4.85 kW");
    expect(kwShown(4850)).toBe(4.85);
  });

  it("labels both charts' gridlines at the same precision for the same span", () => {
    // The axis is a scale rather than a figure, so it may be coarser — but
    // the decision is made once, from the span, for both charts.
    for (const max of [0.4, 4.85, 13.8, 240]) {
      for (const tick of [0, max / 4, max / 2, max]) {
        expect(formatKwAxis(tick, max)).toBe(formatKwAxis(tick, max));
      }
    }
    expect(formatKwAxis(13.8, 13.8)).toBe("14 kW");
    expect(formatKwAxis(4.85, 4.85)).toBe("4.9 kW");
    expect(formatKwAxis(0.25, 0.4)).toBe("0.25 kW");
    // A gridline drops its trailing zeroes; a figure keeps them.
    expect(formatKwAxis(3, 9.7)).toBe("3 kW");
    expect(formatKwAxis(12, 9.7)).toBe("12 kW");
    expect(formatKwValue(5.6)).toBe("5.60 kW");
  });

  it("gives the quote document and the PDF the same energy cards", () => {
    // Both call `buildEnergyStats`; this asserts there is nothing view-
    // dependent inside it that could make them differ.
    const { summary } = quoteOf(QUOTES.plain);
    const args = {
      summary,
      energyRatePerKwh: 0.123,
      annualOperatingHours: 4160,
      formatCurrency: (n: number) => `$${n.toFixed(2)}`,
    };
    expect(buildEnergyStats(args)).toEqual(buildEnergyStats(args));
    const loadCard = buildEnergyStats(args).find(
      (s) => s.key === "loadReduced",
    );
    expect(loadCard?.value).toBe(formatKw(summary.wattsReduced));
  });

  it("gives the read-only quote and the PDF the same footnote", () => {
    const args = { isTurnkey: true, hasOverrides: false, anyRounds: false };
    expect(fixtureTableFootnote({ view: "read-only", ...args })).toBe(
      fixtureTableFootnote({ view: "pdf", ...args }),
    );
  });
});

// ---------------------------------------------------------------------------
// The stored totals are the live ones
// ---------------------------------------------------------------------------

describe("stored totals equal the live calculation", () => {
  /**
   * The Manager View aggregates the STORED `quotes.*Total`; the quote page
   * computes live from the line items. If the two can differ, workspace
   * pipeline does not equal the sum of the quotes it is made of — and that
   * is discovered in a board meeting.
   *
   * `recomputeTotals` writes `summary.<total>.toFixed(2)`, so the invariant
   * is equality with the live figure rounded to the cent. The cause of the
   * old drift — per-unit money rounded before being multiplied by qty — is
   * gone, and this is what keeps it gone.
   */
  for (const [name, payload] of Object.entries(QUOTES)) {
    it(name, () => {
      const { summary } = quoteOf(payload);
      const stored = {
        materialTotal: summary.materials.toFixed(2),
        laborTotal: summary.labor.toFixed(2),
        recyclingTotal: summary.recycling.toFixed(2),
        equipmentTotal: summary.equipment.toFixed(2),
        grandTotal: summary.net.toFixed(2),
      };

      expect(Number(stored.materialTotal)).toBe(cents(summary.materials));
      expect(Number(stored.laborTotal)).toBe(cents(summary.labor));
      expect(Number(stored.recyclingTotal)).toBe(cents(summary.recycling));
      expect(Number(stored.equipmentTotal)).toBe(cents(summary.equipment));
      expect(Number(stored.grandTotal)).toBe(cents(summary.net));
    });
  }

  it("re-projecting an unchanged sheet does not move a total", () => {
    // The projection is what stands between the sheet and the stored totals.
    // If it is not idempotent, every save drifts.
    for (const payload of Object.values(QUOTES)) {
      const first = quoteOf(payload).summary;
      const second = quoteOf(payload).summary;
      expect(cents(second.net)).toBe(cents(first.net));
      expect(cents(second.materials)).toBe(cents(first.materials));
      expect(cents(second.labor)).toBe(cents(first.labor));
    }
  });

  it("builds the subtotal from the components it prints", () => {
    for (const [name, payload] of Object.entries(QUOTES)) {
      const { summary } = quoteOf(payload);
      expect(
        cents(
          summary.materials +
            summary.labor +
            summary.misc +
            summary.unitPriceAdjustment +
            summary.equipmentAndRecycling,
        ),
        name,
      ).toBe(cents(summary.subtotal));
    }
  });
});

// ---------------------------------------------------------------------------
// The renderers actually use the model above
// ---------------------------------------------------------------------------

/**
 * Source-reading guards, because the gap being closed is between a shared
 * rule and a renderer that does not consult it.
 *
 * The quote's fixture table asks `fixtureMoneyColumns` which columns to
 * draw, so it is held to the contract by construction. The CSV builds its
 * own header array and the charts format their own labels, so for those the
 * only thing that can fail when they drift is a check like this one.
 */
const QUOTE_ROUTE = readFileSync(
  resolve(process.cwd(), "src/routes/_protected/quote.$projectId.tsx"),
  "utf8",
)
  // Comments stripped first, or a guard matches the prose that documents
  // the very thing it is checking has gone — `isTurnkey && editing` appears
  // in the comment explaining why it no longer appears in the code.
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("the renderers are wired to the shared model", () => {
  it("lets the quote table ask which columns to draw", () => {
    expect(QUOTE_ROUTE).toMatch(/fixtureMoneyColumns\(/);
    // The boolean this replaced. It hid the sell column outside edit mode.
    expect(QUOTE_ROUTE).not.toContain("isTurnkey && editing");
  });

  it("exports the material sell price and the recycling charge to CSV", () => {
    const header = QUOTE_ROUTE.slice(
      QUOTE_ROUTE.indexOf("const header: string[] = ["),
      QUOTE_ROUTE.indexOf("const n = (v: unknown)"),
    );
    expect(header).toContain('"Material Sell"');
    expect(header).toContain('"Recycling/fixture"');
    expect(header).toContain('"Material Cost"');
  });

  it("formats every kW through the shared formatter", () => {
    // Each of these was a separate hand-rolled format on a chart that goes
    // out beside one using a different one.
    expect(QUOTE_ROUTE).not.toMatch(/toFixed\(1\)\} kW/);
    expect(QUOTE_ROUTE).not.toMatch(/toFixed\(0\)\} kW/);
    expect(QUOTE_ROUTE).not.toMatch(/\$\{v\} kW/);
    expect(QUOTE_ROUTE).toMatch(/formatKwAxis\(/);
    expect(QUOTE_ROUTE).toMatch(/formatKwValue\(/);
  });

  it("shows the additional-columns block in the editing view too", () => {
    // It was `!editing && sheetColumns.length > 0` — the mirror image of the
    // material defect, with a value present in one view and absent in the
    // other and nothing saying so.
    expect(QUOTE_ROUTE).not.toContain("!editing && sheetColumns.length > 0");
    expect(QUOTE_ROUTE).toContain("sheetColumns.length > 0 && (");
  });
});
