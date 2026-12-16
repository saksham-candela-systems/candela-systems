/**
 * Labor given as minutes per fixture in a REVIEWED table, with a project
 * labor rate stated in the request and no labor-dollar column.
 *
 * Path exercised for real: request → `reviewFromRequest` (parser) → user
 * edits in the review object → `validateCreateInput` → `runLumenDraftCreation`
 * (real `linesFromReview`, pricing, sheet builder, issues) → saved
 * `project_drafts` payload → save → reopen. The AI is MOCKED only for the
 * non-table details: it runs the real `readExtraction` on the text the model
 * would see (the table removed), so the rate comes from the request's words
 * and no labor dollars are supplied anywhere. The database is the in-memory
 * `FakeDb`, not Neon.
 *
 * The "Vertex" rows are a synthetic stand-in (rows 1–3 and the minute
 * sequence as reported); the original Vertex request was not available.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiExtraction } from "@/lib/quickQuote";
import type { ExtractResult } from "@/server/quickQuoteExtractCore";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  owner: { ownerKey: "dana@candela.test", ownerName: "Dana" },
  extract: null as null | ((request: string) => unknown),
  seen: [] as string[],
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
  extractQuickQuoteCore: async (data: { request: string }) => {
    holder.seen.push(data.request);
    return holder.extract?.(data.request);
  },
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
const { reviewFromRequest, reviewProblems } = await import(
  "@/lib/fixtureTable"
);
const { getDraft, saveDraft } = await import("@/services/db/draftService");
const { computeQuote, effectivePricingSettings } = await import(
  "@/lib/pricing"
);
const { projectLineItems } = await import("@/lib/sheetModel");
await import("@/server/quoteReadiness");
await import("@/lib/quoteIntent");
type FixtureReview = import("@/lib/fixtureTable").FixtureReview;

/** Installation-labor issues (not the separate labor-markup question). */
const LABOR_ISSUE = /^(row:.*:labor|field:laborRate)$/;

const MINUTES = [
  30, 25, 35, 35, 20, 40, 30, 30, 45, 60, 15, 25, 50, 0, 35, 20, 30, 45, 25, 40,
  30, 35, 20, 15, 60, 30, 25, 40, 35, 50,
];
const ROWS = MINUTES.map((min, i) => ({
  existing: `Existing Fixture ${String.fromCharCode(65 + (i % 26))}${i + 1}`,
  product: `LED Fixture ${i + 1}`,
  qty: i === 0 ? 160 : i === 1 ? 90 : i === 2 ? 72 : 10 + i,
  material: 40 + i * 3,
  min,
  misc: 2 + (i % 3),
}));

function request(opts: { rate?: string | null } = {}) {
  const rate =
    opts.rate === undefined ? "Labor rate: $92/hour." : (opts.rate ?? "");
  const table = [
    "| # | Existing Fixture | Replacement | Qty | Material/Fixture | Labor Min | Misc./Fixture |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...ROWS.map(
      (r, i) =>
        `| ${i + 1} | ${r.existing} | ${r.product} | ${r.qty} | $${r.material} | ${r.min} | $${r.misc} |`,
    ),
  ].join("\n");
  return `Create a new draft turnkey quote for Vertex Logistics at 500 Commerce Way, Dallas, TX 75201.\n${table}\nMaterial markup: 10%. ${rate} Labor markup: 4%. Sales tax: 0%.`;
}

/** A minimal model reply: names the customer; no lines, no labor dollars. */
function aiReading(): AiExtraction {
  return {
    customer: "Vertex Logistics",
    projectName: null,
    location: "500 Commerce Way, Dallas, TX 75201",
    scope: "turnkey",
    lines: [],
    pricing: { markupPct: 10, salesTaxPct: 0, internalLaborRate: 92 },
    requirements: [],
    exclusions: [],
    questions: [],
  };
}

beforeEach(() => {
  const db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    pricingSettings: schema.pricingSettings,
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
  holder.seen = [];
  holder.extract = (req) =>
    ({
      intake: readExtraction({
        request: req,
        clarifications: [],
        context: [],
        ai: aiReading(),
      }),
      defaults: [],
      aiConfigured: true,
      error: null,
    }) as ExtractResult;
});

async function createFrom(
  req: string,
  edit?: (r: FixtureReview) => void,
  id = "ldr-vertex-0001",
) {
  const review = reviewFromRequest(req) as FixtureReview;
  edit?.(review);
  expect(reviewProblems(review)).toEqual([]);
  const r = await svc.runLumenDraftCreation(
    holder.owner,
    svc.validateCreateInput({
      creationRequestId: id,
      request: req,
      context: [],
      attachmentIds: [],
      pricing: {
        markupSource: "none",
        markupPct: null,
        laborRateSource: "none",
        laborRate: null,
        salesTaxPct: null,
      },
      reviewedTable: review,
    }),
  );
  if (r.destination.kind !== "form_draft") throw new Error("not a form draft");
  const draftId = r.destination.draftId;
  // Save, then reopen — what the form does.
  const first = await getDraft({ data: draftId });
  if (!first) throw new Error("missing");
  await saveDraft({ data: { id: draftId, payload: first.payload } });
  const reopened = await getDraft({ data: draftId });
  if (!reopened) throw new Error("missing");
  const state = await svc.getDraftState({
    data: { kind: "form_draft", draftId },
  });
  return { sheet: reopened.payload, state };
}

const laborOf = (sheet: Awaited<ReturnType<typeof createFrom>>["sheet"]) =>
  computeQuote(
    projectLineItems(sheet),
    effectivePricingSettings(
      {
        materialMarkupPct: 0,
        depositPct: 0,
        incentivePerWatt: 0,
        energyRatePerKwh: 0,
        annualOperatingHours: 0,
        madeInIllinoisBonusPct: 0,
      },
      { salesTaxPct: 0 },
    ),
    "turnkey",
  );

describe("reviewed minutes + stated $92/hour → labor on the draft", () => {
  it("keeps all 30 confirmed minutes exactly, prices labor at $92/h, and asks nothing about labor", async () => {
    const { sheet, state } = await createFrom(request());
    // The table never reached the model; the confirmed rows were used.
    expect(holder.seen[0]).not.toContain("Existing Fixture A1");
    expect(sheet.internalLaborRate).toBe(92);
    expect(sheet.rows).toHaveLength(30);
    sheet.rows.forEach((r, k) => {
      expect(r.laborMinutes, `row ${k + 1}`).toBe(ROWS[k].min);
      expect(r).toMatchObject({
        description: ROWS[k].existing,
        ledRetrofit: ROWS[k].product,
        qty: ROWS[k].qty,
        materialCost: ROWS[k].material,
        miscCost: ROWS[k].misc,
      });
    });
    // Row 1: 30 min at $92/h = $46 per fixture; row 2 unrounded.
    expect((sheet.rows[0].laborMinutes / 60) * sheet.internalLaborRate).toBe(
      46,
    );
    expect(
      (sheet.rows[1].laborMinutes / 60) * sheet.internalLaborRate,
    ).toBeCloseTo((25 / 60) * 92, 12);
    const expected = ROWS.reduce((s, r) => s + (r.min / 60) * 92 * r.qty, 0);
    expect(laborOf(sheet).labor).toBeCloseTo(expected, 6);
    // No "installation labor missing" (or rate) issue on any row.
    expect(state.issues.filter((i) => LABOR_ISSUE.test(i.id))).toEqual([]);
    expect(
      state.unknownCells.filter((c) => c.endsWith(":laborMinutes")),
    ).toEqual([]);
    // The 4% labor markup stays a separate open pricing issue.
    expect(state.readiness.priceBlockers.map((i) => i.message)).toEqual([
      expect.stringMatching(/4% labor markup/),
    ]);
  });

  it("a minute value edited in review is what the draft saves", async () => {
    const { sheet } = await createFrom(request(), (r) => {
      const col = r.columns.findIndex((c) => c.field === "laborMinutes");
      r.rows[1].cells[col] = { raw: "28", status: "user" };
    });
    expect(sheet.rows[1].laborMinutes).toBe(28);
    expect(sheet.rows[0].laborMinutes).toBe(30);
    expect(sheet.rows[2].laborMinutes).toBe(35);
  });

  it("explicit 0 minutes stays 0 — no labor, no question", async () => {
    const { sheet, state } = await createFrom(request());
    expect(sheet.rows[13].laborMinutes).toBe(0);
    expect(state.issues.some((i) => i.id === "row:qq-row-13:labor")).toBe(
      false,
    );
  });

  it("no stated rate: minutes are kept and the rate is asked once — not 'labor missing' per row", async () => {
    const { sheet, state } = await createFrom(
      request({ rate: null }),
      undefined,
      "ldr-vertex-norate",
    );
    expect(sheet.rows.map((r) => r.laborMinutes)).toEqual(MINUTES);
    const labor = state.issues.filter((i) => LABOR_ISSUE.test(i.id));
    expect(labor.map((i) => i.id)).toEqual(["field:laborRate"]);
    expect(labor[0]).toMatchObject({
      affectsPrice: true,
      target: { type: "sheet", field: "internalLaborRate" },
    });
    expect(state.readiness.priceComplete).toBe(false);
  });

  it("a labor-dollar column still works and counts labor once alongside the minutes", async () => {
    const req = request()
      .replace("| Labor Min |", "| Labor Min | Labor/Fixture |")
      .replace(
        "| --- | --- | --- | --- | --- | --- | --- |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
      )
      .replace(
        /\| (\d+) \| \$(\d+) \|\n/g,
        (_m, min: string, misc: string) =>
          `| ${min} | $${((Number(min) / 60) * 92).toFixed(2)} | $${misc} |\n`,
      )
      .replace(
        /\| (\d+) \| \$(\d+) \|\nMaterial/,
        (_m, min: string, misc: string) =>
          `| ${min} | $${((Number(min) / 60) * 92).toFixed(2)} | $${misc} |\nMaterial`,
      );
    const { sheet, state } = await createFrom(
      req,
      undefined,
      "ldr-vertex-dollars",
    );
    expect(sheet.rows[0].laborMinutes).toBe(30);
    expect((sheet.rows[0].laborMinutes / 60) * 92).toBe(46);
    expect(state.issues.filter((i) => /^row:.*:labor$/.test(i.id))).toEqual([]);
    // Labor counted once (not minutes + dollars): dollars within a cent of
    // minutes × rate keep the stated minutes as the installation time.
    expect(laborOf(sheet).labor).toBeCloseTo(
      ROWS.reduce((s, r) => s + (r.min / 60) * 92 * r.qty, 0),
      6,
    );
  });
});
