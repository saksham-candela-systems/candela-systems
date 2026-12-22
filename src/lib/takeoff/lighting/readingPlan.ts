/**
 * Shared, explainable reading-plan decisions (pure).
 *
 * One place decides which drawing series belong to the selected systems,
 * normalises building-prefixed sheet ids ("AMS-E202" → series E, building
 * AMS) and decides how an unidentified scanned page is identified. The same
 * decisions feed indexing, fixture, device and equipment readers and the
 * priced / unpriced results, so a page is never in scope for one reader and
 * silently out of scope for another.
 */

/** Drawing series whose sheets carry selected-system content by definition. */
export const SERIES_SYSTEMS: Record<string, string[]> = {
  E: ["electrical"],
  ED: ["electrical"],
  EP: ["electrical"],
  EL: ["electrical"],
  ES: ["electrical"],
  FA: ["fire_alarm"],
  T: ["communications"],
  TD: ["communications"],
  TY: ["communications"],
  TS: ["security"],
  SEC: ["security"],
  AV: ["av"],
  TL: ["theatrical"],
  TR: ["rigging"],
};

export type SheetId = {
  /** Building prefix written before the discipline ("AMS", "CRES"). */
  building: string | null;
  /** Sheet id without the building prefix ("E202"). */
  sheet: string;
  /** Discipline series letters ("E", "FA", "A"). */
  series: string;
};

/**
 * Splits a building prefix off a sheet id before any discipline check:
 * "AMS-E202", "CRES E201", "SHS1-E101" → series E. A bare "FA-101" or
 * "E-101" keeps its own series.
 */
export function normalizeSheetId(raw: string | null | undefined): SheetId {
  if (!raw) return { building: null, sheet: "", series: "" };
  let s = raw.toUpperCase().trim();
  let building: string | null = null;
  const shs = /^SHS\d-?/.exec(s);
  if (shs) s = s.slice(shs[0].length);
  const pre = /^([A-Z]{2,6})[-\s_]+(?=[A-Z]{1,3}[-.]?(?:\d|SEC|SV|TEL))/.exec(
    s,
  );
  if (pre) {
    building = pre[1];
    s = s.slice(pre[0].length);
  }
  return { building, sheet: s, series: /^[A-Z]+/.exec(s)?.[0] ?? "" };
}

/** Systems a series belongs to ([] = not a selected-system discipline). */
export function seriesSystems(series: string): string[] {
  return SERIES_SYSTEMS[series] ?? [];
}

/** True / false when the sheet id decides scope; null when it cannot. */
export function sheetInScope(
  sheet: string | null | undefined,
  selected: string[],
): boolean | null {
  const { series } = normalizeSheetId(sheet);
  if (!series) return null;
  const sys = seriesSystems(series);
  if (!sys.length) return false;
  return sys.some((x) => selected.includes(x));
}

export type TitleOcrStatus = "ok" | "no_sheet" | "failed" | "unavailable";

export type ScanIndexDecision = {
  decision: "ai_index" | "review";
  reason: string;
};

/** Bounded AI identification of unidentified scans per takeoff. */
export const MAX_SCAN_INDEX_TASKS = 12;

function ocrNote(ocr?: { status?: TitleOcrStatus; error?: string | null }) {
  if (!ocr?.status) return "title-block OCR not attempted";
  if (ocr.status === "unavailable")
    return "title-block OCR unavailable on this server (tesseract/pdftoppm missing)";
  if (ocr.status === "failed")
    return `title-block OCR failed${ocr.error ? ` (${ocr.error.slice(0, 80)})` : ""}`;
  if (ocr.status === "no_sheet") return "title-block OCR read no sheet number";
  return "title-block OCR identified the sheet";
}

/**
 * How an unidentified scanned page is identified. Neighbouring sheet ids are
 * HINTS (never proof of scope): a hint of selected scope, or no hint at all,
 * allows a bounded AI identification; otherwise — or past the bound — the
 * page stays visible as unresolved review. Never a full-document sweep.
 */
export function scanIndexDecision(input: {
  ocr?: { status?: TitleOcrStatus; error?: string | null } | null;
  neighbors: { sheet: string | null; page: number }[];
  selected: string[];
  /** AI index tasks already used or planned in this takeoff. */
  queued: number;
  cap?: number;
}): ScanIndexDecision {
  const cap = input.cap ?? MAX_SCAN_INDEX_TASKS;
  const why = ocrNote(input.ocr ?? undefined);
  const near = input.neighbors.filter((n) => n.sheet);
  const desc = near.map((n) => `${n.sheet} (p.${n.page})`).join(" and ");
  const hint = near.some((n) => sheetInScope(n.sheet, input.selected));
  if (near.length && !hint)
    return {
      decision: "review",
      reason: `Unidentified scan (${why}); it lies between ${desc}, outside the selected systems — a hint only, so it is kept for review, not counted as zero. Open the page to confirm.`,
    };
  if (input.queued >= cap)
    return {
      decision: "review",
      reason: `Unidentified scan (${why}); the bounded AI identification (${cap} pages) is used up — kept for review, not counted as zero.`,
    };
  return {
    decision: "ai_index",
    reason: near.length
      ? `Unidentified scan (${why}); neighbouring ${desc} suggest selected scope — identified by one AI index read.`
      : `Unidentified scan (${why}); no identified neighbour — identified by one AI index read (bounded to ${cap} pages).`,
  };
}

// ─── reading-plan manifest ────────────────────────────────────────────────

export type ReadingTask = {
  fileSha: string;
  page: number;
  sheet: string | null;
  reader: "index" | "fixtures" | "devices" | "equipment";
  systems: string[];
  /**
   * ai = provider request planned; native = answered from the text layer;
   * cached = completed reading reused; review = unresolved, shown to the
   * estimator; skip = outside the selected scope (with the reason).
   */
  decision: "ai" | "native" | "cached" | "review" | "skip";
  reason: string;
  /** Region of the page the task covers (e.g. "band 2/3"), null = whole page. */
  region?: string | null;
};

export type ReadingManifestSummary = {
  total: number;
  byDecision: Record<ReadingTask["decision"], number>;
  byReader: Record<string, Record<string, number>>;
  /** First tasks (AI and review first) with their reasons. */
  tasks: ReadingTask[];
};

const ORDER: ReadingTask["decision"][] = [
  "ai",
  "review",
  "native",
  "cached",
  "skip",
];

export function summarizeManifest(
  tasks: ReadingTask[],
  limit = 60,
): ReadingManifestSummary {
  const byDecision = { ai: 0, native: 0, cached: 0, review: 0, skip: 0 };
  const byReader: Record<string, Record<string, number>> = {};
  for (const t of tasks) {
    byDecision[t.decision]++;
    byReader[t.reader] ??= {};
    byReader[t.reader][t.decision] = (byReader[t.reader][t.decision] ?? 0) + 1;
  }
  return {
    total: tasks.length,
    byDecision,
    byReader,
    tasks: [...tasks]
      .sort(
        (a, b) =>
          ORDER.indexOf(a.decision) - ORDER.indexOf(b.decision) ||
          a.page - b.page,
      )
      .slice(0, limit),
  };
}
