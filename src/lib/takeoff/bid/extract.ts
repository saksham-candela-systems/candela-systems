/**
 * Reads trade items from the full text layer of a sheet:
 *  - definitions: a symbol code with its description to the right, on
 *    legend / schedule / key sheets;
 *  - numbered devices: "103 | BP2E | …" schedule rows (theatrical);
 *  - drawn tags: standalone code text on plan sheets, outside legends,
 *    notes, schedules and the title block.
 * Pure and deterministic; boxes are page-relative (0–1, top-left).
 */
import { distance, inside } from "../lighting/pageAnalysis";
import type { Box, TextItem } from "../lighting/types";

export const CODE_RE = /^[A-Z]{1,4}\d{0,2}[A-Z]{0,3}(?:-\d)?$/;
const DEVICE_NO = /^[A-Z]?[1-9]\d{2}$/;
const DUP_RADIUS = 0.004;
export const MARKER_RADIUS = 0.03;

/** Words that look like codes but are drawing furniture, not symbols. */
const NOT_CODES = new Set([
  "AFF",
  "AND",
  "BY",
  "DN",
  "UP",
  "EQ",
  "OR",
  "TO",
  "OF",
  "THE",
  "FOR",
  "NTS",
  "TYP",
  "UNO",
  "SIM",
  "REF",
  "NEW",
  "SHS",
  "SDK",
  "AGB",
  "JMM",
  "ALL",
  "SEE",
  "PER",
  "MIN",
  "MAX",
  "NOTE",
  "NOTES",
  "KEY",
  "PLAN",
  "TYPE",
  "ERL",
  "EXR",
  "ER",
  "RL",
  "REL",
  "NO",
  "AT",
  "IN",
  "ON",
  "XX",
  "XXX",
  "ID",
  "SET",
  "ROOM",
  "AREA",
  "STAGE",
  "STAIR",
  "TOILET",
  "OFFICE",
  "CLOSET",
  "LOBBY",
  "CTE",
  "CWD",
  "DATUM",
  "BLACK",
  "WHITE",
  "FLUSH",
  "PIPE",
  "RACK",
  "AV",
  "CONTROL",
  "POWER",
  "DEVICE",
  "DATE",
  "DESCRIPTION",
  "LOCATION",
  "COMMENTS",
  "NUMBER",
  "SIGNAL",
  "WIRE",
  "DMX",
  "DRIVER",
  "ZONE",
  "END",
  "USB",
  "PUSH",
  "JACKS",
  "GENERAL",
  "APRON",
  "CATWALK",
]);

export function isCandidateCode(s: string): boolean {
  return (
    CODE_RE.test(s) && !NOT_CODES.has(s) && /[A-Z]/.test(s) && !/XXX?$/.test(s)
  );
}

/** Room numbers (G101, C113A) — not symbol codes on E/T/AV sheets. */
export function isRoomNumber(s: string): boolean {
  return /^[A-Z]\d{3}[A-Z]?$/.test(s);
}

const sameRow = (a: Box, b: Box) => {
  const ca = a.y + a.h / 2;
  const cb = b.y + b.h / 2;
  return Math.abs(ca - cb) < Math.max(a.h, b.h) * 0.6;
};

function rightNeighbours(items: TextItem[], it: TextItem, maxGap: number) {
  return items
    .filter(
      (o) =>
        o !== it &&
        sameRow(o.box, it.box) &&
        o.box.x >= it.box.x + it.box.w - 0.001 &&
        o.box.x - (it.box.x + it.box.w) < maxGap,
    )
    .sort((a, b) => a.box.x - b.box.x);
}

const descriptive = (s: string) =>
  /[A-Z]{3}/i.test(s) &&
  !/^[\d\s.,'"-]+$/.test(s) &&
  s.replace(/[^A-Za-z]/g, "").length >= 4;

export type Definition = {
  code: string;
  description: string;
  box: Box;
};

/**
 * Code → description pairs on a legend/schedule sheet. The description is
 * the nearest descriptive text to the right of the code on the same row.
 */
export function definitionsOn(
  items: TextItem[],
  opts: { allowRoomLike: boolean },
): Definition[] {
  const out: Definition[] = [];
  for (const it of items) {
    const code = it.str.trim();
    if (!isCandidateCode(code)) continue;
    if (!opts.allowRoomLike && isRoomNumber(code)) continue;
    const right = rightNeighbours(items, it, 0.06);
    const d = right.find(
      (o) => descriptive(o.str) && !isCandidateCode(o.str.trim()),
    );
    if (!d) continue;
    // A code followed first by another code is a table of codes, not a key.
    const first = right[0];
    if (first && first !== d && isCandidateCode(first.str.trim())) continue;
    out.push({
      code,
      description: d.str.replace(/\s+/g, " ").trim(),
      box: it.box,
    });
  }
  return out;
}

export type NumberedDevice = { no: string; type: string; box: Box };

/** "103 | BP2E | …" rows: a device number with a known type to its right. */
export function numberedDevicesOn(
  items: TextItem[],
  types: Set<string>,
): NumberedDevice[] {
  const out: NumberedDevice[] = [];
  for (const it of items) {
    const no = it.str.trim();
    if (!DEVICE_NO.test(no)) continue;
    const r = rightNeighbours(items, it, 0.03)[0];
    if (r && types.has(r.str.trim())) {
      out.push({ no, type: r.str.trim(), box: it.box });
      continue;
    }
    // Transposed tables: the type sits directly below the device id.
    const below = items
      .filter(
        (o) =>
          o !== it &&
          Math.abs(o.box.x + o.box.w / 2 - (it.box.x + it.box.w / 2)) <
            Math.max(it.box.w, o.box.w) * 0.6 &&
          o.box.y > it.box.y + it.box.h * 0.5 &&
          o.box.y - it.box.y < 0.02,
      )
      .sort((a, b) => a.box.y - b.box.y)[0];
    if (below && types.has(below.str.trim()))
      out.push({ no, type: below.str.trim(), box: it.box });
  }
  return out;
}

export type DrawnHit = {
  code: string;
  box: Box;
  marker: "ERL" | "EXR" | null;
};

/**
 * Retained for callers that pass no excluded regions: nothing is treated as
 * title block by position alone. Title blocks are found geometrically
 * (`titleBlockRegion`) and passed in `excluded`.
 */
export function inTitleStrip(_b: Box): boolean {
  return false;
}

/**
 * Standalone code text on a plan, outside excluded regions; the same code
 * twice at one spot counts once. ERL/EXR within reach attach to the nearest.
 */
export function drawnHits(
  items: TextItem[],
  codes: Set<string>,
  excluded: { box: Box }[],
  attachOnly: Set<string> = new Set(),
): { hits: DrawnHit[]; loose: DrawnHit[] } {
  const hits: DrawnHit[] = [];
  const loose: DrawnHit[] = [];
  for (const it of items) {
    const s = it.str.trim();
    if (!codes.has(s) && !attachOnly.has(s)) continue;
    if (inTitleStrip(it.box)) continue;
    if (excluded.some((r) => inside(it.box, r.box))) continue;
    if (hits.some((h) => h.code === s && distance(h.box, it.box) < DUP_RADIUS))
      continue;
    hits.push({ code: s, box: it.box, marker: null });
  }
  for (const it of items) {
    const s = it.str.trim();
    if (s !== "ERL" && s !== "EXR") continue;
    if (excluded.some((r) => inside(it.box, r.box))) continue;
    let best: DrawnHit | null = null;
    let bestD = MARKER_RADIUS;
    for (const h of hits) {
      const d = distance(h.box, it.box);
      if (d < bestD) {
        best = h;
        bestD = d;
      }
    }
    if (best) {
      if (!best.marker) best.marker = s;
      continue;
    }
    if (inTitleStrip(it.box)) continue;
    if (loose.some((h) => h.code === s && distance(h.box, it.box) < DUP_RADIUS))
      continue;
    loose.push({ code: s, box: it.box, marker: s });
  }
  // Tags handled elsewhere (fixture types) only absorb their markers.
  return { hits: hits.filter((h) => codes.has(h.code)), loose };
}

/** Device numbers drawn on a plan (unique per sheet). */
export function drawnDeviceNumbers(
  items: TextItem[],
  numbers: Set<string>,
  excluded: { box: Box }[],
): Set<string> {
  const seen = new Set<string>();
  for (const it of items) {
    const s = it.str.trim();
    if (!numbers.has(s)) continue;
    if (inTitleStrip(it.box)) continue;
    if (excluded.some((r) => inside(it.box, r.box))) continue;
    seen.add(s);
  }
  return seen;
}
