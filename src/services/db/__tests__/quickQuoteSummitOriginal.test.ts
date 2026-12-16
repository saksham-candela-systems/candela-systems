/**
 * The ORIGINAL Summit Manufacturing Group request (verbatim fixture), run
 * through the real grounding and the real Lumen draft path with CONTROLLED
 * model output. No live AI call is made here.
 *
 *   - Grounding: `readExtraction` (what the server runs on the model's reply).
 *   - Draft path: `runLumenDraftCreation` → `project_drafts` → form state →
 *     answer → save → reopen → Create Project → send guard, all real
 *     services against the in-memory relational fake (`FakeDb`) — a MOCKED
 *     database, not Neon.
 *
 * Nothing is inferred from expected totals: the request states none, and the
 * run-together numbers are asserted as unresolved where the text allows more
 * than one reading.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiExtraction, QuickQuoteIntake } from "@/lib/quickQuote";
import type { ExtractResult } from "@/server/quickQuoteExtractCore";
import {
  SUMMIT_ORIGINAL_REQUEST as REQUEST,
  SUMMIT_SOURCE_ROWS as SRC,
  summitOriginalReading,
} from "@/test/summitOriginal";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  owner: { ownerKey: "dana@candela.test", ownerName: "Dana" },
  extract: null as null | ((request: string) => unknown),
}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});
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
const { buildProposalSheet, quickQuotePriceSummary, intakeArgsFromSheet } =
  await import("@/lib/quickQuoteProposal");
const { collectDraftIssues, evaluateReadiness } = await import(
  "@/lib/draftIntake"
);
const { saveDraft, getDraft } = await import("@/services/db/draftService");
const { createProjectFromIntake } = await import(
  "@/services/db/projectIntakeService"
);
const { updateQuote } = await import("@/services/db/quoteService");
const { reviewFromRequest, reviewProblems } = await import(
  "@/lib/fixtureTable"
);
type FixtureReview = import("@/lib/fixtureTable").FixtureReview;
await import("@/services/db/projectService");
await import("@/server/quoteReadiness");
await import("@/lib/quoteIntent");

type Row = Record<string, unknown>;
let db: InstanceType<typeof FakeDb>;

const read = (
  ai: AiExtraction = summitOriginalReading(),
  clar: string[] = [],
) =>
  readExtraction({ request: REQUEST, clarifications: clar, context: [], ai });
const CTX = {
  estimatorName: "Dana",
  estimatorEmail: "dana@candela.test",
  quickQuoteRef: "t",
  request: "r",
};
const readiness = (i: QuickQuoteIntake) =>
  evaluateReadiness(
    collectDraftIssues({
      intake: i,
      conflicts: [],
      attachments: [],
      aiConfigured: true,
      extractionError: null,
      laborRate: 90,
    }),
  );

/** Fields the run-together text gives exactly one reading for, per row. */
function expectVerified(i: QuickQuoteIntake, k: number) {
  const l = i.lines[k];
  const r = SRC[k];
  expect(l.existingFixture).toBe(r.existing);
  expect(l.product).toBe(r.product);
  expect(l.quantity).toBe(r.qty);
  expect(l.labor).toMatchObject({ amount: r.labor, unit: "per_fixture" });
  expect(l.evidence?.labor?.ref).toBe(`table row ${k + 1}`);
}

/** Fields left open: never filled, the true value among the readings kept. */
function expectAmbiguous(i: QuickQuoteIntake, k: number) {
  const l = i.lines[k];
  const r = SRC[k];
  const ev = l.evidence ?? {};
  expect(l.material).toEqual({ amount: null, unit: null, source: "missing" });
  expect(l.laborHours?.value ?? null).toBeNull();
  expect(l.misc).toBeUndefined();
  expect(l.wattsBefore).toBeUndefined();
  expect(l.wattsAfter).toBeUndefined();
  expect(ev.material?.candidates).toContain(r.material);
  expect(ev.laborMinutes?.candidates).toContain(r.laborMin);
  expect(ev.misc?.candidates).toContain(r.misc);
  expect(ev.wattsBefore?.candidates).toContain(r.oldW);
  expect(ev.wattsAfter?.candidates).toContain(r.newW);
  expect(ev.material?.candidates?.length).toBeGreaterThan(1);
}

describe("the verbatim request", () => {
  it("is stored unchanged (25 rows on one line, no trailing newline)", () => {
    expect(
      REQUEST.startsWith("Create a new draft turnkey quote for Summit"),
    ).toBe(true);
    expect(REQUEST.endsWith("• Final proposal total.")).toBe(true);
    const table = REQUEST.split("\n").find((l) => l.startsWith("#Existing"));
    expect(table).toContain(
      "25Loading Dock FixtureLED Dock Light26$12650$75.00$617560",
    );
    expect(REQUEST).toContain("• Labor markup: 5%.");
  });
});

describe("controlled AI: correct reading", () => {
  it("accounts for all 25 rows: names, quantity and labor verified; the rest unresolved with their readings", () => {
    const i = read();
    expect(i.lines).toHaveLength(25);
    for (let k = 0; k < 25; k++) {
      expectVerified(i, k);
      expectAmbiguous(i, k);
    }
  });

  it("states exactly why, per row, with the original text", () => {
    const i = read();
    const q = i.questions.find((x) => x.field === "lines.0.material");
    expect(q?.question).toContain(
      "“12×4 3-Lamp T8 Troffer2×4 LED Panel140$5230$45.00$49636”",
    );
    expect(q?.question).toContain("material cost $5.00 or $52.00 or $523.00");
    expect(q?.question).toContain("labor minutes 230 or 30 or 0");
  });

  it("keeps project-level charges, energy rates and requested markups", () => {
    const i = read();
    expect(
      i.additionalCosts?.map((c) => [c.description, c.amount, c.basis]),
    ).toEqual([
      ["Freight", 750, "lump_sum"],
      ["Permit allowance", 300, "lump_sum"],
      ["Contingency", 250, "lump_sum"],
    ]);
    expect(i.budgets?.equipment?.amount).toBe(500);
    expect(i.pricing).toMatchObject({
      markupPct: 12,
      miscMarkupPct: 0,
      salesTaxPct: 0,
    });
    expect(i.pricing?.laborMarkupPct).toBeUndefined(); // never silently 0%
    expect(i.pricing?.rates?.internalLaborRate?.value).toBe(90);
    const lm = i.questions.find((x) => /labor markup/.test(x.question));
    expect(lm?.affectsPrice).toBe(true);
    expect(lm?.question).toMatch(/requested 5% is kept/);
  });
});

describe("controlled AI: wrong readings never become values", () => {
  it("missing row: all 25 positions remain; the neighbour that absorbs it is unresolved", () => {
    const ai = summitOriginalReading();
    ai.lines.splice(6, 1); // drop row 7
    const i = read(ai);
    expect(i.lines).toHaveLength(25);
    expect(i.lines[6].existingFixture).toBeNull();
    expect(i.questions.some((q) => q.question.startsWith("table row 7 "))).toBe(
      true,
    );
    expect(i.lines[5].quantity).toBeNull(); // row 6's text now spans row 7
    expect(i.lines[7].quantity).toBe(SRC[7].qty);
  });

  it("duplicated rows: still 25 rows in source order, the extra reading reported", () => {
    const ai = summitOriginalReading();
    ai.lines.splice(3, 0, { ...ai.lines[2] }); // row 3 twice
    const i = read(ai);
    expect(i.lines).toHaveLength(25);
    expect(i.lines.map((l) => l.existingFixture)).toEqual(
      SRC.map((r) => r.existing),
    );
    expect(i.notices?.join(" ")).toMatch(/isn't in your table/);
  });

  it("swapped values: each row keeps its own quantity and labor", () => {
    const ai = summitOriginalReading();
    const [a, b] = [ai.lines[0], ai.lines[1]];
    [a.quantity, b.quantity] = [b.quantity, a.quantity];
    [a.labor, b.labor] = [b.labor, a.labor];
    a.material = { amount: SRC[1].material, unit: "per_fixture" };
    const i = read(ai);
    expect(i.lines[0].quantity).toBe(140);
    expect(i.lines[1].quantity).toBe(85);
    expect(i.lines[0].labor.amount).toBe(45);
    expect(i.lines[1].labor.amount).toBe(37.5);
    expect(i.lines[0].material.amount).toBeNull(); // not row 2's $41
    expect(i.notices?.join(" ")).toMatch(/table row 1 quantity: read as 85/);
  });

  it("incorrect units: the column heading decides, not the model", () => {
    const ai = summitOriginalReading();
    ai.lines[0].labor = { amount: 45, unit: "per_hour" };
    ai.lines[0].material = { amount: 52, unit: "total" };
    const i = read(ai);
    expect(i.lines[0].labor).toMatchObject({ amount: 45, unit: "per_fixture" });
    expect(i.lines[0].material.amount).toBeNull();
  });

  it("a clarification settles only the named row and field", () => {
    const i = read(summitOriginalReading(), [
      "2×4 3-Lamp T8 Troffer material is $52 per fixture.",
    ]);
    expect(i.lines[0].material).toMatchObject({ amount: 52 });
    expect(i.lines[0].misc).toBeUndefined();
    expect(i.lines[1].material.amount).toBeNull();
    expect(i.lines[1].quantity).toBe(85);
  });
});

describe("completeness: the 5% labor markup keeps the price provisional", () => {
  it("summary and shared readiness agree: not complete, not sendable", () => {
    const i = read();
    const p = quickQuotePriceSummary(
      i,
      buildProposalSheet(i, CTX, { incomplete: true }),
    );
    expect(p.complete).toBe(false);
    expect(p.unresolvedPricing.some((s) => /5% labor markup/.test(s))).toBe(
      true,
    );
    const r = readiness(i);
    expect(r.priceComplete).toBe(false);
    expect(r.ready).toBe(false);
    const lm = r.blocking.find((x) => /labor markup/.test(x.message));
    expect(lm).toMatchObject({ affectsPrice: true, severity: "blocking" });
  });

  it("even with every row fully answered, the unsupported markup still blocks", () => {
    const i = read();
    i.lines.forEach((l, k) => {
      l.material = {
        amount: SRC[k].material,
        unit: "per_fixture",
        source: "user",
      };
      l.misc = { amount: SRC[k].misc, unit: "per_fixture", source: "user" };
    });
    i.questions = i.questions.filter((q) => q.affectsPrice);
    const p = quickQuotePriceSummary(
      i,
      buildProposalSheet(i, CTX, { incomplete: true }),
    );
    expect(p.unresolvedPricing).toHaveLength(1);
    expect(p.complete).toBe(false);
    expect(readiness(i).priceComplete).toBe(false);
    // Without it, the same draft is complete.
    i.questions = [];
    expect(
      quickQuotePriceSummary(
        i,
        buildProposalSheet(i, CTX, { incomplete: true }),
      ).complete,
    ).toBe(true);
  });

  it("the blank optional contact name/email blocks nothing", () => {
    const r = readiness(read());
    expect(
      [...r.blocking, ...r.advisory].some((x) => /contact/i.test(x.message)),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Lumen draft path: real services, MOCKED database (FakeDb)
// ---------------------------------------------------------------------------

beforeEach(() => {
  db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    pricingSettings: schema.pricingSettings,
    approvals: schema.approvals,
    files: schema.files,
    quoteSnapshots: schema.quoteSnapshots,
    lumenMessages: schema.lumenMessages,
    quotePendingChanges: schema.quotePendingChanges,
    quoteAuditLog: schema.quoteAuditLog,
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
  holder.db = db;
  const origInsert = db.insertRow.bind(db);
  db.insertRow = (name: string, values: Row) =>
    origInsert(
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
          : name === "quotes"
            ? { status: "draft", grandTotal: "0", ...values }
            : values,
    );
  holder.extract = () =>
    ({
      intake: read(),
      defaults: [],
      aiConfigured: true,
      error: null,
    }) as ExtractResult;
});

const rows = (t: unknown) => db.all(t as never) as Row[];

const PRICING = {
  markupSource: "none" as const,
  markupPct: null,
  laborRateSource: "none" as const,
  laborRate: null,
  salesTaxPct: null,
};
const validate = (
  reviewedTable?: FixtureReview | null,
  id = "ldr-summit-original-01",
) =>
  svc.validateCreateInput({
    creationRequestId: id,
    request: REQUEST,
    context: [],
    attachmentIds: [],
    pricing: PRICING,
    reviewedTable,
  });

/** The review the dialog shows: AI only locates rows (controlled output). */
const preview = () => reviewFromRequest(REQUEST, read().lines);

const FIELD_VALUE: Partial<
  Record<string, (r: (typeof SRC)[number]) => number>
> = {
  quantity: (r) => r.qty,
  material: (r) => r.material,
  laborMinutes: (r) => r.laborMin,
  labor: (r) => r.labor,
  misc: (r) => r.misc,
  wattsBefore: (r) => r.oldW,
  wattsAfter: (r) => r.newW,
};

/**
 * What a user does in the review: picks a reading for every unclear cell
 * (here: the one matching the source, from the offered candidates) and
 * answers the material column's unit once. `skipMisc` leaves row 3's misc
 * empty and acknowledged as never supplied.
 */
function resolveLikeUser(
  review: FixtureReview,
  skipMisc = false,
): FixtureReview {
  const columns = review.columns.map((c) =>
    c.field === "material" && !c.unit
      ? { ...c, unit: "per_fixture" as const }
      : c,
  );
  const rows = review.rows.map((row, k) => ({
    ...row,
    cells: row.cells.map((cell, ci) => {
      if (cell.status !== "ambiguous") return cell;
      const f = columns[ci].field as string;
      if (skipMisc && k === 2 && f === "misc")
        return {
          ...cell,
          raw: "",
          status: "missing" as const,
          acknowledged: true,
        };
      const v = FIELD_VALUE[f]?.(SRC[k]);
      expect(cell.candidates, `row ${k + 1} ${f}`).toContain(v);
      return { ...cell, raw: String(v), status: "user" as const };
    }),
  }));
  return { ...review, columns, rows };
}

async function createDraft(reviewedTable: FixtureReview) {
  const r = await svc.runLumenDraftCreation(
    holder.owner,
    validate(reviewedTable),
  );
  if (r.destination.kind !== "form_draft") throw new Error("not a form draft");
  return r.destination.draftId;
}
const state = (draftId: number) =>
  svc.getDraftState({ data: { kind: "form_draft", draftId } });
async function payload(draftId: number) {
  const d = await getDraft({ data: draftId });
  if (!d) throw new Error("draft missing");
  return d.payload;
}

describe("review before draft (parser + controlled AI)", () => {
  it("the original request can't create a draft without review", () => {
    expect(() => validate(null)).toThrow(/Review the fixture table/);
  });

  it("the review shows all 25 rows, mapped columns, and the unclear cells with excerpts and readings", () => {
    const r = preview();
    expect(r?.kind).toBe("collapsed");
    expect(r?.rowsRecovered).toBe(true);
    expect(r?.rows).toHaveLength(25);
    expect(r?.columns.map((c) => c.field)).toEqual([
      "index",
      "existingFixture",
      "product",
      "quantity",
      "material",
      "laborMinutes",
      "labor",
      "misc",
      "wattsBefore",
      "wattsAfter",
    ]);
    const cell = r?.rows[0].cells[4];
    expect(cell).toMatchObject({
      status: "ambiguous",
      candidates: [5, 52, 523],
    });
    expect(cell?.excerpt).toContain("140$5230$45.00$49636");
    // Verified cells are filled; nothing is guessed.
    expect(r?.rows[0].cells.map((c) => c.raw).slice(0, 4)).toEqual([
      "1",
      "2×4 3-Lamp T8 Troffer",
      "2×4 LED Panel",
      "140",
    ]);
    expect(r?.rows[0].cells[6].raw).toBe("45");
    // Unresolved review blocks creation, server-side too.
    if (!r) throw new Error("no review");
    expect(reviewProblems(r).some((p) => p.kind === "unit")).toBe(true);
    expect(() => validate(r)).toThrow(/Resolve the table first/);
  });
});

describe("Lumen draft → save → reopen (real services, mocked DB)", () => {
  it("user-resolved values reach the draft unchanged, survive save/reopen, and stay unsent", async () => {
    const reviewed = resolveLikeUser(preview() as FixtureReview);
    expect(reviewProblems(reviewed)).toEqual([]);
    const draftId = await createDraft(reviewed);
    // Repeated confirmation: the same draft, never a second one.
    expect(await createDraft(reviewed)).toBe(draftId);
    expect(rows(schema.projectDrafts)).toHaveLength(1);
    const first = await payload(draftId);
    await saveDraft({ data: { id: draftId, payload: first } });
    const p = await payload(draftId);
    expect(p.rows).toHaveLength(25);
    p.rows.forEach((r, k) => {
      const o = SRC[k];
      expect(r, `row ${k + 1}`).toMatchObject({
        description: o.existing,
        ledRetrofit: o.product,
        qty: o.qty,
        materialCost: o.material,
        laborMinutes: o.laborMin,
        miscCost: o.misc,
        recyclingCost: 0,
        wattsBefore: o.oldW,
        wattsAfter: o.newW,
        markupPct: 12,
      });
    });
    expect(p.internalLaborRate).toBe(90);
    // One misc charge per row; no duplicate additional items for the table.
    expect(p.additionalItems.map((a) => a.label).sort()).toEqual(
      ["Contingency", "Freight", "Permit allowance"].sort(),
    );
    const s = await state(draftId);
    expect(s.originalRequest).toBe(REQUEST);
    expect(s.unknownCells).toEqual([]);
    // Only the unsupported labor markup keeps the price provisional.
    expect(s.readiness.priceBlockers.map((i) => i.message)).toEqual([
      expect.stringMatching(/5% labor markup/),
    ]);
    // The confirmed table is stored with the request — one source of truth.
    const stored = JSON.parse(String(rows(schema.quickQuoteDrafts)[0].payload));
    expect(stored.reviewedTable.rows[0].cells[4]).toMatchObject({
      raw: "52",
      status: "user",
    });
  });

  it("an acknowledged missing value stays unknown (not $0) and Lumen says so", async () => {
    const draftId = await createDraft(
      resolveLikeUser(preview() as FixtureReview, true),
    );
    const s = await state(draftId);
    const misc = s.issues.find((i) => i.id === "row:qq-row-2:miscCost");
    expect(misc).toMatchObject({ affectsPrice: true, status: "open" });
    expect(
      s.issues.some((i) =>
        /confirmed these were not supplied.*Row 3 miscellaneous/.test(
          i.message,
        ),
      ),
    ).toBe(true);
    const p = await payload(draftId);
    expect(p.rows[2].miscCost).toBe(0); // placeholder, flagged open above
    expect(p.rows[3].miscCost).toBe(SRC[3].misc);
  });

  it("server-side send/finalize is refused while pricing is unresolved", async () => {
    const draftId = await createDraft(
      resolveLikeUser(preview() as FixtureReview),
    );
    const sheet = await payload(draftId);
    const args = intakeArgsFromSheet(sheet);
    const created = await createProjectFromIntake({
      data: {
        ...args,
        name: args.name ?? "Untitled draft",
        customColumns: [],
        lineItems: [],
        intakeSnapshot: { ...sheet, attachedFiles: [] },
        existingFiles: sheet.attachedFiles,
        draftId,
      },
    });
    expect(
      (await svc.getDraftState({ data: created.projectId })).readiness
        .priceComplete,
    ).toBe(false);
    await expect(
      updateQuote({ data: { id: created.quoteId, data: { status: "sent" } } }),
    ).rejects.toThrow(/needs details/);
    expect(rows(schema.quotes)[0].status).toBe("draft");
  });
});
