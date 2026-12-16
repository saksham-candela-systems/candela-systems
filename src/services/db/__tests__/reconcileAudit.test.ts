/**
 * src/services/db/__tests__/reconcileAudit.test.ts
 *
 * The check on projects that were already reconciled, and the repair it
 * offers.
 *
 * Reconciliation runs automatically on first access, so wherever the version
 * that reverted budgets and dropped lines was published, the damage is already
 * done and nothing on screen says so. This is the after-the-fact check: the
 * quote's lines today against the most recent saved version taken BEFORE the
 * reconciliation stamp.
 *
 * Two things it must get right, and both are easy to get wrong in the safe-
 * looking direction:
 *
 *  - a project with no earlier version is "can't be checked", NOT "nothing
 *    changed" — there is no evidence either way, and reporting it clean is a
 *    guess dressed as a result;
 *  - the repair adds the missing line back and changes nothing else.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { additionalRowId } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";
import type { Row } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana Reyes",
    email: "d@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});

await import("@/lib/db");

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const {
  compareAgainstVersion,
  listProjectsWithoutQuote,
  listReconciledProjects,
  restoreReconciledEquipmentLines,
} = await import("@/services/db/reconcileAuditService");

// ---------------------------------------------------------------------------
// The comparison on its own
// ---------------------------------------------------------------------------

describe("comparing a saved version against the quote now", () => {
  const equipment = (id: number, unitPrice: string, qty = 1) => ({
    id,
    kind: "equipment",
    description: "Pole Replacement",
    qty,
    unitPrice,
  });
  const fixture = (id: number, materialCostPer: string, qty = 10) => ({
    id,
    kind: "fixture",
    description: "2x4 Troffer",
    qty,
    laborCostPer: "50.00",
    materialCostPer,
    miscCostPer: "0.00",
    recyclingCostPer: "0.00",
  });

  it("reports a line whose id is gone as removed", () => {
    const { removed, changed } = compareAgainstVersion(
      [equipment(35, "3200.00"), fixture(10, "40.00")],
      [fixture(10, "40.00")],
    );
    expect(changed).toEqual([]);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({
      lineItemId: 35,
      kind: "equipment",
      amount: 3200,
    });
  });

  it("reports an amount that moved", () => {
    const { removed, changed } = compareAgainstVersion(
      [equipment(20, "2000.00")],
      [equipment(20, "1500.00")],
    );
    expect(removed).toEqual([]);
    expect(changed).toEqual([
      expect.objectContaining({
        lineItemId: 20,
        amount: 2000,
        amountNow: 1500,
      }),
    ]);
  });

  it("does not report a numeric column's round trip as a change", () => {
    // A numeric column comes back from Postgres as a string, and the saved
    // version is JSON. "40.00" and 40 are the same money.
    const { removed, changed } = compareAgainstVersion(
      [fixture(10, "40.00")],
      [{ ...fixture(10, "40"), materialCostPer: 40 }],
    );
    expect(removed).toEqual([]);
    expect(changed).toEqual([]);
  });

  it("counts a fixture's quantity, not just its per-fixture cost", () => {
    const { changed } = compareAgainstVersion(
      [fixture(10, "40.00", 10)],
      [fixture(10, "40.00", 4)],
    );
    expect(changed[0]).toMatchObject({ amount: 900, amountNow: 360 });
  });

  it("treats a reinserted line as removed, because its breakdown went", () => {
    // Same description, new id: delete-and-reinsert is exactly what the old
    // positional stamping caused, and `equipment_breakdown` does not survive
    // it. Matching on description would hide that.
    const { removed, changed } = compareAgainstVersion(
      [equipment(35, "3200.00")],
      [equipment(99, "3200.00")],
    );
    expect(changed).toEqual([]);
    expect(removed.map((l) => l.lineItemId)).toEqual([35]);
  });
});

// ---------------------------------------------------------------------------
// The report and the repair, against a stored project
// ---------------------------------------------------------------------------

function sheet(): DraftPayload {
  return {
    projectName: "Wacker Dr Retrofit",
    customer: "Acme",
    estimatorName: "Dana",
    estimatorEmail: "dana@example.com",
    address: "100 N Wacker",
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
    equipmentBudget: 0,
    equipmentBudgetNotes: "",
    dumpsterBudget: 0,
    dumpsterBudgetNotes: "",
    sampleBudget: 0,
    sampleBudgetNotes: "",
    miscCostsBudget: 0,
    miscCostsNotes: "",
    note: "",
    columns: [],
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
        customFields: {},
      },
    ],
    additionalItems: [],
    attachedFiles: [],
  } as DraftPayload;
}

const RECONCILED_AT = new Date("2026-09-20T10:00:00.000Z");

let db: InstanceType<typeof FakeDb>;

type SeedOptions = {
  /** When the pre-reconcile version was taken, or null for "there isn't one". */
  versionAt?: Date | null;
  /** Extra projects with no quote, i.e. half-finished deletes. */
  orphans?: boolean;
};

function seed(opts: SeedOptions = {}): void {
  const versionAt =
    opts.versionAt === undefined
      ? new Date("2026-09-20T09:59:00.000Z")
      : opts.versionAt;

  db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    quoteSnapshots: schema.quoteSnapshots,
    quoteAuditLog: schema.quoteAuditLog,
    pricingSettings: schema.pricingSettings,
    files: schema.files,
    lumenMessages: schema.lumenMessages,
  });
  holder.db = db;

  db.seed(schema.projects, [
    {
      id: 1,
      referenceCode: "IL-0001",
      name: "Wacker Dr Retrofit",
      customer: "Acme",
      address: "100 N Wacker",
      city: "Chicago",
      state: "IL",
      model: "turnkey",
      status: "new",
      incentivesEnabled: false,
      internalLaborRate: "100.00",
      materialSupplyMode: "material_supply",
      additionalItems: "[]",
      intakeSnapshot: JSON.stringify(sheet()),
      intakeSnapshotVersion: 3,
      sheetRevision: 2,
      projectedRevision: 2,
      sheetReconciledAt: RECONCILED_AT,
    },
    ...(opts.orphans
      ? [
          {
            id: 2,
            referenceCode: "IL-0002",
            name: "Half-deleted job",
            customer: "Nobody",
            address: "1 Nowhere",
            city: "Chicago",
            state: "IL",
            model: "turnkey",
            status: "new",
            incentivesEnabled: false,
            additionalItems: "[]",
            sheetRevision: 0,
            projectedRevision: 0,
            createdAt: new Date("2026-09-01T00:00:00.000Z"),
          },
        ]
      : []),
  ]);
  db.seed(schema.quotes, [
    {
      id: 1,
      projectId: 1,
      quoteNumber: "Q-00001",
      status: "draft",
      customColumns: "[]",
      materialTotal: "0",
      laborTotal: "0",
      recyclingTotal: "0",
      equipmentTotal: "0",
      grandTotal: "0",
    },
  ]);

  /** The troffer, which survived. */
  const troffer: Row = {
    id: 10,
    quoteId: 1,
    kind: "fixture",
    sheetRowId: "row-restored-10",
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
    customFields: "{}",
    notes: null,
  };
  /** The equipment line the bad reconciliation deleted. */
  const pole: Row = {
    id: 35,
    quoteId: 1,
    kind: "equipment",
    sheetRowId: null,
    sortOrder: 2,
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
    equipmentBreakdown: null,
    customFields: "{}",
    notes: null,
  };

  // The quote NOW: the pole line is gone.
  db.seed(schema.lineItems, [troffer]);

  if (versionAt) {
    db.seed(schema.quoteSnapshots, [
      {
        id: 1,
        quoteId: 1,
        version: 1,
        label: "v1 – saved Sep 20, 2026",
        lineItemsJson: JSON.stringify([troffer, pole]),
        createdAt: versionAt,
      },
    ]);
  }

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

describe("the report", () => {
  beforeEach(() => {
    seed();
  });

  it("flags the line the reconciliation removed", async () => {
    const [report] = await listReconciledProjects();

    expect(report.projectId).toBe(1);
    expect(report.comparable).toBe(true);
    expect(report.removed).toHaveLength(1);
    expect(report.removed[0]).toMatchObject({
      lineItemId: 35,
      kind: "equipment",
      amount: 3200,
    });
    expect(report.changed).toEqual([]);
    expect(report.restorable).toBe(1);
    expect(report.version?.label).toBe("v1 – saved Sep 20, 2026");
  });

  it("changes nothing by looking", async () => {
    await listReconciledProjects();

    expect(db.all(schema.lineItems)).toHaveLength(1);
    expect(db.all(schema.quoteAuditLog)).toHaveLength(0);
    expect(db.one(schema.projects).sheetRevision).toBe(2);
  });

  it("says so when there is no version from before the reconciliation", async () => {
    seed({ versionAt: null });
    const [report] = await listReconciledProjects();

    // Not "nothing changed": there is no evidence either way.
    expect(report.comparable).toBe(false);
    expect(report.version).toBeNull();
    expect(report.removed).toEqual([]);
    expect(report.restorable).toBe(0);
  });

  it("ignores a version taken after the reconciliation", async () => {
    // A version saved later describes the state AFTER the rewrite, so
    // comparing against it would always look clean.
    seed({ versionAt: new Date("2026-09-21T10:00:00.000Z") });
    const [report] = await listReconciledProjects();

    expect(report.comparable).toBe(false);
  });
});

describe("the repair", () => {
  beforeEach(() => {
    seed();
  });

  it("puts the missing equipment line back as an additional item", async () => {
    const result = await restoreReconciledEquipmentLines({ data: 1 });

    expect(result.restored).toEqual(["Pole Replacement — two poles, east lot"]);
    expect(result.versionLabel).toBe("v1 – saved Sep 20, 2026");

    const restored = db
      .all(schema.lineItems)
      .find((row) => row.kind === "equipment");
    expect(restored).toBeDefined();
    expect(Number(restored?.unitPrice)).toBe(3200);
    expect(restored?.description).toBe(
      "Pole Replacement — two poles, east lot",
    );
    expect(restored?.sheetRowId).toBe(additionalRowId("item-restored-35"));

    // On the form too, so it can be edited rather than just appearing on the
    // quote from nowhere.
    const stored = JSON.parse(
      String(db.one(schema.projects).intakeSnapshot),
    ) as DraftPayload;
    expect(stored.additionalItems).toEqual([
      {
        id: "item-restored-35",
        label: "Pole Replacement",
        amount: 3200,
        notes: "two poles, east lot",
      },
    ]);
  });

  it("leaves the lines that were never missing alone", async () => {
    const before = db.all(schema.lineItems).find((row) => row.id === 10);
    const beforeMaterial = before?.materialCostPer;

    await restoreReconciledEquipmentLines({ data: 1 });

    const after = db.all(schema.lineItems).find((row) => row.id === 10);
    expect(after?.id).toBe(10);
    expect(after?.materialCostPer).toBe(beforeMaterial);
  });

  it("is audited, and not in anybody's name", async () => {
    await restoreReconciledEquipmentLines({ data: 1 });

    const audit = db.all(schema.quoteAuditLog);
    // One group, led by the headline the repair asked for, followed by the
    // detail of what that headline actually did.
    expect(new Set(audit.map((r) => r.changeSetId)).size).toBe(1);
    expect(String(audit[0].description)).toMatch(/Restored 1 equipment line/);
    for (const row of audit) {
      expect(row.source).toBe("system");
      expect(row.userName).toBeNull();
    }
    expect(audit.map((r) => String(r.description)).join(" ")).toMatch(
      /Added additional item/,
    );
  });

  it("is safe to press twice", async () => {
    await restoreReconciledEquipmentLines({ data: 1 });
    const second = await restoreReconciledEquipmentLines({ data: 1 });

    // The line is back, so there is nothing left to restore — and no
    // duplicate of it.
    expect(second.restored).toEqual([]);
    expect(
      db.all(schema.lineItems).filter((row) => row.kind === "equipment"),
    ).toHaveLength(1);
  });

  it("refuses a project that was never reconciled", async () => {
    db.one(schema.projects).sheetReconciledAt = null;

    await expect(restoreReconciledEquipmentLines({ data: 1 })).rejects.toThrow(
      /isn't listed as reconciled/,
    );
  });
});

describe("projects left behind by a half-finished delete", () => {
  it("lists a project with no quote, and what is still attached", async () => {
    seed({ orphans: true });
    db.seed(schema.lumenMessages, [
      {
        id: 1,
        surface: "sheet",
        quoteId: null,
        projectId: 2,
        draftId: null,
        role: "user",
        content: "stranded",
      },
    ]);
    db.seed(schema.files, [
      { id: 1, projectId: 2, filename: "audit.csv", type: "audit", size: 10 },
    ]);

    const orphans = await listProjectsWithoutQuote();

    expect(orphans).toHaveLength(1);
    expect(orphans[0]).toMatchObject({
      projectId: 2,
      projectName: "Half-deleted job",
      fileCount: 1,
      chatMessageCount: 1,
    });
  });

  it("says nothing about a healthy workspace", async () => {
    seed();
    expect(await listProjectsWithoutQuote()).toEqual([]);
  });
});
