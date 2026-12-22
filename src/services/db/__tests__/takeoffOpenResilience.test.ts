/**
 * "Could not open this takeoff": a saved takeoff must open even when the
 * pricing enrichment (Price Book, vendor quotes, workbook edits) or the
 * workbook calculation fails. Quantities stay; the error is specific.
 * Ordinary reads never serialize an .xlsx file.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageRecord, ScheduleRow } from "@/lib/takeoff/lighting/types";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  vendorFails: false,
  bookFails: false,
  summaryFails: false,
  xlsxWrites: 0,
}));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({ authenticated: true, name: "QA", email: "q@x" }),
  actorKeyOf: () => "qa",
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});
vi.mock("@/server/vendor/store", async (orig) => {
  const actual = await orig<typeof import("@/server/vendor/store")>();
  return {
    ...actual,
    loadVendorInput: async (id: number) => {
      if (holder.vendorFails) throw new Error("vendor_packages: connection reset");
      return actual.loadVendorInput(id);
    },
  };
});
vi.mock("@/server/costBook/store", async (orig) => {
  const actual = await orig<typeof import("@/server/costBook/store")>();
  return {
    ...actual,
    projectCostBook: async (id: number) => {
      if (holder.bookFails) throw new Error("Price Book unavailable");
      return actual.projectCostBook(id);
    },
  };
});
vi.mock("@/lib/takeoff/xlsxWriter", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/xlsxWriter")>();
  return {
    ...actual,
    writeXlsx: (...a: Parameters<typeof actual.writeXlsx>) => {
      holder.xlsxWrites++;
      return actual.writeXlsx(...a);
    },
  };
});
vi.mock("@/lib/takeoff/est/workbook", async (orig) => {
  const actual = await orig<typeof import("@/lib/takeoff/est/workbook")>();
  return {
    ...actual,
    summarizeEstimate: (...a: Parameters<typeof actual.summarizeEstimate>) => {
      if (holder.summaryFails)
        throw new Error("Workbook recalculation failed: Recap!E12 #REF");
      return actual.summarizeEstimate(...a);
    },
  };
});

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const svc = await import("@/services/db/lightingTakeoffService");
const { defaultTakeoffSettings } = await import(
  "@/lib/takeoff/est/settingsContract"
);
const { buildLightingResult } = await import("@/lib/takeoff/lighting/build");
const { buildBid } = await import("@/lib/takeoff/bid/build");

const row = (tag: string): ScheduleRow => ({
  tag,
  description: "LED TROFFER",
  manufacturer: "ACME",
  model: "M-1",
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
  tokens: [string, number, number][],
  schedule: ScheduleRow[] | null = null,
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
  title: kind === "fixture_schedule" ? "LIGHTING FIXTURE SCHEDULE" : "LIGHTING PLAN",
  kind,
  indexSource: "text",
  tokens: tokens.map(([str, x, y]) => ({ str, box: { x, y, w: 0.01, h: 0.01 } })),
  excludedRegions: [],
  markers: [],
  schedule,
  abbreviations: {},
  facts: {},
  panelMentions: [],
  vision: null,
  visionError: null,
});

let db: InstanceType<typeof FakeDb>;
beforeEach(() => setup(true));
function setup(withEditsTable: boolean) {
  Object.assign(holder, {
    vendorFails: false,
    bookFails: false,
    summaryFails: false,
    xlsxWrites: 0,
  });
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    projectCostBooks: schema.projectCostBooks,
    vendorPackages: schema.vendorPackages,
    // Absent = the 0073 table is missing in this database.
    ...(withEditsTable ? { takeoffLineEdits: schema.takeoffLineEdits } : {}),
  });
  holder.db = db;
  db.seed(schema.projects, [
    { id: 1, name: "P" },
    { id: 2, name: "Other" },
  ]);
  const pages = [
    rec(1, "E002", "fixture_schedule", [], [row("F1")]),
    rec(2, "E101", "lighting_plan", [
      ["F1", 0.1, 0.1],
      ["F1", 0.3, 0.3],
    ]),
  ];
  const result = buildLightingResult({ files: [], pages, projectName: null });
  result.bid = buildBid({ files: [], pages, lighting: result });
  db.seed(schema.lightingTakeoffs, [
    {
      id: 10,
      projectId: 1,
      status: "ready",
      files: "[]",
      settings: JSON.stringify(defaultTakeoffSettings()),
      decisions: "[]",
      useVision: false,
      result: JSON.stringify(result),
      intakeLog: "[]",
      error: null,
      createdBy: null,
      aiCalls: 0,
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
      record: JSON.stringify(p),
    })),
  );
}

const open = () =>
  svc.getLightingTakeoff({ data: { projectId: 1, takeoffId: 10 } });
const f1 = (v: Awaited<ReturnType<typeof open>>) =>
  v.result?.lines.find((l) => l.kind === "new" && l.definition?.tag === "F1")
    ?.qty;

describe("saved takeoff opens independently of pricing enrichment", () => {
  it("baseline: opens with an estimate and no error, without writing an .xlsx", async () => {
    const v = await open();
    expect(v.status).toBe("ready");
    expect(f1(v)).toBe(2);
    expect(v.estimate).not.toBeNull();
    expect(v.estimateError).toBeNull();
    expect(holder.xlsxWrites).toBe(0);
    expect(v.aiBudget).toMatchObject({ used: 0, limit: 30, exhausted: false });
  });

  it.each([
    ["vendor quotes", "vendorFails", /Vendor quotes: vendor_packages/],
    ["Price Book", "bookFails", /Price Book: Price Book unavailable/],
    ["workbook edits (missing table)", "editsFail", /Workbook edits: .*takeoff_line_edits/],
  ] as const)("a %s failure keeps quantities and reports a pricing error", async (_n, key, msg) => {
    if (key === "editsFail") setup(false);
    else holder[key as "vendorFails" | "bookFails"] = true;
    const v = await open();
    expect(f1(v)).toBe(2);
    expect(v.result).not.toBeNull();
    expect(v.estimateError?.kind).toBe("pricing");
    expect(v.estimateError?.message).toMatch(msg);
  });

  it("a workbook calculation failure is reported as a workbook error, quantities kept", async () => {
    holder.summaryFails = true;
    (await import("@/server/estimating")).__clearSummaryCacheForTests();
    const v = await open();
    expect(f1(v)).toBe(2);
    expect(v.estimate).toBeNull();
    expect(v.estimateError).toMatchObject({ kind: "workbook" });
    expect(v.estimateError?.message).toMatch(/#REF/);
  });

  it("authorization is unchanged: another project's takeoff is refused", async () => {
    await expect(
      svc.getLightingTakeoff({ data: { projectId: 2, takeoffId: 10 } }),
    ).rejects.toThrow(/another project/);
  });

  it("the workbook getter shares the cached calculation and tolerates enrichment failures", async () => {
    const wb = await import("@/services/db/takeoffWorkbookService");
    holder.vendorFails = true;
    const v = await wb.getTakeoffWorkbook({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(v?.enrichmentErrors.join()).toMatch(/Vendor quotes/);
    expect(holder.xlsxWrites).toBe(0);
  });
});
