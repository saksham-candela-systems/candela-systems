/**
 * Split one drawing page into a small PDF of zoomed-in tiles.
 *
 * A full E-size sheet sent as one page is downscaled by the model to roughly
 * 40 dpi, which is too coarse to tell receptacles, switches and detectors
 * apart. Here page 1 is the whole sheet (for orientation) and pages 2..n are
 * crops of it that OVERLAP by TILE_OVERLAP_PT, so a symbol on a tile edge is
 * fully visible on at least one tile. The grid is not capped: the sheet size
 * decides the tile count.
 * Nothing is rasterised locally: each tile reuses the original vector page.
 */
import { degrees, PDFDocument } from "pdf-lib";

export const TILE_TARGET_PT = 900;
export const TILE_OVERLAP_PT = 60;

export type TiledPage = {
  b64: string;
  cols: number;
  rows: number;
  tiles: number;
  /** Tile rectangles in page points (crop-box relative, top-left origin). */
  rects: { id: string; x: number; y: number; w: number; h: number }[];
};

export function tileGrid(widthPt: number, heightPt: number) {
  const rects = gridRects(widthPt, heightPt);
  return {
    cols: Math.max(...rects.map((r) => r.col)) + 1,
    rows: Math.max(...rects.map((r) => r.row)) + 1,
  };
}

function gridRects(w: number, h: number) {
  const step = TILE_TARGET_PT - TILE_OVERLAP_PT;
  const cols = Math.max(1, Math.ceil((w - TILE_OVERLAP_PT) / step));
  const rows = Math.max(1, Math.ceil((h - TILE_OVERLAP_PT) / step));
  const tw = cols === 1 ? w : (w + (cols - 1) * TILE_OVERLAP_PT) / cols;
  const th = rows === 1 ? h : (h + (rows - 1) * TILE_OVERLAP_PT) / rows;
  const out: {
    id: string;
    row: number;
    col: number;
    x: number;
    y: number;
    w: number;
    h: number;
  }[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      out.push({
        id: `r${r}c${c}`,
        row: r,
        col: c,
        x: c * (tw - TILE_OVERLAP_PT),
        y: r * (th - TILE_OVERLAP_PT),
        w: tw,
        h: th,
      });
  return out;
}

/**
 * Null only when the page is small enough to read as is. A page that can't
 * be split THROWS — callers must record the failure, never fall back to
 * attaching the whole document.
 */
export async function tiledPagePdf(
  bytes: Uint8Array,
  pageNumber: number,
): Promise<TiledPage | null> {
  try {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: false });
    const page = src.getPage(pageNumber - 1);
    const box = page.getCropBox();
    const rects = gridRects(box.width, box.height);
    const cols = Math.max(...rects.map((r) => r.col)) + 1;
    const rows = Math.max(...rects.map((r) => r.row)) + 1;
    if (rects.length <= 1) return null;
    const rotation = page.getRotation().angle;
    const out = await PDFDocument.create();

    const whole = await out.embedPage(page, {
      left: box.x,
      bottom: box.y,
      right: box.x + box.width,
      top: box.y + box.height,
    });
    const overview = out.addPage([box.width, box.height]);
    overview.drawPage(whole, { x: 0, y: 0 });
    overview.setRotation(degrees(rotation));

    // Top-left first, reading order (unrotated page coordinates).
    for (const t of rects) {
      const p = out.addPage([t.w, t.h]);
      // One shared copy of the page, shifted so this tile fills the page.
      p.drawPage(whole, { x: -t.x, y: -(box.height - t.y - t.h) });
      p.setRotation(degrees(rotation));
    }
    const saved = await out.save();
    return {
      b64: Buffer.from(saved).toString("base64"),
      cols,
      rows,
      tiles: rects.length,
      rects: rects.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
    };
  } catch (e) {
    throw new Error(
      `Could not split page ${pageNumber} into tiles: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** Appends whole pages (e.g. applicable legend sheets) after a tiled PDF. */
export async function appendPages(
  base: Uint8Array,
  extra: Uint8Array[],
): Promise<Uint8Array> {
  const out = await PDFDocument.load(base);
  for (const bytes of extra) {
    const src = await PDFDocument.load(bytes);
    const copied = await out.copyPages(src, src.getPageIndices());
    for (const p of copied) out.addPage(p);
  }
  return out.save();
}

// ─── dense-sheet bands: physical crops instead of resending the sheet ─────

export type Rect = { x: number; y: number; w: number; h: number };
export type Rotation = 0 | 90 | 180 | 270;

/**
 * Band `band` of `bands` horizontal bands of the DISPLAYED sheet (rotation
 * applied), in displayed points. The crop extends by `overlap` into the
 * neighbours so a symbol on the boundary is whole on at least one crop;
 * `core` (0–1 of the displayed height) decides which band owns a symbol.
 */
export function bandRect(
  dispW: number,
  dispH: number,
  band: number,
  bands: number,
  overlap = TILE_OVERLAP_PT,
): { crop: Rect; core: { y0: number; y1: number } } {
  const y0 = (band / bands) * dispH;
  const y1 = ((band + 1) / bands) * dispH;
  const top = Math.max(0, y0 - overlap);
  const bottom = Math.min(dispH, y1 + overlap);
  return {
    crop: { x: 0, y: top, w: dispW, h: bottom - top },
    core: { y0: band / bands, y1: (band + 1) / bands },
  };
}

/**
 * Displayed (rotated, top-left origin) rectangle → the same area on the
 * unrotated page (top-left origin). `W`×`H` is the unrotated CropBox size.
 * /Rotate turns the page clockwise for display.
 */
export function displayToUnrotated(
  r: Rect,
  W: number,
  H: number,
  rot: Rotation,
): Rect {
  const pt = (X: number, Y: number): [number, number] =>
    rot === 90
      ? [Y, H - X]
      : rot === 180
        ? [W - X, H - Y]
        : rot === 270
          ? [W - Y, X]
          : [X, Y];
  const [ax, ay] = pt(r.x, r.y);
  const [bx, by] = pt(r.x + r.w, r.y + r.h);
  return {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    w: Math.abs(bx - ax),
    h: Math.abs(by - ay),
  };
}

/**
 * A box reported in the crop's own 0–1 coordinates → 0–1 of the whole
 * displayed sheet (the coordinate contract of every stored observation).
 */
export function cropBoxToPage(
  box: Rect,
  crop: Rect,
  dispW: number,
  dispH: number,
): Rect {
  return {
    x: (crop.x + box.x * crop.w) / dispW,
    y: (crop.y + box.y * crop.h) / dispH,
    w: (box.w * crop.w) / dispW,
    h: (box.h * crop.h) / dispH,
  };
}

/** True when the box centre (0–1 of the sheet) lies in the band's core. */
export function ownsBox(
  core: { y0: number; y1: number },
  box: { y: number; h: number },
  last: boolean,
): boolean {
  const c = box.y + box.h / 2;
  return c >= core.y0 && (c < core.y1 || (last && c <= core.y1));
}

export type BandPdf = {
  pdf: Uint8Array;
  /** Crop in displayed points and the displayed sheet size. */
  crop: Rect;
  core: { y0: number; y1: number };
  dispW: number;
  dispH: number;
  /** Zoomed tiles of the band after its overview page (0 = none). */
  tiles: number;
  cols: number;
};

/**
 * One band of a sheet as its own small PDF: page 1 is the band (vector,
 * full resolution — nothing rasterised), pages 2..n overlapping zoomed
 * tiles of just that band. The rest of the sheet is NOT attached.
 */
export async function bandPagePdf(
  bytes: Uint8Array,
  pageNumber: number,
  band: number,
  bands: number,
): Promise<BandPdf> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const page = src.getPage(pageNumber - 1);
  const box = page.getCropBox();
  const rot = (((page.getRotation().angle % 360) + 360) % 360) as Rotation;
  const quarter = rot === 90 || rot === 270;
  const dispW = quarter ? box.height : box.width;
  const dispH = quarter ? box.width : box.height;
  const { crop, core } = bandRect(dispW, dispH, band, bands);
  const out = await PDFDocument.create();
  const whole = await out.embedPage(page, {
    left: box.x,
    bottom: box.y,
    right: box.x + box.width,
    top: box.y + box.height,
  });
  const addCrop = (r: Rect) => {
    const u = displayToUnrotated(r, box.width, box.height, rot);
    const p = out.addPage([u.w, u.h]);
    p.drawPage(whole, { x: -u.x, y: -(box.height - u.y - u.h) });
    p.setRotation(degrees(rot));
  };
  addCrop(crop);
  const cells = gridRects(crop.w, crop.h);
  if (cells.length > 1)
    for (const c of cells)
      addCrop({ x: crop.x + c.x, y: crop.y + c.y, w: c.w, h: c.h });
  return {
    pdf: await out.save(),
    crop,
    core,
    dispW,
    dispH,
    tiles: cells.length > 1 ? cells.length : 0,
    cols: cells.length > 1 ? Math.max(...cells.map((c) => c.col)) + 1 : 0,
  };
}
