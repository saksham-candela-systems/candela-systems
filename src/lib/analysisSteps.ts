/**
 * src/lib/analysisSteps.ts
 *
 * What "reading a document" actually consists of, in one place.
 *
 * The worker writes a step key as it moves through a job; the panel turns that
 * key into wording. Keeping the wording here — rather than in either — means
 * the progress bar can never claim a phase the worker doesn't have, and a new
 * phase can't be added without giving it something to say.
 *
 * Every phase carries a `why`. The point of this feature is that someone
 * watching a 40-second AI call can see not just *that* something is happening
 * but *why it takes that long and what it is doing* — so "why" is part of the
 * model, not an afterthought in a tooltip.
 *
 * Pure: no React, no DB. Safe on both sides.
 */

export type AnalysisStepKey =
  | "queued"
  | "fetching"
  | "reading"
  | "analysing"
  | "translating"
  | "done"
  | "failed";

export type AnalysisStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export type AnalysisStepDefinition = {
  key: AnalysisStepKey;
  /** Present tense, shown while the phase is active. */
  label: string;
  /** Past tense, shown once it's behind us. */
  done: string;
  /** Why this phase exists — the honest explanation, not marketing. */
  why: string;
  /** Progress to report on entering this phase. */
  progress: number;
};

/**
 * Progress numbers are deliberately uneven. "Analysing" is one long AI call
 * that can take most of a minute, so it owns the widest span; pretending it
 * advances smoothly would be a lie, and the panel shows elapsed time beside it
 * for that reason.
 */
export const ANALYSIS_STEPS: AnalysisStepDefinition[] = [
  {
    key: "queued",
    label: "Waiting to start",
    done: "Queued",
    why: "Documents are read one at a time. Sending several at once shares one rate limit and tends to fail rather than finish faster.",
    progress: 0,
  },
  {
    key: "fetching",
    label: "Fetching the file",
    done: "File fetched",
    why: "The document lives in secure storage, not in your browser, so it has to be pulled back before anything can read it.",
    progress: 10,
  },
  {
    key: "reading",
    label: "Reading the document",
    done: "Document read",
    why: "A spreadsheet becomes rows of text, an Outlook email becomes its subject and body, and a photo or PDF is prepared for the AI to look at directly.",
    progress: 25,
  },
  {
    key: "analysing",
    label: "Pulling out the fixture schedule",
    done: "Fixture schedule extracted",
    why: "This is the slow part: the AI reads the whole document and works out which lines are fixtures, what the quantities are, and what is a separate cost like a lift or a dumpster. A large workbook can take up to a minute.",
    progress: 45,
  },
  {
    key: "translating",
    label: "Converting to costing-sheet rows",
    done: "Converted to sheet rows",
    why: "Documents quote labour in dollars; the costing sheet works in minutes per fixture at this project's own rate. This converts one to the other so the figures line up with the rest of the job.",
    progress: 85,
  },
  {
    key: "done",
    label: "Ready to review",
    done: "Ready to review",
    why: "Nothing has been added to the quote. The extracted lines are held here until you look at them and accept them.",
    progress: 100,
  },
  {
    key: "failed",
    label: "Couldn't read this document",
    done: "Couldn't read this document",
    why: "The reason is shown above. Nothing was added to the quote, and you can try again or type the lines in by hand.",
    progress: 100,
  },
];

const BY_KEY = new Map(ANALYSIS_STEPS.map((s) => [s.key, s]));

export function analysisStep(key: string): AnalysisStepDefinition {
  return BY_KEY.get(key as AnalysisStepKey) ?? ANALYSIS_STEPS[0];
}

/** One entry of a job's timeline, as stored on the row. */
export type AnalysisStepEntry = {
  key: AnalysisStepKey;
  /** ISO timestamp of when the phase was entered. */
  at: string;
  /** Anything specific worth recording, e.g. "12 sheets, 1,704 rows". */
  detail?: string;
};

/** Never throws — a malformed timeline must not break the panel. */
export function parseAnalysisSteps(
  raw: string | null | undefined,
): AnalysisStepEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is AnalysisStepEntry =>
        !!e && typeof e === "object" && typeof e.key === "string",
    );
  } catch {
    return [];
  }
}

export const ACTIVE_STATUSES: AnalysisStatus[] = ["queued", "running"];

export function isActiveStatus(status: string): boolean {
  return ACTIVE_STATUSES.includes(status as AnalysisStatus);
}

/**
 * How long a job may go without a heartbeat before another tab may take it
 * over.
 *
 * Comfortably longer than the slowest real read seen (~60s for a 12-sheet
 * workbook) so a genuinely-working job is never stolen mid-flight, but short
 * enough that a closed laptop doesn't leave a document stuck all afternoon.
 */
export const STALE_JOB_MS = 3 * 60 * 1000;

/**
 * How long a failed job waits before it is retried automatically.
 *
 * The most likely reason a read fails transiently is a shared AI rate limit,
 * and retrying that instantly makes it worse rather than better. A job the
 * user retries by hand skips this — that's a deliberate decision, not an
 * automatic one.
 */
export const RETRY_BACKOFF_MS = 15 * 1000;

type ResultShape = {
  lines?: unknown[];
  costs?: unknown[];
  questions?: unknown[];
};

/**
 * A read that worked but found nothing to price.
 *
 * This is a real and common outcome — a job-tracking log, a signed contract, a
 * photo of the wrong page — and it is NOT the same as "ready to review".
 * Calling it that, with "0 fixture lines" underneath, invites someone to open
 * a dialog that has nothing in it and wonder what they did wrong.
 */
export function isEmptyAnalysisResult(
  result: ResultShape | null | undefined,
): boolean {
  if (!result) return true;
  return (result.lines?.length ?? 0) === 0 && (result.costs?.length ?? 0) === 0;
}

/** Human summary of what a finished job found. */
export function describeAnalysisResult(result: ResultShape): string {
  if (isEmptyAnalysisResult(result)) return "Nothing to price in this document";
  const lines = result.lines?.length ?? 0;
  const costs = result.costs?.length ?? 0;
  const questions = result.questions?.length ?? 0;
  const parts: string[] = [];
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (lines) parts.push(plural(lines, "fixture line"));
  if (costs) parts.push(plural(costs, "other cost"));
  if (questions) parts.push(plural(questions, "question"));
  return parts.join(" · ");
}
