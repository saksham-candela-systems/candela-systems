/**
 * src/services/db/__tests__/sheetReconcile.test.ts
 *
 * Reconciliation letting the quote win — completely.
 *
 * `ensureSheetIdentity` rebuilds a pre-P2 project's costing sheet the first
 * time anybody opens it, and it is supposed to let the quote win because the
 * quote is what the customer may have been sent. It didn't:
 *
 *  - budgets and additional items came from `reconstructIntakeSnapshot`'s
 *    DEFAULT preference, which takes the project's own columns over its lines.
 *    So a budget changed on the quote was reverted, and an equipment line
 *    added on the quote was dropped from the rebuilt sheet and then deleted by
 *    the projection — taking its `equipment_breakdown` with it.
 *  - ids were stamped by POSITION, which mis-assigns them the moment the
 *    stored order differs from projection order (equipment interleaved between
 *    fixtures is enough) and gives up entirely when the counts differ, which
 *    is exactly what a line added on the quote does.
 *
 * Run against the in-memory store (`./fakeDb`) rather than mocked calls,
 * because what has to be observed is the STATE afterwards: which ids survived,
 * which values the sheet carries, and whether the breakdown is still there.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { additionalRowId, budgetRowId } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";
import type { Row } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});

await import("@/lib/db");

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const { ensureSheetIdentity, RECONCILE_DESCRIPTION } = await import(
  "@/services/db/sheetWriteService"
);
const { getProjectIntake } = await import("@/services/db/projectIntakeService");

// ---------------------------------------------------------------------------
// The fixture: one legacy project, its stale snapshot, and its edited quote
// ---------------------------------------------------------------------------

/**
 * The sheet as the form last saved it. Stale on purpose — the quote has since
 * been edited, which is the whole scenario.
 */
function staleSheet(): DraftPayload {
  return {
    projectName: "Wacker Dr Retrofit",
    customer: "Acme Property",
    estimatorName: "Dana",
    estimatorEmail: "dana@example.com",
    address: "100 N Wacker Dr",
    buildingUnit: "",
    city: "Chicago",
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
    // The quote now says 2,000. This is what used to win.
    equipmentBudget: 1500,
    equipmentBudgetNotes: "One week",
    dumpsterBudget: 0,
    dumpsterBudgetNotes: "",
    sampleBudget: 0,
    sampleBudgetNotes: "",
    miscCostsBudget: 0,
    miscCostsNotes: "",
    note: "",
    /**
     * A user-added column with a rewritten formula. Nothing in the quote's
     * line items can recover this, so reconciliation has to keep it — that is
     * the reason a diverged sheet is merged rather than replaced.
     */
    columns: [
      {
        key: "col-zone",
        label: "Zone",
        type: "text",
        formula: "",
        format: "number",
      },
    ],
    rows: [
      {
        id: "row-restored-10",
        description: "2x4 Troffer",
        ledRetrofit: "LED kit",
        qty: 10,
        laborMinutes: 30,
        materialCost: 40,
        markupPct: 15,
        miscCost: 0,
        recyclingCost: 0,
        incentivePerFixture: 0,
        wattsBefore: 96,
        wattsAfter: 40,
        notes: "",
        customFields: { "col-zone": "North" },
      },
      {
        id: "row-restored-30",
        description: "Wall Pack",
        ledRetrofit: "LED wall pack",
        qty: 4,
        laborMinutes: 45,
        materialCost: 80,
        markupPct: 15,
        miscCost: 0,
        recyclingCost: 0,
        incentivePerFixture: 0,
        wattsBefore: 175,
        wattsAfter: 60,
        notes: "",
        customFields: {},
      },
      {
        // Set to 0 on the quote. The row must stay on the sheet so the
        // estimator can still see it; the projection correctly produces no
        // line for it.
        id: "row-restored-40",
        description: "Decorative Pendant",
        ledRetrofit: "LED lamp",
        qty: 0,
        laborMinutes: 15,
        materialCost: 25,
        markupPct: 15,
        miscCost: 0,
        recyclingCost: 0,
        incentivePerFixture: 0,
        wattsBefore: null,
        wattsAfter: null,
        notes: "",
        customFields: {},
      },
    ],
    // The quote also has a "Pole Replacement" equipment line, added there,
    // which this list has never heard of.
    additionalItems: [],
    attachedFiles: [],
  } as DraftPayload;
}

/**
 * The quote's line items — the truth.
 *
 * Note the sort order: a fixture, then the budget, then a fixture, then the
 * line added on the quote, then the qty-0 fixture. Equipment interleaved
 * between fixtures is what breaks positional stamping, so it is the layout
 * the test uses.
 */
function quoteLines(): Row[] {
  return [
    {
      id: 10,
      quoteId: 1,
      kind: "fixture",
      sheetRowId: null,
      sortOrder: 1,
      description: "2x4 Troffer",
      ledRetrofit: "LED kit",
      qty: 10,
      laborCostPer: "50.00",
      laborMinutesPerFixture: "30.0000",
      materialCostPer: "40.00",
      materialMarkupPct: "0.1500",
      miscCostPer: "0.00",
      recyclingCostPer: "0.00",
      wattsBefore: 96,
      wattsAfter: 40,
      incentivePerFixture: null,
      unitPrice: null,
      unitPriceOverride: null,
      equipmentBreakdown: null,
      customFields: JSON.stringify({ "col-zone": "North" }),
      notes: null,
    },
    {
      // The budget, raised from $1,500 to $2,000 on the quote.
      id: 20,
      quoteId: 1,
      kind: "equipment",
      sheetRowId: null,
      sortOrder: 2,
      description: "Equipment Budget — One week",
      ledRetrofit: null,
      qty: 1,
      laborCostPer: null,
      laborMinutesPerFixture: null,
      materialCostPer: null,
      materialMarkupPct: null,
      miscCostPer: null,
      recyclingCostPer: null,
      wattsBefore: null,
      wattsAfter: null,
      incentivePerFixture: null,
      unitPrice: "2000.00",
      unitPriceOverride: null,
      equipmentBreakdown: null,
      customFields: "{}",
      notes: null,
    },
    {
      id: 30,
      quoteId: 1,
      kind: "fixture",
      sheetRowId: null,
      sortOrder: 3,
      description: "Wall Pack",
      ledRetrofit: "LED wall pack",
      qty: 4,
      laborCostPer: "75.00",
      laborMinutesPerFixture: "45.0000",
      materialCostPer: "80.00",
      materialMarkupPct: "0.1500",
      miscCostPer: "0.00",
      recyclingCostPer: "0.00",
      wattsBefore: 175,
      wattsAfter: 60,
      incentivePerFixture: null,
      unitPrice: null,
      unitPriceOverride: null,
      equipmentBreakdown: null,
      customFields: "{}",
      notes: null,
    },
    {
      // Added on the quote, with an itemised breakdown that only ever lived
      // on the line item.
      id: 35,
      quoteId: 1,
      kind: "equipment",
      sheetRowId: null,
      sortOrder: 4,
      description: "Pole Replacement — two poles, east lot",
      ledRetrofit: null,
      qty: 1,
      laborCostPer: null,
      laborMinutesPerFixture: null,
      materialCostPer: null,
      materialMarkupPct: null,
      miscCostPer: null,
      recyclingCostPer: null,
      wattsBefore: null,
      wattsAfter: null,
      incentivePerFixture: null,
      unitPrice: "3200.00",
      unitPriceOverride: null,
      equipmentBreakdown: JSON.stringify([
        { label: "Poles", amount: 2400 },
        { label: "Concrete", amount: 800 },
      ]),
      customFields: "{}",
      notes: null,
    },
    {
      id: 40,
      quoteId: 1,
      kind: "fixture",
      sheetRowId: null,
      sortOrder: 5,
      description: "Decorative Pendant",
      ledRetrofit: "LED lamp",
      qty: 0,
      laborCostPer: "25.00",
      laborMinutesPerFixture: "15.0000",
      materialCostPer: "25.00",
      materialMarkupPct: "0.1500",
      miscCostPer: "0.00",
      recyclingCostPer: "0.00",
      wattsBefore: null,
      wattsAfter: null,
      incentivePerFixture: null,
      unitPrice: null,
      unitPriceOverride: null,
      equipmentBreakdown: null,
      customFields: "{}",
      notes: null,
    },
  ];
}

let db: InstanceType<typeof FakeDb>;

type SeedOptions = {
  /** The stored snapshot; null for a project that never had one. */
  snapshot?: DraftPayload | null;
  lines?: Row[];
};

function seed(opts: SeedOptions = {}): void {
  const snapshot = opts.snapshot === undefined ? staleSheet() : opts.snapshot;

  db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    pricingSettings: schema.pricingSettings,
    quoteAuditLog: schema.quoteAuditLog,
    quoteSnapshots: schema.quoteSnapshots,
    files: schema.files,
  });
  holder.db = db;

  db.seed(schema.projects, [
    {
      id: 1,
      referenceCode: "IL-0001",
      name: "Wacker Dr Retrofit",
      customer: "Acme Property",
      address: "100 N Wacker Dr",
      city: "Chicago",
      state: "IL",
      model: "turnkey",
      status: "new",
      incentivesEnabled: false,
      internalLaborRate: "100.00",
      materialSupplyMode: "material_supply",
      // The project's own columns, still carrying the STALE figures. These
      // are what the default reconstruction prefers, and what must not win
      // once the quote has moved on. "Sample kit" was deleted on the quote,
      // so it is here and nowhere in the line items.
      equipmentBudget: "1500.00",
      equipmentBudgetNotes: "One week",
      additionalItems: JSON.stringify([
        { id: "item-9", label: "Sample kit", amount: 250, notes: "" },
      ]),
      intakeSnapshot: snapshot ? JSON.stringify(snapshot) : null,
      intakeSnapshotVersion: snapshot ? 3 : null,
      // Legacy: no ids on the lines, so reconciliation has work to do.
      sheetRevision: 1,
      projectedRevision: 1,
      sheetReconciledAt: null,
    },
  ]);
  db.seed(schema.quotes, [
    {
      id: 1,
      projectId: 1,
      quoteNumber: "Q-00001",
      status: "draft",
      customColumns: JSON.stringify(snapshot?.columns ?? []),
      estimatorName: "Dana",
      estimatorEmail: "dana@example.com",
      materialTotal: "0",
      laborTotal: "0",
      recyclingTotal: "0",
      equipmentTotal: "0",
      grandTotal: "0",
    },
  ]);
  db.seed(schema.lineItems, opts.lines ?? quoteLines());
  db.seed(schema.pricingSettings, [
    {
      id: 1,
      materialMarkupPct: "0.1500",
      laborBilledRate: "92.00",
      laborLoadedCost: "38.00",
      depositPct: "0.3000",
      minutesPerFixture: 25,
      crewProductivity: 19,
      incentivePerWatt: "0.8000",
      energyRatePerKwh: "0.12300",
      annualOperatingHours: 4160,
      madeInIllinoisBonusPct: "0.1000",
    },
  ]);
}

const project = () => db.one(schema.projects);
const lines = () => db.all(schema.lineItems);
const storedSheet = () =>
  JSON.parse(String(project().intakeSnapshot)) as DraftPayload;
const lineById = (id: number) => lines().find((row) => row.id === id);

// ---------------------------------------------------------------------------
// The reported defect
// ---------------------------------------------------------------------------

describe("a legacy project whose quote was edited after the last form save", () => {
  beforeEach(() => {
    seed();
  });

  it("reconciles, and says so once", async () => {
    const first = await ensureSheetIdentity(1);
    expect(first.reconciled).toBe(true);
    expect(project().sheetReconciledAt).toBeInstanceOf(Date);

    // Idempotent: the project is consistent now, so a second access is a
    // no-op and must not announce itself again.
    const second = await ensureSheetIdentity(1);
    expect(second.reconciled).toBe(false);
  });

  it("keeps every line's id", async () => {
    const before = lines()
      .map((row) => Number(row.id))
      .sort((a, b) => a - b);

    await ensureSheetIdentity(1);

    const after = lines()
      .map((row) => Number(row.id))
      .sort((a, b) => a - b);
    // 40 is the qty-0 fixture: the projection produces nothing for it, which
    // is correct and is why it isn't expected here.
    expect(after).toEqual(before.filter((id) => id !== 40));
  });

  it("takes the budget from the quote, not the stale project column", async () => {
    await ensureSheetIdentity(1);

    // The sheet the form will reopen.
    expect(storedSheet().equipmentBudget).toBe(2000);
    // And the project column has been brought into line with it.
    expect(Number(project().equipmentBudget)).toBe(2000);
    // The line itself is untouched — same id, same amount.
    const budget = lineById(20);
    expect(budget?.sheetRowId).toBe(budgetRowId("equipment"));
    expect(Number(budget?.unitPrice)).toBe(2000);
  });

  it("keeps the equipment line added on the quote, breakdown intact", async () => {
    await ensureSheetIdentity(1);

    const added = lineById(35);
    expect(added, "the line added on the quote was deleted").toBeDefined();
    expect(Number(added?.unitPrice)).toBe(3200);
    // The breakdown only ever lived on the line item, so it survives only if
    // the row was UPDATED in place rather than deleted and reinserted.
    expect(JSON.parse(String(added?.equipmentBreakdown))).toEqual([
      { label: "Poles", amount: 2400 },
      { label: "Concrete", amount: 800 },
    ]);
    expect(added?.sheetRowId).toBe(additionalRowId("item-restored-35"));

    // And it is on the form, so the estimator can see and edit it.
    const item = storedSheet().additionalItems.find(
      (i) => i.id === "item-restored-35",
    );
    expect(item).toEqual({
      id: "item-restored-35",
      label: "Pole Replacement",
      amount: 3200,
      notes: "two poles, east lot",
    });
  });

  it("does not bring back an item the quote no longer has", async () => {
    await ensureSheetIdentity(1);

    // "Sample kit" is still in `projects.additional_items` but was deleted on
    // the quote. Letting the stored list win would re-create its line — a
    // change to a quote the customer may already have, in the name of a
    // repair.
    const sheet = storedSheet();
    expect(sheet.additionalItems.map((i) => i.id)).toEqual([
      "item-restored-35",
    ]);
    expect(
      lines().some((row) => String(row.description).startsWith("Sample kit")),
    ).toBe(false);
  });

  it("keeps the qty-0 line as a row on the sheet", async () => {
    await ensureSheetIdentity(1);

    const row = storedSheet().rows.find((r) => r.id === "row-restored-40");
    expect(row?.description).toBe("Decorative Pendant");
    expect(row?.qty).toBe(0);
  });

  it("stamps ids by what the line is, not where it sits", async () => {
    await ensureSheetIdentity(1);

    // Equipment interleaved between fixtures: positional stamping put the
    // budget's id on a fixture and vice versa.
    expect(lineById(10)?.sheetRowId).toBe("row-restored-10");
    expect(lineById(20)?.sheetRowId).toBe(budgetRowId("equipment"));
    expect(lineById(30)?.sheetRowId).toBe("row-restored-30");
    expect(lineById(35)?.sheetRowId).toBe(additionalRowId("item-restored-35"));
  });

  it("leaves every fixture value matching the quote", async () => {
    await ensureSheetIdentity(1);

    const troffer = lineById(10);
    expect(Number(troffer?.qty)).toBe(10);
    expect(Number(troffer?.materialCostPer)).toBe(40);
    expect(Number(troffer?.laborCostPer)).toBe(50);
    expect(troffer?.wattsBefore).toBe(96);
    expect(troffer?.wattsAfter).toBe(40);

    const wallPack = lineById(30);
    expect(Number(wallPack?.qty)).toBe(4);
    expect(Number(wallPack?.materialCostPer)).toBe(80);
  });

  it("keeps what the quote cannot recover — the sheet's own columns", async () => {
    await ensureSheetIdentity(1);

    const zone = storedSheet().columns.find((c) => c.key === "col-zone");
    expect(zone?.label).toBe("Zone");
    // And the per-row value behind it.
    const troffer = storedSheet().rows.find((r) => r.id === "row-restored-10");
    expect(troffer?.customFields["col-zone"]).toBe("North");
  });

  it("shows all of it when the form is reopened", async () => {
    /**
     * The whole point, end to end: `getProjectIntake` reconciles and then
     * hands the form what it should show. Everything above asserts the state
     * the repair leaves; this asserts the estimator actually sees it.
     */
    const result = await getProjectIntake({ data: 1 });

    expect(result.reconciledAt).not.toBeNull();
    expect(result.snapshot.equipmentBudget).toBe(2000);
    expect(result.snapshot.additionalItems).toEqual([
      {
        id: "item-restored-35",
        label: "Pole Replacement",
        amount: 3200,
        notes: "two poles, east lot",
      },
    ]);
    expect(result.snapshot.rows.map((r) => r.id)).toEqual([
      "row-restored-10",
      "row-restored-30",
      "row-restored-40",
    ]);
    expect(result.snapshot.columns.some((c) => c.key === "col-zone")).toBe(
      true,
    );
    // The save it would make is guarded on the revision the repair produced,
    // not the one before it.
    expect(result.sheetRevision).toBe(2);
  });

  it("saves a version and records the change before rewriting anything", async () => {
    await ensureSheetIdentity(1);

    // A version of the quote as it was, so what was there is recoverable.
    const versions = db.all(schema.quoteSnapshots);
    expect(versions).toHaveLength(1);
    const kept = JSON.parse(String(versions[0].lineItemsJson)) as Row[];
    expect(kept.map((row) => Number(row.id)).sort((a, b) => a - b)).toEqual([
      10, 20, 30, 35, 40,
    ]);

    const audit = db.all(schema.quoteAuditLog);
    expect(audit).toHaveLength(1);
    expect(audit[0].source).toBe("system");
    expect(audit[0].description).toBe(RECONCILE_DESCRIPTION);
    // Nobody asked for this, so it must not carry anybody's name.
    expect(audit[0].userName).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The two cases that must behave exactly as they did
// ---------------------------------------------------------------------------

describe("a legacy project whose snapshot still matches its lines", () => {
  /**
   * The same sheet, with a quote that agrees with it.
   *
   * Sorted in PROJECTION order — fixtures, then equipment — because that is
   * what "matches" means here: `sheetMatchesRows` walks the two lists side by
   * side. A legacy project last written by a form save has its rows in exactly
   * this order, which is why position was ever safe for this branch.
   */
  function matchingLines(): Row[] {
    return quoteLines()
      .filter((row) => row.id !== 35 && row.id !== 40)
      .map((row) => {
        if (row.id === 20)
          return { ...row, sortOrder: 3, unitPrice: "1500.00" };
        if (row.id === 30) return { ...row, sortOrder: 2 };
        return { ...row };
      });
  }

  function matchingSheet(): DraftPayload {
    const sheet = staleSheet();
    return {
      ...sheet,
      rows: sheet.rows.filter((r) => r.id !== "row-restored-40"),
    };
  }

  beforeEach(() => {
    seed({ snapshot: matchingSheet(), lines: matchingLines() });
  });

  it("stamps the ids without announcing anything", async () => {
    const result = await ensureSheetIdentity(1);

    expect(result.reconciled).toBe(false);
    expect(project().sheetReconciledAt).toBeNull();
    // No version, no audit entry: nothing was rewritten.
    expect(db.all(schema.quoteSnapshots)).toHaveLength(0);
    expect(db.all(schema.quoteAuditLog)).toHaveLength(0);

    expect(lineById(10)?.sheetRowId).toBe("row-restored-10");
    expect(lineById(20)?.sheetRowId).toBe(budgetRowId("equipment"));
    expect(lineById(30)?.sheetRowId).toBe("row-restored-30");
    // The stored sheet is kept as-is, including its stale-looking budget,
    // because the quote agrees with it.
    expect(storedSheet().equipmentBudget).toBe(1500);
  });
});

describe("a legacy project with no snapshot at all", () => {
  beforeEach(() => {
    seed({ snapshot: null });
  });

  it("rebuilds from the quote with the project's columns winning", async () => {
    const result = await ensureSheetIdentity(1);

    // Nothing diverged, because there was nothing to diverge from.
    expect(result.reconciled).toBe(false);
    expect(project().sheetReconciledAt).toBeNull();

    const sheet = storedSheet();
    // The project columns win, as before: with no snapshot they ARE the
    // form's last saved state, and the line items were projected from them.
    expect(sheet.equipmentBudget).toBe(1500);
    expect(sheet.rows.map((r) => r.id)).toEqual([
      "row-restored-10",
      "row-restored-30",
      "row-restored-40",
    ]);
    // Same reasoning for the stored item list — and the line the quote has
    // that the list doesn't is carried alongside rather than dropped.
    expect(sheet.additionalItems.map((i) => i.id)).toEqual([
      "item-9",
      "item-restored-35",
    ]);
  });

  it("still stamps interleaved equipment correctly", async () => {
    await ensureSheetIdentity(1);

    expect(lineById(10)?.sheetRowId).toBe("row-restored-10");
    expect(lineById(20)?.sheetRowId).toBe(budgetRowId("equipment"));
    expect(lineById(30)?.sheetRowId).toBe("row-restored-30");
    expect(lineById(35)?.sheetRowId).toBe(additionalRowId("item-restored-35"));
    /**
     * Which is the point: these five stored lines project in a different
     * order, so position could never have matched them.
     *
     * The qty-0 fixture (40) produces no line, and the stored "Sample kit"
     * item produces a new one — both the pre-existing behaviour for a project
     * with no snapshot, where the columns are the last saved form state.
     */
    const ids = lines()
      .map((row) => Number(row.id))
      .sort((a, b) => a - b);
    expect(ids.slice(0, 4)).toEqual([10, 20, 30, 35]);
    expect(ids).toHaveLength(5);
  });
});
