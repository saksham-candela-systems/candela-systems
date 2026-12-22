/**
 * In-process scheduler telemetry per takeoff (one owner per takeoff):
 * live active / queued counts while a queue runs (persisted, throttled, into
 * the progress snapshot) and the last queue's stats for the step record.
 */
import type { QueueLive, QueueStats } from "./workQueue";

export type SchedulerSnapshot = {
  concurrency: number;
  active: number;
  queued: number;
  started: number;
  settled: number;
  peakActive: number;
  queueWaitMs: number;
  stopped: string | null;
  at: string;
};

const last = new Map<number, SchedulerSnapshot>();

export function recordStats(takeoffId: number, s: QueueStats) {
  const prev = last.get(takeoffId);
  last.set(takeoffId, {
    concurrency: s.concurrency,
    active: 0,
    queued: 0,
    started: (prev?.started ?? 0) + s.started,
    settled: (prev?.settled ?? 0) + s.settled,
    peakActive: Math.max(prev?.peakActive ?? 0, s.peakActive),
    queueWaitMs: (prev?.queueWaitMs ?? 0) + s.queueWaitMs,
    stopped: s.stopped,
    at: new Date().toISOString(),
  });
}

export function schedulerSnapshot(takeoffId: number) {
  return last.get(takeoffId) ?? null;
}

/** Throttled live writer: at most one progress patch per `everyMs`. */
export function liveWriter(
  takeoffId: number,
  patch: (live: QueueLive) => Promise<void>,
  everyMs = 2000,
) {
  let lastAt = 0;
  let pending: Promise<void> = Promise.resolve();
  let latest: QueueLive | null = null;
  return {
    note(l: QueueLive) {
      latest = l;
      const now = Date.now();
      if (now - lastAt < everyMs) return;
      lastAt = now;
      const snap = l;
      pending = pending
        .then(() => patch(snap))
        .catch((e) =>
          console.error(`[takeoff ${takeoffId}] live progress failed`, e),
        );
    },
    async flush() {
      await pending;
      void latest;
    },
  };
}

export function __resetSchedulerStatsForTests() {
  last.clear();
}
