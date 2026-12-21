/**
 * src/services/db/analysisJobService.ts
 *
 * The document-analysis queue.
 *
 * Reading a real audit workbook is a 20-60 second AI call. Doing that inside a
 * component means a refresh, a navigation or a closed laptop throws the work
 * away with nothing to show for it, and two open tabs cheerfully read the same
 * file twice and pay for it twice. So the work lives in `analysis_jobs`
 * instead: enqueue it, drain it one job at a time, and let anything that wants
 * to know the state ask the database.
 *
 * ## There is no background worker, and that is deliberate
 *
 * This app runs on serverless request handlers — nothing stays resident to
 * process a queue, and a fire-and-forget promise after a response is not
 * guaranteed to survive. Rather than pretend otherwise, the queue is drained by
 * whichever browser has the app open: `useAnalysisQueueRunner` calls
 * `runNextAnalysisJob` while there is anything to do. The consequences are
 * handled honestly rather than ignored:
 *
 *  • Two tabs can't collide — a job is claimed with `FOR UPDATE SKIP LOCKED`
 *    in a single statement, so exactly one claimer wins.
 *  • A runner that disappears mid-read (tab closed, deploy) doesn't strand its
 *    job — the claim goes stale after `STALE_JOB_MS` without a heartbeat and
 *    another runner may take it, up to `maxAttempts`.
 *  • Nobody open means nothing runs. The panel says so rather than showing a
 *    spinner that will never resolve.
 */

import { createServerFn } from "@tanstack/react-start";
import {
  ANALYSIS_STEPS,
  RETRY_BACKOFF_MS,
  STALE_JOB_MS,
  type AnalysisStepEntry,
  type AnalysisStepKey,
  analysisStep,
  parseAnalysisSteps,
} from "@/lib/analysisSteps";
import type { SheetScanResult } from "@/services/db/sheetScanService";

// ─────────────────────────────────────────────────────────────────────────────
// Public shape
// ─────────────────────────────────────────────────────────────────────────────

export type AnalysisJobView = {
  id: number;
  projectId: number | null;
  /**
   * Set only by the workspace-wide list. The inline panels don't need it —
   * you are already looking at the project — but a list of every job does,
   * or there is no way to tell two `audit.csv`s apart.
   */
  projectName?: string | null;
  fileId: number | null;
  s3Key: string;
  filename: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  step: AnalysisStepKey;
  progress: number;
  steps: AnalysisStepEntry[];
  attempts: number;
  maxAttempts: number;
  error: string | null;
  /** Present only once the job has succeeded. */
  result: SheetScanResult | null;
  reviewedAt: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Milliseconds spent so far (or in total, once finished). */
  elapsedMs: number;
};

export type AnalysisQueueScope = {
  /** Documents belonging to this project. */
  projectId?: number | null;
  /**
   * Documents identified by storage key — used by the intake form, whose
   * attachments have no `files` row and no project yet.
   */
  s3Keys?: string[];
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const MAX_JOBS_RETURNED = 50;

function toView(row: Record<string, unknown>): AnalysisJobView {
  const started = row.startedAt as Date | null;
  const finished = row.finishedAt as Date | null;
  const created = row.createdAt as Date;
  const from = started ?? created;
  const to = finished ?? new Date();
  let result: SheetScanResult | null = null;
  if (typeof row.result === "string" && row.result) {
    try {
      result = JSON.parse(row.result) as SheetScanResult;
    } catch {
      result = null;
    }
  }
  return {
    id: row.id as number,
    projectId: (row.projectId as number | null) ?? null,
    fileId: (row.fileId as number | null) ?? null,
    s3Key: row.s3Key as string,
    filename: row.filename as string,
    status: row.status as AnalysisJobView["status"],
    step: row.step as AnalysisStepKey,
    progress: row.progress as number,
    steps: parseAnalysisSteps((row.steps as string) ?? "[]"),
    attempts: row.attempts as number,
    maxAttempts: row.maxAttempts as number,
    error: (row.error as string | null) ?? null,
    result,
    reviewedAt: finishedIso(row.reviewedAt as Date | null),
    createdAt: created.toISOString(),
    startedAt: finishedIso(started),
    finishedAt: finishedIso(finished),
    elapsedMs: Math.max(0, to.getTime() - from.getTime()),
  };
}

function finishedIso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

/** Appends a phase to the timeline and moves the progress bar with it. */
function advance(
  steps: AnalysisStepEntry[],
  key: AnalysisStepKey,
  detail?: string,
): { steps: AnalysisStepEntry[]; progress: number } {
  const entry: AnalysisStepEntry = {
    key,
    at: new Date().toISOString(),
    ...(detail ? { detail } : {}),
  };
  return {
    steps: [...steps, entry],
    progress: analysisStep(key).progress,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Enqueue
// ─────────────────────────────────────────────────────────────────────────────

export type EnqueueAnalysisInput = {
  s3Key: string;
  filename: string;
  projectId?: number | null;
  fileId?: number | null;
};

export const enqueueAnalysisJobs = createServerFn({ method: "POST" })
  .inputValidator((input: { documents: EnqueueAnalysisInput[] }) => input)
  .handler(
    async ({ data }): Promise<{ queued: number; alreadyQueued: number }> => {
      // Enforced here, not just hidden in the UI — the button being absent
      // doesn't stop a direct call.
      const { requireDocumentAi } = await import("@/server/analysisQueue");
      await requireDocumentAi("manual");

      const { getDb } = await import("@/server/dbHandle");
      const { analysisJobs } = await import("@/server/db/schema");
      const { and, eq, inArray, isNull } = await import("drizzle-orm");
      const { getCurrentUser } = await import("@/server/currentUser");
      const db = await getDb();
      const user = await getCurrentUser();

      const wanted = (data.documents ?? []).filter(
        (d) => typeof d.s3Key === "string" && d.s3Key.startsWith("uploads/"),
      );
      if (wanted.length === 0) return { queued: 0, alreadyQueued: 0 };

      // Already in flight for the same file? Queueing it twice would just pay
      // for the same AI call twice, so a double-click is a no-op.
      const existing = await db
        .select({ s3Key: analysisJobs.s3Key })
        .from(analysisJobs)
        .where(
          and(
            inArray(
              analysisJobs.s3Key,
              wanted.map((d) => d.s3Key),
            ),
            inArray(analysisJobs.status, ["queued", "running"]),
          ),
        );
      const inFlight = new Set(existing.map((r) => r.s3Key));

      const toInsert = wanted.filter((d) => !inFlight.has(d.s3Key));

      /**
       * Reading a document again REPLACES its previous job.
       *
       * Jobs are keyed by storage key, but the same document can acquire a new
       * key — re-saving a draft re-uploads it under a fresh
       * `uploads/drafts/<timestamp>-…` name. Matching on the key alone then
       * leaves the old job untouched, so the panel shows two rows for one file:
       * a stale "Couldn't read — file missing in storage" (its key really is
       * gone) beside the successful read. Contradictory, and alarming.
       *
       * So the old job is removed by **filename within the same project or
       * draft**, not by key. Deleted rather than cancelled: a superseded
       * attempt is noise, and "Stopped" would imply someone stopped it.
       */
      for (const d of toInsert) {
        const sameDocument = and(
          eq(analysisJobs.filename, d.filename),
          d.projectId != null
            ? eq(analysisJobs.projectId, d.projectId)
            : isNull(analysisJobs.projectId),
        );
        await db.delete(analysisJobs).where(sameDocument);
      }

      if (toInsert.length > 0) {
        await db.insert(analysisJobs).values(
          toInsert.map((d) => ({
            s3Key: d.s3Key,
            filename: d.filename,
            projectId: d.projectId ?? null,
            fileId: d.fileId ?? null,
            ownerKey: user.ownerKey,
            createdBy: user.name ?? null,
            steps: JSON.stringify([
              { key: "queued", at: new Date().toISOString() },
            ]),
          })),
        );
      }

      return { queued: toInsert.length, alreadyQueued: inFlight.size };
    },
  );

// ─────────────────────────────────────────────────────────────────────────────
// Read
// ─────────────────────────────────────────────────────────────────────────────

export const listAnalysisJobs = createServerFn({ method: "GET" })
  .inputValidator((input: AnalysisQueueScope) => input)
  .handler(async ({ data }): Promise<AnalysisJobView[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { desc, eq, inArray, or } = await import("drizzle-orm");
    const db = await getDb();

    const keys = (data.s3Keys ?? [])
      .filter((k) => typeof k === "string" && k.length > 0)
      .slice(0, MAX_JOBS_RETURNED);
    const hasProject = typeof data.projectId === "number";
    // No scope means no jobs — never fall through to "every job in the
    // workspace", which is how a panel ends up showing someone else's files.
    if (!hasProject && keys.length === 0) return [];

    const byProject = hasProject
      ? eq(analysisJobs.projectId, data.projectId as number)
      : undefined;
    const byKey =
      keys.length > 0 ? inArray(analysisJobs.s3Key, keys) : undefined;

    const rows = await db
      .select()
      .from(analysisJobs)
      .where(byProject && byKey ? or(byProject, byKey) : (byProject ?? byKey))
      .orderBy(desc(analysisJobs.createdAt))
      .limit(MAX_JOBS_RETURNED);

    return rows.map((r) => toView(r as unknown as Record<string, unknown>));
  });

export type AnalysisJobFilter = "all" | "active" | "ready" | "failed";

/**
 * Every job in the workspace, for the Background jobs page.
 *
 * Deliberately a separate function from `listAnalysisJobs`, which refuses to
 * run without a scope so an inline panel can never accidentally show another
 * project's documents. Listing everything is the whole point here, so it says
 * so in its name rather than being a special case of the scoped one.
 */
export const listAllAnalysisJobs = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { filter?: AnalysisJobFilter; limit?: number } | undefined) =>
      input ?? {},
  )
  .handler(async ({ data }): Promise<AnalysisJobView[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs, projects } = await import("@/server/db/schema");
    const { desc, eq, inArray } = await import("drizzle-orm");
    const db = await getDb();

    const filter = data.filter ?? "all";
    const statuses =
      filter === "active"
        ? (["queued", "running"] as const)
        : filter === "ready"
          ? (["succeeded"] as const)
          : filter === "failed"
            ? (["failed"] as const)
            : null;

    const rows = await db
      .select({ job: analysisJobs, projectName: projects.name })
      .from(analysisJobs)
      // Left join: a job queued from an unfinished form has no project yet.
      .leftJoin(projects, eq(analysisJobs.projectId, projects.id))
      .where(statuses ? inArray(analysisJobs.status, [...statuses]) : undefined)
      .orderBy(desc(analysisJobs.createdAt))
      .limit(Math.min(Math.max(data.limit ?? 200, 1), 500));

    return rows.map((r) => ({
      ...toView(r.job as unknown as Record<string, unknown>),
      projectName: r.projectName ?? null,
    }));
  });

/**
 * Removes jobs that have finished, so the page doesn't grow without bound.
 *
 * Only ever touches finished states — anything queued or running is left alone, so
 * this can't be used to cancel work by accident.
 */
export const clearFinishedAnalysisJobs = createServerFn({
  method: "POST",
}).handler(async (): Promise<{ removed: number }> => {
  const { getDb } = await import("@/server/dbHandle");
  const { analysisJobs } = await import("@/server/db/schema");
  const { inArray } = await import("drizzle-orm");
  const db = await getDb();
  const removed = await db
    .delete(analysisJobs)
    .where(inArray(analysisJobs.status, ["succeeded", "failed", "cancelled"]))
    .returning({ id: analysisJobs.id });
  return { removed: removed.length };
});

/**
 * Whether there is anything for a runner to pick up, anywhere in the
 * workspace.
 *
 * Cheap on purpose: the runner polls this constantly and must not pull whole
 * job rows (with their embedded results) just to learn the answer is "no".
 */
export const countPendingAnalysisJobs = createServerFn({
  method: "GET",
}).handler(async (): Promise<{ queued: number; running: number }> => {
  const { getDb } = await import("@/server/dbHandle");
  const { analysisJobs } = await import("@/server/db/schema");
  const { sql } = await import("drizzle-orm");
  const db = await getDb();
  const rows = await db
    .select({ status: analysisJobs.status, n: sql<number>`count(*)::int` })
    .from(analysisJobs)
    .where(sql`${analysisJobs.status} in ('queued','running')`)
    .groupBy(analysisJobs.status);
  return {
    queued: rows.find((r) => r.status === "queued")?.n ?? 0,
    running: rows.find((r) => r.status === "running")?.n ?? 0,
  };
});

// ─────────────────────────────────────────────────────────────────────────────
// Run one job
// ─────────────────────────────────────────────────────────────────────────────

export type RunJobOutcome =
  | { ran: false; reason: "nothing_queued" }
  | { ran: true; jobId: number; status: "succeeded" | "failed" };

export const runNextAnalysisJob = createServerFn({ method: "POST" })
  .inputValidator((input: { laborRate?: number } | undefined) => input ?? {})
  .handler(async ({ data }): Promise<RunJobOutcome> => {
    // Reading switched off mid-flight? Leave whatever is queued alone — it is
    // not lost, and it resumes if the switch goes back on — but start nothing
    // new.
    const { loadDocumentSettings } = await import("@/server/analysisQueue");
    const { isDocumentFeatureOn } = await import("@/lib/documentSettings");
    if (
      !isDocumentFeatureOn(await loadDocumentSettings(), "documentAiEnabled")
    ) {
      return { ran: false, reason: "nothing_queued" };
    }

    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { eq, sql } = await import("drizzle-orm");
    const db = await getDb();

    const now = new Date();
    const staleBefore = new Date(now.getTime() - STALE_JOB_MS);
    // A job that has already failed carries its last-attempt time in
    // `heartbeat_at`; a fresh one has none and is picked up immediately.
    const retryReady = new Date(now.getTime() - RETRY_BACKOFF_MS);

    /**
     * Claim exactly one job, atomically.
     *
     * `SKIP LOCKED` is what makes two open tabs safe: the loser of the race
     * skips the locked row instead of blocking on it or grabbing it too. The
     * second half of the WHERE reclaims a job whose runner went away — without
     * it, closing a tab mid-read would strand that document on "running"
     * forever.
     */
    const claimed = await db.execute(sql`
      UPDATE analysis_jobs
         SET status = 'running',
             step = 'fetching',
             progress = 10,
             attempts = attempts + 1,
             started_at = COALESCE(started_at, ${now}),
             heartbeat_at = ${now}
       WHERE id = (
         SELECT id FROM analysis_jobs
          WHERE (status = 'queued'
                 AND attempts < max_attempts
                 AND (heartbeat_at IS NULL OR heartbeat_at < ${retryReady}))
             OR (status = 'running'
                 AND attempts < max_attempts
                 AND (heartbeat_at IS NULL OR heartbeat_at < ${staleBefore}))
          ORDER BY created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
       )
      RETURNING id, s3_key, filename, steps, attempts, max_attempts
    `);

    const row = (claimed.rows ?? claimed)[0] as
      | {
          id: number;
          s3_key: string;
          filename: string;
          steps: string;
          attempts: number;
          max_attempts: number;
        }
      | undefined;
    if (!row) return { ran: false, reason: "nothing_queued" };

    const jobId = row.id;
    const { parseAnalysisSteps } = await import("@/lib/analysisSteps");
    let steps = parseAnalysisSteps(row.steps);

    /** Writes progress mid-run so the panel, which polls separately, can see it. */
    const setPhase = async (key: AnalysisStepKey, detail?: string) => {
      const next = advance(steps, key, detail);
      steps = next.steps;
      await db
        .update(analysisJobs)
        .set({
          step: key,
          progress: next.progress,
          steps: JSON.stringify(steps),
          heartbeatAt: new Date(),
        })
        .where(eq(analysisJobs.id, jobId));
    };

    const fail = async (message: string) => {
      const next = advance(steps, "failed");
      const exhausted = row.attempts >= row.max_attempts;
      await db
        .update(analysisJobs)
        .set({
          // Not out of attempts yet? Put it back so a runner retries it.
          status: exhausted ? "failed" : "queued",
          step: exhausted ? "failed" : "queued",
          progress: exhausted ? 100 : 0,
          steps: JSON.stringify(next.steps),
          error: message,
          finishedAt: exhausted ? new Date() : null,
          // Stamped so the automatic retry waits out RETRY_BACKOFF_MS. A
          // finished job's heartbeat is meaningless, so clearing it there
          // keeps "has a heartbeat" meaning "recently attempted".
          heartbeatAt: exhausted ? null : new Date(),
        })
        .where(eq(analysisJobs.id, jobId));
      return { ran: true as const, jobId, status: "failed" as const };
    };

    try {
      await setPhase("fetching", row.filename);
      const { getStoredFileBytes } = await import("@/services/db/fileService");
      const bytes = await getStoredFileBytes({ data: row.s3_key });
      if (!bytes.available) {
        return await fail(
          bytes.reason ?? "The file couldn't be read from storage.",
        );
      }

      const { readDocumentsIntoSheet } = await import(
        "@/server/documentReader"
      );
      // The rate only affects how a stated labour *cost* is converted into
      // minutes. Falling back to the workspace default keeps a queued read
      // consistent with what the form would have produced.
      let laborRate = Number(data.laborRate) || 0;
      if (!laborRate) {
        const { pricingSettings } = await import("@/server/db/schema");
        const [settings] = await db.select().from(pricingSettings).limit(1);
        laborRate = Number(settings?.laborBilledRate ?? 0) || 0;
      }

      const result = await readDocumentsIntoSheet({
        documents: [
          {
            base64: bytes.base64 as string,
            filename: bytes.filename,
            mimeType: bytes.mimeType as string,
          },
        ],
        laborRate,
        onPhase: (phase, detail) => setPhase(phase, detail),
      });

      // A read that produced nothing usable is a failure the estimator needs
      // to see, not a green tick over an empty result.
      const doc = result.documents[0];
      if (result.isDemo || doc?.failed) {
        return await fail(
          doc?.failureReason ??
            result.notes ??
            "This document couldn't be read.",
        );
      }

      const finalSteps = advance(steps, "done").steps;
      await db
        .update(analysisJobs)
        .set({
          status: "succeeded",
          step: "done",
          progress: 100,
          steps: JSON.stringify(finalSteps),
          result: JSON.stringify(result),
          error: null,
          finishedAt: new Date(),
          heartbeatAt: null,
        })
        .where(eq(analysisJobs.id, jobId));
      return { ran: true, jobId, status: "succeeded" };
    } catch (err) {
      return await fail(
        err instanceof Error ? err.message : "Something went wrong.",
      );
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// Manage
// ─────────────────────────────────────────────────────────────────────────────

export const retryAnalysisJob = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    // Attempts reset: a retry someone asked for is a fresh decision, not a
    // continuation of the automatic ones that already gave up.
    await db
      .update(analysisJobs)
      .set({
        status: "queued",
        step: "queued",
        progress: 0,
        attempts: 0,
        error: null,
        result: null,
        startedAt: null,
        finishedAt: null,
        // Cleared, so a retry someone asked for runs at once rather than
        // waiting out the automatic back-off.
        heartbeatAt: null,
        steps: JSON.stringify([
          { key: "queued", at: new Date().toISOString() },
        ]),
      })
      .where(eq(analysisJobs.id, id));
  });

export const cancelAnalysisJob = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .update(analysisJobs)
      .set({ status: "cancelled", finishedAt: new Date(), heartbeatAt: null })
      .where(eq(analysisJobs.id, id));
  });

/**
 * Removes a job outright.
 *
 * The escape hatch for a row that is simply in the way — a stale failure whose
 * document has since been re-read, or a result nobody wants. A job still
 * running is stopped by the same call: the runner claims work atomically and
 * writes back by id, so a deleted row's update affects nothing.
 */
export const deleteAnalysisJob = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db.delete(analysisJobs).where(eq(analysisJobs.id, id));
  });

/**
 * Removes every analysis job for a set of documents.
 *
 * Called when a document itself is deleted — leaving its jobs behind means the
 * panel keeps reporting on a file that no longer exists, which is exactly the
 * confusing state this is meant to prevent.
 */
export const deleteAnalysisJobsForFiles = createServerFn({ method: "POST" })
  .inputValidator((input: { s3Keys?: string[]; fileIds?: number[] }) => input)
  .handler(async ({ data }): Promise<{ removed: number }> => {
    const keys = (data.s3Keys ?? []).filter(Boolean);
    const ids = (data.fileIds ?? []).filter((n) => Number.isInteger(n));
    if (keys.length === 0 && ids.length === 0) return { removed: 0 };

    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { inArray, or } = await import("drizzle-orm");
    const db = await getDb();

    const byKey =
      keys.length > 0 ? inArray(analysisJobs.s3Key, keys) : undefined;
    const byId = ids.length > 0 ? inArray(analysisJobs.fileId, ids) : undefined;
    const removed = await db
      .delete(analysisJobs)
      .where(byKey && byId ? or(byKey, byId) : (byKey ?? byId))
      .returning({ id: analysisJobs.id });
    return { removed: removed.length };
  });

/** Marks a finished job as dealt with, so it stops asking to be reviewed. */
export const markAnalysisJobReviewed = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .update(analysisJobs)
      .set({ reviewedAt: new Date() })
      .where(eq(analysisJobs.id, id));
  });

export const ANALYSIS_PHASES = ANALYSIS_STEPS;
