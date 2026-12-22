/**
 * Schedule-driven recovery of fixture identifiers from the stored native
 * text layer (`PageRecord.textItems`). Generic tag recognition (`TAG_RE`)
 * needs a digit, so alphabetic identifiers ("A", "CW") and identifiers split
 * across PDF text runs ("H" + "1") never reached the counts. Here only the
 * identifiers defined by the page's own building schedule are considered,
 * and each considered hit keeps its position, method and exclusion reason.
 */
import type { Box, PageRecord, TextItem } from "./types";

/** Bump when the native candidate rules change (stored results rebuild). */
export const NATIVE_TAG_VERSION = 1;

const PLAN_KINDS = new Set(["lighting_plan", "removal_plan", "enlarged_plan"]);
const PIECE = /^[A-Za-z0-9-]{1,3}$/;
const ALPHA = /^[A-Za-z]{1,3}$/;
/** Text beside a tag that is a symbol annotation, not descriptive words. */
const SYMBOL_WORDS =
  /^(EM|OC|V|DIM|EX\.?|NL|ERL|EXR|RL|ER|REL|RELOCATED?|REMAIN|[a-z]|\d+|[a-z],?DIM|\d,DIM|[A-Z])$/;
const CONDITION_MARKER = /^\(?(ERL|EXR|RL|ER|REL|RELOCATED?|REMAIN)\)?$/;
/** Context blocks on a plan sheet: never installed fixtures. */
const CONTEXT_HEAD =
  /(LEGEND|SCHEDULE|STATISTICS|ABBREVIATIONS|(KEYED|SHEET|GENERAL)\s+NOTES|^NOTES)\s*:?\s*$/;

export type NativeTagHit = {
  tag: string;
  raw: string;
  box: Box;
  method: "standalone" | "joined_runs";
  /** Null = counted as an installed instance. */
  excluded: string | null;
  /** Excluded but unresolved: the count is a minimum until reviewed. */
  review: boolean;
  /** Annotations beside the tag (EM = emergency variant shown on plan). */
  markers: string[];
};

const cx = (b: Box) => b.x + b.w / 2;
const cy = (b: Box) => b.y + b.h / 2;
const dist = (a: Box, b: Box) => Math.hypot(cx(a) - cx(b), cy(a) - cy(b));
const inside = (b: Box, r: Box) =>
  cx(b) >= r.x && cx(b) <= r.x + r.w && cy(b) >= r.y && cy(b) <= r.y + r.h;

export function expandText(p: PageRecord): TextItem[] {
  return (p.textItems ?? [])
    .filter(([s]) => s.trim())
    .map(([str, x, y, w, h]) => ({ str, box: { x, y, w, h }, size: h }));
}

/**
 * Legend / schedule / statistics / notes blocks found from their headings,
 * grown downward through tightly spaced lines only (so a legend in a plan's
 * corner never swallows the drawing below it).
 */
export function contextRegions(
  items: TextItem[],
): { label: string; box: Box }[] {
  const out: { label: string; box: Box }[] = [];
  for (const head of items) {
    const t = head.str.trim().toUpperCase();
    if (t.length > 50 || !CONTEXT_HEAD.test(t)) continue;
    const h = Math.max(head.box.h, 0.002);
    const x0 = head.box.x - 0.01;
    const x1 = head.box.x + Math.max(0.24, head.box.w * 1.5);
    // Only lines of words extend the block: short plan tokens (tags,
    // circuit numbers) below a legend never pull the drawing into it.
    const below = items
      .filter(
        (i) =>
          i !== head &&
          i.box.y >= head.box.y &&
          cx(i.box) >= x0 &&
          cx(i.box) <= x1 &&
          /[A-Za-z]{3,}/.test(i.str) &&
          i.str.trim().length >= 6,
      )
      .sort((a, b) => a.box.y - b.box.y);
    let y1 = head.box.y + head.box.h;
    let xr = head.box.x + head.box.w;
    for (const i of below) {
      if (i.box.y - y1 > h * 3) break;
      y1 = Math.max(y1, i.box.y + i.box.h);
      xr = Math.max(xr, i.box.x + i.box.w);
    }
    out.push({
      label: t.replace(/\s*:$/, "").toLowerCase(),
      box: {
        x: x0,
        y: head.box.y - 0.004,
        w: xr - x0 + 0.004,
        h: y1 - head.box.y + 0.008,
      },
    });
  }
  return out;
}

const sameLine = (a: Box, b: Box) =>
  Math.abs(cy(a) - cy(b)) < Math.max(a.h, b.h) * 0.6;
const gapX = (a: Box, b: Box) => Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));

/**
 * Candidate identifiers on a plan page. `accept(tag)` is the building's
 * schedule/legend whitelist; nothing else is ever considered.
 */
export function nativeTagHits(
  p: PageRecord,
  accept: (tag: string) => boolean,
  /**
   * Identifiers defined only for ANOTHER building's schedule. Such a hit is
   * never counted or tied to that building's definition: it is kept as an
   * unmatched review candidate (targeted review), never silently dropped.
   */
  foreign: (tag: string) => boolean = () => false,
): NativeTagHit[] {
  const consider = (tag: string) => accept(tag) || foreign(tag);
  if (!PLAN_KINDS.has(p.kind) || !p.textItems?.length) return [];
  const items = expandText(p);
  const pieces = items.filter((i) => PIECE.test(i.str.trim()));
  const used = new Set<TextItem>();
  const cands: {
    tag: string;
    raw: string;
    box: Box;
    method: NativeTagHit["method"];
    parts: TextItem[];
  }[] = [];

  // Identifiers split across runs ("C" + "W", "H" + "1").
  for (const a of pieces) {
    if (used.has(a)) continue;
    const b = pieces
      .filter(
        (x) =>
          x !== a &&
          !used.has(x) &&
          sameLine(a.box, x.box) &&
          x.box.x > a.box.x &&
          gapX(a.box, x.box) < Math.max(a.box.h, x.box.h) * 0.3 &&
          x.box.h / a.box.h > 0.7 &&
          x.box.h / a.box.h < 1.4,
      )
      .sort((m, n) => m.box.x - n.box.x)[0];
    if (!b) continue;
    const raw = `${a.str.trim()}${b.str.trim()}`;
    const tag = raw.toUpperCase();
    if (raw !== tag || !consider(tag) || !/^[A-Z]/.test(tag)) continue;
    // A foreign pairing never consumes a piece this building counts.
    if (
      !accept(tag) &&
      (accept(a.str.trim().toUpperCase()) || accept(b.str.trim().toUpperCase()))
    )
      continue;
    used.add(a);
    used.add(b);
    cands.push({
      tag,
      raw,
      box: {
        x: a.box.x,
        y: Math.min(a.box.y, b.box.y),
        w: b.box.x + b.box.w - a.box.x,
        h: Math.max(a.box.h, b.box.h),
      },
      method: "joined_runs",
      parts: [a, b],
    });
  }
  // Standalone alphabetic identifiers (numeric tags come from `tokens`).
  for (const i of items) {
    if (used.has(i)) continue;
    const raw = i.str.trim();
    if (!ALPHA.test(raw) || CONDITION_MARKER.test(raw.toUpperCase())) continue;
    if (!consider(raw.toUpperCase())) continue;
    cands.push({
      tag: raw.toUpperCase(),
      raw,
      box: i.box,
      method: "standalone",
      parts: [i],
    });
  }
  if (!cands.length) return [];

  const regions = [...p.excludedRegions, ...contextRegions(items)];
  // Grid / column labels: three or more distinct consecutive single letters
  // on one row or one column, spread across the sheet.
  const singles = items.filter((i) => /^[A-Z]$/.test(i.str.trim()));
  const gridLike = (c: (typeof cands)[number]) => {
    if (c.tag.length !== 1) return false;
    for (const axis of ["x", "y"] as const) {
      const line = singles.filter(
        (s) =>
          Math.abs(
            (axis === "y" ? cy : cx)(s.box) - (axis === "y" ? cy : cx)(c.box),
          ) < 0.002,
      );
      const letters = [...new Set(line.map((s) => s.str.trim()))].sort();
      const span =
        Math.max(...line.map((s) => (axis === "y" ? cx : cy)(s.box))) -
        Math.min(...line.map((s) => (axis === "y" ? cx : cy)(s.box)));
      let run = 1;
      let best = 1;
      for (let k = 1; k < letters.length; k++) {
        run =
          letters[k].charCodeAt(0) === letters[k - 1].charCodeAt(0) + 1
            ? run + 1
            : 1;
        best = Math.max(best, run);
      }
      if (best >= 3 && span > 0.1) return true;
    }
    return false;
  };

  const out: NativeTagHit[] = [];
  for (const c of cands) {
    const h = Math.max(c.box.h, 0.002);
    const near = items.filter(
      (i) => !c.parts.includes(i) && dist(i.box, c.box) < 0.03,
    );
    const markers = [
      ...new Set(
        near
          .filter(
            (i) =>
              i.str.trim().toUpperCase() === "EM" && dist(i.box, c.box) < 0.012,
          )
          .map(() => "EM"),
      ),
    ];
    let excluded: string | null = null;
    let review = false;
    const region = regions.find((r) => inside(c.box, r.box));
    const switchSym = near.find(
      (i) => /^S\d?$/.test(i.str.trim()) && dist(i.box, c.box) < 0.0035,
    );
    const words = near.filter((i) => {
      const s = i.str.trim();
      return (
        sameLine(c.box, i.box) &&
        gapX(c.box, i.box) < h * 1.5 &&
        /[A-Za-z]{2,}/.test(s) &&
        !SYMBOL_WORDS.test(s)
      );
    });
    const circuit = near.find(
      (i) =>
        sameLine(c.box, i.box) &&
        i.box.x > c.box.x &&
        gapX(c.box, i.box) < h * 0.3 &&
        /^(-\s*\d|\d)/.test(i.str.trim()),
    );
    if (c.raw !== c.tag)
      excluded = "Lowercase letter — switch leg / control designation";
    else if (region) excluded = `Inside ${region.label.toLowerCase()}`;
    else if (switchSym) excluded = "Switch type designation (subscript of S)";
    else if (gridLike(c)) excluded = "Grid / column line label";
    else if (circuit)
      excluded = `Joined to "${circuit.str.trim()}" — circuit / reference, not a fixture tag`;
    else if (words.length) {
      excluded = `Beside text "${words[0].str.trim().slice(0, 30)}" — note or label, not confirmed as a fixture`;
      review = true;
    } else if (!accept(c.tag)) {
      excluded = `${UNMATCHED_PREFIX} type ${c.tag} is not in this building's fixture schedule${p.building ? ` (${p.building})` : ""} — not counted and not tied to another building's type; needs targeted review`;
      review = true;
    }
    out.push({
      tag: c.tag,
      raw: c.raw,
      box: c.box,
      method: c.method,
      excluded,
      review,
      markers,
    });
  }
  return styleCheck(out, items, accept);
}

/** Reason prefix of a plan tag with no definition in the page's building. */
export const UNMATCHED_PREFIX = "Unmatched tag:";

export function isUnmatchedHit(h: { excluded: string | null }): boolean {
  return !!h.excluded?.startsWith(UNMATCHED_PREFIX);
}

const hKey = (h: number) => Math.round(h * 10000);

/**
 * Text-style consistency: plan tags of one drawing share one text style.
 * A single letter in a different style is either a letter of another
 * designation (the "C"/"W" mounting letters of a "CW" exit sign, written in
 * the exit-sign style) — excluded — or unexplained, which stays reviewable.
 */
function styleCheck(
  hits: NativeTagHit[],
  items: TextItem[],
  accept: (tag: string) => boolean,
): NativeTagHit[] {
  const counted = hits.filter((h) => !h.excluded && h.method === "standalone");
  if (counted.length < 5) return hits;
  const freq = new Map<number, number>();
  for (const h of counted)
    freq.set(hKey(h.box.h), (freq.get(hKey(h.box.h)) ?? 0) + 1);
  const [mode, n] = [...freq].sort((a, b) => b[1] - a[1])[0];
  if (n / counted.length < 0.6) return hits;
  for (const h of counted) {
    if (h.tag.length !== 1 || Math.abs(hKey(h.box.h) - mode) <= mode * 0.05)
      continue;
    // Letters that only appear together with this one in a multi-letter
    // designation, written in the same style and not themselves tags.
    const companion = items.find((i) => {
      const s = i.str.trim();
      return (
        /^[A-Z]$/.test(s) &&
        s !== h.tag &&
        !accept(s) &&
        (accept(`${h.tag}${s}`) || accept(`${s}${h.tag}`)) &&
        Math.abs(hKey(i.box.h) - hKey(h.box.h)) <= 1
      );
    });
    if (companion) {
      const d = accept(`${h.tag}${companion.str.trim()}`)
        ? `${h.tag}${companion.str.trim()}`
        : `${companion.str.trim()}${h.tag}`;
      h.excluded = `Written like the "${companion.str.trim()}" letters of ${d} designations (different text style from the plan's fixture tags) — not type ${h.tag}`;
    } else {
      h.excluded = `Text style differs from the plan's fixture tags — association with type ${h.tag} unconfirmed`;
      h.review = true;
    }
  }
  return hits;
}
