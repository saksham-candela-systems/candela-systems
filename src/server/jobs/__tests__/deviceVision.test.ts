// @vitest-environment node
/**
 * Selected non-lighting systems drawn as GRAPHIC symbols, through the real
 * background-worker handlers and the lighting package state machine, with an
 * injected synthetic picture reader (no live provider). Observations must
 * reach the right system/category/scope, the cost-book pricing lookup and the
 * export/readiness path; unread regions stay blockers; excluded systems are
 * not read at all.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { FakeDb } from "@/services/db/__tests__/fakeDb";
import {
  makePdf,
  planPage,
  schedulePage,
  titleBlock,
} from "@/lib/takeoff/lighting/__tests__/fixtures";
import { LeaseLostError, type JobRow, type JobStore } from "../core";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  bytes: new Uint8Array() as Uint8Array,
  reader: vi.fn(),
  keyPresent: true,
}));
vi.mock("@tanstack/react-start/server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
// The "@/" alias has two roots (app + read-only base); pin both spellings.
vi.mock("/base/src/lib/db.ts", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/s3/client", () => ({
  downloadFile: async () => holder.bytes,
}));
vi.mock("@/server/takeoff/ai", () => ({
  aiKeyPresent: () => holder.keyPresent,
  callStage: holder.reader,
  checkTakeoffAi: vi.fn(),
  invalidateAiCheck: vi.fn(),
  promptFingerprint: async () => ({ model: "m", hash: "h" }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("@/services/db/__tests__/fakeSql");
  return { ...actual, ...stubs, sql: stubs.excludedSql };
});

// Resolve the mocked reader once up front (parallel first-time dynamic
// imports can otherwise race the mock registry).
await import("@/server/takeoff/ai");
await import("@/server/takeoff/lightingPackage");
const { jobHandlers } = await import("../worker");
const { drain } = await import("../core");

function store(): JobStore & {
  rows: (JobRow & { leaseUntil: number | null; nextRunAt: number })[];
} {
  const rows: (JobRow & { leaseUntil: number | null; nextRunAt: number })[] = [
    {
      id: 1,
      kind: "lighting",
      targetId: 1,
      projectId: 1,
      status: "queued",
      leaseOwner: null,
      stepsDone: 0,
      attempts: 0,
      leaseUntil: null,
      nextRunAt: 0,
    },
  ];
  return {
    rows,
    async claim(owner) {
      const r = rows.find(
        (x) =>
          (x.status === "queued" || x.status === "running") &&
          x.leaseOwner === null,
      );
      if (!r) return null;
      Object.assign(r, { status: "running", leaseOwner: owner });
      return { ...r };
    },
    async heartbeat(_id, owner) {
      return rows[0].leaseOwner === owner;
    },
    async guard(_id, owner, w) {
      if (rows[0].leaseOwner !== owner) throw new LeaseLostError();
      return await w;
    },
    async completeStep(_id, owner, r) {
      if (rows[0].leaseOwner !== owner) return false;
      Object.assign(rows[0], {
        status: r.partial ? "partial" : r.done ? "done" : "running",
        leaseOwner: null,
        stepsDone: rows[0].stepsDone + 1,
      });
      return true;
    },
    async fail(_id, owner, e) {
      if (rows[0].leaseOwner !== owner) return;
      Object.assign(rows[0], {
        status: e.retryAt
          ? "queued"
          : e.kind === "configuration"
            ? "blocked"
            : "failed",
        leaseOwner: null,
      });
    },
  };
}

let db: FakeDb;
async function seed(
  scope: { system: string; included: boolean; reason: string | null }[] = [],
) {
  holder.bytes = await makePdf([
    schedulePage("E002", [
      ["F1A", "2X4 LED TROFFER RECESSED", "LITHONIA"],
      ["F2", "LED DOWNLIGHT 6 INCH", "GOTHAM"],
      ["X1", "LED EXIT SIGN EDGE LIT", "DUAL-LITE"],
    ]),
    // Mixed page: searchable F1 fixtures + graphic-only data outlets.
    planPage(
      "E201",
      "LIGHTING PLAN - AREA B",
      [
        { t: "F1A", x: 0.2, y: 0.3 },
        { t: "F1A", x: 0.3, y: 0.3 },
      ],
      [{ t: "3. DATA OUTLET LOCATIONS AS SHOWN.", x: 0.62, y: 0.12 }],
    ),
    // Security / technology sheet: cameras, data outlets, AV speakers drawn
    // as symbols only (legend text, no instance tags).
    {
      texts: [
        ...titleBlock("E-SEC-1", "SECURITY AND TECHNOLOGY PLAN"),
        { t: "LEGEND", x: 0.05, y: 0.05, size: 9 },
        { t: "CAMERA - IP DOME CAMERA", x: 0.05, y: 0.08 },
        { t: "DATA OUTLET - CAT6 2-PORT", x: 0.05, y: 0.1 },
        { t: "SPEAKER - CEILING SPEAKER", x: 0.05, y: 0.12 },
      ],
    },
    // Dedicated fire-alarm sheet with a graphic smoke detector.
    {
      texts: [
        ...titleBlock("FA101", "FIRE ALARM PLAN"),
        { t: "FIRE ALARM LEGEND", x: 0.05, y: 0.05, size: 9 },
        { t: "SD - SMOKE DETECTOR", x: 0.05, y: 0.08 },
      ],
    },
  ]);
  const sha = createHash("sha256").update(holder.bytes).digest("hex");
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    catalogueLabor: schema.catalogueLabor,
    projectCostBooks: schema.projectCostBooks,
    projectSystemScopes: schema.projectSystemScopes,
  });
  holder.db = db;
  db.seed(schema.projects, [{ id: 1, name: "Synthetic device project" }]);
  if (scope.length)
    db.seed(
      schema.projectSystemScopes,
      scope.map((s, i) => ({
        id: i + 1,
        projectId: 1,
        ...s,
        decidedBy: "QA",
        decidedAt: new Date(),
      })),
    );
  db.seed(schema.lightingTakeoffs, [
    {
      id: 1,
      projectId: 1,
      status: "extracting",
      useVision: true,
      settings: "{}",
      decisions: "[]",
      intakeLog: "[]",
      result: null,
      error: null,
      files: JSON.stringify([
        {
          path: "pkg.pdf",
          name: "pkg.pdf",
          sha256: sha,
          size: holder.bytes.length,
          kind: null,
          reason: null,
          addendumNo: null,
          pageCount: null,
          pagesDone: 0,
          storageKey: "k",
          chunks: 1,
          duplicates: [],
        },
      ]),
    },
  ]);
}

const dev = (
  system: string,
  category: string,
  symbol: string,
  definition: string,
  sheet: string,
  x: number,
  extra: Record<string, unknown> = {},
) => ({
  system,
  category,
  symbol,
  definition,
  definitionSheet: sheet,
  action: "new",
  scope: "BASE",
  qty: 1,
  context: "plan",
  ambiguous: false,
  note: null,
  box: { x, y: 0.5, w: 0.01, h: 0.01 },
  ...extra,
});
const replies: Record<string, unknown> = {
  "E-SEC-1": {
    devices: [
      dev("security", "security", "CAMERA", "IP DOME CAMERA", "E-SEC-1", 0.3),
      dev("security", "security", "CAMERA", "IP DOME CAMERA", "E-SEC-1", 0.4),
      dev(
        "communications",
        "communications",
        "DATA OUTLET",
        "CAT6 2-PORT",
        "E-SEC-1",
        0.5,
      ),
      dev("av", "av", "SPEAKER", "CEILING SPEAKER", "E-SEC-1", 0.6),
      // A legend symbol is NOT an installed instance.
      dev("security", "security", "CAMERA", "IP DOME CAMERA", "E-SEC-1", 0.05, {
        context: "legend",
      }),
    ],
    unreadRegions: [],
    complete: true,
  },
  FA101: {
    devices: [
      dev("fire_alarm", "fire_alarm", "SD", "SMOKE DETECTOR", "FA101", 0.3),
    ],
    unreadRegions: [],
    complete: true,
  },
  E201: {
    devices: [
      dev(
        "communications",
        "communications",
        "DATA OUTLET",
        "CAT6 2-PORT",
        "E-SEC-1",
        0.7,
      ),
      dev(
        "communications",
        "communications",
        "DATA OUTLET",
        "CAT6 2-PORT",
        "E-SEC-1",
        0.8,
      ),
    ],
    unreadRegions: [],
    complete: true,
  },
};
function installReader(over: Record<string, unknown> = {}) {
  holder.reader.mockImplementation(async (a: { refId: string }) => {
    const m = /-devices-(.+)$/.exec(a.refId);
    if (m)
      return {
        data: over[m[1]] ??
          replies[m[1]] ?? { devices: [], unreadRegions: [], complete: true },
      };
    return {
      data: { counts: [], feeders: [], unreadRegions: [], complete: true },
    };
  });
}
const takeoff = () =>
  db.all(schema.lightingTakeoffs)[0] as Record<string, unknown>;
const result = () => JSON.parse(String(takeoff().result));
const deviceCalls = () =>
  holder.reader.mock.calls.filter((c) =>
    /-devices-/.test((c[0] as { refId: string }).refId),
  );
async function run() {
  const s = store();
  await drain({
    store: s,
    owner: "w",
    handlers: await jobHandlers(),
    concurrency: 1,
  });
  return s;
}

beforeEach(() => {
  holder.reader.mockReset();
  holder.keyPresent = true;
});

describe("selected-system picture reading through the package worker", () => {
  it("with no confirmed scope only Electrical + Lighting is picture-read (no AV / security / FA device reads)", async () => {
    await seed();
    installReader();
    await run();
    expect(takeoff().status).toBe("ready");
    const systems = deviceCalls().map(
      (c) => (c[0] as { instruction: string }).instruction,
    );
    for (const ins of systems)
      expect(ins).toMatch(/selected systems: electrical\./);
    const bid = result().bid;
    expect(
      bid.lines.some(
        (l: { id: string; category: string }) =>
          l.id.startsWith("vision:") &&
          ["security", "av", "fire_alarm"].includes(l.category),
      ),
    ).toBe(false);
  });

  it("graphic camera / data / AV (E-SEC) and FA device (FA sheet) reach system, category, pricing and export", async () => {
    // These systems are read because the estimator selected them.
    await seed(
      [
        "electrical",
        "lighting",
        "security",
        "fire_alarm",
        "av",
        "communications",
      ].map((system) => ({ system, included: true, reason: null })),
    );
    installReader();
    await run();
    expect(takeoff().status).toBe("ready");
    const bid = result().bid;
    const line = (code: string) =>
      bid.lines.find(
        (l: { code: string; id: string }) =>
          l.code === code && l.id.startsWith("vision:"),
      );
    expect(line("CAMERA")).toMatchObject({
      category: "security",
      system: "security",
      qty: 2,
      viewScope: "BASE",
      trade: "electrical",
    });
    expect(line("CAMERA").perSheet).toEqual({ "E-SEC-1": 2 }); // legend symbol not counted
    expect(line("SPEAKER")).toMatchObject({
      category: "av",
      trade: "av",
      qty: 1,
    });
    expect(line("SD")).toMatchObject({
      category: "fire_alarm",
      qty: 1,
      dwg: "FA101",
    });
    // Same data-outlet definition on two sheets: one line, per-sheet counts.
    expect(line("DATA OUTLET")).toMatchObject({
      category: "communications",
      qty: 3,
    });
    expect(line("DATA OUTLET").perSheet).toEqual({ "E-SEC-1": 1, E201: 2 });
    // Mixed page keeps its searchable fixtures in the lighting reader.
    expect(
      result()
        .groups.filter(
          (g: { sheet: string; tag: string }) =>
            g.sheet === "E201" && g.tag === "F1A",
        )
        .reduce((n: number, g: { qty: number | null }) => n + (g.qty ?? 0), 0),
    ).toBe(2);
    // Never routed through fixture tags / lighting adapters.
    expect(
      bid.lines
        .filter((l: { id: string; category: string }) =>
          l.id.startsWith("vision:"),
        )
        .every((l: { category: string }) => l.category !== "lighting_fixture"),
    ).toBe(true);
    const sys = Object.fromEntries(
      bid.systems.map((s: { system: string; status: string }) => [
        s.system,
        s.status,
      ]),
    );
    expect(sys).toMatchObject({
      security: "processed",
      fire_alarm: "processed",
      av: "processed",
      communications: "processed",
    });
    // Pricing lookup by category (cost-book resolver) and export/readiness.
    const { applyCostBookRates } = await import("@/lib/takeoff/bid/pricing");
    const priced = applyCostBookRates(
      [line("CAMERA")],
      { entries: [], company: [], setCode: "synthetic", projectId: 1 } as never,
      await import("@/lib/costBook/resolve"),
    );
    expect(priced[0].costRef).toMatchObject({
      setCode: "synthetic",
      status: "missing",
    });
    const { estimateLinesFromBid, estimateSettingsFromBid } = await import(
      "@/lib/takeoff/est/fromBid"
    );
    const { writeEstimateWorkbook } = await import(
      "@/lib/takeoff/est/workbook"
    );
    const est = estimateLinesFromBid(bid);
    expect(est.some((e) => /camera/i.test(e.description))).toBe(true);
    const wb = writeEstimateWorkbook(est, estimateSettingsFromBid(bid, {}, []));
    expect(wb.sheets.some((s) => s.name === "Readiness")).toBe(true);
  });

  it("an unread region keeps the selected system incomplete (blocker), not zero", async () => {
    await seed();
    installReader({
      FA101: {
        devices: [],
        unreadRegions: ["north wing (illegible)"],
        complete: false,
      },
    });
    await run();
    const bid = result().bid;
    expect(
      bid.systems.find((s: { system: string }) => s.system === "fire_alarm")
        .status,
    ).toBe("incomplete");
    expect(bid.openItems.join(" ")).toMatch(/FA101.*unread: north wing/);
  });

  it("explicitly excluded systems (with a reason) trigger no reader calls and are not counted", async () => {
    await seed([
      { system: "security", included: false, reason: "by owner's vendor" },
      { system: "fire_alarm", included: false, reason: "separate FA contract" },
      { system: "av", included: false, reason: "AV by others" },
      { system: "communications", included: false, reason: "by IT vendor" },
      { system: "lighting", included: true, reason: null },
      { system: "electrical", included: true, reason: null },
    ]);
    installReader();
    await run();
    // Electrical is selected, so its graphic devices ARE read — but the
    // excluded systems are never requested nor counted.
    for (const c of deviceCalls()) {
      const ins = (c[0] as { instruction: string }).instruction;
      expect(ins).toMatch(/selected systems: electrical\./);
    }
    const bid = result().bid;
    expect(
      bid.lines.some(
        (l: { id: string }) =>
          l.id.startsWith("vision:") && !l.id.startsWith("vision:electrical:"),
      ),
    ).toBe(false);
    expect(
      bid.systems.find((s: { system: string }) => s.system === "security"),
    ).toMatchObject({ status: "excluded" });
  });

  it("an unavailable reader leaves selected systems unresolved instead of zero", async () => {
    await seed();
    installReader();
    holder.keyPresent = false;
    await run();
    expect(deviceCalls()).toHaveLength(0);
    const bid = result().bid;
    expect(
      bid.systems.find((s: { system: string }) => s.system === "security")
        .status,
    ).toBe("incomplete");
    expect(bid.openItems.join(" ")).toMatch(/not read by picture/);
  });

  it("a configuration error from the device reader blocks the job (resumable), not a silent zero", async () => {
    await seed();
    holder.reader.mockImplementation(async (a: { refId: string }) => {
      if (/-devices-/.test(a.refId))
        throw Object.assign(new Error("AI key missing"), {
          info: { scope: "configuration" },
        });
      return {
        data: { counts: [], feeders: [], unreadRegions: [], complete: true },
      };
    });
    const s = await run();
    expect(s.rows[0].status).toBe("blocked");
    expect(takeoff().status).toBe("trades");
  });
});
