/** Evidence for a drawing line: the sheet(s) and detections behind its quantity. */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type { EstimateLine } from "@/lib/estimate/model";
import { getTakeoffRowEvidence } from "@/services/db/takeoffService";

type DrawingRef = { runId: number; rowId: string };

export function drawingRef(
  drawingSource: string | null | undefined,
): DrawingRef | null {
  if (!drawingSource) return null;
  try {
    const d = JSON.parse(drawingSource) as { runId?: number; rowId?: string };
    return typeof d.runId === "number" && typeof d.rowId === "string"
      ? { runId: d.runId, rowId: d.rowId }
      : null;
  } catch {
    return null;
  }
}

export function EstimateEvidenceDialog({
  line,
  drawingSource,
  scopeId,
  onClose,
}: {
  line: EstimateLine;
  drawingSource: string | null;
  scopeId: number;
  onClose: () => void;
}) {
  const ref = drawingRef(drawingSource);
  const q = useQuery({
    queryKey: ["estimate-evidence", ref?.runId, ref?.rowId],
    queryFn: () =>
      getTakeoffRowEvidence({
        data: { projectId: scopeId, runId: ref!.runId, rowId: ref!.rowId },
      }),
    enabled: !!ref,
  });
  const [sheetId, setSheetId] = useState<number | null>(null);
  const sheets = q.data?.sheets ?? [];
  const sheet = sheets.find((s) => s.id === sheetId) ?? sheets[0];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Evidence — {line.description}</DialogTitle>
          <DialogDescription>
            Where the quantity {line.qty ?? "—"} {line.unit} came from on the
            drawings.
            {line.calcText ? ` Calc: ${line.calcText}` : ""}
          </DialogDescription>
        </DialogHeader>
        {!ref ? (
          <p className="text-sm text-muted-foreground">
            This line was not read from a drawing.
          </p>
        ) : q.isLoading ? (
          <Skeleton className="h-96 w-full" />
        ) : q.error ? (
          <p className="text-sm text-destructive">
            {(q.error as Error).message}
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-[1fr_18rem]">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-1">
                {sheets.map((s) => (
                  <Button
                    key={s.id}
                    size="sm"
                    variant={s.id === sheet?.id ? "default" : "outline"}
                    onClick={() => setSheetId(s.id)}
                  >
                    {s.sheetLabel ?? `Page ${s.pageNumber}`}
                  </Button>
                ))}
              </div>
              {sheet ? (
                <iframe
                  title={`Drawing ${sheet.sheetLabel ?? sheet.pageNumber}`}
                  src={`/api/files/${sheet.fileId}#page=${sheet.pageNumber}`}
                  className="h-[60vh] w-full rounded border"
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  No drawing page was recorded for this quantity.
                </p>
              )}
            </div>
            <div className="flex max-h-[65vh] flex-col gap-2 overflow-auto text-sm">
              <h3 className="font-medium">Detections</h3>
              {(q.data?.detections ?? []).map((d) => {
                const s = sheets.find((x) => x.id === d.sheetId);
                return (
                  <button
                    key={d.id}
                    type="button"
                    className="rounded border p-2 text-left hover:bg-muted"
                    onClick={() => setSheetId(d.sheetId)}
                  >
                    <span className="font-medium tabular-nums">
                      {d.qty ?? "?"} {d.unit}
                    </span>{" "}
                    on {s?.sheetLabel ?? `page ${s?.pageNumber ?? "?"}`}
                    {d.region && (
                      <span className="block text-xs text-muted-foreground">
                        {d.region}
                      </span>
                    )}
                    {d.note && (
                      <span className="block text-xs text-muted-foreground">
                        {d.note}
                      </span>
                    )}
                    {d.excludedReason && (
                      <Badge variant="outline" className="mt-1">
                        Not counted: {d.excludedReason}
                      </Badge>
                    )}
                  </button>
                );
              })}
              {(q.data?.detections ?? []).length === 0 && (
                <p className="text-muted-foreground">
                  No individual detections were stored for this line.
                </p>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
