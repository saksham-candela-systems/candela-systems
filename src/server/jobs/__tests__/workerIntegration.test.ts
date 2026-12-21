// @vitest-environment node
/**
 * Worker integration through the REAL step handlers (`jobHandlers`) and the
 * real lighting package state machine, stored checkpoints and the export /
 * readiness path. The database is the in-memory FakeDb, storage returns a
 * synthetic drawing PDF, and the picture reader is an injected synthetic
 * reader (no paid/live AI). The job store is an in-memory store with the
 * same lease semantics as the Postgres store (which is verified separately
 * against the live database in part2Db.integration.test.ts).
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { FakeDb } from "@/services/db/__tests__/fakeDb";
import {
  makePdf,
  planPage,
  schedulePage,
} from "@/lib/takeoff/lighting/__tests__/fixtures";
import {
  type ErrorKind,
  type JobRow,
  type JobStore,
  LeaseLostError,
} from "../core";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  bytes: new Uint8Array() as Uint8Array,
  reader: vi.fn(),
}));
vi.mock("@tanstack/react-start/server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/s3/client", () => ({
  downloadFile: async () => holder.bytes,
}));
// The injected reader answers the PLAN stage under test; every other stage
// (schedule discovery, legends, selected-system devices) gets a valid empty
// reply in its own contract, so a plan-shaped reply never reaches a parser
// that expects another shape (that mismatch crashed and hung these tests).
const EMPTY: Record<string, unknown> = {
  takeoff_legend: { symbols: [], scopeNotes: [], feeders: [], references: [] },
  takeoff_devices: {
    devices: [],
    equipment: [],
    feeders: [],
    scopeNotes: [],
    questions: [],
    unreadRegions: [],
    complete: true,
  },
};
vi.mock("@/server/takeoff/ai", () => ({
  aiKeyPresent: () => true,
  callStage: (call: { promptKey: string }) =>
    EMPTY[call.promptKey]
      ? Promise.resolve({ data: EMPTY[call.promptKey], attempts: 1 })
      : holder.reader(call),
  checkTakeoffAi: vi.fn(),
  invalidateAiCheck: vi.fn(),
  promptFingerprint: async () => ({ model: "m", hash: "h" }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("@/services/db/__tests__/fakeSql");
  return { ...actual, ...stubs, sql: stubs.excludedSql };
});

const { jobHandlers } = await import("../worker");
const { drain, runOneStep } = await import("../core");

type R = JobRow & {
  leaseUntil: number | null;
  nextRunAt: number;
  lastError: string | null;
  errorKind: ErrorKind | null;
};
function memStore(clock: { now: number }, steal?: { owner: string }) {
  const rows: R[] = [];
  const store: JobStore & { rows: R[] } = {
    rows,
    async claim(owner, leaseMs, jobId) {
      const r = rows
        .filter(
          (x) =>
            (x.status === "queued" || x.status === "running") &&
            x.nextRunAt <= clock.now &&
            (x.leaseUntil === null || x.leaseUntil < clock.now) &&
            (jobId === undefined || x.id === jobId),
        )
        .sort((a, b) => a.nextRunAt - b.nextRunAt || a.id - b.id)[0];
      if (!r) return null;
      Object.assign(r, {
        status: "running",
        leaseOwner: owner,
        leaseUntil: clock.now + leaseMs,
      });
      return { ...r };
    },
    async heartbeat(id, owner, leaseMs) {
      if (steal && owner === steal.owner) return false;
      const r = rows.find(
        (x) => x.id === id && x.leaseOwner === owner && x.status === "running",
      );
      if (r) r.leaseUntil = clock.now + leaseMs;
      return !!r;
    },
    // Same contract as the Postgres guard: the write runs only while the
    // lease is held (checked and applied without an intervening await).
    async guard(id, owner, write) {
      const r = rows.find(
        (x) => x.id === id && x.leaseOwner === owner && x.status === "running",
      );
      if (!r || (steal && owner === steal.owner)) throw new LeaseLostError();
      return await write;
    },
    async completeStep(id, owner, res) {
      const r = rows.find((x) => x.id === id && x.leaseOwner === owner);
      if (!r) return false;
      Object.assign(r, {
        status: res.partial ? "partial" : res.done ? "done" : "running",
        stepsDone: r.stepsDone + 1,
        attempts: 0,
        leaseOwner: null,
        leaseUntil: null,
        // Same contract as the Postgres store: a delayed step (task waiting
        // for its Retry-After/backoff) is not runnable before delayUntil.
        nextRunAt: res.delayUntil
          ? new Date(res.delayUntil).getTime()
          : r.nextRunAt,
      });
      return true;
    },
    async fail(id, owner, e) {
      const r = rows.find((x) => x.id === id && x.leaseOwner === owner);
      if (!r) return;
      Object.assign(r, {
        status: e.retryAt
          ? "queued"
          : e.kind === "configuration"
            ? "blocked"
            : "failed",
        attempts: r.attempts + (e.kind === "transient" ? 1 : 0),
        lastError: e.message,
        errorKind: e.kind,
        leaseOwner: null,
        leaseUntil: null,
        nextRunAt: e.retryAt ? e.retryAt.getTime() : clock.now,
      });
    },
  };
  /** Another worker takes over the lease (e.g. after an expired heartbeat). */
  const takeOver = (id: number, owner: string) => {
    const r = rows.find((x) => x.id === id);
    if (r)
      Object.assign(r, {
        leaseOwner: owner,
        leaseUntil: clock.now + 120_000,
        status: "running",
      });
  };
  const add = (targetId: number, kind: "lighting" | "general" = "lighting") =>
    rows.push({
      id: rows.length + 1,
      kind,
      targetId,
      projectId: 1,
      status: "queued",
      leaseOwner: null,
      stepsDone: 0,
      attempts: 0,
      leaseUntil: null,
      nextRunAt: 0,
      lastError: null,
      errorKind: null,
    });
  return { store, add, takeOver };
}

let db: FakeDb;
let sha = "";

async function seed() {
  holder.bytes = await makePdf([
    schedulePage("E002", [["F1", "2X4 LED TROFFER", "ACME"]]),
    planPage("E201", "LIGHTING PLAN - AREA B", [
      { t: "F1", x: 0.2, y: 0.3 },
      { t: "F1", x: 0.3, y: 0.3 },
    ]),
    planPage("ED101", "ELECTRICAL REMOVALS PLAN - AREA B", []),
  ]);
  sha = createHash("sha256").update(holder.bytes).digest("hex");
  db = new FakeDb({
    projects: schema.projects,
    lightingTakeoffs: schema.lightingTakeoffs,
    lightingTakeoffPages: schema.lightingTakeoffPages,
    catalogueLabor: schema.catalogueLabor,
    projectCostBooks: schema.projectCostBooks,
    projectSystemScopes: schema.projectSystemScopes,
  });
  holder.db = db;
  db.seed(schema.projects, [{ id: 1, name: "Synthetic 2B worker project" }]);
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

const planReply = {
  data: {
    counts: [
      {
        tag: "EXISTING",
        variant: null,
        discipline: "electrical",
        condition: "demolish",
        region: null,
        qty: 3,
        context: "plan",
        ambiguous: false,
        note: null,
        box: null,
      },
    ],
    feeders: [],
    unreadRegions: [],
    complete: true,
  },
};
const takeoff = () =>
  db.all(schema.lightingTakeoffs)[0] as Record<string, unknown>;

beforeEach(async () => {
  holder.reader.mockReset();
  await seed();
});

describe("worker → real lighting handlers", () => {
  it("completes after the browser is gone; readiness/export are computed from stored checkpoints", async () => {
    holder.reader.mockResolvedValue(planReply);
    const clock = { now: 0 };
    const { store, add } = memStore(clock);
    add(1);
    // No browser: only the worker drains the job.
    await drain({
      store,
      owner: "w",
      handlers: await jobHandlers(),
      concurrency: 1,
      now: () => clock.now,
    });
    const t = takeoff();
    expect(t.status).toBe("ready");
    expect(["done", "partial"]).toContain(store.rows[0].status);
    const result = JSON.parse(String(t.result));
    expect(result.bid.lines.length).toBeGreaterThan(0);
    const { estimateLinesFromBid, estimateSettingsFromBid } = await import(
      "@/lib/takeoff/est/fromBid"
    );
    const { writeEstimateWorkbook, readinessOf } = await import(
      "@/lib/takeoff/est/workbook"
    );
    const lines = estimateLinesFromBid(result.bid);
    const st = estimateSettingsFromBid(result.bid, {}, []);
    const wb = writeEstimateWorkbook(lines, st);
    expect(wb.sheets.some((s) => s.name === "Readiness")).toBe(true);
    expect(readinessOf(lines, st)).toEqual(expect.any(Array));
  });

  it("a transient reader failure retries the same checkpoint with backoff, then recovers", async () => {
    holder.reader
      .mockRejectedValueOnce(new Error("503 overloaded"))
      .mockResolvedValue(planReply);
    const clock = { now: 0 };
    const { store, add } = memStore(clock);
    add(1);
    const h = await jobHandlers();
    await drain({
      store,
      owner: "w",
      handlers: h,
      concurrency: 1,
      now: () => clock.now,
    });
    // The failed page task waits for its backoff; the job is not failed and
    // the checkpoint is kept (per-task budget, readerRuntime).
    expect(store.rows[0].status).not.toBe("failed");
    expect(store.rows[0].nextRunAt).toBeGreaterThan(clock.now);
    expect(takeoff().status).toBe("vision"); // checkpoint kept, not failed
    const resumeAt = store.rows[0].nextRunAt;
    const removal = db
      .all(schema.lightingTakeoffPages)
      .map((r) => JSON.parse(String(r.record)))
      .find((p) => p.sheet === "ED101");
    expect(removal.visionError ?? null).toBeNull(); // not recorded as an unreadable page
    // The task's Retry-After/backoff is wall-clock: move both clocks past it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(resumeAt + 1);
    clock.now = resumeAt + 1;
    await drain({
      store,
      owner: "w",
      handlers: h,
      concurrency: 1,
      now: () => clock.now,
    });
    expect(takeoff().status).toBe("ready");
    // Two picture-read pages; only the failed one was read again.
    const refs = holder.reader.mock.calls.map(
      (c) => (c[0] as { refId: string }).refId,
    );
    expect(refs.length).toBe(new Set(refs).size + 1);
    vi.useRealTimers();
  });

  it("a configuration error blocks (not successful), keeps the stage, and resumes explicitly", async () => {
    holder.reader
      .mockRejectedValueOnce(
        Object.assign(new Error("AI key missing"), {
          info: { scope: "configuration" },
        }),
      )
      .mockResolvedValue(planReply);
    const clock = { now: 0 };
    const { store, add } = memStore(clock);
    add(1);
    const h = await jobHandlers();
    await drain({
      store,
      owner: "w",
      handlers: h,
      concurrency: 1,
      now: () => clock.now,
    });
    expect(store.rows[0].status).toBe("blocked");
    expect(store.rows[0]).toMatchObject({
      errorKind: "configuration",
      lastError: "AI key missing",
    });
    // The takeoff row is stopped with "Blocked: …" by the Postgres store's
    // fail() in the same statement (dbStore.ts); this in-memory store only
    // models the job row, so the checkpoint stays at its stage here.
    expect(takeoff().status).toBe("vision");
    // Nothing runs while blocked.
    expect(await runOneStep({ store, owner: "w", handlers: h })).toBeNull();
    // Explicit resume (what Resume / enqueueJob({resume:true}) does).
    Object.assign(store.rows[0], {
      status: "queued",
      attempts: 0,
      nextRunAt: clock.now,
    });
    await drain({
      store,
      owner: "w",
      handlers: h,
      concurrency: 1,
      now: () => clock.now,
    });
    expect(takeoff().status).toBe("ready");
  });

  it("competing workers never read the same page twice", async () => {
    holder.reader.mockResolvedValue(planReply);
    const clock = { now: 0 };
    const { store, add } = memStore(clock);
    add(1);
    const h = await jobHandlers();
    await Promise.all([
      drain({
        store,
        owner: "A",
        handlers: h,
        concurrency: 2,
        now: () => clock.now,
      }),
      drain({
        store,
        owner: "B",
        handlers: h,
        concurrency: 2,
        now: () => clock.now,
      }),
    ]);
    expect(takeoff().status).toBe("ready");
    // Each picture-read page (lighting plan + removals plan) read exactly once.
    const refs = holder.reader.mock.calls.map(
      (c) => (c[0] as { refId: string }).refId,
    );
    expect(new Set(refs).size).toBe(refs.length);
    const pages = db.all(schema.lightingTakeoffPages);
    expect(new Set(pages.map((p) => `${p.fileSha}:${p.page}`)).size).toBe(
      pages.length,
    );
  });

  it("tile-overlap duplicates in the reader reply are merged by position on the active path", async () => {
    const one = (x: number) => ({
      tag: "EXISTING",
      variant: null,
      discipline: "electrical",
      condition: "demolish",
      region: null,
      qty: 1,
      context: "plan",
      ambiguous: false,
      note: null,
      box: { x, y: 0.4, w: 0.02, h: 0.01 },
    });
    holder.reader.mockResolvedValue({
      data: {
        counts: [one(0.5), one(0.5005), one(0.6)],
        feeders: [],
        unreadRegions: [],
        complete: true,
      },
    });
    const clock = { now: 0 };
    const { store, add } = memStore(clock);
    add(1);
    await drain({
      store,
      owner: "w",
      handlers: await jobHandlers(),
      concurrency: 1,
      now: () => clock.now,
    });
    const removal = db
      .all(schema.lightingTakeoffPages)
      .map((r) => JSON.parse(String(r.record)))
      .find((p) => p.sheet === "ED101");
    expect(removal.vision).toHaveLength(2);
    expect(removal.vision[0].mergedFrom).toBe(2);
    const result = JSON.parse(String(takeoff().result));
    const rem = result.lines.find((l: { kind: string }) => l.kind === "remove");
    expect(rem?.qty).toBe(2);
  });

  it("a worker that lost its lease cannot commit progress", async () => {
    const clock = { now: 0 };
    const { store, add } = memStore(clock, { owner: "stale" });
    add(1);
    const h = await jobHandlers();
    const r = await runOneStep({
      store,
      owner: "stale",
      handlers: h,
      now: () => clock.now,
    });
    expect(r?.error).toBe("lease lost");
    const files = JSON.parse(String(takeoff().files));
    expect(files[0].kind).toBeNull(); // classification step not committed
    expect(store.rows[0].stepsDone).toBe(0);
  });

  it("a page read that completes after ownership changed writes no page record", async () => {
    const clock = { now: 0 };
    const { store, add, takeOver } = memStore(clock);
    add(1);
    const h = await jobHandlers();
    // Classify + read text pages with the rightful owner first.
    const t0 = takeoff();
    for (let i = 0; i < 50 && takeoff().status === "extracting"; i++)
      await runOneStep({ store, owner: "A", handlers: h });
    expect(takeoff().status).toBe("vision");
    const before = db
      .all(schema.lightingTakeoffPages)
      .map((r) => String(r.record));
    // The picture read is slow; meanwhile worker B takes the lease over.
    let tookOver = false;
    holder.reader.mockImplementation(async () => {
      takeOver(1, "B");
      tookOver = true;
      return planReply;
    });
    // Steps before the picture read (schedule discovery, legends) commit
    // normally under A; the step whose read outlives A's lease must not.
    let r: Awaited<ReturnType<typeof runOneStep>> = null;
    for (let i = 0; i < 20 && !tookOver; i++)
      r = await runOneStep({ store, owner: "A", handlers: h });
    expect(r?.error).toBe("lease lost");
    const visionOf = (rows: string[]) =>
      rows
        .map((x) => JSON.parse(x) as { vision?: unknown })
        .filter((p) => p.vision).length;
    const after = db
      .all(schema.lightingTakeoffPages)
      .map((x) => String(x.record));
    // No picture observations from the stale worker were written (its
    // attempt-start save happened while it still held the lease).
    expect(visionOf(after)).toBe(visionOf(before));
    expect(takeoff().status).toBe("vision");
    expect(takeoff().error ?? null).toBeNull();
    expect(store.rows[0]).toMatchObject({ leaseOwner: "B", status: "running" });
    expect(t0.id).toBe(1);
  });

  it("the building stage of a stale worker stores no result, project autofill or error", async () => {
    holder.reader.mockResolvedValue(planReply);
    const clock = { now: 0 };
    const { store, add } = memStore(clock);
    add(1);
    const h = await jobHandlers();
    // Bounded: a step that cannot progress must fail the test, not hang it.
    for (let i = 0; i < 50 && takeoff().status !== "building"; i++)
      await runOneStep({ store, owner: "A", handlers: h });
    expect(takeoff().status).toBe("building");
    const projectBefore = JSON.stringify(db.all(schema.projects));
    const stale = memStore(clock, { owner: "A" });
    stale.store.rows.push({
      ...store.rows[0],
      status: "queued",
      leaseOwner: null,
      leaseUntil: null,
      nextRunAt: 0,
    });
    const r = await runOneStep({ store: stale.store, owner: "A", handlers: h });
    expect(r?.error).toBe("lease lost");
    expect(takeoff().status).toBe("building");
    expect(takeoff().result ?? null).toBeNull();
    expect(takeoff().error ?? null).toBeNull();
    expect(JSON.stringify(db.all(schema.projects))).toBe(projectBefore);
    // The rightful owner then finishes normally.
    await drain({ store, owner: "A2", handlers: h, concurrency: 1 });
    expect(takeoff().status).toBe("ready");
  });
});

describe("worker → older general pipeline", () => {
  it("a stale worker cannot change run status, rows or the lock after losing the lease", async () => {
    const gdb = new FakeDb({
      takeoffRuns: schema.takeoffRuns,
      takeoffSheets: schema.takeoffSheets,
    });
    holder.db = gdb;
    gdb.seed(schema.takeoffRuns, [
      {
        id: 7,
        projectId: 1,
        status: "queued",
        disciplines: '["lighting"]',
        drawingFileIds: "[55]",
        parserVersion: "x",
        adjustments: "[]",
        diagnostics: "[]",
        decisions: "[]",
        revision: 0,
        heartbeatAt: null,
        error: null,
      },
    ]);
    const clock = { now: 0 };
    const { store, add, takeOver } = memStore(clock);
    add(7, "general");
    const h = await jobHandlers();
    // Lose the lease right after the run lock is taken (first guarded write).
    const origGuard = store.guard.bind(store);
    let n = 0;
    store.guard = async (id, owner, w) => {
      const out = await origGuard(id, owner, w);
      if (++n === 1) takeOver(1, "B");
      return out;
    };
    const r = await runOneStep({ store, owner: "A", handlers: h });
    expect(r?.error).toBe("lease lost");
    const run = gdb.all(schema.takeoffRuns)[0];
    expect(run.status).toBe("queued"); // not "indexing", not "failed"
    expect(run.error ?? null).toBeNull();
    expect(gdb.all(schema.takeoffSheets)).toHaveLength(0);
    expect(store.rows[0]).toMatchObject({ leaseOwner: "B", status: "running" });
  });
});
