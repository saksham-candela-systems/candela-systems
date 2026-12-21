// @vitest-environment node
/**
 * Opt-in (RUN_REAL=1): runs a takeoff through the real lighting job handler
 * under ONE held lease (heartbeats + lease-guarded writes), so no other
 * process's worker can interleave steps. Prints step timings and progress.
 */
import { config } from "dotenv";
import { expect, it, vi } from "vitest";
config({ path: ".env.local" });
vi.mock("@tanstack/react-start/server-only", () => ({}));
const ID = Number(process.env.REAL_TAKEOFF ?? 91);
it.skipIf(process.env.RUN_REAL !== "1")(
  `held-lease run of ${ID}`,
  async () => {
    const { getDb } = await import("@/lib/db");
    const S = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const { enqueueJob, dbJobStore, jobFor } = await import(
      "@/server/jobs/dbStore"
    );
    const { withLease } = await import("@/server/jobs/fence");
    const { jobHandlers } = await import("@/server/jobs/worker");
    const [run] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, ID));
    if (run.status === "stopped" || run.status === "failed")
      await db
        .update(S.lightingTakeoffs)
        .set({
          status: (run.resumeStatus ?? "vision") as "vision",
          error: null,
          resumeStatus: null,
        })
        .where(eq(S.lightingTakeoffs.id, ID));
    const job = await enqueueJob({
      kind: "lighting",
      targetId: ID,
      projectId: run.projectId,
      idempotencyKey: `lighting:${ID}`,
      createdBy: null,
      resume: true,
    });
    const owner = `hold-${process.pid}`;
    let claimed = null;
    for (let i = 0; i < 200 && !claimed; i++) {
      claimed = await dbJobStore.claim(owner, 600_000, job.id);
      if (!claimed) await new Promise((r) => setTimeout(r, 50));
    }
    if (!claimed) throw new Error("could not claim");
    const beat = setInterval(
      () => void dbJobStore.heartbeat(job.id, owner, 600_000),
      20_000,
    );
    const lease = {
      jobId: job.id,
      owner,
      guard: <T>(w: PromiseLike<T>) => dbJobStore.guard(job.id, owner, w),
    };
    const h = await jobHandlers();
    const t0 = Date.now();
    let last = null as null | Awaited<ReturnType<typeof h.lighting>>;
    try {
      for (let i = 0; i < 300; i++) {
        const s0 = Date.now();
        last = await withLease(lease, () =>
          h.lighting(claimed as never, {
            fence: async () => dbJobStore.heartbeat(job.id, owner, 600_000),
            lease,
          }),
        );
        const [t] = await db
          .select({
            progress: S.lightingTakeoffs.progress,
            status: S.lightingTakeoffs.status,
          })
          .from(S.lightingTakeoffs)
          .where(eq(S.lightingTakeoffs.id, ID));
        const p = t.progress ? JSON.parse(t.progress) : null;
        console.log(
          `STEP ${i} ${Date.now() - s0}ms +${Math.round((Date.now() - t0) / 1000)}s [${t.status}] ${last.message.slice(0, 110)} | step timings ${JSON.stringify(p?.lastStep?.timings ?? {})}`,
        );
        if (last.done) break;
        if (last.delayUntil)
          await new Promise((r) =>
            setTimeout(
              r,
              Math.max(0, (last?.delayUntil as Date).getTime() - Date.now()),
            ),
          );
      }
    } finally {
      clearInterval(beat);
    }
    await dbJobStore.completeStep(job.id, owner, {
      done: !!last?.done,
      partial: last?.outcome === "partial",
      message: last?.message ?? "",
    });
    const [after] = await db
      .select()
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, ID));
    console.log(
      "AFTER",
      after.status,
      after.error,
      (await jobFor("lighting", ID))?.status,
      last?.outcome,
      `${Math.round((Date.now() - t0) / 1000)}s`,
    );
    console.log("PROGRESS", after.progress);
    expect(after.status).toBe("ready");
  },
  3_000_000,
);
