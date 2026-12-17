/**
 * Physical-observation reconciliation in code (pure).
 *
 *  - Tile/overlap duplicates: the same physical item reported twice (same
 *    tag/condition/view, boxes overlapping) is merged; adjacent distinct
 *    devices — separate boxes — are kept. The model's "count once"
 *    instruction is not trusted on its own.
 *  - Text vs picture: both observations are kept. Text zero never overrides
 *    a positive picture count just because the tag is searchable elsewhere;
 *    a real disagreement is unresolved with both values shown.
 *  - Enlarged views: an enlarged view linked (same region) to the main plan
 *    representing the same tag is a duplicate representation; enlarged-only
 *    devices count once.
 */
import {
  contains,
  iou,
  type PageGeometry,
  type Rect,
  tileToPdf,
  pdfToNorm,
} from "./geometry";

type Boxed = {
  tag: string;
  condition: string;
  qty: number | null;
  box: Rect | null;
  view?: string;
  mergedFrom?: number;
};

/** Merge qty-1 boxed reports of one physical item (IoU ≥ 0.5 or centre-in). */
export function mergeOverlapDuplicates<T extends Boxed>(list: T[]): T[] {
  const out: T[] = [];
  for (const v of list) {
    if (v.box && v.qty === 1) {
      const vb = v.box;
      const hit = out.find(
        (k) =>
          k.box &&
          k.qty === 1 &&
          k.tag === v.tag &&
          k.condition === v.condition &&
          (k.view ?? "plan") === (v.view ?? "plan") &&
          (iou(k.box, vb) >= 0.5 ||
            (contains(k.box, { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 }) &&
              contains(vb, {
                x: k.box.x + k.box.w / 2,
                y: k.box.y + k.box.h / 2,
              }))),
      );
      if (hit) {
        hit.mergedFrom = (hit.mergedFrom ?? 1) + 1;
        continue;
      }
    }
    out.push({ ...v });
  }
  return out;
}

export type TileDetection = {
  type: string;
  view: string;
  tileId: string;
  /** Tile-relative displayed position (0–1). */
  u: number;
  v: number;
};

/**
 * Tile detections → physical observations in normalised view space. A pair
 * from DIFFERENT tiles merges only when both points fall inside both tiles'
 * overlap and are within `radius` (normalised); detections in one tile are
 * never merged with each other (distinct adjacent devices survive).
 */
export function dedupeTileDetections(
  g: PageGeometry,
  tiles: Record<string, Rect>,
  dets: TileDetection[],
  radius = 0.004,
): { type: string; view: string; x: number; y: number; seenIn: string[] }[] {
  const tileNorm = Object.fromEntries(
    Object.entries(tiles).map(([id, t]) => {
      const a = pdfToNorm(g, tileToPdf(g, t, { u: 0, v: 0 }));
      const b = pdfToNorm(g, tileToPdf(g, t, { u: 1, v: 1 }));
      return [
        id,
        {
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          w: Math.abs(b.x - a.x),
          h: Math.abs(b.y - a.y),
        },
      ];
    }),
  );
  const kept: {
    type: string;
    view: string;
    x: number;
    y: number;
    seenIn: string[];
    tile: string;
  }[] = [];
  for (const d of dets) {
    const t = tiles[d.tileId];
    if (!t) throw new Error(`Unknown tile ${d.tileId}`);
    const p = pdfToNorm(g, tileToPdf(g, t, { u: d.u, v: d.v }));
    const hit = kept.find(
      (k) =>
        k.type === d.type &&
        k.view === d.view &&
        k.tile !== d.tileId &&
        !k.seenIn.includes(d.tileId) &&
        Math.hypot(k.x - p.x, k.y - p.y) <= radius &&
        contains(tileNorm[k.tile], p, radius) &&
        contains(tileNorm[d.tileId], { x: k.x, y: k.y }, radius),
    );
    if (hit) {
      hit.seenIn.push(d.tileId);
      continue;
    }
    kept.push({
      type: d.type,
      view: d.view,
      x: p.x,
      y: p.y,
      seenIn: [d.tileId],
      tile: d.tileId,
    });
  }
  return kept.map(({ tile: _t, ...k }) => k);
}

export type TagReconciliation = {
  tag: string;
  text: number;
  picture: number | null;
  status: "text_only" | "picture_only" | "agree" | "disagree";
  /** Count to use; null = unresolved. */
  use: number | null;
  basis: "text" | "vision" | "unresolved";
  why: string;
};

/**
 * Per tag on one sheet. Picture count null (ambiguous) with text > 0 keeps
 * text but records the gap; picture > 0 with text 0 uses the picture count
 * (the symbols were graphics); both positive and different → unresolved.
 */
export function reconcileTextPicture(
  text: Map<string, number>,
  picture: Map<string, number | null>,
): TagReconciliation[] {
  const tags = new Set([...text.keys(), ...picture.keys()]);
  const out: TagReconciliation[] = [];
  for (const tag of tags) {
    const t = text.get(tag) ?? 0;
    const has = picture.has(tag);
    const p = has ? (picture.get(tag) as number | null) : null;
    if (!has) {
      out.push({
        tag,
        text: t,
        picture: null,
        status: "text_only",
        use: t,
        basis: "text",
        why: "text layer only",
      });
    } else if (p === null) {
      out.push({
        tag,
        text: t,
        picture: null,
        status: t ? "disagree" : "picture_only",
        use: null,
        basis: "unresolved",
        why: `picture reader could not count ${tag}${t ? ` (text found ${t})` : ""}`,
      });
    } else if (t === 0) {
      out.push({
        tag,
        text: 0,
        picture: p,
        status: "picture_only",
        use: p,
        basis: "vision",
        why: `no searchable ${tag} text; picture reader counted ${p}`,
      });
    } else if (t === p) {
      out.push({
        tag,
        text: t,
        picture: p,
        status: "agree",
        use: t,
        basis: "text",
        why: `text and picture agree (${t})`,
      });
    } else {
      out.push({
        tag,
        text: t,
        picture: p,
        status: "disagree",
        use: null,
        basis: "unresolved",
        why: `text found ${t}, picture reader found ${p} — check the drawing`,
      });
    }
  }
  return out.sort((a, b) => a.tag.localeCompare(b.tag));
}

/**
 * Enlarged-view reconciliation for one sheet. `link(region)` returns the
 * main-plan region an enlarged view depicts, or null when unlinked.
 */
export function reconcileEnlarged<T extends Boxed & { region: string | null }>(
  list: T[],
): { counted: T[]; duplicates: { obs: T; why: string }[]; unlinked: T[] } {
  const main = list.filter((v) => (v.view ?? "plan") === "plan");
  const enlarged = list.filter((v) => v.view === "enlarged");
  const counted: T[] = [...main];
  const duplicates: { obs: T; why: string }[] = [];
  const unlinked: T[] = [];
  for (const e of enlarged) {
    if (!e.region) {
      unlinked.push(e);
      continue;
    }
    const same = main.filter(
      (m) =>
        m.region === e.region && m.tag === e.tag && m.condition === e.condition,
    );
    if (same.length) {
      duplicates.push({
        obs: e,
        why: `enlarged view of ${e.region} repeats ${e.tag} already counted on the main plan`,
      });
      continue;
    }
    counted.push(e);
  }
  return { counted, duplicates, unlinked };
}
