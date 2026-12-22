/**
 * Reads one drawing page from its TEXT LAYER: sheet number and title, sheet
 * kind, the regions that must never be counted (title block, legends, notes,
 * schedules), candidate fixture tags with their positions, and — on the
 * fixture schedule — the schedule table. Pure; no PDF library here.
 */
import { viewScales } from "../evidence/feeders";
import { regionCoverage, titleBlockRegion } from "../evidence/regions";
import type {
  Box,
  PackageFileKind,
  PageRecord,
  ScheduleRow,
  SheetKind,
  TextItem,
} from "./types";

/**
 * Sheet numbers as printed: "E301", "ED207G", "E-301", and phased/area forms
 * such as "3-E307.G" or "3-ED206.C" (phase prefix, area suffix).
 */
const SHEET_RE =
  /^(?:\d{1,2}-)?[A-Z]{1,3}-?\d{3}[A-Z]{0,2}(?:\.[A-Z0-9]{1,3})?$/;
const SHEET_RE_SHORT =
  /^\d{1,2}-[A-Z]{1,3}-?\d{1,3}[A-Z]?(?:\.[A-Z0-9]{1,3})?$/;
const SHEET_RE_DOTTED = /^[A-Z]{1,2}-?\d\.\d{1,2}[A-Z]?$/;
const SHEET_LABEL = /^(SHEET|DRAWING|DWG\.?)\s*(NO\.?|NUMBER|#)\s*:?$/i;
const TITLE_LABEL = /^(SHEET|DRAWING)\s*TITLE\s*:?$/i;
/** Bump when page reading changes; stored pages from older versions are re-read. */
export const PAGE_ANALYSIS_VERSION = 5;
/** Candidate fixture tag: F1, F1A, F12B, X1, EM1, T2-EM … */
export const TAG_RE =
  /^(?:[A-Z]{1,3}\d{1,3}[A-Z]{0,3}(?:-[A-Z0-9]{1,4})?|[A-Z]{2,8}-\d{1,3}[A-Z]?)$/;
/** Condition / status markers written next to a fixture tag. */
export const MARKER_RE =
  /^\(?(ERL|EXR|RL|ER|REL|RELOCATED?|REMAIN)\)?(?:\(\d{1,3}\))?$/;

/** "3-E307.G" → "E307G", "E-301" → "E301", "E-2.1" → "E2.1". */
export function normalizeSheet(s: string): string {
  const sys = /^([A-Z]{1,3})-?(SEC|SV|TEL)-?(\d{1,3})$/.exec(
    cleanSheetToken(s).toUpperCase().replace(/\s+/g, ""),
  );
  if (sys) return `${sys[1]}-${sys[2]}-${Number(sys[3])}`;
  return cleanSheetToken(s)
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^\d{1,2}-(?=[A-Z])/, "")
    .replace(/-(?=\d)/, "")
    .replace(/\.(?=[A-Z])/, "");
}

/** Security/telecom sheet ids such as "E-SEC-1". */
const SHEET_RE_SYSTEM = /^[A-Z]{1,3}-(SEC|SV|TEL)-\d{1,3}$/;

/** Strips cell punctuation around a sheet id: "- E101" → "E101". */
export function cleanSheetToken(s: string): string {
  return s.trim().replace(/^[\s\-–|:]+|[\s\-–|:]+$/g, "");
}

export function isSheetNumber(s: string): boolean {
  const t = cleanSheetToken(s).toUpperCase();
  return (
    SHEET_RE.test(t) ||
    SHEET_RE_SHORT.test(t) ||
    SHEET_RE_DOTTED.test(t) ||
    SHEET_RE_SYSTEM.test(t)
  );
}

const center = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const inside = (b: Box, r: Box) => {
  const c = center(b);
  return c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h;
};
export const distance = (a: Box, b: Box) => {
  const ca = center(a);
  const cb = center(b);
  return Math.hypot(ca.x - cb.x, ca.y - cb.y);
};
function union(boxes: Box[], pad = 0): Box {
  const x0 = Math.min(...boxes.map((b) => b.x)) - pad;
  const y0 = Math.min(...boxes.map((b) => b.y)) - pad;
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)) + pad;
  const y1 = Math.max(...boxes.map((b) => b.y + b.h)) + pad;
  return {
    x: Math.max(0, x0),
    y: Math.max(0, y0),
    w: Math.min(1, x1) - Math.max(0, x0),
    h: Math.min(1, y1) - Math.max(0, y0),
  };
}

/** Groups items into visual lines (top to bottom, left to right). */
export function toLines(items: TextItem[]): TextItem[][] {
  const sorted = items
    .filter((i) => i.str.trim())
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const lines: TextItem[][] = [];
  for (const it of sorted) {
    const cy = it.box.y + it.box.h / 2;
    const line = lines.find((l) => {
      const ref = l[0];
      const ry = ref.box.y + ref.box.h / 2;
      return Math.abs(ry - cy) <= Math.max(ref.box.h, it.box.h) * 0.5;
    });
    if (line) line.push(it);
    else lines.push([it]);
  }
  for (const l of lines) l.sort((a, b) => a.box.x - b.box.x);
  return lines;
}

const lineText = (l: TextItem[]) =>
  l
    .map((i) => i.str.trim())
    .join(" ")
    .replace(/\s+/g, " ");

const TITLE_WORDS =
  /PLAN|SCHEDULE|LEGEND|REMOVAL|DEMOLITION|LIGHTING|POWER|NOTES|DETAILS|SYSTEMS|FIRE ALARM|ENLARGED|PANEL|FLOOR|LEVEL|AREA|COVER|INDEX|SYMBOLS|RISER|SITE/;
const LABEL_WORDS =
  /^(SHEET( NO\.?| NUMBER)?|DRAWING( NO\.?| TITLE| NUMBER)?|TITLE|PROJECT( NO\.?| NUMBER)?|DATE|SCALE|DRAWN( BY)?|CHECKED( BY)?|JOB( NO\.?)?|REVISIONS?|ISSUE[D]?( FOR)?|SEAL|KEY PLAN)\s*:?$/;

export function findSheetNumber(
  items: TextItem[],
): { sheet: string; box: Box } | null {
  const labels = items.filter((i) => SHEET_LABEL.test(i.str.trim()));
  let best: { sheet: string; box: Box; score: number } | null = null;
  for (const it of items) {
    const t = cleanSheetToken(it.str).toUpperCase();
    if (!isSheetNumber(t)) continue;
    const c = center(it.box);
    const inBlock = c.x > 0.75 || c.y > 0.85;
    const corner = c.x > 0.8 && c.y > 0.75;
    // Right under a "Sheet No." label in the title block is decisive.
    const labelled = labels.some(
      (l) =>
        Math.abs(center(l.box).x - c.x) < 0.08 &&
        it.box.y >= l.box.y &&
        it.box.y - (l.box.y + l.box.h) < 0.06,
    );
    const phased = /^\d{1,2}-/.test(t) ? 1.5 : 1;
    const score =
      it.size *
      (inBlock ? 2 : 1) *
      (corner ? 1.5 : 1) *
      (labelled ? 10 : 1) *
      phased;
    if (!best || score > best.score)
      best = { sheet: normalizeSheet(t), box: it.box, score };
  }
  return best ? { sheet: best.sheet, box: best.box } : null;
}

/** An issue/revision table read as a title ("09-22-2025 BID ADDENDUM …"). */
export function looksLikeIssueTable(t: string): boolean {
  const dates = t.match(/\d{1,2}\s*[-/]\s*\d{1,2}\s*[-/]\s*\d{2,4}/g) ?? [];
  return (
    dates.length >= 1 && /BID|SUBMISSION|ADDENDUM|ISSUED|PROGRESS/i.test(t)
  );
}

/**
 * View titles drawn under each view ("ELECTRICAL FIRST FLOOR NEW WORK
 * LIGHTING PLAN"), outside the title strip — the sheet's real content when
 * the title-block title is vertical or unreadable.
 */
export function viewTitles(items: TextItem[]): string[] {
  const lines = toLines(items.filter((i) => center(i.box).x < 0.9))
    .map((l) => ({
      text: lineText(l).replace(/\s+/g, " ").trim(),
      size: Math.max(...l.map((i) => i.size)),
    }))
    .filter(
      (l) =>
        /\b(PLAN|PLANS|DIAGRAM|SCHEDULES?|DETAILS|LEGEND|RISER|NOTES)\b/.test(
          l.text,
        ) &&
        l.text.length >= 12 &&
        l.text.length <= 120 &&
        l.text === l.text.toUpperCase() &&
        !/^\d|SCALE|SEE |REFER/.test(l.text),
    );
  if (!lines.length) return [];
  const big = Math.max(...lines.map((l) => l.size));
  return [
    ...new Set(lines.filter((l) => l.size >= big * 0.8).map((l) => l.text)),
  ].slice(0, 6);
}

export function findTitle(items: TextItem[], sheetBox: Box): string | null {
  const t = findTitleBlockTitle(items, sheetBox);
  if (t && !looksLikeIssueTable(t)) return t;
  const views = viewTitles(items);
  return views.length ? views.join(" / ") : null;
}

function findTitleBlockTitle(items: TextItem[], sheetBox: Box): string | null {
  // Preferred: the text under a "Sheet Title" label in the title block.
  const label = items
    .filter((i) => TITLE_LABEL.test(i.str.trim()))
    .sort((a, b) => distance(a.box, sheetBox) - distance(b.box, sheetBox))[0];
  if (label && distance(label.box, sheetBox) < 0.25) {
    const top = label.box.y + label.box.h * 0.5;
    const stop = items
      .filter(
        (i) =>
          SHEET_LABEL.test(i.str.trim()) &&
          i.box.y > top &&
          Math.abs(i.box.x - label.box.x) < 0.08,
      )
      .reduce((m, i) => Math.min(m, i.box.y), top + 0.08);
    const under = items.filter(
      (i) =>
        i.str.trim() &&
        i.box.y > top &&
        i.box.y + i.box.h * 0.5 < stop &&
        i.box.x > label.box.x - 0.04 &&
        i.box.x < label.box.x + 0.08 &&
        !isSheetNumber(i.str.trim()) &&
        !LABEL_WORDS.test(i.str.trim()),
    );
    // Key-plan letters and seals share the area; keep the title's font size.
    const first = [...under].sort((a, b) => a.box.y - b.box.y)[0];
    const sameSize = first
      ? under.filter((i) => Math.abs(i.size - first.size) <= first.size * 0.15)
      : [];
    const text = toLines(sameSize)
      .map(lineText)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text.length >= 3) return text;
  }
  return findTitleNear(items, sheetBox);
}

function findTitleNear(items: TextItem[], sheetBox: Box): string | null {
  const near = items.filter((it) => {
    const t = it.str.trim();
    if (t.length < 4 || t !== t.toUpperCase() || !/[A-Z]{3}/.test(t))
      return false;
    if (LABEL_WORDS.test(t) || isSheetNumber(t)) return false;
    const dx = Math.abs(center(it.box).x - center(sheetBox).x);
    const dy = Math.abs(center(it.box).y - center(sheetBox).y);
    return dx < 0.2 && dy < 0.2;
  });
  const keyed = near.filter((it) => TITLE_WORDS.test(it.str.toUpperCase()));
  if (!keyed.length) return null;
  keyed.sort(
    (a, b) =>
      b.size - a.size || distance(a.box, sheetBox) - distance(b.box, sheetBox),
  );
  const anchor = keyed[0];
  const parts = items.filter(
    (it) =>
      it.str.trim() !== "" &&
      it.str.trim() === it.str.trim().toUpperCase() &&
      !LABEL_WORDS.test(it.str.trim()) &&
      !isSheetNumber(it.str.trim()) &&
      Math.abs(it.size - anchor.size) <= anchor.size * 0.25 &&
      Math.abs(center(it.box).y - center(anchor.box).y) < anchor.box.h * 3.2 &&
      Math.abs(center(it.box).x - center(anchor.box).x) < 0.12,
  );
  return toLines(parts)
    .slice(0, 4)
    .map(lineText)
    .join(" ")
    .replace(/\s+/g, " ");
}

export function sheetKind(
  sheet: string | null,
  title: string | null,
  hasScheduleTable: boolean,
): SheetKind {
  if (!sheet) return "unknown";
  const t = (title ?? "").toUpperCase();
  const electrical = /^E/.test(sheet);
  if (!electrical) return "other";
  if (
    /(LIGHTING|LUMINAIRE|FIXTURE)\s+SCHEDULE/.test(t) ||
    /(LIGHTING|LUMINAIRE)\s+FIXTURES?\b.*\bSCHEDULES?/.test(t)
  )
    return "fixture_schedule";
  // A legend sheet may quote "lighting fixture schedule" in its notes. A
  // title that ALSO names a plan / one-line / riser / routing view is a
  // mixed sheet: the small legend never suppresses the primary view (the
  // legend block itself is an excluded region, so only installed instances
  // are counted).
  const primaryView =
    /\bPLANS?\b|ONE[- ]?LINE|RISER|DIAGRAM|ROUTING|ELEVATIONS?\b/.test(
      t.replace(/\b(KEY|KEYED)\s+PLAN\b/g, ""),
    );
  if (/LEGEND|SYMBOL|ABBREVIATION/.test(t) && !primaryView) return "legend";
  if (hasScheduleTable) return "fixture_schedule";
  if (/ENLARGED/.test(t) && /LIGHTING|REMOVAL|DEMO/.test(t))
    return "enlarged_plan";
  // A demolition ONE-LINE / riser is a diagram, not a fixture removals plan.
  if (
    /REMOVAL|DEMOLITION|\bDEMO\b/.test(t) &&
    !(/ONE[- ]?LINE|RISER|DIAGRAM/.test(t) && !/\bPLANS?\b/.test(t))
  )
    return "removal_plan";
  if (/LIGHTING/.test(t) && /PLAN/.test(t)) return "lighting_plan";
  if (/PANEL/.test(t) && /SCHEDULE/.test(t)) return "panel_schedule";
  if (/LEGEND|SYMBOL|GENERAL NOTES|ABBREVIATION/.test(t) && !primaryView)
    return "legend";
  if (t) return "other_electrical";
  if (/^ED/.test(sheet)) return "removal_plan";
  if (/^E3/.test(sheet)) return "lighting_plan";
  return "other_electrical";
}

const REGION_HEAD =
  /^(KEYED (SHEET )?NOTES?|SHEET NOTES|GENERAL NOTES|(GENERAL )?REMOVAL NOTES|REMOVALS NOTES|(SYMBOLS? )?LEGEND|ABBREVIATIONS|.*SCHEDULE|LIGHTING FIXTURE SCHEDULE|NOTES)\s*:?$/;

/** Legend, notes and schedule blocks plus the title block. */
export function excludedRegions(
  items: TextItem[],
  sheetBox: Box | null,
): { label: string; box: Box }[] {
  const regions: { label: string; box: Box }[] = [];
  // The title block is located from its own labels around the drawing
  // number — never a fixed strip — so plan content near the edge survives.
  const tb = titleBlockRegion(items, sheetBox);
  if (tb) regions.push({ label: "Title block", box: tb });
  for (const head of items) {
    const t = head.str.trim().toUpperCase();
    if (!REGION_HEAD.test(t) || t.length > 60) continue;
    const x0 = head.box.x - 0.01;
    const x1 = head.box.x + Math.max(0.22, head.box.w * 1.5);
    const below = items
      .filter(
        (i) =>
          i !== head && i.box.y >= head.box.y && i.box.x >= x0 && i.box.x <= x1,
      )
      .sort((a, b) => a.box.y - b.box.y);
    const taken: Box[] = [head.box];
    let lastY = head.box.y + head.box.h;
    for (const i of below) {
      if (i.box.y - lastY > 0.04) break;
      taken.push(i.box);
      lastY = Math.max(lastY, i.box.y + i.box.h);
    }
    regions.push({ label: titleCase(t), box: union(taken, 0.004) });
  }
  return regions;
}

function titleCase(s: string) {
  return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Splits text items into word tokens with proportional sub-boxes. */
export function tokensOf(it: TextItem): { str: string; box: Box }[] {
  const raw = it.str;
  const out: { str: string; box: Box }[] = [];
  const re = /[^\s,;]+/g;
  let m: RegExpExecArray | null = re.exec(raw);
  const n = Math.max(1, raw.length);
  while (m) {
    const start = m.index / n;
    const len = m[0].length / n;
    out.push({
      str: m[0].toUpperCase().replace(/[.:]$/, ""),
      box: {
        x: it.box.x + it.box.w * start,
        y: it.box.y,
        w: Math.max(it.box.w * len, 0.001),
        h: it.box.h,
      },
    });
    m = re.exec(raw);
  }
  return out;
}

// ─── fixture schedule ──────────────────────────────────────────────────────

type ColKey =
  | "tag"
  | "description"
  | "manufacturer"
  | "model"
  | "mounting"
  | "voltage"
  | "wattage"
  | "notes";

const COLS: [ColKey, RegExp][] = [
  ["tag", /^(FIXTURE )?(TYPE|MARK|TAG|SYMBOL|DESIGNATION)$/],
  ["description", /DESCRIPTION/],
  ["manufacturer", /MANUFACTURER|MFR|MFG/],
  ["model", /CATALOG|MODEL|CAT\.? ?NO/],
  ["mounting", /MOUNTING|MTG/],
  ["voltage", /VOLT/],
  ["wattage", /WATT|INPUT|\bVA\b|LOAD|^LAMPS?$|^LUMENS?$/],
  ["notes", /REMARKS|NOTES|COMMENTS/],
];

const STATED_QTY =
  /\b(?:QTY|QUANTITY)\.?\s*[:=]?\s*(\d{1,4})\b|\b(\d{1,4})\s*(?:EA|TOTAL|FIXTURES)\b/;

export function parseSchedule(
  items: TextItem[],
): { rows: ScheduleRow[]; columnsFound: boolean } | null {
  const lines = toLines(items);
  const titleIdx = lines.findIndex((l) =>
    /(LIGHTING\s+)?(FIXTURE|LUMINAIRE)\s+SCHEDULE/.test(
      lineText(l).toUpperCase(),
    ),
  );
  if (titleIdx < 0) return null;
  // Header: the first line after the title with a tag column + one more.
  let header: { key: ColKey; x: number }[] | null = null;
  let headerIdx = -1;
  for (let i = titleIdx; i < Math.min(lines.length, titleIdx + 8); i++) {
    const found: { key: ColKey; x: number }[] = [];
    for (const it of lines[i]) {
      const t = it.str.trim().toUpperCase();
      const col = COLS.find(([, re]) => re.test(t));
      if (col && !found.some((f) => f.key === col[0]))
        found.push({ key: col[0], x: it.box.x });
    }
    if (found.some((f) => f.key === "tag") && found.length >= 2) {
      header = found.sort((a, b) => a.x - b.x);
      headerIdx = i;
      break;
    }
  }
  const rows: ScheduleRow[] = [];
  const startIdx = headerIdx >= 0 ? headerIdx + 1 : titleIdx + 1;
  const tagX = header?.find((h) => h.key === "tag")?.x ?? null;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    const first = line[0];
    const firstTok = first.str.trim().toUpperCase().split(/\s+/)[0];
    const startsTag =
      TAG_RE.test(firstTok) &&
      !isSheetNumber(firstTok) &&
      (tagX === null || Math.abs(first.box.x - tagX) < 0.03);
    if (!startsTag) {
      const prev = rows[rows.length - 1];
      if (!prev) continue;
      // A continuation line far below ends the table.
      if (prev.box && line[0].box.y - (prev.box.y + prev.box.h) > 0.03) break;
      appendCells(prev, line, header);
      continue;
    }
    const row: ScheduleRow = {
      tag: firstTok,
      description: "",
      manufacturer: null,
      model: null,
      mounting: null,
      voltage: null,
      wattage: null,
      notes: null,
      statedQty: null,
      box: union(line.map((l) => l.box)),
    };
    const rest = first.str.trim().slice(firstTok.length).trim();
    const cells = [
      ...(rest ? [{ ...first, str: rest }] : []),
      ...line.slice(1),
    ];
    appendCells(row, cells, header);
    rows.push(row);
  }
  if (rows.length < 3) {
    const geo = scheduleByGeometry(items, lines[titleIdx]);
    if (geo.rows.length > rows.length) {
      rows.length = 0;
      rows.push(...geo.rows);
      if (geo.header) header = geo.header;
    }
  }
  if (rows.length === 0 || !header) {
    const col = scheduleByTagColumn(items);
    if (col.length > rows.length) {
      rows.length = 0;
      rows.push(...col);
    }
  }
  for (const r of rows) {
    r.description = r.description.replace(/\s+/g, " ").trim();
    const m = STATED_QTY.exec(r.notes ?? "");
    r.statedQty = m ? Number(m[1] ?? m[2]) : null;
  }
  return { rows, columnsFound: header !== null };
}

/** Identifiers accepted INSIDE a confirmed schedule tag column only. */
const SCHEDULE_TAG_RE =
  /^(?:[A-Z]{1,3}\d{0,3}[A-Z]{0,3}(?:-[A-Z0-9]{1,4})?|[A-Z]{2,8}-\d{1,3}[A-Z]?)$/;
const NOT_A_TAG = new Set([
  "LED",
  "THE",
  "AND",
  "FOR",
  "ALL",
  "SEE",
  "TYP",
  "NOTES",
  "NOTE",
  "UNV",
  "EXIT",
]);
const isScheduleTag = (t: string) =>
  SCHEDULE_TAG_RE.test(t) &&
  !NOT_A_TAG.has(t) &&
  // Letters-only ids are short (A, H, CW, EM1 has a digit).
  (/\d/.test(t) || t.replace(/-.*$/, "").length <= 3);
const HEADER_WORD = /^[A-Z][A-Z .#/&()-]{2,30}$/;

/**
 * Geometric schedule reader: a multi-line column header ("FIXTURE" over
 * "DESIGNATION") under the schedule title fixes the tag column and the
 * other columns by x; a row starts at each identifier in the tag column
 * (single letters such as A, B, H, H1 and exit ids accepted there only) and
 * runs to the next one. Text outside the table's x-extent (neighbouring
 * panel schedules, notes) is ignored.
 */
export function scheduleByGeometry(
  items: TextItem[],
  titleLine: TextItem[],
): { rows: ScheduleRow[]; header: { key: ColKey; x: number }[] | null } {
  const title = titleLine.find((i) =>
    /(FIXTURE|LUMINAIRE)\s+SCHEDULE/i.test(i.str),
  );
  if (!title) return { rows: [], header: null };
  const top = title.box.y + title.box.h * 0.5;
  // A neighbouring block's title printed on the same baseline bounds the
  // table on the right (notes, panel schedules beside it).
  const neighbour = items
    .filter(
      (i) =>
        i !== title &&
        i.box.x > title.box.x + title.box.w &&
        Math.abs(i.box.y - title.box.y) < title.box.h * 0.6 &&
        i.str.trim().length > 6,
    )
    .reduce((m, i) => Math.min(m, i.box.x), 1);
  const near = items.filter(
    (i) =>
      i.box.y > top &&
      i.box.y < top + 0.035 &&
      i.box.x > title.box.x - 0.2 &&
      i.box.x < Math.min(title.box.x + 0.3, neighbour - 0.003) &&
      HEADER_WORD.test(i.str.trim().toUpperCase()),
  );
  const tagHead = near.find((i) =>
    /^(FIXTURE\s*)?(TYPE|MARK|TAG|SYMBOL|DESIGNATION)$/.test(
      i.str.trim().toUpperCase(),
    ),
  );
  if (!tagHead) return { rows: [], header: null };
  // Header lines sit together around the tag header (multi-line headers);
  // the first data row starts below them.
  const band = near.filter((i) => Math.abs(i.box.y - tagHead.box.y) < 0.009);
  // Column starts: one per distinct header x (multi-line headers merged).
  const cols: { key: ColKey; x: number; end: number }[] = [];
  for (const h of [...band].sort((a, b) => a.box.x - b.box.x)) {
    if (Math.abs(h.box.x - tagHead.box.x) < 0.012 && h !== tagHead) continue;
    if (cols.some((c) => Math.abs(c.x - h.box.x) < 0.006)) continue;
    const t = h.str.trim().toUpperCase();
    const key =
      h === tagHead
        ? "tag"
        : (COLS.find(([, re]) => re.test(t))?.[0] ?? "notes");
    cols.push({ key, x: h.box.x, end: h.box.x + h.box.w });
  }
  cols.sort((a, b) => a.x - b.x);
  const ti = cols.findIndex((c) => c.key === "tag");
  if (ti < 0 || cols.length < 3) return { rows: [], header: null };
  const headerBottom = Math.max(...band.map((b) => b.box.y + b.box.h));
  const tagLeft = Math.min(tagHead.box.x, cols[ti].x) - 0.012;
  const tagRight = cols[ti + 1]?.x ?? tagHead.box.x + tagHead.box.w;
  const tagItems = items
    .filter((i) => {
      const t = i.str.trim().toUpperCase();
      return (
        i.box.y > headerBottom &&
        i.box.x >= tagLeft &&
        i.box.x + i.box.w <= tagRight + 0.002 &&
        isScheduleTag(t) &&
        !isSheetNumber(t)
      );
    })
    .sort((a, b) => a.box.y - b.box.y);
  // The table ends at the first large vertical gap between tag rows.
  const tags: TextItem[] = [];
  for (const t of tagItems) {
    const prev = tags[tags.length - 1];
    if (prev && t.box.y - prev.box.y > 0.12) break;
    tags.push(t);
  }
  if (tags.length < 2) return { rows: [], header: null };
  const last = cols[cols.length - 1];
  const firstBand = items.filter(
    (i) =>
      i.box.y >= tags[0].box.y - 0.002 &&
      i.box.y < (tags[1]?.box.y ?? tags[0].box.y + 0.03) &&
      i.box.x >= last.x - 0.06 &&
      i.box.x <= last.x + 0.01,
  );
  const right = Math.min(
    Math.max(last.end, ...firstBand.map((i) => i.box.x + i.box.w)) + 0.004,
    neighbour - 0.003,
  );
  const header = cols.map(({ key, x }) => ({ key, x }));
  const hasDescription = cols.some((c) => c.key === "description");
  const rows: ScheduleRow[] = [];
  const seen = new Set<string>();
  tags.forEach((t, k) => {
    const y0 = t.box.y - t.box.h * 0.6;
    const y1 = tags[k + 1]
      ? tags[k + 1].box.y - tags[k + 1].box.h * 0.6
      : y0 + 0.06;
    const tag = t.str.trim().toUpperCase();
    const cells = items
      .filter(
        (i) =>
          i !== t &&
          i.box.y >= y0 &&
          i.box.y < y1 &&
          i.box.x >= tagRight - 0.006 &&
          i.box.x <= right,
      )
      .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    // A row whose type id is drawn as a graphic (e.g. exit signs) follows
    // after a vertical gap: it is NOT merged into this row.
    let lastY = t.box.y + t.box.h;
    const cut = cells.findIndex((c) => {
      if (c.box.y - lastY > 0.0055) return true;
      lastY = Math.max(lastY, c.box.y + c.box.h);
      return false;
    });
    if (cut >= 0) cells.length = cut;
    const row: ScheduleRow = {
      tag,
      description: "",
      manufacturer: null,
      model: null,
      mounting: null,
      voltage: null,
      wattage: null,
      notes: null,
      statedQty: null,
      box: union([t.box, ...cells.map((c) => c.box)]),
    };
    // Each cell goes to the column whose header centre is nearest to the
    // cell's centre (headers are centred, cells left-aligned).
    for (const c of cells) {
      const cx = c.box.x + c.box.w / 2;
      const others = cols.filter((col) => col.key !== "tag");
      const col = others.reduce((a, b) =>
        Math.abs((a.x + a.end) / 2 - cx) <= Math.abs((b.x + b.end) / 2 - cx)
          ? a
          : b,
      );
      const v = c.str.trim();
      if (!v) continue;
      if (col.key === "description")
        row.description = `${row.description} ${v}`.trim();
      else if (col.key !== "tag")
        row[col.key] = row[col.key] ? `${row[col.key]} ${v}` : v;
    }
    // Schedules without a DESCRIPTION column describe the type in REMARKS.
    if (!hasDescription && !row.description && row.notes) {
      row.description = row.notes;
      row.notes = null;
    }
    // Model numbers wrap over several lines without spaces.
    if (row.model) row.model = row.model.replace(/-\s+/g, "-");
    if (seen.has(tag)) return;
    seen.add(tag);
    rows.push(row);
  });
  return { rows, header };
}

/**
 * Fallback for schedules whose descriptions are drawn as graphics: the type
 * tags are the only text, stacked in one column. Takes the tallest column of
 * tag-like tokens (≥4, aligned within 0.6% of the page width); whatever text
 * sits on each tag's row to its right becomes the description.
 */
export function scheduleByTagColumn(items: TextItem[]): ScheduleRow[] {
  const tags = items.filter((i) => {
    const s = i.str.trim().toUpperCase();
    return /^[A-Z]{1,2}\d{1,2}[A-Z]{0,2}$/.test(s) && !isSheetNumber(s);
  });
  let best: TextItem[] = [];
  for (const a of tags) {
    const col = tags.filter((b) => Math.abs(b.box.x - a.box.x) < 0.006);
    if (col.length > best.length) best = col;
  }
  if (best.length < 4) return [];
  // Panel names (LG1, HG1…) also sit in columns; keep the column whose
  // families repeat (F1A, F1B, F2… share "F").
  best.sort((a, b) => a.box.y - b.box.y);
  const seen = new Set<string>();
  const rows: ScheduleRow[] = [];
  for (const t of best) {
    const tag = t.str.trim().toUpperCase();
    if (seen.has(tag)) continue;
    seen.add(tag);
    const rowText = items
      .filter(
        (i) =>
          i !== t &&
          i.box.x > t.box.x + t.box.w &&
          i.box.x < t.box.x + 0.45 &&
          Math.abs(center(i.box).y - center(t.box).y) < t.box.h * 0.6,
      )
      .sort((a, b) => a.box.x - b.box.x)
      .map((i) => i.str.trim())
      .filter(Boolean)
      .join(" ");
    rows.push({
      tag,
      description: rowText,
      manufacturer: null,
      model: null,
      mounting: null,
      voltage: null,
      wattage: null,
      notes: null,
      statedQty: null,
      box: t.box,
    });
  }
  return rows;
}

function appendCells(
  row: ScheduleRow,
  cells: TextItem[],
  header: { key: ColKey; x: number }[] | null,
) {
  for (const c of cells) {
    let key: ColKey = "description";
    if (header) {
      const cands = header.filter((h) => h.x <= c.box.x + 0.005);
      key = cands.length ? cands[cands.length - 1].key : "description";
      if (key === "tag") key = "description";
    }
    const t = c.str.trim();
    if (!t) continue;
    if (key === "description")
      row.description = `${row.description} ${t}`.trim();
    else row[key] = row[key] ? `${row[key]} ${t}` : t;
    if (row.box) row.box = union([row.box, c.box]);
  }
}

// ─── legend abbreviations, project facts, panel mentions ──────────────────

export function abbreviations(items: TextItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of toLines(items)) {
    const text = lineText(l).toUpperCase();
    const m =
      /^\(?(ERL|EXR|RL|ER|REL|EX|E)\)?\s*[-–=:.]?\s*(.*(EXIST|REMOV|RELOC|REMAIN|REINSTALL).*)$/.exec(
        text,
      );
    if (m && !out[m[1]]) out[m[1]] = m[2].trim();
  }
  return out;
}

export function projectFacts(items: TextItem[]): Record<string, string> {
  const facts: Record<string, string> = {};
  const lines = toLines(items).map(lineText);
  const take = (key: string, re: RegExp) => {
    if (facts[key]) return;
    for (let i = 0; i < lines.length; i++) {
      const m = re.exec(lines[i]);
      if (!m) continue;
      const v = (m[1] ?? "").trim() || (lines[i + 1] ?? "").trim();
      if (v && v.length < 120) {
        facts[key] = v;
        return;
      }
    }
  };
  take("owner", /^OWNER\s*:?\s*(.*)$/i);
  take("architect", /^ARCHITECT\s*:?\s*(.*)$/i);
  take("bidDate", /BID(?:S)? (?:DATE|DUE|OPENING)\s*:?\s*(.*)$/i);
  take(
    "projectId",
    /^(?:PROJECT|JOB|COMM\.?)\s*(?:NO\.?|NUMBER|#)\s*:?\s*(.*)$/i,
  );
  take("projectName", /^PROJECT(?: NAME)?\s*:\s*(.*)$/i);
  // Street address + "City, ST 12345" (same line or the line below).
  const CSZ =
    /([A-Z][A-Za-z .'-]{1,40}),\s*([A-Z]{2})\.?\s+(\d{5})(?:-\d{4})?\b/;
  const STREET =
    /\b\d{1,6}\s+[A-Za-z0-9 .'-]{2,60}\b(STREET|ST|AVENUE|AVE|ROAD|RD|DRIVE|DR|BOULEVARD|BLVD|LANE|LN|WAY|PARKWAY|PKWY|HIGHWAY|HWY|COURT|CT|PLACE|PL|CIRCLE|CIR)\b\.?/i;
  for (let i = 0; i < lines.length && !facts.city; i++) {
    const m = CSZ.exec(lines[i]);
    if (!m) continue;
    const street =
      STREET.exec(lines[i].slice(0, m.index))?.[0] ??
      STREET.exec(lines[i - 1] ?? "")?.[0] ??
      null;
    if (!street) continue;
    facts.address = street.trim();
    facts.city = m[1]
      .replace(
        /^.*\b(?:STREET|ST|AVENUE|AVE|ROAD|RD|DRIVE|DR|BLVD|LANE|LN|WAY)\.?\s+/i,
        "",
      )
      .trim();
    facts.state = m[2];
    facts.postalCode = m[3];
  }
  return facts;
}

/** The biggest line of text on a cover sheet — usually the project name. */
export function coverTitle(items: TextItem[]): string | null {
  const lines = toLines(items)
    .map((l) => ({
      text: lineText(l),
      size: Math.max(...l.map((i) => i.size)),
    }))
    .filter(
      (l) =>
        l.text.length >= 6 &&
        l.text.length <= 90 &&
        /[A-Za-z]{3}/.test(l.text) &&
        !isSheetNumber(l.text) &&
        !/^(BID SET|ISSUED|CONSTRUCTION DOCUMENTS|DRAWING INDEX|SHEET INDEX|VOL)/i.test(
          l.text,
        ),
    )
    .sort((a, b) => b.size - a.size);
  return lines[0]?.text ?? null;
}

export function panelMentions(
  items: TextItem[],
): { tag: string; qty: number | null; text: string }[] {
  const out: { tag: string; qty: number | null; text: string }[] = [];
  for (const l of toLines(items)) {
    const text = lineText(l).toUpperCase();
    if (!/LIGHT|LTG|FIXT/.test(text)) continue;
    const re =
      /\b([A-Z]{1,2}\d{1,2}[A-Z]{0,3})\b\s*(?:\(\s*(\d{1,3})\s*\)|[-x×]\s*(\d{1,3})\b)?/g;
    let m: RegExpExecArray | null = re.exec(text);
    while (m) {
      if (!isSheetNumber(m[1]))
        out.push({
          tag: m[1],
          qty: m[2] || m[3] ? Number(m[2] ?? m[3]) : null,
          text: text.slice(0, 160),
        });
      m = re.exec(text);
    }
  }
  return out;
}

// ─── building & issue table (title block) ─────────────────────────────────

const NOT_BUILDING =
  /^(SHEET|SIZE|DRAWING|DWG|NO|SCALE|DATE|DRAWN|BY|FILE|AS|NOTED|NTS|KEY|PLAN|TITLE|ISSUED|TO|BID|REV|FOR|AND|THE|OF|NEW|WORK|EX|OR|SEE|LEVEL|FLOOR|ROOF)$/;

/**
 * Building code printed in the DRAWING NO. cell next to the sheet number
 * ("AMS" above "E101"). Only tokens inside that cell count — the shared
 * project-title block naming every building is ignored.
 */
export function findBuilding(items: TextItem[], sheetBox: Box): string | null {
  const c = center(sheetBox);
  const near = items.filter((i) => {
    const t = cleanSheetToken(i.str).toUpperCase();
    if (!/^[A-Z]{2,6}$/.test(t) || NOT_BUILDING.test(t)) return false;
    const ic = center(i.box);
    return (
      Math.abs(ic.x - c.x) < Math.max(0.03, sheetBox.w) &&
      ic.y < c.y &&
      c.y - ic.y < sheetBox.h * 3 + 0.01
    );
  });
  near.sort((a, b) => center(b.box).y - center(a.box).y);
  return near[0] ? cleanSheetToken(near[0].str).toUpperCase() : null;
}

/** Issue-table lines in the title strip ("10-06-2025 BID ADDENDUM"). */
export function titleBlockText(items: TextItem[], sheetBox: Box): string {
  const strip = items.filter(
    (i) => Math.abs(center(i.box).x - center(sheetBox).x) < 0.15,
  );
  const rows = new Map<number, TextItem[]>();
  for (const i of strip) {
    const k = Math.round(center(i.box).y * 400);
    rows.set(k, [...(rows.get(k) ?? []), i]);
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, r]) =>
      r
        .sort((a, b) => a.box.x - b.box.x)
        .map((i) => i.str.trim())
        .join(" "),
    )
    .join("\n");
}

// ─── whole page ────────────────────────────────────────────────────────────

const MARK_PHRASE = /MATCH\s*LINE|ENLARGED|SEE\s+DETAIL|SEE\s+SHEET/;

export function analyzePage(input: {
  fileSha: string;
  fileName: string;
  fileKind: PackageFileKind;
  addendumNo: number | null;
  page: number;
  items: TextItem[];
  /** Linework per coverage cell (row-major, grid × grid), when measured. */
  graphics?: number[] | null;
  geometry?: PageRecord["geometry"];
}): PageRecord {
  const items = input.items.filter((i) => i.str.trim());
  const hasText = items.length >= 5;
  const sn = hasText ? findSheetNumber(items) : null;
  const title = sn ? findTitle(items, sn.box) : null;
  const schedule = sn && /^E/.test(sn.sheet) ? parseSchedule(items) : null;
  const hasTable = !!schedule && schedule.rows.length >= 3;
  const kind = sheetKind(sn?.sheet ?? null, title, hasTable);
  const counting = [
    "lighting_plan",
    "removal_plan",
    "enlarged_plan",
    "fixture_schedule",
    "legend",
  ].includes(kind);
  const tokens: { str: string; box: Box }[] = [];
  const markers: { str: string; box: Box }[] = [];
  if (counting) {
    for (const it of items) {
      const toks = tokensOf(it);
      for (const t of toks) {
        if (MARKER_RE.test(t.str)) {
          tokens.push({
            str: MARKER_RE.exec(t.str)?.[1] ?? t.str,
            box: t.box,
          });
          continue;
        }
        // Tags inside sentences are note text, not drawn fixtures.
        if (toks.length > 4) continue;
        if (TAG_RE.test(t.str) && !isSheetNumber(t.str)) tokens.push(t);
      }
      if (MARK_PHRASE.test(it.str.toUpperCase()))
        markers.push({ str: it.str.trim().slice(0, 80), box: it.box });
    }
  }
  return {
    version: PAGE_ANALYSIS_VERSION,
    fileSha: input.fileSha,
    fileName: input.fileName,
    fileKind: input.fileKind,
    addendumNo: input.addendumNo,
    page: input.page,
    hasText,
    sheet: sn?.sheet ?? null,
    building: sn ? findBuilding(items, sn.box) : null,
    titleBlock: sn ? titleBlockText(items, sn.box).slice(0, 4000) : null,
    title,
    kind,
    indexSource: sn ? "text" : "none",
    tokens,
    excludedRegions: sn ? excludedRegions(items, sn.box) : [],
    markers,
    schedule: hasTable ? (schedule?.rows ?? null) : null,
    scheduleSource: hasTable ? "text" : undefined,
    abbreviations: kind === "legend" ? abbreviations(items) : {},
    facts:
      input.page <= 2 || kind === "legend"
        ? {
            ...projectFacts(items),
            ...(input.page === 1 && input.fileKind === "drawings" && !sn
              ? { coverTitle: coverTitle(items) ?? "" }
              : {}),
          }
        : {},
    panelMentions:
      kind === "panel_schedule" || kind === "fixture_schedule"
        ? panelMentions(items)
        : [],
    vision: null,
    visionError: null,
    geometry: input.geometry ?? null,
    scales: sn ? viewScales(items) : [],
    coverage:
      kind === "lighting_plan" ||
      kind === "removal_plan" ||
      kind === "enlarged_plan"
        ? coverageOf(
            items,
            counting ? excludedRegions(items, sn?.box ?? null) : [],
            input.graphics ?? null,
            !hasText,
          )
        : null,
  };
}

export const COVERAGE_GRID = 6;

function coverageOf(
  items: TextItem[],
  excluded: { box: Box }[],
  graphics: number[] | null,
  scanned: boolean,
): PageRecord["coverage"] {
  const n = COVERAGE_GRID;
  const cov = regionCoverage({
    items,
    excluded: excluded.map((e) => e.box),
    grid: n,
    graphicsAt: graphics
      ? (cell) =>
          graphics[Math.round(cell.y * n) * n + Math.round(cell.x * n)] ?? 0
      : undefined,
    scanned,
  });
  const code = {
    text: "t",
    graphic_only: "g",
    empty: "e",
    excluded: "x",
  } as const;
  return {
    grid: n,
    cells: cov.cells.map((c) => code[c.state]).join(""),
    graphicOnly: cov.graphicOnly,
    visionNeeded: cov.visionNeeded,
    reasons: cov.reasons,
  };
}
