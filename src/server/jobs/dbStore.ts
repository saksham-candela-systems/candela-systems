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

export const dbJobStore: JobStore = {
  async claim(owner, leaseMs, jobId) {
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

  async completeStep(jobId, owner, r) {
    const { db, sql } = await deps();
    const res = await db.execute(sql`
      UPDATE background_jobs SET
        status = ${r.partial ? "partial" : r.done ? "done" : "running"},
        steps_done = steps_done + 1,
        attempts = 0,
        last_message = ${r.message.slice(0, 2000)},
        last_error = NULL,
        error_kind = NULL,
        lease_owner = NULL,
        lease_until = NULL,
        next_run_at = now(),
        updated_at = now()
      WHERE id = ${jobId} AND lease_owner = ${owner}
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
    e: { kind: ErrorKind; message: string; retryAt: Date | null },
  ) {
    const { db, sql } = await deps();
    const status = e.retryAt
      ? "queued"
      : e.kind === "configuration"
        ? "blocked"
        : "failed";
    await db.execute(sql`
      UPDATE background_jobs SET
        status = ${status},
        attempts = attempts + ${e.kind === "transient" ? 1 : 0},
        last_error = ${e.message.slice(0, 2000)},
        error_kind = ${e.kind},
        lease_owner = NULL,
        lease_until = NULL,
        next_run_at = ${e.retryAt ?? new Date()},
        updated_at = now()
      WHERE id = ${jobId} AND lease_owner = ${owner}`);
  },
};

/**
 * Accept a job. Idempotent on `idempotencyKey`: a repeat request returns the
 * existing job; a failed/blocked job is resumed from its checkpoint instead
 * of being restarted.
 */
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
  if (
    input.resume &&
    existing &&
    (existing.status === "failed" ||
      existing.status === "blocked" ||
      existing.status === "done")
  ) {
    const [resumed] = await db
      .update(S.backgroundJobs)
      .set({
        status: "queued",
        attempts: 0,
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
