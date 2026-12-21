// @vitest-environment node
/**
 * Live-database checks of the job/takeoff state contract (opt-in:
 * RUN_DB_TESTS=1). Uses its own project / takeoff / job rows (removed
 * afterwards) and far-future run times so the dev server's worker never
 * claims them.
 *
 * - partial → explicit retry → queued → claimed → completed
 * - a job that stops (failed / blocked / cancelled) moves its reading
 *   takeoff to "stopped" in the same statement — never "reading" with no job
 */
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));

const enabled = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const d = enabled ? describe : describe.skip;

d("live DB: reader job / takeoff states", () => {
  const key = `itest-reader:${Date.now()}`;
  let projectId = 0;
  let takeoffId = 0;
  const FAR = new Date(Date.now() + 3600_000);

  async function h() {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const o = await import("drizzle-orm");
    return { db: await getDb(), S, ...o };
  }
  async function takeoff() {
    const { db, S, eq } = await h();
    const [r] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    return r;
  }
  /** Park a job so no other worker can claim it, then claim it ourselves. */
  async function park(jobId: number) {
    const { db, S, eq } = await h();
    await db
      .update(S.backgroundJobs)
      .set({ nextRunAt: FAR })
      .where(eq(S.backgroundJobs.id, jobId));
  }
  /** A job row that no worker can claim until a test leases it. */
  async function parkedJob(suffix: string, status = "queued") {
    const { db, S } = await h();
    const [row] = await db
      .insert(S.backgroundJobs)
      .values({
        kind: "lighting",
        targetId: takeoffId,
        projectId,
        idempotencyKey: `${key}:${suffix}`,
        createdBy: "itest",
        status: status as "queued",
        nextRunAt: FAR,
      })
      .returning();
    return row;
  }
  /**
   * Lease a parked job in one statement (a running dev-server worker could
   * otherwise claim it the moment it becomes runnable). Same columns a real
   * claim sets; claim exclusivity itself is covered in part2Db.integration.
   */
  async function claimNow(jobId: number, owner: string) {
    const { db, sql } = await h();
    const res = await db.execute(sql`
      UPDATE background_jobs SET status = 'running', lease_owner = ${owner},
        lease_until = now() + interval '60 seconds', heartbeat_at = now()
      WHERE id = ${jobId} AND status IN ('queued', 'running')
        AND (lease_until IS NULL OR lease_until < now())
      RETURNING status`);
    return (res as unknown as { rows: { status: string }[] }).rows[0] ?? null;
  }

  beforeAll(async () => {
    const { db, S } = await h();
    const [p] = await db
      .insert(S.projects)
      .values({
        referenceCode: key,
        name: "ITEST reader states",
        customer: "ITEST",
        address: "1 Test St",
        city: "Test",
      } as typeof S.projects.$inferInsert)
      .returning();
    projectId = p.id;
    const [t] = await db
      .insert(S.lightingTakeoffs)
      .values({
        projectId,
        status: "ready",
        settings: "{}",
        files: "[]",
      })
      .returning();
    takeoffId = t.id;
  });
  afterAll(async () => {
    const { db, S, eq, like } = await h();
    await db
      .delete(S.backgroundJobs)
      .where(like(S.backgroundJobs.idempotencyKey, `${key}%`));
    if (projectId)
      await db.delete(S.projects).where(eq(S.projects.id, projectId));
  });

  it("partial → explicit retry → queued → claimed → completed", async () => {
    const { enqueueJob, dbJobStore, jobFor } = await import(
      "@/server/jobs/dbStore"
    );
    const job = await parkedJob("a");
    expect((await claimNow(job.id, "itest-1"))?.status).toBe("running");
    expect(
      await dbJobStore.completeStep(job.id, "itest-1", {
        done: true,
        partial: true,
        message: "Draft ready; 1 page not read.",
      }),
    ).toBe(true);
    expect((await jobFor("lighting", takeoffId))?.status).toBe("partial");
    // The old code returned the partial job unchanged here → deadlock.
    const resumed = await enqueueJob({
      kind: "lighting",
      targetId: takeoffId,
      projectId,
      idempotencyKey: `${key}:a`,
      createdBy: "itest",
      resume: true,
    });
    expect(resumed.status).toBe("queued");
    // Runnable again: this test or a live worker (the dev server's) claims
    // it; either way it must run to completion (the takeoff is "ready").
    const mine = await claimNow(job.id, "itest-2");
    if (mine)
      await dbJobStore.completeStep(job.id, "itest-2", {
        done: true,
        message: "Takeoff ready.",
      });
    let done = await jobFor("lighting", takeoffId);
    for (let i = 0; i < 30 && done?.status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      done = await jobFor("lighting", takeoffId);
    }
    expect(done?.status).toBe("done");
    expect(done?.progressAt).toBeTruthy();
    await park(job.id);
  }, 60_000);

  it("a delayed step (Retry-After) is not claimable before its time", async () => {
    const { dbJobStore, jobFor } = await import("@/server/jobs/dbStore");
    const { db, S, eq } = await h();
    await db
      .update(S.backgroundJobs)
      .set({ status: "queued" })
      .where(eq(S.backgroundJobs.idempotencyKey, `${key}:a`));
    const job = await jobFor("lighting", takeoffId);
    if (!job) throw new Error("no job");
    expect((await claimNow(job.id, "itest-3"))?.status).toBe("running");
    await dbJobStore.completeStep(job.id, "itest-3", {
      done: false,
      message: "waiting",
      delayUntil: FAR,
    });
    expect(await dbJobStore.claim("itest-4", 60_000, job.id)).toBeNull();
    expect((await jobFor("lighting", takeoffId))?.nextRunAt.getTime()).toBe(
      FAR.getTime(),
    );
  });

  it("a failed job stops its reading takeoff (resumable) in the same statement", async () => {
    const { db, S, eq } = await h();
    await db
      .update(S.lightingTakeoffs)
      .set({ status: "trades" })
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    const { jobFor, dbJobStore, enqueueJob } = await import(
      "@/server/jobs/dbStore"
    );
    const job = await jobFor("lighting", takeoffId);
    if (!job) throw new Error("no job");
    await claimNow(job.id, "itest-5");
    await dbJobStore.fail(job.id, "itest-5", {
      kind: "fatal",
      message: "The AI reply could not be used (wrong structure).",
      retryAt: null,
    });
    const t = await takeoff();
    expect(t.status).toBe("stopped");
    expect(t.resumeStatus).toBe("trades");
    expect(t.error).toMatch(/wrong structure/);
    // Resume requeues the failed job.
    const r = await enqueueJob({
      kind: "lighting",
      targetId: takeoffId,
      projectId,
      idempotencyKey: `${key}:a`,
      createdBy: "itest",
      resume: true,
    });
    expect(r.status).toBe("queued");
    await park(r.id);
    // A live worker may have claimed it in between; wait for its lease to end.
    const { db: db2, S: S2, eq: eq2 } = await h();
    await db2
      .update(S2.backgroundJobs)
      .set({
        status: "queued",
        leaseOwner: null,
        leaseUntil: null,
        nextRunAt: FAR,
      })
      .where(eq2(S2.backgroundJobs.id, r.id));
  });

  it("cancel removes the job from the runnable set and fences the old lease", async () => {
    const { db, S, eq } = await h();
    await db
      .update(S.lightingTakeoffs)
      .set({ status: "vision", error: null })
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    const { jobFor, dbJobStore, cancelJob } = await import(
      "@/server/jobs/dbStore"
    );
    const job = await jobFor("lighting", takeoffId);
    if (!job) throw new Error("no job");
    await claimNow(job.id, "itest-6");
    await cancelJob(job.id, "Cancelled by ITEST.");
    expect((await jobFor("lighting", takeoffId))?.status).toBe("cancelled");
    expect(await dbJobStore.heartbeat(job.id, "itest-6", 60_000)).toBe(false);
    expect(
      await dbJobStore.completeStep(job.id, "itest-6", {
        done: false,
        message: "late write",
      }),
    ).toBe(false);
    const t = await takeoff();
    expect(t.status).toBe("stopped");
    expect(t.resumeStatus).toBe("vision");
  });
});
