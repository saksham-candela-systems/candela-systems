// @vitest-environment node
/**
 * Fix 4 — the bounded, continuously refilled work queue (deterministic
 * deferred tasks and a virtual clock). Scheduling evidence only: these mocks
 * say nothing about real provider throughput or drawing accuracy.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_CONCURRENCY, parseAiConcurrency } from "../aiConcurrency";
import { type QueueTask, runWorkQueue } from "../workQueue";

function deferred() {
  let resolve!: (v: string) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<string>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("concurrency configuration", () => {
  it("defaults to 4 and accepts explicit bounded values only", () => {
    expect(DEFAULT_AI_CONCURRENCY).toBe(4);
    expect(parseAiConcurrency(undefined).value).toBe(4);
    for (const n of [1, 4, 6, 8, 10])
      expect(parseAiConcurrency(String(n))).toEqual({
        value: n,
        warning: null,
      });
    for (const bad of ["0", "11", "2.5", "lots", "-3"]) {
      const r = parseAiConcurrency(bad);
      expect(r.value).toBe(4);
      expect(r.warning).toMatch(/1–10/);
    }
  });
});

describe("work queue", () => {
  it("starts the sixth task as soon as capacity frees, while a slow task still runs", async () => {
    const slow = deferred();
    const started: string[] = [];
    const tasks: QueueTask[] = Array.from({ length: 7 }, (_, i) => ({
      key: `p${i + 1}`,
      run: async () => {
        started.push(`p${i + 1}`);
        if (i === 0) return slow.promise;
        await tick();
        return `p${i + 1}`;
      },
    }));
    const done = runWorkQueue(tasks, { concurrency: 5 });
    for (let k = 0; k < 20 && started.length < 7; k++) await tick();
    // p6 and p7 started while p1 (slow) is still running.
    expect(started).toEqual(["p1", "p2", "p3", "p4", "p5", "p6", "p7"]);
    slow.resolve("p1");
    const r = await done;
    expect(r.stats.started).toBe(7);
    expect(r.messages.sort()).toEqual(
      ["p1", "p2", "p3", "p4", "p5", "p6", "p7"].sort(),
    );
  });

  it.each([
    4, 6, 8, 10,
  ])("never exceeds the configured maximum (%i)", async (cap) => {
    let active = 0;
    let peak = 0;
    const tasks = Array.from({ length: 40 }, (_, i) => ({
      key: `k${i}`,
      run: async () => {
        active++;
        peak = Math.max(peak, active);
        for (let k = 0; k < (i % 5) + 1; k++) await tick();
        active--;
        return "";
      },
    }));
    const r = await runWorkQueue(tasks, { concurrency: cap });
    expect(peak).toBeLessThanOrEqual(cap);
    expect(r.stats.peakActive).toBe(peak);
    expect(peak).toBe(cap);
  });

  it("dispatches nothing new after cancellation / budget exhaustion", async () => {
    let stop: string | null = null;
    const ran: number[] = [];
    const tasks = Array.from({ length: 10 }, (_, i) => ({
      key: `k${i}`,
      run: async () => {
        ran.push(i);
        if (i === 1) stop = "cancelled";
        await tick();
        return "";
      },
    }));
    const r = await runWorkQueue(tasks, {
      concurrency: 2,
      canDispatch: () => stop,
    });
    expect(ran).toEqual([0, 1]);
    expect(r.stats.stopped).toBe("cancelled");
  });

  it("one rejecting task (lease loss) stops dispatch; running siblings still settle and save", async () => {
    const saved: string[] = [];
    const sib = deferred();
    const tasks: QueueTask[] = [
      { key: "a", run: () => sib.promise.then((m) => (saved.push(m), m)) },
      {
        key: "b",
        run: async () => {
          await tick();
          throw new Error("lease lost");
        },
      },
      { key: "c", run: async () => (saved.push("c"), "c") },
    ];
    const p = runWorkQueue(tasks, { concurrency: 2 });
    await tick();
    await tick();
    sib.resolve("a");
    await expect(p).rejects.toThrow("lease lost");
    expect(saved).toEqual(["a"]); // c never dispatched after the failure
  });

  it("duplicate keys run once (refill/resume cannot duplicate a page task)", async () => {
    const run = vi.fn(async () => "x");
    await runWorkQueue(
      [
        { key: "p1", run },
        { key: "p1", run },
      ],
      { concurrency: 4 },
    );
    expect(run).toHaveBeenCalledTimes(1);
  });
});

// ─── old batching vs the queue on an identical controlled workload ─────────

/** Virtual-time simulation: each task holds its slot for `d` time units. */
async function simulate(
  durations: number[],
  mode: "batch" | "queue",
  cap: number,
) {
  vi.useFakeTimers();
  let t = 0;
  let active = 0;
  let peak = 0;
  let wait = 0;
  const run = (d: number) => async () => {
    wait += t;
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, d));
    active--;
    return "";
  };
  const advance = async (p: Promise<unknown>) => {
    let done = false;
    p.then(() => (done = true));
    while (!done) {
      await vi.advanceTimersToNextTimerAsync();
      t = Date.now() - start;
    }
  };
  const start = Date.now();
  if (mode === "queue") {
    await advance(
      runWorkQueue(
        durations.map((d, i) => ({ key: `k${i}`, run: run(d) })),
        { concurrency: cap, now: () => Date.now() - start },
      ),
    );
  } else {
    // The previous implementation: select a batch, await every member.
    for (let i = 0; i < durations.length; i += cap)
      await advance(
        Promise.allSettled(durations.slice(i, i + cap).map((d) => run(d)())),
      );
  }
  const wall = Date.now() - start;
  vi.useRealTimers();
  return { wall, peak, queueWait: wait };
}

describe("scheduling comparison (mocked durations, not provider throughput)", () => {
  afterEach(() => vi.useRealTimers());
  // 20 pages: most take 10 units, every fifth is slow (60 units).
  const work = Array.from({ length: 20 }, (_, i) => (i % 5 === 0 ? 60 : 10));
  const rows: string[] = [];

  it.each([
    4, 6, 8, 10,
  ])("cap %i: the queue is never slower than batches", async (cap) => {
    const b = await simulate(work, "batch", cap);
    const q = await simulate(work, "queue", cap);
    rows.push(
      `cap ${cap}: batch wall ${b.wall} peak ${b.peak} wait ${b.queueWait} | queue wall ${q.wall} peak ${q.peak} wait ${q.queueWait}`,
    );
    expect(q.wall).toBeLessThanOrEqual(b.wall);
    expect(q.peak).toBeLessThanOrEqual(cap);
    expect(b.peak).toBeLessThanOrEqual(cap);
  });

  it("prints the comparison", () => {
    console.log(`[fix4-sched] ${rows.join("\n[fix4-sched] ")}`);
    expect(rows).toHaveLength(4);
  });
});
