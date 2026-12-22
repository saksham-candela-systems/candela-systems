/**
 * The in-process background worker. Production runs one long-lived Bun
 * server (`bun run .output/server/index.mjs`); a Nitro plugin starts this
 * loop at boot, and every takeoff server call also ensures it is running
 * (covers the dev server). Processing therefore continues after the browser
 * tab closes. Multiple server instances are safe: claims are leased in
 * Postgres.
 */
import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import type { JobKind, StepHandler } from "./core";

const KEY = Symbol.for("candela.backgroundWorker");
type State = {
  owner: string;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  startedAt: number;
  version?: number;
};
/**
 * Bumped when the loop's code changes. A reloaded module (dev server hot
 * reload) retires a loop started by older code instead of letting it keep
 * running stale step/store logic next to the new one.
 */
const WORKER_VERSION = 4;
const g = globalThis as unknown as Record<symbol, State | undefined>;

export const POLL_MS = 3_000;
export const CONCURRENCY = 2;

export async function jobHandlers(): Promise<Record<JobKind, StepHandler>> {
  return {
    lighting: async (job, { fence, signal }) => {
      const { advanceLightingTakeoff, lightingOutcome, MAX_IDLE_STEPS } =
        await import("@/server/takeoff/lightingPackage");
      const { bindTakeoffFence, bindTakeoffSignal } = await import(
        "@/server/takeoff/readerRuntime"
      );
      const unbindSignal = bindTakeoffSignal(job.targetId, signal);
      const unbindFence = bindTakeoffFence(job.targetId, fence);
      const unbind = () => {
        unbindSignal();
        unbindFence();
      };
      let r: Awaited<ReturnType<typeof advanceLightingTakeoff>>;
      try {
        r = await advanceLightingTakeoff(job.targetId, {
          throwOnError: true,
          fence,
        });
      } finally {
        unbind();
      }
      if (r.stalled)
        return {
          done: true,
          outcome: "failed",
          message: `No progress after ${MAX_IDLE_STEPS} steps (${r.message}). Reading was stopped; saved pages are kept — use Resume.`,
        };
      if (!r.done)
        return {
          done: false,
          message: r.message,
          outcome: "progress",
          delayUntil: r.retryAt ?? null,
        };
      // Typed final outcome from what was stored, not from "done" alone.
      const o = await lightingOutcome(job.targetId);
      return { done: true, message: o.message, outcome: o.outcome };
    },
    general: async (job, { fence }) => {
      const { advanceRun } = await import("@/server/takeoff/pipeline");
      // Writes inside advanceRun go through the lease-guarded handle
      // (see jobs/fence.ts); the fence is checked before the step starts.
      const r = await advanceRun(job.targetId, { fence });
      const outcome =
        r.status === "blocked"
          ? "blocked"
          : r.status === "failed" || r.status === "cancelled"
            ? "failed"
            : r.status === "partial"
              ? "partial"
              : r.done
                ? "done"
                : "progress";
      return { done: r.done, message: r.did, busy: r.busy, outcome };
    },
  };
}

async function tick(state: State) {
  if (state.running) return;
  state.running = true;
  try {
    // Loaded per tick so a reloaded module is used, never a stale closure.
    const { dbJobStore } = await import("./dbStore");
    const { drain } = await import("./core");
    await drain({
      store: dbJobStore,
      owner: state.owner,
      handlers: await jobHandlers(),
      concurrency: CONCURRENCY,
      maxSteps: 50,
    });
  } catch (e) {
    console.error("[background-worker]", e instanceof Error ? e.message : e);
  } finally {
    state.running = false;
    state.timer = setTimeout(() => void tick(state), POLL_MS);
  }
}

/** Idempotent: starts the polling loop once per process. */
export function ensureWorker(): { owner: string; startedAt: number } {
  if (!process.env.DATABASE_URL)
    return { owner: "disabled (no database)", startedAt: 0 };
  let s = g[KEY];
  if (s && s.version !== WORKER_VERSION) {
    retire(s);
    s = undefined;
  }
  if (!s) {
    s = {
      owner: `worker-v${WORKER_VERSION}-${process.pid}-${randomUUID().slice(0, 8)}`,
      timer: null,
      running: false,
      startedAt: Date.now(),
      version: WORKER_VERSION,
    };
    g[KEY] = s;
    s.timer = setTimeout(() => void tick(s as State), 250);
    console.info(`[background-worker] started ${s.owner}`);
  }
  return { owner: s.owner, startedAt: s.startedAt };
}

/**
 * Stops an older loop: its tick returns at once while `running` is set, so
 * it is poisoned as soon as its current drain (if any) has finished.
 */
function retire(old: State) {
  const poison = () => {
    if (old.running) {
      setTimeout(poison, 500);
      return;
    }
    if (old.timer) clearTimeout(old.timer);
    old.timer = null;
    old.running = true;
  };
  poison();
  console.info(`[background-worker] retired ${old.owner} (code changed)`);
}

/** Nudge the loop now (after a job was accepted). */
export function wakeWorker() {
  const s = g[KEY];
  if (!s || s.version !== WORKER_VERSION) return ensureWorker();
  if (!s.running) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => void tick(s), 0);
  }
  return { owner: s.owner, startedAt: s.startedAt };
}
