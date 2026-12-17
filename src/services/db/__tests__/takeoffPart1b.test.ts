/**
 * General takeoff, Part 1B, through the real build stage, service functions
 * and export data against an in-memory database:
 *  - AMS D1 and CRES D1 legends produce separate, correctly described rows;
 *  - two unresolved AMS-E101 copies leave the AMS quantity unresolved;
 *  - the estimator's copy choice is saved (reason, actor, candidates),
 *    rebuilds the rows, keeps unrelated corrections, and is refused for
 *    another project; changed candidate evidence makes it stale;
 *  - legacy sheets get no invented building.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana Reyes",
    email: "d@x.com",
  }),
}));
vi.mock("@/server/takeoff/ai", () => ({
  checkTakeoffAi: vi.fn(),
  invalidateAiCheck: vi.fn(),
  callStage: vi.fn(),
  promptFingerprint: async () => ({ model: "m", hash: "p" }),
  aiKeyPresent: () => false,
  allStageConfigs: async () => [],
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs, sql: () => 0 };
});

const { buildRows } = await import("@/server/takeoff/pipeline");
const svc = await import("@/services/db/takeoffService");
const { buildExportData } = await import("@/server/takeoff/exportData");

let db: FakeDb;

const sym = (description: string, model: string) => ({
  tag: "D1",
  variant: null,
  description,
  discipline: "electrical",
  category: "receptacle",
  manufacturer: "Acme",
  model,
  rating: null,
  mounting: null,
  condition: "new",
  notes: null,
  sourceKind: "legend",
});
const legendResult = (description: string, model: string) =>
  JSON.stringify({
    symbols: [sym(description, model)],
    scopeNotes: [],
    feeders: [],
    references: [],
  });
const planResult = (qty: number, region: string) =>
  JSON.stringify({
    counts: [
      {
        tag: "D1",
        variant: null,
        discipline: "electrical",
        condition: "new",
        region,
        qty,
        context: "plan",
        ambiguous: false,
        note: null,
        box: null,
      },
    ],
    feeders: [],
    unreadRegions: [],
    complete: true,
  });

function sheet(
  id: number,
  p: {
    label: string;
    building: string | null;
    fileHash: string;
    page: number;
    kind: string;
    legendResult?: string;
    planResult?: string;
    identityVersion?: number | null;
    issueBlockText?: string | null;
  },
) {
  return {
    id,
    runId: 1,
    fileId: 1,
    fileHash: p.fileHash,
    pageNumber: p.page,
    sheetLabel: p.label,
    sheetKey: p.label.replace(/[^A-Z0-9]/g, ""),
    title: null,
    discipline: "electrical",
    kind: p.kind,
    floor: "Level 1",
    revision: null,
    revisionDate: null,
    building: p.building,
    buildingEvidence: null,
    drawingNumberField: null,
    issueBlockText: p.issueBlockText ?? null,
    identityVersion: p.identityVersion === undefined ? 1 : p.identityVersion,
    scaleText: null,
    scaleNone: false,
    widthPt: null,
    heightPt: null,
    orientation: null,
    contents: "[]",
    references: "[]",
    indexStatus: "done",
    legendStatus: p.legendResult ? "done" : "skipped",
    planStatus: p.planResult ? "done" : "skipped",
    attempts: 0,
    error: null,
    provenance: "{}",
    fromCache: false,
    legendResult: p.legendResult ?? null,
    planResult: p.planResult ?? null,
  };
}

function seed(opts: { legacy?: boolean } = {}) {
  db.seed(schema.projects, [
    { id: 100, name: "Schools", sheetRevision: 0 },
    { id: 200, name: "Other", sheetRevision: 0 },
  ]);
  db.seed(schema.takeoffRuns, [
    {
      id: 1,
      projectId: 100,
      draftId: null,
      baseRunId: null,
      status: "ready",
      disciplines: JSON.stringify(["electrical"]),
      drawingFileIds: "[1]",
      templateFileId: null,
      rateSource: "none",
      templateSummary: null,
      parserVersion: "takeoff-1",
      model: null,
      laborRate: 90,
      adjustments: "[]",
      decisions: "[]",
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
  const v = opts.legacy ? null : 1;
  const b = (x: string) => (opts.legacy ? null : x);
  db.seed(schema.takeoffSheets, [
    sheet(11, {
      label: "E001",
      building: b("AMS"),
      fileHash: "ams",
      page: 1,
      kind: "legend",
      legendResult: legendResult("Duplex receptacle", "MODEL-A"),
      identityVersion: v,
    }),
    sheet(12, {
      label: "E101",
      building: b("AMS"),
      fileHash: "ams",
      page: 2,
      kind: "plan",
      planResult: planResult(2, "Wing A"),
      identityVersion: v,
    }),
    sheet(13, {
      label: "E101",
      building: b("AMS"),
      fileHash: "ams-rev",
      page: 2,
      kind: "plan",
      planResult: planResult(5, "Wing A"),
      identityVersion: v,
    }),
    sheet(21, {
      label: "E001",
      building: b("CRES"),
      fileHash: "cres",
      page: 1,
      kind: "legend",
      legendResult: legendResult("Quad receptacle", "MODEL-B"),
      identityVersion: v,
    }),
    sheet(22, {
      label: "E101",
      building: b("CRES"),
      fileHash: "cres",
      page: 2,
      kind: "plan",
      planResult: planResult(1, "Wing A"),
      identityVersion: v,
    }),
  ]);
}

const run = () =>
  db
    .all(schema.takeoffRuns)
    .find(
      (r) => r.id === 1,
    ) as unknown as typeof schema.takeoffRuns.$inferSelect;
const rows = () =>
  db.all(schema.takeoffRows) as (typeof schema.takeoffRows.$inferSelect)[];
const rowOf = (b: string) => rows().find((r) => r.building === b);
const issues = () =>
  db.all(schema.takeoffIssues) as (typeof schema.takeoffIssues.$inferSelect)[];

beforeEach(() => {
  db = new FakeDb({
    projects: schema.projects,
    files: schema.files,
    takeoffRuns: schema.takeoffRuns,
    projectCostBooks: schema.projectCostBooks,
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
});

describe("general takeoff — building identity and saved issue choice", () => {
  it("keeps AMS and CRES D1 apart and leaves duplicate AMS-E101 unresolved", async () => {
    seed();
    await buildRows(run());
    const ams = rowOf("AMS");
    const cres = rowOf("CRES");
    expect(ams?.description).toBe("Duplex receptacle");
    expect(ams?.model).toBe("MODEL-A");
    expect(ams?.qty).toBeNull();
    expect(ams?.calcText).toMatch(/unresolved duplicate/);
    expect(cres?.description).toBe("Quad receptacle");
    expect(cres?.model).toBe("MODEL-B");
    expect(cres?.qty).toBe(1);
    expect(issues().some((i) => i.kind === "duplicate_sheet")).toBe(true);
    const data = await buildExportData(1, 1);
    const exported = data.rows.filter((r) => /receptacle/i.test(r.description));
    expect(exported).toHaveLength(2);
    expect(exported.find((r) => /Quad/.test(r.description))?.qty).toBe(1);
    expect(exported.find((r) => /Duplex/.test(r.description))?.qty).toBeNull();
  });

  it("a saved choice persists, rebuilds the count, keeps corrections, and is project-scoped", async () => {
    seed();
    await buildRows(run());
    const ws = await svc.getTakeoffWorkspace({
      data: { projectId: 100, runId: 1 },
    });
    const group = ws.sheetIssueGroups.find((g) => g.issueKey === "AMS|E101");
    expect(group?.status).toBe("unresolved");
    expect(ws.sheetIssueGroups.some((g) => g.issueKey.startsWith("CRES"))).toBe(
      false,
    );

    // An unrelated correction on the CRES row.
    const cresId = rowOf("CRES")?.id as string;
    await svc.updateTakeoffRow({
      data: {
        projectId: 100,
        runId: 1,
        rowId: cresId,
        patch: { materialRate: 7.5 },
      },
    });

    await expect(
      svc.decideTakeoffSheetIssue({
        data: {
          projectId: 200,
          runId: 1,
          issueKey: "AMS|E101",
          sheetId: 13,
          reason: "x",
        },
      }),
    ).rejects.toThrow(/another project/);
    await expect(
      svc.decideTakeoffSheetIssue({
        data: {
          projectId: 100,
          runId: 1,
          issueKey: "AMS|E101",
          sheetId: 13,
          reason: "  ",
        },
      }),
    ).rejects.toThrow(/reason/);

    await svc.decideTakeoffSheetIssue({
      data: {
        projectId: 100,
        runId: 1,
        issueKey: "AMS|E101",
        sheetId: 13,
        reason: "Revised copy confirmed by architect",
      },
    });
    const saved = JSON.parse(run().decisions);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      subject: "AMS|E101",
      choice: { fileSha: "ams-rev", page: 2 },
      rejected: [{ fileSha: "ams", page: 2 }],
      building: "AMS",
      actor: "Dana Reyes",
      reason: "Revised copy confirmed by architect",
    });
    expect(rowOf("AMS")?.qty).toBe(5);
    expect(rowOf("CRES")?.materialRate).toBe(7.5);
    expect(issues().some((i) => i.kind === "duplicate_sheet")).toBe(false);

    // Reload + rebuild from the same checkpoints: still applied.
    await buildRows(run());
    expect(rowOf("AMS")?.qty).toBe(5);
    const data = await buildExportData(1, 2);
    expect(data.rows.find((r) => /Duplex/.test(r.description))?.qty).toBe(5);

    // Changed candidate evidence → stale, unresolved again.
    const s13 = db.all(schema.takeoffSheets).find((s) => s.id === 13);
    if (s13) s13.fileHash = "ams-rev-2";
    await buildRows(run());
    expect(rowOf("AMS")?.qty).toBeNull();
    expect(issues().some((i) => i.kind === "stale_issue_decision")).toBe(true);
  });

  it("legacy sheets get no invented building and repeated sheets need review", async () => {
    seed({ legacy: true });
    await buildRows(run());
    expect(rows().every((r) => (r.building ?? null) === null)).toBe(true);
    expect(issues().some((i) => i.kind === "legacy_identity")).toBe(true);
    const dup = issues().find((i) => i.kind === "duplicate_sheet");
    expect(dup?.message).toMatch(/before building identity/);
    // Legacy row keys are unchanged (no building prefix).
    expect(rows().every((r) => !/^AMS|^CRES/.test(r.rowKey))).toBe(true);
  });
});
