/**
 * Drawing takeoff — React Query hooks and the processing driver.
 *
 * Processing is browser-driven: while the takeoff page is open, `useTakeoffDriver`
 * asks the server to do one checkpointed unit of work at a time. Closing the
 * page PAUSES the run; reopening it resumes from the last checkpoint. The UI
 * says so — it never claims the work continues in the background.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { stageCounts } from "@/lib/takeoff/runOutcome";
import {
  advanceTakeoffRun,
  getTakeoffWorkspace,
  listTakeoffRuns,
} from "@/services/db/takeoffService";

export type TakeoffWorkspace = Awaited<ReturnType<typeof getTakeoffWorkspace>>;
export type TakeoffRowData = TakeoffWorkspace["rows"][number];
export type TakeoffSheetData = TakeoffWorkspace["sheets"][number];

export const takeoffRunsKey = (projectId: number) =>
  ["takeoff-runs", projectId] as const;
export const takeoffWorkspaceKey = (projectId: number, runId: number) =>
  ["takeoff-workspace", projectId, runId] as const;

export const PROCESSING_STATUSES = [
  "queued",
  "indexing",
  "reading_legends",
  "analysing_plans",
  "building",
  "checking",
];

export const RUN_STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  indexing: "Indexing sheets",
  reading_legends: "Reading legends",
  analysing_plans: "Analysing plans",
  building: "Building quantities",
  checking: "Checking results",
  ready: "Ready for review",
  partial: "Partially completed",
  failed: "Failed",
  blocked: "AI configuration blocked",
  cancelled: "Cancelled",
};

export function useTakeoffRuns(projectId: number) {
  return useQuery({
    queryKey: takeoffRunsKey(projectId),
    queryFn: () => listTakeoffRuns({ data: projectId }),
    staleTime: 0,
  });
}

export function useTakeoffWorkspace(
  projectId: number,
  runId: number | undefined,
) {
  return useQuery({
    queryKey: takeoffWorkspaceKey(projectId, runId ?? 0),
    queryFn: () =>
      getTakeoffWorkspace({ data: { projectId, runId: runId as number } }),
    enabled: runId !== undefined,
    staleTime: 0,
    refetchOnMount: "always",
  });
}

/** Units of work done vs total — counts finished stage steps, not time. */
export function sheetProgress(
  sheets: TakeoffSheetData[],
  configurationBlocked = false,
) {
  return stageCounts(sheets, configurationBlocked);
}

export function useTakeoffDriver(
  projectId: number,
  runId: number | undefined,
  status: string | undefined,
) {
  const qc = useQueryClient();
  const [log, setLog] = useState<{ id: number; at: Date; text: string }[]>([]);
  const seq = useRef(0);
  const [paused, setPaused] = useState(false);
  const active = useRef(false);
  const processing =
    status !== undefined && PROCESSING_STATUSES.includes(status);

  useEffect(() => {
    if (!runId || !processing || paused) return;
    let cancelled = false;
    active.current = true;
    (async () => {
      while (!cancelled) {
        try {
          const r = await advanceTakeoffRun({ data: { projectId, runId } });
          if (cancelled) break;
          setLog((l) =>
            [{ id: ++seq.current, at: new Date(), text: r.did }, ...l].slice(
              0,
              60,
            ),
          );
          // Refresh the screen in the background; the next step doesn't need it.
          const refresh = qc.invalidateQueries({
            queryKey: takeoffWorkspaceKey(projectId, runId),
          });
          if (r.done) {
            await refresh;
            await qc.invalidateQueries({ queryKey: takeoffRunsKey(projectId) });
            break;
          }
          if (r.busy) await new Promise((res) => setTimeout(res, 5000));
          else if (r.waitMs)
            await new Promise((res) => setTimeout(res, r.waitMs));
        } catch (err) {
          setLog((l) => [
            {
              id: ++seq.current,
              at: new Date(),
              text: err instanceof Error ? err.message : String(err),
            },
            ...l,
          ]);
          await new Promise((res) => setTimeout(res, 4000));
          await qc.invalidateQueries({
            queryKey: takeoffWorkspaceKey(projectId, runId),
          });
          break;
        }
      }
      active.current = false;
    })();
    return () => {
      cancelled = true;
    };
  }, [runId, processing, paused, projectId, qc]);

  return { log, paused, setPaused, processing };
}

export function useInvalidateTakeoff(
  projectId: number,
  runId: number | undefined,
) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({
        queryKey: takeoffWorkspaceKey(projectId, runId ?? 0),
      }),
      qc.invalidateQueries({ queryKey: takeoffRunsKey(projectId) }),
    ]);
}
