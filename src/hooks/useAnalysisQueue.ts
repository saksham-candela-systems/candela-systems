/**
 * src/hooks/useAnalysisQueue.ts
 *
 * Watching, and driving, the document-analysis queue.
 *
 * Two separate jobs, deliberately kept apart:
 *
 *  • `useAnalysisJobs` — what a *panel* needs: the state of the documents in
 *    front of the user, polled while anything is moving and left alone when
 *    nothing is.
 *  • `useAnalysisQueueRunner` — the *worker*, mounted exactly once in the app
 *    shell. There is no background process on this stack (see
 *    `analysisJobService.ts`), so the queue is drained by whoever has the app
 *    open.
 *
 * Polling rather than a live socket was a deliberate choice: the state already
 * lives in the database, so a poll is stateless, survives a refresh, reconnects
 * for free after a laptop wakes up, and needs no extra moving part. The cost is
 * a second or two of latency on a job that takes forty.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isActiveStatus, isEmptyAnalysisResult } from "@/lib/analysisSteps";
import {
  countPendingAnalysisJobs,
  listAnalysisJobs,
  runNextAnalysisJob,
  type AnalysisJobView,
  type AnalysisQueueScope,
} from "@/services/db/analysisJobService";
import { useCapabilities } from "@/hooks/useCapabilities";
import { useDocumentSettings } from "@/hooks/useDocumentSettings";

export const ANALYSIS_JOBS_KEY = ["analysis-jobs"] as const;

/** Fast enough to feel live, slow enough not to hammer the database. */
const ACTIVE_POLL_MS = 1500;
/** How often a runner checks whether there is anything to pick up. */
const RUNNER_POLL_MS = 4000;

export function analysisJobsKey(scope: AnalysisQueueScope) {
  return [
    ...ANALYSIS_JOBS_KEY,
    scope.projectId ?? null,
    [...(scope.s3Keys ?? [])].sort().join("|"),
  ];
}

/**
 * The jobs for one set of documents.
 *
 * Polls only while something is actually queued or running — a finished list
 * shouldn't cost a request every second and a half for as long as the tab is
 * open.
 */
export function useAnalysisJobs(scope: AnalysisQueueScope) {
  const { data: caps } = useCapabilities();
  const keys = useMemo(
    () => [...(scope.s3Keys ?? [])].filter(Boolean).sort(),
    [scope.s3Keys],
  );
  const hasScope = typeof scope.projectId === "number" || keys.length > 0;

  const query = useQuery({
    queryKey: analysisJobsKey({ projectId: scope.projectId, s3Keys: keys }),
    queryFn: () =>
      listAnalysisJobs({
        data: { projectId: scope.projectId ?? null, s3Keys: keys },
      }),
    enabled: caps?.databaseEnabled === true && hasScope,
    // This tracks something actively changing, so the app-wide 5-minute
    // staleTime in router.tsx is exactly wrong for it.
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const rows = q.state.data as AnalysisJobView[] | undefined;
      return rows?.some((j) => isActiveStatus(j.status))
        ? ACTIVE_POLL_MS
        : false;
    },
  });

  const jobs = query.data ?? [];
  return {
    ...query,
    jobs,
    activeCount: jobs.filter((j) => isActiveStatus(j.status)).length,
    /** Finished, found something usable, and nobody has looked yet. */
    readyForReview: jobs.filter(
      (j) =>
        j.status === "succeeded" &&
        !j.reviewedAt &&
        !isEmptyAnalysisResult(j.result),
    ),
    byKey: useMemo(() => {
      const map = new Map<string, AnalysisJobView>();
      // Newest first from the server, so the first occurrence wins.
      for (const j of jobs) if (!map.has(j.s3Key)) map.set(j.s3Key, j);
      return map;
    }, [jobs]),
  };
}

/**
 * Drains the queue while this tab is open.
 *
 * Mount once, in the app shell. Guarded three ways:
 *  • a ref stops this tab overlapping its own runs;
 *  • the claim itself is atomic, so other tabs can't take the same job;
 *  • it stops as soon as the server says there is nothing queued, rather than
 *    looping on an empty queue.
 */
export function useAnalysisQueueRunner() {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();
  // No point polling for work the workspace has switched off. The server
  // refuses to run anything either way; this just avoids the requests.
  const { aiEnabled } = useDocumentSettings();
  const busy = useRef(false);
  const stopped = useRef(false);

  const drain = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      // Bounded so a job that somehow re-queues itself can't spin forever.
      for (let i = 0; i < 25; i++) {
        if (stopped.current) break;
        const outcome = await runNextAnalysisJob({ data: {} });
        // Refresh every panel after each job, whatever its scope.
        qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
        if (!outcome.ran) break;
      }
    } catch {
      // A failed drain is not worth a toast — the panel already shows each
      // job's own state, and the next tick will try again.
    } finally {
      busy.current = false;
    }
  }, [qc]);

  useEffect(() => {
    if (caps?.databaseEnabled !== true || !aiEnabled) return;
    stopped.current = false;
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      // Don't burn requests (or someone's AI budget) in a background tab.
      if (
        typeof document !== "undefined" &&
        !document.hidden &&
        !busy.current
      ) {
        try {
          const pending = await countPendingAnalysisJobs();
          if (pending.queued > 0) await drain();
          else if (pending.running > 0) {
            // Something is in flight somewhere — keep the panels fresh even
            // though this tab isn't the one doing the work.
            qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
          }
        } catch {
          /* offline or mid-deploy — the next tick retries */
        }
      }
      timer = setTimeout(tick, RUNNER_POLL_MS);
    };

    timer = setTimeout(tick, 500);
    return () => {
      stopped.current = true;
      clearTimeout(timer);
    };
  }, [caps?.databaseEnabled, aiEnabled, drain, qc]);
}
