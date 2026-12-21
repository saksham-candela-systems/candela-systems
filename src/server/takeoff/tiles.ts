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
