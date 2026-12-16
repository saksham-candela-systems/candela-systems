/**
 * src/services/db/__tests__/auditIdentity.test.ts
 *
 * The audit log has to say who actually made a change.
 *
 * `applySheetOpsFromClient` and `applyAllProposals` both took `userName`
 * from the request body and wrote it straight to
 * `quote_audit_log` — which is also the name the next person reads in
 * "Changed on the quote by <name>" when their form save is refused. A client
 * choosing that value can pin its own edit on a colleague, so it now comes
 * from the session: the same access lookup that granted permission to be
 * here.
 *
 * The parameter is still accepted, and still ignored, so a tab left open
 * across the release does not error.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftPayload } from "@/services/db/draftService";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  viewerName: "Dana Reyes" as string | null,
}));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: holder.viewerName,
    email: "dana@example.com",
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
const { applySheetOpsFromClient } = await import(
  "@/services/db/sheetWriteService"
);

function sheet(): DraftPayload {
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
    rows: [],
    additionalItems: [],
    attachedFiles: [],
  } as DraftPayload;
}

let db: InstanceType<typeof FakeDb>;

beforeEach(() => {
  holder.viewerName = "Dana Reyes";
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
      name: "Wacker Dr Retrofit",
      customer: "Acme Property",
      address: "100 N Wacker Dr",
      city: "Chicago",
      state: "IL",
      model: "turnkey",
      additionalItems: "[]",
      intakeSnapshot: JSON.stringify(sheet()),
      intakeSnapshotVersion: 3,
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
      depositPct: "0.3000",
      incentivePerWatt: "0.8000",
      energyRatePerKwh: "0.12300",
      annualOperatingHours: 4160,
      madeInIllinoisBonusPct: "0.1000",
    },
  ]);
});

describe("applySheetOpsFromClient", () => {
  it("stamps the audit row with the signed-in user", async () => {
    await applySheetOpsFromClient({
      data: {
        projectId: 1,
        ops: [{ type: "set_sheet_field", field: "customer", value: "Acme" }],
      },
    });

    expect(db.one(schema.quoteAuditLog).userName).toBe("Dana Reyes");
  });

  it("ignores a name supplied by the request body", async () => {
    await applySheetOpsFromClient({
      data: {
        projectId: 1,
        ops: [{ type: "set_sheet_field", field: "customer", value: "Acme" }],
        // What an older tab — or a forged request — sends.
        userName: "Somebody Else",
      },
    });

    expect(db.one(schema.quoteAuditLog).userName).toBe("Dana Reyes");
  });

  it("does not error when an older tab still sends the field", async () => {
    await expect(
      applySheetOpsFromClient({
        data: {
          projectId: 1,
          ops: [{ type: "set_sheet_field", field: "city", value: "Evanston" }],
          userName: "Somebody Else",
        },
      }),
    ).resolves.toMatchObject({ sheetRevision: 2 });
  });

  it("records no name rather than a claimed one when the session has none", async () => {
    holder.viewerName = null;

    await applySheetOpsFromClient({
      data: {
        projectId: 1,
        ops: [{ type: "set_sheet_field", field: "customer", value: "Acme" }],
        userName: "Somebody Else",
      },
    });

    expect(db.one(schema.quoteAuditLog).userName).toBeNull();
  });
});
