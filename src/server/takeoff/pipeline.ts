/**
 * Drawing-takeoff pipeline — server-only, plain functions.
 *
 * `advanceRun` performs ONE bounded unit of work and checkpoints it in the
 * database, so a run survives page reloads and can be resumed or retried
 * without repeating finished work or duplicating rows. It is driven by the
 * review page while it is open (there is no server-side worker in this
 * deployment — see routes/AGENTS.md → "Drawing takeoff"). Closing the page
 * pauses processing; reopening it continues from the last checkpoint.
 *
 * Stages: A index → B legends → C plans → D/E/F build (associate, dedupe,
 * aggregate, calculate — all in code) → G checks/issues.
 */
import { createHash } from "node:crypto";
import {
  type FeederObs,
  type IndexPage,
  indexResponseSchema,
  type LegendResponse,
  legendResponseSchema,
  type PlanResponse,
  planResponseSchema,
} from "@/lib/takeoff/aiSchemas";
import {
  aggregateDetections,
  type DetectionInput,
  decideDetections,
  type IssueDecision,
  resolveSheetCopies,
  type SheetCopyInfo,
  type FeederCalc,
  feederBasis,
  feederQuantities,
} from "@/lib/takeoff/quantities";
import { matchRate, type RateRecord } from "@/lib/takeoff/rates";
import { categoryOf, systemOfCategory } from "@/lib/takeoff/itemCategory";
import {
  catalogueRateSourceString,
  matchCatalogueRate,
} from "@/lib/takeoff/catalogueRates";
import {
  makeErrorInfo,
  RETRY_POLICY,
  TAKEOFF_LOCK_MS,
  type TakeoffErrorInfo,
  type TakeoffStageKey,
} from "@/lib/takeoff/aiErrors";
import { buildingFromDrawingNumber } from "@/lib/takeoff/issueEvidence";
import { decideRunOutcome } from "@/lib/takeoff/runOutcome";
import { missingReferences, normalizeSheetId } from "@/lib/takeoff/sheetIds";
import {
  type Discipline,
  DISCIPLINES,
  type ReviewReason,
  type SheetKind,
  TAKEOFF_PARSER_VERSION,
} from "@/lib/takeoff/types";

export type AdvanceOutcome = {
  status: string;
  /** Human sentence describing what was just done. */
  did: string;
  done: boolean;
  busy?: boolean;
  /** Ask the driver to wait this long before the next unit (transient errors). */
  waitMs?: number;
};

const INDEX_CHUNK = 8;
/** Bumped when sheet building/issue identity capture changes. */
export const SHEET_IDENTITY_VERSION = 1;
/**
 * Provider calls one sheet/chunk may consume across ALL its attempts. The
 * stage call's own retries draw from the same budget and the SDK's retries
 * are off, so this is the real ceiling — not 3 × 3 × 3.
 */
const MAX_CALLS_PER_UNIT = RETRY_POLICY.maxCallsPerUnit;
const LOCK_MS = TAKEOFF_LOCK_MS;
const DIAGNOSTICS_CAP = 25;

async function db() {
  const { getDb } = await import("@/lib/db");
  const { fenced } = await import("@/server/jobs/fence");
  // Inside a background job every write is conditional on the job lease.
  return fenced(await getDb());
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function symbolKeyOf(
  tag: string,
  variant: string | null | undefined,
): string {
  const t = tag.trim().toUpperCase().replace(/\s+/g, " ");
  const v = variant?.trim().toUpperCase().replace(/\s+/g, " ");
  return v ? `${t}:${v}` : t;
}

export function stableId(
  prefix: string,
  ...parts: (string | number)[]
): string {
  return `${prefix}_${sha256(parts.join("|")).slice(0, 16)}`;
}

// ─── file bytes (with an in-process cache for one run's PDFs) ──────────────

const bytesCache = new Map<number, { at: number; b64: string; hash: string }>();

async function fileBytes(
  fileId: number,
): Promise<{ b64: string; hash: string; bytes: Uint8Array }> {
  const hit = bytesCache.get(fileId);
  if (hit && Date.now() - hit.at < 10 * 60_000) {
    return {
      b64: hit.b64,
      hash: hit.hash,
      bytes: Buffer.from(hit.b64, "base64"),
    };
  }
  const d = await db();
  const { files } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const [file] = await d.select().from(files).where(eq(files.id, fileId));
  if (!file?.s3Key)
    throw new Error(
      "The drawing's content is not stored, so it can't be read.",
    );
  const { downloadFile } = await import("@/server/s3/client");
  const raw = await downloadFile(file.s3Key);
  if (!raw || raw.byteLength === 0)
    throw new Error("The drawing file is empty in storage.");
  const buf = Buffer.from(raw);
  const out = { b64: buf.toString("base64"), hash: sha256(buf) };
  if (bytesCache.size > 8) bytesCache.clear();
  bytesCache.set(fileId, { at: Date.now(), ...out });
  return { ...out, bytes: new Uint8Array(buf) };
}

// ─── cache (owner + project + bytes + page + stage + prompt + parser) ──────

async function cached<T>(
  baseKey: string,
  scope: { ownerKey: string | null; projectId: number | null },
  produce: () => Promise<T>,
): Promise<{ value: T; fromCache: boolean }> {
  const d = await db();
  const { takeoffCache } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const { scopedCacheParts, cacheRowAllowed } = await import(
    "@/lib/takeoff/cacheScope"
  );
  // Bound to workspace + project + owner: never an unscoped hit.
  const full = {
    workspaceId:
      process.env.WORKSPACE_ID ?? process.env.VITE_WORKSPACE_ID ?? "default",
    ...scope,
  };
  const key = sha256(scopedCacheParts(full, [baseKey]).join("|"));
  const [row] = await d
    .select()
    .from(takeoffCache)
    .where(eq(takeoffCache.cacheKey, key));
  if (row && cacheRowAllowed(row, full))
    return { value: JSON.parse(row.payload) as T, fromCache: true };
  const value = await produce();
  await d
    .insert(takeoffCache)
    .values({
      cacheKey: key,
      ownerKey: scope.ownerKey,
      projectId: scope.projectId,
      payload: JSON.stringify(value),
    })
    .onConflictDoNothing();
  return { value, fromCache: false };
}

function cacheKey(parts: (string | number | null)[]): string {
  return sha256([TAKEOFF_PARSER_VERSION, ...parts].map(String).join("|"));
}

// ─── run lock ───────────────────────────────────────────────────────────────

async function acquire(runId: number): Promise<boolean> {
  const d = await db();
  const { takeoffRuns } = await import("@/server/db/schema");
  const { and, eq, isNull, lt, or } = await import("drizzle-orm");
  const rows = await d
    .update(takeoffRuns)
    .set({ heartbeatAt: new Date() })
    .where(
      and(
        eq(takeoffRuns.id, runId),
        or(
          isNull(takeoffRuns.heartbeatAt),
          lt(takeoffRuns.heartbeatAt, new Date(Date.now() - LOCK_MS)),
        ),
      ),
    )
    .returning({ id: takeoffRuns.id });
  return rows.length > 0;
}

async function release(runId: number) {
  const d = await db();
  const { takeoffRuns } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  await d
    .update(takeoffRuns)
    .set({ heartbeatAt: null, updatedAt: new Date() })
    .where(eq(takeoffRuns.id, runId));
}

async function setStatus(
  runId: number,
  status: string,
  error: string | null = null,
) {
  const d = await db();
  const { takeoffRuns } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  await d
    .update(takeoffRuns)
    .set({ status: status as never, error, updatedAt: new Date() })
    .where(eq(takeoffRuns.id, runId));
}

// ─── advance ────────────────────────────────────────────────────────────────

export async function advanceRun(
  runId: number,
  opts: { fence?: () => Promise<boolean> } = {},
): Promise<AdvanceOutcome> {
  const d = await db();
  const schema = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const [run] = await d
    .select()
    .from(schema.takeoffRuns)
    .where(eq(schema.takeoffRuns.id, runId));
  if (!run) throw new Error("That takeoff no longer exists.");
  if (
    ["ready", "partial", "failed", "blocked", "cancelled"].includes(run.status)
  ) {
    return { status: run.status, did: "Nothing to do.", done: true };
  }
  const { LeaseLostError } = await import("@/server/jobs/core");
  if (opts.fence && !(await opts.fence())) throw new LeaseLostError();
  if (!(await acquire(runId))) {
    return {
      status: run.status,
      did: "Another window is processing this takeoff.",
      done: false,
      busy: true,
    };
  }
  let leaseLost = false;
  try {
    return await step(run);
  } catch (err) {
    if (err instanceof LeaseLostError) {
      // Never mark the newer owner's run failed or release its lock.
      leaseLost = true;
      throw err;
    }
    const info = (err as { info?: TakeoffErrorInfo }).info;
    if (info && info.scope === "configuration") {
      const { invalidateAiCheck } = await import("./ai");
      invalidateAiCheck();
      return await blockRun(run, info);
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (info) {
      await d
        .update(schema.takeoffRuns)
        .set({
          status: "failed",
          error: info.message,
          errorDetail: JSON.stringify(info),
          diagnostics: pushDiagnostic(run.diagnostics, info),
          updatedAt: new Date(),
        })
        .where(eq(schema.takeoffRuns.id, runId));
      return { status: "failed", did: info.message, done: true };
    }
    await setStatus(runId, "failed", msg);
    return { status: "failed", did: msg, done: true };
  } finally {
    if (!leaseLost)
      await release(runId).catch((e) => {
        if (!(e instanceof LeaseLostError)) throw e;
      });
  }
}

type Run = typeof import("@/server/db/schema").takeoffRuns.$inferSelect;

export function pushDiagnostic(
  existing: string | null | undefined,
  info: TakeoffErrorInfo,
): string {
  let list: TakeoffErrorInfo[] = [];
  try {
    list = JSON.parse(existing ?? "[]") as TakeoffErrorInfo[];
  } catch {
    list = [];
  }
  return JSON.stringify([info, ...list].slice(0, DIAGNOSTICS_CAP));
}

/** Plain-English run-wide message for a configuration stop. */
export function blockedMessage(info: TakeoffErrorInfo): string {
  const lead =
    info.category === "model_unavailable"
      ? "Drawing analysis stopped: the configured AI model is unavailable."
      : info.category === "billing"
        ? "Drawing analysis stopped: the AI account has a billing restriction."
        : info.category === "key_missing"
          ? "Drawing analysis stopped: no AI key is configured."
          : "Drawing analysis stopped: the AI credentials or access were rejected.";
  const fix =
    info.category === "model_unavailable"
      ? "Update the model and resume."
      : "Fix the AI configuration, test the connection, then resume.";
  return `${lead} No drawing quantities were extracted from the remaining sheets. ${fix}`;
}

/**
 * Stop the run on a configuration error. Sheets are left as they are — a
 * configuration error is not the sheet's fault, so no attempts are burned and
 * nothing is marked failed; resuming picks up exactly where it stopped.
 */
async function blockRun(
  run: Run,
  info: TakeoffErrorInfo,
): Promise<AdvanceOutcome> {
  const d = await db();
  const { takeoffRuns } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const [cur] = await d
    .select({ diagnostics: takeoffRuns.diagnostics })
    .from(takeoffRuns)
    .where(eq(takeoffRuns.id, run.id));
  const message = blockedMessage(info);
  await d
    .update(takeoffRuns)
    .set({
      status: "blocked",
      error: message,
      errorDetail: JSON.stringify(info),
      diagnostics: pushDiagnostic(cur?.diagnostics, info),
      updatedAt: new Date(),
    })
    .where(eq(takeoffRuns.id, run.id));
  return { status: "blocked", did: message, done: true };
}

/** Run the cached configuration check before any drawing is sent. */
async function preflight(run: Run): Promise<AdvanceOutcome | null> {
  const { checkTakeoffAi } = await import("./ai");
  const check = await checkTakeoffAi();
  if (check.ok) {
    // Record the configuration actually in use, not the one at creation time.
    const models = [...new Set(check.stages.map((s) => s.model))];
    const summary =
      models.length === 1
        ? models[0]
        : check.stages
            .map((s) => `${s.key.replace("takeoff_", "")}:${s.model}`)
            .join(", ");
    if (summary !== run.model) {
      const d = await db();
      const { takeoffRuns } = await import("@/server/db/schema");
      const { eq } = await import("drizzle-orm");
      await d
        .update(takeoffRuns)
        .set({ model: summary })
        .where(eq(takeoffRuns.id, run.id));
    }
    return null;
  }
  const info = check.error ?? makeErrorInfo("unknown");
  if (info.scope === "configuration") return blockRun(run, info);
  // A failed preflight is bounded too: do not loop forever making paid smoke
  // tests. The user may test again and resume after the provider recovers.
  const d = await db();
  const { takeoffRuns } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  await d
    .update(takeoffRuns)
    .set({
      status: "failed",
      error: info.message,
      errorDetail: JSON.stringify(info),
      diagnostics: pushDiagnostic(run.diagnostics, info),
    })
    .where(eq(takeoffRuns.id, run.id));
  return {
    status: "failed",
    did: `${info.message} No drawings were sent. Test the connection and resume.`,
    done: true,
  };
}

function stageProvenance(
  existing: string | null | undefined,
  stage: "index" | "legend" | "plan",
  entry: {
    model?: string;
    promptHash?: string;
    fromCache?: boolean;
    skippedReason?: string;
  },
): string {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(existing ?? "{}") as Record<string, unknown>;
  } catch {
    p = {};
  }
  p[stage] = { ...entry, at: new Date().toISOString() };
  return JSON.stringify(p);
}

type UnitError = { info: TakeoffErrorInfo; fatal: boolean };
function unitError(err: unknown, stage: TakeoffStageKey): UnitError {
  const info = (err as { info?: TakeoffErrorInfo }).info;
  if (info)
    return {
      info,
      fatal:
        info.scope === "configuration" ||
        (info.retryAfterSec ?? 0) * 1000 > RETRY_POLICY.maxRetryAfterMs,
    };
  return {
    info: makeErrorInfo("unknown", {
      stage,
      message: err instanceof Error ? err.message : String(err),
    }),
    fatal: false,
  };
}
type SheetRow = typeof import("@/server/db/schema").takeoffSheets.$inferSelect;

async function sheetsOf(runId: number): Promise<SheetRow[]> {
  const d = await db();
  const { takeoffSheets } = await import("@/server/db/schema");
  const { asc, eq } = await import("drizzle-orm");
  return d
    .select()
    .from(takeoffSheets)
    .where(eq(takeoffSheets.runId, runId))
    .orderBy(asc(takeoffSheets.fileId), asc(takeoffSheets.pageNumber));
}

async function updateSheet(id: number, patch: Partial<SheetRow>) {
  const d = await db();
  const { takeoffSheets } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  await d.update(takeoffSheets).set(patch).where(eq(takeoffSheets.id, id));
}

async function step(run: Run): Promise<AdvanceOutcome> {
  const fileIds = JSON.parse(run.drawingFileIds) as number[];
  const disciplines = JSON.parse(run.disciplines) as Discipline[];
  let sheets = await sheetsOf(run.id);

  // A0: register every page of every drawing file (independent page count).
  const registered = new Set(sheets.map((s) => s.fileId));
  const next = fileIds.find((f) => !registered.has(f));
  if (next !== undefined) {
    await setStatus(run.id, "indexing");
    return registerFile(run, next);
  }

  // Validate the AI configuration once (cached) before any drawing is sent.
  const aiWork = sheets.some(
    (s) =>
      s.indexStatus === "pending" ||
      (s.indexStatus === "done" &&
        (s.legendStatus === "pending" || s.planStatus === "pending")),
  );
  if (aiWork) {
    const stop = await preflight(run);
    if (stop) return stop;
  }

  // A: index pages in chunks.
  const pendingIndex = sheets.filter((s) => s.indexStatus === "pending");
  if (pendingIndex.length) {
    await setStatus(run.id, "indexing");
    const fileId = pendingIndex[0].fileId;
    const chunk = pendingIndex
      .filter((s) => s.fileId === fileId)
      .slice(0, INDEX_CHUNK);
    return indexChunk(run, chunk);
  }

  // B: legends / schedules / risers / notes. Pages with nothing to read are
  // skipped in bulk; the rest are read a few at a time in parallel.
  sheets = await sheetsOf(run.id);
  const pendingLegends = sheets.filter(
    (s) => s.indexStatus === "done" && s.legendStatus === "pending",
  );
  if (pendingLegends.length) {
    await setStatus(run.id, "reading_legends");
    const toRead = pendingLegends.filter(needsLegendRead);
    if (toRead.length === 0) {
      const outcomes: AdvanceOutcome[] = [];
      for (const s of pendingLegends) outcomes.push(await readLegend(run, s));
      return mergeOutcomes(outcomes);
    }
    return runParallel(
      toRead.slice(0, PARALLEL_UNITS).map((s) => () => readLegend(run, s)),
    );
  }

  // C: plans.
  const pendingPlans = sheets.filter(
    (s) => s.indexStatus === "done" && s.planStatus === "pending",
  );
  if (pendingPlans.length) {
    const skip = pendingPlans.filter((s) => !wantsPlan(s, disciplines));
    if (skip.length) {
      for (const s of skip) {
        await updateSheet(s.id, {
          planStatus: "skipped",
          provenance: stageProvenance(s.provenance, "plan", {
            skippedReason:
              "Not a floor plan in the selected scope; not counted as installed equipment.",
          }),
        });
      }
      return {
        status: "analysing_plans",
        did: `Skipped page(s) ${skip.map((s) => s.pageNumber).join(", ")} (not a plan in the selected scope).`,
        done: false,
      };
    }
    await setStatus(run.id, "analysing_plans");
    return runParallel(
      pendingPlans
        .slice(0, PARALLEL_UNITS)
        .map((s) => () => readPlan(run, s, sheets)),
    );
  }

  // D–G: build and check, in code — but only when something was read.
  sheets = await sheetsOf(run.id);
  const outcome = decideRunOutcome(sheets);
  if (!outcome.build) {
    await setStatus(run.id, "checking");
    await checkRun(run);
    await setStatus(run.id, "failed", outcome.reason);
    return {
      status: "failed",
      did: outcome.reason ?? "Nothing was read.",
      done: true,
    };
  }
  await setStatus(run.id, "building");
  await buildRows(run);
  await setStatus(run.id, "checking");
  const sheetPartial = await checkRun(run);
  const partial = sheetPartial || outcome.status === "partial";
  await setStatus(run.id, partial ? "partial" : "ready");
  return {
    status: partial ? "partial" : "ready",
    did: partial
      ? "Built the estimate from the sheets that were read; some sheets were not fully read."
      : outcome.plansWanted === 0
        ? "Analysed the set: no plan sheets in the selected scope, so there is nothing to count."
        : "Built the estimate.",
    done: true,
  };
}

/** Sheets read at the same time within one step (legends and plans). */
const PARALLEL_UNITS = 3;

function mergeOutcomes(outcomes: AdvanceOutcome[]): AdvanceOutcome {
  const waits = outcomes
    .map((o) => o.waitMs)
    .filter((w): w is number => w !== undefined);
  return {
    status: outcomes[outcomes.length - 1].status,
    did: outcomes.map((o) => o.did).join(" "),
    done: false,
    waitMs: waits.length ? Math.max(...waits) : undefined,
  };
}

/**
 * Run independent sheet reads together. Each unit checkpoints its own sheet,
 * so a run-wide (fatal) error is rethrown only after every unit has settled.
 */
async function runParallel(
  units: (() => Promise<AdvanceOutcome>)[],
): Promise<AdvanceOutcome> {
  const settled = await Promise.allSettled(units.map((u) => u()));
  const rejected = settled.find((r) => r.status === "rejected");
  if (rejected) throw (rejected as PromiseRejectedResult).reason;
  return mergeOutcomes(
    settled.map((r) => (r as PromiseFulfilledResult<AdvanceOutcome>).value),
  );
}

function wantsPlan(s: SheetRow, disciplines: Discipline[]): boolean {
  if (s.kind !== "plan") return false;
  // A plan with no clear discipline, or a combined sheet, is read; the model
  // reports each count's discipline and the build keeps the selected ones.
  if (!s.discipline || ["general", "other"].includes(s.discipline)) return true;
  return (disciplines as string[]).includes(s.discipline);
}

async function registerFile(run: Run, fileId: number): Promise<AdvanceOutcome> {
  const { MAX_PDF_BYTES, MAX_PDF_PAGES } = await import("./ai");
  const { readPdfInfo } = await import("@/lib/takeoff/pdfInfo");
  const d = await db();
  const { takeoffSheets, takeoffIssues, files } = await import(
    "@/server/db/schema"
  );
  const { eq } = await import("drizzle-orm");
  const [file] = await d.select().from(files).where(eq(files.id, fileId));
  const { bytes, hash } = await fileBytes(fileId);
  if (bytes.byteLength > MAX_PDF_BYTES) {
    throw new Error(
      `“${file?.filename}” is larger than ${MAX_PDF_BYTES / 1024 / 1024} MB — split the set and try again. Nothing was read.`,
    );
  }
  const info = readPdfInfo(bytes);
  let pageCount: number;
  if (info.ok) {
    pageCount = info.pageCount;
  } else if (info.pageCountGuess) {
    pageCount = info.pageCountGuess;
    await d.insert(takeoffIssues).values({
      runId: run.id,
      kind: "page_count_unverified",
      severity: "review",
      message: `“${file?.filename}”: ${info.reason} The page count (${pageCount}) could not be independently confirmed.`,
    });
  } else {
    throw new Error(
      `“${file?.filename}” could not be opened as a PDF: ${info.reason}`,
    );
  }
  if (pageCount > MAX_PDF_PAGES) {
    throw new Error(
      `“${file?.filename}” has ${pageCount} pages; the limit is ${MAX_PDF_PAGES} per file. Split the set — no pages were skipped silently.`,
    );
  }
  const pages = info.ok ? info.pages : [];
  await d
    .insert(takeoffSheets)
    .values(
      Array.from({ length: pageCount }, (_, i) => ({
        runId: run.id,
        fileId,
        fileHash: hash,
        pageNumber: i + 1,
        widthPt: pages[i]?.widthPt ?? null,
        heightPt: pages[i]?.heightPt ?? null,
        orientation: pages[i]?.orientation ?? null,
      })),
    )
    .onConflictDoNothing();
  return {
    status: "indexing",
    did: `Registered ${pageCount} page(s) of “${file?.filename}”.`,
    done: false,
  };
}

async function indexChunk(
  run: Run,
  chunk: SheetRow[],
): Promise<AdvanceOutcome> {
  const { callStage, promptFingerprint } = await import("./ai");
  const { bytes, hash } = await fileBytes(chunk[0].fileId);
  const fp = await promptFingerprint("takeoff_index");
  const pages = chunk.map((s) => s.pageNumber);
  // Attach only these pages; positions map back to original page numbers.
  const { subsetPdf } = await import("@/lib/takeoff/est/pages");
  const sub = await subsetPdf(bytes, pages);
  const b64 = Buffer.from(sub.bytes).toString("base64");
  const positions = pages.map((_, i) => i + 1);
  const used = Math.max(...chunk.map((s) => s.attempts));
  try {
    const { value, fromCache } = await cached(
      cacheKey(["index-subset-v3", hash, pages.join(","), fp.hash]),
      { ownerKey: run.ownerKey, projectId: run.projectId },
      async () =>
        (
          await callStage({
            promptKey: "takeoff_index",
            prompt: fp.prompt,
            pdfBase64: b64,
            instruction: `This PDF holds ${pages.length} page(s) extracted from a larger drawing set. Index every page of THIS PDF. Use pageNumber = the page's position in this PDF (1–${pages.length}). Return exactly one entry per page.`,
            schema: indexResponseSchema.refine(
              (result) =>
                result.pages.length === positions.length &&
                new Set(result.pages.map((p) => p.pageNumber)).size ===
                  positions.length &&
                result.pages.every((p) => positions.includes(p.pageNumber)),
              "Return exactly one index entry per requested PDF page, with no missing or duplicate pages.",
            ),
            refId: `run-${run.id}-index-${pages[0]}`,
            budget: MAX_CALLS_PER_UNIT - used,
          })
        ).data,
    );
    const byPage = new Map<number, IndexPage>(
      value.pages.map((p) => [
        sub.map[p.pageNumber] ?? -1,
        { ...p, pageNumber: sub.map[p.pageNumber] ?? -1 },
      ]),
    );
    let missing = 0;
    for (const s of chunk) {
      const p = byPage.get(s.pageNumber);
      if (!p) {
        missing++;
        const attempts = s.attempts + 1;
        const gaveUp = attempts >= MAX_CALLS_PER_UNIT;
        const info = makeErrorInfo("malformed_output", {
          stage: "takeoff_index",
          model: fp.model,
          attempts,
          message: "The AI did not return this page in the sheet index.",
        });
        await updateSheet(s.id, {
          attempts,
          indexStatus: gaveUp ? "failed" : "pending",
          legendStatus: gaveUp ? "blocked" : s.legendStatus,
          planStatus: gaveUp ? "blocked" : s.planStatus,
          error: info.message,
          errorDetail: JSON.stringify(info),
        });
        continue;
      }
      const bld = buildingFromDrawingNumber(p.drawingNumberField);
      await updateSheet(s.id, {
        sheetLabel: p.sheetLabel,
        sheetKey: normalizeSheetId(p.sheetLabel) || null,
        building: bld.building,
        buildingEvidence: bld.evidence,
        drawingNumberField: p.drawingNumberField ?? null,
        issueBlockText: p.issueBlockText ?? null,
        identityVersion: SHEET_IDENTITY_VERSION,
        title: p.title,
        discipline: p.discipline,
        kind: p.readable ? p.kind : "other",
        floor: p.floor,
        revision: p.revision,
        revisionDate: p.revisionDate,
        scaleText: p.scaleText,
        scaleNone: p.scaleNone,
        contents: JSON.stringify(p.contents),
        references: JSON.stringify(p.references),
        indexStatus: "done",
        error: p.readable
          ? null
          : (p.note ?? "Page is not readable as a drawing."),
        errorDetail: null,
        provenance: stageProvenance(s.provenance, "index", {
          model: fp.model,
          promptHash: fp.hash,
          fromCache,
        }),
        // Unreadable pages are not analysed further — and say so.
        legendStatus: p.readable ? "pending" : "blocked",
        planStatus: p.readable ? "pending" : "blocked",
        fromCache,
        attempts: 0,
      });
    }
    return {
      status: "indexing",
      did: `Indexed page(s) ${pages.join(", ")}${missing ? ` — ${missing} not returned, will retry` : ""}.`,
      done: false,
    };
  } catch (err) {
    const { info, fatal } = unitError(err, "takeoff_index");
    // A configuration error is run-wide: stop without touching the sheets.
    if (fatal) throw err;
    for (const s of chunk) {
      const attempts = s.attempts + Math.max(1, info.attempts);
      const gaveUp = !info.retryable || attempts >= MAX_CALLS_PER_UNIT;
      await updateSheet(s.id, {
        attempts,
        indexStatus: gaveUp ? "failed" : "pending",
        error: info.message,
        errorDetail: JSON.stringify({ ...info, attempts }),
        // Never attempted because indexing failed: blocked, not failed.
        legendStatus: gaveUp ? "blocked" : "pending",
        planStatus: gaveUp ? "blocked" : "pending",
      });
    }
    return {
      status: "indexing",
      did: `Could not index pages ${pages.join(", ")}: ${info.message}`,
      done: false,
      waitMs: info.retryable
        ? (await import("@/lib/takeoff/aiErrors")).retryDelayMs(
            1,
            info.retryAfterSec,
          )
        : undefined,
    };
  }
}

function needsLegendRead(s: SheetRow): boolean {
  const k = s.kind as SheetKind | null;
  if (
    k &&
    ["legend", "schedule", "riser", "notes", "cover", "detail"].includes(k)
  )
    return true;
  const contents = (JSON.parse(s.contents) as string[]).join(" ");
  return /legend|schedule|riser|symbol|general note|one.?line/i.test(contents);
}

async function readLegend(run: Run, s: SheetRow): Promise<AdvanceOutcome> {
  if (!needsLegendRead(s)) {
    await updateSheet(s.id, {
      legendStatus: "skipped",
      provenance: stageProvenance(s.provenance, "legend", {
        skippedReason:
          "Sheet inventory identified no legend, schedule, riser, or general notes on this page.",
      }),
    });
    return {
      status: "reading_legends",
      did: `Page ${s.pageNumber} has no legend or schedule.`,
      done: false,
    };
  }
  const { callStage, promptFingerprint } = await import("./ai");
  const { bytes, hash } = await fileBytes(s.fileId);
  const fp = await promptFingerprint("takeoff_legend");
  // Only this page is attached — never the whole set.
  const { subsetPdf } = await import("@/lib/takeoff/est/pages");
  const b64 = Buffer.from(
    (await subsetPdf(bytes, [s.pageNumber])).bytes,
  ).toString("base64");
  try {
    const { value, fromCache } = await cached(
      cacheKey(["legend-page-v2", hash, s.pageNumber, fp.hash]),
      { ownerKey: run.ownerKey, projectId: run.projectId },
      async () =>
        (
          await callStage({
            promptKey: "takeoff_legend",
            prompt: fp.prompt,
            pdfBase64: b64,
            instruction: `This PDF is original page ${s.pageNumber} (sheet ${s.sheetLabel ?? "unlabelled"}) of a larger set. Extract its legends, schedules, risers, feeders, stated quantity tables, "provide (n)" notes and scope notes, including alternate (EC-#, Alternate No.#) scope.`,
            schema: legendResponseSchema,
            refId: `run-${run.id}-legend-${s.pageNumber}`,
            budget: MAX_CALLS_PER_UNIT - s.attempts,
          })
        ).data,
    );
    await updateSheet(s.id, {
      legendResult: JSON.stringify(value),
      legendStatus: "done",
      fromCache,
      error: null,
      errorDetail: null,
      attempts: 0,
      provenance: stageProvenance(s.provenance, "legend", {
        model: fp.model,
        promptHash: fp.hash,
        fromCache,
      }),
    });
    return {
      status: "reading_legends",
      did: `Read legends on ${s.sheetLabel ?? `page ${s.pageNumber}`}: ${value.symbols.length} symbol(s), ${value.feeders.length} feeder(s).`,
      done: false,
    };
  } catch (err) {
    return failUnit(s, "legendStatus", err, "takeoff_legend");
  }
}

async function failUnit(
  s: SheetRow,
  field: "legendStatus" | "planStatus",
  err: unknown,
  stage: TakeoffStageKey,
): Promise<AdvanceOutcome> {
  const { info, fatal } = unitError(err, stage);
  if (fatal) throw err;
  const attempts = s.attempts + Math.max(1, info.attempts);
  const failed = !info.retryable || attempts >= MAX_CALLS_PER_UNIT;
  await updateSheet(s.id, {
    attempts: failed ? 0 : attempts,
    [field]: failed ? "failed" : "pending",
    error: info.message,
    errorDetail: JSON.stringify({ ...info, attempts }),
  });
  const { retryDelayMs } = await import("@/lib/takeoff/aiErrors");
  return {
    status: field === "legendStatus" ? "reading_legends" : "analysing_plans",
    did: `${s.sheetLabel ?? `Page ${s.pageNumber}`}: ${info.message}${failed ? " (gave up)" : " (will retry)"}`,
    done: false,
    waitMs:
      !failed && info.retryable
        ? retryDelayMs(1, info.retryAfterSec)
        : undefined,
  };
}

async function symbolContext(sheets: SheetRow[]): Promise<string> {
  const lines: string[] = [];
  for (const s of sheets) {
    if (!s.legendResult) continue;
    const r = JSON.parse(s.legendResult) as LegendResponse;
    for (const y of r.symbols) {
      lines.push(
        `- ${y.tag}${y.variant ? ` [${y.variant}]` : ""} (${y.discipline}, ${y.condition}): ${y.description}${y.mounting ? `; ${y.mounting}` : ""}`,
      );
    }
    for (const n of r.scopeNotes)
      lines.push(
        `- NOTE (${s.sheetLabel ?? s.pageNumber}): ${n.text} → ${n.effect}`,
      );
  }
  return lines.length
    ? lines.slice(0, 600).join("\n")
    : "(No legend was found in the set — describe unmapped symbols and mark them ambiguous.)";
}

async function readPlan(
  run: Run,
  s: SheetRow,
  sheets: SheetRow[],
): Promise<AdvanceOutcome> {
  const { callStage, promptFingerprint } = await import("./ai");
  const { hash, bytes } = await fileBytes(s.fileId);
  const fp = await promptFingerprint("takeoff_plan");
  const mapping = await symbolContext(sheets);
  const { tiledPagePdf } = await import("./tiles");
  // Large sheets are read as zoomed tiles so small device symbols are legible.
  const tiled = await tiledPagePdf(bytes, s.pageNumber);
  const sheetName = `sheet ${s.sheetLabel ?? "unlabelled"}, ${s.title ?? ""}, ${s.floor ?? "floor unknown"}`;
  const instruction = tiled
    ? `This PDF is ONE drawing sheet (${sheetName}), split for legibility. Page 1 is the whole sheet, for orientation only — do NOT count from page 1. Pages 2–${tiled.tiles + 1} are ${tiled.tiles} zoomed tiles of that same sheet in reading order (${tiled.rows} rows × ${tiled.cols} columns, top-left first) that OVERLAP their neighbours by a narrow strip. Count every device symbol and return the TOTAL for the sheet. A symbol inside an overlap strip appears on two tiles — count it once, on the tile where it is fully visible, and give its box relative to the whole sheet so duplicates can be checked. Go tile by tile and include receptacles, switches, junction boxes, detectors, horn/strobes, pull stations, data/telecom outlets, exit/emergency lights and every lettered or tagged fixture. Only report a region as unread if it is still illegible on the zoomed tile. You may return one count entry per symbol per tile (set region to "tile N"); entries are summed. Give every box relative to the WHOLE sheet (page 1), not the tile.\n\nProject symbol mapping (from this set's legends):\n${mapping}`
    : `Count devices on PDF page ${s.pageNumber} ONLY (${sheetName}).\n\nProject symbol mapping (from this set's legends):\n${mapping}`;
  try {
    const { value, fromCache } = await cached(
      cacheKey([
        tiled ? `plan-tiled-${tiled.cols}x${tiled.rows}` : "plan",
        hash,
        s.pageNumber,
        fp.hash,
        sha256(mapping),
      ]),
      { ownerKey: run.ownerKey, projectId: run.projectId },
      async () =>
        (
          await callStage({
            promptKey: "takeoff_plan",
            prompt: fp.prompt,
            // Never the whole set: tiles, or this one page when it is small.
            pdfBase64:
              tiled?.b64 ??
              Buffer.from(
                (
                  await (
                    await import("@/lib/takeoff/est/pages")
                  ).subsetPdf(bytes, [s.pageNumber])
                ).bytes,
              ).toString("base64"),
            instruction,
            schema: planResponseSchema,
            refId: `run-${run.id}-plan-${s.pageNumber}`,
            budget: MAX_CALLS_PER_UNIT - s.attempts,
          })
        ).data,
    );
    await updateSheet(s.id, {
      planResult: JSON.stringify(value),
      planStatus: "done",
      fromCache,
      attempts: 0,
      errorDetail: null,
      provenance: stageProvenance(s.provenance, "plan", {
        model: fp.model,
        promptHash: fp.hash,
        fromCache,
      }),
      error: value.complete
        ? null
        : `Not fully read: ${value.unreadRegions.join("; ") || "model reported an incomplete read"}`,
    });
    return {
      status: "analysing_plans",
      did: `Analysed ${s.sheetLabel ?? `page ${s.pageNumber}`}: ${value.counts.length} count group(s)${value.complete ? "" : " — partly unreadable"}.`,
      done: false,
    };
  } catch (err) {
    return failUnit(s, "planStatus", err, "takeoff_plan");
  }
}

// ─── build (D–F) ────────────────────────────────────────────────────────────

type SymbolInfo = {
  description: string;
  manufacturer: string | null;
  model: string | null;
  rating: string | null;
  mounting: string | null;
  category: string | null;
  sheetLabel: string | null;
};

const SHEET_ISSUE_KINDS = [
  "duplicate_sheet",
  "stale_issue_decision",
  "legacy_identity",
];

/** Regenerates the sheet-issue review items from the current evidence. */
async function writeSheetIssueFlags(
  run: Run,
  sheets: SheetCopyInfo[],
  decisions: IssueDecision[],
) {
  const d = await db();
  const S = await import("@/server/db/schema");
  const { and, eq, inArray } = await import("drizzle-orm");
  await d
    .delete(S.takeoffIssues)
    .where(
      and(
        eq(S.takeoffIssues.runId, run.id),
        inArray(S.takeoffIssues.kind, SHEET_ISSUE_KINDS),
      ),
    );
  const { groups } = resolveSheetCopies(sheets, decisions);
  const rows: (typeof S.takeoffIssues.$inferInsert)[] = [];
  for (const g of groups) {
    if (g.decision?.state === "stale")
      rows.push({
        runId: run.id,
        kind: "stale_issue_decision",
        severity: "blocker",
        sheetId: g.candidates[0]?.sheetId ?? null,
        message: `The saved choice for ${g.sheetLabel}${g.building ? ` (${g.building})` : ""} no longer matches its copies — the evidence changed. Choose the valid copy again.`,
      });
    if (g.status === "unresolved")
      rows.push({
        runId: run.id,
        kind: "duplicate_sheet",
        severity: "blocker",
        sheetId: g.candidates[0]?.sheetId ?? null,
        message: g.why,
      });
  }
  if (sheets.some((x) => x.identityVersion === null))
    rows.push({
      runId: run.id,
      kind: "legacy_identity",
      severity: "review",
      message:
        "Some sheets were read before building identity was captured, so their building is unknown (none was assumed). Re-read those sheets to attribute buildings; repeated sheet numbers among them stay unresolved until you choose the valid copy.",
    });
  if (rows.length) await d.insert(S.takeoffIssues).values(rows);
}

export async function buildRows(run: Run): Promise<void> {
  const d = await db();
  const S = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const sheets = await sheetsOf(run.id);
  const disciplines = new Set(JSON.parse(run.disciplines) as Discipline[]);

  // Symbols (rebuilt from checkpoints — idempotent).
  await d.delete(S.takeoffSymbols).where(eq(S.takeoffSymbols.runId, run.id));
  const symbols = new Map<string, SymbolInfo>();
  /** Same building + key defined two different ways: applicability unresolved. */
  const conflictingSymbols = new Set<string>();
  const symbolRows: (typeof S.takeoffSymbols.$inferInsert)[] = [];
  const feeders: { obs: FeederObs; sheet: SheetRow }[] = [];
  for (const s of sheets) {
    if (!s.legendResult) continue;
    const r = JSON.parse(s.legendResult) as LegendResponse;
    for (const y of r.symbols) {
      // Legend scope = the legend sheet's building: AMS D1 ≠ CRES D1.
      const key = `${s.building ?? ""}#${y.discipline}|${symbolKeyOf(y.tag, y.variant)}|${y.condition}`;
      const prev = symbols.get(key);
      if (!prev) {
        symbols.set(key, { ...y, sheetLabel: s.sheetLabel });
      } else if (
        prev.description.trim().toUpperCase() !==
          y.description.trim().toUpperCase() ||
        (prev.model ?? "") !== (y.model ?? "")
      ) {
        conflictingSymbols.add(key);
      }
      symbolRows.push({
        runId: run.id,
        sheetId: s.id,
        tag: y.tag,
        symbolKey: symbolKeyOf(y.tag, y.variant),
        description: y.description,
        discipline: y.discipline,
        category: y.category,
        manufacturer: y.manufacturer,
        model: y.model,
        rating: y.rating,
        mounting: y.mounting,
        condition: y.condition,
        variant: y.variant,
        notes: y.notes,
        sourceKind: y.sourceKind,
      });
    }
    for (const f of r.feeders) feeders.push({ obs: f, sheet: s });
  }
  if (symbolRows.length) await d.insert(S.takeoffSymbols).values(symbolRows);
  const legendBuildings = new Set(
    sheets.filter((x) => x.legendResult).map((x) => x.building ?? ""),
  );
  const planBuildings = new Set(sheets.map((x) => x.building ?? ""));
  /**
   * The definition that applies on a sheet of `building`: its own building's
   * legend; an unscoped legend only when no legend names a building and the
   * run has at most one building. Never another building's legend. A key
   * with conflicting definitions in that scope resolves to nothing.
   */
  const symbolFor = (
    building: string | null,
    key: string,
  ): SymbolInfo | undefined => {
    const own = `${building ?? ""}#${key}`;
    if (symbols.has(own))
      return conflictingSymbols.has(own) ? undefined : symbols.get(own);
    const shared = `#${key}`;
    const unscopedOnly = [...legendBuildings].every((b) => b === "");
    const oneBuilding = [...planBuildings].filter((b) => b !== "").length <= 1;
    if (building && unscopedOnly && oneBuilding && symbols.has(shared))
      return conflictingSymbols.has(shared) ? undefined : symbols.get(shared);
    return undefined;
  };

  // Detections from plan checkpoints (deterministic ids → retry-safe).
  await d
    .delete(S.takeoffDetections)
    .where(eq(S.takeoffDetections.runId, run.id));
  const detections: (DetectionInput & {
    note: string | null;
    unmapped: boolean;
  })[] = [];
  for (const s of sheets) {
    if (!s.planResult) continue;
    const r = JSON.parse(s.planResult) as PlanResponse;
    r.counts.forEach((c, i) => {
      if (!disciplines.has(c.discipline)) return;
      const symbolKey = symbolKeyOf(c.tag, c.variant);
      const mapped =
        !!symbolFor(
          s.building,
          `${c.discipline}|${symbolKey}|${c.condition}`,
        ) || !!symbolFor(s.building, `${c.discipline}|${symbolKey}|new`);
      detections.push({
        id: stableId("d", run.id, s.id, i, symbolKey),
        sheetId: s.id,
        sheetLabel: s.sheetLabel,
        sheetKey: s.sheetKey ?? `${s.fileId}:${s.pageNumber}`,
        building: s.building ?? null,
        fileHash: s.fileHash,
        page: s.pageNumber,
        issueBlockText: s.issueBlockText,
        identityVersion: s.identityVersion ?? null,
        revision: s.revision,
        revisionDate: s.revisionDate,
        sheetKind: (s.kind ?? "other") as SheetKind,
        floor: s.floor,
        symbolKey,
        tag: c.tag,
        discipline: c.discipline,
        condition: c.condition,
        region: c.region,
        qty: c.qty,
        unit: "EA",
        basis: c.qty === null ? "unknown" : "counted",
        context: c.context,
        ambiguous: c.ambiguous || !mapped,
        locator: c.box,
        note: c.note,
        unmapped: !mapped,
      });
    });
    for (const f of r.feeders) feeders.push({ obs: f, sheet: s });
  }
  const sheetInfos: SheetCopyInfo[] = sheets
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
  const issueDecisions = JSON.parse(run.decisions || "[]") as IssueDecision[];
  const decisions = decideDetections(detections, {
    sheets: sheetInfos,
    issueDecisions,
  });
  await writeSheetIssueFlags(run, sheetInfos, issueDecisions);
  const aggregated = aggregateDetections(detections, decisions);

  // Rates.
  const rates: RateRecord[] = (
    await d
      .select()
      .from(S.takeoffRates)
      .where(eq(S.takeoffRates.runId, run.id))
  ).map((r) => ({
    id: r.id,
    tab: r.tab,
    description: r.description,
    unit: r.unit,
    materialRate: r.materialRate,
    laborHours: r.laborHours,
    isPlaceholder: r.isPlaceholder,
    sourceLabel: `${r.sourceLabel} row ${r.sourceRow}`,
    csi: r.csi,
    referenceQty: r.referenceQty,
  }));
  const rateById = new Map(
    rates.map((r) => [
      r.id,
      r as RateRecord & { csi: string | null; referenceQty: number | null },
    ]),
  );

  const catalogueIndex =
    run.rateSource === "catalogue"
      ? await (await import("./catalogueIndex")).loadCatalogueIndex()
      : null;
  // An explicitly selected project cost book takes over rate resolution.
  const costBook = run.projectId
    ? await (await import("@/server/costBook/store")).projectCostBook(
        run.projectId,
      )
    : null;
  const resolver = costBook ? await import("@/lib/costBook/resolve") : null;

  type Proposed = typeof S.takeoffRows.$inferInsert;
  const proposed: Proposed[] = [];
  const rowIdByKey = new Map<string, string>();
  let order = 0;

  const priced = (
    tab: Discipline,
    description: string,
    unit: string,
    extra: {
      manufacturer?: string | null;
      model?: string | null;
      spec?: string | null;
      condition?: string;
      family?: string | null;
      category?: string | null;
      size?: import("@/lib/costBook/parse").SizeInfo | null;
    },
  ) => {
    if (costBook && resolver) {
      const action =
        extra.condition === "demolish"
          ? ("remove" as const)
          : extra.condition === "relocated"
            ? ("relocate" as const)
            : extra.condition === "existing"
              ? null
              : ("install" as const);
      // Explicit category from the legend's own category field and
      // definition text, then the discipline; never "has a definition".
      const disciplineCat =
        tab === "fire_alarm"
          ? ("fire_alarm" as const)
          : tab === "communications"
            ? ("communications" as const)
            : null;
      const category =
        extra.family !== undefined
          ? null
          : categoryOf({
              trade: tab,
              description,
              field: extra.category ?? null,
              sourceCategory: disciplineCat,
            });
      const system = category
        ? systemOfCategory(category)
        : resolver.systemForTrade(tab);
      const installFamily =
        extra.family !== undefined
          ? extra.family
          : resolver.familyFor({ description, unit, category });
      const family = action
        ? resolver.actionFamilyFor({ action, system, installFamily, unit })
        : null;
      const r = action
        ? resolver.resolveRate(
            {
              unit,
              system,
              action,
              family,
              size: extra.size ?? resolver.sizeFor(installFamily, description),
              description,
              projectId: run.projectId,
            },
            costBook.entries,
            costBook.company,
          )
        : null;
      const ok = r?.status === "matched";
      return {
        materialRate: ok ? r.material : null,
        laborHours: ok ? r.laborHours : null,
        rateSource: ok
          ? `${r.ref} (historical starter data, requires review)`
          : null,
        rateStatus: ok
          ? ("matched" as const)
          : r?.status === "ambiguous"
            ? ("ambiguous" as const)
            : ("unmatched" as const),
        rateCandidates: JSON.stringify(
          r ? [{ costBook: r.ref, reasons: r.reasons }] : [],
        ),
        csi: ok ? (r.entry?.csi ?? null) : null,
        referenceQty: null,
        reasons: (ok && r.material !== null && r.laborHours !== null
          ? []
          : ["missing_rate"]) as ReviewReason[],
      };
    }
    if (catalogueIndex) {
      // Shared catalogue: prefill the best unit-compatible candidate. It is
      // "matched" only when clearly best; otherwise it stays "ambiguous" so
      // the reviewer still confirms it in the picker.
      const cm = matchCatalogueRate(
        { tab, description, unit, ...extra },
        catalogueIndex,
      );
      const best = cm.candidates.find((c) => c.unitCompatible);
      return {
        materialRate: best?.materialRate ?? null,
        laborHours: best?.laborHours ?? null,
        rateSource: best ? catalogueRateSourceString(best.catalogue) : null,
        rateStatus: best?.recommended ? ("matched" as const) : cm.status,
        rateCandidates: JSON.stringify(cm.candidates),
        csi: null,
        referenceQty: null,
        reasons: best?.recommended ? [] : cm.reasons,
      };
    }
    const m = matchRate({ tab, description, unit, ...extra }, rates);
    const chosen = m.chosen ? rateById.get(m.chosen.rateId) : undefined;
    return {
      materialRate: chosen?.materialRate ?? null,
      laborHours: chosen?.laborHours ?? null,
      rateSource: chosen
        ? `${chosen.sourceLabel} (supplied estimating input)`
        : null,
      rateStatus: m.status,
      rateCandidates: JSON.stringify(m.candidates),
      csi: chosen?.csi ?? null,
      referenceQty: chosen?.referenceQty ?? null,
      reasons: (chosen &&
      (chosen.materialRate === null || chosen.laborHours === null)
        ? [...m.reasons, "missing_rate" as const]
        : m.reasons) as ReviewReason[],
    };
  };

  for (const a of aggregated) {
    const info =
      symbolFor(a.building, `${a.discipline}|${a.symbolKey}|${a.condition}`) ??
      symbolFor(a.building, `${a.discipline}|${a.symbolKey}|new`);
    const defConflict = [
      `${a.building ?? ""}#${a.discipline}|${a.symbolKey}|${a.condition}`,
      `${a.building ?? ""}#${a.discipline}|${a.symbolKey}|new`,
    ].some((k) => conflictingSymbols.has(k));
    const description =
      (info?.description ??
        (defConflict
          ? `Symbol “${a.symbolKey}” — conflicting legend definitions${a.building ? ` for ${a.building}` : ""}`
          : `Unmapped symbol “${a.symbolKey}”`)) +
      (a.condition !== "new" ? ` (${a.condition})` : "");
    const p = priced(a.discipline, description, a.unit, {
      manufacturer: info?.manufacturer,
      model: info?.model,
      spec: info?.rating,
      condition: a.condition,
      category: info?.category ?? null,
    });
    const reasons = new Set<ReviewReason>([...a.reasons, ...p.reasons]);
    if (!info)
      reasons.add(defConflict ? "ambiguous_symbol" : "unmapped_symbol");
    if (p.referenceQty !== null && a.qty !== null && p.referenceQty !== a.qty)
      reasons.add("differs_from_reference");
    const id = stableId("r", run.id, a.rowKey);
    rowIdByKey.set(a.rowKey, id);
    const row: Proposed = {
      id,
      runId: run.id,
      rowKey: a.rowKey,
      building: a.building,
      itemKind:
        a.discipline === "electrical" &&
        a.unit === "EA" &&
        ["lighting fixture", "luminaire", "light fixture"].includes(
          info?.category?.trim().toLowerCase() ?? "",
        )
          ? "fixture"
          : "equipment",
      tab: a.discipline,
      sortOrder: ++order,
      csi: p.csi,
      dwg: a.sheetLabels.join(", ") || null,
      details:
        [
          a.building ? `Building ${a.building}` : null,
          info?.category,
          a.floors.join(", "),
        ]
          .filter(Boolean)
          .join(" · ") || null,
      description,
      manufacturer: info?.manufacturer ?? null,
      model: info?.model ?? null,
      spec: [info?.rating, info?.mounting].filter(Boolean).join("; ") || null,
      floor: a.floors.join(", ") || null,
      unit: a.unit,
      qty: a.qty,
      qtyBasis: a.basis,
      calc: null,
      calcText:
        a.calcText + (a.qty === null ? ` (known so far: ${a.knownQty})` : ""),
      materialRate: p.materialRate,
      laborHours: p.laborHours,
      rateSource: p.rateSource,
      rateStatus: p.rateStatus,
      rateCandidates: p.rateCandidates,
      referenceQty: p.referenceQty,
      assumptions: null,
      reviewReasons: JSON.stringify([...reasons]),
      reviewStatus: "proposed",
      original: "",
    };
    row.original = JSON.stringify({
      ...row,
      original: undefined,
      symbolKey: a.symbolKey,
      detectionIds: a.detectionIds,
    });
    proposed.push(row);
  }

  // Feeders: dedupe the same feeder seen on a riser and a plan, then calculate.
  // Same run only with compatible building + BOTH endpoints + sets +
  // conductors + raceway; a feeder with an unknown endpoint is never merged
  // (normal → ATS-1 and generator → ATS-1 stay separate).
  const { feederMergeKey, conductorComposition } = await import(
    "@/lib/takeoff/evidence/feeders"
  );
  const feederByKey = new Map<string, { obs: FeederObs; sheets: SheetRow[] }>();
  let unkeyed = 0;
  for (const f of feeders) {
    const key =
      feederMergeKey({ ...f.obs, building: f.sheet.building ?? null }) ??
      `unmatched-${++unkeyed}|${f.sheet.building ?? ""}|${f.obs.from ?? "?"}|${f.obs.to ?? "?"}`;
    const prev = feederByKey.get(key);
    if (!prev) feederByKey.set(key, { obs: f.obs, sheets: [f.sheet] });
    else {
      prev.sheets.push(f.sheet);
      // Keep the most informative observation.
      const score = (o: FeederObs) =>
        Object.values(o).filter((v) => v !== null).length;
      if (score(f.obs) > score(prev.obs)) prev.obs = f.obs;
    }
  }
  if (disciplines.has("electrical")) {
    for (const [key, { obs, sheets: fs }] of feederByKey) {
      const calc: FeederCalc = {
        kind: "feeder",
        from: obs.from,
        to: obs.to,
        sets: obs.sets,
        conductorsPerSet: obs.conductorsPerSet,
        phasePerSet: conductorComposition(obs.note).phase,
        neutralPerSet: conductorComposition(obs.note).neutral,
        conductorSize: obs.conductorSize,
        conductorMaterial: obs.conductorMaterial,
        groundSize: obs.groundSize,
        groundsPerSet: obs.groundSize ? (obs.groundsPerSet ?? null) : null,
        conduitSize: obs.conduitSize,
        conduitType: obs.conduitType,
        routeLengthFt: obs.statedLengthFt,
        lengthBasis: obs.statedLengthFt === null ? "unknown" : "stated",
        allowanceFt: 0,
        allowanceNote: null,
        sourceScaleNone: fs.every((s) => s.scaleNone),
      };
      proposed.push(
        ...feederRows(
          run.id,
          key,
          calc,
          fs.map((s) => s.sheetLabel ?? `p${s.pageNumber}`),
          priced,
          () => ++order,
        ),
      );
    }
  }

  // Quotation placeholders from the template: visible, never $0.
  for (const r of rates as (RateRecord & { csi: string | null })[]) {
    if (!r.isPlaceholder) continue;
    const tab = (r.tab as Discipline | null) ?? "electrical";
    if (!disciplines.has(tab)) continue;
    const rowKey = `placeholder|${r.id}`;
    const id = stableId("r", run.id, rowKey);
    const row: Proposed = {
      id,
      runId: run.id,
      rowKey,
      tab,
      sortOrder: ++order,
      csi: r.csi,
      dwg: null,
      details: "Quotation placeholder from template",
      description: r.description,
      unit: "LS",
      qty: 1,
      qtyBasis: "reference",
      calcText: "1 LS — supply priced by a separate quotation",
      materialRate: null,
      laborHours: r.laborHours,
      rateSource: `${r.sourceLabel} — template value ${r.materialRate ?? "blank"} treated as a placeholder, not a price`,
      rateStatus: "placeholder",
      rateCandidates: "[]",
      referenceQty: null,
      assumptions:
        "Quantity 1 LS is a provisional allowance from the reference estimate; check that itemised rows do not also price the same supply.",
      reviewReasons: JSON.stringify(["quote_placeholder", "missing_rate"]),
      reviewStatus: "proposed",
      original: "",
    };
    row.original = JSON.stringify({ ...row, original: undefined });
    proposed.push(row);
  }

  await upsertRows(run, proposed);

  // Detections, linked to their rows.
  if (detections.length) {
    const decisionById = new Map(decisions.map((x) => [x.id, x]));
    const values = detections.map((x) => {
      const dec = decisionById.get(x.id);
      return {
        id: x.id,
        runId: run.id,
        sheetId: x.sheetId,
        symbolKey: x.symbolKey,
        tag: x.tag,
        discipline: x.discipline,
        region: x.region,
        qty: x.qty,
        unit: x.unit,
        basis: x.basis,
        locator: x.locator ? JSON.stringify(x.locator) : null,
        note:
          [x.note, x.context !== "plan" ? `context: ${x.context}` : null]
            .filter(Boolean)
            .join(" · ") || null,
        reviewReason: x.unmapped
          ? "unmapped_symbol"
          : x.ambiguous
            ? "ambiguous_symbol"
            : dec?.possibleDuplicate
              ? "possible_duplicate"
              : null,
        excludedReason: dec?.excludedReason ?? null,
        rowId: dec?.excludedReason
          ? null
          : (rowIdByKey.get(
              `${x.discipline}|${x.symbolKey}|${x.condition}|${x.unit}`,
            ) ?? null),
      };
    });
    for (let i = 0; i < values.length; i += 500) {
      await d.insert(S.takeoffDetections).values(values.slice(i, i + 500));
    }
  }
}

type PricedFn = (
  tab: Discipline,
  description: string,
  unit: string,
  extra: {
    manufacturer?: string | null;
    model?: string | null;
    spec?: string | null;
  },
) => {
  materialRate: number | null;
  laborHours: number | null;
  rateSource: string | null;
  rateStatus: "matched" | "ambiguous" | "unmatched" | "manual" | "placeholder";
  rateCandidates: string;
  csi: string | null;
  referenceQty: number | null;
  reasons: ReviewReason[];
};

export function feederRows(
  runId: number,
  key: string,
  calc: FeederCalc,
  sheetLabels: string[],
  priced: PricedFn,
  nextOrder: () => number,
) {
  const q = feederQuantities(calc);
  const basis = feederBasis(calc);
  const route = `${calc.from ?? "?"} → ${calc.to ?? "?"}`;
  const parts: {
    part: "conductor" | "neutral" | "ground" | "conduit";
    description: string;
    qty: number | null;
    text: string;
  }[] =
    q.phaseLf !== null && q.phaseLf !== undefined
      ? [
          {
            part: "conductor",
            description:
              `Feeder phase conductor ${calc.conductorSize ?? "size unknown"} ${calc.conductorMaterial ?? ""}`.trim(),
            qty: q.phaseLf,
            text: `${calc.sets ?? "?"} sets × ${calc.phasePerSet} phase × route = ${q.phaseLf} LF`,
          },
          {
            part: "neutral",
            description:
              `Feeder neutral conductor ${calc.conductorSize ?? "size unknown"} ${calc.conductorMaterial ?? ""}`.trim(),
            qty: q.neutralLf ?? null,
            text: `${calc.sets ?? "?"} sets × ${calc.neutralPerSet} neutral × route = ${q.neutralLf ?? "unknown"} LF`,
          },
        ]
      : [
          {
            part: "conductor",
            description:
              `Feeder conductor ${calc.conductorSize ?? "size unknown"} ${calc.conductorMaterial ?? ""}`.trim(),
            qty: q.conductorLf,
            text: q.explain.conductor,
          },
        ];
  if (calc.groundSize) {
    parts.push({
      part: "ground",
      description: `Grounding conductor ${calc.groundSize}`,
      qty: q.groundLf,
      text: q.explain.ground,
    });
  }
  parts.push({
    part: "conduit",
    description:
      `Conduit ${calc.conduitSize ?? "size unknown"} ${calc.conduitType ?? ""}`.trim(),
    qty: q.conduitLf,
    text: q.explain.conduit,
  });
  return parts.map((p) => {
    const rowKey = `feeder|${key}|${p.part}`;
    const pr = priced("electrical", p.description, "LF", {
      spec: calc.conductorSize,
    });
    const reasons = new Set<ReviewReason>(pr.reasons);
    if (basis === "assumed") reasons.add("assumed_length");
    if (p.qty === null) reasons.add("missing_quantity");
    const row = {
      id: stableId("r", runId, rowKey),
      runId,
      rowKey,
      tab: "electrical" as const,
      sortOrder: nextOrder(),
      csi: pr.csi,
      dwg: sheetLabels.join(", ") || null,
      details: `Feeder ${route}`,
      description: p.description,
      manufacturer: null,
      model: null,
      spec: null,
      floor: null,
      unit: "LF",
      qty: p.qty,
      qtyBasis: basis,
      calc: JSON.stringify(calc),
      calcText: p.text,
      materialRate: pr.materialRate,
      laborHours: pr.laborHours,
      rateSource: pr.rateSource,
      rateStatus: pr.rateStatus,
      rateCandidates: pr.rateCandidates,
      referenceQty: null,
      assumptions:
        calc.lengthBasis === "assumed"
          ? `Route length ${calc.routeLengthFt} ft is an ASSUMPTION (routing not shown).`
          : calc.lengthBasis === "unknown"
            ? "Route length not shown on the drawings — enter a stated, measured or assumed length."
            : null,
      reviewReasons: JSON.stringify([...reasons]),
      reviewStatus: "proposed" as const,
      original: "",
    };
    row.original = JSON.stringify({ ...row, original: undefined });
    return row;
  });
}

/**
 * Writes proposed rows without clobbering review work:
 *  - untouched (proposed) rows are replaced by the new extraction;
 *  - reviewed rows keep the reviewer's values; if the new extraction differs
 *    from what they reviewed, the row is flagged `correction_conflict`;
 *  - proposed rows that disappeared are removed; reviewed ones are kept and
 *    flagged.
 * Then, for a revision run, compares against the base run.
 */
async function upsertRows(
  run: Run,
  proposed: typeof import("@/server/db/schema").takeoffRows.$inferInsert[],
) {
  const d = await db();
  const S = await import("@/server/db/schema");
  const { eq, inArray } = await import("drizzle-orm");
  const existing = await d
    .select()
    .from(S.takeoffRows)
    .where(eq(S.takeoffRows.runId, run.id));
  const byId = new Map(existing.map((r) => [r.id, r]));
  const keep = new Set<string>();

  // Base-run carry-forward (revised drawings).
  const base = run.baseRunId
    ? await d
        .select()
        .from(S.takeoffRows)
        .where(eq(S.takeoffRows.runId, run.baseRunId))
    : [];
  const baseByKey = new Map(base.map((r) => [r.rowKey, r]));

  for (const p of proposed) {
    keep.add(p.id);
    const cur = byId.get(p.id);
    const reasons = new Set<ReviewReason>(JSON.parse(p.reviewReasons ?? "[]"));
    if (run.baseRunId) {
      const b = baseByKey.get(p.rowKey);
      if (!b) p.changeKind = "new";
      else {
        // A reread is not permission to append an accepted item again.
        p.sheetRowId = b.sheetRowId;
        p.fixtureType = b.fixtureType;
        p.itemKind = b.itemKind;
        const bOrig = JSON.parse(b.original) as Record<string, unknown>;
        const same = (
          [
            "qty",
            "description",
            "unit",
            "manufacturer",
            "model",
            "spec",
          ] as const
        ).every(
          (key) => !(key in bOrig) || (bOrig[key] ?? null) === (p[key] ?? null),
        );
        p.changeKind = same ? "unchanged" : "changed";
        if (!same) reasons.add("changed_since_base");
        if (b.reviewStatus !== "proposed" && !cur) {
          if (same) {
            // The drawing didn't change for this item: keep the reviewer's work.
            Object.assign(p, {
              qty: b.qty,
              description: b.description,
              unit: b.unit,
              manufacturer: b.manufacturer,
              model: b.model,
              spec: b.spec,
              details: b.details,
              materialRate: b.materialRate,
              laborHours: b.laborHours,
              rateSource: b.rateSource,
              rateStatus: b.rateStatus,
              assumptions: b.assumptions,
              qtyBasis: b.qtyBasis,
              reviewStatus:
                b.reviewStatus === "merged" ? "proposed" : b.reviewStatus,
            });
            await d.insert(S.takeoffCorrections).values({
              runId: run.id,
              rowId: p.id,
              action: "carried_forward",
              field: null,
              oldValue: null,
              newValue: `from run #${run.baseRunId}`,
              userName: "system",
            });
          } else if (
            b.reviewStatus === "edited" ||
            (
              [
                "qty",
                "description",
                "unit",
                "manufacturer",
                "model",
                "spec",
                "details",
              ] as const
            ).some(
              (key) =>
                key in bOrig && (b[key] ?? null) !== (bOrig[key] ?? null),
            )
          ) {
            Object.assign(p, {
              manufacturer: b.manufacturer,
              model: b.model,
              spec: b.spec,
              details: b.details,
            });
            Object.assign(p, {
              qty: b.qty,
              description: b.description,
              unit: b.unit,
              assumptions: b.assumptions,
              materialRate: b.materialRate,
              laborHours: b.laborHours,
              rateSource: b.rateSource,
              rateStatus: b.rateStatus,
            });
            reasons.add("correction_conflict");
          }
        }
      }
    }
    p.reviewReasons = JSON.stringify([...reasons]);

    if (!cur) {
      await d.insert(S.takeoffRows).values(p);
    } else if (cur.reviewStatus === "proposed") {
      await d
        .update(S.takeoffRows)
        .set({ ...p, updatedAt: new Date() })
        .where(eq(S.takeoffRows.id, p.id));
      // Attributed to the rebuild (not to the last human editor).
      if ((cur.qty ?? null) !== (p.qty ?? null))
        await d
          .insert(S.changeEvents)
          .values({
            projectId: run.projectId ?? null,
            scopeKey: `takeoff_rows:run:${run.id}`,
            entityTable: "takeoff_rows",
            rowId: cur.id,
            rowLabel: String(p.description ?? cur.description).slice(0, 300),
            field: "qty",
            operation: "update",
            beforeRaw: null,
            afterRaw: null,
            beforeValue:
              cur.qty === null ? null : JSON.stringify({ n: cur.qty }),
            afterValue:
              p.qty === null || p.qty === undefined
                ? null
                : JSON.stringify({ n: p.qty }),
            unit: String(p.unit ?? cur.unit),
            actorKind: "rebuild",
            actorId: null,
            actorName: null,
            actorEmail: null,
            sourceRef: `takeoff run #${run.id} rev ${run.revision}`,
            sourceRevision: run.revision,
            batchId: `rebuild_${run.id}_${run.revision}`,
            requestId: `rebuild_${run.id}_${run.revision}`,
          })
          .onConflictDoNothing();
    } else {
      const curOrig = JSON.parse(cur.original) as { qty: number | null };
      if (curOrig.qty !== p.qty) {
        const r = new Set<ReviewReason>(JSON.parse(cur.reviewReasons));
        r.add("correction_conflict");
        await d
          .update(S.takeoffRows)
          .set({ reviewReasons: JSON.stringify([...r]), updatedAt: new Date() })
          .where(eq(S.takeoffRows.id, cur.id));
      }
    }
  }
  // Rows created by split/manual have their own ids; never delete reviewed work.
  const stale = existing.filter(
    (r) =>
      !keep.has(r.id) &&
      r.reviewStatus === "proposed" &&
      !r.rowKey.startsWith("split|") &&
      !r.rowKey.startsWith("manual|"),
  );
  if (stale.length)
    await d.delete(S.takeoffRows).where(
      inArray(
        S.takeoffRows.id,
        stale.map((r) => r.id),
      ),
    );

  if (run.baseRunId) {
    const now = new Set(proposed.map((p) => p.rowKey));
    const removed = base.filter(
      (b) => !now.has(b.rowKey) && b.reviewStatus !== "rejected",
    );
    for (const b of removed) {
      await d.insert(S.takeoffIssues).values({
        runId: run.id,
        kind: "removed_since_base",
        severity: "review",
        message: `“${b.description}” (${b.qty ?? "unknown"} ${b.unit}) was in run #${run.baseRunId} but was not found on the revised drawings.`,
        rowId: null,
      });
    }
  }
}

// ─── G: checks ──────────────────────────────────────────────────────────────

/** Returns true when the run is only partially complete. */
export async function checkRun(run: Run): Promise<boolean> {
  const d = await db();
  const S = await import("@/server/db/schema");
  const { and, eq, inArray } = await import("drizzle-orm");
  const sheets = await sheetsOf(run.id);
  // Re-generate the generated issue kinds (idempotent), keep the others.
  const GENERATED = [
    "sheet_failed",
    "sheet_partial",
    "missing_drawing",
    "unmapped_symbol",
    "no_legend",
    "scope_note",
  ];
  await d
    .delete(S.takeoffIssues)
    .where(
      and(
        eq(S.takeoffIssues.runId, run.id),
        inArray(S.takeoffIssues.kind, GENERATED),
      ),
    );
  const issues: (typeof S.takeoffIssues.$inferInsert)[] = [];
  let partial = false;

  for (const s of sheets) {
    const label = s.sheetLabel ?? `page ${s.pageNumber}`;
    const failed = [s.indexStatus, s.legendStatus, s.planStatus].some(
      (x) => x === "failed" || x === "blocked",
    );
    if (failed) {
      partial = true;
      issues.push({
        runId: run.id,
        kind: "sheet_failed",
        severity: "blocker",
        sheetId: s.id,
        message: `${label} was not read: ${s.error ?? "unknown error"}. Retry it from the sheet list.`,
      });
    } else if (s.planStatus === "done" && s.error) {
      partial = true;
      issues.push({
        runId: run.id,
        kind: "sheet_partial",
        severity: "blocker",
        sheetId: s.id,
        message: `${label}: ${s.error}`,
      });
    }
    if (s.legendResult) {
      const r = JSON.parse(s.legendResult) as LegendResponse;
      for (const n of r.scopeNotes) {
        issues.push({
          runId: run.id,
          kind: "scope_note",
          severity: "info",
          sheetId: s.id,
          message: `${label} note: ${n.text} → ${n.effect}`,
        });
      }
    }
  }
  if (!sheets.some((s) => s.legendResult)) {
    issues.push({
      runId: run.id,
      kind: "no_legend",
      severity: "review",
      message:
        "No legend or schedule was found in the selected drawings, so symbols could not be mapped to products.",
    });
  }

  // Referenced drawings that were not supplied (from the drawings AND the template).
  const supplied = sheets.map((s) => s.sheetLabel ?? "").filter(Boolean);
  const refs = new Set<string>();
  for (const s of sheets)
    for (const r of JSON.parse(s.references) as string[]) refs.add(r);
  const tmpl = run.templateSummary
    ? (JSON.parse(run.templateSummary) as { drawingRefs?: string[] })
    : null;
  for (const r of tmpl?.drawingRefs ?? []) refs.add(r);
  for (const m of missingReferences([...refs], supplied)) {
    issues.push({
      runId: run.id,
      kind: "missing_drawing",
      severity: "review",
      message: `${m} is referenced but was not supplied. Scope shown only on that drawing is NOT quantified (not zero).`,
    });
  }

  const rows = await d
    .select()
    .from(S.takeoffRows)
    .where(eq(S.takeoffRows.runId, run.id));
  const unmapped = rows.filter((r) =>
    (JSON.parse(r.reviewReasons) as string[]).includes("unmapped_symbol"),
  );
  if (unmapped.length) {
    issues.push({
      runId: run.id,
      kind: "unmapped_symbol",
      severity: "review",
      message: `${unmapped.length} counted symbol type(s) were not found in any legend — confirm what they are.`,
    });
  }
  for (const r of rows) {
    const set = new Set(JSON.parse(r.reviewReasons) as string[]);
    if (partial === set.has("partial_sheet")) continue;
    if (partial) set.add("partial_sheet");
    else set.delete("partial_sheet");
    await d
      .update(S.takeoffRows)
      .set({ reviewReasons: JSON.stringify([...set]) })
      .where(eq(S.takeoffRows.id, r.id));
  }
  if (issues.length) await d.insert(S.takeoffIssues).values(issues);
  return partial;
}

export const TAKEOFF_DISCIPLINES = DISCIPLINES;
