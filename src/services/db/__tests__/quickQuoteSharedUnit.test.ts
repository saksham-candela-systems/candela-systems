/**
 * A unit stated once at the end of a coordinated list applies to the list:
 * "Use $30 material cost, $50 base labor, and $5 miscellaneous/recycling per
 * fixture." Regression for the user's exact paragraph (kept verbatim below),
 * run with CONTROLLED model output through the real grounding, sheet builder,
 * price summary and Lumen draft path (real services, MOCKED database).
 *
 * $886 is an assertion only: 10 × ($30 × 1.12 + $50 + $5), labor markup
 * excluded because it is unsupported and stays an open pricing issue.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiExtraction, CostUnit } from "@/lib/quickQuote";
import type { ExtractResult } from "@/server/quickQuoteExtractCore";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  owner: { ownerKey: "dana@candela.test", ownerName: "Dana" },
  extract: null as null | ((request: string) => unknown),
}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  ...(await import("./fakeSql")),
}));
const VIEWER = {
  authenticated: true as const,
  name: "Dana Reyes",
  email: "dana@candela.test",
};
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => VIEWER,
  getViewerIdentity: async () => VIEWER,
  hasPlatformSession: () => true,
  readPlatformToken: () => "token",
}));
vi.mock("@/server/researchOwner", () => ({
  requireResearchOwner: async () => holder.owner,
}));
vi.mock("@/server/quickQuoteExtractCore", () => ({
  extractQuickQuoteCore: async (data: { request: string }) =>
    holder.extract?.(data.request),
}));
vi.mock("@/server/lumenDraftReader", () => ({
  LUMEN_PARSER_VERSION: "test",
  readStoredAttachment: async () => null,
}));
vi.mock("@/server/analysisQueue", () => ({
  requireDocumentAi: async () => ({}),
  autoQueueAnalysis: async () => 0,
}));
vi.mock("@/server/s3/client", () => ({
  getPresignedUrl: async (k: string) => `https://signed/${k}`,
  deleteFile: async () => undefined,
}));

await import("@/lib/db");
const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const svc = {
  ...(await import("@/services/db/lumenDraftService")),
  ...(await import("@/server/lumenDraftCore")),
};
const { readExtraction } = await import("@/lib/quickQuoteInstructions");
const { buildProposalSheet, quickQuotePriceSummary } = await import(
  "@/lib/quickQuoteProposal"
);
const { getDraft, saveDraft } = await import("@/services/db/draftService");
await import("@/server/quoteReadiness");
await import("@/lib/quoteIntent");

/** The user's paragraph, exactly as supplied. */
const PARAGRAPH =
  "Create a new draft turnkey quote for Test Customer for 10 fluorescent fixtures upgraded to LED at 123 Test Street, Chicago, IL 60601. Use $30 material cost, $50 base labor, and $5 miscellaneous/recycling per fixture. Apply 12% material markup, 5% labor markup, 0% miscellaneous markup, and 0% sales tax. Open the confirmation modal, then save and open the New Project draft with Lumen visible. Keep it editable and unsent. If any requested pricing rule is unsupported, identify it in Lumen and mark the price as provisional.";

const withCosts = (costs: string) =>
  PARAGRAPH.replace(
    "Use $30 material cost, $50 base labor, and $5 miscellaneous/recycling per fixture.",
    costs,
  );

/** A correctly structured model reading; `unit` lets the model omit units. */
function reading(
  unit: CostUnit | null = "per_fixture",
  material = 30,
): AiExtraction {
  return {
    customer: "Test Customer",
    projectName: null,
    location: "123 Test Street, Chicago, IL 60601",
    scope: "turnkey",
    lines: [
      {
        existingFixture: "fluorescent fixtures",
        product: "LED",
        quantity: 10,
        material: { amount: material, unit },
        labor: { amount: 50, unit },
        misc: { amount: 5, unit },
      },
    ],
    pricing: { markupPct: 12, salesTaxPct: 0 },
    requirements: [],
    exclusions: [],
    questions: [],
  };
}

const CTX = {
  estimatorName: "Dana",
  estimatorEmail: "dana@candela.test",
  quickQuoteRef: "t",
  request: "r",
};
const read = (request: string, ai: AiExtraction = reading()) =>
  readExtraction({ request, clarifications: [], context: [], ai });
function priced(request: string, ai?: AiExtraction) {
  const i = read(request, ai);
  const b = buildProposalSheet(i, CTX, { incomplete: true });
  return { i, sheet: b.sheet, p: quickQuotePriceSummary(i, b) };
}

describe("the exact paragraph", () => {
  it.each([
    ["model gives per-fixture units", "per_fixture"],
    ["model gives no units", null],
  ] as const)("%s: all three amounts are per fixture from the shared trailing unit", (_n, unit) => {
    const { i, sheet, p } = priced(PARAGRAPH, reading(unit));
    const l = i.lines[0];
    expect(l.quantity).toBe(10);
    expect(l.material).toMatchObject({ amount: 30, unit: "per_fixture" });
    expect(l.labor).toMatchObject({ amount: 50, unit: "per_fixture" });
    expect(l.misc).toMatchObject({ amount: 5, unit: "per_fixture" });
    // Draft sheet as the form loads it.
    const row = sheet.rows[0];
    expect(row.qty).toBe(10);
    expect(Number(row.materialCost)).toBe(30);
    expect(row.markupPct).toBe(12);
    expect((row.laborMinutes / 60) * sheet.internalLaborRate).toBeCloseTo(
      50,
      6,
    );
    expect(Number(row.miscCost)).toBe(5);
    expect(Number(row.recyclingCost)).toBe(0);
    expect(Number(sheet.salesTaxPct)).toBe(0);
    // Totals: misc counted once, labor markup excluded and flagged.
    expect(p.materialCost).toBe(300);
    expect(p.materialSell).toBeCloseTo(336, 6);
    expect(p.labor).toBe(500);
    expect(p.misc).toBe(50);
    expect(p.total).toBeCloseTo(886, 6);
    expect(p.complete).toBe(false);
    expect(p.unresolvedPricing).toHaveLength(1);
    expect(p.unresolvedPricing[0]).toMatch(/5% labor markup/);
    expect(i.pricing?.laborMarkupPct).toBeUndefined(); // not silently 0%
    expect(
      i.questions.filter((q) =>
        /per fixture, per hour, or a total/.test(q.question),
      ),
    ).toEqual([]);
  });
});

describe("units stated another way", () => {
  it("each amount with its own unit gives the same draft", () => {
    const { p, i } = priced(
      withCosts(
        "Use $30 material cost per fixture, $50 base labor per fixture, and $5 miscellaneous/recycling per fixture.",
      ),
    );
    expect(i.lines[0].material.unit).toBe("per_fixture");
    expect(i.lines[0].labor.unit).toBe("per_fixture");
    expect(p.total).toBeCloseTo(886, 6);
  });

  it("an explicit exception keeps its own unit: $300 material total, $50 labor per fixture", () => {
    const { i, p } = priced(
      withCosts(
        "Use $300 material total, $50 labor per fixture, and $5 miscellaneous/recycling per fixture.",
      ),
      reading("per_fixture", 300),
    );
    expect(i.lines[0].material).toMatchObject({ amount: 300, unit: "total" });
    expect(i.lines[0].labor).toMatchObject({ amount: 50, unit: "per_fixture" });
    expect(p.materialCost).toBe(300);
    expect(p.total).toBeCloseTo(886, 6);
  });

  it("a list whose earlier item has its own unit does not lend the trailing unit to the others", () => {
    const { i } = priced(
      withCosts(
        "Use $300 material total, $50 base labor, and $5 miscellaneous/recycling per fixture.",
      ),
      reading("per_fixture", 300),
    );
    expect(i.lines[0].material.unit).toBe("total");
    expect(i.lines[0].labor.unit).toBe("unknown"); // asked, not assumed
  });

  it("the trailing unit stays inside its sentence", () => {
    const { i } = priced(
      withCosts(
        "Use $30 material cost and $50 base labor. Add $5 miscellaneous/recycling per fixture.",
      ),
    );
    expect(i.lines[0].material.unit).toBe("unknown");
    expect(i.lines[0].labor.unit).toBe("unknown");
    expect(i.lines[0].misc?.unit).toBe("per_fixture");
  });

  it("mixed per-fixture and lump-sum charges each keep their basis", () => {
    const ai = reading();
    ai.additionalCosts = [
      { description: "Freight", amount: 200, basis: "lump_sum" },
    ];
    const { i, sheet, p } = priced(
      withCosts(
        "Use $30 material cost, $50 base labor, and $5 miscellaneous/recycling per fixture. Freight: $200 lump sum.",
      ),
      ai,
    );
    expect(i.lines[0].misc).toMatchObject({ amount: 5, unit: "per_fixture" });
    expect(
      sheet.additionalItems.map((x) => [x.label, Number(x.amount)]),
    ).toEqual([["Freight", 200]]);
    expect(p.total).toBeCloseTo(1086, 6);
  });
});

describe("Lumen draft → save → reopen (real services, mocked DB)", () => {
  beforeEach(() => {
    const db = new FakeDb({
      projects: schema.projects,
      quotes: schema.quotes,
      lineItems: schema.lineItems,
      pricingSettings: schema.pricingSettings,
      approvals: schema.approvals,
      files: schema.files,
      lumenMessages: schema.lumenMessages,
      projectDrafts: schema.projectDrafts,
      aiSuggestions: schema.aiSuggestions,
      analysisJobs: schema.analysisJobs,
      quickQuoteDrafts: schema.quickQuoteDrafts,
      lumenDraftAttachments: schema.lumenDraftAttachments,
      quoteDraftStates: schema.quoteDraftStates,
      researchConversations: schema.researchConversations,
      researchMessages: schema.researchMessages,
    });
    db.unique(schema.quickQuoteDrafts, ["ownerKey", "clientRequestId"]);
    db.unique(
      schema.quoteDraftStates,
      ["intakeId"],
      ["projectId"],
      ["quoteId"],
      ["draftId"],
    );
    db.unique(schema.projectDrafts, ["lumenRequestKey"]);
    const insert = db.insertRow.bind(db);
    db.insertRow = (name: string, values: Record<string, unknown>) =>
      insert(
        name,
        name === "quick_quote_drafts"
          ? {
              generationStatus: "idle",
              claimRevision: 0,
              status: "incomplete",
              payloadVersion: 1,
              ...values,
            }
          : name === "quote_draft_states"
            ? {
                revision: 0,
                askedIssueIds: "[]",
                introSeededAt: null,
                projectId: null,
                quoteId: null,
                draftId: null,
                ...values,
              }
            : values,
      );
    holder.db = db;
    holder.extract = (request) =>
      ({
        intake: read(request, reading(null)),
        defaults: [],
        aiConfigured: true,
        error: null,
      }) as ExtractResult;
  });

  it("the exact paragraph opens with $30 material and $50 labor per fixture, kept after reopen", async () => {
    const r = await svc.runLumenDraftCreation(
      holder.owner,
      svc.validateCreateInput({
        creationRequestId: "ldr-paragraph-0001",
        request: PARAGRAPH,
        context: [],
        attachmentIds: [],
        pricing: {
          markupSource: "none",
          markupPct: null,
          laborRateSource: "none",
          laborRate: null,
          salesTaxPct: null,
        },
      }),
    );
    if (r.destination.kind !== "form_draft")
      throw new Error("not a form draft");
    const draftId = r.destination.draftId;
    const first = await getDraft({ data: draftId });
    if (!first) throw new Error("missing");
    await saveDraft({ data: { id: draftId, payload: first.payload } });
    const again = await getDraft({ data: draftId });
    const row = again?.payload.rows[0];
    expect(row?.qty).toBe(10);
    expect(Number(row?.materialCost)).toBe(30);
    expect(row?.markupPct).toBe(12);
    expect(
      ((row?.laborMinutes ?? 0) / 60) * (again?.payload.internalLaborRate ?? 0),
    ).toBeCloseTo(50, 6);
    expect(Number(row?.miscCost)).toBe(5);
    expect(Number(row?.recyclingCost)).toBe(0);
    const s = await svc.getDraftState({
      data: { kind: "form_draft", draftId },
    });
    expect(s.unknownCells).toEqual([]); // material and labor are confirmed values
    expect(s.readiness.priceComplete).toBe(false);
    expect(s.readiness.priceBlockers.map((x) => x.message)).toEqual([
      expect.stringMatching(/5% labor markup/),
    ]);
  });
});
