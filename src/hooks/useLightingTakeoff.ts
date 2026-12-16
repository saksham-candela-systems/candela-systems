import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  advanceLightingTakeoffFn,
  getLightingTakeoff,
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

/** Drives the server state machine one slice at a time while processing. */
export function useLightingDriver(
  projectId: number,
  id: number,
  status: string | undefined,
) {
  const qc = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
        for (let i = 0; i < 2000 && !cancelled; i++) {
          const r = await advanceLightingTakeoffFn({ data: id });
          setMessage(r.message);
          // Refresh in the background; the next step doesn't wait for it.
          if (i % 3 === 0 && !r.done)
            void qc.invalidateQueries({
              queryKey: lightingTakeoffKey(projectId, id),
            });
          if (r.done) break;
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

  return { message, error };
}
