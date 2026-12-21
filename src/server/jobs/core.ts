/**
 * Durable job runner core (no database imports, so it is unit-testable).
 *
 * A job is one accepted takeoff. The worker claims it with a lease, runs ONE
 * bounded step, heartbeats while the step runs and records the outcome. A
 * second worker or browser cannot claim a leased job, so a step never runs
 * twice concurrently; an expired lease (crashed process) is reclaimed and the
 * step re-runs from the last persisted checkpoint.
 */

export type JobKind = "lighting" | "general";
export type JobStatus =
  | "queued"
  | "running"
  | "done"
  | "partial"
  | "failed"
  | "blocked"
  | "cancelled";
export type ErrorKind = "transient" | "configuration" | "fatal";

export type JobRow = {
  id: number;
  kind: JobKind;
  targetId: number;
  projectId: number | null;
  status: JobStatus;
  leaseOwner: string | null;
  stepsDone: number;
  attempts: number;
};

export interface JobStore {
  /** Atomically lease the next runnable job (or a specific one). */
  claim(owner: string, leaseMs: number, jobId?: number): Promise<JobRow | null>;
  /** Extends the lease only while `owner` still holds it. */
  heartbeat(jobId: number, owner: string, leaseMs: number): Promise<boolean>;
  /**
   * Records a finished step but KEEPS the lease (and extends it), so the
   * same worker continues with the next step and no other worker can
   * interleave. False if the lease was lost. Optional.
   */
  checkpoint?(
    jobId: number,
    owner: string,
    r: { message: string },
    leaseMs: number,
  ): Promise<boolean>;
  /** Records a finished step and releases the lease; false if the lease was lost. */
  completeStep(
    jobId: number,
    owner: string,
    r: {
      done: boolean;
      message: string;
      partial?: boolean;
      /** Next step not before this time (a task is waiting for Retry-After). */
      delayUntil?: Date | null;
    },
  ): Promise<boolean>;
  fail(
    jobId: number,
    owner: string,
    e: {
      kind: ErrorKind;
      message: string;
      retryAt: Date | null;
      /** Diagnostic detail (stack) kept on the job row only. */
      detail?: string;
    },
  ): Promise<void>;
  /**
   * Executes one data write only while `owner` holds the lease, atomically
   * (same transaction as a lease-locking check). Throws LeaseLostError when
   * the lease is gone; the write is then not applied.
   */
  guard<T>(jobId: number, owner: string, write: PromiseLike<T>): Promise<T>;
}

/**
 * Typed outcome of one step. "partial" = finished with a valid draft but
 * some regions failed (visible, not hidden); "blocked" = configuration
 * problem (no retry); "failed" = cannot continue.
 */
export type StepOutcome =
  | "progress"
  | "done"
  | "partial"
  | "blocked"
  | "failed";
export type StepResult = {
  done: boolean;
  message: string;
  busy?: boolean;
  outcome?: StepOutcome;
  /** Nothing runnable before this time (provider Retry-After / backoff). */
  delayUntil?: Date | null;
};
export type StepHandler = (
  job: JobRow,
  ctx: {
    fence: () => Promise<boolean>;
    lease: import("./fence").Lease;
    /** Aborted when the lease is lost or the job is cancelled. */
    signal?: AbortSignal;
  },
) => Promise<StepResult>;

/** Thrown when a worker discovers it no longer holds the job lease. */
export class LeaseLostError extends Error {
  constructor() {
    super("Job lease lost to another worker; progress not committed.");
    this.name = "LeaseLostError";
  }
}

export const MAX_ATTEMPTS = 5;
/** Steps one claim may run back to back before releasing the lease. */
export const MAX_CHAINED_STEPS = 200;
/** Wall time one claim may hold a job before giving other jobs a turn. */
export const MAX_CHAIN_MS = 10 * 60_000;

/** Exponential backoff with a cap: 5s, 10s, 20s, 40s, 80s… */
export function backoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 5 * 60_000);
}

/**
 * Provider/configuration problems (missing key, billing, model unavailable,
 * auth) stop the job as "blocked" — retrying cannot fix them. Network blips,
 * 429/5xx and timeouts are transient.
 */
export function classifyError(err: unknown): ErrorKind {
  const info = (err as { info?: { scope?: string; retryable?: boolean } }).info;
  if (info?.scope === "configuration") return "configuration";
  if (info?.retryable === true) return "transient";
  const msg = err instanceof Error ? err.message : String(err);
  if (
    /api key|not configured|billing|credit balance|model .*(not found|unavailable)|unauthori[sz]ed|forbidden|\b401\b|\b403\b/i.test(
      msg,
    )
  )
    return "configuration";
  if (
    /timeout|timed out|ECONNRESET|ETIMEDOUT|fetch failed|socket|overloaded|rate limit|\b429\b|\b5\d\d\b|temporar/i.test(
      msg,
    )
  )
    return "transient";
  return "fatal";
}

/** Identity of this server build, for logs (no secrets). */
export const BUILD_ID =
  process.env.APP_BUILD_ID ??
  process.env.GIT_COMMIT ??
  `pid${typeof process !== "undefined" ? process.pid : 0}`;

/**
 * Claim and run one step. Returns null when nothing was runnable.
 * Heartbeats keep the lease alive during long steps.
 */
export async function runOneStep(opts: {
  store: JobStore;
  owner: string;
  handlers: Record<JobKind, StepHandler>;
  leaseMs?: number;
  jobId?: number;
  now?: () => number;
}): Promise<{ job: JobRow; result: StepResult | null; error?: string } | null> {
  const leaseMs = opts.leaseMs ?? 120_000;
  const job = await opts.store.claim(opts.owner, leaseMs, opts.jobId);
  if (!job) return null;
  const clock = () => opts.now?.() ?? Date.now();
  let lost = false;
  // Cancels in-flight AI requests of this step once ownership is gone
  // (lease lost, or the job was cancelled — its heartbeat then fails).
  const abort = new AbortController();
  // Last time the DB CONFIRMED our lease; the lease runs leaseMs from then.
  let confirmedAt = clock();
  const where = `job ${job.id} owner ${opts.owner} build ${BUILD_ID}`;
  /**
   * One renewal. `false` from the store = confirmed lease loss (someone else
   * owns it / job finished). A thrown error is a temporary DB failure: the
   * lease is still ours until it would have expired, after which ownership
   * cannot be assured and every later write is fenced.
   */
  const renew = async (): Promise<boolean> => {
    if (lost) return false;
    try {
      const ok = await opts.store.heartbeat(job.id, opts.owner, leaseMs);
      if (!ok) {
        lost = true;
        abort.abort();
        console.warn(`[background-worker] lease lost (${where})`);
        return false;
      }
      confirmedAt = clock();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Keep a safety margin: stop writing before the lease can expire.
      if (clock() - confirmedAt > leaseMs * 0.8) {
        lost = true;
        abort.abort();
        console.warn(
          `[background-worker] heartbeat failing, lease not assured — fencing (${where}): ${msg}`,
        );
      } else {
        console.warn(
          `[background-worker] heartbeat failed temporarily (${where}): ${msg}`,
        );
      }
      return false;
    }
  };
  const beat = setInterval(
    () => {
      // Never an unhandled rejection: renew() catches everything.
      renew().catch(() => undefined);
    },
    Math.max(1_000, Math.floor(leaseMs / 3)),
  );
  const fence = async () => {
    if (lost) return false;
    // Ownership must be positively confirmed before a write.
    return renew();
  };
  const lease: import("./fence").Lease = {
    jobId: job.id,
    owner: opts.owner,
    guard: async (write) => {
      if (!lost && clock() - confirmedAt > leaseMs) {
        lost = true;
        abort.abort();
      }
      if (lost) throw new LeaseLostError();
      try {
        return await opts.store.guard(job.id, opts.owner, write);
      } catch (e) {
        if (e instanceof LeaseLostError) {
          lost = true;
          abort.abort();
        }
        throw e;
      }
    },
  };
  try {
    const { withLease } = await import("./fence");
    const started = opts.now?.() ?? Date.now();
    let chained = 0;
    for (;;) {
      const result = await withLease(lease, () =>
        opts.handlers[job.kind](job, { fence, lease, signal: abort.signal }),
      );
      if (lost) return { job, result, error: "lease lost" };
      if (result.outcome === "blocked" || result.outcome === "failed") {
        await opts.store.fail(job.id, opts.owner, {
          kind: result.outcome === "blocked" ? "configuration" : "fatal",
          message: result.message,
          retryAt: null,
        });
        return { job, result };
      }
      if (result.busy) {
        // Someone else (e.g. a legacy browser loop) holds the target's own lock.
        await opts.store.fail(job.id, opts.owner, {
          kind: "transient",
          message: result.message,
          retryAt: new Date((opts.now?.() ?? Date.now()) + 3_000),
        });
        return { job, result };
      }
      // Keep the lease for the next step while there is runnable work, so
      // no other worker can interleave steps of this job.
      const keep =
        !result.done &&
        !result.delayUntil &&
        !!opts.store.checkpoint &&
        chained < MAX_CHAINED_STEPS &&
        (opts.now?.() ?? Date.now()) - started < MAX_CHAIN_MS;
      if (keep && opts.store.checkpoint) {
        const ok = await opts.store.checkpoint(
          job.id,
          opts.owner,
          { message: result.message },
          leaseMs,
        );
        if (!ok) {
          lost = true;
          abort.abort();
          return { job, result, error: "lease lost" };
        }
        chained++;
        continue;
      }
      await opts.store.completeStep(job.id, opts.owner, {
        done: result.done,
        message: result.message,
        partial: result.outcome === "partial",
        delayUntil: result.delayUntil ?? null,
      });
      return { job, result };
    }
  } catch (err) {
    if (err instanceof LeaseLostError || lost)
      return { job, result: null, error: "lease lost" };
    const kind = classifyError(err);
    const message = err instanceof Error ? err.message : String(err);
    // Unexpected failures keep the code location for diagnosis (server log).
    if (kind === "fatal")
      console.error(
        `[background-worker] job ${job.id} step failed:`,
        err instanceof Error ? err.stack : err,
      );
    const attempts = job.attempts + 1;
    await opts.store.fail(job.id, opts.owner, {
      kind: kind === "transient" && attempts >= MAX_ATTEMPTS ? "fatal" : kind,
      message,
      detail: kind === "fatal" && err instanceof Error ? err.stack : undefined,
      retryAt:
        kind === "transient" && attempts < MAX_ATTEMPTS
          ? new Date((opts.now?.() ?? Date.now()) + backoffMs(attempts))
          : null,
    });
    return { job, result: null, error: message };
  } finally {
    clearInterval(beat);
  }
}

/** Drains runnable jobs with bounded concurrency until none are left. */
export async function drain(opts: {
  store: JobStore;
  owner: string;
  handlers: Record<JobKind, StepHandler>;
  concurrency?: number;
  maxSteps?: number;
  leaseMs?: number;
  now?: () => number;
}): Promise<number> {
  let steps = 0;
  const max = opts.maxSteps ?? 1_000;
  const lane = async (n: number) => {
    while (steps < max) {
      const r = await runOneStep({ ...opts, owner: `${opts.owner}#${n}` });
      if (!r) return;
      steps++;
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, opts.concurrency ?? 2) }, (_, i) =>
      lane(i),
    ),
  );
  return steps;
}
