/**
 * Step 3 end to end against the in-memory store: search a previous quote,
 * preview + apply it, generate through the Step 2 path, generate again —
 * and check the source quote never changed and only one project exists.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QuickQuotePayload } from "@/lib/quickQuote";
import { emptyIntake } from "@/lib/quickQuote";
import {
  applySourcePlan,
  buildSourcePlan,
  defaultChoices,
} from "@/lib/quickQuoteSource";
import * as schema from "@/server/db/schema";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  owner: { ownerKey: "dana@example.com", ownerName: "Dana" },
  created: 0,
}));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/researchOwner", () => ({
  requireResearchOwner: async () => holder.owner,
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
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});
vi.mock("@/services/ai/quickQuoteWording", () => ({
  generateScopeWording: async () => ({
    text: "Standard scope.",
    source: "standard",
  }),
}));
vi.mock("@/services/db/projectService", () => ({
  deleteProject: vi.fn(async () => ({})),
}));
// The established creation path, reduced to its writes: one project, one
// quote, and the sheet projected into line items exactly as the real one does.
vi.mock("@/services/db/projectIntakeService", () => ({
  createProjectFromIntake: async ({
    data,
  }: {
    data: { intakeSnapshot: never; customer: string; name: string };
  }) => {
    holder.created++;
    const db = holder.db as FakeDb;
    const { projectLineItems } = await import("@/lib/sheetModel");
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
        quoteNumber: `Q-${String(p.id).padStart(5, "0")}`,
        status: "draft",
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
import { searchSourceQuotes } from "@/services/db/quickQuoteSourceService";

let db: FakeDb;
const SOURCE_SENT = new Date("2026-03-02T00:00:00.000Z");

beforeEach(() => {
  holder.created = 0;
  holder.owner = { ownerKey: "dana@example.com", ownerName: "Dana" };
  db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    quickQuoteDrafts: schema.quickQuoteDrafts,
  });
  holder.db = db;
  db.seed(schema.projects, [
    {
      id: 1,
      name: "ABC Plant relamp",
      customer: "ABC Manufacturing",
      model: "turnkey",
      scope: "Turnkey",
      salesTaxPct: "10.25",
      incentivesEnabled: true,
      incentivePerWatt: null,
      energyRatePerKwh: null,
      annualOperatingHours: null,
      intakeSnapshot: null,
    },
    {
      id: 2,
      name: "Globex office",
      customer: "Globex",
      model: "labor",
      scope: null,
      salesTaxPct: null,
      incentivesEnabled: false,
      incentivePerWatt: null,
      energyRatePerKwh: null,
      annualOperatingHours: null,
      intakeSnapshot: null,
    },
  ]);
  db.seed(schema.quotes, [
    {
      id: 1,
      projectId: 1,
      quoteNumber: "Q-00018",
      status: "sent",
      sentAt: SOURCE_SENT,
      createdAt: new Date("2026-02-20"),
    },
    {
      id: 2,
      projectId: 2,
      quoteNumber: "Q-00030",
      status: "draft",
      sentAt: null,
      createdAt: new Date("2026-04-01"),
    },
  ]);
  db.seed(schema.lineItems, [
    {
      id: 1,
      quoteId: 1,
      kind: "fixture",
      sortOrder: 0,
      sheetRowId: "r1",
      description: "Product X 2x4 troffer",
      ledRetrofit: null,
      qty: 120,
      materialCostPer: "110",
      laborCostPer: "40",
      materialMarkupPct: "0.2",
      incentivePerFixture: "5",
      unitPriceOverride: null,
    },
    {
      id: 2,
      quoteId: 1,
      kind: "equipment",
      sortOrder: 1,
      sheetRowId: "budget:equipment",
      description: "Lift rental",
      ledRetrofit: null,
      qty: 1,
      materialCostPer: null,
      laborCostPer: null,
      materialMarkupPct: null,
      incentivePerFixture: null,
      unitPriceOverride: null,
    },
    {
      id: 3,
      quoteId: 2,
      kind: "fixture",
      sortOrder: 0,
      sheetRowId: "g1",
      description: "Wall pack",
      ledRetrofit: null,
      qty: 12,
      materialCostPer: null,
      laborCostPer: "55",
      materialMarkupPct: null,
      incentivePerFixture: null,
      unitPriceOverride: null,
    },
  ]);
});

function seedDraft(payload: QuickQuotePayload, ownerKey = "dana@example.com") {
  db.seed(schema.quickQuoteDrafts, [
    {
      id: 7,
      ownerKey,
      ownerName: "Dana",
      clientRequestId: "lumen-0123456789abcdef0123456789abcdef01234567",
      title: "t",
      status: "incomplete",
      request: payload.request,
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
}

const reviewed = () => ({
  ...emptyIntake(),
  customer: { value: "New Co", source: "user" as const },
  projectName: { value: "New Co retrofit", source: "user" as const },
  location: { value: "Joliet, IL", source: "user" as const },
  scope: { value: "turnkey" as const, source: "user" as const },
  pricing: { markupPct: 0, markupSource: "user" as const, salesTaxPct: null },
  sourceQuote: { status: "pending_selection" as const, ref: "Q-00018" },
  lines: [
    {
      id: "l1",
      product: null,
      quantity: 100,
      material: { amount: null, unit: null, source: "missing" as const },
      labor: {
        amount: 45,
        unit: "per_fixture" as const,
        source: "user" as const,
      },
    },
  ],
});

describe("Quick Quote source flow", () => {
  it("search is read-only, finds the quote and lists what won't be inherited", async () => {
    const before = structuredClone([
      db.all(schema.projects),
      db.all(schema.quotes),
      db.all(schema.lineItems),
    ]);
    const r = await searchSourceQuotes({
      data: { intake: reviewed(), query: "Q-00018" },
    });
    expect(r.candidates).toHaveLength(1);
    const c = r.candidates[0];
    expect(c).toMatchObject({
      quoteNumber: "Q-00018",
      dateLabel: "sent",
      date: SOURCE_SENT.toISOString(),
    });
    expect(c.lines.map((l) => l.description)).toEqual([
      "Product X 2x4 troffer",
    ]); // equipment not offered
    expect(c.notInherited).toEqual(
      expect.arrayContaining([
        "Sales tax 10.25%",
        "Incentives",
        "Material markup 20%",
      ]),
    );
    expect(c).not.toHaveProperty("address");
    expect([
      db.all(schema.projects),
      db.all(schema.quotes),
      db.all(schema.lineItems),
    ]).toEqual(before);

    const none = await searchSourceQuotes({
      data: { intake: reviewed(), query: "Initech" },
    });
    expect(none.candidates).toEqual([]);
  });

  it("applies the source to the intake, generates one draft, and leaves the source unchanged", async () => {
    const intake = reviewed();
    const { candidates } = await searchSourceQuotes({
      data: { intake, query: "Q-00018" },
    });
    const plan = buildSourcePlan(intake, candidates[0]);
    const choices = {
      ...defaultChoices(plan),
      mappings: { l1: "r1" },
      usePrices: true,
    };
    const merged = applySourcePlan(intake, candidates[0], plan, choices);

    // Stored draft is OLDER (quantity 50); the request carries the latest edit (100).
    const stale: QuickQuotePayload = {
      version: 1,
      request: "Use Q-00018 to create a new proposal for 100 fixtures",
      clarifications: [],
      intake: {
        ...merged,
        lines: merged.lines.map((l) => ({ ...l, quantity: 50 })),
      },
      defaults: [],
      origin: "lumen",
    };
    seedDraft(stale);
    const sourceBefore = structuredClone([
      db.all(schema.projects),
      db.all(schema.quotes),
      db.all(schema.lineItems),
    ]);
    const latest: QuickQuotePayload = { ...stale, intake: merged };
    const input = {
      id: 7,
      clientRequestId: "lumen-0123456789abcdef0123456789abcdef01234567",
      payload: latest,
    };

    const first = await generateQuickQuoteProposal({ data: input });
    expect(first.alreadyGenerated).toBe(false);
    const second = await generateQuickQuoteProposal({ data: input });
    expect(second).toMatchObject({
      alreadyGenerated: true,
      projectId: first.projectId,
      quoteId: first.quoteId,
    });
    expect(holder.created).toBe(1);
    expect(db.all(schema.projects)).toHaveLength(3);

    const newLines = db
      .all(schema.lineItems)
      .filter((li) => li.quoteId === first.quoteId);
    expect(newLines).toHaveLength(1);
    expect(newLines[0]).toMatchObject({
      description: "Product X 2x4 troffer",
      qty: 100,
    });
    expect(Number(newLines[0].materialCostPer)).toBeCloseTo(110, 6); // confirmed historical cost
    expect(Number(newLines[0].laborCostPer)).toBeCloseTo(45, 6); // the user's labor, not $40
    expect(String(newLines[0].notes)).toMatch(/historical price from Q-00018/);

    const draft = db.one(schema.quickQuoteDrafts);
    expect(draft).toMatchObject({
      projectId: first.projectId,
      quoteId: first.quoteId,
      status: "proposal_generated",
    });
    const saved = JSON.parse(String(draft.payload)) as QuickQuotePayload;
    expect(saved.request).toBe(latest.request);
    expect(saved.intake.sourceQuote).toMatchObject({
      status: "applied",
      quoteNumber: "Q-00018",
      pricesConfirmed: true,
    });

    // The source quote, its project and its lines are exactly as they were.
    const after = [
      db.all(schema.projects),
      db.all(schema.quotes),
      db.all(schema.lineItems),
    ];
    expect(after[0].filter((p) => p.id === 1 || p.id === 2)).toEqual(
      sourceBefore[0],
    );
    expect(after[1].filter((q) => q.id === 1 || q.id === 2)).toEqual(
      sourceBefore[1],
    );
    expect(
      after[2].filter((li) => li.quoteId === 1 || li.quoteId === 2),
    ).toEqual(sourceBefore[2]);
  });

  it("refuses while the referenced prior quote hasn't been selected", async () => {
    const payload: QuickQuotePayload = {
      version: 1,
      request: "r",
      clarifications: [],
      intake: reviewed(),
      defaults: [],
    };
    seedDraft(payload);
    await expect(
      generateQuickQuoteProposal({
        data: {
          id: 7,
          clientRequestId: "lumen-0123456789abcdef0123456789abcdef01234567",
          payload,
        },
      }),
    ).rejects.toThrow(/preview and select a source quote/);
    expect(holder.created).toBe(0);
  });

  it("another person's intake reads as not found", async () => {
    const payload: QuickQuotePayload = {
      version: 1,
      request: "r",
      clarifications: [],
      intake: reviewed(),
      defaults: [],
    };
    seedDraft(payload, "someone-else@example.com");
    await expect(
      generateQuickQuoteProposal({
        data: {
          id: 7,
          clientRequestId: "lumen-0123456789abcdef0123456789abcdef01234567",
          payload,
        },
      }),
    ).rejects.toThrow(/not found/);
    expect(holder.created).toBe(0);
  });
});
