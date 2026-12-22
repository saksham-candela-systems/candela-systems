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
  status: "text_only" | "text_minimum" | "picture_only" | "agree" | "disagree";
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
      // The text count is positioned evidence of at least that many; the
      // picture gap keeps the total a minimum (never blank, never final).
      out.push({
        tag,
        text: t,
        picture: null,
        status: t ? "text_minimum" : "picture_only",
        use: t ? t : null,
        basis: t ? "text" : "unresolved",
        why: `picture reader could not count ${tag}${t ? ` (text found ${t}; at least ${t})` : ""}`,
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
 * Explicit link from an enlarged view to the main-plan area it depicts: the
 * enlarged rectangle (on the enlarged page) maps onto the main rectangle
 * (on the main page). Normalised view coordinates. Without such a link the
 * correspondence of individual instances is unproven.
 */
/** Exact source a view link was drawn on (both pages are bound). */
export type ViewLinkSource = {
  fileSha: string;
  page: number;
  /** Established building; null only when the package names no buildings. */
  building: string | null;
  sheet: string;
  /** Page-reader version of the stored page record when linked. */
  version: number | null;
};

/** Version of the link geometry contract (normalised physical-page rects). */
export const VIEW_LINK_VERSION = 1;

export type ViewLink = {
  enlargedSheet: string;
  mainSheet: string;
  enlargedRect: Rect;
  mainRect: Rect;
  /** Absent on links saved before exact-source binding → stale, reconfirm. */
  enlargedSource?: ViewLinkSource;
  mainSource?: ViewLinkSource;
  geometryVersion?: number;
};

/**
 * Is a saved link still bound to the exact pages now in use? Labels alone
 * never prove it: a replaced issue with the same drawing number is stale.
 */
export function viewLinkStaleReason(
  link: ViewLink,
  enlarged: {
    fileSha: string;
    page: number;
    building: string | null;
    version: number | null;
  },
  main: {
    fileSha: string;
    page: number;
    building: string | null;
    version: number | null;
  } | null,
): string | null {
  const es = link.enlargedSource;
  const ms = link.mainSource;
  if (!es || !ms || link.geometryVersion !== VIEW_LINK_VERSION)
    return "saved before links were bound to exact source pages";
  if (es.fileSha !== enlarged.fileSha || es.page !== enlarged.page)
    return `enlarged sheet ${link.enlargedSheet} is now a different source page/issue`;
  if ((es.version ?? null) !== (enlarged.version ?? null))
    return `enlarged sheet ${link.enlargedSheet} was re-read by a different reader version`;
  if (es.building !== enlarged.building)
    return `enlarged sheet building changed`;
  if (!main) return `main sheet ${link.mainSheet} is not a current linked plan`;
  if (ms.fileSha !== main.fileSha || ms.page !== main.page)
    return `main sheet ${link.mainSheet} is now a different source page/issue`;
  if ((ms.version ?? null) !== (main.version ?? null))
    return `main sheet ${link.mainSheet} was re-read by a different reader version`;
  if (ms.building !== main.building) return "main sheet building changed";
  return null;
}

export function mapThroughLink(link: ViewLink, p: { x: number; y: number }) {
  const u = (p.x - link.enlargedRect.x) / link.enlargedRect.w;
  const v = (p.y - link.enlargedRect.y) / link.enlargedRect.h;
  return {
    x: link.mainRect.x + u * link.mainRect.w,
    y: link.mainRect.y + v * link.mainRect.h,
  };
}

/**
 * One-to-one nearest matching of enlarged instances (already mapped into main
 * coordinates) to main instances within `tol`. Unmatched enlarged instances
 * are additional physical devices; matched ones are repeat views.
 */
export function matchInstances(
  main: { x: number; y: number }[],
  enlarged: { x: number; y: number }[],
  tol: number,
): { matched: number; extraEnlarged: number[]; extraMain: number[] } {
  const pairs: { i: number; j: number; d: number }[] = [];
  enlarged.forEach((e, i) => {
    main.forEach((m, j) => {
      const d = Math.hypot(e.x - m.x, e.y - m.y);
      if (d <= tol) pairs.push({ i, j, d });
    });
  });
  pairs.sort((a, b) => a.d - b.d);
  const ui = new Set<number>();
  const uj = new Set<number>();
  for (const pr of pairs) {
    if (ui.has(pr.i) || uj.has(pr.j)) continue;
    ui.add(pr.i);
    uj.add(pr.j);
  }
  return {
    matched: ui.size,
    extraEnlarged: enlarged.map((_, i) => i).filter((i) => !ui.has(i)),
    extraMain: main.map((_, j) => j).filter((j) => !uj.has(j)),
  };
}

/**
 * Enlarged-view reconciliation for one sheet (picture-reader output). Region
 * and type alone never prove that every enlarged instance repeats: with
 * boxed instances and a same-sheet link they are matched one by one;
 * otherwise an overlapping type is AMBIGUOUS (between max and sum), not a
 * duplicate. Enlarged-only types count once.
 */
export function reconcileEnlarged<T extends Boxed & { region: string | null }>(
  list: T[],
  link?: { enlargedRect: Rect; mainRect: Rect } | null,
): {
  counted: T[];
  duplicates: { obs: T; why: string }[];
  unlinked: T[];
  ambiguous: { obs: T; why: string }[];
} {
  const main = list.filter((v) => (v.view ?? "plan") === "plan");
  const enlarged = list.filter((v) => v.view === "enlarged");
  const counted: T[] = [...main];
  const duplicates: { obs: T; why: string }[] = [];
  const unlinked: T[] = [];
  const ambiguous: { obs: T; why: string }[] = [];
  const centre = (b: Rect) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  for (const e of enlarged) {
    if (!e.region) {
      unlinked.push(e);
      continue;
    }
    const same = main.filter(
      (m) =>
        m.region === e.region && m.tag === e.tag && m.condition === e.condition,
    );
    if (!same.length) {
      counted.push(e);
      continue;
    }
    if (
      link &&
      e.box &&
      e.qty === 1 &&
      same.every((m) => m.box && m.qty === 1)
    ) {
      const lk = { enlargedSheet: "", mainSheet: "", ...link };
      const r = matchInstances(
        same.map((m) => centre(m.box as Rect)),
        [mapThroughLink(lk, centre(e.box))],
        0.01,
      );
      if (r.matched)
        duplicates.push({
          obs: e,
          why: `enlarged instance of ${e.tag} matches a main-plan instance at the same linked position`,
        });
      else counted.push(e);
      continue;
    }
    const m = same.reduce((n, x) => n + (x.qty ?? 0), 0);
    ambiguous.push({
      obs: e,
      why: `enlarged view of ${e.region} shows ${e.qty ?? "?"} ${e.tag}; main plan shows ${m}. Which instances repeat is unproven — physical count between ${Math.max(m, e.qty ?? 0)} and ${m + (e.qty ?? 0)}`,
    });
  }
  return { counted, duplicates, unlinked, ambiguous };
}
