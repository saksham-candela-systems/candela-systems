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
import { drain, type JobKind, type StepHandler } from "./core";

const KEY = Symbol.for("candela.backgroundWorker");
type State = {
  owner: string;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  startedAt: number;
};
const g = globalThis as unknown as Record<symbol, State | undefined>;

export const POLL_MS = 3_000;
export const CONCURRENCY = 2;

export async function jobHandlers(): Promise<Record<JobKind, StepHandler>> {
  return {
    lighting: async (job, { fence }) => {
      const { advanceLightingTakeoff, lightingOutcome } = await import(
        "@/server/takeoff/lightingPackage"
      );
      const r = await advanceLightingTakeoff(job.targetId, {
        throwOnError: true,
        fence,
      });
      if (!r.done)
        return { done: false, message: r.message, outcome: "progress" };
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
    const { dbJobStore } = await import("./dbStore");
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
  if (!s) {
    s = {
      owner: `worker-${process.pid}-${randomUUID().slice(0, 8)}`,
      timer: null,
      running: false,
      startedAt: Date.now(),
    };
    g[KEY] = s;
    s.timer = setTimeout(() => void tick(s as State), 250);
    console.info(`[background-worker] started ${s.owner}`);
  }
  return { owner: s.owner, startedAt: s.startedAt };
}

/** Nudge the loop now (after a job was accepted). */
export function wakeWorker() {
  const s = g[KEY];
  if (!s) return ensureWorker();
  if (!s.running) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => void tick(s), 0);
  }
  return { owner: s.owner, startedAt: s.startedAt };
}
