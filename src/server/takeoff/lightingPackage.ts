/**
 * Server side of the lighting-package takeoff: reads PDF text layers with
 * pdfjs, classifies files, stores one page record per page, runs the picture
 * reader only where text cannot help, and builds the result. Each call to
 * `advanceLightingTakeoff` does a bounded slice of work so a 185-page set is
 * processed across several short requests and can resume after a failure.
 */
import { createHash } from "node:crypto";
import { buildLightingResult } from "@/lib/takeoff/lighting/build";
import { classifyFile } from "@/lib/takeoff/lighting/intake";
import {
  analyzePage,
  findSheetNumber,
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
  const p = downloadPackageFile(f);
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
export async function pageGraphicsGrid(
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
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  return (await task.promise) as unknown as PdfDoc;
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

export async function pageItems(doc: PdfDoc, n: number): Promise<TextItem[]> {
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

/** One page of a PDF as its own small PDF (thumbnail and picture reader). */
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

async function deps() {
  const { getDb } = await import("@/lib/db");
  const { fenced } = await import("@/server/jobs/fence");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  // Inside a background job every write is conditional on the job lease.
  return { db: fenced(await getDb()), S, ...o };
}

export async function loadPages(takeoffId: number): Promise<PageRecord[]> {
  const { db, S, eq } = await deps();
  const rows = await db
    .select({ record: S.lightingTakeoffPages.record })
    .from(S.lightingTakeoffPages)
    .where(eq(S.lightingTakeoffPages.takeoffId, takeoffId));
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
}

async function update(
  takeoffId: number,
  set: Partial<
    typeof import("@/server/db/schema").lightingTakeoffs.$inferInsert
  >,
) {
  const { db, S, eq } = await deps();
  await db
    .update(S.lightingTakeoffs)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(S.lightingTakeoffs.id, takeoffId));
}

/**
 * Provider outages and configuration problems must reach the job runner
 * (retry with backoff / block) instead of being recorded as a page that
 * "could not be read". Only genuine per-page reading failures (bad reply,
 * unreadable drawing) are kept on the page as a visible partial result.
 */
async function rethrowIfRetryable(err: unknown) {
  const { classifyError } = await import("@/server/jobs/core");
  if (classifyError(err) !== "fatal") throw err;
}

// ─── the state machine ─────────────────────────────────────────────────────

export type LightingAdvance = { done: boolean; message: string };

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
  if (!run || run.status === "failed")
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

export async function advanceLightingTakeoff(
  takeoffId: number,
  opts: {
    throwOnError?: boolean;
    /** Lease check: false = another worker owns this job now; do not commit. */
    fence?: () => Promise<boolean>;
  } = {},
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
      await commit({ status: "trades" });
      return { done: false, message: "Picture reading finished." };
    }
    if (run.status === "trades") {
      const msg = await tradesStep(takeoffId, files);
      await commit({ files: JSON.stringify(files) });
      if (msg) return { done: false, message: msg };
      // Selected non-lighting systems drawn as graphic symbols (needs the
      // stored text layer for system evidence and legends).
      if (run.useVision) {
        const dm = await deviceVisionPass(takeoffId, files, run.projectId);
        if (dm) return { done: false, message: dm };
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
      // retried with backoff; a configuration problem leaves the stage as is
      // (blocked, resumable); anything else fails the takeoff.
      const { classifyError, LeaseLostError } = await import(
        "@/server/jobs/core"
      );
      if (err instanceof LeaseLostError) throw err;
      const { currentLease } = await import("@/server/jobs/fence");
      // A stale worker must not stamp an error over the newer owner's work;
      // the error write below is itself lease-guarded.
      if (currentLease() && opts.fence && !(await opts.fence()))
        throw new LeaseLostError();
      const kind = classifyError(err);
      if (kind === "configuration")
        await update(takeoffId, { error: `Blocked: ${message}` });
      else if (kind === "fatal")
        await update(takeoffId, { status: "failed", error: message });
      throw err;
    }
    await update(takeoffId, { status: "failed", error: message });
    return { done: true, message };
  }
}

async function extractStep(takeoffId: number, f: PackageFile): Promise<string> {
  const isPdf = /\.pdf$/i.test(f.name);
  if (!isPdf) {
    const c = classifyFile({ name: f.name, firstPageText: null });
    Object.assign(f, { kind: c.kind, reason: c.reason, pageCount: null });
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
      const items = await pageItems(doc, 1);
      const text = items.map((i) => i.str).join(" ");
      // A drawing set's cover often has no sheet number; look at page 2 too.
      let sheetLike = !!findSheetNumber(items);
      if (!sheetLike && doc.numPages > 1)
        sheetLike = !!findSheetNumber(await pageItems(doc, 2));
      const c = classifyFile({
        name: f.name,
        firstPageText: text,
        sheetLike,
        pageCount: doc.numPages,
      });
      Object.assign(f, {
        kind: c.kind,
        reason: c.reason,
        addendumNo: c.addendumNo,
        pageCount: doc.numPages,
        pagesDone: 0,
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
      return `Classified ${f.name} as ${c.kind}.`;
    }
    const total = f.pageCount ?? doc.numPages;
    const from = f.pagesDone + 1;
    const step = f.kind === "specs" ? SPEC_PAGES_PER_STEP : PAGES_PER_STEP;
    const to = Math.min(total, f.pagesDone + step);
    const { COVERAGE_GRID } = await import(
      "@/lib/takeoff/lighting/pageAnalysis"
    );
    const { mapLimit } = await import("@/lib/concurrency");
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
        const rec = analyzePage(input);
        // The linework scan only feeds plan coverage; skip it elsewhere.
        if (!PLAN_KINDS.has(rec.kind)) return rec;
        let graphics: number[] | null = null;
        try {
          graphics = await pageGraphicsGrid(doc, p, COVERAGE_GRID);
        } catch {
          graphics = null; // coverage then treats text-free cells as unverified
        }
        return analyzePage({ ...input, graphics });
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
export async function buildAndStoreResult(takeoffId: number) {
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
  result.bid = await buildPricedBid(
    files,
    pages,
    result,
    JSON.parse(run.settings),
    run.projectId,
  );
  if (project) {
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
  }
  await update(takeoffId, {
    status: "ready",
    result: JSON.stringify(result),
    error: null,
  });
  return result;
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
  const book = projectId
    ? await (await import("@/server/costBook/store")).projectCostBook(projectId)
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
      "No Price Book is selected for this project — every line is unpriced. Select a Price Book to price it.",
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
  const legendMsg = await tradeLegendStep(takeoffId, files, pages);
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
 * Legend sheets of the trades whose symbols are drawn as graphics (the text
 * layer has descriptions but no codes) are read once by the picture reader.
 */
async function tradeLegendStep(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
): Promise<string | null> {
  const { indexSheets } = await import("@/lib/takeoff/lighting/build");
  const { tradeOfSheet, expandItems, isLegendSheet } = await import(
    "@/lib/takeoff/bid/trades"
  );
  const { definitionsOn } = await import("@/lib/takeoff/bid/extract");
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
        tradeOfSheet(s.sheet) &&
        isLegendSheet(s.title) &&
        p.legendSymbols === undefined &&
        definitionsOn(expandItems(p.textItems), { allowRoomLike: false })
          .length < 5,
    );
  if (!target?.p) return null;
  const page = target.p;
  const { aiKeyPresent } = await import("./ai");
  const f = files.find((x) => x.sha256 === page.fileSha);
  if (!aiKeyPresent() || !f) {
    await savePage(takeoffId, {
      ...page,
      legendSymbols: [],
      legendError: "Picture reader is not configured.",
    });
    return `Legend on ${target.s.sheet} could not be picture-read.`;
  }
  try {
    const { callStage } = await import("./ai");
    const { legendResponseSchema } = await import("@/lib/takeoff/aiSchemas");
    const { tiledPagePdf } = await import("./tiles");
    const bytes = await packageFileBytes(f);
    const tiled = await tiledPagePdf(bytes, page.page);
    const pdfBase64 =
      tiled?.b64 ??
      Buffer.from(await singlePagePdf(bytes, page.page)).toString("base64");
    const tiling = tiled
      ? `PDF page 1 is the whole sheet; pages 2-${tiled.tiles + 1} are zoomed tiles of it (${tiled.cols} columns × ${tiled.rows} rows, left-to-right, top-to-bottom). Read the legends from the tiles; list each symbol once even if it appears on two tiles. `
      : "";
    const { data } = await callStage({
      promptKey: "takeoff_legend",
      pdfBase64,
      instruction: `${tiling}Read ONLY the symbol legends / symbol keys / device keys on this sheet (${target.s.sheet}). Return one entry per legend symbol that carries letters or a tag printed beside or inside the symbol: "tag" exactly as printed (for example F, FS, DH, WAP, D), "description" exactly as printed in the legend. Skip symbols with no printed letters, abbreviation lists and general notes. condition "existing" only when the legend says existing.`,
      schema: legendResponseSchema,
      refId: `bid-${takeoffId}-legend-${page.page}`,
    });
    await savePage(takeoffId, {
      ...page,
      legendSymbols: data.symbols.map((x) => ({
        tag: x.tag.toUpperCase().replace(/\s+/g, ""),
        description: x.description,
        condition: x.condition,
      })),
      legendError: null,
    });
  } catch (err) {
    await rethrowIfRetryable(err);
    await savePage(takeoffId, {
      ...page,
      legendSymbols: [],
      legendError: err instanceof Error ? err.message : String(err),
    });
  }
  return `Picture-read the legend on ${target.s.sheet}.`;
}

// ─── picture reader (vision) — only where text cannot help ────────────────

async function visionStep(
  takeoffId: number,
  files: PackageFile[],
  projectId: number,
): Promise<string | null> {
  const pages = await loadPages(takeoffId);
  const { aiKeyPresent } = await import("./ai");
  const fileOf = (sha: string) => files.find((f) => f.sha256 === sha);

  // 1) Pages with no text layer: read the title block by picture.
  const noTextPages = pages.filter(
    (p) =>
      (p.fileKind === "drawings" || p.fileKind === "addendum") &&
      !p.hasText &&
      p.indexSource === "none" &&
      !p.visionError,
  );
  if (noTextPages.length) {
    if (!aiKeyPresent()) {
      await markAllVisionUnavailable(takeoffId, pages);
      return "Picture reader is not configured; unreadable pages are flagged.";
    }
    const batch = noTextPages
      .filter((p) => fileOf(p.fileSha))
      .slice(0, VISION_PARALLEL);
    if (!batch.length) return null;
    const done = await Promise.all(
      batch.map((p) =>
        readNoTextPage(takeoffId, p, fileOf(p.fileSha) as PackageFile),
      ),
    );
    return done.join(" ");
  }
  return visionSchedulesAndPlans(takeoffId, files, pages, projectId);
}

const VISION_PARALLEL = 5;

async function readNoTextPage(
  takeoffId: number,
  noText: PageRecord,
  f: PackageFile,
): Promise<string> {
  try {
    const { callStage } = await import("./ai");
    const { indexResponseSchema } = await import("@/lib/takeoff/aiSchemas");
    const one = await singlePagePdf(await packageFileBytes(f), noText.page);
    const { data } = await callStage({
      promptKey: "takeoff_index",
      pdfBase64: Buffer.from(one).toString("base64"),
      instruction: "Index PDF page 1 of this drawing.",
      schema: indexResponseSchema,
      refId: `lighting-${takeoffId}-index-${noText.page}`,
    });
    const ip = data.pages[0];
    const sheet = ip?.sheetLabel ? normalizeSheet(ip.sheetLabel) : null;
    noText.sheet = sheet;
    noText.title = ip?.title ?? null;
    noText.kind = sheetKind(sheet, noText.title, false);
    noText.indexSource = "vision";
  } catch (err) {
    await rethrowIfRetryable(err);
    noText.visionError = err instanceof Error ? err.message : String(err);
  }
  if (!noText.sheet && !noText.visionError)
    noText.visionError = "No sheet number could be read.";
  await savePage(takeoffId, noText);
  return `Picture-read sheet index for ${noText.fileName} p.${noText.page}.`;
}

async function visionSchedulesAndPlans(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
  _projectId: number | null = null,
): Promise<string | null> {
  const { aiKeyPresent } = await import("./ai");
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
    try {
      const { callStage } = await import("./ai");
      const { legendResponseSchema } = await import("@/lib/takeoff/aiSchemas");
      const one = await singlePagePdf(await packageFileBytes(f), page.page);
      const tags = (page.schedule ?? []).map((r) => r.tag);
      const { data } = await callStage({
        promptKey: "takeoff_legend",
        pdfBase64: Buffer.from(one).toString("base64"),
        instruction: `Read ONLY the LIGHTING FIXTURE SCHEDULE on this page (ignore panelboard schedules). Return one symbol per fixture type row, with "tag" exactly as printed. The types on this schedule are: ${tags.join(", ")}. For each give description, manufacturer, model (catalog number), rating (voltage / wattage / lumens as printed), mounting and notes. sourceKind "fixture_schedule", discipline "electrical", condition "new" unless the row says existing.`,
        schema: legendResponseSchema,
        refId: `lighting-${takeoffId}-schedule-${page.page}`,
      });
      const bySym = new Map(
        data.symbols.map((s) => [s.tag.toUpperCase().replace(/\s+/g, ""), s]),
      );
      let filled = 0;
      for (const r of page.schedule ?? []) {
        const s = bySym.get(r.tag);
        if (!s) continue;
        filled++;
        r.description ||= s.description;
        r.manufacturer ??= s.manufacturer;
        r.model ??= s.model;
        r.mounting ??= s.mounting;
        r.wattage ??= s.rating;
        r.notes ??= s.notes;
      }
      page.scheduleSource = filled ? "vision" : "vision_failed";
    } catch (err) {
      await rethrowIfRetryable(err);
      page.scheduleSource = "vision_failed";
      page.visionError = err instanceof Error ? err.message : String(err);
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
        p.scheduleSource !== "vision_failed",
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
    try {
      const { callStage } = await import("./ai");
      const { legendResponseSchema } = await import("@/lib/takeoff/aiSchemas");
      const { tiledPagePdf } = await import("./tiles");
      const one = await singlePagePdf(await packageFileBytes(f), page.page);
      const tiled = await tiledPagePdf(one, 1);
      const { data } = await callStage({
        promptKey: "takeoff_legend",
        pdfBase64: tiled?.b64 ?? Buffer.from(one).toString("base64"),
        instruction: `${tiled ? `Page 1 is the whole sheet; pages 2-${tiled.tiles + 1} are zoomed overlapping tiles. List each row once. ` : ""}Read the LIGHTING FIXTURE SCHEDULE (and any luminaire legend) on sheet ${blank.s.sheet}. Ignore panelboard schedules. Return one symbol per fixture type row with "tag" exactly as printed, description, manufacturer, model, rating (voltage / wattage / lumens), mounting and notes. sourceKind "fixture_schedule", discipline "electrical", condition "new" unless the row says existing. If there is no fixture schedule, return no symbols.`,
        schema: legendResponseSchema,
        refId: `lighting-${takeoffId}-schedule-discover-${page.page}`,
      });
      page.schedule = data.symbols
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
    } catch (err) {
      await rethrowIfRetryable(err);
      page.scheduleSource = "vision_failed";
      page.visionError = err instanceof Error ? err.message : String(err);
    }
    await savePage(takeoffId, page);
    return `Picture-read the fixture schedule rows on ${blank.s.sheet}.`;
  }

  // 3) Plans: every removals plan (dashed removals are never tagged) and
  //    lighting plans where the text layer gave no fixture tags. With no
  //    known fixture types the plan is STILL read: located fixtures are kept
  //    as unresolved types (no guessed product or price), never zero.
  const tags = provisional.fixtureTypes.map((t) => t.tag);
  const counted = new Set(
    provisional.groups.filter((g) => g.basis === "text").map((g) => g.sheet),
  );
  const targets = provisional.sheets.filter((s) => {
    if (s.superseded) return false;
    const p = pageOf(s);
    if (!p || p.vision) return false;
    // A failed read is retried a bounded number of times automatically;
    // after that it waits for the explicit Retry action.
    if (p.visionError && (p.visionAttempts ?? 1) >= MAX_AUTO_VISION_ATTEMPTS)
      return false;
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
  if (!targets.length) return null;
  if (!aiKeyPresent()) {
    await markAllVisionUnavailable(takeoffId, pages);
    return "Picture reader is not configured; untagged fixtures are flagged.";
  }
  if (!fileOf(targets[0].fileSha)) return null;
  // Each plan is read independently, so a few are read at the same time.
  const batch = targets
    .filter((t) => fileOf(t.fileSha))
    .slice(0, VISION_PARALLEL);
  const done = await Promise.all(
    batch.map((t) =>
      readPlanByPicture(
        takeoffId,
        t,
        pageOf(t) as PageRecord,
        fileOf(t.fileSha) as PackageFile,
        tags,
      ),
    ),
  );
  return done.join(" ");
}

async function readPlanByPicture(
  takeoffId: number,
  target: { sheet: string; kind: string },
  page: PageRecord,
  f: PackageFile,
  tags: string[],
): Promise<string> {
  try {
    const { callStage } = await import("./ai");
    const { planResponseSchema } = await import("@/lib/takeoff/aiSchemas");
    const { tiledPagePdf } = await import("./tiles");
    const one = await singlePagePdf(await packageFileBytes(f), page.page);
    const tiled = await tiledPagePdf(one, 1);
    const removal = target.kind === "removal_plan";
    const view = tiled
      ? `Page 1 is the whole sheet for orientation; pages 2-${tiled.tiles + 1} are zoomed tiles in reading order (${tiled.cols} across, ${tiled.rows} down). Count from the tiles; count each fixture once even if it touches two tiles. Report each fixture you can locate as its own count (qty 1) with "box" in coordinates of PAGE 1 (0–1 of the whole sheet, top-left origin) — overlapping reports of one fixture are merged by position afterwards.`
      : "";
    const instruction = removal
      ? `Sheet ${target.sheet} is an ELECTRICAL REMOVALS plan. ${view} Count ONLY existing LIGHT FIXTURES drawn DASHED (to be removed). Do NOT count fixtures marked ERL or EXR, and ignore receptacles, switches, sensors, devices, panels, fire alarm, data, security, AV, theatrical and rigging items. Report condition "demolish". Use tag "TRACK HEAD" for track lighting heads; use the fixture's type tag only if one is printed next to it (types: ${tags.join(", ") || "none"}); otherwise tag "EXISTING". One count per room or area. If a group can't be counted reliably give qty null and ambiguous true.`
      : tags.length
        ? `Sheet ${target.sheet} — LIGHTING plan. ${view} Count ONLY lighting fixtures, using ONLY these schedule types: ${tags.join(", ")}. Ignore controls, sensors, devices, panels and all other trades. "ERL" next to a fixture = condition "relocated". "EXR" = condition "existing". Untagged fixtures: use the type only when certain; otherwise tag "UNKNOWN" (qty 1 with its box).`
        : `Sheet ${target.sheet} — LIGHTING plan. ${view} No fixture schedule is available. Locate and count EVERY lighting fixture: report the type tag only if it is printed beside the fixture, otherwise tag "UNKNOWN". qty 1 per fixture with its box. Ignore controls, sensors, devices, panels and all other trades; ignore legend/schedule samples and the title block. "ERL" = condition "relocated", "EXR" = "existing".`;
    const { data } = await callStage({
      promptKey: "takeoff_plan",
      pdfBase64: tiled?.b64 ?? Buffer.from(one).toString("base64"),
      instruction,
      schema: planResponseSchema,
      refId: `lighting-${takeoffId}-plan-${target.sheet}`,
    });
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
              tiled && !c.box && (c.qty ?? 0) > 1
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
  } catch (err) {
    await rethrowIfRetryable(err);
    page.visionError = err instanceof Error ? err.message : String(err);
    page.visionAttempts = (page.visionAttempts ?? 0) + 1;
  }
  await savePage(takeoffId, page);
  return `Picture-read ${target.sheet}.`;
}

// ─── selected-system (non-lighting) picture reading ───────────────────────

export const DEVICE_VISION_VERSION = 2;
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

/**
 * Drawing pages to read for SELECTED, not excluded, device systems. Systems
 * come from the page's own text when it names them; a scanned page or one
 * whose text names no system is NOT silently excluded — it is read for every
 * selected device system (the reader reports none where none are drawn).
 * Legend/schedule sheets are context, never instance sheets. A failed read
 * stays eligible for a bounded number of automatic retries; after that it
 * waits for an explicit Retry (`resetFailedVision`).
 */
export function deviceVisionTargets(
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  pages: PageRecord[],
  scope: { system: string; included: boolean }[],
  systemsOnPage: (t: string) => string[],
) {
  const excluded = new Set(
    scope.filter((x) => !x.included).map((x) => x.system),
  );
  const explicit = scope.filter((x) => x.included).map((x) => x.system);
  const selected = (k: string) =>
    (DEVICE_SYSTEMS as readonly string[]).includes(k) &&
    !excluded.has(k) &&
    (!explicit.length || explicit.includes(k));
  const pageOf = (s: { fileSha: string; page: number }) =>
    pages.find((x) => x.fileSha === s.fileSha && x.page === s.page);
  const text = (p: PageRecord) =>
    [p.title ?? "", ...(p.textItems ?? []).map((i) => i[0])].join(" ");
  return provisional.sheets
    .filter(
      (s) =>
        (s.status ?? (s.superseded ? "superseded" : "current")) === "current" &&
        !["fixture_schedule", "legend", "panel_schedule"].includes(s.kind),
    )
    .map((s) => {
      const p = pageOf(s);
      if (!p) return { s, p, systems: [] as DeviceSystem[] };
      const named = systemsOnPage(text(p)).filter(selected) as DeviceSystem[];
      // Lighting plans also carry switches/sensors/receptacles.
      if (
        (s.kind === "lighting_plan" || s.kind === "enlarged_plan") &&
        selected("electrical") &&
        !named.includes("electrical")
      )
        named.push("electrical");
      const unclassified =
        !p.hasText || !(p.textItems ?? []).length || named.length === 0;
      const systems = unclassified
        ? ((explicit.length
            ? explicit.filter(selected)
            : ["electrical"]) as DeviceSystem[])
        : named;
      return { s, p, systems: [...new Set(systems)] };
    })
    .filter(
      (t): t is { s: typeof t.s; p: PageRecord; systems: DeviceSystem[] } =>
        !!t.p &&
        t.systems.length > 0 &&
        (t.p.fileKind === "drawings" || t.p.fileKind === "addendum") &&
        !deviceVisionDone(t.p),
    );
}

function deviceVisionDone(p: PageRecord) {
  if (p.deviceVisionVersion !== DEVICE_VISION_VERSION) return false;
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

async function deviceVisionStep(
  takeoffId: number,
  files: PackageFile[],
  pages: PageRecord[],
  provisional: import("@/lib/takeoff/lighting/types").LightingResult,
  projectId: number | null,
): Promise<string | null> {
  const { systemsOnPage } = await import("@/lib/takeoff/evidence/scope");
  const scope = projectId
    ? await (await import("@/server/systemScope")).loadSystemScope(projectId)
    : [];
  const fileOf = (sha: string) => files.find((f) => f.sha256 === sha);
  const targets = deviceVisionTargets(
    provisional,
    pages,
    scope,
    systemsOnPage,
  ).filter((t) => fileOf(t.p.fileSha));
  if (!targets.length) return null;
  const ai = await import("./ai");
  if (!ai.aiKeyPresent()) {
    // Unavailable reading stays unresolved (system incomplete), never zero.
    for (const t of targets) {
      t.p.deviceVisionSystems = t.systems;
      t.p.deviceVisionError = "The picture reader (AI) is not configured.";
      t.p.deviceVisionVersion = DEVICE_VISION_VERSION;
      // Blocked, not attempted: a later Retry after configuring makes it eligible.
      t.p.deviceVisionAttempts = MAX_AUTO_VISION_ATTEMPTS;
      await savePage(takeoffId, t.p);
    }
    return "Picture reader is not configured; selected device systems stay unresolved.";
  }
  const legends = provisional.sheets.filter(
    (s) =>
      (s.kind === "legend" || s.kind === "fixture_schedule") &&
      (s.status ?? "current") === "current",
  );
  const batch = targets.slice(0, VISION_PARALLEL);
  // Reads run in parallel; the page writes are committed one by one.
  const done = await Promise.all(
    batch.map((t) =>
      readDevicesByPicture(
        ai.callStage,
        takeoffId,
        t.s,
        t.p,
        fileOf(t.p.fileSha) as PackageFile,
        t.systems,
        legends
          .filter(
            (l) =>
              (l.building ?? null) === (t.s.building ?? null) ||
              (l.building ?? null) === null,
          )
          .slice(0, MAX_LEGEND_PAGES)
          .map((l) => ({
            sheet: l.sheet,
            page: l.page,
            file: fileOf(l.fileSha) ?? null,
          })),
      ),
    ),
  );
  await savePages(
    takeoffId,
    batch.map((t) => t.p),
  );
  return done.join(" ");
}

const MAX_LEGEND_PAGES = 3;

async function readDevicesByPicture(
  callStage: typeof import("./ai").callStage,
  takeoffId: number,
  target: { sheet: string; building?: string | null },
  page: PageRecord,
  f: PackageFile,
  systems: DeviceSystem[],
  legendPages: { sheet: string; page: number; file: PackageFile | null }[],
): Promise<string> {
  page.deviceVisionSystems = systems;
  page.deviceVisionVersion = DEVICE_VISION_VERSION;
  try {
    const { deviceVisionSchema } = await import("@/lib/takeoff/aiSchemas");
    const { ITEM_TYPES } = await import("@/lib/takeoff/itemTypes");
    const { tiledPagePdf, appendPages } = await import("./tiles");
    const one = await singlePagePdf(await packageFileBytes(f), page.page);
    // Same detail as the fixture reader: overview + overlapping zoomed tiles.
    const tiled = await tiledPagePdf(one, 1);
    const planPages = tiled ? tiled.tiles + 1 : 1;
    // The applicable legends are ATTACHED, not just named.
    const attached: { sheet: string; at: number }[] = [];
    const extra: Uint8Array[] = [];
    for (const l of legendPages) {
      if (!l.file || l.sheet === target.sheet) continue;
      extra.push(await singlePagePdf(await packageFileBytes(l.file), l.page));
      attached.push({ sheet: l.sheet, at: planPages + attached.length + 1 });
    }
    const base = tiled ? Buffer.from(tiled.b64, "base64") : one;
    const pdf = extra.length ? await appendPages(base, extra) : base;
    const label = systems.map((x) => x.replace("_", " ")).join(", ");
    const view = tiled
      ? `PDF page 1 is the whole sheet ${target.sheet}; pages 2-${planPages} are overlapping zoomed tiles of it (${tiled.cols} across, ${tiled.rows} down, reading order). Count from the tiles; a symbol seen on two tiles is ONE device. `
      : `PDF page 1 is sheet ${target.sheet}. `;
    const legendText = attached.length
      ? `Applicable legend/schedule sheets are attached as PDF page(s) ${attached.map((a) => `${a.at} (${a.sheet})`).join(", ")}; use them ONLY to identify symbols — never count symbols on those pages. `
      : "Use any legend printed on this sheet to identify symbols. ";
    const types = Object.entries(ITEM_TYPES)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const instruction = `${view}${legendText}Sheet ${target.sheet}${target.building ? ` (building ${target.building})` : ""}. Count ONLY devices of these selected systems: ${label}. "electrical" means receptacles, switches, dimmers, occupancy/daylight sensors, lighting control stations, disconnects, junction boxes, equipment connections, panels and other power devices — NOT lighting fixtures (counted separately). Give each device "itemType" from this glossary: ${types}. Give "definition" as the legend text and "definitionSheet" where it is defined. Do NOT report symbols drawn inside a legend, schedule or title block as installed devices (context "legend"/"schedule"). Do not infer counts from general notes. Give each device its "system", "category", "action" (new / remove / relocate / remain), "scope" ("BASE" or the alternate id), one count per located device (qty 1) with "box" in PAGE 1 coordinates (0–1 of the whole sheet, top-left origin). If a device cannot be identified or counted reliably give qty null and ambiguous true. List any region you could not read in unreadRegions and set complete false.`;
    const { data } = await callStage({
      promptKey: "takeoff_plan",
      pdfBase64: Buffer.from(pdf).toString("base64"),
      instruction,
      schema: deviceVisionSchema,
      refId: `lighting-${takeoffId}-devices-${target.sheet}`,
    });
    const allowed = new Set<string>(systems);
    const { categoryOfItemType } = await import("@/lib/takeoff/itemTypes");
    const { mergeDeviceDuplicates } = await import(
      "@/lib/takeoff/evidence/deviceMerge"
    );
    page.deviceVision = mergeDeviceDuplicates(
      data.devices
        .filter((d) => d.context === "plan" || d.context === "detail")
        // A system the reader was not asked for (or that is excluded) is not counted.
        .filter((d) => allowed.has(d.system))
        .map((d) => ({
          system: d.system,
          category:
            d.category ??
            categoryOfItemType(d.itemType) ??
            (d.system === "electrical" || d.system === "lighting"
              ? "unknown"
              : d.system),
          itemType: d.itemType ?? null,
          symbol: d.symbol.trim().toUpperCase(),
          definition: d.definition,
          definitionSheet: d.definitionSheet,
          action: d.action,
          viewScope: d.scope?.trim().toUpperCase() || "BASE",
          qty: d.ambiguous ? null : d.qty,
          box: d.box,
          ambiguous: d.ambiguous,
          note: d.note,
        })),
    );
    page.deviceVisionUnread = data.unreadRegions;
    page.deviceVisionComplete = data.complete && !data.unreadRegions.length;
    page.deviceVisionError = undefined;
    page.deviceVisionAttempts = 0;
  } catch (err) {
    await rethrowIfRetryable(err);
    page.deviceVisionError = err instanceof Error ? err.message : String(err);
    page.deviceVisionAttempts = (page.deviceVisionAttempts ?? 0) + 1;
  }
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
  for (const p of pages) {
    let changed = false;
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
export async function repriceProjectTakeoffs(projectId: number) {
  const { db, S, eq } = await deps();
  const runs = await db
    .select({ id: S.lightingTakeoffs.id, status: S.lightingTakeoffs.status })
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.projectId, projectId));
  let n = 0;
  for (const r of runs) {
    if (r.status !== "ready") continue;
    await buildAndStoreResult(r.id);
    n++;
  }
  return n;
}
