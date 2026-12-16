/**
 * src/services/db/__tests__/projectWriteGuard.test.ts
 *
 * `updateProject` used to spread a client-supplied `Partial<NewProject>`
 * straight into `.set()` — the same open side door that was closed on
 * `line_items`. Any editor could overwrite `intake_snapshot`,
 * `sheet_revision`, `projected_revision`, `reference_code` or any column the
 * costing sheet derives, going round the single write path entirely.
 *
 * Every one of those names is refused here by name, so the rule cannot rot
 * quietly: adding a sheet-owned column without adding it to the whitelist's
 * "owned" list fails this suite rather than shipping a second writer.
 */

import { describe, expect, it, vi } from "vitest";
import { SHEET_FIELDS } from "@/lib/sheetModel";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  updated: [] as unknown[],
}));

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

const { updateProject, assertEditableProjectFields, PROJECT_EDITABLE_FIELDS } =
  await import("@/services/db/projectService");

/**
 * The sheet's own bookkeeping columns, named individually so this reads as
 * the list in the brief rather than as whatever the implementation happens
 * to contain.
 */
const BOOKKEEPING = [
  "intakeSnapshot",
  "intakeSnapshotVersion",
  "sheetRevision",
  "projectedRevision",
  "sheetReconciledAt",
  "referenceCode",
];

/** The `projects` columns `projectColumnsFromSheet` rewrites on every write. */
const SHEET_OWNED_COLUMNS = [
  "name",
  "customer",
  "address",
  "buildingUnit",
  "city",
  "state",
  "postalCode",
  "country",
  "model",
  "fixtureCount",
  "notes",
  "internalLaborRate",
  "materialSupplyMode",
  "incentivesEnabled",
  "incentiveAmount",
  "incentiveProgramName",
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  "equipmentBudget",
  "equipmentBudgetNotes",
  "dumpsterBudget",
  "dumpsterBudgetNotes",
  "sampleBudget",
  "sampleBudgetNotes",
  "miscCostsBudget",
  "miscCostsNotes",
  "additionalItems",
];

describe("updateProject refuses everything the sheet owns", () => {
  it.each([...SHEET_FIELDS])("refuses the sheet field %s", (field) => {
    expect(() => assertEditableProjectFields({ [field]: "x" })).toThrow(
      /owned by the costing sheet/,
    );
  });

  it.each(SHEET_OWNED_COLUMNS)("refuses the derived column %s", (field) => {
    expect(() => assertEditableProjectFields({ [field]: "x" })).toThrow(
      /owned by the costing sheet/,
    );
  });

  it.each(BOOKKEEPING)("refuses the bookkeeping column %s", (field) => {
    expect(() => assertEditableProjectFields({ [field]: "x" })).toThrow(
      new RegExp(field),
    );
  });

  it("names the offending field, so the message is actionable", () => {
    expect(() => assertEditableProjectFields({ customer: "Acme" })).toThrow(
      "customer is owned by the costing sheet — change it on the form or through a sheet op",
    );
  });

  it("refuses a field it has never heard of rather than passing it through", () => {
    expect(() => assertEditableProjectFields({ whatever: 1 })).toThrow(
      /whatever cannot be changed/,
    );
  });

  it("names every offender at once, not just the first", () => {
    expect(() =>
      assertEditableProjectFields({ customer: "a", sheetRevision: 9 }),
    ).toThrow(/customer.*sheetRevision/s);
  });
});

describe("updateProject still writes the fields the sheet does not own", () => {
  it("accepts exactly the six project-only fields", () => {
    const all = Object.fromEntries(
      PROJECT_EDITABLE_FIELDS.map((f) => [f, "value"]),
    );
    expect(() => assertEditableProjectFields(all)).not.toThrow();
  });

  it("persists them and leaves the sheet-owned columns alone", async () => {
    const { FakeDb } = await import("./fakeDb");
    const schema = await import("@/server/db/schema");
    const db = new FakeDb({
      projects: schema.projects,
      quotes: schema.quotes,
      quote_audit_log: schema.quoteAuditLog,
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
        sheetRevision: 4,
        intakeSnapshot: "{}",
        contactPerson: null,
        scope: null,
      },
    ]);
    db.seed(schema.quotes, [{ id: 7, projectId: 1, quoteNumber: "Q-00001" }]);

    await updateProject({
      data: {
        id: 1,
        data: { contactPerson: "Sam", scope: "Warehouse relamp" },
      },
    });

    const row = db.one(schema.projects);
    expect(row.contactPerson).toBe("Sam");
    expect(row.scope).toBe("Warehouse relamp");
    // Untouched, because the sheet owns them.
    expect(row.name).toBe("Wacker Dr Retrofit");
    expect(row.customer).toBe("Acme Property");
    expect(row.sheetRevision).toBe(4);
    expect(row.intakeSnapshot).toBe("{}");

    /**
     * And both changes are in the quote's history with what they used to say.
     * These six are the only project fields the sheet write does not log, so
     * if this path stops logging them they are recorded nowhere at all.
     */
    const audit = db.all(schema.quoteAuditLog);
    expect(new Set(audit.map((r) => r.changeSetId)).size).toBe(1);
    const contact = audit.find((r) => r.field === "contactPerson");
    expect(contact?.oldValue).toBe("—");
    expect(contact?.newValue).toBe("Sam");
    expect(audit.find((r) => r.field === "scope")?.newValue).toBe(
      "Warehouse relamp",
    );
  });

  it("refuses the whole call rather than writing the allowed half", async () => {
    const { FakeDb } = await import("./fakeDb");
    const schema = await import("@/server/db/schema");
    const db = new FakeDb({ projects: schema.projects });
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
      },
    ]);

    await expect(
      updateProject({
        data: {
          id: 1,
          // `scope` is allowed, `customer` is not. A partial write would
          // leave the caller thinking the rename worked.
          data: { scope: "ok", customer: "Hijacked" } as never,
        },
      }),
    ).rejects.toThrow(/customer is owned by the costing sheet/);

    const row = db.one(schema.projects);
    expect(row.customer).toBe("Acme Property");
    expect(row.scope).toBeUndefined();
  });
});
