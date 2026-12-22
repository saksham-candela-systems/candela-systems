import { IconRefresh } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { workbookKey } from "@/components/takeoff/estimate-workbook";
import { Button } from "@/components/ui/button";
import { lightingTakeoffKey } from "@/hooks/useLightingTakeoff";
import { NATIVE_TAG_VERSION } from "@/lib/takeoff/lighting/nativeTags";
import { refreshLightingCounts } from "@/services/db/lightingTakeoffService";

/**
 * Shown when the saved counts were built before the current fixture-tag
 * rules: updates them from the saved drawing text (no re-reading, no AI).
 */
export function NativeRefreshBanner({
  projectId,
  takeoffId,
  status,
  builtWith,
  hasResult,
}: {
  projectId: number;
  takeoffId: number;
  status: string;
  builtWith: number | undefined;
  hasResult: boolean;
}) {
  const qc = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => refreshLightingCounts({ data: { projectId, takeoffId } }),
    onSuccess: (r) => {
      toast.success(
        r.textPagesRead
          ? `Counts updated — read the saved text of ${r.textPagesRead} page(s); no AI used.`
          : "Counts updated from the saved drawing text — no AI used.",
      );
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, takeoffId),
      });
      qc.invalidateQueries({ queryKey: workbookKey(projectId, takeoffId) });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not update counts"),
  });
  if (
    !hasResult ||
    (builtWith ?? 0) >= NATIVE_TAG_VERSION ||
    !["ready", "stopped", "failed"].includes(status)
  )
    return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-sky-500/10 px-3 py-1 text-xs text-sky-900 dark:text-sky-200">
      <span className="min-w-0 flex-1">
        Fixture counting improved: letter tags such as A, B or CW on the plans
        are now counted from the schedule. Update the counts from the saved
        drawing text — nothing is uploaded or re-read by AI, and your edits are
        kept.
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-6"
        disabled={refresh.isPending}
        onClick={() => refresh.mutate()}
      >
        <IconRefresh className="size-4" /> Update counts
      </Button>
    </div>
  );
}
