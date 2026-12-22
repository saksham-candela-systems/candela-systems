/**
 * Runtime support for the drawing reader:
 *
 * - Step timings (download, PDF open, text, graphics, subset/tiling, AI,
 *   database) collected per worker step, so concurrency is tuned from
 *   measurements rather than guesses.
 * - Bounded caches of immutable page subsets and tiled page PDFs, keyed by the
 *   file's content hash (a stored file never changes under its hash) and the
 *   subset/tiling version. One source PDF is parsed by pdf-lib once, not once
 *   per target and per attached legend.
 * - One persisted AI budget per page task (`runAiTask`). The budget covers
 *   provider calls AND elapsed time across every layer (stage retries, job
 *   step retries, explicit resumes until a Retry resets it), so retries can
 *   never multiply. A transient failure waits (Retry-After honoured) without
 *   failing the step; an exhausted budget records an actionable error on that
 *   task only.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { PackageFile, PageRecord } from "@/lib/takeoff/lighting/types";

// ─── timings ───────────────────────────────────────────────────────────────

export type TimingKey =
  | "download"
  | "pdfOpen"
  | "text"
  | "graphics"
  | "subset"
  | "ai"
  | "ocr"
  | "db";
export type StepTimings = Record<TimingKey, number> & {
  /** Provider attempts, retries included. */
  aiCalls: number;
  /** Bytes of PDF input built for provider requests (per request build). */
  aiInputBytes?: number;
  /** Request builds that were answered from a checkpoint instead. */
  aiReused?: number;
};

export const emptyTimings = (): StepTimings => ({
  download: 0,
  pdfOpen: 0,
  text: 0,
  graphics: 0,
  subset: 0,
  ai: 0,
  ocr: 0,
  db: 0,
  aiCalls: 0,
  aiInputBytes: 0,
  aiReused: 0,
});

const KEY = Symbol.for("candela.readerTimings");
const g = globalThis as unknown as Record<
  symbol,
  AsyncLocalStorage<StepTimings> | undefined
>;
const als: AsyncLocalStorage<StepTimings> =
  g[KEY] ?? new AsyncLocalStorage<StepTimings>();
g[KEY] = als;

export function withTimings<T>(t: StepTimings, fn: () => Promise<T>) {
  return als.run(t, fn);
}

export async function timed<T>(key: TimingKey, fn: () => Promise<T>) {
  const t = als.getStore();
  if (!t) return fn();
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    t[key] += performance.now() - t0;
  }
}

export function countAiCalls(n: number) {
  const t = als.getStore();
  if (t) t.aiCalls += n;
}

export function countAiInput(bytes: number) {
  const t = als.getStore();
  if (t) t.aiInputBytes = (t.aiInputBytes ?? 0) + bytes;
}

export function countAiReused(n = 1) {
  const t = als.getStore();
  if (t) t.aiReused = (t.aiReused ?? 0) + n;
}

export function addTimings(a: StepTimings, b: StepTimings): StepTimings {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof StepTimings)[])
    out[k] = Math.round((a[k] ?? 0) + (b[k] ?? 0));
  return out;
}

// ─── bounded subset caches ─────────────────────────────────────────────────

/** Bump when the subset/tiling output changes so old entries are not reused. */
export const SUBSET_VERSION = 1;
const SUBSET_CACHE_BYTES = 96 * 1024 * 1024;
const SOURCE_DOCS = 2;

type PdfLibDoc = import("pdf-lib").PDFDocument;
const sourceDocs = new Map<string, Promise<PdfLibDoc>>();
const subsets = new Map<string, Promise<Uint8Array>>();
const sizes = new Map<string, number>();
let cachedBytes = 0;

function touch<V>(m: Map<string, V>, k: string, v: V) {
  m.delete(k);
  m.set(k, v);
}

/** pdf-lib parse of one stored file (content-addressed), LRU of two. */
async function sourceDoc(
  f: PackageFile,
  bytes: () => Promise<Uint8Array>,
): Promise<PdfLibDoc> {
  const hit = sourceDocs.get(f.sha256);
  if (hit) {
    touch(sourceDocs, f.sha256, hit);
    return hit;
  }
  const p = (async () => {
    const b = await bytes();
    const { PDFDocument } = await import("pdf-lib");
    return timed("pdfOpen", () =>
      PDFDocument.load(b, { ignoreEncryption: true }),
    );
  })();
  sourceDocs.set(f.sha256, p);
  p.catch(() => sourceDocs.delete(f.sha256));
  while (sourceDocs.size > SOURCE_DOCS) {
    const oldest = sourceDocs.keys().next().value;
    if (oldest === undefined) break;
    sourceDocs.delete(oldest);
  }
  return p;
}

function remember(key: string, p: Promise<Uint8Array>) {
  subsets.set(key, p);
  p.then(
    (b) => {
      if (!subsets.has(key)) return;
      sizes.set(key, b.length);
      cachedBytes += b.length;
      while (cachedBytes > SUBSET_CACHE_BYTES && subsets.size > 1) {
        const oldest = subsets.keys().next().value;
        if (oldest === undefined || oldest === key) break;
        subsets.delete(oldest);
        cachedBytes -= sizes.get(oldest) ?? 0;
        sizes.delete(oldest);
      }
    },
    () => subsets.delete(key),
  );
}

function cached(key: string, make: () => Promise<Uint8Array>) {
  const hit = subsets.get(key);
  if (hit) {
    touch(subsets, key, hit);
    return hit;
  }
  const p = make();
  remember(key, p);
  return p;
}

/** One page of a stored file as its own small PDF (cached, immutable). */
export function pageSubset(
  f: PackageFile,
  page: number,
  bytes: () => Promise<Uint8Array>,
): Promise<Uint8Array> {
  return cached(`${f.sha256}:${page}:one:v${SUBSET_VERSION}`, async () => {
    const src = await sourceDoc(f, bytes);
    return timed("subset", async () => {
      const { PDFDocument } = await import("pdf-lib");
      const out = await PDFDocument.create();
      const [p] = await out.copyPages(src, [page - 1]);
      out.addPage(p);
      return out.save();
    });
  });
}

export type TiledSubset = {
  /** Tiled PDF (overview + tiles), or the single page when it needs no tiles. */
  pdf: Uint8Array;
  tiled: { cols: number; rows: number; tiles: number } | null;
};
const tileMeta = new Map<string, TiledSubset["tiled"]>();

/** Overview + overlapping tiles of one page (cached, immutable). */
export async function tiledSubset(
  f: PackageFile,
  page: number,
  bytes: () => Promise<Uint8Array>,
): Promise<TiledSubset> {
  const key = `${f.sha256}:${page}:tiles:v${SUBSET_VERSION}`;
  const pdf = await cached(key, async () => {
    const one = await pageSubset(f, page, bytes);
    return timed("subset", async () => {
      const { tiledPagePdf } = await import("./tiles");
      const t = await tiledPagePdf(one, 1);
      tileMeta.set(
        key,
        t ? { cols: t.cols, rows: t.rows, tiles: t.tiles } : null,
      );
      return t ? new Uint8Array(Buffer.from(t.b64, "base64")) : one;
    });
  });
  return { pdf, tiled: tileMeta.get(key) ?? null };
}

export type BandSubset = Omit<import("./tiles").BandPdf, "pdf"> & {
  pdf: Uint8Array;
};
const bandMeta = new Map<string, Omit<BandSubset, "pdf">>();

/** One band crop (+ its tiles) of one page (cached, immutable). */
export async function bandSubset(
  f: PackageFile,
  page: number,
  band: number,
  bands: number,
  bytes: () => Promise<Uint8Array>,
): Promise<BandSubset> {
  const key = `${f.sha256}:${page}:band${band}of${bands}:v${SUBSET_VERSION}`;
  const pdf = await cached(key, async () => {
    const one = await pageSubset(f, page, bytes);
    return timed("subset", async () => {
      const { bandPagePdf } = await import("./tiles");
      const { pdf: out, ...meta } = await bandPagePdf(one, 1, band, bands);
      bandMeta.set(key, meta);
      return out;
    });
  });
  let meta = bandMeta.get(key);
  if (!meta) {
    // Evicted metadata: recompute geometry from the cached single page.
    const { bandPagePdf } = await import("./tiles");
    const { pdf: _p, ...m } = await bandPagePdf(
      await pageSubset(f, page, bytes),
      1,
      band,
      bands,
    );
    meta = m;
    bandMeta.set(key, m);
  }
  return { pdf, ...meta };
}

export function subsetCacheStats() {
  return { entries: subsets.size, bytes: cachedBytes, docs: sourceDocs.size };
}

export function __clearSubsetCacheForTests() {
  subsets.clear();
  sizes.clear();
  sourceDocs.clear();
  tileMeta.clear();
  bandMeta.clear();
  cachedBytes = 0;
}

// ─── persisted per-task AI budget ──────────────────────────────────────────

export const TASK_BUDGET = {
  /** Provider calls one page task may make in total, across all layers. */
  maxCalls: 6,
  /** Wall-clock time one page task may spend in AI calls, across all layers. */
  maxElapsedMs: 8 * 60_000,
  /** Single provider request timeout (never longer than what remains). */
  requestTimeoutMs: 180_000,
  /** Below this remaining time a new call is not started. */
  minUsefulMs: 20_000,
  /** Backoff between task attempts when the provider gave no Retry-After. */
  baseBackoffMs: 15_000,
  maxBackoffMs: 5 * 60_000,
} as const;

export type AiTaskKey = "index" | "schedule" | "plan" | "legend" | "devices";

export type AiTaskState = {
  status: "waiting" | "done" | "failed";
  calls: number;
  elapsedMs: number;
  failures: number;
  lastError: string | null;
  /** ISO time before which the task is not retried (Retry-After / backoff). */
  retryAt: string | null;
  /** Set (and saved) when an attempt starts; cleared when it settles. */
  startedAt?: string | null;
  /** Attempts that never settled (process died / lease lost mid-call). */
  interrupted?: number;
};

export function taskState(p: PageRecord, key: AiTaskKey): AiTaskState | null {
  return p.aiTasks?.[key] ?? null;
}

/** True while the task waits for its retry time; it must not be picked now. */
export function taskWaiting(p: PageRecord, key: AiTaskKey, now = Date.now()) {
  const s = taskState(p, key);
  return s?.status === "waiting" && !!s.retryAt && Date.parse(s.retryAt) > now;
}

/** Earliest retry time among waiting tasks (null = none waiting). */
export function earliestWait(
  pages: PageRecord[],
  keys: AiTaskKey[],
  now = Date.now(),
): Date | null {
  let best: number | null = null;
  for (const p of pages)
    for (const k of keys) {
      const s = taskState(p, k);
      if (s?.status !== "waiting" || !s.retryAt) continue;
      const t = Date.parse(s.retryAt);
      if (t > now && (best === null || t < best)) best = t;
    }
  return best === null ? null : new Date(best);
}

export type AiTaskResult<T> =
  | { ok: true; data: T }
  | { ok: false; wait: Date; message: string }
  | { ok: false; wait: null; message: string };

type ErrInfo = {
  attempts?: number;
  retryAfterSec?: number | null;
  scope?: string;
  retryable?: boolean;
};

export function exhaustedMessage(s: AiTaskState) {
  return `Stopped after ${s.calls} AI call(s) / ${Math.round(s.elapsedMs / 1000)}s on this page (budget ${TASK_BUDGET.maxCalls} calls / ${TASK_BUDGET.maxElapsedMs / 60_000} min). Last error: ${s.lastError ?? "unknown"}. Use "Retry failed reads" to try again.`;
}

/**
 * Runs one AI page task within its persisted budget. Mutates
 * `page.aiTasks[key]`; the CALLER saves the page (immediately, per task).
 * Configuration errors and lease loss are rethrown (they stop/fence the job);
 * every other failure stays on this task.
 */
export async function runAiTask<T>(
  page: PageRecord,
  key: AiTaskKey,
  fn: (limit: {
    budget: number;
    timeoutMs: number;
    /** Absolute deadline for every request + backoff in this attempt. */
    deadlineAt: number;
  }) => Promise<{ data: T; attempts: number }>,
  opts: {
    now?: () => number;
    /** Saves the page so an attempt start survives a crash. */
    persist?: () => Promise<void>;
  } = {},
): Promise<AiTaskResult<T>> {
  const now = opts.now ?? Date.now;
  const prev = taskState(page, key);
  const s: AiTaskState = {
    status: "waiting",
    calls: prev?.calls ?? 0,
    elapsedMs: prev?.elapsedMs ?? 0,
    failures: prev?.failures ?? 0,
    lastError: prev?.lastError ?? null,
    retryAt: null,
    startedAt: null,
    interrupted: prev?.interrupted ?? 0,
  };
  // A previous attempt started but never settled: count it (one call, the
  // time it can have used) so resume cannot reset the budget.
  if (prev?.startedAt) {
    const ran = Math.max(0, now() - Date.parse(prev.startedAt));
    s.calls += 1;
    s.elapsedMs += Math.min(
      Number.isFinite(ran) ? ran : 0,
      TASK_BUDGET.maxElapsedMs,
    );
    s.interrupted = (s.interrupted ?? 0) + 1;
    s.lastError = "Previous attempt was interrupted before it finished.";
  }
  const save = () => {
    page.aiTasks = { ...(page.aiTasks ?? {}), [key]: s };
  };
  const remainingCalls = TASK_BUDGET.maxCalls - s.calls;
  const remainingMs = TASK_BUDGET.maxElapsedMs - s.elapsedMs;
  if (remainingCalls <= 0 || remainingMs < TASK_BUDGET.minUsefulMs) {
    s.status = "failed";
    save();
    return { ok: false, wait: null, message: exhaustedMessage(s) };
  }
  const t0 = now();
  if (opts.persist) {
    s.startedAt = new Date(t0).toISOString();
    save();
    await opts.persist();
  }
  s.startedAt = null;
  try {
    const r = await timed("ai", () =>
      fn({
        budget: remainingCalls,
        timeoutMs: Math.min(TASK_BUDGET.requestTimeoutMs, remainingMs),
        deadlineAt: t0 + remainingMs,
      }),
    );
    const used = Math.max(1, Number(r.attempts) || 1);
    countAiCalls(used);
    s.calls += used;
    s.elapsedMs += now() - t0;
    s.status = "done";
    s.lastError = null;
    save();
    return { ok: true, data: r.data };
  } catch (err) {
    const { classifyError, LeaseLostError } = await import(
      "@/server/jobs/core"
    );
    if (err instanceof LeaseLostError) throw err;
    const info = (err as { info?: ErrInfo }).info;
    const kind = classifyError(err);
    if (kind === "configuration") throw err;
    // Attempts the call reports as dispatched (0 = never sent, e.g. a
    // throttle cooldown); unknown → 1.
    const n = Number(info?.attempts);
    const used = Number.isFinite(n) && n >= 0 ? n : 1;
    countAiCalls(used);
    s.calls += used;
    s.elapsedMs += now() - t0;
    s.failures += 1;
    s.lastError = err instanceof Error ? err.message : String(err);
    const left =
      TASK_BUDGET.maxCalls - s.calls > 0 &&
      TASK_BUDGET.maxElapsedMs - s.elapsedMs >= TASK_BUDGET.minUsefulMs;
    // Non-retryable reading failures (damaged page, unexpected bug) and an
    // exhausted budget end THIS task with a visible error.
    if (kind === "fatal" || !left) {
      s.status = "failed";
      save();
      return {
        ok: false,
        wait: null,
        message: left ? s.lastError : exhaustedMessage(s),
      };
    }
    const backoff = Math.min(
      TASK_BUDGET.baseBackoffMs * 2 ** (s.failures - 1),
      TASK_BUDGET.maxBackoffMs,
    );
    const after = (info?.retryAfterSec ?? 0) * 1000;
    const wait = new Date(now() + Math.max(backoff, after));
    s.status = "waiting";
    s.retryAt = wait.toISOString();
    save();
    return { ok: false, wait, message: s.lastError };
  }
}

/** Explicit Retry: a fresh budget for failed/waiting tasks (done ones kept). */
export function resetTaskBudgets(p: PageRecord): boolean {
  if (!p.aiTasks) return false;
  let changed = false;
  const next: Record<string, AiTaskState> = {};
  for (const [k, v] of Object.entries(p.aiTasks)) {
    if (v.status === "done") next[k] = v;
    else changed = true;
  }
  p.aiTasks = next;
  return changed;
}

// ─── cancellation of in-flight reads (real job path) ───────────────────────

const ABORT_KEY = Symbol.for("candela.takeoffAbort");
const abortHost = globalThis as unknown as Record<
  symbol,
  Map<number, AbortController> | undefined
>;
if (!abortHost[ABORT_KEY]) abortHost[ABORT_KEY] = new Map();
const aborts = abortHost[ABORT_KEY] as Map<number, AbortController>;

/**
 * Binds a takeoff's reads to the running step: the step's signal (lease
 * lost / job cancelled) and an explicit cancel both abort in-flight AI
 * requests. Returns an unbind function.
 */
export function bindTakeoffSignal(
  takeoffId: number,
  stepSignal?: AbortSignal,
): () => void {
  const ac = new AbortController();
  aborts.set(takeoffId, ac);
  const relay = () => ac.abort();
  if (stepSignal?.aborted) ac.abort();
  stepSignal?.addEventListener("abort", relay, { once: true });
  return () => {
    stepSignal?.removeEventListener("abort", relay);
    if (aborts.get(takeoffId) === ac) aborts.delete(takeoffId);
  };
}

const fences = new Map<number, () => Promise<boolean>>();

/**
 * Lease check of the step that owns this takeoff (the job fence). The work
 * queue asks it before every dispatch, so a lost lease stops new requests
 * immediately instead of at the next heartbeat. Returns an unbind function.
 */
export function bindTakeoffFence(
  takeoffId: number,
  fence: () => Promise<boolean>,
): () => void {
  fences.set(takeoffId, fence);
  return () => {
    if (fences.get(takeoffId) === fence) fences.delete(takeoffId);
  };
}

/** True while the owning step still holds the lease (or no fence is bound). */
export async function takeoffLeaseHeld(takeoffId: number): Promise<boolean> {
  const f = fences.get(takeoffId);
  return f ? f() : true;
}

export function takeoffSignal(takeoffId: number): AbortSignal | undefined {
  return aborts.get(takeoffId)?.signal;
}

/** Explicit cancel from the user: aborts this process's in-flight reads. */
export function abortTakeoffReads(takeoffId: number): boolean {
  const ac = aborts.get(takeoffId);
  if (!ac) return false;
  ac.abort();
  return true;
}
