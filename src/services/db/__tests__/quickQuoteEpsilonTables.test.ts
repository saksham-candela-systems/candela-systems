/**
 * Test Epsilon, second round: the exact stored (collapsed) request and the
 * clearly structured version of the same ten rows. Runs the SAME read path
 * the server uses (`readExtraction`) on model readings, then the real pricing
 * engine, then generate → reopen through the Step 2 service.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeQuote } from "@/lib/pricing";
import {
  type AiExtraction,
  type QuickQuoteIntake,
  type QuickQuotePayload,
  detectUnit,
  annotateTableUnits,
  mergeIntake,
} from "@/lib/quickQuote";
import {
  expectedTotals,
  financialInstructions,
  readExtraction,
  splitValidationNotes,
} from "@/lib/quickQuoteInstructions";
import { buildProposalSheet, proposalBlockers } from "@/lib/quickQuoteProposal";
import { classifyQuoteIntent } from "@/lib/quoteIntent";
import { projectLineItems } from "@/lib/sheetModel";
import * as schema from "@/server/db/schema";
import {
  TEST_EPSILON_COLLAPSED as COLLAPSED,
  TEST_EPSILON_DATASET as ROWS,
  TEST_EPSILON_STRUCTURED as STRUCTURED,
} from "@/test/testEpsilon";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown, created: 0 }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/researchOwner", () => ({
  requireResearchOwner: async () => ({
    ownerKey: "dana@example.com",
    ownerName: "Dana",
  }),
}));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana",
    email: "dana@example.com",
  }),
  getViewerIdentity: async () => ({
    authenticated: true,
    name: "Dana",
    email: "dana@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  ...(await import("./fakeSql")),
}));
vi.mock("@/services/ai/quickQuoteWording", () => ({
  generateScopeWording: async () => ({
    text: "Standard scope.",
    source: "standard",
  }),
}));
vi.mock("@/services/db/projectService", () => ({
  deleteProject: vi.fn(async () => ({})),
}));
vi.mock("@/services/db/projectIntakeService", () => ({
  createProjectFromIntake: async ({
    data,
  }: {
    data: { intakeSnapshot: never; customer: string; name: string };
  }) => {
    holder.created++;
    const db = holder.db as FakeDb;
    const [p] = await db
      .insert(schema.projects)
      .values({
        name: data.name,
        customer: data.customer,
        model: "turnkey",
        intakeSnapshot: JSON.stringify(data.intakeSnapshot),
      })
      .returning();
    const [q] = await db
      .insert(schema.quotes)
      .values({
        projectId: p.id,
        quoteNumber: "Q-00100",
        status: "draft",
        sentAt: null,
      })
      .returning();
    await db.insert(schema.lineItems).values(
      projectLineItems(data.intakeSnapshot).map((li) => ({
        ...li,
        quoteId: q.id,
      })),
    );
    return {
      projectId: p.id as number,
      quoteId: q.id as number,
      referenceCode: "X",
    };
  },
}));

import { generateQuickQuoteProposal } from "@/services/db/quickQuoteProposalService";

const SETTINGS = {
  materialMarkupPct: "0.15", // the workspace default that must NOT apply
  depositPct: "0.3",
  incentivePerWatt: "0.8",
  energyRatePerKwh: "0.12",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1",
};

type Reading = AiExtraction["lines"][number];
/** A model reading of the ten rows: right values, units it couldn't see. */
const reading = (
  override: (r: Reading, i: number) => Reading = (r) => r,
): AiExtraction => ({
  customer: "Test Epsilon",
  projectName: "Facility Lighting Upgrade",
  location: "789 Industrial Drive, Chicago, Illinois",
  scope: "turnkey",
  lines: ROWS.map((r, i) =>
    override(
      {
        existingFixture: r.existing,
        product: r.product,
        quantity: r.qty,
        material: { amount: r.material, unit: "unknown" },
        labor: { amount: r.labor, unit: null },
      },
      i,
    ),
  ),
  requirements: [
    "Zero material markup",
    "Zero labor markup",
    "No tax",
    "No incentives",
    "No additional costs",
    "Do not send the proposal.",
  ],
  exclusions: ["Disposal", "Rewiring", "Lift rental"],
  questions: [],
});

const read = (request: string, ai: AiExtraction) =>
  readExtraction({ request, clarifications: [], context: [], ai });

function totals(i: QuickQuoteIntake) {
  const built = buildProposalSheet(i, {
    estimatorName: "",
    estimatorEmail: "",
    quickQuoteRef: "t",
    request: "r",
  });
  return computeQuote(projectLineItems(built.sheet), SETTINGS, "turnkey");
}

function expectTenRows(i: QuickQuoteIntake) {
  expect(i.lines).toHaveLength(10);
  expect(i.lines.reduce((n, l) => n + (l.quantity ?? 0), 0)).toBe(97);
  i.lines.forEach((l, k) => {
    expect(l).toMatchObject({
      existingFixture: ROWS[k].existing,
      product: ROWS[k].product,
      quantity: ROWS[k].qty,
      material: {
        amount: ROWS[k].material,
        unit: "per_fixture",
        source: "user",
      },
      labor: { amount: ROWS[k].labor, unit: "per_fixture", source: "user" },
    });
  });
}

describe("validation notes stay out of the inputs", () => {
  it("splits the exact stored request at its first validation heading", () => {
    const { inputs, validation } = splitValidationNotes(COLLAPSED);
    expect(inputs).toContain("Zero material markup");
    expect(inputs).not.toMatch(/Total Material|\$10,090|Expected Proposal/);
    expect(validation).toMatch(/^Expected/);
    expect(expectedTotals(validation)).toEqual({
      fixtures: 97,
      material: 10090,
      labor: 4005,
      total: 14095,
    });
  });

  it("a model line made from expected totals can't be grounded (its amounts aren't in the inputs)", () => {
    const ai = reading();
    ai.lines.push({
      existingFixture: null,
      product: "Total Material",
      quantity: 97,
      material: { amount: 10090, unit: "total" },
      labor: { amount: 4005, unit: "total" },
    });
    const i = read(COLLAPSED, ai);
    expect(i.lines).toHaveLength(10);
  });

  it("still routes the exact stored request into Quick Quote", () => {
    expect(classifyQuoteIntent(COLLAPSED).kind).toBe("create");
  });
});

describe("financial instructions become real pricing", () => {
  it("reads zero markup, no tax, no incentives, no additional costs", () => {
    for (const text of [splitValidationNotes(COLLAPSED).inputs, STRUCTURED]) {
      expect(financialInstructions(splitValidationNotes(text).inputs)).toEqual({
        pricing: {
          markupPct: 0,
          markupSource: "user",
          laborMarkupPct: 0,
          salesTaxPct: 0,
          taxSource: "user",
          incentives: "none",
          additionalCosts: "none",
        },
        unsupported: [],
      });
    }
    expect(financialInstructions("0% material markup").pricing).toMatchObject({
      markupPct: 0,
      markupSource: "user",
    });
    expect(
      financialInstructions("material markup of 12%").pricing,
    ).toMatchObject({ markupPct: 12 });
    expect(financialInstructions("labor markup 10%").unsupported[0]).toMatch(
      /10% labor markup/,
    );
  });

  it("zero survives a later correction that says nothing about markup", () => {
    const first = read(STRUCTURED, reading());
    const fix = readExtraction({
      request: STRUCTURED,
      clarifications: ["Product C is 12 fixtures"],
      context: [],
      ai: { ...reading(), lines: [] },
    });
    const merged = mergeIntake(first, fix);
    expect(merged.pricing).toMatchObject({
      markupPct: 0,
      markupSource: "user",
      salesTaxPct: 0,
    });
    const roundTrip = JSON.parse(JSON.stringify(merged)) as QuickQuoteIntake;
    expect(roundTrip.pricing?.markupPct).toBe(0);
  });
});

describe("table header units", () => {
  it("applies each header only to its own column", () => {
    const t =
      "Fixture | Qty | Material / Fixture | Labor $/hr | Freight total\nTroffer | 10 | 120 | 45 | 300";
    const a = annotateTableUnits(t);
    expect(detectUnit(a, 120)).toBe("per_fixture");
    expect(detectUnit(a, 45)).toBe("per_hour");
    expect(detectUnit(a, 300)).toBe("total");
    expect(detectUnit(a, 10)).toBe("unknown"); // quantity column has no unit
    const tabs =
      "Fixture\tQty\tMaterial each\tLabor per fixture\nTroffer\t10\t$120\t$45";
    expect(detectUnit(annotateTableUnits(tabs), 120)).toBe("per_fixture");
    expect(detectUnit(annotateTableUnits(tabs), 45)).toBe("per_fixture");
  });
});

describe("clearly structured input", () => {
  it("extracts ten paired rows with per-fixture units and no questions", () => {
    const i = read(STRUCTURED, reading());
    expectTenRows(i);
    expect(i.questions).toEqual([]);
    expect(i.notices ?? []).toEqual([]);
    expect(i.pricing).toMatchObject({ markupPct: 0, markupSource: "user" });
    expect(proposalBlockers(i)).toEqual([]);
    const q = totals(i);
    expect(q.materialCost).toBeCloseTo(10090, 6);
    expect(q.materials).toBeCloseTo(10090, 6); // 0% from the user, not the 15% default
    expect(q.labor).toBeCloseTo(4005, 6);
    expect(q.incentive).toBe(0);
    expect(q.net).toBeCloseTo(14095, 6);
  });
});

describe("the exact collapsed input", () => {
  it("reads every row from its own text with header units; only the one boundary the text leaves open is asked", () => {
    const i = read(COLLAPSED, reading());
    expect(i.lines).toHaveLength(10);
    // "…$45" + "2" + "2x2 Fluorescent Panel" can also be read as "$452" +
    // "2" + "x2 Fluorescent Panel": the row number doesn't settle it, so row
    // 1's labor stays open (with both readings) instead of trusting the
    // model's split. Every other value has exactly one reading.
    expect(i.lines[0].labor.amount).toBeNull();
    expect(i.lines[0].evidence?.labor?.candidates).toEqual([45, 452]);
    expect(
      i.questions.find((q) => q.field === "lines.0.labor")?.question,
    ).toContain("labor $45.00 or $452.00");
    i.lines.forEach((l, k) => {
      expect(l).toMatchObject({
        existingFixture: ROWS[k].existing,
        product: ROWS[k].product,
        quantity: ROWS[k].qty,
        material: { amount: ROWS[k].material, unit: "per_fixture" },
      });
      if (k > 0)
        expect(l.labor).toMatchObject({
          amount: ROWS[k].labor,
          unit: "per_fixture",
        });
    });
    // Once the user confirms $45, the reading is complete and exact.
    const fixed = readExtraction({
      request: COLLAPSED,
      clarifications: [
        "Product A – 2x4 LED Retrofit labor is $45 per fixture.",
      ],
      context: [],
      ai: reading(),
    });
    expectTenRows(fixed);
  });

  it("refuses a misread amount and asks for separated rows instead of dropping or guessing", () => {
    // "$4522x2…" misread as $452 for Product A
    const i = read(
      COLLAPSED,
      reading((r, k) =>
        k === 0 ? { ...r, labor: { amount: 452, unit: null } } : r,
      ),
    );
    const table = i.questions.find((q) => q.field === "table");
    expect(table?.question).toMatch(
      /lost its column separators.*Product A – 2x4 LED Retrofit.*Paste the table again/,
    );
    expect(i.lines[0].labor.amount).toBeNull(); // not kept, not guessed
    expect(proposalBlockers(i).length).toBeGreaterThan(0);
  });

  it("asks when a run-together table has no row numbers and a boundary is ambiguous", () => {
    // The same rows run together WITHOUT row numbers.
    const header =
      "Existing Fixture TypeReplacement ProductQtyMaterial Cost / FixtureInstallation Labor / Fixture";
    const body = ROWS.map(
      (r) => `${r.existing}${r.product}${r.qty}$${r.material}$${r.labor}`,
    ).join("");
    const text = `Create a draft turnkey proposal for Test Epsilon.\n${header}${body}\nZero material markup`;
    const i = read(text, reading());
    // "…$45" + "2x2 Fluorescent Panel" could be "$452" + "x2 …": must ask.
    expect(i.questions.some((q) => q.field === "table")).toBe(true);
    expect(i.lines[0].labor.amount).toBeNull();
  });
});

describe("generate → reopen", () => {
  let db: FakeDb;
  beforeEach(() => {
    holder.created = 0;
    db = new FakeDb({
      projects: schema.projects,
      quotes: schema.quotes,
      lineItems: schema.lineItems,
      quickQuoteDrafts: schema.quickQuoteDrafts,
    });
    holder.db = db;
  });

  it("generates one unsent editable draft at 0% markup and reopens with every value", async () => {
    const intake = read(STRUCTURED, reading());
    const payload: QuickQuotePayload = {
      version: 1,
      request: STRUCTURED,
      clarifications: [],
      intake,
      defaults: [],
    };
    const key = "lumen-0123456789abcdef0123456789abcdef01234567";
    db.seed(schema.quickQuoteDrafts, [
      {
        id: 9,
        ownerKey: "dana@example.com",
        ownerName: "Dana",
        clientRequestId: key,
        title: "t",
        status: "ready_for_proposal",
        request: STRUCTURED,
        payload: JSON.stringify(payload),
        payloadVersion: 1,
        projectId: null,
        quoteId: null,
        generationStatus: "idle",
        generationStartedAt: null,
        wordingSource: null,
        generatedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    expect(db.all(schema.projects)).toHaveLength(0); // nothing before Generate

    await generateQuickQuoteProposal({
      data: { id: 9, clientRequestId: key, payload },
    });
    await generateQuickQuoteProposal({
      data: { id: 9, clientRequestId: key, payload },
    });
    expect(holder.created).toBe(1);
    expect(db.one(schema.quotes)).toMatchObject({
      status: "draft",
      sentAt: null,
    });

    const lines = db
      .all(schema.lineItems)
      .filter((li) => li.kind === "fixture");
    expect(lines).toHaveLength(10);
    expect(lines.every((li) => li.materialMarkupPct === "0.0000")).toBe(true);
    expect(
      db.all(schema.lineItems).filter((li) => li.kind === "equipment"),
    ).toEqual([]);
    expect(computeQuote(lines as never, SETTINGS, "turnkey").net).toBeCloseTo(
      14095,
      6,
    );
    const snapshot = JSON.parse(String(db.one(schema.projects).intakeSnapshot));
    expect(snapshot).toMatchObject({
      salesTaxPct: 0,
      incentivesEnabled: false,
      additionalItems: [],
    });

    const reopened = JSON.parse(
      String(db.one(schema.quickQuoteDrafts).payload),
    ) as QuickQuotePayload;
    expectTenRows(reopened.intake);
    expect(reopened.intake.pricing).toMatchObject({
      markupPct: 0,
      markupSource: "user",
      salesTaxPct: 0,
      taxSource: "user",
      laborMarkupPct: 0,
      incentives: "none",
      additionalCosts: "none",
    });
    expect(totals(reopened.intake).net).toBeCloseTo(14095, 6);
  });
});
