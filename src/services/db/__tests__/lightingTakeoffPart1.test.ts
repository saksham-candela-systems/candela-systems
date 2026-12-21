/**
 * Active service path for Part 1: settings saved by the UI's server
 * function are what the displayed estimate reads back; an issue choice is
 * persisted with reason and actor, survives a rebuild, and is refused for
 * another project's takeoff. Rebuilding uses stored page records only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageRecord, ScheduleRow } from "@/lib/takeoff/lighting/types";

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana Reyes",
    email: "d@x.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});
// The rebuild under test: stored pages + stored decisions + stored settings,
// through the same pure builders the server uses (catalogue pricing aside).
vi.mock("@/server/takeoff/lightingPackage", () => ({
  buildAndStoreResult: async (id: number) => {
    const S = await import("@/server/db/schema");
    const { buildLightingResult } = await import(
      "@/lib/takeoff/lighting/build"
    );
    const { buildBid } = await import("@/lib/takeoff/bid/build");
    const db = holder.db as InstanceType<typeof FakeDb>;
    const run = db.all(S.lightingTakeoffs).find((r) => r.id === id) as Record<
      string,
      string
    >;
    const pages = db
      .all(S.lightingTakeoffPages)
      .filter((r) => r.takeoffId === id)
      .map((r) => JSON.parse(r.record as string) as PageRecord);
    const result = buildLightingResult({
      files: [],
      pages,
      projectName: null,
      decisions: JSON.parse(run.decisions),
    });
    result.bid = buildBid({ files: [], pages, lighting: result });
    run.result = JSON.stringify(result);
    run.status = "ready";
    return result;
  },
}));

await import("@/lib/db");
const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const svc = await import("@/services/db/lightingTakeoffService");
const { buildAndStoreResult } = await import(
  "@/server/takeoff/lightingPackage"
);
const { defaultTakeoffSettings } = await import(
  "@/lib/takeoff/est/settingsContract"
);

const row = (tag: string, d: string, model: string): ScheduleRow => ({
  tag,
  description: d,
  manufacturer: "ACME",
  model,
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});
function rec(
  sha: string,
  page: number,
  sheet: string,
  kind: PageRecord["kind"],
  tokens: [string, number, number][],
  schedule: ScheduleRow[] | null = null,
): PageRecord {
  return {
    fileSha: sha,
    fileName: `${sha}.pdf`,
    fileKind: "drawings",
    addendumNo: null,
    page,
    hasText: true,
    sheet,
    building: "AMS",
    titleBlock: "09-02-2025 BID",
    title:
      kind === "fixture_schedule"
        ? "LIGHTING FIXTURE SCHEDULE"
        : "LIGHTING PLAN",
    kind,
    indexSource: "text",
    tokens: tokens.map(([str, x, y]) => ({
      str,
      box: { x, y, w: 0.01, h: 0.01 },
    })),
    excludedRegions: [],
    markers: [],
    schedule,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
  };
}

let db: InstanceType<typeof FakeDb>;
beforeEach(async () => {
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    // No cost book selected (assembly constituents stay unresolved).
    projectCostBooks: schema.projectCostBooks,
    // Vendor packages (Part 4): none for this project.
    vendorPackages: schema.vendorPackages,
    // Workbook cell edits (none for these runs).
    takeoffLineEdits: schema.takeoffLineEdits,
  });
  holder.db = db;
  db.seed(schema.projects, [
    { id: 1, name: "P" },
    { id: 2, name: "Other" },
  ]);
  db.seed(schema.lightingTakeoffs, [
    {
      id: 10,
      projectId: 1,
      status: "ready",
      files: "[]",
      settings: JSON.stringify(defaultTakeoffSettings()),
      decisions: "[]",
      useVision: false,
      result: null,
      intakeLog: "[]",
      error: null,
      createdBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
  const pages = [
    rec(
      "a",
      1,
      "E002",
      "fixture_schedule",
      [],
      [row("F1", "LED TROFFER", "MODEL-A")],
    ),
    rec("a", 2, "E101", "lighting_plan", [["F1", 0.1, 0.1]]),
    rec("b", 7, "E101", "lighting_plan", [
      ["F1", 0.1, 0.1],
      ["F7", 0.6, 0.6],
    ]),
  ];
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
  await buildAndStoreResult(10);
});

const f1Qty = (r: {
  lines: {
    kind: string;
    definition?: { tag: string } | null;
    qty: number | null;
  }[];
}) => r.lines.find((l) => l.kind === "new" && l.definition?.tag === "F1")?.qty;

describe("lighting takeoff service — Part 1", () => {
  it("persists the issue choice with reason and actor, and it survives a rebuild", async () => {
    const before = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(f1Qty(before.result!)).toBeNull();
    const target = before.result!.sheets.find(
      (s) => s.fileSha === "a" && s.sheet === "AMS-E101",
    )!;
    await svc.decideSheetIssue({
      data: {
        projectId: 1,
        takeoffId: 10,
        issueKey: target.issueKey!,
        fileSha: "a",
        page: 2,
        reason: "Architect confirmed",
      },
    });
    const stored = db.all(schema.lightingTakeoffs)[0] as Record<string, string>;
    const decisions = JSON.parse(stored.decisions);
    expect(decisions[0]).toMatchObject({
      actor: "Dana Reyes",
      reason: "Architect confirmed",
    });
    await buildAndStoreResult(10);
    const after = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(f1Qty(after.result!)).toBe(1);
    expect(after.decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      building: "AMS",
      sheet: "AMS-E101",
      choice: { fileSha: "a", page: 2 },
      rejected: [{ fileSha: "b", page: 7 }],
    });
    expect(decisions[0].candidates).toHaveLength(2);

    // A re-read candidate (new reader version) makes the choice stale.
    const pg = db
      .all(schema.lightingTakeoffPages)
      .find((r) => r.fileSha === "b") as Record<string, string>;
    pg.record = JSON.stringify({ ...JSON.parse(pg.record), version: 999 });
    await buildAndStoreResult(10);
    const stale = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(f1Qty(stale.result!)).toBeNull();
    expect(stale.result!.flags.some((f) => f.topic === "Stale decision")).toBe(
      true,
    );
  });

  it("refuses decisions and settings for another project's takeoff, and empty reasons", async () => {
    await expect(
      svc.decideSheetIssue({
        data: {
          projectId: 2,
          takeoffId: 10,
          issueKey: "AMS|E101",
          fileSha: "a",
          page: 2,
          reason: "x",
        },
      }),
    ).rejects.toThrow(/another project/);
    await expect(
      svc.updateLightingSettings({
        data: {
          projectId: 2,
          takeoffId: 10,
          patch: { values: { overhead: 0.25 } },
        },
      }),
    ).rejects.toThrow(/another project/);
    await expect(
      svc.decideSheetIssue({
        data: {
          projectId: 1,
          takeoffId: 10,
          issueKey: "AMS|E101",
          fileSha: "a",
          page: 2,
          reason: "  ",
        },
      }),
    ).rejects.toThrow(/reason/);
  });

  it("settings saved through the service are what the estimate reads back", async () => {
    await svc.updateLightingSettings({
      data: {
        projectId: 1,
        takeoffId: 10,
        patch: {
          values: { overhead: 0.25, profit: 0.2, bond: 0.0365 },
          confirm: ["overhead", "profit", "bond"],
        },
      },
    });
    const v = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(v.settings.values.overhead).toMatchObject({
      value: 0.25,
      source: "estimator_confirmed",
      actor: "Dana Reyes",
    });
    expect(v.settings.values.profit.value).toBe(0.2);
    expect(v.settings.values.bond.value).toBe(0.0365);
    expect(v.settings.values.laborRate.source).toBe("proposed_default");
    expect(v.estimate).not.toBeNull();
    // Unconfirmed default labor rate keeps the base bid incomplete rather than guessed.
    expect(v.estimate?.missingInputs).toContain("labor rate");
  });

  it("reads a legacy flat settings row without labelling defaults confirmed", async () => {
    const run = db.all(schema.lightingTakeoffs)[0] as Record<string, string>;
    run.settings = JSON.stringify({
      overheadPct: 0.25,
      profitPct: 0.2,
      bondingPct: 0.0365,
      profitBase: "total",
    });
    const v = await svc.getLightingTakeoff({
      data: { projectId: 1, takeoffId: 10 },
    });
    expect(v.settings.values.overhead).toMatchObject({
      value: 0.25,
      source: "legacy_unknown",
    });
    expect(v.settings.values.profit.source).toBe("proposed_default");
    expect(v.settings.profitBase.value).toBe("direct");
  });
});
