/**
 * Fix 2 — native count refresh on an existing run: rebuilds from the stored
 * native text, makes zero provider / PDF calls, keeps estimator edits and
 * AI observations, and the corrected alphabetic count reaches the workbook
 * getter (Fix 1 fallback still in place).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CompactItem,
  PageRecord,
  ScheduleRow,
} from "@/lib/takeoff/lighting/types";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  pdfReads: 0,
  aiCalls: 0,
  summaryFails: false,
}));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "QA",
    email: "q@x",
  }),
  actorKeyOf: () => "qa",
}));
vi.mock("@/server/jobs/fence", () => ({ fenced: (db: unknown) => db }));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  OPS: {},
  getDocument: () => {
    holder.pdfReads++;
    throw new Error("no PDF parsing expected");
  },
}));
vi.mock("@/server/takeoff/ai", async (orig) => {
  const actual = await orig<typeof import("@/server/takeoff/ai")>();
  return {
    ...actual,
    callStage: async () => {
      holder.aiCalls++;
      throw new Error("no AI call expected");
    },
  };
});
vi.mock("@/lib/takeoff/est/workbook", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/est/workbook")>();
  return {
    ...actual,
    summarizeEstimate: (...a: Parameters<typeof actual.summarizeEstimate>) => {
      if (holder.summaryFails) throw new Error("calc down");
      return actual.summarizeEstimate(...a);
    },
  };
});

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const svc = await import("@/services/db/lightingTakeoffService");
const wbSvc = await import("@/services/db/takeoffWorkbookService");
const est = await import("@/server/estimating");
const { defaultTakeoffSettings } = await import(
  "@/lib/takeoff/est/settingsContract"
);
const { buildLightingResult } = await import("@/lib/takeoff/lighting/build");
const { buildBid } = await import("@/lib/takeoff/bid/build");
const { NATIVE_TAG_VERSION } = await import(
  "@/lib/takeoff/lighting/nativeTags"
);

const t = (str: string, x: number, y: number): CompactItem => [
  str,
  x,
  y,
  0.0014,
  0.0027,
];
const row = (tag: string): ScheduleRow => ({
  tag,
  description: tag === "A" ? "2X2 LED TROFFER" : "4 IN ROUND LED",
  manufacturer: "ACME",
  model: `M-${tag}`,
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});
const rec = (
  page: number,
  sheet: string,
  kind: PageRecord["kind"],
  extra: Partial<PageRecord>,
): PageRecord => ({
  fileSha: "a",
  fileName: "a.pdf",
  fileKind: "drawings",
  addendumNo: null,
  page,
  hasText: true,
  sheet,
  building: null,
  titleBlock: null,
  title:
    kind === "fixture_schedule" ? "LIGHTING FIXTURE SCHEDULE" : "LIGHTING PLAN",
  kind,
  indexSource: "text",
  tokens: [],
  excludedRegions: [],
  markers: [],
  schedule: null,
  abbreviations: {},
  facts: {},
  panelMentions: [],
  vision: null,
  visionError: null,
  ...extra,
});

const pages = [
  rec(1, "E601", "fixture_schedule", { schedule: [row("A"), row("H1")] }),
  rec(2, "E201", "lighting_plan", {
    // Stored generic tokens: only the numeric H1 (A needs the schedule).
    tokens: [{ str: "H1", box: { x: 0.6, y: 0.6, w: 0.0014, h: 0.0027 } }],
    textItems: [
      t("A", 0.2, 0.2),
      t("A", 0.25, 0.2),
      t("A", 0.3, 0.2),
      t("H1", 0.6, 0.6),
      t("TYPE", 0.4, 0.8),
      t("A", 0.4045, 0.8),
      t("FIXTURE", 0.4075, 0.8),
    ],
    // A cached picture-reader observation stays as it was.
    vision: [],
  }),
];

let db: InstanceType<typeof FakeDb>;
beforeEach(() => {
  Object.assign(holder, { pdfReads: 0, aiCalls: 0, summaryFails: false });
  est.__clearSummaryCacheForTests();
  wbSvc.__clearLastGoodForTests();
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    projectCostBooks: schema.projectCostBooks,
    vendorPackages: schema.vendorPackages,
    takeoffLineEdits: schema.takeoffLineEdits,
    projectSystemScopes: schema.projectSystemScopes,
  });
  holder.db = db;
  db.seed(schema.projects, [{ id: 1, name: "P" }]);
  // The saved result was built BEFORE native tags: no A line at all.
  const old = buildLightingResult({
    files: [],
    pages: pages.map((p) => ({ ...p, textItems: undefined })),
    projectName: null,
  });
  old.bid = buildBid({ files: [], pages, lighting: old });
  delete old.nativeTagVersion;
  db.seed(schema.lightingTakeoffs, [
    {
      id: 10,
      projectId: 1,
      status: "ready",
      files: "[]",
      settings: JSON.stringify(defaultTakeoffSettings()),
      decisions: "[]",
      useVision: true,
      result: JSON.stringify(old),
      intakeLog: "[]",
      error: null,
      createdBy: null,
      aiCalls: 7,
      aiCallLimit: 30,
      aiDeadlineMs: 300000,
      aiStartedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
  db.seed(
    schema.lightingTakeoffPages,
    pages.map((p, i) => ({
      id: i + 1,
      takeoffId: 10,
      fileSha: p.fileSha,
      page: p.page,
      sheet: p.sheet,
      kind: p.kind,
      record: JSON.stringify(p),
    })),
  );
});

const open = () =>
  svc.getLightingTakeoff({ data: { projectId: 1, takeoffId: 10 } });
const getWb = () =>
  wbSvc.getTakeoffWorkbook({ data: { projectId: 1, takeoffId: 10 } });

describe("native count refresh", () => {
  it("before: the saved result predates native tags and has no A line", async () => {
    const v = await open();
    expect(v.result?.nativeTagVersion).toBeUndefined();
    expect(v.result?.bid?.lines.some((l) => l.code === "A")).toBe(false);
  });

  it("refresh rebuilds from stored text: A counted, edits/AI budget/observations kept, zero provider or PDF calls", async () => {
    const before = await getWb();
    const h1 = before?.savedLines.find(
      (l) => l.description.includes("H1") || l.id.includes("|H1|"),
    );
    expect(h1).toBeTruthy();
    db.seed(schema.takeoffLineEdits, [
      {
        id: 1,
        takeoffId: 10,
        lineId: h1?.id as string,
        field: "qty",
        expression: "1+1",
        value: "2",
        prevExpression: null,
        prevValue: "1",
        actor: "QA",
        createdAt: new Date(),
      },
    ]);

    const r = await svc.refreshLightingCounts({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(r).toEqual({ textPagesRead: 0, rebuilt: true });
    expect(holder.aiCalls).toBe(0);
    expect(holder.pdfReads).toBe(0);

    const v = await open();
    expect(v.status).toBe("ready");
    expect(v.aiBudget.used).toBe(7);
    expect(v.result?.nativeTagVersion).toBe(NATIVE_TAG_VERSION);
    const a = v.result?.bid?.lines.find((l) => l.code === "A");
    expect(a?.qty).toBe(3);
    // The "TYPE A FIXTURE" note is unconfirmed → minimum, not a 4th fixture.
    expect(a?.qtyAtLeast).toBe(true);
    const stored = (await db
      .select()
      .from(schema.lightingTakeoffPages)) as unknown as {
      page: number;
      record: string;
    }[];
    const page2 = stored.find((p) => p.page === 2);
    expect(JSON.parse(page2?.record ?? "{}").vision).toEqual([]);

    const wb = await getWb();
    expect(wb?.workbook).not.toBeNull();
    const aRow = wb?.savedLines.find((l) => l.id.includes("|A|"));
    expect(aRow).toMatchObject({ qty: 3, qtyStatus: "minimum" });
    expect(aRow?.source).toMatch(/E201/);
    const h1After = wb?.savedLines.find((l) => l.id === h1?.id);
    expect(h1After).toMatchObject({ qty: 2, edited: true });
    const hist = await wbSvc.takeoffLineHistory({
      data: { projectId: 1, takeoffId: 10, lineId: h1?.id as string },
    });
    expect(hist).toHaveLength(1);
  });

  it("Fix 1 fallback still applies after a refresh (calculation failure)", async () => {
    await svc.refreshLightingCounts({ data: { projectId: 1, takeoffId: 10 } });
    holder.summaryFails = true;
    est.__clearSummaryCacheForTests();
    const wb = await getWb();
    expect(wb?.state).toBe("calculation_failed");
    expect(wb?.savedLines.find((l) => l.id.includes("|A|"))?.qty).toBe(3);
  });
});
