/**
 * (copied harness) Active service path for Part 1: settings saved by the UI's server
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
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
function seed(enlargedSha: string) {
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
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
  const enlarged = rec(enlargedSha, 3, "E701", "enlarged_plan", [
    ["F1", 0.3, 0.3],
    ["F1", 0.6, 0.6],
  ]);
  enlarged.title = "ENLARGED LIGHTING PLAN AREA A";
  const main = rec(SHA_A, 2, "E201", "lighting_plan", [["F1", 0.2, 0.2]]);
  main.title = "LIGHTING PLAN AREA A";
  const pages = [
    rec(
      SHA_A,
      1,
      "E002",
      "fixture_schedule",
      [],
      [row("F1", "LED TROFFER", "MODEL-A")],
    ),
    main,
    enlarged,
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
}
const stored = () =>
  db.all(schema.lightingTakeoffs)[0] as Record<string, string>;
const f1 = () =>
  (
    JSON.parse(stored().result) as {
      lines: {
        kind: string;
        definition?: { tag: string } | null;
        qty: number | null;
      }[];
    }
  ).lines.find((l) => l.kind === "new" && l.definition?.tag === "F1")?.qty;
const link = (over: Record<string, unknown> = {}) =>
  svc.linkEnlargedView({
    data: {
      projectId: 1,
      takeoffId: 10,
      enlarged: { fileSha: SHA_B, page: 3 },
      main: { fileSha: SHA_A, page: 2 },
      enlargedRect: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
      mainRect: { x: 0.17875, y: 0.17875, w: 0.15, h: 0.15 },
      reason: "Key plan on E701 shows area A of E201",
      ...over,
    } as never,
  });

describe("view link through the real server action", () => {
  beforeEach(async () => {
    seed(SHA_B);
    await buildAndStoreResult(10);
  });

  it("initially unresolved; saving the explicit link gives 2 physical + 1 repeat; rebuild keeps it", async () => {
    expect(f1()).toBeNull();
    const r = await link();
    expect(r.observations.find((o) => o.kind === "duplicate_view")?.qty).toBe(
      1,
    );
    expect(r.observations.find((o) => o.kind === "linked_extra")?.qty).toBe(1);
    expect(f1()).toBe(2);
    const d = JSON.parse(stored().decisions)[0];
    expect(d.link).toMatchObject({
      enlargedSource: {
        fileSha: SHA_B,
        page: 3,
        building: "AMS",
        sheet: "AMS-E701",
      },
      mainSource: {
        fileSha: SHA_A,
        page: 2,
        building: "AMS",
        sheet: "AMS-E201",
      },
      geometryVersion: 1,
    });
    expect(d.actor).toBe("Dana Reyes");
    await buildAndStoreResult(10); // reload / rebuild
    expect(f1()).toBe(2);
  });

  it("replacing the enlarged page with a new issue (same label, other source) makes the link stale", async () => {
    await link();
    expect(f1()).toBe(2);
    // Addendum replaces E701: same drawing label, different file/geometry.
    const pages = db.all(schema.lightingTakeoffPages);
    const e701 = pages.find((p) => p.fileSha === SHA_B) as Record<
      string,
      unknown
    >;
    const recd = JSON.parse(String(e701.record));
    recd.fileSha = "c".repeat(64);
    recd.tokens = [
      { str: "F1", box: { x: 0.5, y: 0.5, w: 0.01, h: 0.01 } },
      { str: "F1", box: { x: 0.7, y: 0.7, w: 0.01, h: 0.01 } },
    ];
    e701.fileSha = recd.fileSha;
    e701.record = JSON.stringify(recd);
    await buildAndStoreResult(10);
    expect(f1()).toBeNull();
    const res = JSON.parse(stored().result);
    expect(
      res.flags.some((f: { topic: string }) => f.topic === "Stale view link"),
    ).toBe(true);
    // Earlier decision kept for audit.
    expect(JSON.parse(stored().decisions)).toHaveLength(1);
  });

  it("validates access, reason, rectangles and kinds", async () => {
    await expect(link({ projectId: 2 })).rejects.toThrow(/another project/);
    await expect(link({ reason: " " })).rejects.toThrow(/reason/);
    await expect(
      link({ enlargedRect: { x: 0.8, y: 0, w: 0.5, h: 0.1 } }),
    ).rejects.toThrow(/inside the page/);
    await expect(
      link({
        enlarged: { fileSha: SHA_A, page: 2 },
        main: { fileSha: SHA_A, page: 2 },
      }),
    ).rejects.toThrow();
    await expect(
      link({
        enlarged: { fileSha: SHA_A, page: 2 },
        main: { fileSha: SHA_B, page: 3 },
      }),
    ).rejects.toThrow(/not an enlarged plan/);
    expect(f1()).toBeNull();
  });

  it("a newer valid link supersedes; the prior decision is preserved", async () => {
    await link();
    await link({ reason: "reconfirmed after review" });
    const ds = JSON.parse(stored().decisions);
    expect(ds).toHaveLength(2);
    expect(f1()).toBe(2);
  });
});
