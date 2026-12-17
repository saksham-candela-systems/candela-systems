/**
 * Drawing-takeoff build stage against an in-memory database:
 *  - rebuilding from the same checkpoints (a retry/resume) never duplicates rows;
 *  - a reviewer's correction survives a rebuild, and a changed extraction is
 *    flagged instead of overwriting it;
 *  - a revision run carries forward corrections only where the drawing didn't change;
 *  - missing referenced drawings are reported, not treated as zero;
 *  - cross-project access is refused and exports are tied to their run.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { FakeDb } from "./fakeDb";
import { getDb } from "@/lib/db";

const holder = vi.hoisted(() => ({ db: null as unknown }));
const aiCheck = vi.hoisted(() => vi.fn());
const stageCall = vi.hoisted(() => vi.fn());
vi.mock("@/server/s3/client", () => ({
  // A real 20-page PDF: the pipeline now attaches page subsets, not raw bytes.
  downloadFile: async () => {
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    for (let i = 0; i < 20; i++) doc.addPage([3024, 2160]);
    return doc.save();
  },
}));
vi.mock("@/server/takeoff/ai", () => ({
  checkTakeoffAi: aiCheck,
  invalidateAiCheck: vi.fn(),
  callStage: stageCall,
  promptFingerprint: async () => ({
    model: "verified-model",
    hash: "prompt-123",
  }),
}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@tanstack/react-start/server-only", () => ({}));
vi.mock("@/server/jobs/worker", () => ({
  wakeWorker: vi.fn(),
  ensureWorker: vi.fn(),
}));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Rev Iewer",
    email: "r@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs, sql: () => 0 };
});

const { buildRows, checkRun, advanceRun } = await import(
  "@/server/takeoff/pipeline"
);
const svc = await import("@/services/db/takeoffService");

let db: FakeDb;

const legend = {
  symbols: [
    {
      tag: "SD",
      variant: null,
      description: "Smoke detector",
      discipline: "fire_alarm",
      category: "detector",
      manufacturer: "Acme",
      model: "SD-1",
      rating: null,
      mounting: "ceiling",
      condition: "new",
      notes: null,
      sourceKind: "legend",
    },
    {
      tag: "SD",
      variant: "CO",
      description: "Smoke/CO detector",
      discipline: "fire_alarm",
      category: "detector",
      manufacturer: null,
      model: null,
      rating: null,
      mounting: null,
      condition: "new",
      notes: null,
      sourceKind: "legend",
    },
    {
      tag: "A",
      variant: null,
      description: "2x4 LED troffer",
      discipline: "electrical",
      category: "lighting fixture",
      manufacturer: null,
      model: null,
      rating: "40W",
      mounting: null,
      condition: "new",
      notes: null,
      sourceKind: "fixture_schedule",
    },
  ],
  scopeNotes: [],
  feeders: [
    {
      from: "MDP",
      to: "Panel A",
      sets: 4,
      conductorsPerSet: 4,
      conductorSize: "500 kcmil",
      conductorMaterial: "CU",
      groundSize: "#2",
      groundsPerSet: 1,
      conduitSize: '4"',
      conduitType: "EMT",
      statedLengthFt: null,
      note: null,
    },
  ],
  references: ["AX100-AX101", "LS101"],
};

const plan = (smoke: number) => ({
  counts: [
    {
      tag: "SD",
      variant: null,
      discipline: "fire_alarm",
      condition: "new",
      region: "Corridor",
      qty: smoke,
      context: "plan",
      ambiguous: false,
      note: null,
      box: null,
    },
    {
      tag: "SD",
      variant: "CO",
      discipline: "fire_alarm",
      condition: "new",
      region: "Unit 2A",
      qty: 2,
      context: "plan",
      ambiguous: false,
      note: null,
      box: null,
    },
    {
      tag: "SD",
      variant: null,
      discipline: "fire_alarm",
      condition: "new",
      region: "Legend",
      qty: 1,
      context: "legend",
      ambiguous: false,
      note: null,
      box: null,
    },
    {
      tag: "A",
      variant: null,
      discipline: "electrical",
      condition: "new",
      region: "Office",
      qty: 6,
      context: "plan",
      ambiguous: false,
      note: null,
      box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
    },
    {
      tag: "Q",
      variant: null,
      discipline: "electrical",
      condition: "new",
      region: "Lobby",
      qty: null,
      context: "plan",
      ambiguous: true,
      note: "illegible",
      box: null,
    },
  ],
  feeders: [],
  unreadRegions: [],
  complete: true,
});

function seedRun(
  id: number,
  projectId: number,
  smoke: number,
  baseRunId: number | null = null,
) {
  db.seed(schema.takeoffRuns, [
    {
      id,
      projectId,
      baseRunId,
      status: "building",
      disciplines: JSON.stringify([
        "electrical",
        "fire_alarm",
        "communications",
      ]),
      drawingFileIds: "[1]",
      templateFileId: null,
      rateSource: "none",
      templateSummary: null,
      parserVersion: "takeoff-1",
      model: null,
      laborRate: 90,
      adjustments: "[]",
      error: null,
      revision: 0,
      appliedAt: null,
      appliedSheetRevision: null,
      ownerKey: "o",
      createdBy: "x",
      createdAt: new Date(),
      updatedAt: new Date(),
      heartbeatAt: null,
    },
  ]);
  const sheet = (
    sid: number,
    page: number,
    label: string,
    kind: string,
    extra: Record<string, unknown>,
  ) => ({
    id: sid,
    runId: id,
    fileId: 1,
    fileHash: "h",
    pageNumber: page,
    sheetLabel: label,
    sheetKey: label.replace(".", ""),
    title: null,
    discipline: "electrical",
    kind,
    floor: "Level 2",
    revision: null,
    revisionDate: null,
    scaleText: null,
    scaleNone: false,
    widthPt: null,
    heightPt: null,
    orientation: null,
    contents: "[]",
    references: JSON.stringify(kind === "legend" ? legend.references : []),
    indexStatus: "done",
    legendStatus: "done",
    planStatus: "done",
    attempts: 0,
    error: null,
    fromCache: false,
    legendResult: null,
    planResult: null,
    ...extra,
  });
  db.seed(schema.takeoffSheets, [
    sheet(id * 10 + 1, 1, "E.001", "legend", {
      legendResult: JSON.stringify(legend),
      planStatus: "skipped",
    }),
    sheet(id * 10 + 2, 2, "E.201", "plan", {
      legendStatus: "skipped",
      planResult: JSON.stringify(plan(smoke)),
    }),
  ]);
}

async function run(id: number) {
  return db
    .all(schema.takeoffRuns)
    .find(
      (r) => r.id === id,
    ) as unknown as typeof schema.takeoffRuns.$inferSelect;
}
const rowsOf = (runId: number) =>
  db
    .all(schema.takeoffRows)
    .filter(
      (r) => r.runId === runId,
    ) as (typeof schema.takeoffRows.$inferSelect)[];

beforeEach(async () => {
  stageCall.mockReset();
  aiCheck
    .mockReset()
    .mockResolvedValue({ ok: true, stages: [{ model: "verified-model" }] });
  db = new FakeDb({
    projects: schema.projects,
    files: schema.files,
    takeoffRuns: schema.takeoffRuns,
    projectCostBooks: schema.projectCostBooks,
    backgroundJobs: schema.backgroundJobs,
    takeoffSheets: schema.takeoffSheets,
    takeoffSymbols: schema.takeoffSymbols,
    takeoffDetections: schema.takeoffDetections,
    takeoffRows: schema.takeoffRows,
    takeoffIssues: schema.takeoffIssues,
    takeoffCorrections: schema.takeoffCorrections,
    takeoffRates: schema.takeoffRates,
    takeoffExports: schema.takeoffExports,
    takeoffCache: schema.takeoffCache,
    changeEvents: schema.changeEvents,
    editRevisions: schema.editRevisions,
    cellInputs: schema.cellInputs,
  });
  holder.db = db;
  expect(await getDb()).toBe(db);
});

describe("takeoff recovery", () => {
  it("records the model and prompt fingerprint used by successful indexing", async () => {
    seedRun(1, 100, 5);
    db.seed(schema.files, [{ id: 1, s3Key: "uploads/test.pdf" }]);
    for (const s of db.all(schema.takeoffSheets)) s.indexStatus = "pending";
    stageCall.mockResolvedValue({
      attempts: 1,
      data: {
        pages: [1, 2].map((pageNumber) => ({
          pageNumber,
          sheetLabel: `E-${pageNumber}`,
          kind: "plan",
          discipline: "electrical",
          readable: true,
          contents: [],
          references: [],
        })),
      },
    });
    await advanceRun(1);
    const provenance = JSON.parse(
      String(db.all(schema.takeoffSheets)[0].provenance),
    );
    expect(provenance.index).toMatchObject({
      model: "verified-model",
      promptHash: "prompt-123",
      fromCache: false,
    });
    expect(
      db.all(schema.takeoffSheets).every((s) => s.indexStatus === "done"),
    ).toBe(true);
  });
  it("a fatal Messages error after preflight stops later page requests", async () => {
    seedRun(1, 100, 5);
    db.seed(schema.files, [{ id: 1, s3Key: "uploads/test.pdf" }]);
    for (const s of db.all(schema.takeoffSheets)) s.indexStatus = "pending";
    stageCall.mockRejectedValue({
      info: {
        category: "model_unavailable",
        scope: "configuration",
        retryable: false,
        attempts: 1,
        message: "Retired model",
      },
    });
    expect(await advanceRun(1)).toMatchObject({ status: "blocked" });
    await advanceRun(1);
    expect(stageCall).toHaveBeenCalledTimes(1);
    expect(rowsOf(1)).toHaveLength(0);
  });
  it("pipeline calls share the six-request budget and all-failed never builds", async () => {
    seedRun(1, 100, 5);
    db.seed(schema.files, [{ id: 1, s3Key: "uploads/test.pdf" }]);
    for (const s of db.all(schema.takeoffSheets))
      Object.assign(s, {
        indexStatus: "pending",
        legendStatus: "pending",
        planStatus: "pending",
      });
    stageCall.mockImplementation(async ({ budget }) => {
      throw {
        info: {
          category: "provider_error",
          scope: "transient",
          retryable: true,
          attempts: Math.min(4, budget),
          message: "Temporary failure",
        },
      };
    });
    await advanceRun(1);
    await advanceRun(1);
    expect(stageCall.mock.calls.map(([c]) => c.budget)).toEqual([6, 2]);
    expect(await advanceRun(1)).toMatchObject({ status: "failed" });
    expect(rowsOf(1)).toHaveLength(0);
    expect(
      db.all(schema.takeoffSheets).every((s) => s.planStatus === "blocked"),
    ).toBe(true);
  });
  it("configuration failure blocks the run before any PDF is fetched", async () => {
    seedRun(1, 100, 5);
    for (const s of db.all(schema.takeoffSheets)) s.indexStatus = "pending";
    aiCheck.mockResolvedValue({
      ok: false,
      error: {
        category: "model_unavailable",
        scope: "configuration",
        message: "Retired",
        attempts: 1,
      },
    });
    expect(await advanceRun(1)).toMatchObject({
      status: "blocked",
      done: true,
    });
    expect((await run(1)).status).toBe("blocked");
    expect(db.all(schema.takeoffRows)).toHaveLength(0);
    expect(
      db.all(schema.takeoffSheets).every((s) => s.indexStatus === "pending"),
    ).toBe(true);
    await advanceRun(1);
    expect(aiCheck).toHaveBeenCalledTimes(1);
  });
  it("through the real worker handler a blocked run is recorded as a blocked job, not done", async () => {
    seedRun(1, 100, 5);
    for (const s of db.all(schema.takeoffSheets)) s.indexStatus = "pending";
    aiCheck.mockResolvedValue({
      ok: false,
      error: {
        category: "key_missing",
        scope: "configuration",
        message: "No key",
        attempts: 1,
      },
    });
    const { jobHandlers } = await vi.importActual<
      typeof import("@/server/jobs/worker")
    >("@/server/jobs/worker");
    const { runOneStep } = await import("@/server/jobs/core");
    const job = {
      id: 1,
      kind: "general" as const,
      targetId: 1,
      projectId: 1,
      status: "queued" as const,
      leaseOwner: null,
      stepsDone: 0,
      attempts: 0,
    };
    const calls: string[] = [];
    const store = {
      claim: async () => ({ ...job }),
      heartbeat: async () => true,
      guard: async <T>(_id: number, _o: string, w: PromiseLike<T>) => w,
      completeStep: async (_id: number, _o: string, r: { done: boolean }) => {
        calls.push(r.done ? "done" : "progress");
        return true;
      },
      fail: async (_id: number, _o: string, e: { kind: string }) => {
        calls.push(`fail:${e.kind}`);
      },
    };
    await runOneStep({ store, owner: "w", handlers: await jobHandlers() });
    expect(calls).toEqual(["fail:configuration"]);
  });
  it("does not reset anything until configuration is usable", async () => {
    seedRun(1, 100, 5);
    const before = JSON.stringify(db.all(schema.takeoffSheets));
    aiCheck.mockResolvedValue({
      ok: false,
      error: { message: "Access denied" },
    });
    await expect(
      svc.retryTakeoff({
        data: { projectId: 100, runId: 1, sheetId: null },
      } as never),
    ).rejects.toThrow("Nothing was reset");
    expect(JSON.stringify(db.all(schema.takeoffSheets))).toBe(before);
  });
  it("resume preserves successful checkpoints, rates, and corrections", async () => {
    seedRun(1, 100, 5);
    (await run(1)).templateSummary = '{"drawingRefs":[]}';
    db.seed(schema.takeoffRates, [
      { id: 1, runId: 1, materialRate: 21, description: "Preserved rate" },
    ]);
    const savedRates = JSON.stringify(db.all(schema.takeoffRates));
    await buildRows(await run(1));
    const row = rowsOf(1)[0];
    await svc.updateTakeoffRow({
      data: { projectId: 100, runId: 1, rowId: row.id, patch: { qty: 123 } },
    } as never);
    const count = rowsOf(1).length;
    const first = db.all(schema.takeoffSheets)[0];
    const checkpoint = first.legendResult;
    const second = db.all(schema.takeoffSheets)[1];
    second.planStatus = "failed";
    second.error = "Temporary failure";
    (await run(1)).status = "failed";
    await svc.retryTakeoff({
      data: { projectId: 100, runId: 1, sheetId: null },
    } as never);
    expect(first.legendResult).toBe(checkpoint);
    expect(first.legendStatus).toBe("done");
    expect((await run(1)).templateSummary).toBe('{"drawingRefs":[]}');
    expect(JSON.stringify(db.all(schema.takeoffRates))).toBe(savedRates);
    expect(second.planStatus).toBe("pending");
    expect(rowsOf(1).find((r) => r.id === row.id)?.qty).toBe(123);
    second.planResult = JSON.stringify(plan(5));
    second.planStatus = "done";
    await buildRows(await run(1));
    await buildRows(await run(1));
    expect(rowsOf(1)).toHaveLength(count);
    expect(rowsOf(1).find((r) => r.id === row.id)?.qty).toBe(123);
    expect(db.all(schema.takeoffCorrections).length).toBeGreaterThan(0);
  });
  it("empty failed and empty ready runs cannot apply", () => {
    expect(() => svc.assertApplicable("failed", [])).toThrow(
      "no estimate rows",
    );
    expect(() => svc.assertApplicable("ready", [])).toThrow("no estimate rows");
    expect(() =>
      svc.assertApplicable("blocked", [
        { rowKey: "AI|1", reviewStatus: "accepted" },
      ]),
    ).toThrow("did not finish");
    expect(() =>
      svc.assertApplicable("blocked", [
        { rowKey: "manual|1", reviewStatus: "edited" },
      ]),
    ).not.toThrow();
  });
});

describe("takeoff build", () => {
  it("aggregates counts, keeps variants apart and ignores legend symbols", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const rows = rowsOf(1);
    const smoke = rows.find((r) => r.description === "Smoke detector");
    const co = rows.find((r) => r.description === "Smoke/CO detector");
    expect(smoke?.qty).toBe(5);
    expect(smoke?.tab).toBe("fire_alarm");
    expect(co?.qty).toBe(2);
    const unmapped = rows.find((r) => r.description.includes("Unmapped"));
    expect(unmapped?.qty).toBeNull(); // unknown, not 0
    expect(JSON.parse(unmapped?.reviewReasons ?? "[]")).toEqual(
      expect.arrayContaining(["unmapped_symbol", "missing_quantity"]),
    );
  });

  it("calculates feeders in code and keeps an unknown route unknown", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const conductor = rowsOf(1).find((r) => r.rowKey.endsWith("|conductor"));
    expect(conductor?.unit).toBe("LF");
    expect(conductor?.qty).toBeNull();
    expect(conductor?.assumptions).toMatch(/not shown/);
  });

  it("a drawn route is measured under the sheet's view scale and fills conductor/conduit footage", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const sheet = db
      .all(schema.takeoffSheets)
      .find((x) => x.sheetLabel === "E.201");
    Object.assign(sheet as object, { scaleText: '1/8" = 1\'-0"' });
    const conductor = rowsOf(1).find((r) => r.rowKey.endsWith("|conductor"));
    const calc = JSON.parse(String(conductor?.calc));
    const save = (route: unknown) =>
      svc.updateFeeder({
        data: {
          projectId: 100,
          runId: 1,
          rowId: conductor?.id as string,
          calc: { ...calc, sets: 2, conductorsPerSet: 4, route },
        },
      } as never);
    // 720 pt at 1/8" = 1'-0" (1 in paper = 8 ft) → 80 ft
    await save({
      sheetLabel: "E.201",
      scaleLabel: null,
      vertices: [
        { x: 0, y: 0 },
        { x: 720, y: 0 },
      ],
    });
    let rows = rowsOf(1);
    expect(rows.find((r) => r.rowKey.endsWith("|conductor"))?.qty).toBe(640);
    expect(rows.find((r) => r.rowKey.endsWith("|conduit"))?.qty).toBe(160);
    expect(rows.find((r) => r.rowKey.endsWith("|conductor"))?.qtyBasis).toBe(
      "measured",
    );
    expect(
      rows.find((r) => r.rowKey.endsWith("|conductor"))?.assumptions,
    ).toMatch(/Measured route: E.201: 2 vertices, 720 pt/);
    // NTS → unresolved, not measured.
    Object.assign(sheet as object, { scaleText: "NTS" });
    await save({
      sheetLabel: "E.201",
      scaleLabel: null,
      vertices: [
        { x: 0, y: 0 },
        { x: 720, y: 0 },
      ],
    });
    rows = rowsOf(1);
    expect(rows.find((r) => r.rowKey.endsWith("|conductor"))?.qty).toBeNull();
    expect(
      rows.find((r) => r.rowKey.endsWith("|conductor"))?.assumptions,
    ).toMatch(/not to scale|NTS/);
  });

  it("rebuilding from the same checkpoints (retry/resume) does not duplicate rows", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const first = rowsOf(1)
      .map((r) => r.id)
      .sort();
    await buildRows(await run(1));
    await buildRows(await run(1));
    expect(
      rowsOf(1)
        .map((r) => r.id)
        .sort(),
    ).toEqual(first);
    const dets = db.all(schema.takeoffDetections);
    expect(new Set(dets.map((d) => d.id)).size).toBe(dets.length);
  });

  it("preserves a manual correction across a rebuild and flags a changed extraction", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const smoke = rowsOf(1).find((r) => r.description === "Smoke detector");
    await svc.updateTakeoffRow({
      data: {
        projectId: 100,
        runId: 1,
        rowId: smoke?.id as string,
        patch: { qty: 6 },
      },
    } as never);
    // Same checkpoints → no conflict, value kept.
    await buildRows(await run(1));
    let after = rowsOf(1).find((r) => r.id === smoke?.id);
    expect(after?.qty).toBe(6);
    expect(after?.qtyBasis).toBe("manual");
    expect(after?.reviewStatus).toBe("edited");
    expect(
      db.all(schema.takeoffCorrections).some((c) => c.field === "qty"),
    ).toBe(true);
    // A re-read sheet now reports 7 → the correction stays, the row is flagged.
    const sheet = db
      .all(schema.takeoffSheets)
      .find((s) => s.sheetLabel === "E.201");
    if (sheet) sheet.planResult = JSON.stringify(plan(7));
    await buildRows(await run(1));
    after = rowsOf(1).find((r) => r.id === smoke?.id);
    expect(after?.qty).toBe(6);
    expect(JSON.parse(after?.reviewReasons ?? "[]")).toContain(
      "correction_conflict",
    );
    // The original extraction evidence is never overwritten.
    expect(JSON.parse(after?.original ?? "{}").qty).toBe(5);
  });

  it("a revision run carries corrections forward only where the drawing did not change", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    for (const r of rowsOf(1)) {
      await svc.reviewTakeoffRows({
        data: { projectId: 100, runId: 1, rowIds: [r.id], action: "accept" },
      } as never);
    }
    const co1 = rowsOf(1).find((r) => r.description === "Smoke/CO detector");
    await svc.updateTakeoffRow({
      data: {
        projectId: 100,
        runId: 1,
        rowId: co1?.id as string,
        patch: { materialRate: 61 },
      },
    } as never);

    seedRun(2, 100, 9, 1); // smoke count changed 5 → 9; CO unchanged
    await buildRows(await run(2));
    const smoke2 = rowsOf(2).find((r) => r.description === "Smoke detector");
    const co2 = rowsOf(2).find((r) => r.description === "Smoke/CO detector");
    expect(smoke2?.changeKind).toBe("changed");
    expect(smoke2?.reviewStatus).toBe("proposed");
    expect(JSON.parse(smoke2?.reviewReasons ?? "[]")).toContain(
      "changed_since_base",
    );
    expect(co2?.changeKind).toBe("unchanged");
    expect(co2?.materialRate).toBe(61);
    expect(rowsOf(1)).toHaveLength(rowsOf(2).length); // base run untouched
  });

  it("reports referenced drawings that were not supplied", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    await checkRun(await run(1));
    const msgs = db.all(schema.takeoffIssues).map((i) => String(i.message));
    for (const ref of ["AX100", "AX101", "LS101"]) {
      expect(
        msgs.some((m) => m.startsWith(ref) && m.includes("NOT quantified")),
      ).toBe(true);
    }
  });
});

describe("takeoff access", () => {
  it("refuses to read or edit a run through another project's id", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const rowId = rowsOf(1)[0].id;
    await expect(
      svc.getTakeoffWorkspace({ data: { projectId: 999, runId: 1 } } as never),
    ).rejects.toThrow(/another project/);
    await expect(
      svc.updateTakeoffRow({
        data: { projectId: 999, runId: 1, rowId, patch: { qty: 1 } },
      } as never),
    ).rejects.toThrow(/another project/);
    await expect(
      svc.exportTakeoffWorkbook({
        data: { projectId: 999, runId: 1 },
      } as never),
    ).rejects.toThrow(/another project/);
    await expect(
      svc.applyTakeoffToSheet({ data: { projectId: 999, runId: 1 } } as never),
    ).rejects.toThrow(/another project/);
  });

  it("refuses a row id from a different run", async () => {
    seedRun(1, 100, 5);
    seedRun(2, 100, 5);
    await buildRows(await run(1));
    const foreign = rowsOf(1)[0].id;
    await expect(
      svc.updateTakeoffRow({
        data: { projectId: 100, runId: 2, rowId: foreign, patch: { qty: 1 } },
      } as never),
    ).rejects.toThrow(/not part of this takeoff/);
  });

  it("validates edits: negative or non-numeric quantities are refused; blank means unknown", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const rowId = rowsOf(1)[0].id;
    await expect(
      svc.updateTakeoffRow({
        data: { projectId: 100, runId: 1, rowId, patch: { qty: -1 } },
      } as never),
    ).rejects.toThrow();
    await svc.updateTakeoffRow({
      data: { projectId: 100, runId: 1, rowId, patch: { qty: null } },
    } as never);
    const r = rowsOf(1).find((x) => x.id === rowId);
    expect(r?.qty).toBeNull();
    expect(r?.qtyBasis).toBe("unknown");
  });

  it("will not apply unreviewed rows to the costing sheet", async () => {
    seedRun(1, 100, 5);
    await buildRows(await run(1));
    const r = db.all(schema.takeoffRuns)[0];
    r.status = "ready";
    await expect(
      svc.applyTakeoffToSheet({ data: { projectId: 100, runId: 1 } } as never),
    ).rejects.toThrow(/not been reviewed/);
  });
});
