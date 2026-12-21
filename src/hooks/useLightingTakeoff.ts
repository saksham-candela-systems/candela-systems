import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  advanceLightingTakeoffFn,
  getLightingTakeoff,
  type LightingJobState,
  listLightingTakeoffs,
} from "@/services/db/lightingTakeoffService";

export const lightingTakeoffsKey = (projectId: number) =>
  ["lighting-takeoffs", projectId] as const;
export const lightingTakeoffKey = (projectId: number, id: number) =>
  ["lighting-takeoff", projectId, id] as const;

export const LIGHTING_PROCESSING = [
  "extracting",
  "vision",
  "trades",
  "building",
];

export const LIGHTING_STATUS_LABEL: Record<string, string> = {
  uploading: "Uploading",
  extracting: "Reading files",
  vision: "Picture reading",
  trades: "Reading trade sheets",
  building: "Building estimate",
  ready: "Ready",
  failed: "Failed",
  stopped: "Stopped",
};

export function useLightingTakeoffs(projectId: number) {
  return useQuery({
    queryKey: lightingTakeoffsKey(projectId),
    queryFn: () => listLightingTakeoffs({ data: projectId }),
  });
}

export function useLightingTakeoff(projectId: number, id: number) {
  return useQuery({
    queryKey: lightingTakeoffKey(projectId, id),
    queryFn: () => getLightingTakeoff({ data: { projectId, takeoffId: id } }),
  });
}

/** Polls background progress while the server processes the takeoff. */
export function useLightingDriver(
  projectId: number,
  id: number,
  status: string | undefined,
) {
  const qc = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<LightingJobState | null>(null);
  const [stalled, setStalled] = useState(false);
  // The previous loop, so a remount waits for it instead of stalling or
  // sending overlapping requests.
  const previous = useRef<Promise<void>>(Promise.resolve());

  const processing = !!status && LIGHTING_PROCESSING.includes(status);
  useEffect(() => {
    if (!processing) return;
    let cancelled = false;
    const prior = previous.current;
    previous.current = (async () => {
      await prior;
      if (cancelled) return;
      try {
        // The server's background worker does the processing; this loop only
        // reports progress, so closing the tab does not stop the takeoff.
        // Ends on every terminal outcome (ready, partial draft, stopped).
        for (let i = 0; i < 5000 && !cancelled; i++) {
          const r = await advanceLightingTakeoffFn({
            data: { projectId, takeoffId: id },
          });
          setMessage(r.message);
          setJob(r.job);
          setStalled(r.stalled);
          void qc.invalidateQueries({
            queryKey: lightingTakeoffKey(projectId, id),
          });
          if (r.done) break;
          await new Promise((res) => setTimeout(res, 3000));
        }
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Processing stopped.");
      } finally {
        qc.invalidateQueries({ queryKey: lightingTakeoffKey(projectId, id) });
        qc.invalidateQueries({ queryKey: lightingTakeoffsKey(projectId) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [processing, id, projectId, qc]);

  return { message, error, job, stalled };
}
