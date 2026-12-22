/**
 * Bounded, continuously refilled work queue for independent page tasks.
 *
 * Replaces "select a batch, await every member": as soon as one task settles
 * the next eligible one starts, so a slow page never holds ready work back.
 * It runs inside the single-owner takeoff worker step (one queue per step,
 * one owner per takeoff) — it is not a second scheduler. Provider requests
 * are additionally bounded by the process-wide semaphore in ai.ts.
 *
 *  - `canDispatch` is checked before EVERY dispatch (cancellation, lease,
 *    run budget): nothing new starts after it returns a stop reason.
 *  - A task that rejects (configuration error, lease loss) stops further
 *    dispatch; running siblings settle and save, then the first rejection is
 *    rethrown — one failure never discards other saved results.
 *  - Duplicate keys run once; a task that hits a Retry-After returns its
 *    timed waiting state and frees its slot (it is not re-run in this queue).
 */
export type QueueTask = { key: string; run: () => Promise<string> };

export type QueueStats = {
  concurrency: number;
  planned: number;
  started: number;
  settled: number;
  rejected: number;
  /** Highest number of tasks running at once. */
  peakActive: number;
  /** Sum of the time tasks waited in the queue before starting (ms). */
  queueWaitMs: number;
  wallMs: number;
  /** Why dispatch stopped early (cancelled, budget, failure), if it did. */
  stopped: string | null;
};

export type QueueLive = {
  active: number;
  queued: number;
  started: number;
  settled: number;
};

export async function runWorkQueue(
  tasks: QueueTask[],
  opts: {
    concurrency: number;
    canDispatch?: () => Promise<string | null> | string | null;
    onChange?: (live: QueueLive) => void;
    now?: () => number;
  },
): Promise<{ messages: string[]; stats: QueueStats }> {
  const now = opts.now ?? Date.now;
  const t0 = now();
  const seen = new Set<string>();
  const pending = tasks.filter((t) => {
    if (seen.has(t.key)) return false;
    seen.add(t.key);
    return true;
  });
  const limit = Math.max(1, Math.floor(opts.concurrency));
  const stats: QueueStats = {
    concurrency: limit,
    planned: pending.length,
    started: 0,
    settled: 0,
    rejected: 0,
    peakActive: 0,
    queueWaitMs: 0,
    wallMs: 0,
    stopped: null,
  };
  const messages: string[] = [];
  let firstError: unknown = null;
  let active = 0;
  const running = new Set<Promise<void>>();
  const live = () =>
    opts.onChange?.({
      active,
      queued: pending.length,
      started: stats.started,
      settled: stats.settled,
    });

  while (true) {
    while (active < limit && pending.length && !stats.stopped) {
      const reason = opts.canDispatch ? await opts.canDispatch() : null;
      if (reason) {
        stats.stopped = reason;
        break;
      }
      const t = pending.shift() as QueueTask;
      stats.queueWaitMs += now() - t0;
      stats.started++;
      active++;
      stats.peakActive = Math.max(stats.peakActive, active);
      const p: Promise<void> = t
        .run()
        .then(
          (m) => {
            if (m) messages.push(m);
          },
          (e: unknown) => {
            stats.rejected++;
            firstError ??= e;
            stats.stopped ??= `stopped after a task error: ${e instanceof Error ? e.message : String(e)}`;
          },
        )
        .finally(() => {
          active--;
          stats.settled++;
          running.delete(p);
          live();
        });
      running.add(p);
      live();
    }
    if (!running.size) break;
    // Refill as soon as ANY task settles — no batch barrier.
    await Promise.race(running);
  }
  stats.wallMs = now() - t0;
  if (firstError) throw firstError;
  return { messages, stats };
}
