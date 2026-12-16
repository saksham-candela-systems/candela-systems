import { describe, expect, it } from "vitest";
import {
  columnTotal,
  ensureSeededColumns,
  evaluateSheetRow,
  type SheetColumn,
  type SheetRow,
  type SheetRowResult,
} from "@/lib/sheetColumns";
import {
  type CalcSettings,
  computeQuote,
  effectivePricingSettings,
} from "@/lib/pricing";
import { projectLineItems } from "@/lib/sheetModel";
import {
  DRAFT_PAYLOAD_VERSION,
  type DraftGridRow,
  type DraftPayload,
} from "@/services/db/draftService";

/**
 * The invariant: the quote's **Materials** total is the same number as the
 * costing grid's **Material Sell** total, for the same sheet.
 *
 * Those are the two figures a human puts side by side, and when they disagree
 * the only honest conclusion available from the outside is "the pricing is
 * wrong". It was reported exactly that way: a project whose quote said
 * $8,311.91 against a grid reading $7,227.75 — precisely 1.15×, i.e. the
 * workspace markup applied to a number that already carried it.
 *
 * That particular project turned out to be bad input rather than bad code
 * (someone had pasted the Material Sell column into Material Cost, so the
 * grid's *cost* total was the $7,227.75 being compared against), but the
 * class is real and this file is the net. Two live code paths could produce
 * the identical symptom and are pinned below: a row whose Markup % is 0, and
 * a cost entered with more precision than a cent.
 *
 * Everything is driven through the real modules — `projectLineItems` and
 * `computeQuote` for the quote, `evaluateSheetRow` and `columnTotal` for the
 * grid — rather than from hand-written figures. A test that restates the
 * expected numbers can only ever prove it agrees with itself, and the defect
 * being guarded against is two pieces of production code disagreeing.
 */

const SETTINGS: CalcSettings = {
  materialMarkupPct: "0.1500",
  depositPct: "0.3000",
  incentivePerWatt: "0.8000",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
};

const cents = (n: number) => Math.round(n * 100) / 100;

let rowSeed = 0;
function row(over: Partial<DraftGridRow> = {}): DraftGridRow {
  rowSeed += 1;
  return {
    id: `row-${rowSeed}`,
    description: `Fixture ${rowSeed}`,
    ledRetrofit: "",
    qty: 10,
    wattsBefore: null,
    wattsAfter: null,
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

/** The sheet's columns, exactly as the form seeds and renders them. */
function columnsFor(s: DraftPayload): SheetColumn[] {
  return ensureSeededColumns(s.columns as SheetColumn[], DRAFT_PAYLOAD_VERSION);
}

/**
 * What the Material Sell column totals to in the grid's footer.
 *
 * Deliberately the same calls the form makes — `evaluateSheetRow` per row and
 * then `columnTotal`, which is what applies the per-fixture Qty weighting.
 * Re-deriving it here with a `reduce` would be a second implementation of the
 * very thing under test.
 */
function gridMaterialSellTotal(s: DraftPayload): number {
  const columns = columnsFor(s);
  const ctx = {
    laborRate: Number(s.internalLaborRate) || 0,
    isLaborOnly: s.materialMode === "labor_only",
    incentivesEnabled: Boolean(s.incentivesEnabled),
  };
  const results = new Map<string, SheetRowResult>();
  for (const r of s.rows) {
    results.set(r.id, evaluateSheetRow(columns, r as SheetRow, ctx));
  }
  const sellCol = columns.find((c) => c.role === "materialSell");
  if (!sellCol) throw new Error("the seeded sheet has no Material Sell column");
  return columnTotal(sellCol, s.rows as SheetRow[], results)?.value ?? 0;
}

/** The quote the sheet projects to. */
function quoteOf(s: DraftPayload) {
  return computeQuote(
    projectLineItems(s) as never,
    effectivePricingSettings(SETTINGS, {
      energyRatePerKwh: s.energyRatePerKwh,
      annualOperatingHours: s.annualOperatingHours,
      incentivePerWatt: s.incentivePerWatt,
    }),
    s.materialMode === "labor_only" ? "labor" : "turnkey",
  );
}

/** What the quote the sheet projects to says its Materials total is. */
function quoteMaterials(s: DraftPayload): number {
  return quoteOf(s).materials;
}

/**
 * Every figure the grid's footer shows, by role.
 *
 * Same calls the form makes — `evaluateSheetRow` per row, then `columnTotal`,
 * which is what applies the per-fixture Qty weighting. Re-deriving any of
 * them with a `reduce` here would be a second implementation of the thing
 * under test.
 */
function gridTotals(s: DraftPayload): Record<string, number> {
  const columns = columnsFor(s);
  const ctx = {
    laborRate: Number(s.internalLaborRate) || 0,
    isLaborOnly: s.materialMode === "labor_only",
    incentivesEnabled: Boolean(s.incentivesEnabled),
  };
  const results = new Map<string, SheetRowResult>();
  for (const r of s.rows) {
    results.set(r.id, evaluateSheetRow(columns, r as SheetRow, ctx));
  }
  const out: Record<string, number> = {};
  for (const role of [
    "materialSell",
    "laborCost",
    "miscCost",
    "recyclingCost",
    "subtotal",
  ] as const) {
    const col = columns.find((c) => c.role === role);
    out[role] = col
      ? (columnTotal(col, s.rows as SheetRow[], results)?.value ?? 0)
      : 0;
  }
  return out;
}

/**
 * Every shape of sheet worth pricing. Keyed by what makes each one awkward,
 * so a failure names the case rather than a row index.
 */
const CASES: Record<string, DraftPayload> = {
  "one plain row": sheet(),

  "several rows at the workspace markup": sheet({
    rows: [
      row({ qty: 10, materialCost: 100, markupPct: 15 }),
      row({ qty: 20, materialCost: 72, markupPct: 15 }),
      row({ qty: 15, materialCost: 115, markupPct: 15 }),
      row({ qty: 8, materialCost: 175, markupPct: 15 }),
      row({ qty: 12, materialCost: 60, markupPct: 15 }),
    ],
  }),

  /**
   * The reported project, as it is actually stored: the costs are Q-00018's
   * SELL prices (100 → 115, 72 → 82.80, …). The two totals still agree —
   * which is the point. The engine was never inconsistent; the input was a
   * sell price in a cost column, and both screens faithfully marked it up
   * a second time.
   */
  "costs that are really sell prices (the reported project)": sheet({
    rows: [
      row({ qty: 10, materialCost: 115, markupPct: 15 }),
      row({ qty: 20, materialCost: 82.8, markupPct: 15 }),
      row({ qty: 15, materialCost: 132.25, markupPct: 15 }),
      row({ qty: 8, materialCost: 201.25, markupPct: 15 }),
      row({ qty: 12, materialCost: 69, markupPct: 15 }),
    ],
  }),

  "a different markup on every row": sheet({
    rows: [
      row({ materialCost: 40, markupPct: 10 }),
      row({ materialCost: 55, markupPct: 22.5 }),
      row({ materialCost: 130, markupPct: 35 }),
    ],
  }),

  /**
   * Markup typed as 0. The sheet cannot tell "no markup on this line" from
   * "left blank", so 0 is the only way to say either — and whichever it
   * means, the quote must charge what the grid shows. The projection used to
   * store no markup at all here, which handed the line to `computeQuote`'s
   * workspace fallback and produced exactly the reported 1.15×.
   */
  "a row with no markup": sheet({
    rows: [
      row({ materialCost: 80, markupPct: 0 }),
      row({ materialCost: 120, markupPct: 15 }),
    ],
  }),

  "every row at no markup": sheet({
    rows: [
      row({ qty: 10, materialCost: 115, markupPct: 0 }),
      row({ qty: 20, materialCost: 82.8, markupPct: 0 }),
    ],
  }),

  /**
   * A cost carrying more precision than a cent — a pasted figure, or one off
   * a supplier sheet. The quote stores money, so the grid has to price the
   * same rounded figure or the two drift apart by cents that nobody can
   * account for.
   */
  "a cost finer than a cent": sheet({
    rows: [
      row({ qty: 100, materialCost: 10.005, markupPct: 15 }),
      row({ qty: 37, materialCost: 48.333, markupPct: 12.5 }),
    ],
  }),

  "material at zero": sheet({
    rows: [row({ materialCost: 0 }), row({ materialCost: 95 })],
  }),

  "a labor-only job": sheet({
    materialMode: "labor_only",
    rows: [row({ materialCost: 300 }), row({ materialCost: 95 })],
  }),

  "a mixed-supply job": sheet({
    materialMode: "mix",
    rows: [row({ materialCost: 100 }), row({ materialCost: 72 })],
  }),

  /**
   * Qty 0 parks a line: the projection drops it and the grid's per-fixture
   * weighting multiplies it by zero. Both reach the same answer by different
   * routes, which is worth pinning.
   */
  "a parked row at qty 0": sheet({
    rows: [row({ qty: 0, materialCost: 500 }), row({ qty: 10 })],
  }),

  "budgets and additional items alongside the fixtures": sheet({
    equipmentBudget: 1500,
    dumpsterBudget: 400,
    additionalItems: [
      { id: "a1", label: "Permit", amount: 450, notes: "" },
      { id: "a2", label: "Lamp return", amount: -280, notes: "" },
    ],
    rows: [row({ materialCost: 88 }), row({ materialCost: 12.5 })],
  }),

  "incentives on, with a per-fixture rebate": sheet({
    incentivesEnabled: true,
    incentivePerWatt: 0.8,
    rows: [
      row({
        materialCost: 88,
        incentivePerFixture: 12,
        wattsBefore: 96,
        wattsAfter: 40,
      }),
    ],
  }),

  "recycling and misc charges on the line": sheet({
    rows: [row({ materialCost: 88, recyclingCost: 2, miscCost: 5.25 })],
  }),

  "a renamed material cost column": sheet({
    columns: ensureSeededColumns(null).map((c) =>
      c.role === "materialCost" ? { ...c, label: "Parts cost" } : c,
    ),
    rows: [row({ materialCost: 64, markupPct: 18 })],
  }),

  "a reordered sheet": sheet({
    columns: ensureSeededColumns(null).reverse(),
    rows: [row({ materialCost: 64, markupPct: 18 })],
  }),

  "a sheet carrying a column of its own": sheet({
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

  "a project with its own energy and incentive rates": sheet({
    energyRatePerKwh: 0.11,
    annualOperatingHours: 4380,
    incentivePerWatt: 1,
    rows: [row({ materialCost: 88 })],
  }),
};

describe("the quote's Materials equals the grid's Material Sell total", () => {
  for (const [name, payload] of Object.entries(CASES)) {
    it(name, () => {
      expect(cents(quoteMaterials(payload))).toBe(
        cents(gridMaterialSellTotal(payload)),
      );
    });
  }

  /**
   * The assertion has to be able to fail, or it proves nothing. A sell price
   * that has already been marked up is the reported mistake, and feeding one
   * to a quote that marks it up again is still 1.15× — the grid simply moves
   * with it, which is why nobody could see it from the two totals alone.
   */
  it("is not vacuous — a grid total computed the wrong way does not match", () => {
    const payload = CASES["several rows at the workspace markup"];
    const unmarked = payload.rows.reduce(
      (sum, r) => sum + Number(r.materialCost) * Number(r.qty),
      0,
    );
    expect(cents(quoteMaterials(payload))).not.toBe(cents(unmarked));
    expect(cents(quoteMaterials(payload))).toBe(cents(unmarked * 1.15));
  });
});

/**
 * The same comparison, for every figure the two screens both put a number
 * against — not just Materials.
 *
 * This is the assertion the triage asked for. Items reported as "labour is
 * three cents out", "the subtotal does not match", "misc is missing" and
 * "material is doubled" are one question asked four times: do the grid's
 * footer and the quote's totals agree for the same sheet? Each of those was
 * found by a person reading two screens, which is the expensive way.
 *
 * Labour is the one that was actually broken. The projection stored every
 * per-unit money value to the cent and `computeQuote` then multiplied by
 * qty, while the grid multiplied at full precision — so 25 minutes at
 * $100/hr went in as $41.67 instead of $41.6666…, and twelve of them came to
 * $500.04 against the grid's $500.00. `UNIT_MONEY_DP` is the fix and this is
 * what holds it in place.
 */
describe("every total the two screens both show", () => {
  const COMPARISONS: {
    role: string;
    of: (q: ReturnType<typeof quoteOf>) => number;
  }[] = [
    { role: "materialSell", of: (q) => q.materials },
    { role: "laborCost", of: (q) => q.labor },
    { role: "miscCost", of: (q) => q.misc },
    { role: "recyclingCost", of: (q) => q.recycling },
    /**
     * The grid's Subtotal column is the fixture lines only — budgets and
     * additional items are not rows on it — so it is compared against the
     * quote's fixture-side subtotal rather than `summary.subtotal`, which
     * also carries equipment.
     */
    {
      role: "subtotal",
      of: (q) =>
        q.materials + q.labor + q.misc + q.recycling + q.unitPriceAdjustment,
    },
  ];

  for (const [name, payload] of Object.entries(CASES)) {
    it(name, () => {
      const grid = gridTotals(payload);
      const quote = quoteOf(payload);
      for (const { role, of } of COMPARISONS) {
        expect(
          cents(of(quote)),
          `${name}: the quote's ${role} is not the grid's`,
        ).toBe(cents(grid[role]));
      }
    });
  }

  /**
   * The case that was reported, with numbers chosen so rounding to the cent
   * per unit cannot come out right: 137 fixtures at 23 minutes and $92/hr is
   * $35.2666… each, which stored as $35.27 gives $4,831.99 against a true
   * $4,831.53. Deliberately not a quantity or a rate that divides evenly —
   * with round numbers this assertion passes without proving anything.
   */
  it("agrees to the cent on quantities and rates that do not divide", () => {
    const awkward = sheet({
      internalLaborRate: 92,
      rows: [
        row({ qty: 137, laborMinutes: 23, materialCost: 41.37, markupPct: 15 }),
        row({ qty: 89, laborMinutes: 7, materialCost: 13.99, markupPct: 22 }),
        row({ qty: 233, laborMinutes: 11, materialCost: 6.07, markupPct: 8.5 }),
      ],
    });
    const grid = gridTotals(awkward);
    const quote = quoteOf(awkward);

    expect(cents(quote.labor)).toBe(cents(grid.laborCost));
    expect(cents(quote.materials)).toBe(cents(grid.materialSell));

    // And the fix is doing real work here — rounding per unit first would
    // land somewhere else entirely.
    const roundedFirst =
      137 * cents((23 / 60) * 92) +
      89 * cents((7 / 60) * 92) +
      233 * cents((11 / 60) * 92);
    expect(cents(quote.labor)).not.toBe(cents(roundedFirst));
  });
});

describe("rows the quote legitimately does not carry", () => {
  /**
   * A line nobody has described yet is still on the sheet — it has to be, or
   * it could not be typed into — and the projection drops it. The grid's
   * footer does count it, so this is the one shape where the two figures are
   * allowed to differ. Recorded rather than quietly excluded: the gap is
   * exactly one unfinished row's worth, and nothing more.
   */
  it("an unfinished row is in the grid total and not in the quote", () => {
    const unfinished = row({ description: "", qty: 5, materialCost: 100 });
    const withIt = sheet({ rows: [row({ materialCost: 80 }), unfinished] });
    const withoutIt = sheet({ rows: withIt.rows.slice(0, 1) });

    expect(cents(quoteMaterials(withIt))).toBe(
      cents(quoteMaterials(withoutIt)),
    );
    expect(cents(gridMaterialSellTotal(withIt))).toBe(
      cents(gridMaterialSellTotal(withoutIt) + 100 * 1.15 * 5),
    );
  });
});

describe("a rewritten Material Sell formula", () => {
  /**
   * The one case where the two numbers are MEANT to diverge, stated so that
   * nobody later "fixes" it by widening the invariant above.
   *
   * `computeQuote` prices material as cost × markup and must keep doing so.
   * A sheet that has rewritten its own Material Sell formula is therefore
   * describing something the quote's Materials line does not compute — the
   * difference reaches the quote through `unitPriceOverride`, so the line
   * total and the grand total still reconcile even though this one row of
   * the breakdown does not.
   */
  it("diverges, and the override is what carries the difference", () => {
    const base = ensureSeededColumns(null);
    const payload = sheet({
      columns: base.map((c) =>
        c.role === "materialSell" ? { ...c, formula: "material_cost * 2" } : c,
      ),
      rows: [row({ qty: 10, materialCost: 100, markupPct: 15 })],
    });

    expect(cents(gridMaterialSellTotal(payload))).toBe(2000);
    expect(cents(quoteMaterials(payload))).toBe(1150);

    const projected = projectLineItems(payload);
    expect(projected[0].unitPriceOverride).not.toBeNull();
  });
});
