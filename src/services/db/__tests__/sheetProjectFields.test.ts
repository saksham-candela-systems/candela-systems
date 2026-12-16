/**
 * src/services/db/__tests__/sheetProjectFields.test.ts
 *
 * Two regressions that share a cause — a project column written outside the
 * sheet write path, or written by it without enough information to be
 * recognised again.
 *
 *  1. Name, customer, address, city and state are `SHEET_FIELDS`, and
 *     `projectColumnsFromSheet` rewrites their columns from the snapshot on
 *     every write. Editing them straight on `projects` meant a rename on the
 *     quote was undone by the next line change or approved chat edit.
 *  2. `projects.additional_items` was written without each item's id, so
 *     anything rebuilding the sheet from those columns had to invent one —
 *     and an invented id matches no line's `sheet_row_id`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { additionalRowId } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";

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
const { applySheetOpsToProject } = await import(
  "@/services/db/sheetWriteService"
);
const { reconstructIntakeSnapshot } = await import(
  "@/services/db/projectIntakeService"
);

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

function seed(payload: DraftPayload): void {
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
      internalLaborRate: "100.00",
      materialSupplyMode: "material_supply",
      additionalItems: "[]",
      intakeSnapshot: JSON.stringify(payload),
      intakeSnapshotVersion: 3,
      sheetRevision: 1,
      projectedRevision: 1,
    },
  ]);
  db.seed(schema.quotes, [
    {
      id: 1,
      projectId: 1,
      quoteNumber: "Q-00001",
      customColumns: "[]",
      estimatorName: "Dana",
      estimatorEmail: "dana@example.com",
    },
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
}

const project = () => db.one(schema.projects);

describe("project details edited on the quote", () => {
  beforeEach(() => {
    seed(sheet());
  });

  it("reaches the project columns through the sheet", async () => {
    await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [
        { type: "set_sheet_field", field: "projectName", value: "Wacker Ph2" },
        { type: "set_sheet_field", field: "customer", value: "Acme LLC" },
        { type: "set_sheet_field", field: "address", value: "200 S Wacker" },
        { type: "set_sheet_field", field: "city", value: "Evanston" },
        { type: "set_sheet_field", field: "state", value: "WI" },
      ],
    });

    expect(project().name).toBe("Wacker Ph2");
    expect(project().customer).toBe("Acme LLC");
    expect(project().address).toBe("200 S Wacker");
    expect(project().city).toBe("Evanston");
    expect(project().state).toBe("WI");
  });

  it("survives the next sheet write — the actual reported bug", async () => {
    await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [
        { type: "set_sheet_field", field: "projectName", value: "Wacker Ph2" },
        { type: "set_sheet_field", field: "address", value: "200 S Wacker" },
      ],
    });

    // Anything at all that writes the sheet: a line edit here, an approved
    // Lumen change in the field. This is the step that used to revert them.
    await applySheetOpsToProject({
      projectId: 1,
      source: "lumen",
      ops: [
        {
          type: "set_row_field",
          rowId: "row-1",
          field: "materialCost",
          value: 9,
        },
      ],
    });

    expect(project().name).toBe("Wacker Ph2");
    expect(project().address).toBe("200 S Wacker");

    // And the form, which reads the snapshot, agrees with the column.
    const stored = JSON.parse(String(project().intakeSnapshot)) as DraftPayload;
    expect(stored.projectName).toBe("Wacker Ph2");
    expect(stored.address).toBe("200 S Wacker");
  });

  it("is one sheet revision for the whole save", async () => {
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
        { type: "set_sheet_field", field: "customer", value: "Acme LLC" },
      ],
    });

    // One save, one revision, one change-set — not one per concern.
    expect(project().sheetRevision).toBe(2);
    const audit = db.all(schema.quoteAuditLog);
    expect(new Set(audit.map((r) => r.changeSetId)).size).toBe(1);

    /**
     * And within that one group, one entry per thing that changed, each
     * carrying what the field said before and what it says now. This is the
     * whole point: a history reading "2 changes to the costing sheet" cannot
     * answer the question anybody opens it to ask.
     */
    const customer = audit.find((r) => r.field === "customer");
    expect(customer?.oldValue).toBe("Acme Property");
    expect(customer?.newValue).toBe("Acme LLC");
    const material = audit.find((r) => r.field === "materialCost");
    expect(material?.oldValue).toBe("$40.00");
    expect(material?.newValue).toBe("$9.00");
  });
});

describe("additional items keep their id", () => {
  const withItem = () =>
    sheet({
      additionalItems: [
        { id: "item-7", label: "Lift rental", amount: 1500, notes: "One week" },
      ],
    });

  beforeEach(() => {
    seed(withItem());
  });

  it("persists the id into projects.additional_items", async () => {
    await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [{ type: "set_sheet_field", field: "customer", value: "Acme LLC" }],
    });

    const stored = JSON.parse(String(project().additionalItems)) as {
      id?: string;
      label: string;
      amount: number;
      notes: string | null;
    }[];
    expect(stored).toEqual([
      { id: "item-7", label: "Lift rental", amount: 1500, notes: "One week" },
    ]);
  });

  it("gives the rebuilt sheet the id the line item is keyed by", async () => {
    await applySheetOpsToProject({
      projectId: 1,
      source: "manual",
      ops: [{ type: "set_sheet_field", field: "customer", value: "Acme LLC" }],
    });

    const items = db.all(schema.lineItems);
    const equipment = items.find((row) => row.kind === "equipment");
    expect(equipment?.sheetRowId).toBe(additionalRowId("item-7"));

    const rebuilt = reconstructIntakeSnapshot(
      project() as never,
      db.one(schema.quotes) as never,
      items as never,
    );

    expect(rebuilt.additionalItems[0].id).toBe("item-7");
    // The whole point: the rebuilt row and the stored line item match, so a
    // projection from it updates that line instead of replacing it.
    expect(additionalRowId(rebuilt.additionalItems[0].id)).toBe(
      equipment?.sheetRowId,
    );
  });

  it("still falls back to a positional id for rows written before this", async () => {
    // A project saved by the old code: the JSON has no id at all.
    project().additionalItems = JSON.stringify([
      { label: "Lift rental", amount: 1500, notes: "One week" },
    ]);

    const rebuilt = reconstructIntakeSnapshot(
      project() as never,
      db.one(schema.quotes) as never,
      [] as never,
    );

    expect(rebuilt.additionalItems[0].id).toBe("item-stored-0");
  });
});
