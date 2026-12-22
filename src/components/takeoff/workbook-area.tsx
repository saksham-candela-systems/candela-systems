import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { workbookKey } from "@/components/takeoff/estimate-workbook";
import { SavedQuantityGrid } from "@/components/takeoff/saved-quantity-grid";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { lightingTakeoffKey } from "@/hooks/useLightingTakeoff";
import {
  getTakeoffWorkbook,
  type WorkbookView,
} from "@/services/db/takeoffWorkbookService";

/** The workbook query: a failed or in-flight refresh keeps the last data. */
export function useTakeoffWorkbook(
  projectId: number,
  takeoffId: number,
  stamp: string,
) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: [...workbookKey(projectId, takeoffId), stamp],
    queryFn: () => getTakeoffWorkbook({ data: { projectId, takeoffId } }),
    placeholderData: keepPreviousData,
  });
  const [retrying, setRetrying] = useState(false);
  // Rebuilds from saved data only (no re-reading, no AI).
  const retry = async () => {
    setRetrying(true);
    try {
      await Promise.all([
        qc.invalidateQueries({ queryKey: workbookKey(projectId, takeoffId) }),
        qc.invalidateQueries({
          queryKey: lightingTakeoffKey(projectId, takeoffId),
        }),
      ]);
    } finally {
      setRetrying(false);
    }
  };
  return { q, retry, retrying };
}

export function WorkbookStageBanner({
  data,
  refreshError,
  busy,
  onRetry,
}: {
  data: WorkbookView | null | undefined;
  refreshError: unknown;
  busy: boolean;
  onRetry: () => void;
}) {
  const stageErrors = data?.stageErrors ?? [];
  const refreshFailed = !!refreshError && !!data;
  if (!stageErrors.length && !refreshFailed) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-b bg-amber-500/10 px-3 py-1 text-xs text-amber-800 dark:text-amber-300"
      data-testid="stage-errors"
    >
      <span className="min-w-0 flex-1">
        {stageErrors.map((e) => (
          <span key={e.stage + e.message} className="block">
            {e.stage === "pricing"
              ? "Pricing problem: "
              : "Calculation problem: "}
            {e.message}
          </span>
        ))}
        {refreshFailed && (
          <span className="block">
            Refresh failed — showing the last loaded estimate:{" "}
            {refreshError instanceof Error ? refreshError.message : ""}
          </span>
        )}
        {data?.stale && (
          <span className="block">
            Showing the last good workbook from{" "}
            {new Date(data.stale.builtAt).toLocaleString()} (stale —{" "}
            {data.stale.status}).
          </span>
        )}
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-6"
        disabled={busy}
        onClick={onRetry}
      >
        Retry calculation
      </Button>
    </div>
  );
}

/** Workbook, else last-good workbook, else the saved-quantity grid. */
export function WorkbookBody({
  loading,
  data,
  error,
  busy,
  onRetry,
  children,
}: {
  loading: boolean;
  data: WorkbookView | null | undefined;
  error: unknown;
  busy: boolean;
  onRetry: () => void;
  children: (wb: NonNullable<WorkbookView["workbook"]>) => ReactNode;
}) {
  if (loading) return <Skeleton className="h-full w-full" />;
  if (data?.workbook) return <>{children(data.workbook)}</>;
  if (!data)
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not open the estimate</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-2">
          {error instanceof Error ? error.message : "No estimate yet."}
          {!!error && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={onRetry}
            >
              Retry calculation
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        Saved quantities (read-only) — the estimate workbook is not available
        right now. Nothing was re-read.
      </p>
      <SavedQuantityGrid rows={data.savedLines} />
    </div>
  );
}
