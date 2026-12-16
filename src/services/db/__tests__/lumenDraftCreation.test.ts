/**
 * src/services/db/__tests__/lumenDraftCreation.test.ts
 *
 * Dashboard Lumen → a populated New Project FORM DRAFT (no project, quote or
 * line items) → completion in the form → the explicit Create Project
 * transition, against the in-memory relational fake and the REAL draft save,
 * project creation, sheet write, readiness and send paths. Only the model
 * calls (prompt extraction, document reading) and storage are replaced.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtractResult } from "@/server/quickQuoteExtractCore";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  owner: { ownerKey: "dana@candela.test", ownerName: "Dana" },
  extract: null as null | ((request: string) => unknown),
  readings: {} as Record<string, unknown>,
  presigned: [] as string[],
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
  readStoredAttachment: async (a: { id: string; filename: string }) => {
    const r = holder.readings[a.id];
    if (r instanceof Error) throw r;
    return r;
  },
}));
vi.mock("@/server/analysisQueue", () => ({
  requireDocumentAi: async () => ({}),
  autoQueueAnalysis: async () => 0,
}));
vi.mock("@/server/s3/client", () => ({
  getPresignedUrl: async (k: string) => {
    holder.presigned.push(k);
    return `https://signed/${k}`;
  },
  deleteFile: async () => undefined,
}));

await import("@/lib/db");
const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const svcFns = await import("@/services/db/lumenDraftService");
const core = await import("@/server/lumenDraftCore");
const svc = { ...svcFns, ...core };
const { emptyIntake, emptyLine } = await import("@/lib/quickQuote");
const { updateQuote } = await import("@/services/db/quoteService");
const { sendQuoteEmail } = await import("@/services/ai/sendQuoteEmail");
const { approveApproval } = await import("@/services/db/approvalService");
const { applySheetOpsToProject } = await import(
  "@/services/db/sheetWriteService"
);
const { saveDraft, getDraft, deleteDraft } = await import(
  "@/services/db/draftService"
);
const { createProjectFromIntake } = await import(
  "@/services/db/projectIntakeService"
);
const { intakeArgsFromSheet } = await import("@/lib/quickQuoteProposal");
const { applySheetOps } = await import("@/lib/sheetModel");
const { checkUploadKey } = await import("@/server/uploadKeys");
// Warm modules that only the losing side of a race imports.
await import("@/services/db/projectService");
await import("@/services/db/projectIntakeService");
await import("@/server/quoteReadiness");
await import("@/lib/quoteIntent");

type Row = Record<string, unknown>;
type Db = InstanceType<typeof FakeDb>;
let db: Db;

function makeDb() {
  const d = new FakeDb({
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
    takeoffRuns: schema.takeoffRuns,
    quickQuoteDrafts: schema.quickQuoteDrafts,
    lumenDraftAttachments: schema.lumenDraftAttachments,
    quoteDraftStates: schema.quoteDraftStates,
    researchConversations: schema.researchConversations,
    researchMessages: schema.researchMessages,
  });
  d.unique(schema.quickQuoteDrafts, ["ownerKey", "clientRequestId"]);
  d.unique(
    schema.quoteDraftStates,
    ["intakeId"],
    ["projectId"],
    ["quoteId"],
    ["draftId"],
  );
  d.unique(schema.projectDrafts, ["lumenRequestKey"]);
  holder.db = d;
  return d;
}

const DEFAULT_ROW_VALUES = {
  generationStatus: "idle",
  claimRevision: 0,
  status: "incomplete",
  payloadVersion: 1,
};

beforeEach(() => {
  db = makeDb();
  // Fill column defaults the fake doesn't know about.
  const origInsert = db.insertRow.bind(db);
  db.insertRow = (name: string, values: Row) =>
    origInsert(
      name,
      name === "quick_quote_drafts"
        ? { ...DEFAULT_ROW_VALUES, ...values }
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
          : name === "lumen_draft_attachments"
            ? {
                status: "uploaded",
                removedAt: null,
                projectId: null,
                draftId: null,
                ...values,
              }
            : name === "quotes"
              ? { status: "draft", grandTotal: "0", ...values }
              : values,
    );
  holder.owner = { ownerKey: "dana@candela.test", ownerName: "Dana" };
  holder.readings = {};
  holder.presigned = [];
  holder.extract = null;
});

const rows = (t: unknown) => db.all(t as never) as Row[];

function result(
  intake: ReturnType<typeof emptyIntake>,
  aiConfigured = true,
): ExtractResult {
  return { intake, defaults: [], aiConfigured, error: null } as ExtractResult;
}

function completeIntake() {
  const i = emptyIntake();
  i.customer = { value: "ABC Warehouse", source: "user" };
  i.projectName = { value: "ABC Retrofit", source: "user" };
  i.scope = { value: "turnkey", source: "user" };
  i.project = {
    address: { value: "12 Dock Rd", source: "user" },
    city: { value: "Joliet", source: "user" },
  };
  i.lines = [
    {
      ...emptyLine(),
      product: "Product A",
      quantity: 48,
      quantitySource: "user",
      material: { amount: 120, unit: "per_fixture", source: "user" },
      labor: { amount: 45, unit: "per_fixture", source: "user" },
    },
  ];
  i.pricing = {
    markupPct: 20,
    markupSource: "user",
    salesTaxPct: 0,
    taxSource: "user",
  };
  return i;
}

const NO_PRICING = {
  markupSource: "none" as const,
  markupPct: null,
  laborRateSource: "none" as const,
  laborRate: null,
  salesTaxPct: null,
};

const input = (
  over: Partial<Parameters<typeof svc.validateCreateInput>[0]> = {},
) =>
  svc.validateCreateInput({
    creationRequestId: "ldr-request-0001",
    request: "Make a quote for ABC Warehouse",
    context: [],
    attachmentIds: [],
    pricing: NO_PRICING,
    ...over,
  });

function addAttachment(
  id: string,
  filename: string,
  ownerKey = holder.owner.ownerKey,
  req = "ldr-request-0001",
) {
  db.seed(schema.lumenDraftAttachments, [
    {
      id,
      ownerKey,
      creationRequestId: req,
      s3Key: `uploads/quick-quote/x/${id}-${filename}`,
      filename,
      mimeType: "application/octet-stream",
      size: 100,
      sha256: id,
      status: "uploaded",
      removedAt: null,
      projectId: null,
    },
  ]);
}

function reading(over: Record<string, unknown> = {}) {
  return {
    documentType: null,
    notes: null,
    questions: [],
    failed: false,
    failureReason: null,
    customer: null,
    location: null,
    scope: null,
    lines: [],
    costs: [],
    unclear: [],
    ...over,
  };
}

const create = (
  over: Partial<Parameters<typeof svc.validateCreateInput>[0]> = {},
) => svc.runLumenDraftCreation(holder.owner, input(over));

const lumenRows = () => rows(schema.lumenMessages);
const formState = (draftId: number) =>
  svc.getDraftState({ data: { kind: "form_draft", draftId } });
const draftIdOf = (r: Awaited<ReturnType<typeof create>>) => {
  if (r.destination.kind !== "form_draft") throw new Error("not a form draft");
  return r.destination.draftId;
};
const payloadOf = async (draftId: number) => {
  const d = await getDraft({ data: draftId });
  if (!d) throw new Error("draft missing");
  return d.payload;
};
const noProjectYet = () => {
  expect(rows(schema.projects)).toHaveLength(0);
  expect(rows(schema.quotes)).toHaveLength(0);
  expect(rows(schema.lineItems)).toHaveLength(0);
};

/** What the form does on a clear chat answer: match → apply → save → resolve. */
async function answerInForm(draftId: number, text: string) {
  const payload = await payloadOf(draftId);
  const m = await svc.matchDraftAnswer({
    data: {
      draftId,
      text,
      sheet: {
        rows: payload.rows.map((r) => ({ id: r.id })),
        internalLaborRate: payload.internalLaborRate,
      },
    },
  });
  if (!m.handled) return null;
  const next = applySheetOps(payload, m.ops);
  await saveDraft({ data: { id: draftId, payload: next } });
  return svc.resolveDraftIssue({
    data: { draftId, issueId: m.issueId, shown: m.shown },
  });
}

/** What Create Project sends for this draft. */
async function createProjectFromDraft(draftId: number) {
  const sheet = await payloadOf(draftId);
  const args = intakeArgsFromSheet(sheet);
  return createProjectFromIntake({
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
}

describe("dashboard Lumen opens a populated New Project form draft", () => {
  it("confirmation saves one project_drafts record — no project, quote or lines — and seeds the form's Lumen once", async () => {
    holder.extract = () => result(completeIntake());
    const r = await create();
    expect(r.destination.kind).toBe("form_draft");
    const draftId = draftIdOf(r);
    expect(r.formDraftId).toBe(draftId);
    expect(rows(schema.projectDrafts)).toHaveLength(1);
    noProjectYet();
    const p = await payloadOf(draftId);
    expect(p.customer).toBe("ABC Warehouse");
    expect(p.address).toBe("12 Dock Rd");
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({
      qty: 48,
      materialCost: 120,
      markupPct: 20,
    });
    // The introduction is in the SHEET conversation keyed by the draft.
    expect(lumenRows()).toHaveLength(1);
    expect(lumenRows()[0]).toMatchObject({
      surface: "sheet",
      draftId,
      quoteId: null,
    });
    expect(String(lumenRows()[0].content)).toMatch(/^I've filled in the form/);
    // Retrying the same confirmed request returns the same draft.
    const again = await create();
    expect(again).toMatchObject({ formDraftId: draftId, alreadyCreated: true });
    expect(rows(schema.projectDrafts)).toHaveLength(1);
    expect(lumenRows()).toHaveLength(1);
    // The Quick Quote intake never doubles as an editable draft.
    expect(rows(schema.quickQuoteDrafts)[0].id).not.toBe(undefined);
    expect(
      (await svc.getDraftState({ data: { kind: "form_draft", draftId } }))
        .exists,
    ).toBe(true);
  });

  it("incomplete input populates the form; placeholders stay unknown through refresh and autosave", async () => {
    const i = completeIntake();
    i.customer = { value: null, source: "missing" };
    i.project = {};
    i.lines[0].material = { amount: null, unit: null, source: "missing" };
    holder.extract = () => result(i);
    const draftId = draftIdOf(await create());
    noProjectYet();
    const s = await formState(draftId);
    expect(s.readiness.ready).toBe(false);
    expect(s.unknownCells).toContain("qq-row-0:materialCost");
    expect(String(lumenRows()[0].content)).toMatch(/I still need/);
    // Autosave of the untouched form (placeholder 0 written back) resolves nothing.
    const p = await payloadOf(draftId);
    expect(p.rows[0].materialCost).toBe(0);
    await saveDraft({ data: { id: draftId, payload: p } });
    expect((await formState(draftId)).unknownCells).toContain(
      "qq-row-0:materialCost",
    );
    // An explicit 0 typed into the "Not provided" cell IS an answer.
    await saveDraft({
      data: {
        id: draftId,
        payload: p,
        touchedCells: ["qq-row-0:materialCost"],
      },
    });
    const after = await formState(draftId);
    expect(after.unknownCells).not.toContain("qq-row-0:materialCost");
    expect(
      after.issues.find((x) => x.id === "row:qq-row-0:materialCost")
        ?.resolution,
    ).toBe("Entered on the form");
  });

  it("prompt + handwritten photo + spreadsheet fill the form; a clear chat answer updates the same draft", async () => {
    const i = emptyIntake();
    i.lines = [
      {
        ...emptyLine(),
        existingFixture: "2x4 T8 troffer",
        product: "Product A",
        quantity: 48,
        quantitySource: "user",
        labor: { amount: 45, unit: "per_fixture", source: "user" },
      },
    ];
    holder.extract = () => result(i);
    addAttachment("lda_photo000001", "counts.jpg");
    addAttachment("lda_sheet000001", "supplier.xlsx");
    holder.readings.lda_photo000001 = {
      outcome: {
        id: "lda_photo000001",
        filename: "counts.jpg",
        status: "read",
      },
      reading: reading({
        customer: "ABC Warehouse",
        lines: [
          {
            key: "l0",
            existingFixture: null,
            product: "Product A",
            quantity: 40,
            materialPerFixture: null,
            laborPerFixture: null,
            laborMinutesPerFixture: null,
            recyclingPerFixture: null,
          },
        ],
      }),
    };
    holder.readings.lda_sheet000001 = {
      outcome: {
        id: "lda_sheet000001",
        filename: "supplier.xlsx",
        status: "read",
      },
      reading: reading({
        lines: [
          {
            key: "l0",
            existingFixture: null,
            product: "Product A",
            quantity: null,
            materialPerFixture: 120,
            laborPerFixture: null,
            laborMinutesPerFixture: null,
            recyclingPerFixture: null,
          },
        ],
      }),
    };
    const draftId = draftIdOf(
      await create({
        attachmentIds: ["lda_photo000001", "lda_sheet000001"],
        pricing: { ...NO_PRICING, markupSource: "user", markupPct: 15 },
      }),
    );
    noProjectYet();
    const p = await payloadOf(draftId);
    expect(p.customer).toBe("ABC Warehouse");
    expect(p.rows[0]).toMatchObject({
      description: "2x4 T8 troffer",
      ledRetrofit: "Product A",
      qty: 48,
      materialCost: 120,
    });
    expect(p.attachedFiles.map((f) => f.filename).sort()).toEqual([
      "counts.jpg",
      "supplier.xlsx",
    ]);
    const s = await formState(draftId);
    expect(s.issues.find((x) => x.kind === "conflict")?.question).toMatch(
      /48.*counts\.jpg.*40/,
    );
    expect(String(lumenRows()[0].content)).toContain("Which is correct?");

    const reply = await answerInForm(draftId, "40");
    expect(reply?.text).toMatch(/^Updated/);
    expect((await payloadOf(draftId)).rows[0].qty).toBe(40);
    expect(
      (await formState(draftId)).issues.find((x) => x.kind === "conflict")
        ?.status,
    ).toBe("resolved");
    expect(rows(schema.projectDrafts)).toHaveLength(1);
    noProjectYet();
  });

  it("manual edits in the form resolve issues, so Lumen won't ask again", async () => {
    const i = completeIntake();
    i.project = {};
    holder.extract = () => result(i);
    const draftId = draftIdOf(await create());
    const p = await payloadOf(draftId);
    await saveDraft({
      data: { id: draftId, payload: { ...p, address: "9 Elm St" } },
    });
    const s = await formState(draftId);
    expect(s.issues.find((x) => x.id === "field:address")?.status).toBe(
      "resolved",
    );
    expect(await answerInForm(draftId, "10 Oak Ave")).toBeNull();
  });

  it("a failed completion leaves the issue open and reports why", async () => {
    const i = completeIntake();
    i.lines[0].quantity = null;
    holder.extract = () => result(i);
    const draftId = draftIdOf(await create());
    // The line the question targets is gone from the live form.
    await expect(
      svc.matchDraftAnswer({
        data: {
          draftId,
          text: "52",
          sheet: { rows: [], internalLaborRate: 100 },
        },
      }),
    ).rejects.toThrow(/no longer on the sheet/);
    expect(
      (await formState(draftId)).issues.find((x) => x.id === "row:qq-row-0:qty")
        ?.status,
    ).toBe("open");
  });

  it("cancelling (no confirm) creates nothing", async () => {
    addAttachment("lda_cancel00001", "notes.pdf");
    await svc.removeLumenDraftAttachment({ data: { id: "lda_cancel00001" } });
    expect(rows(schema.projectDrafts)).toHaveLength(0);
    noProjectYet();
    expect(rows(schema.lumenDraftAttachments)[0].removedAt).toBeTruthy();
  });

  it("double clicks, concurrent tabs and stale workers don't duplicate drafts or introductions", async () => {
    holder.extract = () => result(completeIntake());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    db.beforeUpdate = async (table, values) => {
      if (table === "quick_quote_drafts" && values.stage === "creating")
        await gate;
    };
    const a = create();
    await new Promise((r) => setTimeout(r, 20));
    await expect(create()).rejects.toThrow(/another tab/);
    release();
    const first = await a;
    db.beforeUpdate = null;
    expect(rows(schema.projectDrafts)).toHaveLength(1);
    expect(await create()).toMatchObject({
      formDraftId: first.formDraftId,
      alreadyCreated: true,
    });
    // A stale worker that reclaims the intake still lands on the same draft.
    const intake = rows(schema.quickQuoteDrafts)[0];
    intake.generationStatus = "generating";
    intake.stage = "creating";
    intake.generationStartedAt = new Date(Date.now() - 10 * 60 * 1000);
    expect(await create()).toMatchObject({ formDraftId: first.formDraftId });
    expect(rows(schema.projectDrafts)).toHaveLength(1);
    expect(lumenRows()).toHaveLength(1);
    noProjectYet();
  });

  it("a worker that crashed after saving the draft but before recording it adopts that draft, without overwriting edits", async () => {
    holder.extract = () => result(completeIntake());
    const first = await create();
    const draftId = draftIdOf(first);
    // The user edits the form.
    const p = await payloadOf(draftId);
    await saveDraft({
      data: { id: draftId, payload: { ...p, customer: "ABC Holdings" } },
    });
    // Simulate the crash: the completeness record never got written.
    const st = rows(schema.quoteDraftStates)[0];
    db.all(schema.quoteDraftStates as never).length = 0;
    rows(schema.quickQuoteDrafts)[0].stage = "creating";
    void st;
    const r = await create();
    expect(r.formDraftId).toBe(draftId);
    expect((await payloadOf(draftId)).customer).toBe("ABC Holdings");
    expect(rows(schema.projectDrafts)).toHaveLength(1);
  });

  it("an intentional new request with identical wording creates a separate draft", async () => {
    holder.extract = () => result(completeIntake());
    const a = await create({ creationRequestId: "ldr-request-aaaa" });
    const b = await create({ creationRequestId: "ldr-request-bbbb" });
    expect(a.formDraftId).not.toBe(b.formDraftId);
    expect(rows(schema.projectDrafts)).toHaveLength(2);
  });

  it("one failed file doesn't erase the others or block the draft", async () => {
    holder.extract = () => result(completeIntake());
    addAttachment("lda_good0000001", "supplier.csv");
    addAttachment("lda_bad00000001", "locked.pdf");
    addAttachment("lda_lost0000001", "gone.png");
    holder.readings.lda_good0000001 = {
      outcome: {
        id: "lda_good0000001",
        filename: "supplier.csv",
        status: "read",
      },
      reading: reading({
        costs: [
          {
            key: "e0",
            description: "Permit fee",
            amount: 300,
            basis: "lump_sum",
          },
        ],
      }),
    };
    holder.readings.lda_bad00000001 = {
      outcome: {
        id: "lda_bad00000001",
        filename: "locked.pdf",
        status: "failed",
        error: "“locked.pdf” is password-protected.",
      },
      reading: null,
    };
    holder.readings.lda_lost0000001 = new Error("storage unavailable");
    const draftId = draftIdOf(
      await create({
        attachmentIds: [
          "lda_good0000001",
          "lda_bad00000001",
          "lda_lost0000001",
        ],
      }),
    );
    const s = await formState(draftId);
    expect(
      s.issues.find((x) => x.id === "attachment:lda_bad00000001")?.message,
    ).toMatch(/password-protected/);
    expect(
      s.issues.find((x) => x.id === "attachment:lda_lost0000001")?.message,
    ).toMatch(/storage unavailable/);
    const p = await payloadOf(draftId);
    expect(p.additionalItems.some((x) => /permit/i.test(x.label))).toBe(true);
    expect(s.attachments).toHaveLength(3);
  });

  it("missing AI configuration never inserts sample customer data or fabricated fixtures", async () => {
    holder.extract = () => result(emptyIntake(), false);
    addAttachment("lda_noai0000001", "notes.jpg");
    holder.readings.lda_noai0000001 = {
      outcome: {
        id: "lda_noai0000001",
        filename: "notes.jpg",
        status: "failed",
        error:
          "Scanning isn't available: the AI assistant isn't configured on this app.",
      },
      reading: reading({ failed: true }),
    };
    const draftId = draftIdOf(
      await create({ attachmentIds: ["lda_noai0000001"] }),
    );
    const p = await payloadOf(draftId);
    expect(p.customer).toBe("");
    expect(p.rows).toHaveLength(0);
    expect(JSON.stringify(rows(schema.projectDrafts))).not.toMatch(
      /Sample Customer/,
    );
    const s = await formState(draftId);
    expect(s.issues.some((x) => x.id === "notice:ai")).toBe(true);
    expect(s.issues.some((x) => x.id === "lines:none")).toBe(true);
  });

  it("private attachments: refused to others before linking; visible like the draft's files after", async () => {
    addAttachment("lda_dana0000001", "dana.pdf");
    holder.owner = { ownerKey: "eve@candela.test", ownerName: "Eve" };
    holder.extract = () => result(completeIntake());
    await expect(
      create({
        creationRequestId: "ldr-eve-000001",
        attachmentIds: ["lda_dana0000001"],
      }),
    ).rejects.toThrow(/no longer available/);
    await expect(
      svc.getLumenDraftAttachmentUrl({ data: { id: "lda_dana0000001" } }),
    ).rejects.toThrow(/not found/);
    await expect(
      svc.removeLumenDraftAttachment({ data: { id: "lda_dana0000001" } }),
    ).rejects.toThrow();
    expect(
      (await checkUploadKey(rows(schema.lumenDraftAttachments)[0].s3Key)).ok,
    ).toBe(false);
    expect(holder.presigned).toHaveLength(0);
    // Dana confirms; the file joins her (workspace-visible) form draft.
    holder.owner = { ownerKey: "dana@candela.test", ownerName: "Dana" };
    holder.readings.lda_dana0000001 = {
      outcome: { id: "lda_dana0000001", filename: "dana.pdf", status: "read" },
      reading: reading(),
    };
    await create({ attachmentIds: ["lda_dana0000001"] });
    holder.owner = { ownerKey: "eve@candela.test", ownerName: "Eve" };
    expect(
      (
        await svc.getLumenDraftAttachmentUrl({
          data: { id: "lda_dana0000001" },
        })
      ).filename,
    ).toBe("dana.pdf");
    expect(
      (await checkUploadKey(rows(schema.lumenDraftAttachments)[0].s3Key)).ok,
    ).toBe(true);
    // Still linked to a draft: it can't be removed out from under it.
    holder.owner = { ownerKey: "dana@candela.test", ownerName: "Dana" };
    await expect(
      svc.removeLumenDraftAttachment({ data: { id: "lda_dana0000001" } }),
    ).rejects.toThrow();
  });

  it("an introduction that failed to write is seeded on the next call — once", async () => {
    holder.extract = () => result(completeIntake());
    const orig = db.insertRow.bind(db);
    let failNext = true;
    db.insertRow = (name: string, values: Row) => {
      if (name === "lumen_messages" && failNext) {
        failNext = false;
        throw new Error("connection reset");
      }
      return orig(name, values);
    };
    const r = await create();
    expect(lumenRows()).toHaveLength(0);
    expect(rows(schema.quoteDraftStates)[0].introSeededAt).toBeNull();
    await create();
    await create();
    expect(lumenRows()).toHaveLength(1);
    expect(lumenRows()[0].draftId).toBe(r.formDraftId);
  });
});

describe("Create Project is the explicit transition", () => {
  async function incompleteDraftWithFile() {
    const i = completeIntake();
    i.project = {};
    holder.extract = () => result(i);
    addAttachment("lda_proj0000001", "plan.pdf");
    holder.readings.lda_proj0000001 = {
      outcome: { id: "lda_proj0000001", filename: "plan.pdf", status: "read" },
      reading: reading(),
    };
    return draftIdOf(await create({ attachmentIds: ["lda_proj0000001"] }));
  }

  it("carries completeness, files and chat history to the new quote, and stays guarded", async () => {
    const draftId = await incompleteDraftWithFile();
    noProjectYet();
    const created = await createProjectFromDraft(draftId);
    expect(rows(schema.projects)).toHaveLength(1);
    expect(rows(schema.quotes)[0].status).toBe("draft");
    // Completeness moved to the quote (not lost → not silently "ready").
    const st = rows(schema.quoteDraftStates)[0];
    expect(st).toMatchObject({
      targetKind: "quote",
      projectId: created.projectId,
      quoteId: created.quoteId,
      draftId: null,
    });
    expect(
      (await svc.getDraftState({ data: created.projectId })).readiness.ready,
    ).toBe(false);
    // Files: linked without re-uploading, and readable on the project.
    expect(rows(schema.files).map((f) => f.filename)).toEqual(["plan.pdf"]);
    expect(rows(schema.lumenDraftAttachments)[0].projectId).toBe(
      created.projectId,
    );
    // The form's conversation (with Lumen's intro) follows the project.
    expect(lumenRows()[0].projectId).toBe(created.projectId);
    // The form then retires its draft; the record survives.
    await deleteDraft({ data: { id: draftId, keepFiles: true } });
    expect(rows(schema.quoteDraftStates)).toHaveLength(1);
    // Send/finalize stays blocked until resolved.
    await expect(
      updateQuote({ data: { id: created.quoteId, data: { status: "sent" } } }),
    ).rejects.toThrow(/needs details/);
    process.env.RESEND_API_KEY = "test-key";
    const sent = await sendQuoteEmail({
      data: { projectId: created.projectId, pdfBase64: "" },
    });
    expect(sent.ok).toBe(false);
    db.seed(schema.approvals, [
      { quoteId: created.quoteId, flaggedBy: "Dana", status: "pending" },
    ]);
    await expect(
      approveApproval({ data: Number(rows(schema.approvals)[0].id) }),
    ).rejects.toThrow(/needs details/);
    // Resolved on the quote, the normal workflow works again.
    rows(schema.approvals)[0].status = "changes";
    await svc.applyIssueValue(
      created.projectId,
      "field:address",
      "9 Elm St",
      "Dana",
      "9 Elm St",
    );
    await updateQuote({
      data: { id: created.quoteId, data: { status: "sent" } },
    });
    expect(rows(schema.quotes)[0].status).toBe("sent");
  });

  it("a retried Create Project returns the same project", async () => {
    const draftId = await incompleteDraftWithFile();
    const a = await createProjectFromDraft(draftId);
    const b = await createProjectFromDraft(draftId);
    expect(b.projectId).toBe(a.projectId);
    expect(rows(schema.projects)).toHaveLength(1);
    // And a retried confirmation now points at that project.
    const again = await create({ attachmentIds: ["lda_proj0000001"] });
    expect(again.destination).toEqual({
      kind: "quote",
      projectId: a.projectId,
    });
  });

  it("issues keep targeting the same rows after the transition (stable row ids)", async () => {
    const i = completeIntake();
    i.lines[0].material = { amount: null, unit: null, source: "missing" };
    holder.extract = () => result(i);
    const draftId = draftIdOf(await create());
    const created = await createProjectFromDraft(draftId);
    const line = rows(schema.lineItems).find(
      (l) => l.kind === "fixture",
    ) as Row;
    expect(line.sheetRowId).toBe("qq-row-0");
    const s = await svc.getDraftState({ data: created.projectId });
    expect(s.unknownCells).toContain("qq-row-0:materialCost");
    await svc.applyIssueValue(
      created.projectId,
      "row:qq-row-0:materialCost",
      120,
      "Dana",
      "$120",
    );
    expect(
      Number(
        (rows(schema.lineItems).find((l) => l.kind === "fixture") as Row)
          .materialCostPer,
      ),
    ).toBe(120);
  });

  it("manual sheet edits on the new quote keep resolving the carried-over issues", async () => {
    const i = completeIntake();
    i.project = {};
    holder.extract = () => result(i);
    const created = await createProjectFromDraft(draftIdOf(await create()));
    await applySheetOpsToProject({
      projectId: created.projectId,
      ops: [{ type: "set_sheet_field", field: "address", value: "9 Elm St" }],
      source: "manual",
      userName: "Dana",
    });
    const s = await svc.getDraftState({ data: created.projectId });
    expect(s.issues.find((x) => x.id === "field:address")?.status).toBe(
      "resolved",
    );
  });

  it("existing quotes without draft metadata stay complete and sendable", async () => {
    db.seed(schema.projects, [
      {
        id: 50,
        name: "Old",
        customer: "C",
        address: "",
        city: "",
        state: "",
        sheetRevision: 1,
        projectedRevision: 1,
      },
    ]);
    db.seed(schema.quotes, [
      { id: 70, projectId: 50, quoteNumber: "Q-00050", status: "draft" },
    ]);
    const s = await svc.getDraftState({ data: 50 });
    expect(s.exists).toBe(false);
    expect(s.readiness.ready).toBe(true);
    await updateQuote({ data: { id: 70, data: { status: "sent" } } });
    expect(rows(schema.quotes)[0].status).toBe("sent");
  });
});

describe("NorthBridge: both request formats populate the New Project form draft", () => {
  const cases = [
    { name: "Markdown table", key: "ldr-northbridge-md" },
    { name: "paragraph", key: "ldr-northbridge-para" },
  ];
  it.each(
    cases,
  )("$name: 20 rows with every value, kept through refresh and autosave", async ({
    name,
    key,
  }) => {
    const nb = await import("@/test/northBridge");
    const { readExtraction } = await import("@/lib/quickQuoteInstructions");
    const { computeQuote } = await import("@/lib/pricing");
    const { projectLineItems } = await import("@/lib/sheetModel");
    const request = nb.withMaterialPerFixture(
      name === "paragraph" ? nb.NORTHBRIDGE_PARAGRAPH : nb.NORTHBRIDGE_MARKDOWN,
    );
    // The real grounding path on a structurally valid model reading.
    holder.extract = (req) =>
      result(
        readExtraction({
          request: req,
          clarifications: [],
          context: [],
          ai: nb.northBridgeReading(),
        }),
      );
    // A table request goes through the review step first (the dialog sends
    // the reviewed table); the paragraph has no table to review.
    const { reviewFromRequest, reviewProblems } = await import(
      "@/lib/fixtureTable"
    );
    const reviewedTable = reviewFromRequest(request);
    if (name === "paragraph") expect(reviewedTable).toBeNull();
    else {
      await expect(async () =>
        create({ creationRequestId: `${key}-unreviewed`, request }),
      ).rejects.toThrow(/Review the fixture table/);
      expect(reviewedTable && reviewProblems(reviewedTable)).toEqual([]);
    }
    const draftId = draftIdOf(
      await create({ creationRequestId: key, request, reviewedTable }),
    );
    noProjectYet();
    const check = (p: Awaited<ReturnType<typeof payloadOf>>) => {
      expect(p.customer).toBe("NorthBridge Healthcare");
      expect(p.estimatorName).toBe("Dana Reyes");
      expect(p.contactPerson).toBe("");
      expect(p.rows).toHaveLength(20);
      p.rows.forEach((r, k) => {
        const o = nb.NORTHBRIDGE_ROWS[k];
        expect(r.description.replace(/s$/, ""), `row ${k + 1}`).toBe(
          o.existing.replace(/s$/, ""),
        );
        expect(r, `row ${k + 1}`).toMatchObject({
          qty: o.qty,
          materialCost: o.material,
          laborMinutes: o.laborMin,
          markupPct: 10,
          miscCost: o.misc,
          recyclingCost: 0,
          wattsBefore: o.oldW,
          wattsAfter: o.newW,
        });
      });
      expect(p).toMatchObject({
        internalLaborRate: 96,
        energyRatePerKwh: 0.13,
        annualOperatingHours: 5200,
        incentivePerWatt: 0,
        salesTaxPct: 0,
        incentivesEnabled: false,
        equipmentBudget: 350,
      });
      expect(p.additionalItems.map((a) => a.amount)).toEqual([500, 250]);
      const q = computeQuote(
        projectLineItems(p),
        {
          materialMarkupPct: 0.15,
          depositPct: 0,
          incentivePerWatt: 0,
          energyRatePerKwh: 0.13,
          annualOperatingHours: 5200,
          madeInIllinoisBonusPct: 0,
          salesTaxPct: 0,
        } as never,
        "turnkey",
      );
      expect(q.net).toBeCloseTo(134764.6, 6);
      expect(q.kwhPerYear).toBeCloseTo(377556.4, 4);
    };
    check(await payloadOf(draftId));
    const s = await formState(draftId);
    expect(s.unknownCells).toEqual([]);
    // Autosave the untouched form, then refresh/reopen.
    await saveDraft({
      data: { id: draftId, payload: await payloadOf(draftId) },
    });
    check(await payloadOf(draftId));
    // Retrying the confirmed request reopens the same draft.
    const again = await create({
      creationRequestId: key,
      request,
      reviewedTable,
    });
    expect(again).toMatchObject({ formDraftId: draftId, alreadyCreated: true });
    check(await payloadOf(draftId));
  });
});
