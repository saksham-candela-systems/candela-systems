// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  backoffMs,
  classifyError,
  drain,
  type ErrorKind,
  LeaseLostError,
  type JobRow,
  type JobStore,
  runOneStep,
  type StepHandler,
} from "../core";

/** In-memory store with the same lease semantics as the SQL store. */
function memStore(clock: { now: number }) {
  type R = JobRow & {
    leaseUntil: number | null;
    nextRunAt: number;
    lastError: string | null;
    errorKind: ErrorKind | null;
  };
  const rows: R[] = [];
  const store: JobStore & {
    rows: R[];
    add(kind: JobRow["kind"], targetId: number): R;
  } = {
    rows,
    add(kind, targetId) {
      const r: R = {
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
      };
      rows.push(r);
      return r;
    },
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
      r.status = "running";
      r.leaseOwner = owner;
      r.leaseUntil = clock.now + leaseMs;
      return { ...r };
    },
    async heartbeat(id, owner, leaseMs) {
      const r = rows.find(
        (x) => x.id === id && x.leaseOwner === owner && x.status === "running",
      );
      if (r) r.leaseUntil = clock.now + leaseMs;
      return !!r;
    },
    async guard(id, owner, write) {
      const r = rows.find(
        (x) => x.id === id && x.leaseOwner === owner && x.status === "running",
      );
      if (!r) throw new LeaseLostError();
      return await write;
    },
    async completeStep(id, owner, res) {
      const r = rows.find((x) => x.id === id && x.leaseOwner === owner);
      if (!r) return false;
      r.status = res.done ? "done" : "running";
      r.stepsDone++;
      r.attempts = 0;
      r.leaseOwner = null;
      r.leaseUntil = null;
      return true;
    },
    async fail(id, owner, e) {
      const r = rows.find((x) => x.id === id && x.leaseOwner === owner);
      if (!r) return;
      r.status = e.retryAt
        ? "queued"
        : e.kind === "configuration"
          ? "blocked"
          : "failed";
      if (e.kind === "transient") r.attempts++;
      r.lastError = e.message;
      r.errorKind = e.kind;
      r.leaseOwner = null;
      r.leaseUntil = null;
      r.nextRunAt = e.retryAt ? e.retryAt.getTime() : clock.now;
    },
  };
  return store;
}

/** A target that needs `n` steps and records every step that actually ran. */
function target(n: number) {
  const ran: number[] = [];
  let checkpoint = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const handler: StepHandler = async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    checkpoint++;
    ran.push(checkpoint);
    inFlight--;
    return { done: checkpoint >= n, message: `step ${checkpoint}` };
  };
  return {
    handler,
    ran,
    get checkpoint() {
      return checkpoint;
    },
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

describe("F. durable background jobs", () => {
  it("runs to completion with no browser involved", async () => {
    const clock = { now: Date.now() };
    const store = memStore(clock);
    store.add("lighting", 7);
    const t = target(5);
    const steps = await drain({
      store,
      owner: "w",
      handlers: { lighting: t.handler, general: t.handler },
    });
    expect(steps).toBe(5);
    expect(store.rows[0].status).toBe("done");
    expect(t.ran).toEqual([1, 2, 3, 4, 5]);
  });

  it("competing workers/clients never run the same job step concurrently or twice", async () => {
    const clock = { now: Date.now() };
    const store = memStore(clock);
    store.add("lighting", 1);
    const t = target(6);
    const h = { lighting: t.handler, general: t.handler };
    await Promise.all([
      drain({ store, owner: "server-A", handlers: h, concurrency: 3 }),
      drain({ store, owner: "server-B", handlers: h, concurrency: 3 }),
      runOneStep({ store, owner: "browser-kick", handlers: h, jobId: 1 }),
    ]);
    expect(t.maxInFlight).toBe(1);
    expect(t.ran).toEqual([1, 2, 3, 4, 5, 6]);
    expect(store.rows[0].stepsDone).toBe(6);
  });

  it("a crashed worker's lease expires and another worker resumes from the checkpoint", async () => {
    const clock = { now: 1_000_000 };
    const store = memStore(clock);
    store.add("general", 3);
    const t = target(3);
    // Worker A claims and "crashes" (never completes).
    const claimed = await store.claim("A", 60_000);
    expect(claimed?.id).toBe(1);
    expect(await store.claim("B", 60_000)).toBeNull();
    clock.now += 61_000;
    const steps = await drain({
      store,
      owner: "B",
      handlers: { lighting: t.handler, general: t.handler },
    });
    expect(steps).toBe(3);
    expect(store.rows[0].status).toBe("done");
    // A's late write is rejected: it no longer owns the lease.
    expect(
      await store.completeStep(1, "A", { done: false, message: "late" }),
    ).toBe(false);
  });

  it("transient failures retry with backoff; configuration errors block without retry", async () => {
    const clock = { now: 0 };
    const store = memStore(clock);
    store.add("lighting", 1);
    store.add("lighting", 2);
    let calls = 0;
    const h: StepHandler = async (job) => {
      calls++;
      if (job.targetId === 1)
        throw Object.assign(new Error("fetch failed: ECONNRESET"), {});
      throw Object.assign(new Error("AI key missing"), {
        info: { scope: "configuration" },
      });
    };
    await runOneStep({
      store,
      owner: "w",
      handlers: { lighting: h, general: h },
      now: () => clock.now,
    });
    await runOneStep({
      store,
      owner: "w",
      handlers: { lighting: h, general: h },
      now: () => clock.now,
    });
    expect(store.rows[0]).toMatchObject({
      status: "queued",
      attempts: 1,
      errorKind: "transient",
    });
    expect(store.rows[0].nextRunAt).toBe(backoffMs(1));
    expect(store.rows[1]).toMatchObject({
      status: "blocked",
      errorKind: "configuration",
    });
    // Not runnable until backoff elapses; blocked never runs again.
    expect(
      await runOneStep({
        store,
        owner: "w",
        handlers: { lighting: h, general: h },
      }),
    ).toBeNull();
    clock.now = backoffMs(1);
    await runOneStep({
      store,
      owner: "w",
      handlers: { lighting: h, general: h },
      now: () => clock.now,
    });
    expect(store.rows[0].attempts).toBe(2);
    expect(calls).toBe(3);
  });

  it("gives up after the maximum transient attempts", async () => {
    const clock = { now: 0 };
    const store = memStore(clock);
    store.add("lighting", 1);
    const h: StepHandler = async () => {
      throw new Error("503 overloaded");
    };
    for (let i = 0; i < 10; i++) {
      clock.now += 10 * 60_000;
      await runOneStep({
        store,
        owner: "w",
        handlers: { lighting: h, general: h },
        now: () => clock.now,
      });
    }
    expect(store.rows[0].status).toBe("failed");
  });

  it("classifies provider errors", () => {
    expect(classifyError(new Error("Your credit balance is too low"))).toBe(
      "configuration",
    );
    expect(classifyError(new Error("model claude-x not found"))).toBe(
      "configuration",
    );
    expect(classifyError(new Error("Request timed out"))).toBe("transient");
    expect(classifyError(new Error("429 rate limit"))).toBe("transient");
    expect(
      classifyError(new Error("Cannot read properties of undefined")),
    ).toBe("fatal");
  });
});
