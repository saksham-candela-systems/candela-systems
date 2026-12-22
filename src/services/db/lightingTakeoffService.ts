/**
 * Lighting-fixture package takeoff — server functions. Every call requires a
 * signed-in workspace member and checks the takeoff belongs to the project.
 */
import { createServerFn } from "@tanstack/react-start";
import type {
  SettingsPatch,
  TakeoffSettings,
} from "@/lib/takeoff/est/settingsContract";
import type { EstimateSummary } from "@/lib/takeoff/est/workbook";
import type {
  LightingResult,
  PackageFile,
  TakeoffDecision,
} from "@/lib/takeoff/lighting/types";

const CHUNK_MAX_B64 = 8_000_000;

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

async function loadRun(takeoffId: number) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run) throw new Error("That lighting takeoff no longer exists.");
  return run;
}

export type LightingTakeoffSummary = {
  id: number;
  status: string;
  createdAt: string;
  createdBy: string | null;
  fileCount: number;
};

export const listLightingTakeoffs = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<LightingTakeoffSummary[]> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view takeoffs");
    const { db, S, eq, desc } = await deps();
    const rows = await db
      .select({
        id: S.lightingTakeoffs.id,
        status: S.lightingTakeoffs.status,
        createdAt: S.lightingTakeoffs.createdAt,
        createdBy: S.lightingTakeoffs.createdBy,
        files: S.lightingTakeoffs.files,
      })
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.projectId, projectId))
      .orderBy(desc(S.lightingTakeoffs.id));
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy,
      fileCount: (JSON.parse(r.files) as unknown[]).length,
    }));
  });

export type NewPackageFile = {
  path: string;
  name: string;
  sha256: string;
  size: number;
  chunks: number;
  duplicates: string[];
};

export const createLightingTakeoff = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      files: NewPackageFile[];
      intakeLog: string[];
      useVision: boolean;
    }) => input,
  )
  .handler(async ({ data }) => {
    const viewer = await (await import("@/server/viewer")).requireViewer(
      "start a lighting takeoff",
    );
    const { defaultTakeoffSettings } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const { db, S, eq } = await deps();
    const [project] = await db
      .select({ id: S.projects.id })
      .from(S.projects)
      .where(eq(S.projects.id, data.projectId));
    if (!project) throw new Error("That project no longer exists.");
    if (!data.files.length) throw new Error("The package has no files.");
    const { MAX_PACKAGE_FILES, isJunkEntry } = await import(
      "@/lib/takeoff/lighting/intake"
    );
    if (data.files.length > MAX_PACKAGE_FILES)
      throw new Error(
        `A package can have at most ${MAX_PACKAGE_FILES} distinct files (this one has ${data.files.length}).`,
      );
    data.files = data.files.filter((f) => !isJunkEntry(f.path));
    if (!data.files.length) throw new Error("The package has no files.");
    const shas = new Set<string>();
    for (const f of data.files) {
      if (!/^[a-f0-9]{64}$/.test(f.sha256)) throw new Error("Bad file hash.");
      if (shas.has(f.sha256))
        throw new Error("Duplicate files were not removed.");
      shas.add(f.sha256);
      if (!Number.isInteger(f.chunks) || f.chunks < 1 || f.chunks > 200)
        throw new Error(`"${f.name}" is too large.`);
    }
    const [run] = await db
      .insert(S.lightingTakeoffs)
      .values({
        projectId: data.projectId,
        status: "uploading",
        files: "[]",
        // Defaults stored as PROPOSALS (source proposed_default), not confirmed.
        settings: JSON.stringify(defaultTakeoffSettings()),
        useVision: data.useVision,
        intakeLog: JSON.stringify(data.intakeLog.slice(0, 500)),
        createdBy: viewer.name ?? viewer.email ?? null,
      })
      .returning();
    const files: PackageFile[] = data.files.map((f) => ({
      path: f.path.slice(0, 500),
      name: f.name.slice(0, 200),
      sha256: f.sha256,
      size: f.size,
      kind: null,
      reason: null,
      addendumNo: null,
      pageCount: null,
      pagesDone: 0,
      storageKey: `uploads/lighting/${data.projectId}/${run.id}/${f.sha256}`,
      chunks: f.chunks,
      duplicates: f.duplicates.slice(0, 50),
    }));
    await db
      .update(S.lightingTakeoffs)
      .set({ files: JSON.stringify(files) })
      .where(eq(S.lightingTakeoffs.id, run.id));
    return { id: run.id };
  });

export const uploadLightingChunk = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      takeoffId: number;
      sha256: string;
      index: number;
      base64: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    await (await import("@/server/viewer")).requireViewer("upload files");
    if (data.base64.length > CHUNK_MAX_B64) throw new Error("Chunk too large.");
    const run = await loadRun(data.takeoffId);
    if (run.status !== "uploading")
      throw new Error("This takeoff is no longer accepting files.");
    const f = (JSON.parse(run.files) as PackageFile[]).find(
      (x) => x.sha256 === data.sha256,
    );
    if (!f) throw new Error("Unknown file for this takeoff.");
    if (
      !Number.isInteger(data.index) ||
      data.index < 0 ||
      data.index >= f.chunks
    )
      throw new Error("Bad chunk index.");
    const { uploadFile } = await import("@/server/s3/client");
    await uploadFile(
      `${f.storageKey}/${data.index}`,
      Buffer.from(data.base64, "base64"),
      { contentType: "application/octet-stream" },
    );
    return { ok: true };
  });

export const startLightingTakeoff = createServerFn({ method: "POST" })
  .inputValidator((takeoffId: number) => takeoffId)
  .handler(async ({ data: takeoffId }) => {
    await (await import("@/server/viewer")).requireViewer("start a takeoff");
    const run = await loadRun(takeoffId);
    if (run.status !== "uploading") return { ok: true };
    const { db, S, eq } = await deps();
    await db
      .update(S.lightingTakeoffs)
      .set({ status: "extracting", updatedAt: new Date() })
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    await acceptLightingJob(run.id, run.projectId, true);
    return { ok: true };
  });

/** Accepts (or resumes) the durable background job for a takeoff. */
async function acceptLightingJob(
  takeoffId: number,
  projectId: number,
  resume: boolean,
) {
  const { enqueueJob } = await import("@/server/jobs/dbStore");
  const { wakeWorker } = await import("@/server/jobs/worker");
  const job = await enqueueJob({
    kind: "lighting",
    targetId: takeoffId,
    projectId,
    idempotencyKey: `lighting:${takeoffId}`,
    createdBy: null,
    resume,
  });
  wakeWorker();
  return job;
}

const PROCESSING = new Set(["extracting", "vision", "trades", "building"]);
/** No committed progress for this long while the job is runnable = stalled. */
const STALL_MS = 10 * 60_000;

export type LightingJobState = {
  status: string;
  stepsDone: number;
  attempts: number;
  errorKind: string | null;
  heartbeatAt: string | null;
  progressAt: string | null;
  nextRunAt: string | null;
  leaseLive: boolean;
};

/**
 * Keeps the takeoff and its job consistent: a reading takeoff always has a
 * runnable or live-leased job. A finished (done/partial) job under a reading
 * takeoff is requeued; a failed/blocked/cancelled one stops the takeoff with
 * its error (resumable). Returns the job as it is now.
 */
async function reconcileLighting(run: {
  id: number;
  projectId: number;
  status: string;
}) {
  const { jobFor, TERMINAL_JOB } = await import("@/server/jobs/dbStore");
  let job = await jobFor("lighting", run.id);
  if (!PROCESSING.has(run.status)) return { job, status: run.status };
  if (!job || job.status === "done" || job.status === "partial") {
    job = await acceptLightingJob(run.id, run.projectId, true);
    return { job, status: run.status };
  }
  if (TERMINAL_JOB.has(job.status)) {
    const { db, S, eq, and, inArray } = await deps();
    // The job row may carry a diagnostic stack after the first line.
    const lastError = job.lastError?.split("\n")[0] ?? null;
    const error =
      job.status === "blocked"
        ? `Blocked: ${lastError ?? "configuration problem"}`
        : job.status === "cancelled"
          ? (lastError ?? "Reading was cancelled.")
          : (lastError ?? "Background processing stopped.");
    await db
      .update(S.lightingTakeoffs)
      .set({
        status: "stopped",
        resumeStatus: run.status as "extracting",
        error,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(S.lightingTakeoffs.id, run.id),
          inArray(S.lightingTakeoffs.status, [...PROCESSING] as "extracting"[]),
        ),
      );
    return { job, status: "stopped" };
  }
  // queued / running: make sure this process's worker is polling.
  const { wakeWorker } = await import("@/server/jobs/worker");
  wakeWorker();
  return { job, status: run.status };
}

function jobState(
  job: Awaited<ReturnType<typeof import("@/server/jobs/dbStore").jobFor>>,
): LightingJobState | null {
  if (!job) return null;
  return {
    status: job.status,
    stepsDone: job.stepsDone,
    attempts: job.attempts,
    errorKind: job.errorKind,
    heartbeatAt: job.heartbeatAt?.toISOString() ?? null,
    progressAt: job.progressAt?.toISOString() ?? null,
    nextRunAt: job.nextRunAt?.toISOString() ?? null,
    leaseLive: !!job.leaseUntil && job.leaseUntil.getTime() > Date.now(),
  };
}

/**
 * Progress check. Processing runs in the server's background worker (it
 * continues after the tab closes); this reconciles the job with the takeoff
 * and reports progress. `done` is true for every terminal outcome (ready,
 * partial draft, stopped, failed), so polling always ends.
 */
export const advanceLightingTakeoffFn = createServerFn({ method: "POST" })
  .inputValidator((input: number | { projectId: number; takeoffId: number }) =>
    typeof input === "number" ? { projectId: null, takeoffId: input } : input,
  )
  .handler(async ({ data }) => {
    await (await import("@/server/viewer")).requireViewer("run a takeoff");
    const run = await loadRun(data.takeoffId);
    if (data.projectId !== null && run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (run.status === "uploading")
      return {
        done: false,
        message: "Waiting for the upload to finish.",
        job: null,
        stalled: false,
      };
    const { job, status } = await reconcileLighting(run);
    const js = jobState(job);
    const processing = PROCESSING.has(status);
    const lastProgress = job?.progressAt ?? job?.createdAt ?? null;
    const stalled =
      processing &&
      !!job &&
      job.nextRunAt.getTime() <= Date.now() &&
      !!lastProgress &&
      Date.now() - lastProgress.getTime() > STALL_MS;
    const fresh = status === run.status ? run : await loadRun(run.id);
    return {
      done: !processing,
      message: processing
        ? (job?.lastMessage ?? "Processing in the background.")
        : status === "ready"
          ? job?.status === "partial"
            ? (job.lastMessage ?? "Draft ready with unread regions.")
            : "Takeoff ready."
          : (fresh.error ?? status),
      job: js,
      stalled,
    };
  });

/**
 * Cancel reading. The job leaves the runnable set at once; a step still
 * running loses its lease, so nothing it does afterwards is committed. Saved
 * pages, quantities and decisions are kept; Resume continues from them.
 */
export const cancelLightingTakeoff = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    const viewer = await (await import("@/server/viewer")).requireViewer(
      "cancel a takeoff",
    );
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (!PROCESSING.has(run.status)) return { ok: true, status: run.status };
    const reason = `Cancelled by ${viewer.name ?? viewer.email ?? "an estimator"}. Saved pages are kept; Resume continues from them.`;
    const { jobFor, cancelJob } = await import("@/server/jobs/dbStore");
    const job = await jobFor("lighting", run.id);
    if (job && (job.status === "queued" || job.status === "running"))
      await cancelJob(job.id, reason);
    // Abort in-flight AI requests now (the step's heartbeat would also
    // notice the cancelled job and abort within a third of the lease).
    (await import("@/server/takeoff/readerRuntime")).abortTakeoffReads(run.id);
    // No live job (or it raced to a terminal state): stop the takeoff directly.
    const after = await loadRun(run.id);
    if (PROCESSING.has(after.status)) {
      const { db, S, eq } = await deps();
      await db
        .update(S.lightingTakeoffs)
        .set({
          status: "stopped",
          resumeStatus: after.status,
          error: reason,
          updatedAt: new Date(),
        })
        .where(eq(S.lightingTakeoffs.id, run.id));
    }
    return { ok: true, status: "stopped" };
  });

/** Per-page disposition for the Files view: what happened to every page. */
export type PageDisposition = {
  fileSha: string;
  page: number;
  sheet: string | null;
  kind: string | null;
  text: "read" | "no_text_layer" | "skipped";
  picture: string | null;
  devices: string | null;
};

export const listPageDispositions = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }): Promise<PageDisposition[]> => {
    await (await import("@/server/viewer")).requireViewer("view takeoffs");
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { loadPages } = await import("@/server/takeoff/lightingPackage");
    const pages = await loadPages(run.id);
    return pages
      .sort((a, b) => a.fileSha.localeCompare(b.fileSha) || a.page - b.page)
      .map((p) => {
        const task = (k: string) => p.aiTasks?.[k];
        const picture = p.vision
          ? "fixtures read"
          : p.visionError
            ? `failed: ${p.visionError}`
            : task("plan")?.status === "waiting"
              ? `waiting to retry (${task("plan")?.lastError ?? ""})`
              : !p.hasText && p.indexSource === "vision"
                ? "sheet identified by picture"
                : null;
        const tr = p.deviceTriage;
        const devices = p.deviceVisionError
          ? `failed: ${p.deviceVisionError}`
          : p.deviceVisionVersion && p.deviceVision
            ? `read (${p.deviceVision.length} device group(s))`
            : task("devices")?.status === "waiting"
              ? "waiting to retry"
              : tr
                ? `${tr.disposition}: ${tr.reason}`
                : null;
        return {
          fileSha: p.fileSha,
          page: p.page,
          sheet: p.sheet,
          kind: p.kind,
          text: p.hasText
            ? "read"
            : p.fileKind === "admin"
              ? "skipped"
              : "no_text_layer",
          picture,
          devices,
        };
      });
  });

export type LightingTakeoffView = {
  id: number;
  projectId: number;
  status: string;
  error: string | null;
  useVision: boolean;
  files: PackageFile[];
  settings: TakeoffSettings;
  result: LightingResult | null;
  /** Same numbers the export writes (null when there is no bid result). */
  estimate: EstimateSummary | null;
  /**
   * Pricing enrichment failed (Price Book, vendor quotes, line edits or the
   * workbook calculation). The saved quantities above are still returned.
   */
  estimateError: { kind: "pricing" | "workbook"; message: string } | null;
  decisions: TakeoffDecision[];
  pagesRead: number;
  /** Read by an older version of the reader — "Re-read drawings" fixes it. */
  outdated: boolean;
  createdAt: string;
  /** Stage a stopped takeoff resumes from. */
  resumeStatus: string | null;
  progress: import("@/server/takeoff/lightingPackage").ReadingProgress | null;
  /** Run-level AI budget of the current pass. */
  aiBudget: import("@/server/takeoff/aiBudget").AiBudgetState;
};

export const getLightingTakeoff = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }): Promise<LightingTakeoffView> => {
    await (await import("@/server/viewer")).requireViewer("view takeoffs");
    let run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq, count } = await deps();
    // A stopped / failed reading without a saved result opens as a draft
    // built from the pages already read (no AI, no re-upload).
    if (
      !run.result &&
      (run.status === "stopped" || run.status === "failed") &&
      (await (
        await import("@/server/takeoff/lightingPackage")
      ).saveDraftSafely(run.id, run.error ?? "reading did not finish"))
    )
      run = await loadRun(run.id);
    const [{ n }] = await db
      .select({ n: count() })
      .from(S.lightingTakeoffPages)
      .where(eq(S.lightingTakeoffPages.takeoffId, run.id));
    const { PAGE_ANALYSIS_VERSION } = await import(
      "@/lib/takeoff/lighting/pageAnalysis"
    );
    const { adaptSettings } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const [sample] = await db
      .select({ record: S.lightingTakeoffPages.record })
      .from(S.lightingTakeoffPages)
      .where(eq(S.lightingTakeoffPages.takeoffId, run.id))
      .limit(1);
    const outdated =
      !!sample &&
      (JSON.parse(sample.record) as { version?: number }).version !==
        PAGE_ANALYSIS_VERSION;
    return {
      outdated,
      id: run.id,
      projectId: run.projectId,
      status: run.status,
      error: run.error,
      useVision: run.useVision,
      files: JSON.parse(run.files),
      settings: adaptSettings(JSON.parse(run.settings || "{}")),
      result: run.result ? JSON.parse(run.result) : null,
      ...(await estimateFor(run)),
      decisions: JSON.parse(run.decisions || "[]"),
      pagesRead: Number(n),
      createdAt: run.createdAt.toISOString(),
      resumeStatus: run.resumeStatus ?? null,
      progress: run.progress ? JSON.parse(run.progress) : null,
      aiBudget: (await import("@/server/takeoff/aiBudget")).budgetState(run),
    };
  });

/**
 * Pricing is enrichment: a failure here never hides the saved takeoff. The
 * error is classified (pricing inputs vs. workbook calculation) and logged.
 */
async function estimateFor(run: {
  id?: number;
  projectId: number;
  result: string | null;
  settings: string;
}): Promise<{
  estimate: EstimateSummary | null;
  estimateError: LightingTakeoffView["estimateError"];
}> {
  if (!run.result) return { estimate: null, estimateError: null };
  const est = await import("@/server/estimating");
  let prep: Awaited<ReturnType<typeof est.preparedForRun>>;
  try {
    prep = await est.preparedForRun(run, { tolerant: true });
  } catch (e) {
    console.error(`[takeoff ${run.id}] pricing enrichment failed`, e);
    return {
      estimate: null,
      estimateError: {
        kind: "pricing",
        message: `Pricing could not be loaded (Price Book, vendor quotes or workbook edits): ${e instanceof Error ? e.message : String(e)}. Quantities are shown unpriced.`,
      },
    };
  }
  if (!prep) return { estimate: null, estimateError: null };
  try {
    const estimate = await est.summaryFor(prep);
    return {
      estimate,
      estimateError: prep.enrichmentErrors.length
        ? {
            kind: "pricing",
            message: `Some pricing inputs could not be loaded and are left out — ${prep.enrichmentErrors.join("; ")}. Saved quantities are unaffected; totals are incomplete until this is fixed.`,
          }
        : null,
    };
  } catch (e) {
    console.error(`[takeoff ${run.id}] workbook calculation failed`, e);
    return {
      estimate: null,
      estimateError: {
        kind: "workbook",
        message: `The estimate workbook could not be calculated: ${e instanceof Error ? e.message : String(e)}. Quantities are shown unpriced.`,
      },
    };
  }
}

export const updateLightingSettings = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { projectId: number; takeoffId: number; patch: SettingsPatch }) =>
      input,
  )
  .handler(async ({ data }) => {
    const viewer = await (await import("@/server/viewer")).requireViewer(
      "change a takeoff",
    );
    const actor = viewer.name ?? viewer.email ?? null;
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { adaptSettings, applySettingsPatch } = await import(
      "@/lib/takeoff/est/settingsContract"
    );
    const settings = applySettingsPatch(
      adaptSettings(JSON.parse(run.settings || "{}")),
      data.patch,
      actor,
    );
    const { db, S, eq } = await deps();
    await db
      .update(S.lightingTakeoffs)
      .set({ settings: JSON.stringify(settings), updatedAt: new Date() })
      .where(eq(S.lightingTakeoffs.id, run.id));
    return settings;
  });

async function candidateVersions(
  takeoffId: number,
  copies: { fileSha: string; page: number }[],
) {
  const { db, S, eq } = await deps();
  const stored = await db
    .select({ record: S.lightingTakeoffPages.record })
    .from(S.lightingTakeoffPages)
    .where(eq(S.lightingTakeoffPages.takeoffId, takeoffId));
  const recs = stored.map(
    (r) =>
      JSON.parse(r.record) as {
        fileSha: string;
        page: number;
        version?: number;
      },
  );
  return copies.map((c) => ({
    fileSha: c.fileSha,
    page: c.page,
    version:
      recs.find((r) => r.fileSha === c.fileSha && r.page === c.page)?.version ??
      null,
  }));
}

/**
 * Persists the estimator's choice of the valid copy of a duplicated sheet
 * and rebuilds the result from stored pages (no re-reading).
 */
export const decideSheetIssue = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      issueKey: string;
      fileSha: string;
      page: number;
      reason: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const viewer = await (await import("@/server/viewer")).requireViewer(
      "change a takeoff",
    );
    const actor = viewer.name ?? viewer.email ?? null;
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const reason = String(data.reason ?? "")
      .trim()
      .slice(0, 500);
    if (!reason) throw new Error("Give a reason for choosing this issue.");
    const result = run.result
      ? (JSON.parse(run.result) as LightingResult)
      : null;
    const copies = (result?.sheets ?? []).filter(
      (s) => s.issueKey === data.issueKey && s.status === "unresolved",
    );
    const pick = copies.find(
      (s) => s.fileSha === data.fileSha && s.page === data.page,
    );
    if (!pick?.candidateSet)
      throw new Error("That copy is not one of the unresolved duplicates.");
    const decisions = JSON.parse(run.decisions || "[]") as TakeoffDecision[];
    decisions.push({
      id: `d${Date.now()}`,
      kind: "select_sheet_issue",
      subject: data.issueKey,
      choice: { fileSha: data.fileSha, page: data.page },
      candidateSet: pick.candidateSet,
      building: pick.building ?? null,
      sheet: pick.sheet,
      rejected: copies
        .filter((c) => c !== pick)
        .map((c) => ({ fileSha: c.fileSha, page: c.page })),
      candidates: await candidateVersions(run.id, copies),
      reason,
      actor,
      at: new Date().toISOString(),
    });
    const { db, S, eq } = await deps();
    await db
      .update(S.lightingTakeoffs)
      .set({ decisions: JSON.stringify(decisions), updatedAt: new Date() })
      .where(eq(S.lightingTakeoffs.id, run.id));
    const { buildAndStoreResult } = await import(
      "@/server/takeoff/lightingPackage"
    );
    await buildAndStoreResult(run.id);
    return { ok: true };
  });

const unitRect = (r: { x: number; y: number; w: number; h: number }) =>
  [r.x, r.y, r.w, r.h].every((v) => Number.isFinite(v)) &&
  r.x >= 0 &&
  r.y >= 0 &&
  r.w > 0 &&
  r.h > 0 &&
  r.x + r.w <= 1.0001 &&
  r.y + r.h <= 1.0001;

/**
 * Saves an explicit view link (enlarged view rectangle ↔ main-plan area
 * rectangle, normalised page coordinates) so enlarged instances are matched
 * one by one, then rebuilds from stored pages.
 */
type ViewLinkInput = {
  enlarged: { fileSha: string; page: number };
  main: { fileSha: string; page: number };
  enlargedRect: { x: number; y: number; w: number; h: number };
  mainRect: { x: number; y: number; w: number; h: number };
  reason: string;
};
function validateViewLink<T extends ViewLinkInput>(input: T): T {
  const ref = (r: { fileSha: string; page: number } | undefined) =>
    !!r &&
    typeof r.fileSha === "string" &&
    /^[0-9a-f]{8,128}$/i.test(r.fileSha) &&
    Number.isInteger(r.page) &&
    r.page >= 1;
  if (!ref(input.enlarged) || !ref(input.main))
    throw new Error("Choose both the enlarged view and the main plan.");
  if (!unitRect(input.enlargedRect) || !unitRect(input.mainRect))
    throw new Error(
      "Rectangles must lie inside the page: x, y ≥ 0, width/height > 0, x+width ≤ 1, y+height ≤ 1.",
    );
  if (!input.reason?.trim()) throw new Error("Give a reason for the link.");
  return input;
}

export const linkEnlargedView = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      /** Exact source pages (file content hash + physical page). */
      enlarged: { fileSha: string; page: number };
      main: { fileSha: string; page: number };
      enlargedRect: { x: number; y: number; w: number; h: number };
      mainRect: { x: number; y: number; w: number; h: number };
      reason: string;
    }) => validateViewLink(input),
  )
  .handler(async ({ data }) => {
    validateViewLink(data); // authoritative, also when called directly
    const viewer = await (await import("@/server/viewer")).requireViewer(
      "change a takeoff",
    );
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const result = run.result
      ? (JSON.parse(run.result) as LightingResult)
      : null;
    const at = (r: { fileSha: string; page: number }) =>
      result?.sheets.find(
        (s) =>
          s.fileSha === r.fileSha &&
          s.page === r.page &&
          s.status === "current",
      );
    const enl = at(data.enlarged);
    const main = at(data.main);
    if (!enl || !main)
      throw new Error("Both pages must be current sheets of this takeoff.");
    if (enl.fileSha === main.fileSha && enl.page === main.page)
      throw new Error("The enlarged view and the main plan must differ.");
    if (enl.kind !== "enlarged_plan")
      throw new Error(`${enl.sheet} is not an enlarged plan.`);
    // Buildings must be established and equal. Two unknown (null) buildings
    // are only "the same" when the package names no buildings at all.
    const anyBuilding = (result?.sheets ?? []).some((s) => !!s.building);
    if (anyBuilding && (!enl.building || !main.building))
      throw new Error(
        "The building of one of these sheets is not established; a link cannot be confirmed.",
      );
    if ((enl.building ?? null) !== (main.building ?? null))
      throw new Error("A view link cannot cross buildings.");
    const versions = await candidateVersions(run.id, [enl, main]);
    const ver = (s: { fileSha: string; page: number }) =>
      versions.find((v) => v.fileSha === s.fileSha && v.page === s.page)
        ?.version ?? null;
    const { VIEW_LINK_VERSION } = await import(
      "@/lib/takeoff/evidence/observations"
    );
    // Earlier decisions stay for audit; the latest per enlarged sheet applies.
    const decisions = JSON.parse(run.decisions || "[]") as TakeoffDecision[];
    decisions.push({
      id: `v${Date.now()}`,
      kind: "link_view",
      subject: enl.sheet,
      choice: { fileSha: enl.fileSha, page: enl.page },
      candidateSet: "",
      building: enl.building ?? null,
      sheet: enl.sheet,
      link: {
        enlargedSheet: enl.sheet,
        mainSheet: main.sheet,
        enlargedRect: data.enlargedRect,
        mainRect: data.mainRect,
        enlargedSource: {
          fileSha: enl.fileSha,
          page: enl.page,
          building: enl.building ?? null,
          sheet: enl.sheet,
          version: ver(enl),
        },
        mainSource: {
          fileSha: main.fileSha,
          page: main.page,
          building: main.building ?? null,
          sheet: main.sheet,
          version: ver(main),
        },
        geometryVersion: VIEW_LINK_VERSION,
      },
      reason: data.reason.trim().slice(0, 500),
      actor: viewer.name ?? viewer.email ?? null,
      at: new Date().toISOString(),
    });
    const { db, S, eq } = await deps();
    await db
      .update(S.lightingTakeoffs)
      .set({ decisions: JSON.stringify(decisions), updatedAt: new Date() })
      .where(eq(S.lightingTakeoffs.id, run.id));
    const { buildAndStoreResult } = await import(
      "@/server/takeoff/lightingPackage"
    );
    const rebuilt = await buildAndStoreResult(run.id);
    return {
      ok: true,
      observations: (rebuilt.observations ?? []).filter(
        (o) => o.sheet === enl.sheet,
      ),
    };
  });

/** Rebuilds the result from the stored page records (no re-reading). */
export const rebuildLightingTakeoff = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    await (await import("@/server/viewer")).requireViewer("rebuild a takeoff");
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq } = await deps();
    const files = JSON.parse(run.files) as PackageFile[];
    // Pages read by an older version of the reader are read again so the
    // latest fixes (sheet numbers, schedules, markers) apply.
    const { PAGE_ANALYSIS_VERSION } = await import(
      "@/lib/takeoff/lighting/pageAnalysis"
    );
    const stored = await db
      .select({ record: S.lightingTakeoffPages.record })
      .from(S.lightingTakeoffPages)
      .where(eq(S.lightingTakeoffPages.takeoffId, run.id));
    const stale = stored.some(
      (r) =>
        (JSON.parse(r.record) as { version?: number }).version !==
        PAGE_ANALYSIS_VERSION,
    );
    if (stale) {
      await db
        .delete(S.lightingTakeoffPages)
        .where(eq(S.lightingTakeoffPages.takeoffId, run.id));
      for (const f of files) {
        f.kind = null;
        f.reason = null;
        f.pagesDone = 0;
      }
      await db
        .update(S.lightingTakeoffs)
        .set({ files: JSON.stringify(files), result: null })
        .where(eq(S.lightingTakeoffs.id, run.id));
    }
    const reading = files.some(
      (f) =>
        f.kind === null || (f.pageCount !== null && f.pagesDone < f.pageCount),
    );
    // Failed/blocked picture reads become eligible again (successful reads
    // are kept), and the picture stage is revisited — not skipped.
    const { resetFailedVision } = await import(
      "@/server/takeoff/lightingPackage"
    );
    const retried = stale ? 0 : await resetFailedVision(run.id);
    // Explicit Resume / Continue: a new bounded AI pass (attempts + time).
    await (await import("@/server/takeoff/aiBudget")).continueAiBudget(run.id);
    await db
      .update(S.lightingTakeoffs)
      .set({
        status: reading ? "extracting" : run.useVision ? "vision" : "trades",
        error: null,
        resumeStatus: null,
        updatedAt: new Date(),
      })
      .where(eq(S.lightingTakeoffs.id, run.id));
    // Explicit resume: continue from the stored checkpoints.
    await acceptLightingJob(run.id, run.projectId, true);
    return { ok: true, reread: stale, retried };
  });

/**
 * Updates fixture counts after a counting-rule change: rebuilds from the
 * stored native text (reading only missing PDF text layers). Never calls the
 * picture reader, never resets the AI budget, never needs a new upload.
 */
export const refreshLightingCounts = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    await (await import("@/server/viewer")).requireViewer("rebuild a takeoff");
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (PROCESSING.has(run.status))
      throw new Error(
        "The drawings are still being read; update counts when reading finishes.",
      );
    const { refreshNativeCounts } = await import(
      "@/server/takeoff/lightingPackage"
    );
    return refreshNativeCounts(run.id);
  });

/**
 * Reprice: rebuilds the stored result from the saved quantities with the
 * CURRENT Price Book selection, company rates and settings. Never re-reads a
 * PDF or calls the picture reader.
 */
export const repriceLightingTakeoff = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    await (await import("@/server/viewer")).requireViewer("reprice a takeoff");
    const run = await loadRun(data.takeoffId);
    if (run.projectId !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (run.status !== "ready")
      throw new Error(
        run.status === "stopped"
          ? "Reading stopped before the estimate was built; Resume first."
          : "The drawings are still being read; reprice when reading finishes.",
      );
    const { buildAndStoreResult } = await import(
      "@/server/takeoff/lightingPackage"
    );
    const r = await buildAndStoreResult(run.id);
    const lines = r.bid?.lines ?? [];
    return {
      ok: true,
      lines: lines.length,
      priced: lines.filter(
        (l) => l.materialRate !== null || l.laborHours !== null,
      ).length,
    };
  });
