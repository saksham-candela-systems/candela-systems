/**
 * Server side of the lighting-package takeoff: reads PDF text layers with
 * pdfjs, classifies files, stores one page record per page, runs the picture
 * reader only where text cannot help, and builds the result. Each call to
 * `advanceLightingTakeoff` does a bounded slice of work so a 185-page set is
 * processed across several short requests and can resume after a failure.
 */
import { createHash } from "node:crypto";
import { buildLightingResult } from "@/lib/takeoff/lighting/build";
import { triageDevicePage } from "@/lib/takeoff/lighting/deviceTriage";
import { classifyFile } from "@/lib/takeoff/lighting/intake";
import {
  analyzePage,
  findSheetNumber,
  isSheetNumber,
  sheetKind,
  normalizeSheet,
} from "@/lib/takeoff/lighting/pageAnalysis";
import {
  type FixtureCondition,
  type PackageFile,
  type PageRecord,
  type TextItem,
  TRACK_HEAD,
  UNTAGGED,
  type VisionCount,
} from "@/lib/takeoff/lighting/types";
import {
  type AiTaskKey,
  earliestWait,
  TASK_BUDGET,
  pageSubset,
  runAiTask,
  type StepTimings,
  takeoffSignal,
  taskState,
  taskWaiting,
  tiledSubset,
  timed,
} from "./readerRuntime";

/** The AI module, resolved once (parallel reads share one import). */
let aiMod: Promise<typeof import("./ai")> | null = null;
const aiModule = () => {
  aiMod ??= import("./ai");
  return aiMod;
};

const PAGES_PER_STEP = 60;
const SPEC_PAGES_PER_STEP = 200;
/** Pages read from one open PDF at the same time. */
const PAGE_READ_PARALLEL = 4;

// ─── bytes ─────────────────────────────────────────────────────────────────

/** Recently used files (and in-flight downloads), so parallel reads share one. */
const BYTES_CACHE_SIZE = 3;
const bytesCache = new Map<string, Promise<Uint8Array>>();

export function packageFileBytes(f: PackageFile): Promise<Uint8Array> {
  const hit = bytesCache.get(f.storageKey);
  if (hit) {
    bytesCache.delete(f.storageKey);
    bytesCache.set(f.storageKey, hit);
    return hit;
  }
  const p = timed("download", () => downloadPackageFile(f));
  bytesCache.set(f.storageKey, p);
  p.catch(() => bytesCache.delete(f.storageKey));
  while (bytesCache.size > BYTES_CACHE_SIZE) {
    const oldest = bytesCache.keys().next().value;
    if (oldest === undefined) break;
    bytesCache.delete(oldest);
  }
  return p;
}

async function downloadPackageFile(f: PackageFile): Promise<Uint8Array> {
  const { downloadFile } = await import("@/server/s3/client");
  const parts = await Promise.all(
    Array.from({ length: f.chunks }, async (_, i) => {
      const part = await downloadFile(`${f.storageKey}/${i}`);
      if (!part)
        throw new Error(`Part ${i + 1} of "${f.name}" is missing in storage.`);
      return part;
    }),
  );
  const total = parts.reduce((a, p) => a + p.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    bytes.set(p, o);
    o += p.length;
  }
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== f.sha256)
    throw new Error(
      `"${f.name}" did not arrive intact (checksum mismatch). Upload it again.`,
    );
  return bytes;
}

// ─── pdf text ──────────────────────────────────────────────────────────────

type PdfDoc = {
  numPages: number;
  getPage: (n: number) => Promise<{
    getViewport: (o: { scale: number }) => {
      width: number;
      height: number;
      convertToViewportPoint: (x: number, y: number) => number[];
    };
    getTextContent: () => Promise<{
      items: {
        str?: string;
        transform?: number[];
        width?: number;
        height?: number;
      }[];
    }>;
    cleanup: () => void;
    view?: number[];
    rotate?: number;
    getOperatorList?: () => Promise<{
      fnArray: number[];
      argsArray: unknown[];
    }>;
  }>;
  destroy: () => Promise<void>;
};

/** CropBox (PDF points) and /Rotate of a page — the coordinate contract. */
export async function pageGeometry(
  doc: PdfDoc,
  n: number,
): Promise<NonNullable<PageRecord["geometry"]>> {
  const page = await doc.getPage(n);
  const [x0, y0, x1, y1] = page.view ?? [0, 0, 0, 0];
  const { normRotation } = await import("@/lib/takeoff/evidence/geometry");
  return { crop: [x0, y0, x1, y1], rotate: normRotation(page.rotate ?? 0) };
}

/**
 * Linework per coverage cell, from the page's operator list: every
 * constructPath bounding box is mapped through the current transform to the
 * displayed page and counted in the cell holding its centre. Page-spanning
 * paths (borders, sheet frames) are ignored.
 */
export function pageGraphicsGrid(
  doc: PdfDoc,
  n: number,
  grid: number,
): Promise<number[] | null> {
  return timed("graphics", () => graphicsGrid(doc, n, grid));
}

async function graphicsGrid(
  doc: PdfDoc,
  n: number,
  grid: number,
): Promise<number[] | null> {
  const page = await doc.getPage(n);
  if (!page.getOperatorList) return null;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const OPS = pdfjs.OPS as Record<string, number>;
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  const cells = new Array<number>(grid * grid).fill(0);
  type M = [number, number, number, number, number, number];
  const mul = (a: M, b: M): M => [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const stack: M[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, args as M);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = args?.[0] as M | null;
      if (m) ctm = mul(ctm, m);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.constructPath) {
      const mm = args?.[2] as number[] | undefined;
      const segs = (args?.[0] as number[] | undefined)?.length ?? 1;
      if (!mm || !Number.isFinite(mm[0])) continue;
      const pts = [
        [mm[0], mm[1]],
        [mm[2], mm[3]],
      ].map(([x, y]) =>
        vp.convertToViewportPoint(
          ctm[0] * x + ctm[2] * y + ctm[4],
          ctm[1] * x + ctm[3] * y + ctm[5],
        ),
      );
      const w = Math.abs(pts[1][0] - pts[0][0]) / vp.width;
      const h = Math.abs(pts[1][1] - pts[0][1]) / vp.height;
      if (w * h > 0.25) continue;
      const cx = (pts[0][0] + pts[1][0]) / 2 / vp.width;
      const cy = (pts[0][1] + pts[1][1]) / 2 / vp.height;
      if (cx < 0 || cy < 0 || cx >= 1 || cy >= 1) continue;
      cells[Math.floor(cy * grid) * grid + Math.floor(cx * grid)] += segs;
    }
  }
  page.cleanup();
  return cells;
}

export async function openPdf(bytes: Uint8Array): Promise<PdfDoc> {
  // In the published (bundled) server pdfjs cannot locate its worker file by
  // relative path, so every PDF failed to open. Loading the worker module
  // ourselves and exposing it on globalThis makes pdfjs use it directly.
  const g = globalThis as { pdfjsWorker?: unknown };
  if (!g.pdfjsWorker)
    g.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return timed("pdfOpen", async () => {
    const task = pdfjs.getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    });
    return (await task.promise) as unknown as PdfDoc;
  });
}

/**
 * Parsed PDFs kept open between steps of the same job, so a large set is not
 * re-parsed for every batch of pages. Callers must not destroy these.
 */
const DOC_CACHE_SIZE = 2;
const docCache = new Map<string, Promise<PdfDoc>>();

export function cachedPdf(f: PackageFile): Promise<PdfDoc> {
  const hit = docCache.get(f.sha256);
  if (hit) {
    docCache.delete(f.sha256);
    docCache.set(f.sha256, hit);
    return hit;
  }
  const p = packageFileBytes(f).then(openPdf);
  docCache.set(f.sha256, p);
  p.catch(() => docCache.delete(f.sha256));
  while (docCache.size > DOC_CACHE_SIZE) {
    const oldest = docCache.keys().next().value;
    if (oldest === undefined) break;
    const old = docCache.get(oldest);
    docCache.delete(oldest);
    // Delayed, so a step still reading the evicted file can finish.
    setTimeout(() => {
      old?.then((d) => d.destroy()).catch(() => {});
    }, 120_000);
  }
  return p;
}

export function pageItems(doc: PdfDoc, n: number): Promise<TextItem[]> {
  return timed("text", () => textItemsOf(doc, n));
}

async function textItemsOf(doc: PdfDoc, n: number): Promise<TextItem[]> {
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const out: TextItem[] = [];
  for (const it of tc.items) {
    if (!it.str || !it.transform) continue;
    const [a, b, , , e, f] = it.transform;
    const size = Math.hypot(a, b) || it.height || 1;
    const w = it.width ?? 0;
    const angle = Math.atan2(b, a);
    // Corners of the text run in PDF space → viewport (handles /Rotate).
    const x2 = e + Math.cos(angle) * w;
    const y2 = f + Math.sin(angle) * w;
    const x3 = e - Math.sin(angle) * size;
    const y3 = f + Math.cos(angle) * size;
    const pts = [
      vp.convertToViewportPoint(e, f),
      vp.convertToViewportPoint(x2, y2),
      vp.convertToViewportPoint(x3, y3),
      vp.convertToViewportPoint(x2 + (x3 - e), y2 + (y3 - f)),
    ];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    out.push({
      str: it.str,
      size: size / Math.max(vp.width, vp.height),
      box: {
        x: x0 / vp.width,
        y: y0 / vp.height,
        w: Math.max(Math.max(...xs) - x0, 0.5) / vp.width,
        h: Math.max(Math.max(...ys) - y0, 0.5) / vp.height,
      },
    });
  }
  page.cleanup();
  return out;
}

/** One page of a stored file, from the bounded content-addressed cache. */
export function filePage(f: PackageFile, page: number): Promise<Uint8Array> {
  return pageSubset(f, page, () => packageFileBytes(f));
}

/** Overview + tiles of one page of a stored file (cached). */
export function fileTiles(f: PackageFile, page: number) {
  return tiledSubset(f, page, () => packageFileBytes(f));
}

/** One page of a PDF as its own small PDF (thumbnail route). */
export async function singlePagePdf(
  bytes: Uint8Array,
  page: number,
): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const [p] = await out.copyPages(src, [page - 1]);
  out.addPage(p);
  return out.save();
}

// ─── db helpers ────────────────────────────────────────────────────────────

let depMods: Promise<
  [
    typeof import("@/lib/db"),
    typeof import("@/server/jobs/fence"),
    typeof import("@/server/db/schema"),
    typeof import("drizzle-orm"),
  ]
> | null = null;

async function deps() {
  // Modules resolved once: parallel page saves share one import.
  depMods ??= Promise.all([
    import("@/lib/db"),
    import("@/server/jobs/fence"),
    import("@/server/db/schema"),
    import("drizzle-orm"),
  ]);
  const [{ getDb }, { fenced }, S, o] = await depMods;
  // Inside a background job every write is conditional on the job lease.
  return { db: fenced(await getDb()), S, ...o };
}

export async function loadPages(takeoffId: number): Promise<PageRecord[]> {
  const { db, S, eq } = await deps();
  const rows = await timed("db", async () =>
    db
      .select({ record: S.lightingTakeoffPages.record })
      .from(S.lightingTakeoffPages)
      .where(eq(S.lightingTakeoffPages.takeoffId, takeoffId)),
  );
  return rows.map((r) => JSON.parse(r.record) as PageRecord);
}

async function savePage(takeoffId: number, rec: PageRecord) {
  await savePages(takeoffId, [rec]);
}

/** Many page records in one database write (upsert per page). */
async function savePages(takeoffId: number, recs: PageRecord[]) {
  if (!recs.length) return;
  const { db, S, sql } = await deps();
  // One statement cannot touch the same row twice: keep the last record.
  const unique = [
    ...new Map(recs.map((r) => [`${r.fileSha}:${r.page}`, r])).values(),
  ];
  await timed("db", async () => {
    await db
      .insert(S.lightingTakeoffPages)
      .values(
        unique.map((rec) => ({
          takeoffId,
          fileSha: rec.fileSha,
          page: rec.page,
          sheet: rec.sheet,
          kind: rec.kind,
          record: JSON.stringify(rec),
        })),
      )
      .onConflictDoUpdate({
        target: [
          S.lightingTakeoffPages.takeoffId,
          S.lightingTakeoffPages.fileSha,
          S.lightingTakeoffPages.page,
        ],
        set: {
          sheet: sql`excluded.sheet`,
          kind: sql`excluded.kind`,
          record: sql`excluded.record`,
        },
      });
  });
}

async function update(
  takeoffId: number,
  set: Partial<
    typeof import("@/server/db/schema").lightingTakeoffs.$inferInsert
  >,
) {
  const { db, S, eq } = await deps();
  await timed("db", async () => {
    await db
      .update(S.lightingTakeoffs)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(S.lightingTakeoffs.id, takeoffId));
  });
}

// ─── the state machine ─────────────────────────────────────────────────────

export type LightingAdvance = {
  done: boolean;
  message: string;
  /** Nothing is runnable before this time (tasks waiting for Retry-After). */
  retryAt?: Date | null;
  /** The step changed nothing for too many consecutive steps. */
  stalled?: boolean;
};

/** Final job outcome from the stored takeoff (failed / partial draft / done). */
export async function lightingOutcome(
  takeoffId: number,
): Promise<{ outcome: "done" | "partial" | "failed"; message: string }> {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select({
      status: S.lightingTakeoffs.status,
      error: S.lightingTakeoffs.error,
      result: S.lightingTakeoffs.result,
    })
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run || run.status === "failed" || run.status === "stopped")
    return { outcome: "failed", message: run?.error ?? "Takeoff failed." };
  const result = run.result
    ? (JSON.parse(
        run.result,
      ) as import("@/lib/takeoff/lighting/types").LightingResult)
    : null;
  const cov = result?.coverage;
  if (cov && !cov.complete)
    return {
      outcome: "partial",
      message: `Draft ready; ${cov.problems.length + (cov.extraction?.problems.length ?? 0)} region(s)/page(s) not adequately read.`,
    };
  return { outcome: "done", message: "Takeoff ready." };
}

/** Consecutive steps with no committed change before the job is stopped. */
export const MAX_IDLE_STEPS = 25;

export async function advanceLightingTakeoff(
  takeoffId: number,
  opts: {
    throwOnError?: boolean;
    /** Lease check: false = another worker owns this job now; do not commit. */
    fence?: () => Promise<boolean>;
  } = {},
): Promise<LightingAdvance> {
  const { emptyTimings, withTimings } = await import("./readerRuntime");
  const timings = emptyTimings();
  const t0 = Date.now();
  const r = await withTimings(timings, () => advanceInner(takeoffId, opts));
  if (r.done) return r;
  const stalled = await recordProgress(takeoffId, r, timings, Date.now() - t0);
  return { ...r, stalled };
}

async function advanceInner(
  takeoffId: number,
  opts: {
    throwOnError?: boolean;
    fence?: () => Promise<boolean>;
  },
): Promise<LightingAdvance> {
  // Progress (files / stage) is committed only while this worker still
  // holds the job lease, so a stale worker cannot overwrite newer progress.
  const commit = async (set: Parameters<typeof update>[1]) => {
    if (opts.fence && !(await opts.fence())) {
      const { LeaseLostError } = await import("@/server/jobs/core");
      throw new LeaseLostError();
    }
    await update(takeoffId, set);
  };
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run) throw new Error("That takeoff no longer exists.");
  if (run.status === "ready" || run.status === "failed")
    return { done: true, message: run.status };
  if (run.status === "stopped")
    return { done: true, message: run.error ?? "Reading was stopped." };
  if (run.status === "uploading")
    return { done: false, message: "Waiting for the upload to finish." };

  const files = JSON.parse(run.files) as PackageFile[];
  try {
    if (run.status === "extracting") {
      const next = files.find(
        (f) =>
          f.kind === null ||
          ((f.kind === "drawings" ||
            f.kind === "addendum" ||
            f.kind === "specs") &&
            f.pageCount !== null &&
            f.pagesDone < f.pageCount),
      );
      if (next) {
        const msg = await extractStep(takeoffId, next);
        await commit({ files: JSON.stringify(files) });
        return { done: false, message: msg };
      }
      await commit({
        status: run.useVision ? "vision" : "trades",
      });
      return { done: false, message: "All files read." };
    }
    if (run.status === "vision") {
      const msg = await visionStep(takeoffId, files, run.projectId);
      if (msg) return { done: false, message: msg };
      // Tasks waiting for a provider Retry-After keep this stage open; the
      // job is resumed at that time instead of failing or skipping them.
      // At the AI budget the pass ends instead (remaining work is listed).
      const wait = (await aiBudgetLeft(takeoffId)).exhausted
        ? null
        : earliestWait(await loadPages(takeoffId), VISION_KEYS);
      if (wait)
        return {
          done: false,
          message: `Picture reading waits to retry until ${wait.toISOString()}.`,
          retryAt: wait,
        };
      await commit({ status: "trades" });
      return { done: false, message: "Picture reading finished." };
    }
    if (run.status === "trades") {
      const msg = await tradesStep(takeoffId, files, run.projectId);
      await commit({ files: JSON.stringify(files) });
      if (msg) return { done: false, message: msg };
      // Selected non-lighting systems drawn as graphic symbols (needs the
      // stored text layer for system evidence and legends).
      if (run.useVision) {
        const dm = await deviceVisionPass(takeoffId, files, run.projectId);
        if (dm) return { done: false, message: dm };
        const wait = (await aiBudgetLeft(takeoffId)).exhausted
          ? null
          : earliestWait(await loadPages(takeoffId), TRADE_AI_KEYS);
        if (wait)
          return {
            done: false,
            message: `Device reading waits to retry until ${wait.toISOString()}.`,
            retryAt: wait,
          };
      }
      await commit({ status: "building" });
      return { done: false, message: "Trade sheets read." };
    }
    if (run.status === "building") {
      await buildAndStoreResult(takeoffId);
      return { done: true, message: "Takeoff ready." };
    }
    return { done: true, message: run.status };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (opts.throwOnError) {
      // Background worker: transient failures keep the checkpoint and are
      // retried with backoff; when the job stops (configuration problem,
      // fatal error, retries exhausted) the job store moves the takeoff to
      // "stopped" with this error in the same transaction — resumable.
      throw err;
    }
    await update(takeoffId, { status: "failed", error: message });
    return { done: true, message };
  }
}

export type ReadingProgress = {
  stage: string;
  message: string;
  /** File currently being read natively (extract stage). */
  currentFile: string | null;
  native: { done: number; total: number };
  visual: {
    planned: boolean;
    done: number;
    failed: number;
    waiting: number;
    remaining: number;
    /** Pages the triage decided not to picture-read (with reasons). */
    excluded: number;
    uncertain: number;
    /** Weak-hint pages kept as unresolved review (not auto-read). */
    review?: number;
    byTask: Record<
      string,
      { done: number; failed: number; waiting: number; remaining: number }
    >;
  };
  /**
   * The explainable reading plan: every planned / skipped / reused / review
   * task with its reader, systems and reason.
   */
  manifest?: import("@/lib/takeoff/lighting/readingPlan").ReadingManifestSummary;
  /**
   * Work-queue scheduling: configured concurrency, tasks running / queued
   * now, started / settled so far, peak parallel tasks and queue wait.
   */
  scheduler?: import("./schedulerStats").SchedulerSnapshot;
  /**
   * Attempts currently RESERVED against the run budget (reservations minus
   * refunds). `aiCalls` is attempts actually dispatched (retries included).
   */
  aiReserved?: number;
  aiLimit?: number;
  steps: number;
  idleSteps: number;
  fingerprint: string;
  aiCalls: number;
  timings: import("./readerRuntime").StepTimings;
  lastStep: { ms: number; timings: import("./readerRuntime").StepTimings };
  lastCommitAt: string;
  nextRetryAt: string | null;
};

/** Planned / finished native and visual tasks from the stored checkpoints. */
export async function planReading(
  takeoffId: number,
  run: { status: string; projectId: number; useVision: boolean },
  files: PackageFile[],
  pages?: PageRecord[],
): Promise<
  Pick<ReadingProgress, "native" | "visual" | "currentFile" | "manifest">
> {
  const all = pages ?? (await loadPages(takeoffId));
  const readable = files.filter((f) =>
    ["drawings", "addendum", "specs"].includes(f.kind ?? ""),
  );
  const drawingPages = all.filter(
    (p) =>
      (p.fileKind === "drawings" || p.fileKind === "addendum") &&
      p.sheet &&
      p.hasText,
  );
  const native = {
    done:
      readable.reduce((a, f) => a + f.pagesDone, 0) +
      drawingPages.filter((p) => p.textItems).length,
    total:
      readable.reduce((a, f) => a + (f.pageCount ?? 0), 0) +
      drawingPages.length,
  };
  const currentFile =
    files.find(
      (f) =>
        f.kind === null ||
        (["drawings", "addendum", "specs"].includes(f.kind) &&
          f.pageCount !== null &&
          f.pagesDone < f.pageCount),
    )?.name ?? null;
  const byTask: ReadingProgress["visual"]["byTask"] = {};
  const tally = (
    k: string,
    st: "done" | "failed" | "waiting" | "remaining",
  ) => {
    byTask[k] ??= { done: 0, failed: 0, waiting: 0, remaining: 0 };
    byTask[k][st]++;
  };
  const extracted = !["uploading", "extracting"].includes(run.status);
  let excluded = 0;
  let uncertain = 0;
  let review = 0;
  const tasks: import("@/lib/takeoff/lighting/readingPlan").ReadingTask[] = [];
  const task = (
    p: PageRecord,
    reader: (typeof tasks)[number]["reader"],
    decision: (typeof tasks)[number]["decision"],
    reason: string,
    systems: string[] = [],
    region: string | null = null,
  ) =>
    tasks.push({
      fileSha: p.fileSha,
      page: p.page,
      sheet: p.sheet,
      reader,
      systems,
      decision,
      reason,
      region,
    });
  if (extracted && run.useVision) {
    for (const p of all) {
      if (
        (p.fileKind === "drawings" || p.fileKind === "addendum") &&
        !p.hasText
      ) {
        const ocrWhy = p.titleOcr?.status
          ? ` (title-block OCR: ${p.titleOcr.status}${p.titleOcr.error ? ` — ${p.titleOcr.error.slice(0, 60)}` : ""})`
          : "";
        if (p.indexSource === "ocr")
          task(p, "index", "native", "Identified by local title-block OCR");
        else if (p.indexSource === "vision")
          task(
            p,
            "index",
            "cached",
            `Identified by an earlier AI read${ocrWhy}`,
          );
        else if (p.indexSource !== "none")
          task(p, "index", "native", "Identified from the text layer");
        else if (p.indexDeferred) task(p, "index", "review", p.indexDeferred);
        else if (p.visionError)
          task(
            p,
            "index",
            "review",
            `AI identification failed: ${p.visionError}`,
          );
        else task(p, "index", "ai", `Unidentified scan${ocrWhy}`);
      }
      if (
        (p.fileKind === "drawings" || p.fileKind === "addendum") &&
        !p.hasText
      )
        tally(
          "index",
          p.indexSource !== "none"
            ? "done"
            : p.visionError
              ? "failed"
              : taskWaiting(p, "index")
                ? "waiting"
                : "remaining",
        );
      if (p.legendSymbols !== undefined)
        tally("legend", p.legendError ? "failed" : "done");
      else if (taskWaiting(p, "legend")) tally("legend", "waiting");
    }
    const prov = buildLightingResult({
      files,
      pages: structuredClone(all),
      projectName: null,
    });
    const pending = new Set(
      planVisionTargets(prov, all).map((s) => `${s.fileSha}:${s.page}`),
    );
    const textGroups = new Map<string, number>();
    for (const g of prov.groups)
      if (g.basis === "text" && (g.qty ?? 0) > 0)
        textGroups.set(
          `${g.fileSha}:${g.page}`,
          (textGroups.get(`${g.fileSha}:${g.page}`) ?? 0) + (g.qty ?? 0),
        );
    for (const s of prov.sheets) {
      if (
        s.superseded ||
        !["lighting_plan", "enlarged_plan", "removal_plan"].includes(s.kind)
      )
        continue;
      const p = all.find((x) => x.fileSha === s.fileSha && x.page === s.page);
      if (!p) continue;
      const k = `${s.fileSha}:${s.page}`;
      const nat = textGroups.get(k) ?? 0;
      if (p.vision)
        task(p, "fixtures", "cached", "Completed picture reading reused", [
          "lighting",
        ]);
      else if (pending.has(k))
        task(
          p,
          "fixtures",
          "ai",
          s.kind === "removal_plan"
            ? "Removals plan: dashed fixtures are not tagged in the text"
            : !p.hasText
              ? "Scanned lighting plan (no text layer)"
              : nat
                ? `${nat} native fixture hit(s) kept; graphic-only drawing areas still need reading (${(p.coverage?.reasons ?? []).slice(0, 2).join("; ") || "region coverage"})`
                : "No fixture tags in the text layer",
          ["lighting"],
        );
      else if (nat)
        task(
          p,
          "fixtures",
          "native",
          `${nat} fixture(s) counted from the text layer; no graphic-only areas found — no AI`,
          ["lighting"],
        );
    }
    // Plan tags with no definition in the page's building (e.g. a type
    // defined only by another building's schedule): targeted review.
    for (const g of prov.groups) {
      if (!g.reviewCandidates || g.definitionKey) continue;
      const p = all.find((x) => x.fileSha === g.fileSha && x.page === g.page);
      if (!p) continue;
      task(
        p,
        "fixtures",
        "review",
        `${g.reviewCandidates} "${g.tag}" tag(s) not defined in ${g.building ?? "this building"}'s fixture schedule — not counted, not borrowed from another building`,
        ["lighting"],
        g.tag,
      );
    }
    for (const p of all) {
      const k = `${p.fileSha}:${p.page}`;
      if (p.vision) tally("plan", "done");
      else if (p.visionError && p.indexSource !== "none" && p.hasText)
        tally("plan", "failed");
      else if (pending.has(k))
        tally("plan", taskWaiting(p, "plan") ? "waiting" : "remaining");
    }
    const triage = await deviceTriageFor(prov, all, run.projectId);
    for (const t of triage) {
      const reader = t.triage.equipmentOnly ? "equipment" : "devices";
      if (t.triage.disposition === "exclude") {
        excluded++;
        task(t.p, reader, "skip", t.triage.reason);
        continue;
      }
      if (t.triage.disposition === "review") {
        review++;
        task(t.p, reader, "review", t.triage.reason);
        continue;
      }
      if (t.triage.disposition === "uncertain") uncertain++;
      const bands = t.p.deviceVisionBands ?? 1;
      const savedParts = (t.p.deviceVisionParts ?? []).filter(Boolean).length;
      if (deviceVisionDone(t.p))
        task(
          t.p,
          reader,
          t.p.deviceVisionError ? "review" : "cached",
          t.p.deviceVisionError
            ? `Reading failed: ${t.p.deviceVisionError}`
            : "Completed picture reading reused",
          t.systems,
        );
      else
        task(
          t.p,
          reader,
          "ai",
          t.triage.reason,
          t.systems,
          bands > 1 ? `${bands} cropped bands (${savedParts} saved)` : null,
        );
      tally(
        "devices",
        deviceVisionDone(t.p)
          ? t.p.deviceVisionError
            ? "failed"
            : "done"
          : taskWaiting(t.p, "devices")
            ? "waiting"
            : "remaining",
      );
    }
  }
  const sum = (st: "done" | "failed" | "waiting" | "remaining") =>
    Object.values(byTask).reduce((a, x) => a + x[st], 0);
  return {
    currentFile,
    native,
    visual: {
      planned: extracted && run.useVision,
      done: sum("done"),
      failed: sum("failed"),
      waiting: sum("waiting"),
      remaining: sum("remaining"),
      excluded,
      uncertain,
      review,
      byTask,
    },
    manifest: extracted
      ? (await import("@/lib/takeoff/lighting/readingPlan")).summarizeManifest(
          tasks,
        )
      : undefined,
  };
}

/**
 * Consecutive steps that changed nothing. A step that schedules a retry
 * (Retry-After) is waiting, not idle.
 */
export function nextIdleSteps(
  prev: Pick<ReadingProgress, "fingerprint" | "idleSteps"> | null,
  fingerprint: string,
  retryAt: Date | null,
): number {
  if (retryAt || !prev || prev.fingerprint !== fingerprint) return 0;
  return (prev.idleSteps ?? 0) + 1;
}

/**
 * Commits the progress snapshot for this step (lease-guarded) and detects a
 * step loop that changes nothing. Returns true when the job must stop.
 */
async function recordProgress(
  takeoffId: number,
  r: LightingAdvance,
  timings: StepTimings,
  ms: number,
): Promise<boolean> {
  const { addTimings, emptyTimings } = await import("./readerRuntime");
  const { db, S, eq } = await deps();
  const [run] = await db
    .select({
      status: S.lightingTakeoffs.status,
      projectId: S.lightingTakeoffs.projectId,
      useVision: S.lightingTakeoffs.useVision,
      files: S.lightingTakeoffs.files,
      progress: S.lightingTakeoffs.progress,
    })
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (
    !run ||
    !["extracting", "vision", "trades", "building"].includes(run.status)
  )
    return false;
  const prev = run.progress
    ? (JSON.parse(run.progress) as ReadingProgress)
    : null;
  const plan = await planReading(
    takeoffId,
    run,
    JSON.parse(run.files) as PackageFile[],
  );
  const fingerprint = [
    run.status,
    plan.native.done,
    plan.visual.done,
    plan.visual.failed,
    plan.visual.waiting,
    plan.visual.remaining,
    plan.visual.excluded,
  ].join("|");
  const idle = nextIdleSteps(prev, fingerprint, r.retryAt ?? null);
  const progress: ReadingProgress = {
    stage: run.status,
    message: r.message,
    ...plan,
    steps: (prev?.steps ?? 0) + 1,
    idleSteps: idle,
    fingerprint,
    aiCalls: (prev?.aiCalls ?? 0) + timings.aiCalls,
    timings: addTimings(prev?.timings ?? emptyTimings(), timings),
    lastStep: { ms, timings: addTimings(emptyTimings(), timings) },
    lastCommitAt:
      idle === 0 || !prev ? new Date().toISOString() : prev.lastCommitAt,
    nextRetryAt: r.retryAt ? r.retryAt.toISOString() : null,
  };
  const snap = (await import("./schedulerStats")).schedulerSnapshot(takeoffId);
  if (snap) progress.scheduler = snap;
  else if (prev?.scheduler)
    progress.scheduler = { ...prev.scheduler, active: 0, queued: 0 };
  try {
    const b = await aiBudgetLeft(takeoffId);
    progress.aiReserved = b.used;
    progress.aiLimit = b.limit;
  } catch {
    // Budget figures are informational.
  }
  await update(takeoffId, { progress: JSON.stringify(progress) });
  return idle >= MAX_IDLE_STEPS;
}

async function extractStep(takeoffId: number, f: PackageFile): Promise<string> {
  const isPdf = /\.pdf$/i.test(f.name);
  if (!isPdf) {
    const c = classifyFile({ name: f.name, firstPageText: null });
    Object.assign(f, {
      kind: c.kind,
      reason: c.reason,
      pageCount: null,
      disposition: "Not a PDF — not read.",
    });
    return `Classified ${f.name} as ${c.kind}.`;
  }
  let doc: PdfDoc;
  try {
    doc = await cachedPdf(f);
  } catch {
    Object.assign(f, {
      kind: "unsupported",
      reason: "PDF could not be opened (damaged or password protected).",
      pageCount: null,
    });
    return `Could not open ${f.name}.`;
  }
  try {
    if (f.kind === null) {
      const { classificationSample } = await import(
        "@/lib/takeoff/lighting/intake"
      );
      const items = await pageItems(doc, 1);
      const text = items.map((i) => i.str).join(" ");
      // Sample pages across the file: a combined set can open with an
      // invitation/cover page, and a scan has no text on any page.
      const sample = classificationSample(doc.numPages);
      let textChars = text.trim().length;
      let large = 0;
      let laterSheetPages = 0;
      let page2Sheet = false;
      for (const n of sample) {
        const g = await pageGeometry(doc, n);
        const w = Math.abs(g.crop[2] - g.crop[0]);
        const h = Math.abs(g.crop[3] - g.crop[1]);
        if (Math.max(w, h) > 1300) large++;
        if (n === 1) continue;
        const its = await pageItems(doc, n);
        textChars += its.reduce((a, i) => a + i.str.trim().length, 0);
        const hasSheet = !!findSheetNumber(its);
        if (hasSheet) laterSheetPages++;
        if (n === 2) page2Sheet = hasSheet;
      }
      // A drawing set's cover often has no sheet number; page 2 counts too.
      const sheetLike = !!findSheetNumber(items) || page2Sheet;
      const c = classifyFile({
        name: f.name,
        firstPageText: text,
        sheetLike,
        pageCount: doc.numPages,
        scanned: textChars < 40 * sample.length,
        largeFormat: large * 2 > sample.length,
        laterSheetPages,
      });
      Object.assign(f, {
        kind: c.kind,
        reason: c.reason,
        addendumNo: c.addendumNo,
        pageCount: doc.numPages,
        pagesDone: 0,
        disposition:
          c.kind === "admin" || c.kind === "unsupported"
            ? `Page 1 kept for project facts; ${doc.numPages > 1 ? `pages 2–${doc.numPages} not read` : "no other pages"} (${c.kind === "admin" ? "administrative document" : "unsupported"}).`
            : c.kind === "specs"
              ? `All ${doc.numPages} pages scanned for spec sections.`
              : `All ${doc.numPages} pages read; each page's sheet, text and picture status is listed under Page dispositions.`,
      });
      if (c.kind === "admin" || c.kind === "unsupported") {
        // Keep page 1 for header facts (advertisement: owner, bid date).
        await savePage(
          takeoffId,
          analyzePage({
            fileSha: f.sha256,
            fileName: f.name,
            fileKind: c.kind,
            addendumNo: null,
            page: 1,
            items,
          }),
        );
        f.pagesDone = doc.numPages;
      }
      return `Classified ${f.name} as ${c.kind} (${c.reason})`;
    }
    const total = f.pageCount ?? doc.numPages;
    const from = f.pagesDone + 1;
    const step = f.kind === "specs" ? SPEC_PAGES_PER_STEP : PAGES_PER_STEP;
    const to = Math.min(total, f.pagesDone + step);
    const { COVERAGE_GRID } = await import(
      "@/lib/takeoff/lighting/pageAnalysis"
    );
    const { mapLimit } = await import("@/lib/concurrency");
    const trades = await import("@/lib/takeoff/bid/trades");
    const nums = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const kind = f.kind;
    const recs = await mapLimit(
      nums,
      PAGE_READ_PARALLEL,
      async (p): Promise<PageRecord | null> => {
        const items = await pageItems(doc, p);
        if (kind === "specs") {
          const text = items.map((i) => i.str).join(" ");
          if (
            !/SECTION\s+26\s?5[0-9]\s?\d\d/i.test(text) ||
            !/LIGHTING|LUMINAIRE/i.test(text)
          )
            return null;
          return {
            ...analyzePage({
              fileSha: f.sha256,
              fileName: f.name,
              fileKind: "specs",
              addendumNo: null,
              page: p,
              items: [],
            }),
            title:
              /SECTION\s+26\s?5[0-9]\s?\d\d[^.]{0,60}/i.exec(text)?.[0] ?? null,
          };
        }
        const input = {
          fileSha: f.sha256,
          fileName: f.name,
          fileKind: kind,
          addendumNo: f.addendumNo,
          page: p,
          items,
          geometry: await pageGeometry(doc, p),
        };
        // The native text is extracted ONCE: drawing pages keep it so the
        // trade/system readers don't re-open and re-read the page.
        const withText = (rec: PageRecord): PageRecord =>
          (kind === "drawings" || kind === "addendum") &&
          rec.sheet &&
          rec.hasText &&
          !rec.textItems
            ? {
                ...rec,
                textItems: trades.compactItems(items),
                drawingList: kind === "addendum" && trades.isDrawingList(items),
              }
            : rec;
        const rec = analyzePage(input);
        // The linework scan only feeds plan coverage; skip it elsewhere.
        if (!PLAN_KINDS.has(rec.kind)) return withText(rec);
        let graphics: number[] | null = null;
        try {
          graphics = await pageGraphicsGrid(doc, p, COVERAGE_GRID);
        } catch {
          graphics = null; // coverage then treats text-free cells as unverified
        }
        return withText(analyzePage({ ...input, graphics }));
      },
    );
    await savePages(
      takeoffId,
      recs.filter((r): r is PageRecord => r !== null),
    );
    f.pagesDone = to;
    return `Read ${f.name} pages ${from}–${to} of ${total}.`;
  } catch (err) {
    docCache.delete(f.sha256);
    throw err;
  }
}

const PLAN_KINDS = new Set<string | null>([
  "lighting_plan",
  "removal_plan",
  "enlarged_plan",
]);

// ─── bid takeoff (multi-trade) ─────────────────────────────────────────────

/**
 * Rebuilds the stored result from the stored page records, the persisted
 * estimator decisions and the saved settings. No PDF is re-read, so a
 * decision or repricing never needs re-extraction.
 */
export async function buildAndStoreResult(
  takeoffId: number,
  opts: {
    /**
     * Last-good draft from the committed page observations while reading is
     * unfinished (budget reached, stopped, failed, cancelled). Status is not
     * changed and the project record is not autofilled.
     */
    draft?: string;
  } = {},
) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run) throw new Error("That lighting takeoff no longer exists.");
  const files = JSON.parse(run.files) as PackageFile[];
  const [project] = await db
    .select({
      name: S.projects.name,
      customer: S.projects.customer,
      address: S.projects.address,
      city: S.projects.city,
      state: S.projects.state,
      postalCode: S.projects.postalCode,
    })
    .from(S.projects)
    .where(eq(S.projects.id, run.projectId));
  const { TO_CONFIRM, projectAutofill } = await import(
    "@/lib/takeoff/lighting/projectAutofill"
  );
  const pages = await loadPages(takeoffId);
  const result = buildLightingResult({
    files,
    pages,
    projectName: project && project.name !== TO_CONFIRM ? project.name : null,
    decisions: JSON.parse(run.decisions || "[]"),
  });
  result.log.unshift(...(JSON.parse(run.intakeLog) as string[]));
  if (opts.draft) result.log.unshift(`DRAFT — ${opts.draft}`);
  result.aiRemaining = await remainingAiWork(
    takeoffId,
    files,
    pages,
    result,
    run.projectId,
    run.useVision,
    opts.draft ?? null,
  );
  try {
    result.bid = await buildPricedBid(
      files,
      pages,
      result,
      JSON.parse(run.settings),
      run.projectId,
    );
  } catch (e) {
    // Pricing is optional enrichment: persist the normalized quantities
    // unpriced (unknown rates, incomplete) instead of losing the reading.
    console.error(`[takeoff ${takeoffId}] pricing failed; saving unpriced`, e);
    // The unpriced fallback applies the SAME project system scope as the
    // priced bid; if the scope itself cannot be loaded the lines are kept
    // and the reason is visible (never silently out of scope).
    let systemScope: Awaited<
      ReturnType<typeof import("@/server/systemScope").loadSystemScope>
    > = [];
    let scopeError: string | null = null;
    try {
      systemScope = await (
        await import("@/server/systemScope")
      ).loadSystemScope(run.projectId);
    } catch (se) {
      scopeError = se instanceof Error ? se.message : String(se);
    }
    result.bid = await buildUnpricedBid(
      files,
      pages,
      result,
      e instanceof Error ? e.message : String(e),
      systemScope,
    );
    if (scopeError)
      result.bid.openItems.unshift(
        `The project system scope could not be loaded (${scopeError}) — lines are not filtered by excluded systems; check scope before issuing.`,
      );
  }
  if (opts.draft && run.result && !result.bid.lines.length) {
    // Never replace a valid saved snapshot with an empty draft.
    const prev = JSON.parse(run.result) as {
      bid?: { lines?: unknown[] };
    };
    if (prev.bid?.lines?.length) return prev as typeof result;
  }
  if (result.aiRemaining) {
    const a = result.aiRemaining;
    result.bid.openItems.unshift(
      `${a.reason}: ${a.plans.length} fixture plan read(s), ${a.devices.length} device read(s) and ${a.index.length} scanned page index(es) were not done (${a.used} of ${a.limit} AI attempts used). Their quantities are unresolved, not zero — use "Continue reading".`,
    );
  }
  if (opts.draft) {
    result.bid.openItems.unshift(
      `Draft from the pages read so far — ${opts.draft}`,
    );
    await update(takeoffId, { result: JSON.stringify(result) });
    return result;
  }
  // Store the takeoff before the optional project autofill, so a failure
  // there can never lose the finished reading.
  await update(takeoffId, { result: JSON.stringify(result) });
  if (project) {
    try {
      const patch = projectAutofill(project, result.header);
      if (Object.keys(patch).length) {
        await db
          .update(S.projects)
          .set(patch)
          .where(eq(S.projects.id, run.projectId));
        result.log.push(
          `Project details filled from the drawings: ${Object.keys(patch).join(", ")}.`,
        );
      }
    } catch (e) {
      console.error(`[takeoff ${takeoffId}] project autofill failed`, e);
      result.log.push("Project details could not be filled from the drawings.");
    }
  }
  await update(takeoffId, {
    status: "ready",
    result: JSON.stringify(result),
    error: null,
  });
  return result;
}

/** Selected-scope AI work still to do (null when nothing remains). */
async function remainingAiWork(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
  result: import("@/lib/takeoff/lighting/types").LightingResult,
  projectId: number,
  useVision: boolean,
  draft: string | null,
): Promise<
  import("@/lib/takeoff/lighting/types").LightingResult["aiRemaining"]
> {
  if (!useVision) return null;
  const b = await aiBudgetLeft(takeoffId);
  if (!b.exhausted && !draft) return null;
  const index = pages
    .filter(
      (p) =>
        (p.fileKind === "drawings" || p.fileKind === "addendum") &&
        !p.hasText &&
        p.indexSource === "none" &&
        !p.visionError &&
        !p.indexDeferred,
    )
    .map((p) => ({ fileName: p.fileName, page: p.page }));
  const plans = planVisionTargets(result, pages).map((s) => ({
    sheet: s.sheet,
    page: s.page,
  }));
  const { systemsOnPage } = await import("@/lib/takeoff/evidence/scope");
  const scope = await (await import("@/server/systemScope")).loadSystemScope(
    projectId,
  );
  const devices = deviceVisionTargets(result, pages, scope, systemsOnPage).map(
    (t) => ({ sheet: t.s.sheet, page: t.p.page }),
  );
  if (!index.length && !plans.length && !devices.length) return null;
  void files;
  return {
    reason: b.reason ?? draft ?? "Reading not finished",
    index,
    plans,
    devices,
    used: b.used,
    limit: b.limit,
  };
}

/**
 * Native count refresh after a counting-rule change: plan pages whose
 * native text was not stored get ONLY their PDF text layer read again (no
 * page re-analysis, no picture reader, no AI budget change), then the
 * result is rebuilt from the stored pages. Picture-reader observations and
 * estimator edits/decisions are kept as they are.
 */
export async function refreshNativeCounts(takeoffId: number): Promise<{
  textPagesRead: number;
  rebuilt: boolean;
}> {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run) throw new Error("That lighting takeoff no longer exists.");
  const files = JSON.parse(run.files) as PackageFile[];
  const { compactItems } = await import("@/lib/takeoff/bid/trades");
  const missing = (await loadPages(takeoffId)).filter(
    (p) => PLAN_KINDS.has(p.kind) && p.hasText && !p.textItems?.length,
  );
  let textPagesRead = 0;
  for (const f of files) {
    const mine = missing.filter((p) => p.fileSha === f.sha256);
    if (!mine.length) continue;
    const doc = await cachedPdf(f);
    const recs: PageRecord[] = [];
    for (const p of mine)
      recs.push({
        ...p,
        textItems: compactItems(await pageItems(doc, p.page)),
      });
    await savePages(takeoffId, recs);
    textPagesRead += recs.length;
  }
  if (run.status === "ready") {
    await buildAndStoreResult(takeoffId);
    return { textPagesRead, rebuilt: true };
  }
  if (run.status === "stopped" || run.status === "failed")
    return {
      textPagesRead,
      rebuilt: await saveDraftSafely(
        takeoffId,
        run.error ?? "reading did not finish",
      ),
    };
  return { textPagesRead, rebuilt: false };
}

/** Draft snapshot that never throws (stop / fail / budget paths). */
export async function saveDraftSafely(takeoffId: number, reason: string) {
  try {
    await buildAndStoreResult(takeoffId, { draft: reason });
    return true;
  } catch (e) {
    console.error(`[takeoff ${takeoffId}] draft snapshot failed`, e);
    return false;
  }
}

/** Items and counts only — every rate unknown (pricing unavailable). */
export async function buildUnpricedBid(
  files: PackageFile[],
  pages: PageRecord[],
  lighting: import("@/lib/takeoff/lighting/types").LightingResult,
  reason: string,
  /** Same project system scope as the priced bid (excluded systems dropped). */
  systemScope: Parameters<
    typeof import("@/lib/takeoff/bid/build").buildBid
  >[0]["systemScope"] = [],
) {
  const { buildBid } = await import("@/lib/takeoff/bid/build");
  const { markUnpriced } = await import("@/lib/takeoff/bid/pricing");
  const bid = buildBid({ files, pages, lighting, systemScope });
  bid.lines = markUnpriced(bid.lines);
  bid.openItems.unshift(
    `Pricing could not be applied (${reason}) — quantities are saved unpriced and totals are incomplete. Use Reprice once it is available; drawings are not re-read.`,
  );
  return bid;
}

/** Items, counts, Price Book pricing and the step-7 checks. */
export async function buildPricedBid(
  files: PackageFile[],
  pages: PageRecord[],
  lighting: import("@/lib/takeoff/lighting/types").LightingResult,
  settings: unknown,
  projectId: number | null = null,
) {
  const { buildBid } = await import("@/lib/takeoff/bid/build");
  const { markUnpriced } = await import("@/lib/takeoff/bid/pricing");
  const { lineChecks } = await import("@/lib/takeoff/bid/verify");
  const { bidSheets, workbookChecks } = await import(
    "@/lib/takeoff/bid/workbook"
  );
  const { adaptSettings, toLightingSettings } = await import(
    "@/lib/takeoff/est/settingsContract"
  );
  const systemScope = projectId
    ? await (await import("@/server/systemScope")).loadSystemScope(projectId)
    : [];
  const bid = buildBid({ files, pages, lighting, systemScope });
  // Pricing is enrichment: a Price Book load failure leaves the lines
  // unpriced with a visible reason instead of failing the takeoff.
  let bookError: string | null = null;
  const book = projectId
    ? await (await import("@/server/costBook/store"))
        .projectCostBook(projectId)
        .catch((e: unknown) => {
          bookError = e instanceof Error ? e.message : String(e);
          console.error(`[project ${projectId}] Price Book load failed`, e);
          return null;
        })
    : null;
  if (book) {
    const { applyCostBookRates } = await import("@/lib/takeoff/bid/pricing");
    bid.lines = applyCostBookRates(
      bid.lines,
      {
        entries: book.entries,
        company: book.company,
        setCode: book.set.code,
        projectId,
      },
      await import("@/lib/costBook/resolve"),
    );
    bid.costBook = {
      setCode: book.set.code,
      title: book.set.title,
      label: book.set.label,
    };
    const waiting = [
      ...new Set(
        bid.lines.flatMap((l) =>
          l.awaitingQuote ? [l.awaitingQuote.package] : [],
        ),
      ),
    ];
    if (waiting.length)
      bid.openItems.push(
        `Supply awaiting vendor pricing (historical package budgets are provisional): ${waiting.join(", ")}. Totals are incomplete until those prices are accepted.`,
      );
  } else {
    bid.lines = markUnpriced(bid.lines);
    bid.openItems.unshift(
      bookError
        ? `The Price Book could not be loaded (${bookError}) — every line is unpriced. Use Reprice once it is available; drawings are not re-read.`
        : "No Price Book is selected for this project — every line is unpriced. Select a Price Book to price it.",
    );
  }
  if (lighting.coverage && !lighting.coverage.complete)
    bid.openItems.unshift(
      `Package not completely processed: ${lighting.coverage.problems.slice(0, 6).join("; ")}. Totals are incomplete.`,
    );
  bid.checks = lineChecks(bid);
  const st = toLightingSettings(adaptSettings(settings));
  const names = bidFileNames(files);
  bid.checks.push(
    ...workbookChecks(bid, bidSheets(bid, st, names.read, names.other)),
  );
  return bid;
}

export function bidFileNames(files: PackageFile[]) {
  return {
    read: files
      .filter((f) => ["drawings", "addendum", "specs"].includes(f.kind ?? ""))
      .map((f) => f.name),
    other: files
      .filter((f) => !["drawings", "addendum", "specs"].includes(f.kind ?? ""))
      .map((f) => f.name),
  };
}

// ─── trade sheets: full text for the bid takeoff ──────────────────────────

const TRADE_PAGES_PER_STEP = 60;
const SPEC_SCAN_PER_STEP = 200;

/**
 * Stores the full text layer of every trade sheet (E/ED/T/TD/AV/TR/TL) and
 * every addendum sheet, marks addendum drawing-list pages, and scans the
 * specs for section headings. Bounded per call; returns null when done.
 * Existing page data (picture-reader counts included) is kept.
 */
async function tradesStep(
  takeoffId: number,
  files: PackageFile[],
  projectId: number | null = null,
): Promise<string | null> {
  const { ENRICH_PREFIXES, compactItems, isDrawingList, sheetPrefix } =
    await import("@/lib/takeoff/bid/trades");
  const pages = await loadPages(takeoffId);
  const todo = pages.filter(
    (p) =>
      (p.fileKind === "drawings" || p.fileKind === "addendum") &&
      p.sheet &&
      p.hasText &&
      !p.textItems &&
      // Every drawing's text is stored: selected systems are detected from
      // page content regardless of drawing prefix (FA on E sheets, security
      // on E-SEC, devices on architectural series…).
      (p.fileKind === "addendum" ||
        p.fileKind === "drawings" ||
        ENRICH_PREFIXES.has(sheetPrefix(p.sheet))),
  );
  if (todo.length) {
    const sha = todo[0].fileSha;
    const f = files.find((x) => x.sha256 === sha);
    const batch = todo
      .filter((p) => p.fileSha === sha)
      .sort((a, b) => a.page - b.page)
      .slice(0, TRADE_PAGES_PER_STEP);
    if (!f) {
      await savePages(
        takeoffId,
        batch.map((p) => ({ ...p, textItems: [] })),
      );
      return `Skipped ${batch.length} page(s) of a missing file.`;
    }
    const doc = await cachedPdf(f);
    const { mapLimit } = await import("@/lib/concurrency");
    const recs = await mapLimit(batch, PAGE_READ_PARALLEL, async (p) => {
      const items = await pageItems(doc, p.page);
      return {
        ...p,
        textItems: compactItems(items),
        drawingList: p.fileKind === "addendum" && isDrawingList(items),
      };
    });
    await savePages(takeoffId, recs);
    return `Read trade sheets in ${f.name} (${todo.length - batch.length} page(s) left).`;
  }
  const legendMsg = await tradeLegendStep(takeoffId, files, pages, projectId);
  if (legendMsg) return legendMsg;
  const spec = files.find(
    (f) =>
      (f.kind === "specs" || f.kind === "addendum") &&
      f.pageCount !== null &&
      (f.specScanned ?? 0) < f.pageCount,
  );
  if (!spec) return null;
  const { specSectionOf, specSectionWanted } = await import(
    "@/lib/takeoff/bid/trades"
  );
  // Never overwrite a drawing sheet (addenda mix sheets and spec pages).
  const specBase = (n: number): PageRecord | null => {
    const existing = pages.find(
      (p) => p.fileSha === spec.sha256 && p.page === n,
    );
    if (existing?.sheet) return null;
    return (
      existing ??
      analyzePage({
        fileSha: spec.sha256,
        fileName: spec.name,
        fileKind: spec.kind === "addendum" ? "addendum" : "specs",
        addendumNo: spec.addendumNo,
        page: n,
        items: [],
      })
    );
  };
  const doc = await cachedPdf(spec);
  const from = (spec.specScanned ?? 0) + 1;
  const to = Math.min(spec.pageCount ?? 0, from + SPEC_SCAN_PER_STEP - 1);
  const toSave: PageRecord[] = [];
  {
    const { responsibilitiesIn } = await import(
      "@/lib/takeoff/evidence/responsibility"
    );
    const { mapLimit } = await import("@/lib/concurrency");
    const nums = Array.from(
      { length: Math.max(0, to - from + 1) },
      (_, i) => from + i,
    );
    const read = await mapLimit(nums, PAGE_READ_PARALLEL, (n) =>
      pageItems(doc, n),
    );
    const itemsOf = (n: number) =>
      n >= from && n <= to
        ? Promise.resolve(read[n - from])
        : pageItems(doc, n);
    for (let n = from; n <= to; n++) {
      const items = await itemsOf(n);
      const text = items.map((i) => i.str).join(" ");
      const sec = specSectionOf(text);
      // Responsibility statements (furnish/install/connect/test, temporary
      // work, excavation, pads, allowances, exclusions) from every page.
      const resp = responsibilitiesIn(text, `${spec.name} p.${n}`);
      if (!sec || !specSectionWanted(sec.number)) {
        const base = resp.length ? specBase(n) : null;
        if (base) toSave.push({ ...base, responsibilities: resp });
        continue;
      }
      const base = specBase(n);
      if (!base) continue;
      const keepText = /^012[13]/.test(sec.number);
      toSave.push({
        ...base,
        title: `SECTION ${sec.number} – ${sec.title}`,
        specSection: sec,
        textItems: keepText ? compactItems(items) : undefined,
        responsibilities: resp,
      });
      // Allowance / alternate schedules sit on the section's later pages.
      for (
        let k = n + 1;
        keepText && k <= Math.min(n + 6, spec.pageCount ?? n);
        k++
      ) {
        const more = await itemsOf(k);
        if (specSectionOf(more.map((i) => i.str).join(" "))) break;
        const next = specBase(k);
        if (!next) break;
        toSave.push({
          ...next,
          title: `SECTION ${sec.number} – ${sec.title} (continued)`,
          specSection: { ...sec, continued: true },
          textItems: compactItems(more),
        });
      }
    }
  }
  await savePages(takeoffId, toSave);
  spec.specScanned = to;
  return `Scanned ${spec.name} for spec sections (pages ${from}–${to}).`;
}

/**
 * One AI page task: builds the request (cached page subsets) and calls the
 * stage within the page's persisted budget (see readerRuntime.runAiTask).
 */
async function aiRead<T>(
  page: PageRecord,
  key: AiTaskKey,
  build: () => Promise<
    Omit<import("./ai").StageCall<T>, "budget" | "timeoutMs" | "deadlineAt">
  >,
  takeoffId?: number,
) {
  const { callStage } = await aiModule();
  if (takeoffId === undefined)
    return runAiTask(page, key, async (lim) => {
      const call = await build();
      (await import("./readerRuntime")).countAiInput(
        Math.round((call.pdfBase64?.length ?? 0) * 0.75),
      );
      const r = await callStage({
        ...call,
        budget: lim.budget,
        timeoutMs: lim.timeoutMs,
        deadlineAt: lim.deadlineAt,
      });
      return { data: r.data, attempts: r.attempts };
    });
  // Run-level budget: attempts are reserved before the request and the
  // unused ones refunded; at the limit the task is NOT attempted (and not
  // marked failed) — it stays as remaining work for "Continue reading".
  const budget = await import("./aiBudget");
  const left = TASK_BUDGET.maxCalls - (taskState(page, key)?.calls ?? 0);
  const res = await budget.reserveAiCalls(
    takeoffId,
    Math.max(1, Math.min(budget.MAX_RESERVE, left)),
  );
  if (!res.granted)
    // Not attempted, not failed: stage pre-checks stop selecting work, so
    // this "wait" never loops; the task stays for "Continue reading".
    return {
      ok: false as const,
      wait: new Date(Date.now() + 60_000),
      message: "AI budget for this pass is used up — not attempted.",
    };
  let used = 0;
  try {
    return await runAiTask(
      page,
      key,
      async (lim) => {
        const call = await build();
        (await import("./readerRuntime")).countAiInput(
          Math.round((call.pdfBase64?.length ?? 0) * 0.75),
        );
        const r = await callStage({
          ...call,
          budget: Math.min(lim.budget, res.granted),
          timeoutMs: Math.max(
            1000,
            Math.min(lim.timeoutMs, res.deadlineAt - Date.now()),
          ),
          deadlineAt: Math.min(lim.deadlineAt, res.deadlineAt),
          signal: takeoffSignal(takeoffId),
          // Retryable transport failures end the call: the task goes to a
          // timed waiting state and frees its queue slot (no inline sleep).
          inlineBackoffMaxMs: 0,
        }).catch((e: unknown) => {
          // Dispatched attempts as reported (a cancelled request that may
          // have reached the provider counts as used, never refunded).
          // Unknown → 1 (conservative); a request never dispatched → 0.
          const n = Number(
            (e as { info?: { attempts?: number } }).info?.attempts,
          );
          used = Number.isFinite(n) && n >= 0 ? n : 1;
          throw e;
        });
        used = Math.max(1, Number(r.attempts) || 1);
        return { data: r.data, attempts: r.attempts };
      },
      // Attempt starts are saved (lease-guarded) so a crash is accounted.
      { persist: () => savePage(takeoffId, page) },
    );
  } finally {
    await budget.refundAiCalls(
      takeoffId,
      res.granted - Math.min(used, res.granted),
    );
  }
}

/**
 * Legend sheets of the trades whose symbols are drawn as graphics (the text
 * layer has descriptions but no codes) are read once by the picture reader.
 */
async function tradeLegendStep(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
  projectId: number | null,
): Promise<string | null> {
  if ((await aiBudgetLeft(takeoffId)).exhausted) return null;
  // Only trades in the selected scope (default: electrical) get a legend read.
  const scope = projectId
    ? await (await import("@/server/systemScope")).loadSystemScope(projectId)
    : [];
  const explicit = scope.filter((x) => x.included).map((x) => String(x.system));
  const tradeSelected = (k: string) =>
    !scope.some((x) => !x.included && x.system === k) &&
    (explicit.length ? explicit.includes(k) : k === "electrical");
  const { indexSheets } = await import("@/lib/takeoff/lighting/build");
  const { tradeOfSheet, isLegendSheet } = await import(
    "@/lib/takeoff/bid/trades"
  );
  await loadDefinitionIndex();
  // Legends are read from every non-superseded copy, unresolved ones included.
  const current = indexSheets(pages, [], []).filter((s) => !s.superseded);
  const target = current
    .map((s) => ({
      s,
      p: pages.find((p) => p.fileSha === s.fileSha && p.page === s.page),
    }))
    .find(
      ({ s, p }) =>
        p &&
        tradeSelected(tradeOfSheet(s.sheet)?.key ?? "") &&
        isLegendSheet(s.title) &&
        p.legendSymbols === undefined &&
        !taskWaiting(p, "legend") &&
        definitionCount(p) < 5,
    );
  if (!target?.p) return null;
  const page = target.p;
  const { aiKeyPresent } = await aiModule();
  const f = files.find((x) => x.sha256 === page.fileSha);
  if (!aiKeyPresent() || !f) {
    await savePage(takeoffId, {
      ...page,
      legendSymbols: [],
      legendError: "Picture reader is not configured.",
    });
    return `Legend on ${target.s.sheet} could not be picture-read.`;
  }
  const { legendResponseSchema } = await import("@/lib/takeoff/aiSchemas");
  const r = await aiRead(
    page,
    "legend",
    async () => {
      const { pdf, tiled } = await fileTiles(f, page.page);
      const tiling = tiled
        ? `PDF page 1 is the whole sheet; pages 2-${tiled.tiles + 1} are zoomed tiles of it (${tiled.cols} columns × ${tiled.rows} rows, left-to-right, top-to-bottom). Read the legends from the tiles; list each symbol once even if it appears on two tiles. `
        : "";
      return {
        promptKey: "takeoff_legend",
        pdfBase64: Buffer.from(pdf).toString("base64"),
        instruction: `${tiling}Read ONLY the symbol legends / symbol keys / device keys on this sheet (${target.s.sheet}). Return one entry per legend symbol that carries letters or a tag printed beside or inside the symbol: "tag" exactly as printed (for example F, FS, DH, WAP, D), "description" exactly as printed in the legend. Skip symbols with no printed letters, abbreviation lists and general notes. condition "existing" only when the legend says existing.`,
        schema: legendResponseSchema,
        refId: `bid-${takeoffId}-legend-${page.page}`,
      };
    },
    takeoffId,
  );
  if (r.ok) {
    page.legendSymbols = r.data.symbols.map((x) => ({
      tag: x.tag.toUpperCase().replace(/\s+/g, ""),
      description: x.description,
      condition: x.condition,
    }));
    page.legendError = null;
  } else if (!r.wait) {
    page.legendSymbols = [];
    page.legendError = r.message;
  }
  await savePage(takeoffId, page);
  return r.ok || !r.wait
    ? `Picture-read the legend on ${target.s.sheet}.`
    : `Legend on ${target.s.sheet} waits to retry (${r.message}).`;
}

/** Definition count of a page's stored text, memoised by page content. */
const definitionMemo = new Map<string, number>();
function definitionCount(p: PageRecord): number {
  const items = p.textItems ?? [];
  const key = `${p.fileSha}:${p.page}:${p.version ?? 0}:${items.length}`;
  const hit = definitionMemo.get(key);
  if (hit !== undefined) return hit;
  const n = definitionCountOf(items);
  definitionMemo.set(key, n);
  if (definitionMemo.size > 5000) {
    const oldest = definitionMemo.keys().next().value;
    if (oldest !== undefined) definitionMemo.delete(oldest);
  }
  return n;
}
let definitionCountOf: (items: NonNullable<PageRecord["textItems"]>) => number =
  () => 0;
async function loadDefinitionIndex() {
  const { expandItems } = await import("@/lib/takeoff/bid/trades");
  const { definitionsOn } = await import("@/lib/takeoff/bid/extract");
  definitionCountOf = (items) =>
    definitionsOn(expandItems(items), { allowRoomLike: false }).length;
}

// ─── picture reader (vision) — only where text cannot help ────────────────

const VISION_KEYS: AiTaskKey[] = ["index", "schedule", "plan"];
const TRADE_AI_KEYS: AiTaskKey[] = ["legend", "devices"];

async function visionStep(
  takeoffId: number,
  files: PackageFile[],
  projectId: number,
): Promise<string | null> {
  const pages = await loadPages(takeoffId);
  const { aiKeyPresent } = await aiModule();
  const fileOf = (sha: string) => files.find((f) => f.sha256 === sha);

  // 1) Pages with no text layer: identify them LOCALLY first (title-block
  //    OCR, cached per page), then only unidentified pages adjacent to the
  //    selected (electrical) sequence go to the AI index.
  const scanned = pages.filter(
    (p) =>
      (p.fileKind === "drawings" || p.fileKind === "addendum") &&
      !p.hasText &&
      p.indexSource === "none",
  );
  const ocr = await import("./titleBlockOcr");
  const ocrReady = await ocr.titleOcrAvailable();
  // Each page is OCR'd once per OCR version; an "unavailable" stamp is
  // retried only once the tools exist, a failed/no-sheet result never on
  // every polling step.
  const toOcr = scanned.filter(
    (p) =>
      fileOf(p.fileSha) &&
      (p.titleOcr?.version !== ocr.TITLE_OCR_VERSION ||
        (p.titleOcr.status === "unavailable" && ocrReady)),
  );
  if (toOcr.length && !ocrReady) {
    const fresh = toOcr.filter((p) => p.titleOcr?.status !== "unavailable");
    if (fresh.length) {
      for (const p of fresh)
        p.titleOcr = {
          version: ocr.TITLE_OCR_VERSION,
          sheet: null,
          text: null,
          status: "unavailable",
          error: "tesseract / pdftoppm are not installed on this server",
        };
      await savePages(takeoffId, fresh);
      return `Local title-block OCR is unavailable on this server — ${fresh.length} scanned page(s) go to bounded identification or review.`;
    }
  }
  if (toOcr.length && ocrReady) {
    const batch = toOcr.slice(0, OCR_PER_STEP);
    let found = 0;
    for (let i = 0; i < batch.length; i += OCR_PARALLEL)
      await Promise.all(
        batch.slice(i, i + OCR_PARALLEL).map(async (p) => {
          const f = fileOf(p.fileSha) as PackageFile;
          const t0 = Date.now();
          const r = await timed("ocr", () =>
            ocr.ocrTitleBlock({
              sha: f.sha256,
              page: p.page,
              bytes: () => packageFileBytes(f),
              geometry: p.geometry ?? null,
            }),
          );
          const text = r && "text" in r ? r.text : null;
          const sheet = text ? ocr.sheetFromOcr(text, isSheetNumber) : null;
          p.titleOcr = {
            version: ocr.TITLE_OCR_VERSION,
            sheet,
            text: text ? text.slice(0, 2000) : null,
            status: !r
              ? "unavailable"
              : "error" in r
                ? "failed"
                : sheet
                  ? "ok"
                  : "no_sheet",
            error: r && "error" in r ? r.error : null,
            ms: Date.now() - t0,
          };
          if (sheet) {
            found++;
            p.sheet = normalizeSheet(sheet);
            p.kind = sheetKind(p.sheet, p.title, false);
            p.indexSource = "ocr";
            p.indexDeferred = null;
            const { normalizeSheetId } = await import(
              "@/lib/takeoff/lighting/readingPlan"
            );
            const bldg =
              normalizeSheetId(p.sheet).building ??
              /\b(AMS|CRES|[A-Z]{2,5}(?=\s+(?:BUILDING|BLDG)))\b/.exec(
                text ?? "",
              )?.[1] ??
              null;
            if (bldg && !p.building) p.building = bldg;
          }
        }),
      );
    await savePages(takeoffId, batch);
    return `Identified ${found} of ${batch.length} scanned page(s) from the title block (local OCR, no AI).`;
  }
  const noTextPages = scanned.filter(
    (p) =>
      !p.visionError &&
      !p.indexDeferred &&
      !taskWaiting(p, "index") &&
      fileOf(p.fileSha),
  );
  if (noTextPages.length) {
    // Shared scope decision: neighbouring sheet ids are hints only. A hint
    // of selected scope (or none) allows a BOUNDED AI identification; the
    // rest stays visible as unresolved review — never a full-document sweep.
    const { scanIndexDecision } = await import(
      "@/lib/takeoff/lighting/readingPlan"
    );
    const selected = await selectedSystemsFor(projectId);
    let queued = pages.filter(
      (p) => p.indexSource === "vision" || taskState(p, "index"),
    ).length;
    const deferred: PageRecord[] = [];
    const eligible: PageRecord[] = [];
    for (const p of noTextPages) {
      const same = pages
        .filter((x) => x.fileSha === p.fileSha && x.sheet)
        .sort((a, b) => a.page - b.page);
      const prev = [...same].reverse().find((x) => x.page < p.page);
      const next = same.find((x) => x.page > p.page);
      const near = [prev, next].filter(Boolean) as PageRecord[];
      const d = scanIndexDecision({
        ocr: p.titleOcr ?? null,
        neighbors: near.map((x) => ({ sheet: x.sheet, page: x.page })),
        selected,
        queued: taskState(p, "index") ? queued - 1 : queued,
      });
      if (d.decision === "ai_index") {
        if (!taskState(p, "index")) queued++;
        eligible.push(p);
      } else {
        p.indexDeferred = d.reason;
        deferred.push(p);
      }
    }
    if (deferred.length) {
      await savePages(takeoffId, deferred);
      return `${deferred.length} unidentified scanned page(s) kept for review (no proof of selected scope).`;
    }
    if (!aiKeyPresent()) {
      await markAllVisionUnavailable(takeoffId, pages);
      return "Picture reader is not configured; unreadable pages are flagged.";
    }
    const budget = await aiBudgetLeft(takeoffId);
    if (budget.exhausted) return null;
    if (eligible.length)
      return runQueued(
        takeoffId,
        eligible.map((p) => ({
          key: `index:${p.fileSha}:${p.page}`,
          run: () =>
            readNoTextPage(takeoffId, p, fileOf(p.fileSha) as PackageFile),
        })),
      );
  }
  return visionSchedulesAndPlans(takeoffId, files, pages, projectId);
}

/**
 * Systems in the selected project scope (default Electrical + Lighting),
 * shared by scan identification, fixture and device readers.
 */
async function selectedSystemsFor(projectId: number | null): Promise<string[]> {
  const scope = projectId
    ? await (await import("@/server/systemScope")).loadSystemScope(projectId)
    : [];
  const explicit = scope.filter((x) => x.included).map((x) => String(x.system));
  const excluded = new Set(
    scope.filter((x) => !x.included).map((x) => String(x.system)),
  );
  return [
    ...new Set([
      "electrical",
      "lighting",
      ...explicit.filter((x) => !excluded.has(x)),
    ]),
  ];
}

function emptyScheduler(): import("./schedulerStats").SchedulerSnapshot {
  return {
    concurrency: 0,
    active: 0,
    queued: 0,
    started: 0,
    settled: 0,
    peakActive: 0,
    queueWaitMs: 0,
    stopped: null,
    at: new Date().toISOString(),
  };
}

/**
 * Runs independent page tasks through the bounded work queue: capacity
 * (TAKEOFF_AI_CONCURRENCY, shared with the provider semaphore) is refilled
 * the moment a task settles. Nothing new is dispatched after cancellation /
 * lease loss or once the run budget is exhausted; running siblings settle
 * and save before any configuration error / lease loss is rethrown.
 */
async function runQueued(
  takeoffId: number,
  tasks: import("./workQueue").QueueTask[],
): Promise<string | null> {
  if (!tasks.length) return null;
  const { runWorkQueue } = await import("./workQueue");
  const { aiConcurrency } = await import("./aiConcurrency");
  const sched = await import("./schedulerStats");
  // Live active / queued counts in the progress snapshot (throttled).
  const live = sched.liveWriter(takeoffId, async (l) => {
    const { db, S, eq } = await deps();
    const [row] = await db
      .select({ progress: S.lightingTakeoffs.progress })
      .from(S.lightingTakeoffs)
      .where(eq(S.lightingTakeoffs.id, takeoffId));
    if (!row?.progress) return;
    const prog = JSON.parse(row.progress) as ReadingProgress;
    prog.scheduler = {
      ...(prog.scheduler ?? emptyScheduler()),
      active: l.active,
      queued: l.queued,
      at: new Date().toISOString(),
    };
    await update(takeoffId, { progress: JSON.stringify(prog) });
  });
  try {
    const r = await runWorkQueue(tasks, {
      concurrency: aiConcurrency(),
      canDispatch: async () => {
        if (takeoffSignal(takeoffId)?.aborted) return "cancelled";
        const { takeoffLeaseHeld } = await import("./readerRuntime");
        if (!(await takeoffLeaseHeld(takeoffId)))
          return "cancelled (job lease lost)";
        const b = await aiBudgetLeft(takeoffId);
        return b.exhausted ? (b.reason ?? "AI budget used up") : null;
      },
      onChange: (l) => live.note(l),
    });
    sched.recordStats(takeoffId, r.stats);
    if (r.messages.length) return r.messages.join(" ");
    // Nothing ran: at the budget the pass ends (remaining work listed);
    // after cancellation the step reports it.
    return r.stats.stopped && !r.stats.stopped.startsWith("cancelled")
      ? null
      : r.stats.stopped
        ? "Reading cancelled; no new AI requests were started."
        : null;
  } finally {
    await live.flush();
  }
}

async function aiBudgetLeft(takeoffId: number) {
  return (await import("./aiBudget")).aiBudgetLeft(takeoffId);
}
const OCR_PER_STEP = 24;
const OCR_PARALLEL = 4;

async function readNoTextPage(
  takeoffId: number,
  noText: PageRecord,
  f: PackageFile,
): Promise<string> {
  const { indexResponseSchema } = await import("@/lib/takeoff/aiSchemas");
  const r = await aiRead(
    noText,
    "index",
    async () => ({
      promptKey: "takeoff_index",
      pdfBase64: Buffer.from(await filePage(f, noText.page)).toString("base64"),
      instruction: "Index PDF page 1 of this drawing.",
      schema: indexResponseSchema,
      refId: `lighting-${takeoffId}-index-${noText.page}`,
    }),
    takeoffId,
  );
  if (r.ok) {
    const ip = r.data.pages[0];
    const sheet = ip?.sheetLabel ? normalizeSheet(ip.sheetLabel) : null;
    noText.sheet = sheet;
    noText.title = ip?.title ?? null;
    noText.kind = sheetKind(sheet, noText.title, false);
    noText.indexSource = "vision";
    if (!noText.sheet)
      noText.visionError =
        "No sheet number could be read (not a drawing sheet?).";
  } else if (!r.wait) noText.visionError = r.message;
  await savePage(takeoffId, noText);
  return r.ok || !r.wait
    ? `Picture-read sheet index for ${noText.fileName} p.${noText.page}.`
    : `${noText.fileName} p.${noText.page} waits to retry.`;
}

async function visionSchedulesAndPlans(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
  _projectId: number | null = null,
): Promise<string | null> {
  const { aiKeyPresent } = await aiModule();
  if (aiKeyPresent() && (await aiBudgetLeft(takeoffId)).exhausted) return null;
  const fileOf = (sha: string) => files.find((f) => f.sha256 === sha);
  const provisional = buildLightingResult({ files, pages, projectName: null });
  const pageOf = (s: { fileSha: string; page: number }) =>
    pages.find((x) => x.fileSha === s.fileSha && x.page === s.page);

  // 2) Fixture schedule whose cells are drawn as graphics (only the type
  //    tags are text): read the descriptions by picture.
  const sched = provisional.sheets
    .filter((s) => !s.superseded && s.kind === "fixture_schedule")
    .map((s) => ({ s, p: pageOf(s) }))
    .find(
      ({ p }) =>
        p?.schedule &&
        p.scheduleSource === "text" &&
        !taskWaiting(p, "schedule") &&
        p.schedule.filter((r) => !r.description).length > p.schedule.length / 2,
    );
  if (sched?.p) {
    const page = sched.p;
    if (!aiKeyPresent()) {
      page.scheduleSource = "vision_failed";
      await savePage(takeoffId, page);
      return "Picture reader is not configured; schedule descriptions are blank.";
    }
    const f = fileOf(page.fileSha);
    if (!f) return null;
    const { legendResponseSchema } = await import("@/lib/takeoff/aiSchemas");
    const tags = (page.schedule ?? []).map((r) => r.tag);
    const r = await aiRead(
      page,
      "schedule",
      async () => ({
        promptKey: "takeoff_legend",
        pdfBase64: Buffer.from(await filePage(f, page.page)).toString("base64"),
        instruction: `Read ONLY the LIGHTING FIXTURE SCHEDULE on this page (ignore panelboard schedules). Return one symbol per fixture type row, with "tag" exactly as printed. The types on this schedule are: ${tags.join(", ")}. For each give description, manufacturer, model (catalog number), rating (voltage / wattage / lumens as printed), mounting and notes. sourceKind "fixture_schedule", discipline "electrical", condition "new" unless the row says existing.`,
        schema: legendResponseSchema,
        refId: `lighting-${takeoffId}-schedule-${page.page}`,
      }),
      takeoffId,
    );
    if (r.ok) {
      const bySym = new Map(
        r.data.symbols.map((s) => [s.tag.toUpperCase().replace(/\s+/g, ""), s]),
      );
      let filled = 0;
      for (const row of page.schedule ?? []) {
        const s = bySym.get(row.tag);
        if (!s) continue;
        filled++;
        row.description ||= s.description;
        row.manufacturer ??= s.manufacturer;
        row.model ??= s.model;
        row.mounting ??= s.mounting;
        row.wattage ??= s.rating;
        row.notes ??= s.notes;
      }
      page.scheduleSource = filled ? "vision" : "vision_failed";
    } else if (!r.wait) {
      page.scheduleSource = "vision_failed";
      page.visionError = r.message;
    }
    await savePage(takeoffId, page);
    return `Picture-read the fixture schedule on ${sched.s.sheet}.`;
  }

  // 2b) Schedule the native parser found NO rows in (scanned, graphic or an
  //     unrecognised layout): discover the fixture types by picture. Plan
  //     reading must never depend on text-created fixture types.
  const blank = provisional.sheets
    .filter((s) => !s.superseded && s.kind === "fixture_schedule")
    .map((s) => ({ s, p: pageOf(s) }))
    .find(
      ({ p }) =>
        p &&
        !(p.schedule ?? []).length &&
        p.scheduleSource !== "vision" &&
        p.scheduleSource !== "vision_failed" &&
        !taskWaiting(p, "schedule"),
    );
  if (blank?.p) {
    const page = blank.p;
    const f = fileOf(page.fileSha);
    if (!aiKeyPresent() || !f) {
      page.scheduleSource = "vision_failed";
      page.visionError ??= "The picture reader (AI) is not configured.";
      await savePage(takeoffId, page);
      return `Fixture schedule on ${blank.s.sheet} has no readable text and could not be picture-read.`;
    }
    const { legendResponseSchema } = await import("@/lib/takeoff/aiSchemas");
    const r = await aiRead(
      page,
      "schedule",
      async () => {
        const { pdf, tiled } = await fileTiles(f, page.page);
        return {
          promptKey: "takeoff_legend",
          pdfBase64: Buffer.from(pdf).toString("base64"),
          instruction: `${tiled ? `Page 1 is the whole sheet; pages 2-${tiled.tiles + 1} are zoomed overlapping tiles. List each row once. ` : ""}Read the LIGHTING FIXTURE SCHEDULE (and any luminaire legend) on sheet ${blank.s.sheet}. Ignore panelboard schedules. Return one symbol per fixture type row with "tag" exactly as printed, description, manufacturer, model, rating (voltage / wattage / lumens), mounting and notes. sourceKind "fixture_schedule", discipline "electrical", condition "new" unless the row says existing. If there is no fixture schedule, return no symbols.`,
          schema: legendResponseSchema,
          refId: `lighting-${takeoffId}-schedule-discover-${page.page}`,
        };
      },
      takeoffId,
    );
    if (r.ok) {
      page.schedule = r.data.symbols
        .filter(
          (x) =>
            x.sourceKind === "fixture_schedule" || x.sourceKind === "legend",
        )
        .map((x) => ({
          tag: x.tag.toUpperCase().replace(/\s+/g, ""),
          description: x.description,
          manufacturer: x.manufacturer,
          model: x.model,
          mounting: x.mounting,
          voltage: null,
          wattage: x.rating,
          notes: x.notes,
          statedQty: null,
          box: null,
        }));
      page.scheduleSource = page.schedule.length ? "vision" : "vision_failed";
      if (!page.schedule.length)
        page.visionError = "No fixture schedule rows could be read by picture.";
    } else if (!r.wait) {
      page.scheduleSource = "vision_failed";
      page.visionError = r.message;
    }
    await savePage(takeoffId, page);
    return `Picture-read the fixture schedule rows on ${blank.s.sheet}.`;
  }

  // 3) Plans: every removals plan (dashed removals are never tagged) and
  //    lighting plans where the text layer gave no fixture tags. With no
  //    known fixture types the plan is STILL read: located fixtures are kept
  //    as unresolved types (no guessed product or price), never zero.
  const tags = provisional.fixtureTypes.map((t) => t.tag);
  const targets = planVisionTargets(provisional, pages).filter(
    (s) => !taskWaiting(pageOf(s) as PageRecord, "plan"),
  );
  if (!targets.length) return null;
  if (!aiKeyPresent()) {
    await markAllVisionUnavailable(takeoffId, pages);
    return "Picture reader is not configured; untagged fixtures are flagged.";
  }
  // Each plan is read independently, so a few are read at the same time.
  // Prerequisites (identification, schedule definitions) are complete by
  // now; every ready plan is queued and refilled as reads settle.
  const ready = targets.filter((t) => fileOf(t.fileSha));
  if (!ready.length) return null;
  return runQueued(
    takeoffId,
    ready.map((t) => ({
      key: `plan:${t.fileSha}:${t.page}`,
      run: () =>
        readPlanByPicture(
          takeoffId,
          t,
          pageOf(t) as PageRecord,
          fileOf(t.fileSha) as PackageFile,
          tags,
        ),
    })),
  );
}

/** Plans the fixture picture reader still has to read (planning + steps). */
export function planVisionTargets(
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  pages: PageRecord[],
) {
  const pageOf = (s: { fileSha: string; page: number }) =>
    pages.find((x) => x.fileSha === s.fileSha && x.page === s.page);
  const counted = new Set(
    provisional.groups.filter((g) => g.basis === "text").map((g) => g.sheet),
  );
  return provisional.sheets.filter((s) => {
    if (s.superseded) return false;
    const p = pageOf(s);
    if (!p || p.vision) return false;
    // A failed read used up its persisted budget; it waits for the explicit
    // Retry action.
    if (p.visionError && (p.visionAttempts ?? 1) >= MAX_AUTO_VISION_ATTEMPTS)
      return false;
    if (taskState(p, "plan")?.status === "failed") return false;
    if (s.kind === "removal_plan") return true;
    if (!p.hasText)
      return s.kind === "lighting_plan" || s.kind === "enlarged_plan";
    // Region-level eligibility: one searchable tag does not prove every
    // symbol is searchable. Graphic-only drawing cells need the picture
    // reader even when the page has text hits.
    if (s.kind === "lighting_plan" || s.kind === "enlarged_plan")
      return !counted.has(s.sheet) || !!p.coverage?.visionNeeded;
    return false;
  });
}

async function readPlanByPicture(
  takeoffId: number,
  target: { sheet: string; kind: string },
  page: PageRecord,
  f: PackageFile,
  tags: string[],
): Promise<string> {
  const { planResponseSchema } = await import("@/lib/takeoff/aiSchemas");
  const removal = target.kind === "removal_plan";
  let wasTiled = false;
  const r = await aiRead(
    page,
    "plan",
    async () => {
      const { pdf, tiled } = await fileTiles(f, page.page);
      wasTiled = !!tiled;
      const view = tiled
        ? `Page 1 is the whole sheet for orientation; pages 2-${tiled.tiles + 1} are zoomed tiles in reading order (${tiled.cols} across, ${tiled.rows} down). Count from the tiles; count each fixture once even if it touches two tiles. Report each fixture you can locate as its own count (qty 1) with "box" in coordinates of PAGE 1 (0–1 of the whole sheet, top-left origin) — overlapping reports of one fixture are merged by position afterwards.`
        : "";
      const instruction = removal
        ? `Sheet ${target.sheet} is an ELECTRICAL REMOVALS plan. ${view} Count ONLY existing LIGHT FIXTURES drawn DASHED (to be removed). Do NOT count fixtures marked ERL or EXR, and ignore receptacles, switches, sensors, devices, panels, fire alarm, data, security, AV, theatrical and rigging items. Report condition "demolish". Use tag "TRACK HEAD" for track lighting heads; use the fixture's type tag only if one is printed next to it (types: ${tags.join(", ") || "none"}); otherwise tag "EXISTING". One count per room or area. If a group can't be counted reliably give qty null and ambiguous true.`
        : tags.length
          ? `Sheet ${target.sheet} — LIGHTING plan. ${view} Count ONLY lighting fixtures, using ONLY these schedule types: ${tags.join(", ")}. Ignore controls, sensors, devices, panels and all other trades. "ERL" next to a fixture = condition "relocated". "EXR" = condition "existing". Untagged fixtures: use the type only when certain; otherwise tag "UNKNOWN" (qty 1 with its box).`
          : `Sheet ${target.sheet} — LIGHTING plan. ${view} No fixture schedule is available. Locate and count EVERY lighting fixture: report the type tag only if it is printed beside the fixture, otherwise tag "UNKNOWN". qty 1 per fixture with its box. Ignore controls, sensors, devices, panels and all other trades; ignore legend/schedule samples and the title block. "ERL" = condition "relocated", "EXR" = "existing".`;
      return {
        promptKey: "takeoff_plan",
        pdfBase64: Buffer.from(pdf).toString("base64"),
        instruction,
        schema: planResponseSchema,
        refId: `lighting-${takeoffId}-plan-${target.sheet}`,
      };
    },
    takeoffId,
  );
  if (r.ok) {
    const data = r.data;
    const map: Record<string, FixtureCondition> = {
      new: removal ? "remove" : "new",
      demolish: "remove",
      relocated: "reinstall",
      existing: "remain",
    };
    page.visionComplete = data.complete;
    page.visionUnread = data.unreadRegions;
    const { mergeOverlapDuplicates } = await import(
      "@/lib/takeoff/evidence/observations"
    );
    page.vision = mergeOverlapDuplicates(
      data.counts
        .filter((c) => c.context === "plan" || c.context === "enlarged_detail")
        .map((c): VisionCount => {
          const raw = c.tag.toUpperCase().replace(/\s+/g, " ").trim();
          const known = tags.includes(raw.replace(/\s/g, ""));
          const untaggedExisting =
            removal && /^(EXISTING|UNTAGGED|NONE|\(UNTAGGED\))$/.test(raw);
          const tag = known
            ? raw.replace(/\s/g, "")
            : /TRACK/.test(raw)
              ? TRACK_HEAD
              : untaggedExisting || (removal && !raw)
                ? UNTAGGED
                : raw;
          return {
            tag,
            rawTag: c.tag,
            // Unknown tags and uncountable groups stay as unresolved
            // observations with their evidence — never silently dropped.
            unresolved:
              (!known && tag !== TRACK_HEAD && tag !== UNTAGGED) || c.ambiguous,
            view: c.context === "enlarged_detail" ? "enlarged" : "plan",
            condition: map[c.condition] ?? (removal ? "remove" : "new"),
            qty: c.ambiguous ? null : c.qty,
            region: c.region,
            box: c.box,
            // A grouped count with no position cannot be checked against the
            // tile overlap: say so instead of presenting it as verified.
            note:
              wasTiled && !c.box && (c.qty ?? 0) > 1
                ? [
                    c.note,
                    "grouped count without positions — tile-overlap duplicates not verifiable",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : c.note,
          };
        }),
    );
    page.visionError = null;
    page.visionAttempts = 0;
  } else if (!r.wait) {
    // The persisted budget already covered every retry: final until Retry.
    page.visionError = r.message;
    page.visionAttempts = MAX_AUTO_VISION_ATTEMPTS;
  }
  await savePage(takeoffId, page);
  return r.ok || !r.wait
    ? `Picture-read ${target.sheet}.`
    : `${target.sheet} waits to retry.`;
}

// ─── selected-system (non-lighting) picture reading ───────────────────────

export const DEVICE_VISION_VERSION = 3;
/** Automatic retries of a failed picture read before an explicit Retry is needed. */
export const MAX_AUTO_VISION_ATTEMPTS = 2;
/**
 * Systems read as graphic device symbols. Electrical covers receptacles,
 * switches, lighting controls, disconnects and equipment connections — the
 * lighting FIXTURE pass ignores those, so they must be read here.
 */
const DEVICE_SYSTEMS = [
  "electrical",
  "fire_alarm",
  "communications",
  "security",
  "av",
  "theatrical",
  "rigging",
] as const;
type DeviceSystem = (typeof DEVICE_SYSTEMS)[number];

type TriageFn =
  typeof import("@/lib/takeoff/lighting/deviceTriage").triageDevicePage;

/**
 * Relevance triage of every current drawing page for the SELECTED, not
 * excluded, device systems (see lib/takeoff/lighting/deviceTriage.ts):
 * include / uncertain pages are read, excluded pages are not — each with a
 * visible reason. Scanned pages and pages whose text names a selected system
 * or shows devices are never excluded. Legend/schedule sheets are context,
 * never instance sheets.
 */
export function deviceTriageAll(
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  pages: PageRecord[],
  scope: { system: string; included: boolean }[],
  systemsOnPage: (t: string) => string[],
  triage: TriageFn = triageDevicePage,
) {
  const excluded = new Set(
    scope.filter((x) => !x.included).map((x) => x.system),
  );
  const explicit = scope.filter((x) => x.included).map((x) => x.system);
  // No confirmed scope = the default Electrical + Lighting workflow: other
  // systems (AV, theatrical, rigging, security, fire alarm, communications)
  // are read only when the estimator selects them.
  const selected = (k: string) =>
    (DEVICE_SYSTEMS as readonly string[]).includes(k) &&
    !excluded.has(k) &&
    (explicit.length ? explicit.includes(k) : k === "electrical");
  const allowed = DEVICE_SYSTEMS.filter(selected);
  const defaults = (
    explicit.length
      ? explicit.filter(selected)
      : selected("electrical")
        ? ["electrical"]
        : []
  ) as DeviceSystem[];
  const pageOf = (s: { fileSha: string; page: number }) =>
    pages.find((x) => x.fileSha === s.fileSha && x.page === s.page);
  const text = (p: PageRecord) =>
    [p.title ?? "", ...(p.textItems ?? []).map((i) => i[0])].join(" ");
  return provisional.sheets
    .filter(
      (s) =>
        (s.status ?? (s.superseded ? "superseded" : "current")) === "current" &&
        !["fixture_schedule", "legend"].includes(s.kind),
    )
    .map((s) => ({ s, p: pageOf(s) }))
    .filter(
      (t): t is { s: typeof t.s; p: PageRecord } =>
        !!t.p && (t.p.fileKind === "drawings" || t.p.fileKind === "addendum"),
    )
    .map(({ s, p }) => {
      // Panel / equipment schedules: a text-layer schedule is parsed from
      // its text; a SCAN goes to the reader for equipment only — its
      // symbols are never installed device counts.
      if (s.kind === "panel_schedule") {
        const scanned = !p.hasText || !(p.textItems ?? []).length;
        const sys = selected("electrical") ? (["electrical"] as const) : [];
        const t: import("@/lib/takeoff/lighting/types").DeviceTriage =
          scanned && sys.length
            ? {
                disposition: "include",
                reason:
                  "Scanned panel/equipment schedule — read for equipment and feeders only (no device counts)",
                systems: [...sys],
                equipmentOnly: true,
              }
            : {
                disposition: "exclude",
                reason: scanned
                  ? "Scanned panel schedule, but electrical is not selected"
                  : "Panel schedule with a text layer — equipment read from its text",
                systems: [],
              };
        return { s, p, triage: t, systems: t.systems as DeviceSystem[] };
      }
      const t = triage({
        page: { ...p, kind: s.kind as PageRecord["kind"] },
        selected: allowed,
        defaults,
        named: systemsOnPage(text(p)).filter(selected),
      });
      return { s, p, triage: t, systems: t.systems as DeviceSystem[] };
    });
}

/** Pages the device reader still has to read (include + uncertain). */
export function deviceVisionTargets(
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  pages: PageRecord[],
  scope: { system: string; included: boolean }[],
  systemsOnPage: (t: string) => string[],
  triage: TriageFn = triageDevicePage,
) {
  return deviceTriageAll(
    provisional,
    pages,
    scope,
    systemsOnPage,
    triage,
  ).filter(
    (t) =>
      (t.triage.disposition === "include" ||
        t.triage.disposition === "uncertain") &&
      t.systems.length > 0 &&
      !deviceVisionDone(t.p),
  );
}

function deviceVisionDone(p: PageRecord, context?: string) {
  if (p.deviceVisionVersion !== DEVICE_VISION_VERSION) return false;
  // Scope, legends, prompt, model or rendering changed since this read.
  if (context !== undefined && p.deviceVisionContext !== context) return false;
  if (!p.deviceVisionError) return true;
  return (p.deviceVisionAttempts ?? 1) >= MAX_AUTO_VISION_ATTEMPTS;
}

/** Runs after the trade text layer is stored; bounded per call (checkpointed per page). */
async function deviceVisionPass(
  takeoffId: number,
  files: PackageFile[],
  projectId: number | null,
): Promise<string | null> {
  const pages = await loadPages(takeoffId);
  // The builder may annotate page objects; keep the records we save pristine.
  const provisional = buildLightingResult({
    files,
    pages: structuredClone(pages),
    projectName: null,
  });
  return deviceVisionStep(takeoffId, files, pages, provisional, projectId);
}

async function deviceTriageFor(
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  pages: PageRecord[],
  projectId: number | null,
) {
  const { systemsOnPage } = await import("@/lib/takeoff/evidence/scope");
  const scope = projectId
    ? await (await import("@/server/systemScope")).loadSystemScope(projectId)
    : [];
  return deviceTriageAll(
    provisional,
    pages,
    scope,
    systemsOnPage,
    triageDevicePage,
  );
}

async function deviceVisionStep(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  projectId: number | null,
): Promise<string | null> {
  const fileOf = (sha: string) => files.find((f) => f.sha256 === sha);
  const all = await deviceTriageFor(provisional, pages, projectId);
  // Every page's disposition is stored once so the Files view can show why
  // a page is or is not picture-read.
  const unrecorded = all.filter(
    (t) =>
      t.p.deviceTriage?.disposition !== t.triage.disposition ||
      t.p.deviceTriage?.reason !== t.triage.reason,
  );
  if (unrecorded.length) {
    for (const t of unrecorded) t.p.deviceTriage = t.triage;
    await savePages(
      takeoffId,
      unrecorded.map((t) => t.p),
    );
  }
  const legends = provisional.sheets.filter(
    (s) =>
      (s.kind === "legend" || s.kind === "fixture_schedule") &&
      (s.status ?? "current") === "current",
  );
  const legendsFor = (t: (typeof all)[number]) =>
    legends
      .filter(
        (l) =>
          (l.building ?? null) === (t.s.building ?? null) ||
          (l.building ?? null) === null,
      )
      .slice(0, MAX_LEGEND_PAGES);
  const ai = await aiModule();
  const fp = ai.aiKeyPresent()
    ? (await ai.promptFingerprint("takeoff_devices")).hash
    : "no-ai";
  const { TILE_TARGET_PT, TILE_OVERLAP_PT } = await import("./tiles");
  const contextOf = (t: (typeof all)[number]) =>
    [
      `v${DEVICE_VISION_VERSION}`,
      fp,
      `tiles${TILE_TARGET_PT}/${TILE_OVERLAP_PT}`,
      t.triage.equipmentOnly ? "equip" : "",
      [...t.systems].sort().join(","),
      legendsFor(t)
        .map((l) => `${l.fileSha.slice(0, 12)}:${l.page}`)
        .join(","),
    ].join("|");
  const targets = all.filter(
    (t) =>
      (t.triage.disposition === "include" ||
        t.triage.disposition === "uncertain") &&
      t.systems.length > 0 &&
      !deviceVisionDone(t.p, contextOf(t)) &&
      taskState(t.p, "devices")?.status !== "failed" &&
      !taskWaiting(t.p, "devices") &&
      fileOf(t.p.fileSha),
  );
  if (!targets.length) return null;
  if (!ai.aiKeyPresent()) {
    // Unavailable reading stays unresolved (system incomplete), never zero.
    for (const t of targets) {
      t.p.deviceVisionSystems = t.systems;
      t.p.deviceVisionError = "The picture reader (AI) is not configured.";
      t.p.deviceVisionVersion = DEVICE_VISION_VERSION;
      t.p.deviceVisionContext = contextOf(t);
      // Blocked, not attempted: a later Retry after configuring makes it eligible.
      t.p.deviceVisionAttempts = MAX_AUTO_VISION_ATTEMPTS;
    }
    await savePages(
      takeoffId,
      targets.map((t) => t.p),
    );
    return "Picture reader is not configured; selected device systems stay unresolved.";
  }
  const left = await aiBudgetLeft(takeoffId);
  if (left.exhausted) return null;
  // Pages are read in parallel through the bounded queue (refilled as each
  // settles); each page is saved the moment its read settles. The bands of
  // one page stay serial (they share one task budget and checkpoint array).
  return runQueued(
    takeoffId,
    targets.map((t) => ({
      key: `devices:${t.p.fileSha}:${t.p.page}`,
      run: async () => {
        const msg = await readDevicesByPicture(
          takeoffId,
          t.s,
          t.p,
          fileOf(t.p.fileSha) as PackageFile,
          t.systems,
          legendsFor(t).map((l) => ({
            sheet: l.sheet,
            page: l.page,
            file: fileOf(l.fileSha) ?? null,
            definitions: parsedDefinitions(
              pages.find((x) => x.fileSha === l.fileSha && x.page === l.page),
            ),
          })),
          t.triage.equipmentOnly === true,
          contextOf(t),
        );
        if (t.p.deviceVisionVersion === DEVICE_VISION_VERSION)
          t.p.deviceVisionContext = contextOf(t);
        await savePage(takeoffId, t.p);
        return msg;
      },
    })),
  );
}

const MAX_LEGEND_PAGES = 3;

/** Definitions already parsed from a legend/schedule page (reused, not re-read). */
function parsedDefinitions(p: PageRecord | undefined): string[] {
  if (!p) return [];
  return [
    ...(p.legendSymbols ?? []).map((x) => `${x.tag} = ${x.description}`),
    ...(p.schedule ?? [])
      .filter((r) => r.description)
      .map((r) => `${r.tag} = ${r.description}`),
  ];
}
/** Upper bound on deliberate dense-sheet splitting (bands per sheet). */
const MAX_DEVICE_BANDS = 3;

const DEVICE_REPLY_SHAPE = `Reply with JSON only, in exactly this shape (top-level key "devices", NOT "counts"): {"devices":[{"system":"electrical|fire_alarm|communications|security|av|theatrical|rigging","category":"wiring_device|lighting_control|gear|equipment_connection|raceway_wire|fire_alarm|communications|security|av|theatrical|rigging" or null,"itemType":glossary key or null,"symbol":"as printed","definition":text or null,"definitionSheet":sheet or null,"action":"new|remove|relocate|remain","scope":"BASE" or alternate id,"qty":number or null,"unit":"EA|LF","basis":"counted|stated|measured","region":room/area or null,"size":text or null,"poles":integer or null,"furnishedByOthers":true|false,"confidence":"high|medium|low","context":"plan|legend|schedule|detail|riser|note","ambiguous":true|false,"note":text or null,"box":{"x":0-1,"y":0-1,"w":0-1,"h":0-1} or null}],"equipment":[{"tag":"as printed","kind":"panelboard|switchboard|transformer|ats|generator|disconnect|dimmer_rack|relay_rack","amps":number or null,"kva":number or null,"voltage":text or null,"action":"new|remove|relocate|remain","context":"plan|schedule|riser|detail","scope":"BASE" or alternate id,"note":text or null}],"feeders":[{"from":text or null,"to":text or null,"sets":integer or null,"conductorsPerSet":integer or null,"conductorSize":text or null,"conductorMaterial":"CU|AL" or null,"groundSize":text or null,"groundsPerSet":integer or null,"conduitSize":text or null,"conduitType":text or null,"statedLengthFt":number or null,"note":text or null}],"scopeNotes":[text],"questions":[text],"unreadRegions":[text],"complete":true|false}. Use only the listed values: a theatrical fixture is system "theatrical", category "theatrical", itemType "theatrical_fixture".`;

/** Bump when band cropping / coordinate mapping changes (parts re-read). */
export const DEVICE_BAND_VERSION = 1;

async function readDevicesByPicture(
  takeoffId: number,
  target: { sheet: string; building?: string | null },
  page: PageRecord,
  f: PackageFile,
  systems: DeviceSystem[],
  legendPages: {
    sheet: string;
    page: number;
    file: PackageFile | null;
    /** Parsed definitions ("tag = description"); sent as text, not pages. */
    definitions?: string[];
  }[],
  equipmentOnly = false,
  context = "",
): Promise<string> {
  const { deviceVisionReplySchema } = await import("@/lib/takeoff/aiSchemas");
  const { ITEM_TYPES } = await import("@/lib/takeoff/itemTypes");
  type Reply = import("@/lib/takeoff/aiSchemas").DeviceVisionResponse;
  const label = systems.map((x) => x.replace("_", " ")).join(", ");
  const types = Object.entries(ITEM_TYPES)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  const only = equipmentOnly
    ? `This sheet is a panel/equipment SCHEDULE: report ONLY "equipment" (tag, kind, amps/kVA, voltage, action) and "feeders"; return "devices": [] — schedule rows are not installed devices. `
    : "";
  const body = (boxWhere: string) =>
    `Sheet ${target.sheet}${target.building ? ` (building ${target.building})` : ""}. Count ONLY devices of these selected systems: ${label}. "electrical" means receptacles, switches, dimmers, occupancy/daylight sensors, lighting control stations, disconnects, junction boxes, equipment connections, panels and other power devices — NOT lighting fixtures (counted separately). Give each device "itemType" from this glossary: ${types}. Give "definition" as the legend text and "definitionSheet" where it is defined. Do NOT report symbols drawn inside a legend, schedule or title block as installed devices (context "legend"/"schedule"). Do not infer counts from general notes. Give each group its "system", "category", "action" (new / remove / relocate / remain), "scope" ("BASE" or the alternate id). Report ONE group per symbol + action + region with the count in "qty" (do not list each symbol separately); "box" in ${boxWhere}, or null. Linear items use unit "LF" with a length ONLY when written on the sheet (basis "stated"); never scale or estimate a length. Panels/gear go in "equipment" and feeders (both endpoints) in "feeders", including those on risers, one-lines and schedules. If a group cannot be identified or counted reliably give qty null and ambiguous true. List any region you could not read in unreadRegions and set complete false. ${DEVICE_REPLY_SHAPE}`;
  const refId = `lighting-${takeoffId}-devices-${target.sheet}`;
  const schema =
    deviceVisionReplySchema as unknown as import("zod").ZodType<Reply>;

  // Whole sheet: overview + overlapping tiles + the applicable legends.
  const readWhole = () =>
    aiRead(
      page,
      "devices",
      async () => {
        const { appendPages } = await import("./tiles");
        const { pdf: base, tiled } = await fileTiles(f, page.page);
        const planPages = tiled ? tiled.tiles + 1 : 1;
        const attached: { sheet: string; at: number }[] = [];
        const extra: Uint8Array[] = [];
        for (const l of legendPages) {
          if (!l.file || l.sheet === target.sheet) continue;
          extra.push(await filePage(l.file, l.page));
          attached.push({
            sheet: l.sheet,
            at: planPages + attached.length + 1,
          });
        }
        const pdf = extra.length
          ? await timed("subset", () => appendPages(base, extra))
          : base;
        const view = tiled
          ? `PDF page 1 is the whole sheet ${target.sheet}; pages 2-${planPages} are overlapping zoomed tiles of it (${tiled.cols} across, ${tiled.rows} down, reading order). Count from the tiles; a symbol seen on two tiles is ONE device. `
          : `PDF page 1 is sheet ${target.sheet}. `;
        const legendText = attached.length
          ? `Applicable legend/schedule sheets are attached as PDF page(s) ${attached.map((a) => `${a.at} (${a.sheet})`).join(", ")}; use them ONLY to identify symbols — never count symbols on those pages. `
          : "Use any legend printed on this sheet to identify symbols. ";
        return {
          // Its own prompt: takeoff_plan's system prompt asks for "counts" with
          // discipline/condition, contradicting this call's devices/system/action
          // contract (and a customized plan prompt must not change this reply).
          promptKey: "takeoff_devices",
          pdfBase64: Buffer.from(pdf).toString("base64"),
          instruction: `${only}${view}${legendText}${body("PAGE 1 coordinates (0–1 of the whole sheet, top-left origin) around the group")}`,
          schema,
          refId,
        };
      },
      takeoffId,
    );

  // Dense sheet: ONE physically cropped band (+ its tiles) per request — the
  // rest of the sheet is not resent. Parsed legend definitions go as text;
  // a legend page is attached only when it has no parsed definitions.
  const readBand = async (band: number, bands: number) => {
    const { bandSubset } = await import("./readerRuntime");
    const geo = await bandSubset(f, page.page, band, bands, () =>
      packageFileBytes(f),
    );
    const r = await aiRead(
      page,
      "devices",
      async () => {
        const { appendPages } = await import("./tiles");
        const planPages = geo.tiles + 1;
        const defs = legendPages.flatMap((l) =>
          (l.definitions ?? []).map((d) => `${d} [${l.sheet}]`),
        );
        const needPages = legendPages.filter(
          (l) => l.file && l.sheet !== target.sheet && !l.definitions?.length,
        );
        const extra: Uint8Array[] = [];
        for (const l of needPages)
          extra.push(await filePage(l.file as PackageFile, l.page));
        const pdf = extra.length
          ? await timed("subset", () => appendPages(geo.pdf, extra))
          : geo.pdf;
        const pct = (v: number) => Math.round(v * 100);
        const view = `DENSE SHEET, PART ${band + 1} OF ${bands}: PDF page 1 is ONLY the horizontal band of sheet ${target.sheet} from about ${pct(geo.crop.y / geo.dispH)}% to ${pct((geo.crop.y + geo.crop.h) / geo.dispH)}% of its height${geo.tiles ? `; pages 2-${planPages} are overlapping zoomed tiles of that band (${geo.cols} across, reading order) — a symbol on two tiles is ONE device` : ""}. Other parts are read separately. `;
        const legendText = [
          defs.length
            ? `Symbol definitions from the applicable legends/schedules: ${defs.slice(0, 120).join("; ")}. `
            : "",
          needPages.length
            ? `Legend/schedule sheets attached as PDF page(s) ${needPages.map((l, i) => `${planPages + i + 1} (${l.sheet})`).join(", ")}; use them ONLY to identify symbols — never count symbols on them. `
            : "",
          !defs.length && !needPages.length
            ? "Use any legend printed in this band to identify symbols. "
            : "",
        ].join("");
        return {
          promptKey: "takeoff_devices",
          pdfBase64: Buffer.from(pdf).toString("base64"),
          instruction: `${only}${view}${legendText}${body("PAGE 1 coordinates (0–1 of THIS BAND image, top-left origin) around the group — give a box for every group")}`,
          schema,
          refId: `${refId}-band${band + 1}of${bands}`,
        };
      },
      takeoffId,
    );
    if (!r.ok) return r;
    // Crop coordinates → whole-sheet coordinates; the band owns a symbol
    // whose centre is in its core (overlap duplicates belong to one band).
    const { cropBoxToPage, ownsBox } = await import("./tiles");
    const last = band === bands - 1;
    type Dev = Reply["devices"][number];
    const devices = r.data.devices.flatMap((d): Dev[] => {
      if (!d.box)
        return [
          {
            ...d,
            ambiguous: true,
            note: [d.note, "no position in a split read — not counted"]
              .filter(Boolean)
              .join(" · "),
          },
        ];
      const box = cropBoxToPage(d.box, geo.crop, geo.dispW, geo.dispH);
      return ownsBox(geo.core, box, last) ? [{ ...d, box }] : [];
    });
    return { ok: true as const, data: { ...r.data, devices } };
  };

  // Dense sheets: a reply cut off even after the corrective retries is split
  // deliberately into non-overlapping horizontal bands (bounded: 3).
  const bands = page.deviceVisionBands ?? 1;
  const partsCtx = `${context}|bands${bands}|crop-v${DEVICE_BAND_VERSION}`;
  // Completed bands are checkpointed on the page (already in sheet
  // coordinates) and reused only for the same reading context and band
  // geometry; one page task budget covers every band, split and retry.
  const saved =
    page.deviceVisionParts?.length === bands &&
    // An explicit matching fingerprint is required: an old checkpoint
    // without one (or another context) is not reused.
    page.deviceVisionPartsContext === partsCtx
      ? page.deviceVisionParts
      : null;
  const parts: Reply[] = [];
  let r:
    | { ok: true; data: Reply }
    | Awaited<ReturnType<typeof readWhole>>
    | null = null;
  const { countAiReused } = await import("./readerRuntime");
  for (let band = 0; band < bands; band++) {
    const done = saved?.[band];
    if (done) {
      countAiReused();
      parts.push(done);
      r = { ok: true, data: done };
      continue;
    }
    r = bands === 1 ? await readWhole() : await readBand(band, bands);
    if (!r.ok) break;
    parts.push(r.data);
    if (bands > 1) {
      page.deviceVisionParts = Array.from(
        { length: bands },
        (_, i) => parts[i] ?? saved?.[i] ?? null,
      );
      page.deviceVisionPartsContext = partsCtx;
      await savePage(takeoffId, page);
    }
  }
  if (
    r &&
    !r.ok &&
    !r.wait &&
    /cut off|truncat/i.test(r.message) &&
    bands < MAX_DEVICE_BANDS
  ) {
    page.deviceVisionBands = bands + 1;
    page.deviceVisionParts = undefined;
    page.deviceVisionPartsContext = undefined;
    // The split read continues under the SAME page task budget: the failed
    // task is reopened (status only), its calls/time stay counted.
    const t = page.aiTasks?.devices;
    if (t && t.status === "failed" && t.calls < TASK_BUDGET.maxCalls)
      page.aiTasks = {
        ...page.aiTasks,
        devices: { ...t, status: "waiting", retryAt: null },
      };
    return `Devices on ${target.sheet}: reply too long — splitting the sheet into ${bands + 1} cropped bands.`;
  }
  if (!r) return `Devices on ${target.sheet}: nothing read.`;
  if (!r.ok && r.wait)
    return `Devices on ${target.sheet} wait to retry (${r.message}).`;
  page.deviceVisionSystems = systems;
  page.deviceVisionVersion = DEVICE_VISION_VERSION;
  if (!r.ok) {
    // The persisted budget covered every retry layer: final until Retry.
    page.deviceVisionError = r.message;
    page.deviceVisionAttempts = MAX_AUTO_VISION_ATTEMPTS;
    return `Devices on ${target.sheet} could not be read.`;
  }
  const seenEq = new Set<string>();
  const seenFd = new Set<string>();
  const data = {
    // Split parts are already owned/mapped per band (see readBand).
    devices: parts.flatMap((p) => p.devices),
    // Equipment / feeders can sit in any band: union, one per identity.
    equipment: parts
      .flatMap((p) => p.equipment ?? [])
      .filter((e) => {
        const k = `${e.tag.trim().toUpperCase()}|${e.action}|${e.context}`;
        if (seenEq.has(k)) return false;
        seenEq.add(k);
        return true;
      }),
    feeders: parts
      .flatMap((p) => p.feeders ?? [])
      .filter((x) => {
        const k = JSON.stringify([x.from, x.to, x.conductorSize, x.sets]);
        if (seenFd.has(k)) return false;
        seenFd.add(k);
        return true;
      }),
    questions: parts.flatMap((p) => p.questions ?? []),
    scopeNotes: parts.flatMap((p) => p.scopeNotes ?? []),
    unreadRegions: parts.flatMap((p) => p.unreadRegions ?? []),
    complete: parts.every((p) => p.complete),
  };
  const allowed = new Set<string>(systems);
  const enlarged = page.kind === "enlarged_plan";
  const { toDeviceObservation } = await import(
    "@/lib/takeoff/evidence/deviceAdapter"
  );
  const { categoryOfItemType } = await import("@/lib/takeoff/itemTypes");
  const { mergeDeviceDuplicates } = await import(
    "@/lib/takeoff/evidence/deviceMerge"
  );
  page.deviceVision = mergeDeviceDuplicates(
    data.devices
      // Legend / schedule / note symbols are definitions, never installed
      // quantities. Riser/schedule EQUIPMENT and feeders are kept below.
      .filter(
        (d) =>
          !equipmentOnly && (d.context === "plan" || d.context === "detail"),
      )
      // A system the reader was not asked for (or that is excluded) is not counted.
      .filter((d) => allowed.has(d.system))
      .map((d) => toDeviceObservation(d, categoryOfItemType, enlarged)),
  );
  page.deviceEquipment = (data.equipment ?? []).map((e) => ({
    tag: e.tag.trim().toUpperCase(),
    kind: e.kind,
    amps: e.amps,
    kva: e.kva,
    voltage: e.voltage,
    action: e.action,
    context: e.context,
    note: e.note,
    scope: e.scope ?? null,
  }));
  page.deviceFeeders = data.feeders ?? [];
  page.deviceQuestions = data.questions ?? [];
  page.deviceScopeNotes = data.scopeNotes ?? [];
  page.deviceVisionUnread = data.unreadRegions;
  page.deviceVisionComplete = data.complete && !data.unreadRegions.length;
  page.deviceVisionError = undefined;
  page.deviceVisionAttempts = 0;
  page.deviceVisionParts = undefined;
  page.deviceVisionPartsContext = undefined;
  return `Picture-read selected devices on ${target.sheet}.`;
}

/**
 * Explicit Retry: clears ONLY failed/blocked picture reads so the next job
 * pass reruns them with the current configuration. Successful reads, text
 * and decisions are untouched.
 */
export async function resetFailedVision(takeoffId: number): Promise<number> {
  const pages = await loadPages(takeoffId);
  let n = 0;
  const { resetTaskBudgets } = await import("./readerRuntime");
  for (const p of pages) {
    // A fresh persisted AI budget for every failed/waiting task.
    let changed = resetTaskBudgets(p);
    if (p.visionError) {
      p.visionError = null;
      p.vision = null;
      p.visionAttempts = 0;
      if (p.scheduleSource === "vision_failed") p.scheduleSource = undefined;
      changed = true;
    }
    if (p.deviceVisionError) {
      p.deviceVisionError = undefined;
      p.deviceVisionVersion = undefined;
      p.deviceVision = undefined;
      p.deviceVisionAttempts = 0;
      changed = true;
    }
    if (p.legendError) {
      p.legendSymbols = undefined;
      p.legendError = null;
      changed = true;
    }
    if (changed) {
      n++;
      await savePage(takeoffId, p);
    }
  }
  return n;
}

async function markAllVisionUnavailable(
  takeoffId: number,
  pages: PageRecord[],
) {
  for (const p of pages) {
    if (
      (p.fileKind === "drawings" || p.fileKind === "addendum") &&
      ((!p.hasText && p.indexSource === "none") ||
        p.kind === "removal_plan" ||
        p.kind === "lighting_plan") &&
      !p.vision &&
      !p.visionError
    ) {
      p.visionError = "The picture reader (AI) is not configured.";
      p.visionAttempts = MAX_AUTO_VISION_ATTEMPTS;
      await savePage(takeoffId, p);
    }
  }
}

/**
 * Re-applies pricing to every finished (draft) takeoff of a project from its
 * stored quantities — run after a Price Book selection or a company rate
 * changes. No PDF reading, no model calls. Issued estimates are separate
 * immutable snapshots and are not touched.
 */
export type RepriceSummary = {
  /** Draft takeoffs repriced now. */
  repriced: number;
  /** Still being read (or stopped): priced from the current book when built. */
  pending: number;
  failed: { id: number; error: string }[];
};

export async function repriceProjectTakeoffs(
  projectId: number,
): Promise<RepriceSummary> {
  const { db, S, eq } = await deps();
  const runs = await db
    .select({ id: S.lightingTakeoffs.id, status: S.lightingTakeoffs.status })
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.projectId, projectId));
  const out: RepriceSummary = { repriced: 0, pending: 0, failed: [] };
  for (const r of runs) {
    if (r.status === "failed" || r.status === "uploading") continue;
    if (r.status !== "ready") {
      out.pending++;
      continue;
    }
    try {
      await buildAndStoreResult(r.id);
      out.repriced++;
    } catch (e) {
      out.failed.push({
        id: r.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}
