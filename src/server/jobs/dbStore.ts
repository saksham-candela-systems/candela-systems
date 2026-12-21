/**
 * Postgres-backed JobStore. Claims are a single atomic UPDATE … WHERE id =
 * (SELECT … FOR UPDATE SKIP LOCKED), so two workers/clients can never hold
 * the same job; every later write is conditional on still owning the lease.
 */
import "@tanstack/react-start/server-only";
import {
  type ErrorKind,
  type JobKind,
  type JobRow,
  type JobStore,
  LeaseLostError,
} from "./core";
import { isLeaseGuardError } from "./fence";

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

type Raw = Record<string, unknown>;
const toRow = (r: Raw): JobRow => ({
  id: Number(r.id),
  kind: r.kind as JobKind,
  targetId: Number(r.target_id),
  projectId: r.project_id === null ? null : Number(r.project_id),
  status: r.status as JobRow["status"],
  leaseOwner: (r.lease_owner as string) ?? null,
  stepsDone: Number(r.steps_done),
  attempts: Number(r.attempts),
});

/**
 * Background loops name themselves `worker-v<N>-…`. A loop started by older
 * code (still alive after a hot reload, or an old instance during a rolling
 * deploy) would run stale step logic, so it may not claim jobs.
 */
export const MIN_WORKER_VERSION = 3;
export function ownerMayClaim(owner: string): boolean {
  if (!owner.startsWith("worker-")) return true; // tests / tools
  const v = /^worker-v(\d+)-/.exec(owner);
  return !!v && Number(v[1]) >= MIN_WORKER_VERSION;
}

export const dbJobStore: JobStore = {
  async claim(owner, leaseMs, jobId) {
    if (!ownerMayClaim(owner)) return null;
    const { db, sql } = await deps();
    const secs = Math.ceil(leaseMs / 1000);
    const res = await db.execute(sql`
      UPDATE background_jobs SET
        status = 'running',
        lease_owner = ${owner},
        lease_until = now() + make_interval(secs => ${secs}),
        heartbeat_at = now(),
        updated_at = now()
      WHERE id = (
        SELECT id FROM background_jobs
        WHERE status IN ('queued', 'running')
          AND next_run_at <= now()
          AND (lease_until IS NULL OR lease_until < now())
          ${jobId === undefined ? sql`` : sql`AND id = ${jobId}`}
        ORDER BY next_run_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *`);
    const rows = (res as unknown as { rows: Raw[] }).rows;
    return rows[0] ? toRow(rows[0]) : null;
  },

  async heartbeat(jobId, owner, leaseMs) {
    const { db, sql } = await deps();
    const secs = Math.ceil(leaseMs / 1000);
    const res = await db.execute(sql`
      UPDATE background_jobs
      SET lease_until = now() + make_interval(secs => ${secs}), heartbeat_at = now()
      WHERE id = ${jobId} AND lease_owner = ${owner} AND status = 'running'
      RETURNING id`);
    return (res as unknown as { rows: Raw[] }).rows.length > 0;
  },

  async checkpoint(jobId, owner, r, leaseMs) {
    const { db, sql } = await deps();
    const secs = Math.ceil(leaseMs / 1000);
    const res = await db.execute(sql`
      UPDATE background_jobs SET
        steps_done = steps_done + 1,
        progress_at = now(),
        attempts = 0,
        last_message = ${r.message.slice(0, 2000)},
        last_error = NULL,
        error_kind = NULL,
        lease_until = now() + make_interval(secs => ${secs}),
        heartbeat_at = now(),
        updated_at = now()
      WHERE id = ${jobId} AND lease_owner = ${owner} AND status = 'running'
      RETURNING id`);
    return (res as unknown as { rows: Raw[] }).rows.length > 0;
  },

  async completeStep(jobId, owner, r) {
    const { db, sql } = await deps();
    const res = await db.execute(sql`
      UPDATE background_jobs SET
        status = ${r.partial ? "partial" : r.done ? "done" : "running"},
        steps_done = steps_done + 1,
        progress_at = now(),
        attempts = 0,
        last_message = ${r.message.slice(0, 2000)},
        last_error = NULL,
        error_kind = NULL,
        lease_owner = NULL,
        lease_until = NULL,
        next_run_at = ${r.delayUntil ?? new Date()},
        updated_at = now()
      WHERE id = ${jobId} AND lease_owner = ${owner} AND status = 'running'
      RETURNING id`);
    return (res as unknown as { rows: Raw[] }).rows.length > 0;
  },

  async guard(jobId, owner, write) {
    const { db, sql } = await deps();
    // One HTTP transaction: lock the job row and divide by the number of
    // rows still leased to `owner` (0 → division_by_zero aborts the whole
    // transaction, so the write is never applied after lease loss).
    const check = db.execute(sql`
      SELECT 1 / (
        SELECT count(*)::int FROM (
          SELECT id FROM background_jobs
          WHERE id = ${jobId} AND lease_owner = ${owner}
            AND status = 'running' AND lease_until > now()
          FOR UPDATE
        ) held
      ) AS lease_ok`);
    try {
      const out = await db.batch([
        check,
        write as unknown as Parameters<typeof db.batch>[0][number],
      ] as unknown as Parameters<typeof db.batch>[0]);
      return (out as unknown as unknown[])[1] as Awaited<typeof write>;
    } catch (e) {
      if (isLeaseGuardError(e)) throw new LeaseLostError();
      throw e;
    }
  },

  async fail(
    jobId,
    owner,
    e: {
      kind: ErrorKind;
      message: string;
      retryAt: Date | null;
      detail?: string;
    },
  ) {
    const { db, sql } = await deps();
    const status = e.retryAt
      ? "queued"
      : e.kind === "configuration"
        ? "blocked"
        : "failed";
    // A terminal job and its takeoff change together: a lighting takeoff is
    // never left "reading" without a runnable job. It becomes "stopped" with
    // the stage to resume from and the actionable error.
    const stopped = status === "queued" ? null : status;
    const shown = (
      status === "blocked" ? `Blocked: ${e.message}` : e.message
    ).slice(0, 2000);
    await db.execute(sql`
      WITH j AS (
        UPDATE background_jobs SET
          status = ${status},
          attempts = attempts + ${e.kind === "transient" ? 1 : 0},
          last_error = ${(e.detail ? `${e.message}\n${e.detail}` : e.message).slice(0, 4000)},
          error_kind = ${e.kind},
          lease_owner = NULL,
          lease_until = NULL,
          next_run_at = ${e.retryAt ?? new Date()},
          updated_at = now()
        WHERE id = ${jobId} AND lease_owner = ${owner} AND status = 'running'
        RETURNING kind, target_id
      )
      UPDATE lighting_takeoffs t SET
        resume_status = t.status,
        status = 'stopped',
        error = ${shown},
        updated_at = now()
      FROM j
      WHERE ${stopped !== null}
        AND j.kind = 'lighting'
        AND t.id = j.target_id
        AND t.status IN ('extracting', 'vision', 'trades', 'building')`);
  },
};

/**
 * Accept a job. Idempotent on `idempotencyKey`: a repeat request returns the
 * existing job; a failed/blocked job is resumed from its checkpoint instead
 * of being restarted.
 */
/** Terminal job states an explicit Resume / Retry requeues (partial included). */
const RESUMABLE = new Set([
  "failed",
  "blocked",
  "done",
  "partial",
  "cancelled",
]);
export const TERMINAL_JOB = RESUMABLE;

export async function enqueueJob(input: {
  kind: JobKind;
  targetId: number;
  projectId: number | null;
  idempotencyKey: string;
  createdBy: string | null;
  resume?: boolean;
}) {
  const { db, S, eq } = await deps();
  const [row] = await db
    .insert(S.backgroundJobs)
    .values({
      kind: input.kind,
      targetId: input.targetId,
      projectId: input.projectId,
      idempotencyKey: input.idempotencyKey,
      createdBy: input.createdBy,
    })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [existing] = await db
    .select()
    .from(S.backgroundJobs)
    .where(eq(S.backgroundJobs.idempotencyKey, input.idempotencyKey));
  if (input.resume && existing && RESUMABLE.has(existing.status)) {
    const [resumed] = await db
      .update(S.backgroundJobs)
      .set({
        status: "queued",
        attempts: 0,
        leaseOwner: null,
        leaseUntil: null,
        nextRunAt: new Date(),
        lastError: null,
        errorKind: null,
        updatedAt: new Date(),
      })
      .where(eq(S.backgroundJobs.id, existing.id))
      .returning();
    return resumed;
  }
  return existing;
}

export async function jobFor(kind: JobKind, targetId: number) {
  const { db, S, and, eq, desc } = await deps();
  const [row] = await db
    .select()
    .from(S.backgroundJobs)
    .where(
      and(
        eq(S.backgroundJobs.kind, kind),
        eq(S.backgroundJobs.targetId, targetId),
      ),
    )
    .orderBy(desc(S.backgroundJobs.id))
    .limit(1);
  return row ?? null;
}

/**
 * Cancel: the job leaves the runnable set at once. A worker still running a
 * step loses its lease (heartbeat / guarded writes require status running),
 * so nothing it does afterwards is committed. Saved pages are kept.
 */
export async function cancelJob(jobId: number, reason: string) {
  const { db, sql } = await deps();
  await db.execute(sql`
    WITH j AS (
      UPDATE background_jobs SET
        status = 'cancelled',
        lease_owner = NULL,
        lease_until = NULL,
        last_error = ${reason.slice(0, 2000)},
        error_kind = NULL,
        updated_at = now()
      WHERE id = ${jobId} AND status IN ('queued', 'running')
      RETURNING kind, target_id
    )
    UPDATE lighting_takeoffs t SET
      resume_status = t.status,
      status = 'stopped',
      error = ${reason.slice(0, 2000)},
      updated_at = now()
    FROM j
    WHERE j.kind = 'lighting' AND t.id = j.target_id
      AND t.status IN ('extracting', 'vision', 'trades', 'building')`);
}
