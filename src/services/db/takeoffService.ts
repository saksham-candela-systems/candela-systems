/**
 * Drawing takeoff — server functions.
 *
 * Access: the app has one access level (signed-in workspace member), so every
 * function calls `requireViewer`. On top of that each call checks that the
 * run, rows, files and exports it touches belong to the SAME project, so an
 * id from one project can't be used to read or change another's takeoff.
 */
import { createServerFn } from "@tanstack/react-start";
import type { TakeoffAdjustment } from "@/lib/takeoff/estimate";
import type { FeederCalc } from "@/lib/takeoff/quantities";
import type { TemplateImport } from "@/lib/takeoff/templateImport";
import type { Discipline } from "@/lib/takeoff/types";

const MAX_TEMPLATE_BYTES = 15 * 1024 * 1024;

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

/**
 * Scope ids: a positive id is a project; a negative id is an unfinished
 * new-project draft (`-draftId`), so a drawing can be read before the project
 * exists. Every check below compares scopes, so a draft's read is only
 * reachable from that draft and a project's only from that project.
 */
export function runScope(run: {
  projectId: number | null;
  draftId: number | null;
}): number {
  if (run.projectId) return run.projectId;
  if (run.draftId) return -run.draftId;
  return 0;
}

function fileScope(
  S: typeof import("@/server/db/schema"),
  eq: typeof import("drizzle-orm").eq,
  scope: number,
) {
  return scope > 0 ? eq(S.files.projectId, scope) : eq(S.files.draftId, -scope);
}

async function loadRun(runId: number) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.takeoffRuns)
    .where(eq(S.takeoffRuns.id, runId));
  if (!run) throw new Error("That takeoff no longer exists.");
  return run;
}

async function bumpRevision(runId: number) {
  const { db, S, eq, sql } = await deps();
  await db
    .update(S.takeoffRuns)
    .set({
      revision: sql`${S.takeoffRuns.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(S.takeoffRuns.id, runId));
}

async function loadRow(runId: number, rowId: string) {
  const { db, S, and, eq } = await deps();
  const [row] = await db
    .select()
    .from(S.takeoffRows)
    .where(and(eq(S.takeoffRows.id, rowId), eq(S.takeoffRows.runId, runId)));
  if (!row) throw new Error("That estimate row is not part of this takeoff.");
  return row;
}

async function record(
  runId: number,
  rowId: string,
  action: string,
  field: string | null,
  oldValue: unknown,
  newValue: unknown,
  userName: string | null,
) {
  const { db, S } = await deps();
  await db.insert(S.takeoffCorrections).values({
    runId,
    rowId,
    action,
    field,
    oldValue: oldValue === undefined ? null : JSON.stringify(oldValue),
    newValue: newValue === undefined ? null : JSON.stringify(newValue),
    userName,
  });
}

// ─── Documents ──────────────────────────────────────────────────────────────

export type TakeoffFilePurpose =
  | "drawing"
  | "estimate_template"
  | "rate_source"
  | "specification";

export const setFilePurpose = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      fileId: number;
      projectId: number;
      purpose: TakeoffFilePurpose | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("label a document");
    const allowed = [
      "drawing",
      "estimate_template",
      "rate_source",
      "specification",
      null,
    ];
    if (!allowed.includes(data.purpose))
      throw new Error("Unknown document purpose.");
    const { db, S, and, eq } = await deps();
    const rows = await db
      .update(S.files)
      .set({ purpose: data.purpose })
      .where(and(eq(S.files.id, data.fileId), fileScope(S, eq, data.projectId)))
      .returning({ id: S.files.id });
    if (!rows.length)
      throw new Error("That document is not attached to this project.");
    return { ok: true };
  });

// ─── Runs ───────────────────────────────────────────────────────────────────

export const listTakeoffRuns = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view drawing takeoffs");
    const { db, S, desc, eq } = await deps();
    return db
      .select({
        id: S.takeoffRuns.id,
        status: S.takeoffRuns.status,
        disciplines: S.takeoffRuns.disciplines,
        createdAt: S.takeoffRuns.createdAt,
        createdBy: S.takeoffRuns.createdBy,
        baseRunId: S.takeoffRuns.baseRunId,
        appliedAt: S.takeoffRuns.appliedAt,
      })
      .from(S.takeoffRuns)
      .where(eq(S.takeoffRuns.projectId, projectId))
      .orderBy(desc(S.takeoffRuns.createdAt));
  });

export type CreateTakeoffInput = {
  documentRead?: boolean;
  projectId: number;
  drawingFileIds: number[];
  disciplines: Discipline[];
  templateFileId: number | null;
  rateSource: "template" | "catalogue" | "none";
  baseRunId: number | null;
  laborRate: number | null;
};

export const createTakeoffRun = createServerFn({ method: "POST" })
  .inputValidator((input: CreateTakeoffInput) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("start a drawing takeoff");
    const { getCurrentUser } = await import("@/server/currentUser");
    const user = await getCurrentUser();
    const { DISCIPLINES, TAKEOFF_PARSER_VERSION } = await import(
      "@/lib/takeoff/types"
    );
    const { db, S, and, eq, inArray } = await deps();

    if (data.projectId > 0) {
      const [project] = await db
        .select({ id: S.projects.id })
        .from(S.projects)
        .where(eq(S.projects.id, data.projectId));
      if (!project) throw new Error("That project no longer exists.");
    } else {
      const [draft] = await db
        .select({ id: S.projectDrafts.id })
        .from(S.projectDrafts)
        .where(eq(S.projectDrafts.id, -data.projectId));
      if (!draft) throw new Error("That draft no longer exists.");
    }
    const fileIds = [...new Set(data.drawingFileIds)].filter((n) =>
      Number.isInteger(n),
    );
    if (fileIds.length === 0)
      throw new Error("Choose at least one drawing PDF.");
    if (fileIds.length > 10)
      throw new Error("Choose at most 10 drawing files per takeoff.");
    const disciplines = data.disciplines.filter((d) =>
      (DISCIPLINES as readonly string[]).includes(d),
    );
    if (!disciplines.length) throw new Error("Choose at least one discipline.");

    const files = await db
      .select()
      .from(S.files)
      .where(
        and(inArray(S.files.id, fileIds), fileScope(S, eq, data.projectId)),
      );
    if (files.length !== fileIds.length)
      throw new Error("Every drawing must be attached to this project.");
    for (const f of files) {
      if (!f.filename.toLowerCase().endsWith(".pdf"))
        throw new Error(`“${f.filename}” is not a PDF.`);
      if (!f.s3Key)
        throw new Error(
          `“${f.filename}” has no stored content — re-attach it first.`,
        );
    }
    let templateSummary: TemplateImport | null = null;
    if (data.templateFileId !== null) {
      const [t] = await db
        .select()
        .from(S.files)
        .where(
          and(
            eq(S.files.id, data.templateFileId),
            fileScope(S, eq, data.projectId),
          ),
        );
      if (!t)
        throw new Error(
          "The estimate template must be attached to this project.",
        );
      templateSummary = (await parseTemplateFile(t.id)).summary;
    }
    if (data.rateSource === "template" && !templateSummary) {
      throw new Error(
        "Choose a template workbook to use it as the rate source.",
      );
    }
    if (data.baseRunId !== null) {
      const base = await loadRun(data.baseRunId);
      if (runScope(base) !== data.projectId)
        throw new Error("The previous takeoff belongs to another project.");
    }
    if (data.laborRate !== null && !(data.laborRate >= 0))
      throw new Error("Labour rate must be a positive number.");

    const { promptFingerprint } = await import("@/server/takeoff/ai");
    const fp = await promptFingerprint("takeoff_plan");
    const laborRate =
      data.laborRate ?? templateSummary?.laborRate?.value ?? null;
    const adjustments: TakeoffAdjustment[] = (
      templateSummary?.markups ?? []
    ).map((m) => ({
      id: m.id,
      label: m.label,
      pct: m.pct,
      basis: m.basis,
      source: m.warning ? `${m.source} — ${m.warning}` : m.source,
    }));

    const documentReadKey = data.documentRead
      ? `${data.projectId}:${fileIds
          .slice()
          .sort((a, b) => a - b)
          .join(",")}:${data.baseRunId ?? "first"}`
      : null;
    const inserted = await db
      .insert(S.takeoffRuns)
      .values({
        documentReadKey,
        projectId: data.projectId > 0 ? data.projectId : null,
        draftId: data.projectId < 0 ? -data.projectId : null,
        baseRunId: data.baseRunId,
        disciplines: JSON.stringify(disciplines),
        drawingFileIds: JSON.stringify(fileIds),
        templateFileId: data.templateFileId,
        rateSource: data.rateSource,
        templateSummary: templateSummary
          ? JSON.stringify(templateSummary)
          : null,
        parserVersion: TAKEOFF_PARSER_VERSION,
        model: fp.model,
        laborRate,
        adjustments: JSON.stringify(adjustments),
        ownerKey: user.ownerKey,
        createdBy: viewer.name ?? viewer.email ?? null,
      })
      .onConflictDoNothing()
      .returning();
    const run =
      inserted[0] ??
      (documentReadKey
        ? (
            await db
              .select()
              .from(S.takeoffRuns)
              .where(eq(S.takeoffRuns.documentReadKey, documentReadKey))
          )[0]
        : undefined);
    if (!run) throw new Error("Could not start this drawing read.");
    if (!inserted.length) return { runId: run.id };

    if (templateSummary && data.rateSource === "template") {
      const [t] = await db
        .select()
        .from(S.files)
        .where(eq(S.files.id, data.templateFileId as number));
      const label = `${t.filename} (uploaded ${t.uploadedAt.toISOString().slice(0, 10)})`;
      const values = templateSummary.rates.map((r) => ({
        runId: run.id,
        tab: r.tab,
        sourceRow: r.sourceRow,
        csi: r.csi,
        dwg: r.dwg,
        description: r.description,
        unit: r.unit,
        materialRate: r.materialRate,
        laborHours: r.laborHours,
        referenceQty: r.referenceQty,
        isPlaceholder: r.isPlaceholder,
        sourceLabel: `${label} ${r.sheetName}`,
      }));
      for (let i = 0; i < values.length; i += 500)
        await db.insert(S.takeoffRates).values(values.slice(i, i + 500));
    }
    for (const f of files) {
      if (!f.purpose)
        await db
          .update(S.files)
          .set({ purpose: "drawing" })
          .where(eq(S.files.id, f.id));
    }
    return { runId: run.id };
  });

async function parseTemplateFile(
  fileId: number,
): Promise<{ summary: TemplateImport }> {
  const { db, S, eq } = await deps();
  const [file] = await db.select().from(S.files).where(eq(S.files.id, fileId));
  if (!file?.s3Key) throw new Error("The template has no stored content.");
  const ext = file.filename.split(".").pop()?.toLowerCase();
  if (!["xlsx", "xls", "ods"].includes(ext ?? ""))
    throw new Error("The template must be an .xlsx, .xls or .ods workbook.");
  const { downloadFile } = await import("@/server/s3/client");
  const raw = await downloadFile(file.s3Key);
  if (!raw) throw new Error("The template is empty in storage.");
  if (raw.byteLength > MAX_TEMPLATE_BYTES)
    throw new Error("The template is larger than 15 MB.");
  const XLSX = await import("xlsx");
  const wb = XLSX.read(Buffer.from(raw), {
    type: "buffer",
    cellFormula: true,
    cellNF: false,
    cellHTML: false,
  });
  const { gridsFromSheetJs, importTemplate } = await import(
    "@/lib/takeoff/templateImport"
  );
  const grids = gridsFromSheetJs(
    wb as unknown as {
      SheetNames: string[];
      Sheets: Record<string, Record<string, unknown>>;
    },
    XLSX.utils.decode_range,
    XLSX.utils.encode_cell,
  );
  return { summary: importTemplate(grids) };
}

export const previewTemplateImport = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; fileId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("preview an estimate template");
    const { db, S, and, eq } = await deps();
    const [f] = await db
      .select({ id: S.files.id })
      .from(S.files)
      .where(
        and(eq(S.files.id, data.fileId), fileScope(S, eq, data.projectId)),
      );
    if (!f) throw new Error("That template is not attached to this project.");
    return (await parseTemplateFile(data.fileId)).summary;
  });

export const getTakeoffWorkspace = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view a drawing takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, asc, desc, eq, inArray } = await deps();
    const fileIds = JSON.parse(run.drawingFileIds) as number[];
    const [
      sheets,
      rows,
      detections,
      issues,
      symbols,
      exports,
      corrections,
      files,
    ] = await Promise.all([
      db
        .select()
        .from(S.takeoffSheets)
        .where(eq(S.takeoffSheets.runId, run.id))
        .orderBy(asc(S.takeoffSheets.fileId), asc(S.takeoffSheets.pageNumber)),
      db
        .select()
        .from(S.takeoffRows)
        .where(eq(S.takeoffRows.runId, run.id))
        .orderBy(asc(S.takeoffRows.tab), asc(S.takeoffRows.sortOrder)),
      db
        .select()
        .from(S.takeoffDetections)
        .where(eq(S.takeoffDetections.runId, run.id)),
      db
        .select()
        .from(S.takeoffIssues)
        .where(eq(S.takeoffIssues.runId, run.id)),
      db
        .select()
        .from(S.takeoffSymbols)
        .where(eq(S.takeoffSymbols.runId, run.id)),
      db
        .select()
        .from(S.takeoffExports)
        .where(eq(S.takeoffExports.runId, run.id))
        .orderBy(desc(S.takeoffExports.version)),
      db
        .select()
        .from(S.takeoffCorrections)
        .where(eq(S.takeoffCorrections.runId, run.id))
        .orderBy(desc(S.takeoffCorrections.createdAt)),
      fileIds.length
        ? db
            .select({ id: S.files.id, filename: S.files.filename })
            .from(S.files)
            .where(inArray(S.files.id, fileIds))
        : Promise.resolve([]),
    ]);
    const { aiKeyPresent, allStageConfigs } = await import(
      "@/server/takeoff/ai"
    );
    const aiStages = await allStageConfigs();
    const [project] = await db
      .select({ sheetRevision: S.projects.sheetRevision })
      .from(S.projects)
      .where(eq(S.projects.id, data.projectId));
    const { resolveSheetCopies } = await import("@/lib/takeoff/quantities");
    const sheetIssueGroups = resolveSheetCopies(
      await sheetCopyInfos(run.id),
      JSON.parse(run.decisions || "[]"),
    ).groups;
    return {
      sheetIssueGroups,
      sheetRevision: project?.sheetRevision ?? 0,
      run: { ...run, legendResult: undefined },
      // Stage checkpoints are large; the client needs only the derived data.
      sheets: sheets.map(({ legendResult, planResult, ...s }) => ({
        ...s,
        hasLegend: Boolean(legendResult),
        hasPlan: Boolean(planResult),
      })),
      rows,
      detections,
      issues,
      symbols,
      exports,
      corrections: corrections.slice(0, 200),
      files,
      /** Key presence only — readiness comes from `testTakeoffAi`. */
      aiKeyPresent: aiKeyPresent(),
      aiStages: aiStages.map((s) => ({
        key: s.key,
        label: s.label,
        model: s.model,
        source: s.source,
        retiredReplacement: s.retiredReplacement,
      })),
    };
  });

/**
 * "Test AI connection": validates every takeoff stage's effective model with
 * the Models API and a tiny PDF request. Returns safe fields only — model,
 * category, message, request id. Never the key.
 */
export const testTakeoffAi = createServerFn({ method: "POST" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("test the drawing-takeoff AI connection");
    const { checkTakeoffAi } = await import("@/server/takeoff/ai");
    return checkTakeoffAi({ force: true });
  },
);

/**
 * Targeted model correction: for each takeoff stage whose effective model is
 * a KNOWN-retired model, switch only the model to its verified replacement.
 * Saved prompt text and token limits are preserved; any other model choice is
 * left alone. Default-sourced stages already follow the code default.
 */
export const updateRetiredTakeoffModels = createServerFn({
  method: "POST",
}).handler(async () => {
  const { requireViewer } = await import("@/server/viewer");
  const viewer = await requireViewer("update the drawing-takeoff AI model");
  const { allStageConfigs, invalidateAiCheck } = await import(
    "@/server/takeoff/ai"
  );
  const { db, S, and, eq } = await deps();
  const changes: { key: string; from: string; to: string }[] = [];
  for (const st of await allStageConfigs()) {
    if (!st.retiredReplacement || st.source !== "saved_override") continue;
    await db
      .update(S.promptConfigs)
      .set({ model: st.retiredReplacement, updatedAt: new Date() })
      .where(
        and(
          eq(S.promptConfigs.key, st.key),
          eq(S.promptConfigs.model, st.model),
        ),
      );
    changes.push({ key: st.key, from: st.model, to: st.retiredReplacement });
  }
  if (changes.length)
    console.info(
      `[takeoff] retired-model update by ${viewer.email ?? viewer.name ?? "unknown"}: ${changes
        .map((c) => `${c.key} ${c.from} → ${c.to}`)
        .join("; ")}`,
    );
  invalidateAiCheck();
  return { changes };
});

export const advanceTakeoffRun = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("process a drawing takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    // Processing runs in the server's background worker; this call only
    // accepts/resumes the job and reports progress. Closing the tab does not
    // stop it.
    const TERMINAL = ["ready", "partial", "failed", "blocked", "cancelled"];
    if (TERMINAL.includes(run.status))
      return { status: run.status, did: "Nothing to do.", done: true };
    const { enqueueJob } = await import("@/server/jobs/dbStore");
    const { wakeWorker } = await import("@/server/jobs/worker");
    const job = await enqueueJob({
      kind: "general",
      targetId: run.id,
      projectId: data.projectId > 0 ? data.projectId : null,
      idempotencyKey: `general:${run.id}`,
      createdBy: null,
      // The run's own status (above) decides when to resume; a job that
      // failed/blocked is resumed only via retryTakeoff.
      resume: false,
    });
    wakeWorker();
    return {
      status: run.status,
      did:
        job.status === "blocked" || job.status === "failed"
          ? (job.lastError ?? "Background processing stopped.")
          : (job.lastMessage ?? "Processing in the background."),
      done: false,
      busy: false,
      waitMs: 3000,
    };
  });

export const cancelTakeoffRun = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("cancel a drawing takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq } = await deps();
    await db
      .update(S.takeoffRuns)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(eq(S.takeoffRuns.id, run.id));
    return { ok: true };
  });

/**
 * Retry failed sheets (one, or all) and resume. Finished sheets are not
 * re-read; reviewed rows are preserved by the rebuild (see `upsertRows`).
 */
export const retryTakeoff = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { projectId: number; runId: number; sheetId: number | null }) =>
      input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("retry a drawing takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    // Revalidate BEFORE resetting anything: retrying a retired model or a
    // rejected key would only re-send the drawings for the same answer.
    const { TAKEOFF_LOCK_MS } = await import("@/lib/takeoff/aiErrors");
    if (
      run.heartbeatAt &&
      Date.now() - run.heartbeatAt.getTime() < TAKEOFF_LOCK_MS
    )
      throw new Error(
        "A drawing is still being processed. Wait for it to finish before retrying.",
      );
    const { checkTakeoffAi } = await import("@/server/takeoff/ai");
    const check = await checkTakeoffAi({ force: true });
    if (!check.ok) {
      throw new Error(
        `${check.error?.message ?? "AI connection check failed."} Nothing was reset — test the connection before resuming.`,
      );
    }
    const { db, S, and, eq, or } = await deps();
    const scope =
      data.sheetId === null
        ? eq(S.takeoffSheets.runId, run.id)
        : and(
            eq(S.takeoffSheets.runId, run.id),
            eq(S.takeoffSheets.id, data.sheetId),
          );
    const sheets = await db
      .select()
      .from(S.takeoffSheets)
      .where(
        and(
          scope,
          or(
            eq(S.takeoffSheets.indexStatus, "failed"),
            eq(S.takeoffSheets.legendStatus, "failed"),
            eq(S.takeoffSheets.legendStatus, "blocked"),
            eq(S.takeoffSheets.planStatus, "failed"),
            eq(S.takeoffSheets.planStatus, "blocked"),
            eq(S.takeoffSheets.planStatus, "done"),
          ),
        ),
      );
    let n = 0;
    const { pushDiagnostic } = await import("@/server/takeoff/pipeline");
    const { parseErrorInfo, classifyProviderError } = await import(
      "@/lib/takeoff/aiErrors"
    );
    let diagnostics = run.diagnostics;
    for (const s of sheets) {
      const patch: Partial<typeof s> = {
        attempts: 0,
        error: null,
        errorDetail: null,
      };
      if (s.indexStatus === "failed")
        Object.assign(patch, {
          indexStatus: "pending",
          legendStatus: "pending",
          planStatus: "pending",
        });
      if (s.legendStatus === "failed" || s.legendStatus === "blocked")
        patch.legendStatus = "pending";
      if (s.planStatus === "blocked") patch.planStatus = "pending";
      // A plan that was read but reported unreadable regions can be re-read.
      if (
        s.planStatus === "failed" ||
        (s.planStatus === "done" && s.error && data.sheetId !== null)
      ) {
        patch.planStatus = "pending";
        // Keep the previous checkpoint until a replacement succeeds. A retry
        // that fails must not erase an earlier partial read or its evidence.
      }
      if (Object.keys(patch).length > 3) {
        if (s.error)
          diagnostics = pushDiagnostic(
            diagnostics,
            parseErrorInfo(s.errorDetail) ??
              classifyProviderError(
                {
                  message: s.error,
                  status: s.error.includes("404") ? 404 : undefined,
                },
                {
                  model: run.model,
                  stage:
                    s.indexStatus === "failed"
                      ? "takeoff_index"
                      : "takeoff_plan",
                  attempts: s.attempts,
                },
              ),
          );
        await db
          .update(S.takeoffSheets)
          .set(patch)
          .where(eq(S.takeoffSheets.id, s.id));
        n++;
      }
    }
    // Clear the current error; the history stays in `diagnostics`.
    await db
      .update(S.takeoffRuns)
      .set({
        status: "queued",
        error: null,
        errorDetail: null,
        diagnostics,
        heartbeatAt: null,
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRuns.id, run.id));
    // Explicit resume of the background job from its checkpoints.
    const { enqueueJob } = await import("@/server/jobs/dbStore");
    const { wakeWorker } = await import("@/server/jobs/worker");
    await enqueueJob({
      kind: "general",
      targetId: run.id,
      projectId: data.projectId > 0 ? data.projectId : null,
      idempotencyKey: `general:${run.id}`,
      createdBy: null,
      resume: true,
    });
    wakeWorker();
    return { resetSheets: n };
  });

// ─── Review ─────────────────────────────────────────────────────────────────

export type RowPatch = Partial<{
  fixtureType: string | null;
  itemKind: "fixture" | "equipment";
  manufacturer: string | null;
  model: string | null;
  description: string;
  unit: string;
  qty: number | null;
  qtyBasis: string;
  materialRate: number | null;
  laborHours: number | null;
  spec: string | null;
  csi: string | null;
  assumptions: string | null;
  details: string | null;
}>;

const UNITS = ["EA", "LF", "SF", "CY", "LS"];
const BASES = [
  "counted",
  "stated",
  "measured",
  "calculated",
  "assumed",
  "manual",
  "reference",
  "unknown",
];

function validatePatch(p: RowPatch) {
  const allowed = [
    "fixtureType",
    "itemKind",
    "manufacturer",
    "model",
    "description",
    "unit",
    "qty",
    "qtyBasis",
    "materialRate",
    "laborHours",
    "spec",
    "csi",
    "assumptions",
    "details",
  ];
  if (Object.keys(p).some((key) => !allowed.includes(key)))
    throw new Error("Unsupported review field.");
  if (
    p.itemKind !== undefined &&
    !["fixture", "equipment"].includes(p.itemKind)
  )
    throw new Error("Choose a lighting fixture or a generic item.");
  for (const k of ["qty", "materialRate", "laborHours"] as const) {
    const v = p[k];
    if (v !== undefined && v !== null && (!Number.isFinite(v) || v < 0))
      throw new Error(`${k} must be a non-negative number or blank (unknown).`);
  }
  if (p.unit !== undefined && !UNITS.includes(p.unit))
    throw new Error(`Unit must be one of ${UNITS.join(", ")}.`);
  if (p.qtyBasis !== undefined && !BASES.includes(p.qtyBasis))
    throw new Error("Unknown quantity basis.");
  if (p.description !== undefined && !p.description.trim())
    throw new Error("Description can't be blank.");
}

/** Sheet identity rows of a run, in the shape the copy resolver reads. */
async function sheetCopyInfos(runId: number) {
  const { db, S, eq } = await deps();
  const rows = await db
    .select({
      id: S.takeoffSheets.id,
      sheetKey: S.takeoffSheets.sheetKey,
      sheetLabel: S.takeoffSheets.sheetLabel,
      building: S.takeoffSheets.building,
      fileHash: S.takeoffSheets.fileHash,
      fileId: S.takeoffSheets.fileId,
      pageNumber: S.takeoffSheets.pageNumber,
      issueBlockText: S.takeoffSheets.issueBlockText,
      revision: S.takeoffSheets.revision,
      revisionDate: S.takeoffSheets.revisionDate,
      identityVersion: S.takeoffSheets.identityVersion,
      planResult: S.takeoffSheets.planResult,
    })
    .from(S.takeoffSheets)
    .where(eq(S.takeoffSheets.runId, runId));
  return rows
    .filter((x) => x.planResult)
    .map((x) => ({
      sheetId: x.id,
      sheetKey: x.sheetKey ?? `${x.fileId}:${x.pageNumber}`,
      sheetLabel: x.sheetLabel,
      building: x.building ?? null,
      fileHash: x.fileHash,
      page: x.pageNumber,
      issueBlockText: x.issueBlockText ?? null,
      revision: x.revision,
      revisionDate: x.revisionDate,
      identityVersion: x.identityVersion ?? null,
    }));
}

/**
 * Persists the estimator's choice of the valid copy of a repeated sheet in
 * the general takeoff, then rebuilds rows from the stored checkpoints (no
 * re-reading). Reviewed rows keep their edits; a changed quantity under an
 * edit is flagged as a correction conflict.
 */
export const decideTakeoffSheetIssue = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      issueKey: string;
      sheetId: number;
      reason: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("change a drawing takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (!["ready", "partial"].includes(run.status))
      throw new Error("Finish reading the drawings before choosing a copy.");
    const { makeIssueDecision, resolveSheetCopies } = await import(
      "@/lib/takeoff/quantities"
    );
    const sheets = await sheetCopyInfos(run.id);
    const decisions = JSON.parse(
      run.decisions || "[]",
    ) as import("@/lib/takeoff/quantities").IssueDecision[];
    const group = resolveSheetCopies(sheets, decisions).groups.find(
      (g) => g.issueKey === data.issueKey,
    );
    if (!group) throw new Error("That sheet has no repeated copies to choose.");
    const decision = makeIssueDecision({
      group,
      sheets,
      sheetId: data.sheetId,
      reason: String(data.reason ?? ""),
      actor: viewer.name ?? viewer.email ?? null,
      at: new Date(),
    });
    const { db, S, eq } = await deps();
    await db
      .update(S.takeoffRuns)
      .set({
        decisions: JSON.stringify([...decisions, decision]),
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRuns.id, run.id));
    const { buildRows } = await import("@/server/takeoff/pipeline");
    await buildRows(await loadRun(run.id));
    await bumpRevision(run.id);
    return { ok: true, decision };
  });

export const updateTakeoffRow = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      patch: RowPatch;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("edit a takeoff row");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    validatePatch(data.patch);
    const row = await loadRow(run.id, data.rowId);
    const patch: Record<string, unknown> = { ...data.patch };
    // A hand-typed quantity is a manual quantity unless the reviewer says otherwise.
    if (
      data.patch.qty !== undefined &&
      data.patch.qtyBasis === undefined &&
      data.patch.qty !== row.qty
    )
      patch.qtyBasis = data.patch.qty === null ? "unknown" : "manual";
    if (
      data.patch.materialRate !== undefined ||
      data.patch.laborHours !== undefined
    ) {
      patch.rateStatus = "manual";
      patch.rateSource = `Entered by ${viewer.name ?? viewer.email ?? "reviewer"}`;
    }
    for (const [k, v] of Object.entries(patch)) {
      const old = (row as Record<string, unknown>)[k];
      if (old !== v)
        await record(
          run.id,
          row.id,
          "edit",
          k,
          old,
          v,
          viewer.name ?? viewer.email ?? null,
        );
    }
    const { db, S, eq } = await deps();
    await db
      .update(S.takeoffRows)
      .set({
        ...patch,
        reviewStatus: row.reviewStatus === "rejected" ? "rejected" : "edited",
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRows.id, row.id));
    await bumpRevision(run.id);
    return { ok: true };
  });

export const reviewTakeoffRows = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowIds: string[];
      action: "accept" | "reject" | "reopen";
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("review takeoff rows");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq, and, inArray } = await deps();
    const ids = [...new Set(data.rowIds)].slice(0, 1000);
    if (!ids.length) return { ok: true };
    const rows = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(eq(S.takeoffRows.runId, run.id), inArray(S.takeoffRows.id, ids)),
      );
    if (rows.length !== ids.length)
      throw new Error("Some selected rows do not belong to this read.");
    const changes = rows
      .filter((r) => r.reviewStatus !== "merged")
      .map((row) => ({
        row,
        status:
          data.action === "accept"
            ? row.reviewStatus === "edited"
              ? ("edited" as const)
              : ("accepted" as const)
            : data.action === "reject"
              ? ("rejected" as const)
              : ("proposed" as const),
      }));
    // Status change + one grouped history action, in one transaction.
    const { sessionActor, commitEdits } = await import("@/server/cellEdits");
    const { randomUUID } = await import("node:crypto");
    await commitEdits({
      entityTable: "takeoff_rows",
      scopeKey: `takeoff_rows:run:${run.id}`,
      projectId: run.projectId ?? null,
      requestId: `review_${randomUUID().replace(/-/g, "")}`,
      actor: await sessionActor("review takeoff rows"),
      rows: changes
        .filter((c) => c.status !== c.row.reviewStatus)
        .map((c) => ({
          rowId: c.row.id,
          rowLabel: c.row.description,
          baseRevision: null,
          domainWrite: db
            .update(S.takeoffRows)
            .set({ reviewStatus: c.status, updatedAt: new Date() })
            .where(
              and(
                eq(S.takeoffRows.runId, run.id),
                eq(S.takeoffRows.id, c.row.id),
              ),
            ),
          cells: [],
          events: [
            {
              field: "reviewStatus",
              operation: "status" as const,
              beforeRaw: c.row.reviewStatus,
              afterRaw: c.status,
              beforeValue: { s: c.row.reviewStatus },
              afterValue: { s: c.status },
              unit: null,
            },
          ],
        })),
    });
    if (changes.length)
      await db.insert(S.takeoffCorrections).values(
        changes.map(({ row, status }) => ({
          runId: run.id,
          rowId: row.id,
          action: data.action,
          field: "reviewStatus",
          oldValue: JSON.stringify(row.reviewStatus),
          newValue: JSON.stringify(status),
          userName: viewer.name ?? viewer.email ?? null,
        })),
      );
    await bumpRevision(run.id);
    return { ok: true };
  });

/**
 * Merge rows into the first one. Quantities add only when every row is known
 * and in the same unit; the merged-away rows are kept (status "merged") so
 * their evidence still traces to the surviving row.
 */
export const mergeTakeoffRows = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { projectId: number; runId: number; rowIds: string[] }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("merge takeoff rows");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (data.rowIds.length < 2)
      throw new Error("Choose at least two rows to merge.");
    const rows = await Promise.all(
      data.rowIds.map((id) => loadRow(run.id, id)),
    );
    const [target, ...rest] = rows;
    if (rows.some((r) => r.unit !== target.unit))
      throw new Error("Rows with different units can't be merged.");
    if (rows.some((r) => r.tab !== target.tab))
      throw new Error("Rows from different scopes can't be merged.");
    const qty = rows.some((r) => r.qty === null)
      ? null
      : rows.reduce((s, r) => s + (r.qty as number), 0);
    const { db, S, eq, inArray } = await deps();
    await db
      .update(S.takeoffRows)
      .set({
        qty,
        qtyBasis: qty === null ? "unknown" : target.qtyBasis,
        calcText: `Merged: ${rows.map((r) => `${r.description} (${r.qty ?? "unknown"})`).join(" + ")}`,
        dwg:
          [
            ...new Set(
              rows.flatMap((r) => (r.dwg ?? "").split(", ")).filter(Boolean),
            ),
          ].join(", ") || null,
        reviewStatus: "edited",
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRows.id, target.id));
    await db
      .update(S.takeoffRows)
      .set({
        reviewStatus: "merged",
        mergedInto: target.id,
        updatedAt: new Date(),
      })
      .where(
        inArray(
          S.takeoffRows.id,
          rest.map((r) => r.id),
        ),
      );
    await db
      .update(S.takeoffDetections)
      .set({ rowId: target.id })
      .where(
        inArray(
          S.takeoffDetections.rowId,
          rest.map((r) => r.id),
        ),
      );
    await record(
      run.id,
      target.id,
      "merge",
      null,
      rest.map((r) => r.id),
      qty,
      viewer.name ?? viewer.email ?? null,
    );
    await bumpRevision(run.id);
    return { ok: true };
  });

/** Split a row into parts whose quantities sum to the original (when known). */
export const splitTakeoffRow = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      parts: { description: string; qty: number | null }[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("split a takeoff row");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const row = await loadRow(run.id, data.rowId);
    if (data.parts.length < 2)
      throw new Error("A split needs at least two parts.");
    for (const p of data.parts)
      validatePatch({ description: p.description, qty: p.qty });
    if (row.qty !== null && data.parts.every((p) => p.qty !== null)) {
      const sum = data.parts.reduce((s, p) => s + (p.qty as number), 0);
      if (Math.abs(sum - row.qty) > 1e-6)
        throw new Error(
          `The parts add up to ${sum}, but the row has ${row.qty}.`,
        );
    }
    const { db, S, eq } = await deps();
    const { stableId } = await import("@/server/takeoff/pipeline");
    const [first, ...others] = data.parts;
    await db
      .update(S.takeoffRows)
      .set({
        description: first.description,
        qty: first.qty,
        reviewStatus: "edited",
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRows.id, row.id));
    for (const [i, p] of others.entries()) {
      const id = stableId("r", run.id, "split", row.id, Date.now(), i);
      await db.insert(S.takeoffRows).values({
        ...row,
        id,
        rowKey: `split|${row.id}|${i}`,
        description: p.description,
        qty: p.qty,
        qtyBasis: p.qty === null ? "unknown" : row.qtyBasis,
        reviewStatus: "edited",
        sheetRowId: null,
        updatedAt: new Date(),
      });
    }
    await record(
      run.id,
      row.id,
      "split",
      null,
      row.qty,
      data.parts,
      viewer.name ?? viewer.email ?? null,
    );
    await bumpRevision(run.id);
    return { ok: true };
  });

/** Add a row the extraction missed. */
export const addTakeoffRow = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      tab: Discipline;
      description: string;
      unit: string;
      qty: number | null;
      basis: string;
      note: string | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("add a takeoff row");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    validatePatch({
      description: data.description,
      unit: data.unit,
      qty: data.qty,
      qtyBasis: data.basis,
    });
    const { stableId } = await import("@/server/takeoff/pipeline");
    const id = stableId("r", run.id, "manual", Date.now(), data.description);
    const { db, S } = await deps();
    const row = {
      id,
      runId: run.id,
      rowKey: `manual|${id}`,
      tab: data.tab,
      sortOrder: 10_000,
      description: data.description.trim(),
      unit: data.unit,
      qty: data.qty,
      qtyBasis: data.qty === null ? "unknown" : data.basis,
      assumptions: data.note,
      reviewReasons: JSON.stringify(
        data.qty === null
          ? ["missing_quantity", "missing_rate"]
          : ["missing_rate"],
      ),
      reviewStatus: "edited" as const,
      original: JSON.stringify({
        addedBy: viewer.name ?? viewer.email ?? null,
      }),
    };
    const { sessionActor, commitEdits } = await import("@/server/cellEdits");
    // Row + its creation event in one transaction.
    await commitEdits({
      entityTable: "takeoff_rows",
      scopeKey: `takeoff_rows:run:${run.id}`,
      projectId: run.projectId ?? null,
      requestId: `add_${id}`,
      actor: await sessionActor("add a takeoff row"),
      rows: [
        {
          rowId: id,
          rowLabel: row.description,
          baseRevision: null,
          domainWrite: db.insert(S.takeoffRows).values(row),
          cells: [],
          events: [
            {
              field: "*",
              operation: "create",
              beforeRaw: null,
              afterRaw: `${row.description} · ${row.qty ?? "unknown"} ${row.unit}`,
              beforeValue: null,
              afterValue: row.qty === null ? null : { n: row.qty },
              unit: row.unit,
            },
          ],
        },
      ],
    });
    await record(
      run.id,
      id,
      "add",
      null,
      null,
      row,
      viewer.name ?? viewer.email ?? null,
    );
    await bumpRevision(run.id);
    return { id };
  });

/** Choose one of the offered rate candidates (or the imported rate id). */
export const chooseTakeoffRate = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      rateId: number;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("choose a rate");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const row = await loadRow(run.id, data.rowId);
    const { db, S, and, eq } = await deps();
    const [rate] = await db
      .select()
      .from(S.takeoffRates)
      .where(
        and(
          eq(S.takeoffRates.id, data.rateId),
          eq(S.takeoffRates.runId, run.id),
        ),
      );
    if (!rate)
      throw new Error("That rate is not part of this takeoff's rate source.");
    const { unitsCompatible } = await import("@/lib/takeoff/rates");
    const reasons = new Set<string>(JSON.parse(row.reviewReasons));
    reasons.delete("ambiguous_rate");
    reasons.delete("missing_rate");
    reasons.delete("unit_mismatch");
    if (!unitsCompatible(row.unit, rate.unit)) reasons.add("unit_mismatch");
    if (rate.materialRate === null || rate.laborHours === null)
      reasons.add("missing_rate");
    await db
      .update(S.takeoffRows)
      .set({
        materialRate: rate.materialRate,
        laborHours: rate.laborHours,
        csi: row.csi ?? rate.csi,
        referenceQty: rate.referenceQty,
        rateSource: `${rate.sourceLabel} row ${rate.sourceRow} (chosen by reviewer; supplied estimating input)`,
        rateStatus: "matched",
        reviewReasons: JSON.stringify([...reasons]),
        reviewStatus: "edited",
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRows.id, row.id));
    await record(
      run.id,
      row.id,
      "choose_rate",
      "rate",
      row.materialRate,
      rate.id,
      viewer.name ?? viewer.email ?? null,
    );
    await bumpRevision(run.id);
    return { ok: true };
  });

/**
 * Copy one catalogue rate onto a takeoff row (rates are already per ONE
 * unit), record the correction, bump the revision and write the crosswalk.
 */
async function applyCatalogueItem(
  run: Awaited<ReturnType<typeof loadRun>>,
  row: Awaited<ReturnType<typeof loadRow>>,
  catalogueItemId: number,
  who: string | null,
): Promise<{
  rateSource: string;
  materialRate: number | null;
  laborHours: number | null;
  editionYear: number | null;
}> {
  const { db, S, eq } = await deps();
  const [item] = await db
    .select()
    .from(S.rateCatalogue)
    .where(eq(S.rateCatalogue.id, catalogueItemId));
  if (!item) throw new Error("That catalogue rate no longer exists.");
  const [source] = await db
    .select()
    .from(S.rateSources)
    .where(eq(S.rateSources.id, item.sourceId));
  const { catalogueRateSourceString, catalogueUnitCompatible } = await import(
    "@/lib/takeoff/catalogueRates"
  );
  const reasons = new Set<string>(JSON.parse(row.reviewReasons));
  reasons.delete("ambiguous_rate");
  reasons.delete("missing_rate");
  reasons.delete("unit_mismatch");
  if (!catalogueUnitCompatible(row.unit, item.unit))
    reasons.add("unit_mismatch");
  if (item.materialRate === null || item.laborHours === null)
    reasons.add("missing_rate");
  const rateSource = catalogueRateSourceString({
    itemCode: item.itemCode,
    sourceCode: source?.code ?? item.itemCode.split("-")[0],
    editionYear: item.editionYear ?? source?.editionYear ?? null,
    rateType: item.rateType ?? source?.rateType ?? null,
    pageRef: item.pageRef,
  });
  await db
    .update(S.takeoffRows)
    .set({
      materialRate: item.materialRate,
      laborHours: item.laborHours,
      rateSource,
      rateStatus: "matched",
      reviewReasons: JSON.stringify([...reasons]),
      reviewStatus: "edited",
      updatedAt: new Date(),
    })
    .where(eq(S.takeoffRows.id, row.id));
  await record(
    run.id,
    row.id,
    "choose_catalogue_rate",
    "rate",
    row.materialRate,
    item.itemCode,
    who,
  );
  await bumpRevision(run.id);
  await db.insert(S.rateCrosswalk).values({
    projectId: run.projectId,
    takeoffRowId: row.id,
    sampleDescription: row.description,
    catalogueItemId: item.id,
    matchClass: "unreviewed",
    note: `Chosen in takeoff run ${run.id}`,
    reviewedBy: who,
    reviewedAt: new Date(),
  });
  return {
    rateSource,
    materialRate: item.materialRate,
    laborHours: item.laborHours,
    editionYear: item.editionYear ?? source?.editionYear ?? null,
  };
}

/**
 * Choose a candidate from the shared rate catalogue. Copies the per-unit
 * rates (already per ONE unit — never divided again), records the correction,
 * bumps the revision and writes a `rate_crosswalk` row. Catalogue rates are
 * historical/sample estimating inputs, not supplier quotes.
 */
export const chooseCatalogueRate = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      catalogueItemId: number;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("choose a rate");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const row = await loadRow(run.id, data.rowId);
    const applied = await applyCatalogueItem(
      run,
      row,
      data.catalogueItemId,
      viewer.name ?? viewer.email ?? null,
    );
    return { ok: true, ...applied };
  });

/**
 * Evidence and rate candidates for one drawing row, for the Estimate grid:
 * the drawing sheets and detections behind its quantity, and its ranked
 * catalogue candidates (re-ranked live when the row has none stored).
 */
export const getTakeoffRowEvidence = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { projectId: number; runId: number; rowId: string }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view this takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const row = await loadRow(run.id, data.rowId);
    const { db, S, and, eq, inArray } = await deps();
    const detections = await db
      .select()
      .from(S.takeoffDetections)
      .where(
        and(
          eq(S.takeoffDetections.runId, run.id),
          eq(S.takeoffDetections.rowId, row.id),
        ),
      );
    const sheetIds = [...new Set(detections.map((d) => d.sheetId))];
    const sheets = sheetIds.length
      ? await db
          .select({
            id: S.takeoffSheets.id,
            fileId: S.takeoffSheets.fileId,
            pageNumber: S.takeoffSheets.pageNumber,
            sheetLabel: S.takeoffSheets.sheetLabel,
            title: S.takeoffSheets.title,
          })
          .from(S.takeoffSheets)
          .where(inArray(S.takeoffSheets.id, sheetIds))
      : [];
    const { matchCatalogueRate } = await import("@/lib/takeoff/catalogueRates");
    let candidates = JSON.parse(row.rateCandidates) as {
      catalogue?: unknown;
    }[];
    if (!candidates.some((c) => c.catalogue)) {
      const { loadCatalogueIndex } = await import(
        "@/server/takeoff/catalogueIndex"
      );
      const index = await loadCatalogueIndex();
      candidates = matchCatalogueRate(
        {
          tab: row.tab,
          description: row.description,
          unit: row.unit,
          manufacturer: row.manufacturer,
          model: row.model,
          spec: row.spec,
        },
        index,
      ).candidates;
    }
    return {
      row: {
        id: row.id,
        description: row.description,
        qty: row.qty,
        unit: row.unit,
        calcText: row.calcText,
        qtyBasis: row.qtyBasis,
      },
      sheets,
      detections: detections.map((d) => ({
        id: d.id,
        sheetId: d.sheetId,
        qty: d.qty,
        unit: d.unit,
        region: d.region,
        note: d.note,
        locator: d.locator,
        excludedReason: d.excludedReason,
      })),
      candidates: candidates.filter(
        (c) => c.catalogue,
      ) as import("@/lib/takeoff/catalogueRates").CatalogueCandidate[],
    };
  });

/**
 * Ranked rate-catalogue candidates for a line typed on the sheet (not from a
 * drawing). Historical/sample estimating inputs, not supplier quotes.
 */
export const searchCatalogueCandidates = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { description: string; unit: string | null; tab: string }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("search the rate catalogue");
    const description = data.description.trim().slice(0, 500);
    if (!description) return [];
    const { loadCatalogueIndex } = await import(
      "@/server/takeoff/catalogueIndex"
    );
    const { matchCatalogueRate } = await import("@/lib/takeoff/catalogueRates");
    const index = await loadCatalogueIndex();
    return matchCatalogueRate(
      { tab: data.tab, description, unit: data.unit ?? "EA" },
      index,
    ).candidates;
  });

/** Top catalogue candidates scoring at least this are used by the bulk action. */
const BEST_MATCH_MIN_SCORE = 0.6;

/**
 * Reviewer action: for every row still waiting on a rate, use its top-ranked
 * catalogue candidate when that candidate's unit fits and it scores at least
 * BEST_MATCH_MIN_SCORE. Weaker matches are left for the reviewer to choose.
 */
export const applyBestCatalogueRates = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("choose rates");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (run.rateSource !== "catalogue")
      throw new Error("This takeoff does not use the rate catalogue.");
    const { db, S, eq } = await deps();
    const rows = await db
      .select()
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.runId, run.id));
    const who = viewer.name ?? viewer.email ?? null;
    let applied = 0;
    let left = 0;
    for (const row of rows) {
      if (row.rateStatus !== "ambiguous" || row.reviewStatus === "merged")
        continue;
      const [best] = JSON.parse(row.rateCandidates) as {
        rateId: number;
        score: number;
        unitCompatible: boolean;
        recommended?: boolean;
        catalogue?: unknown;
      }[];
      if (
        !best?.catalogue ||
        !best.unitCompatible ||
        (!best.recommended && best.score < BEST_MATCH_MIN_SCORE)
      ) {
        left++;
        continue;
      }
      try {
        await applyCatalogueItem(run, row, best.rateId, who);
        applied++;
      } catch {
        left++;
      }
    }
    return { applied, left };
  });

/**
 * Switch a finished run to the shared rate catalogue and offer ranked
 * catalogue candidates on every row that has no chosen or hand-entered rate.
 * Nothing is applied — the reviewer still chooses.
 */
export const matchRunToCatalogue = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("match rates from the catalogue");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq } = await deps();
    const { loadCatalogueIndex } = await import(
      "@/server/takeoff/catalogueIndex"
    );
    const { matchCatalogueRate } = await import("@/lib/takeoff/catalogueRates");
    const index = await loadCatalogueIndex();
    if (index.records.length === 0)
      throw new Error(
        "The rate catalogue is empty — import it on the Rate Catalogue page first.",
      );
    if (run.rateSource !== "catalogue")
      await db
        .update(S.takeoffRuns)
        .set({ rateSource: "catalogue", updatedAt: new Date() })
        .where(eq(S.takeoffRuns.id, run.id));
    const rows = await db
      .select()
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.runId, run.id));
    let offered = 0;
    let none = 0;
    for (const row of rows) {
      if (row.rateStatus === "manual" || row.rateStatus === "matched") continue;
      const m = matchCatalogueRate(
        {
          tab: row.tab,
          description: row.description,
          unit: row.unit,
          manufacturer: row.manufacturer,
          model: row.model,
          spec: row.spec,
        },
        index,
      );
      const reasons = new Set<string>(JSON.parse(row.reviewReasons));
      reasons.delete("ambiguous_rate");
      reasons.delete("missing_rate");
      reasons.delete("unit_mismatch");
      for (const r of m.reasons) reasons.add(r);
      await db
        .update(S.takeoffRows)
        .set({
          rateStatus: m.status,
          rateCandidates: JSON.stringify(m.candidates),
          reviewReasons: JSON.stringify([...reasons]),
          updatedAt: new Date(),
        })
        .where(eq(S.takeoffRows.id, row.id));
      if (m.candidates.length) offered++;
      else none++;
    }
    return { offered, none };
  });

/**
 * Edition years of the catalogue rates currently chosen on this run's rows
 * (latest choice per row). More than one year means mixed editions.
 */
export const getRunCatalogueEditions = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view this takeoff");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq, inArray } = await deps();
    const rows = await db
      .select({ id: S.takeoffRows.id, rateSource: S.takeoffRows.rateSource })
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.runId, run.id));
    const codes = new Set<string>();
    for (const r of rows) {
      const m = r.rateSource?.match(/^(\S+-\d+) · /);
      if (m) codes.add(m[1]);
    }
    if (!codes.size) return { editions: [] as number[] };
    const items = await db
      .select({ editionYear: S.rateCatalogue.editionYear })
      .from(S.rateCatalogue)
      .where(inArray(S.rateCatalogue.itemCode, [...codes]));
    const { mixedEditions } = await import("@/lib/takeoff/catalogueRates");
    return { editions: mixedEditions(items.map((i) => i.editionYear)) };
  });

/** Edit a feeder's typed inputs; all its rows are recalculated in code. */
export const updateFeeder = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      calc: FeederCalc;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("edit a feeder");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const row = await loadRow(run.id, data.rowId);
    if (!row.calc) throw new Error("That row is not a feeder.");
    const prev = JSON.parse(row.calc) as FeederCalc;
    const calc: FeederCalc = {
      ...data.calc,
      kind: "feeder",
      sourceScaleNone: prev.sourceScaleNone,
    };
    // A drawn route is measured HERE, under the source sheet's own scale
    // notes (per view); NTS / unknown scale leaves the length unresolved.
    if (calc.route?.vertices?.length) {
      const { measureFeederRoute } = await import(
        "@/lib/takeoff/evidence/feeders"
      );
      const { resolveRouteSheet, routeVerticesError } = await import(
        "@/lib/takeoff/evidence/feeders"
      );
      const { db: d0, S: S0, eq: eq0 } = await deps();
      const runSheets = await d0
        .select({
          id: S0.takeoffSheets.id,
          sheetLabel: S0.takeoffSheets.sheetLabel,
          building: S0.takeoffSheets.building,
          fileHash: S0.takeoffSheets.fileHash,
          pageNumber: S0.takeoffSheets.pageNumber,
          scaleText: S0.takeoffSheets.scaleText,
          scaleNone: S0.takeoffSheets.scaleNone,
          widthPt: S0.takeoffSheets.widthPt,
          heightPt: S0.takeoffSheets.heightPt,
        })
        .from(S0.takeoffSheets)
        .where(eq0(S0.takeoffSheets.runId, run.id));
      const found = resolveRouteSheet(calc.route, runSheets);
      if ("error" in found) throw new Error(found.error);
      const sheet = found.sheet;
      const vErr = routeVerticesError(calc.route.vertices, sheet);
      if (vErr) throw new Error(vErr);
      const m = measureFeederRoute({
        route: calc.route,
        sheetScaleText: sheet.scaleText,
        sheetScaleNone: sheet.scaleNone,
      });
      calc.route = {
        ...calc.route,
        sheetId: sheet.id,
        building: sheet.building ?? null,
        source: {
          sheetId: sheet.id,
          building: sheet.building ?? null,
          sheetLabel: sheet.sheetLabel ?? calc.route.sheetLabel,
          fileHash: sheet.fileHash,
          page: sheet.pageNumber,
          scaleText: sheet.scaleText,
          scaleLabel: calc.route.scaleLabel,
          widthPt: sheet.widthPt,
          heightPt: sheet.heightPt,
          frame: "pdf-points",
        },
      };
      calc.route = { ...calc.route, feet: m.feet, why: m.why };
      calc.routeLengthFt = m.feet;
      calc.lengthBasis = m.basis;
    }
    const { feederQuantities, feederBasis } = await import(
      "@/lib/takeoff/quantities"
    );
    const q = feederQuantities(calc); // validates (incl. "Scale: None" refusal)
    const basis = feederBasis(calc);
    const prefix = row.rowKey.replace(/\|(conductor|ground|conduit)$/, "");
    const { db, S, and, eq, like } = await deps();
    const siblings = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(
          eq(S.takeoffRows.runId, run.id),
          like(S.takeoffRows.rowKey, `${prefix}|%`),
        ),
      );
    for (const s of siblings) {
      const part = s.rowKey.split("|").pop();
      const qty =
        part === "conductor"
          ? q.conductorLf
          : part === "ground"
            ? q.groundLf
            : q.conduitLf;
      const text =
        part === "conductor"
          ? q.explain.conductor
          : part === "ground"
            ? q.explain.ground
            : q.explain.conduit;
      const reasons = new Set<string>(JSON.parse(s.reviewReasons));
      reasons.delete("assumed_length");
      reasons.delete("missing_quantity");
      if (basis === "assumed") reasons.add("assumed_length");
      if (qty === null) reasons.add("missing_quantity");
      await db
        .update(S.takeoffRows)
        .set({
          calc: JSON.stringify(calc),
          qty,
          qtyBasis: basis,
          calcText: text,
          assumptions: calc.route?.why
            ? `Measured route: ${calc.route.why}`
            : calc.lengthBasis === "assumed"
              ? `Route length ${calc.routeLengthFt} ft is an ASSUMPTION (routing not shown).${calc.allowanceFt ? ` Allowance ${calc.allowanceFt} ft: ${calc.allowanceNote ?? "no note"}.` : ""}`
              : calc.allowanceFt
                ? `Allowance ${calc.allowanceFt} ft: ${calc.allowanceNote ?? "no note"}.`
                : null,
          reviewReasons: JSON.stringify([...reasons]),
          reviewStatus: "edited",
          updatedAt: new Date(),
        })
        .where(eq(S.takeoffRows.id, s.id));
    }
    await record(
      run.id,
      row.id,
      "edit_feeder",
      "calc",
      prev,
      calc,
      viewer.name ?? viewer.email ?? null,
    );
    await bumpRevision(run.id);
    return { ok: true };
  });

export const setTakeoffPricing = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      laborRate: number | null;
      adjustments: TakeoffAdjustment[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("change takeoff pricing");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    if (
      data.laborRate !== null &&
      !(Number.isFinite(data.laborRate) && data.laborRate >= 0)
    )
      throw new Error("Labour rate must be a non-negative number or blank.");
    const bases = [
      "material",
      "labor_cost",
      "direct",
      "running_subtotal",
      "unknown",
    ];
    for (const a of data.adjustments) {
      if (!bases.includes(a.basis)) throw new Error("Unknown markup basis.");
      if (
        a.pct !== null &&
        !(Number.isFinite(a.pct) && a.pct >= 0 && a.pct <= 5)
      )
        throw new Error(
          "Markup rates are fractions between 0 and 5 (e.g. 0.1 for 10%).",
        );
    }
    const { db, S, eq } = await deps();
    await db
      .update(S.takeoffRuns)
      .set({
        laborRate: data.laborRate,
        adjustments: JSON.stringify(data.adjustments.slice(0, 30)),
        updatedAt: new Date(),
      })
      .where(eq(S.takeoffRuns.id, run.id));
    await bumpRevision(run.id);
    return { ok: true };
  });

// ─── Apply to the costing sheet ─────────────────────────────────────────────

/**
 * Writes accepted rows to the project's costing sheet through the
 * established `applySheetOpsToProject` — the sheet remains the owner of
 * pricing, and line_items stay its projection.
 *
 * Requires every active row to be reviewed. Rows with an unknown quantity or
 * rate are NOT written (that would turn unknown into $0); they are returned
 * so the UI can say exactly what was left out. Re-applying updates the rows
 * written last time (linked by `sheetRowId`) instead of duplicating them.
 * Takeoff markups are not carried: the quote's own markup applies.
 */
/**
 * Server-side guard for Apply. A failed/blocked extraction is not an
 * estimate, and an empty list with "no unreviewed rows" is not a reviewed
 * one. The only rows a failed run may apply are rows a person added by hand
 * (`manual|…`), which are intentional and reviewed.
 */
export function assertApplicable(
  status: string,
  rows: { rowKey: string; reviewStatus: string }[],
) {
  if (!rows.length)
    throw new Error(
      "There are no estimate rows to apply. Nothing was extracted from the drawings — resume the takeoff or add rows manually.",
    );
  if (["ready", "partial"].includes(status)) return;
  if (["failed", "blocked"].includes(status)) {
    if (rows.every((r) => r.rowKey.startsWith("manual|"))) return;
    throw new Error(
      "This takeoff did not finish reading the drawings, so its results can't be applied. Resume it first.",
    );
  }
  throw new Error("Finish processing before applying the takeoff.");
}

export const applyTakeoffToSheet = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("apply a takeoff to the costing sheet");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { db, S, eq } = await deps();
    const rows = (
      await db
        .select()
        .from(S.takeoffRows)
        .where(eq(S.takeoffRows.runId, run.id))
    ).filter(
      (r) => r.reviewStatus !== "rejected" && r.reviewStatus !== "merged",
    );
    assertApplicable(run.status, rows);
    const unreviewed = rows.filter((r) => r.reviewStatus === "proposed");
    if (unreviewed.length)
      throw new Error(
        `${unreviewed.length} row(s) have not been reviewed. Accept, edit or reject every row before applying.`,
      );
    const applicable = rows.filter(
      (r) => r.qty !== null && r.materialRate !== null && r.laborHours !== null,
    );
    const skipped = rows
      .filter((r) => !applicable.includes(r))
      .map((r) => ({ id: r.id, description: r.description }));

    const [project] = await db
      .select()
      .from(S.projects)
      .where(eq(S.projects.id, run.projectId ?? 0));
    if (!project || !run.projectId)
      throw new Error("Create the project before applying a takeoff.");
    const { hoursToSheetMinutes } = await import("@/lib/takeoff/estimate");
    const { DISCIPLINE_LABEL } = await import("@/lib/takeoff/types");
    const sheet = project.intakeSnapshot
      ? (JSON.parse(project.intakeSnapshot) as { rows?: { id: string }[] })
      : { rows: [] };
    const present = new Set((sheet.rows ?? []).map((r) => r.id));
    type Op = import("@/lib/sheetModel").SheetOp;
    const ops: Op[] = [];
    const links: { rowId: string; sheetRowId: string }[] = [];
    for (const r of applicable) {
      const values = {
        description: `${DISCIPLINE_LABEL[r.tab]}: ${r.description}`.slice(
          0,
          500,
        ),
        qty: r.qty as number,
        unit: r.unit,
        materialCost: r.materialRate as number,
        laborMinutes: hoursToSheetMinutes(r.laborHours as number),
        markupPct: 0,
        notes:
          `Drawing takeoff run #${run.id} · ${r.dwg ?? "no sheet ref"} · ${r.qtyBasis}`.slice(
            0,
            500,
          ),
      };
      if (r.sheetRowId && present.has(r.sheetRowId)) {
        for (const [field, value] of Object.entries(values)) {
          ops.push({
            type: "set_row_field",
            rowId: r.sheetRowId,
            field: field as never,
            value,
          } as Op);
        }
        links.push({ rowId: r.id, sheetRowId: r.sheetRowId });
      } else {
        const sheetRowId = `takeoff-${r.id}`.slice(0, 60);
        ops.push({ type: "add_row", rowId: sheetRowId, values } as Op);
        links.push({ rowId: r.id, sheetRowId });
      }
    }
    if (!ops.length)
      throw new Error(
        "No reviewed rows have a known quantity and rates. Nothing was applied.",
      );
    const { applySheetOpsToProject } = await import(
      "@/services/db/sheetWriteService"
    );
    const res = await applySheetOpsToProject({
      projectId: project.id,
      ops,
      source: "manual",
      userName: viewer.name ?? viewer.email ?? undefined,
      description: `Applied drawing takeoff #${run.id} (${applicable.length} rows)`,
    });
    for (const l of links)
      await db
        .update(S.takeoffRows)
        .set({ sheetRowId: l.sheetRowId })
        .where(eq(S.takeoffRows.id, l.rowId));
    await db
      .update(S.takeoffRuns)
      .set({ appliedAt: new Date(), appliedSheetRevision: res.sheetRevision })
      .where(eq(S.takeoffRuns.id, run.id));
    return {
      applied: applicable.length,
      skipped,
      sheetRevision: res.sheetRevision,
    };
  });

// ─── Export ─────────────────────────────────────────────────────────────────

export const exportTakeoffWorkbook = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("export a takeoff workbook");
    const run = await loadRun(data.runId);
    if (runScope(run) !== data.projectId)
      throw new Error("That takeoff belongs to another project.");
    const { buildExportData } = await import("@/server/takeoff/exportData");
    const { db, S, eq, max } = await deps();
    const [{ v }] = await db
      .select({ v: max(S.takeoffExports.version) })
      .from(S.takeoffExports)
      .where(eq(S.takeoffExports.runId, run.id));
    const version = (v ?? 0) + 1;
    const exportData = await buildExportData(run.id, version);
    const { buildTakeoffWorkbook } = await import("@/lib/takeoff/workbook");
    const bytes = buildTakeoffWorkbook(exportData);
    const safe =
      exportData.projectName
        .replace(/[^\w\- ]+/g, "")
        .trim()
        .replace(/\s+/g, "_")
        .slice(0, 60) || "Project";
    const failureReport =
      ["failed", "blocked"].includes(run.status) ||
      (exportData.rows.length === 0 && run.status !== "ready");
    const filename = failureReport
      ? `${safe}_Drawing_Takeoff_run${run.id}_v${version}_FAILURE_REPORT.xlsx`
      : `${safe}_Drawing_Takeoff_run${run.id}_v${version}.xlsx`;
    const unresolved = exportData.rows.filter(
      (r) =>
        r.reviewStatus === "proposed" ||
        r.qty === null ||
        r.materialRate === null,
    ).length;

    let stored = false;
    const { storageConfigured, storeUploadedFile } = await import(
      "@/server/storageHealth"
    );
    let s3Key = "";
    if (storageConfigured()) {
      s3Key = await storeUploadedFile(
        `exports/${run.projectId ?? `draft-${run.draftId}`}/takeoff-${run.id}-v${version}.xlsx`,
        Buffer.from(bytes),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "exportTakeoffWorkbook",
      );
      stored = true;
    }
    const [row] = await db
      .insert(S.takeoffExports)
      .values({
        runId: run.id,
        version,
        runRevision: run.revision,
        s3Key,
        filename,
        unresolvedCount: unresolved,
        createdBy: viewer.name ?? viewer.email ?? null,
      })
      .returning();
    return {
      exportId: row.id,
      version,
      filename,
      stored,
      unresolved,
      failureReport,
      base64: Buffer.from(bytes).toString("base64"),
    };
  });
