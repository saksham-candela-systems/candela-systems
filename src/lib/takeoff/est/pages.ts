/**
 * Bounded page requests over a whole drawing set. A model call never gets
 * the complete document: it gets a subset PDF plus the map from subset
 * position (1-based) to original physical page. Pure except `subsetPdf`,
 * which only uses pdf-lib on bytes in memory.
 */
import { PDFDocument } from "pdf-lib";

export type PageBatch = {
  /** Original 1-based physical pages, in order. */
  pages: number[];
  /** Subset position (1-based) → original page. */
  map: Record<number, number>;
};

/** Splits 1..pageCount into batches of at most `maxPages`; covers every page once. */
export function pageBatches(pageCount: number, maxPages: number): PageBatch[] {
  if (!Number.isInteger(pageCount) || pageCount < 1)
    throw new Error(`Invalid page count ${pageCount}`);
  if (maxPages < 1) throw new Error("maxPages must be ≥ 1");
  const out: PageBatch[] = [];
  for (let start = 1; start <= pageCount; start += maxPages) {
    const pages: number[] = [];
    for (let p = start; p < start + maxPages && p <= pageCount; p++)
      pages.push(p);
    out.push({
      pages,
      map: Object.fromEntries(pages.map((p, i) => [i + 1, p])),
    });
  }
  return out;
}

/** Proves a batch plan covers 1..pageCount exactly once. */
export function verifyCoverage(
  pageCount: number,
  batches: PageBatch[],
): { ok: boolean; missing: number[]; duplicated: number[] } {
  const seen = new Map<number, number>();
  for (const b of batches)
    for (const p of b.pages) seen.set(p, (seen.get(p) ?? 0) + 1);
  const missing: number[] = [];
  const duplicated: number[] = [];
  for (let p = 1; p <= pageCount; p++) {
    const n = seen.get(p) ?? 0;
    if (n === 0) missing.push(p);
    if (n > 1) duplicated.push(p);
  }
  return { ok: !missing.length && !duplicated.length, missing, duplicated };
}

/** A PDF containing only `pages` (original numbering), in that order. */
export async function subsetPdf(
  bytes: Uint8Array,
  pages: number[],
): Promise<{ bytes: Uint8Array; map: Record<number, number> }> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = src.getPageCount();
  for (const p of pages)
    if (p < 1 || p > total)
      throw new Error(`Page ${p} is outside 1–${total} of the source PDF`);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(
    src,
    pages.map((p) => p - 1),
  );
  for (const c of copied) out.addPage(c);
  return {
    bytes: await out.save(),
    map: Object.fromEntries(pages.map((p, i) => [i + 1, p])),
  };
}

// ─── tiles ────────────────────────────────────────────────────────────────

export type Rect = { x: number; y: number; w: number; h: number };
export type Tile = Rect & { id: string; row: number; col: number };

/**
 * Covers `view` with tiles of at most `tile` size and `overlap` (same units)
 * shared between neighbours. No cap on the grid: the size of the drawing,
 * not a constant, decides how many tiles there are.
 */
export function tileGrid(view: Rect, tile: number, overlap: number): Tile[] {
  if (tile <= overlap) throw new Error("Tile must be larger than the overlap");
  const step = tile - overlap;
  const cols = Math.max(1, Math.ceil((view.w - overlap) / step));
  const rows = Math.max(1, Math.ceil((view.h - overlap) / step));
  const out: Tile[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x = view.x + Math.min(c * step, Math.max(0, view.w - tile));
      const y = view.y + Math.min(r * step, Math.max(0, view.h - tile));
      out.push({
        id: `r${r}c${c}`,
        row: r,
        col: c,
        x,
        y,
        w: Math.min(tile, view.w),
        h: Math.min(tile, view.h),
      });
    }
  return out;
}

/**
 * Tile-relative point (0–1 of the rendered tile image) → page point in the
 * unrotated MediaBox space. Handles the CropBox offset and /Rotate.
 */
export function tileToPage(
  tile: Rect,
  pt: { u: number; v: number },
  page: { crop: Rect; rotate: 0 | 90 | 180 | 270 },
): { x: number; y: number } {
  // displayed (rotated) coordinates relative to the crop box
  const dx = tile.x + pt.u * tile.w;
  const dy = tile.y + pt.v * tile.h;
  const { crop, rotate } = page;
  // displayed width/height
  const W = rotate % 180 === 0 ? crop.w : crop.h;
  const H = rotate % 180 === 0 ? crop.h : crop.w;
  let ux: number;
  let uy: number;
  switch (rotate) {
    case 0:
      ux = dx;
      uy = dy;
      break;
    case 90:
      ux = dy;
      uy = W - dx;
      break;
    case 180:
      ux = W - dx;
      uy = H - dy;
      break;
    default:
      ux = H - dy;
      uy = dx;
  }
  return { x: crop.x + ux, y: crop.y + uy };
}

export type Detection = {
  type: string;
  view: string;
  x: number;
  y: number;
  tileId: string;
};

/**
 * Merges observations of one physical symbol seen in overlapping tiles: same
 * view, same type, within `radius` page units. Identical devices further
 * apart stay separate. Each kept detection records the tiles that saw it.
 */
export function dedupeDetections(
  dets: Detection[],
  radius: number,
): (Detection & { seenIn: string[] })[] {
  const kept: (Detection & { seenIn: string[] })[] = [];
  for (const d of dets) {
    const hit = kept.find(
      (k) =>
        k.view === d.view &&
        k.type === d.type &&
        Math.hypot(k.x - d.x, k.y - d.y) <= radius,
    );
    if (hit) {
      if (!hit.seenIn.includes(d.tileId)) hit.seenIn.push(d.tileId);
      continue;
    }
    kept.push({ ...d, seenIn: [d.tileId] });
  }
  return kept;
}
