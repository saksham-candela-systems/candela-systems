/**
 * src/services/db/__tests__/sheetWriteConcurrency.test.ts
 *
 * Two people saving at once must both get their change.
 *
 * The snapshot write used to be `WHERE id = $id` with no revision check, so
 * two overlapping writes both read revision N and both wrote N+1 — and the
 * second silently threw the first away. That covers a quote save racing a
 * Lumen approval, two users, two tabs, and the window between the intake
 * form's `baseRevision` check and its own write.
 *
 * These run against an in-memory store (`./fakeDb`) rather than a mocked
 * `db.update`, because the defect is about ordering: the row has to really be
 * matched on `sheet_revision` and the loser has to really come back empty.
 * The overlap is made exact with `beforeUpdate` rather than left to whichever
 * await happens to interleave first.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftPayload } from "@/services/db/draftService";
import type { Row } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", () => ({
  getDb: async () => holder.db,
}));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});

/**
 * Warm the mocked module before anything runs concurrently.
 *
 * Vitest resolves a mock the first time the specifier is imported. Two
 * overlapping writers both reach `await import("@/lib/db")`, and if the
 * second arrives while the first is still resolving, it races past the mock
 * and loads the real module — which throws on a server-only env var. Nothing
 * to do with the code under test; importing it once up front removes the
 * race.
 */
await import("@/lib/db");
await import("@/server/dbHandle");

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const { applySheetOpsToProject, SheetChangedError } = await import(
  "@/services/db/sheetWriteService"
);

// ---------------------------------------------------------------------------
// A project that needs no reconciliation, so the test observes only the write
// ---------------------------------------------------------------------------

function sheet(overrides: Partial<DraftPayload> = {}): DraftPayload {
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
        id: "row-1",
        description: "2x4 Troffer",
        ledRetrofit: "LED kit",
        qty: 10,
        laborMinutes: 30,
        materialCost: 40,
        markupPct: 15,
        miscCost: 0,
        incentivePerFixture: 0,
        wattsBefore: 96,
        wattsAfter: 40,
        recyclingCost: 0,
        notes: "",
        customFields: {},
      },
    ],
    additionalItems: [],
    attachedFiles: [],
    ...overrides,
  } as DraftPayload;
}

let db: InstanceType<typeof FakeDb>;

function seedProject(payload: DraftPayload = sheet()): void {
  db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    pricingSettings: schema.pricingSettings,
    quoteAuditLog: schema.quoteAuditLog,
  });
  holder.db = db;

  db.seed(schema.projects, [
    {
      id: 1,
      referenceCode: "IL-0001",
      name: payload.projectName,
      customer: payload.customer,
      address: payload.address,
      city: payload.city,
      state: payload.state,
      model: "turnkey",
      status: "new",
      incentivesEnabled: false,
      internalLaborRate: "100.00",
      materialSupplyMode: "material_supply",
      additionalItems: "[]",
      intakeSnapshot: JSON.stringify(payload),
      intakeSnapshotVersion: 3,
      // Consistent already: no line items to stamp, and the projection is
      // level with the sheet, so `ensureSheetIdentity` returns without
      // writing anything and the test observes only the write under test.
      sheetRevision: 1,
      projectedRevision: 1,
    },
  ]);
  db.seed(schema.quotes, [
    { id: 1, projectId: 1, quoteNumber: "Q-00001", customColumns: "[]" },
  ]);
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

/** Parks the first snapshot write until the returned release is called. */
function holdFirstSnapshotWrite(): () => void {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  db.beforeUpdate = async (table: string, values: Row) => {
    if (table === "projects" && values.intakeSnapshot != null && !held) {
      held = true;
      await gate;
    }
  };
  return release;
}

const project = () => db.one(schema.projects);

beforeEach(() => {
  seedProject();
});

describe("two overlapping sheet writes", () => {
  it("concurrent drawing imports add one measured item without changing fixture counts or existing rows", async () => {
    const release = holdFirstSnapshotWrite();
    const input = {
      projectId: 1,
      source: "manual" as const,
      ops: [
        {
          type: "add_row" as const,
          rowId: "drawing-import",
          ifAbsent: true,
          values: {
            description: "Measured cable",
            qty: 28.5,
            unit: "LF",
            itemKind: "equipment",
            unresolvedRates: "materialCost,laborMinutes",
          },
        },
      ],
    };
    const first = applySheetOpsToProject(input);
    await Promise.resolve();
    await Promise.resolve();
    const second = await applySheetOpsToProject(input);
    release();
    const retried = await first;
    const stored = JSON.parse(String(project().intakeSnapshot)) as DraftPayload;
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows[0]).toEqual(sheet().rows[0]);
    expect(stored.rows[1].qty).toBe(28.5);
    expect(project().fixtureCount).toBe(10);
    expect([...second.addedRowIds, ...retried.addedRowIds]).toEqual([
      "drawing-import",
    ]);
    const imported = db
      .all(schema.lineItems)
      .filter((r) => r.sheetRowId === "drawing-import");
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      kind: "equipment",
      unitPrice: null,
      materialCostPer: null,
      laborCostPer: null,
    });
  });
  it("both changes survive and the revision ends at N+2", async () => {
    const release = holdFirstSnapshotWrite();

    // A reads revision 1 and is parked on the very edge of its write.
    const first = applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [{ type: "set_sheet_field", field: "customer", value: "Acme LLC" }],
    });
    await Promise.resolve();
    await Promise.resolve();

    // B reads revision 1 too, and runs all the way through.
    await applySheetOpsToProject({
      projectId: 1,
      source: "lumen",
      ops: [{ type: "set_sheet_field", field: "city", value: "Evanston" }],
    });
    expect(project().sheetRevision).toBe(2);
    expect(project().city).toBe("Evanston");

    // A's compare-and-swap now finds revision 2 where it expected 1, so it
    // reloads and re-applies the same op to the sheet as it now stands.
    release();
    const result = await first;

    expect(result.sheetRevision).toBe(3);
    expect(project().sheetRevision).toBe(3);
    expect(project().projectedRevision).toBe(3);

    // The point of the whole exercise: neither change was lost.
    expect(project().customer).toBe("Acme LLC");
    expect(project().city).toBe("Evanston");

    const stored = JSON.parse(String(project().intakeSnapshot)) as DraftPayload;
    expect(stored.customer).toBe("Acme LLC");
    expect(stored.city).toBe("Evanston");
  });

  it("the loser writes nothing until it wins — one change-set per revision", async () => {
    const release = holdFirstSnapshotWrite();

    const first = applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [{ type: "set_sheet_field", field: "customer", value: "Acme LLC" }],
      description: "Edited the quote.",
    });
    await Promise.resolve();
    await Promise.resolve();

    await applySheetOpsToProject({
      projectId: 1,
      source: "lumen",
      ops: [{ type: "set_sheet_field", field: "city", value: "Evanston" }],
      description: "Applied a change proposed in chat.",
    });
    release();
    await first;

    /**
     * Two calls, two revisions, two change-sets — a losing attempt must not
     * leave a trace of a write that never happened.
     *
     * Counted by change-set, not by row: a save now records one row per
     * field it changed, so the number of rows is a property of the edit
     * rather than of how many times the swap was attempted. Both groups
     * carry their caller's headline plus the `customer`/`city` entry.
     */
    const audit = db.all(schema.quoteAuditLog);
    expect(new Set(audit.map((r) => r.changeSetId)).size).toBe(2);
    expect(
      audit.filter((r) => r.field === "customer" || r.field === "city"),
    ).toHaveLength(2);
  });

  it("gives up with a readable message rather than retrying forever", async () => {
    // Every swap loses: something else moves the revision on before each one.
    db.beforeUpdate = (table: string, values: Row) => {
      if (table === "projects" && values.intakeSnapshot != null) {
        const row = project();
        row.sheetRevision = Number(row.sheetRevision) + 1;
      }
    };

    await expect(
      applySheetOpsToProject({
        projectId: 1,
        source: "manual",
        ops: [{ type: "set_sheet_field", field: "customer", value: "Acme" }],
      }),
    ).rejects.toThrow(/Too many simultaneous changes/);
  });
});

describe("a whole-sheet replace racing a quote edit", () => {
  it("refuses the form and keeps the quote edit", async () => {
    const release = holdFirstSnapshotWrite();

    // The form passes the revision it loaded at, and it still matches when
    // the guard runs — this is the window the guard alone cannot close.
    const formSave = applySheetOpsToProject({
      projectId: 1,
      source: "form",
      ops: [],
      baseRevision: 1,
      replaceSheet: sheet({ customer: "From the form", rows: [] }),
    });
    await Promise.resolve();
    await Promise.resolve();

    await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [
        {
          type: "set_row_field",
          rowId: "row-1",
          field: "materialCost",
          value: 9,
        },
      ],
    });

    release();
    await expect(formSave).rejects.toBeInstanceOf(SheetChangedError);

    // The quote edit stands, and the form's whole-sheet replace is nowhere.
    expect(project().sheetRevision).toBe(2);
    expect(project().customer).toBe("Acme Property");
    const stored = JSON.parse(String(project().intakeSnapshot)) as DraftPayload;
    expect(stored.rows[0].materialCost).toBe(9);
  });

  it("still refuses a save whose baseRevision was already stale", async () => {
    // The pre-existing guard, unchanged: a form opened two revisions ago.
    await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [{ type: "set_sheet_field", field: "city", value: "Evanston" }],
    });

    await expect(
      applySheetOpsToProject({
        projectId: 1,
        source: "form",
        ops: [],
        baseRevision: 1,
        replaceSheet: sheet({ customer: "From the form" }),
      }),
    ).rejects.toBeInstanceOf(SheetChangedError);

    expect(project().sheetRevision).toBe(2);
    expect(project().city).toBe("Evanston");
  });
});

describe("an ordinary write is unaffected", () => {
  it("bumps the revision, rewrites the columns and projects the rows", async () => {
    const result = await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [{ type: "set_sheet_field", field: "customer", value: "Acme LLC" }],
    });

    expect(result.sheetRevision).toBe(2);
    expect(result.lineItemCount).toBe(1);
    expect(project().customer).toBe("Acme LLC");
    expect(db.all(schema.lineItems)).toHaveLength(1);
    expect(db.all(schema.lineItems)[0].sheetRowId).toBe("row-1");
  });
});
