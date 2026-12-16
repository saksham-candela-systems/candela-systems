/**
 * Drawing takeoff — how far a run got, and what to call it. Pure; used by the
 * pipeline to decide the final status and by the page to describe progress,
 * so the two can't disagree.
 *
 * A stage is one of: done (read successfully), skipped (not applicable — e.g.
 * no legend on the page, not a plan in scope), failed (attempted and gave up),
 * blocked (never attempted because an earlier stage on that page failed, or a
 * configuration error stopped the run) or pending. Only "done" and "skipped"
 * are finished work; failed and blocked are NOT.
 */

export type StageStatus = "pending" | "done" | "failed" | "skipped" | "blocked";

export type SheetStages = {
  indexStatus: string;
  legendStatus: string;
  planStatus: string;
  kind?: string | null;
  error?: string | null;
};

export type StageCounts = {
  total: number;
  done: number;
  skipped: number;
  failed: number;
  blocked: number;
  pending: number;
  /** done + skipped — work that is genuinely finished. */
  finished: number;
  pct: number;
};

export function stageCounts(
  sheets: SheetStages[],
  configurationBlocked = false,
): StageCounts {
  const c = {
    total: 0,
    done: 0,
    skipped: 0,
    failed: 0,
    blocked: 0,
    pending: 0,
  };
  for (const s of sheets) {
    for (const st of [s.indexStatus, s.legendStatus, s.planStatus]) {
      c.total++;
      if (st === "done") c.done++;
      else if (st === "skipped") c.skipped++;
      else if (st === "failed") c.failed++;
      else if (st === "blocked") c.blocked++;
      else if (configurationBlocked) c.blocked++;
      else c.pending++;
    }
  }
  const finished = c.done + c.skipped;
  return {
    ...c,
    finished,
    pct: c.total ? Math.round((finished / c.total) * 100) : 0,
  };
}

export type RunOutcome = {
  status: "ready" | "partial" | "failed";
  /** Whether rows should be built from the checkpoints at all. */
  build: boolean;
  reason: string | null;
  indexed: number;
  plansRead: number;
  plansWanted: number;
  failedSheets: number;
};

/**
 * Decide the final status of a run whose stages have all settled.
 * - failed: nothing was analysed, or plans in scope existed and none was read
 *   — there are no drawing quantities, so it is not an estimate;
 * - partial: some genuinely usable results AND some failed/blocked work;
 * - ready: everything settled cleanly. A set that was indexed and simply has
 *   no plan in scope is ready with no rows — analysed, nothing applicable —
 *   which is different from never analysed.
 */
export function decideRunOutcome(sheets: SheetStages[]): RunOutcome {
  const indexed = sheets.filter((s) => s.indexStatus === "done").length;
  const plansRead = sheets.filter((s) => s.planStatus === "done").length;
  const plansWanted = sheets.filter(
    (s) => s.indexStatus === "done" && s.planStatus !== "skipped",
  ).length;
  const failedSheets = sheets.filter((s) =>
    [s.indexStatus, s.legendStatus, s.planStatus].some(
      (x) => x === "failed" || x === "blocked",
    ),
  ).length;
  const base = { indexed, plansRead, plansWanted, failedSheets };
  if (sheets.length === 0)
    return {
      status: "failed",
      build: false,
      reason: "No drawing pages were registered.",
      ...base,
    };
  if (indexed === 0)
    return {
      status: "failed",
      build: false,
      reason:
        "No drawing page could be analysed, so no quantities were extracted.",
      ...base,
    };
  if (plansWanted > 0 && plansRead === 0)
    return {
      status: "failed",
      build: false,
      reason:
        "None of the plan sheets could be read, so no drawing quantities were extracted.",
      ...base,
    };
  if (failedSheets > 0)
    return sheets.some(
      (s) => s.legendStatus === "done" || s.planStatus === "done",
    )
      ? { status: "partial", build: true, reason: null, ...base }
      : {
          status: "failed",
          build: false,
          reason:
            "The inventory was read, but no applicable drawing analysis succeeded. No quantities were extracted.",
          ...base,
        };
  return { status: "ready", build: true, reason: null, ...base };
}
