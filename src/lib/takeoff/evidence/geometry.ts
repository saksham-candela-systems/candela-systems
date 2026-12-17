/**
 * THE coordinate contract for drawing evidence.
 *
 *  - Source space: PDF user space in POINTS (1/72 in), origin at the
 *    bottom-left, y up — the space of MediaBox/CropBox values.
 *  - View space: the page AS DISPLAYED (CropBox, after /Rotate clockwise),
 *    origin top-left, y down, in points. Normalised view space divides by the
 *    displayed width/height (0–1) — the space of `TextItem.box` (pdfjs
 *    viewport at scale 1).
 *  - Tile space: a rectangle of the UNROTATED crop box (top-left origin) that
 *    is rendered with the page's rotation; tile-relative (u, v) are 0–1 of
 *    the displayed tile image.
 *
 * Every conversion goes through source space, so an observation from any
 * view/tile lands on the same physical point.
 */

export type Rotation = 0 | 90 | 180 | 270;
export type PdfBox = { x0: number; y0: number; x1: number; y1: number };
export type PageGeometry = { crop: PdfBox; rotate: Rotation };
export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

export function normRotation(deg: number): Rotation {
  const r = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  return r as Rotation;
}

/** Displayed size in points. */
export function viewSize(g: PageGeometry): { w: number; h: number } {
  const cw = g.crop.x1 - g.crop.x0;
  const ch = g.crop.y1 - g.crop.y0;
  return g.rotate % 180 === 0 ? { w: cw, h: ch } : { w: ch, h: cw };
}

/** Source (PDF, y-up) → view points (top-left, y-down). */
export function pdfToView(g: PageGeometry, p: Pt): Pt {
  const { x0, y0, x1, y1 } = g.crop;
  switch (g.rotate) {
    case 0:
      return { x: p.x - x0, y: y1 - p.y };
    case 90:
      return { x: p.y - y0, y: p.x - x0 };
    case 180:
      return { x: x1 - p.x, y: p.y - y0 };
    case 270:
      return { x: y1 - p.y, y: x1 - p.x };
  }
}

/** View points → source (PDF, y-up). Exact inverse of `pdfToView`. */
export function viewToPdf(g: PageGeometry, v: Pt): Pt {
  const { x0, y0, x1, y1 } = g.crop;
  switch (g.rotate) {
    case 0:
      return { x: v.x + x0, y: y1 - v.y };
    case 90:
      return { x: v.y + x0, y: v.x + y0 };
    case 180:
      return { x: x1 - v.x, y: v.y + y0 };
    case 270:
      return { x: x1 - v.y, y: y1 - v.x };
  }
}

export function pdfToNorm(g: PageGeometry, p: Pt): Pt {
  const v = pdfToView(g, p);
  const s = viewSize(g);
  return { x: v.x / s.w, y: v.y / s.h };
}

export function normToPdf(g: PageGeometry, n: Pt): Pt {
  const s = viewSize(g);
  return viewToPdf(g, { x: n.x * s.w, y: n.y * s.h });
}

/**
 * Tile-relative displayed (u, v) → source PDF point. `tile` is in unrotated
 * crop space with a top-left origin (how tiles are cut); the tile image is
 * displayed with the page rotation.
 */
export function tileToPdf(
  g: PageGeometry,
  tile: Rect,
  uv: { u: number; v: number },
): Pt {
  const W = g.rotate % 180 === 0 ? tile.w : tile.h;
  const H = g.rotate % 180 === 0 ? tile.h : tile.w;
  const dx = uv.u * W;
  const dy = uv.v * H;
  // displayed tile point → unrotated tile-local (top-left origin)
  let lx: number;
  let ly: number;
  switch (g.rotate) {
    case 0:
      lx = dx;
      ly = dy;
      break;
    case 90:
      lx = dy;
      ly = tile.h - dx;
      break;
    case 180:
      lx = tile.w - dx;
      ly = tile.h - dy;
      break;
    case 270:
      lx = tile.w - dy;
      ly = dx;
      break;
  }
  return { x: g.crop.x0 + tile.x + lx, y: g.crop.y1 - (tile.y + ly) };
}

/** A tile (unrotated crop space) as a normalised view-space rectangle. */
export function tileToNormRect(g: PageGeometry, tile: Rect): Rect {
  const corners = [
    { u: 0, v: 0 },
    { u: 1, v: 0 },
    { u: 0, v: 1 },
    { u: 1, v: 1 },
  ].map((c) => pdfToNorm(g, tileToPdf(g, tile, c)));
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  };
}

export function contains(r: Rect, p: Pt, pad = 0): boolean {
  return (
    p.x >= r.x - pad &&
    p.x <= r.x + r.w + pad &&
    p.y >= r.y - pad &&
    p.y <= r.y + r.h + pad
  );
}

export function center(r: Rect): Pt {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function iou(a: Rect, b: Rect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const u = a.w * a.h + b.w * b.h - inter;
  return u > 0 ? inter / u : 0;
}
