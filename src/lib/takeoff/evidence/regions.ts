/**
 * Geometric page regions and region-level reading coverage (pure).
 *
 * The title block is found from its own content — the drawing-number cell
 * and the cluster of title-block labels around it — not by excluding a fixed
 * strip of the page. A tag at 85% of the page width on the plan survives.
 *
 * Coverage: the drawing area (outside title/legend/notes/schedule regions)
 * is split into cells. A cell with linework evidence but no positioned text
 * is "graphic-only" — text cannot vouch for it, so it is eligible for
 * picture reading even when other cells (or the whole page) have tags.
 */
import type { Rect } from "./geometry";

export type Item = { str: string; box: Rect };

const LABEL =
  /^(SHEET( NO\.?| NUMBER)?|DRAWING( NO\.?| TITLE| NUMBER)?|DWG\.? NO\.?|TITLE|PROJECT( NO\.?| NUMBER)?|DATE|SCALE|DRAWN( BY)?|CHECKED( BY)?|JOB( NO\.?)?|REVISIONS?|ISSUE[D]?( FOR)?|SEAL|KEY PLAN|NO\.|DESCRIPTION|BY|ISSUES?|CONSULTANT|ARCHITECT|ENGINEER|OWNER|CLIENT|PROJECT)\s*:?$/i;

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

function near(a: Rect, b: Rect, gap: number): boolean {
  return (
    a.x <= b.x + b.w + gap &&
    b.x <= a.x + a.w + gap &&
    a.y <= b.y + b.h + gap &&
    b.y <= a.y + a.h + gap
  );
}

/**
 * Title block = the connected cluster of title-block labels that contains
 * (or touches) the drawing-number cell, grown by chaining nearby labels.
 * Returns null when there is no such evidence (nothing is excluded).
 */
export function titleBlockRegion(
  items: Item[],
  sheetBox: Rect | null,
): Rect | null {
  const labels = items.filter((i) => LABEL.test(i.str.trim()));
  if (!sheetBox || labels.length < 2) return null;
  let region: Rect = sheetBox;
  const used = new Set<Item>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of labels) {
      if (used.has(l) || !near(region, l.box, 0.06)) continue;
      used.add(l);
      region = union(region, l.box);
      grew = true;
    }
  }
  if (used.size < 2) return null;
  // Text inside the block's extent belongs to it (revision rows, names).
  const pad = 0.01;
  return {
    x: Math.max(0, region.x - pad),
    y: Math.max(0, region.y - pad),
    w: Math.min(1, region.w + 2 * pad),
    h: Math.min(1, region.h + 2 * pad),
  };
}

export type CoverageCell = {
  id: string;
  box: Rect;
  textItems: number;
  /** Linework/graphics present (from the caller; null = not measured). */
  graphics: number | null;
  state: "text" | "graphic_only" | "empty" | "excluded";
};

export type RegionCoverage = {
  cells: CoverageCell[];
  graphicOnly: number;
  textCovered: number;
  /** Picture reading needed somewhere on the page, and why. */
  visionNeeded: boolean;
  reasons: string[];
};

const inside = (r: Rect, x: number, y: number) =>
  x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/**
 * `graphicsAt(cell)` reports how much linework falls in a cell (e.g. path
 * segment count from the operator list); without it, any non-excluded cell
 * with no text counts as unverified rather than empty.
 */
export function regionCoverage(input: {
  items: Item[];
  excluded: Rect[];
  grid?: number;
  graphicsAt?: (cell: Rect) => number;
  scanned?: boolean;
}): RegionCoverage {
  const n = input.grid ?? 6;
  const cells: CoverageCell[] = [];
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      const box = { x: c / n, y: r / n, w: 1 / n, h: 1 / n };
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const excluded = input.excluded.some((e) => inside(e, cx, cy));
      const textItems = input.items.filter((i) =>
        inside(box, i.box.x + i.box.w / 2, i.box.y + i.box.h / 2),
      ).length;
      const graphics = input.graphicsAt ? input.graphicsAt(box) : null;
      const state: CoverageCell["state"] = excluded
        ? "excluded"
        : textItems > 0
          ? "text"
          : graphics === null || graphics > 0
            ? "graphic_only"
            : "empty";
      cells.push({ id: `r${r}c${c}`, box, textItems, graphics, state });
    }
  const graphicOnly = cells.filter((c) => c.state === "graphic_only").length;
  const textCovered = cells.filter((c) => c.state === "text").length;
  const reasons: string[] = [];
  if (input.scanned) reasons.push("scanned page: no text layer");
  if (graphicOnly)
    reasons.push(
      `${graphicOnly} drawing cell(s) have linework but no searchable text — symbols there can only be read by picture`,
    );
  return {
    cells,
    graphicOnly,
    textCovered,
    visionNeeded: !!input.scanned || graphicOnly > 0,
    reasons,
  };
}
