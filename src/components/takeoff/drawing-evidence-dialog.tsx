import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { IconExternalLink } from "@tabler/icons-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { getDrawingEvidence } from "@/services/db/drawingReadService";

export type DrawingEvidenceTarget = {
  runId: number;
  rowId: string;
  description: string;
};

/** Reads a sheet row's `drawingSource`; null for rows not from a drawing. */
export function parseDrawingSource(
  value: string | undefined,
): { runId: number; rowId: string } | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as { runId?: unknown; rowId?: unknown };
    return typeof v.runId === "number" && typeof v.rowId === "string"
      ? { runId: v.runId, rowId: v.rowId }
      : null;
  } catch {
    return null;
  }
}

/** The drawing page(s) a costing line was read from. */
export function DrawingEvidenceDialog({
  target,
  onClose,
}: {
  target: DrawingEvidenceTarget | null;
  onClose: () => void;
}) {
  const [pageIndex, setPageIndex] = useState(0);
  const evidence = useQuery({
    queryKey: ["drawing-evidence", target?.runId, target?.rowId],
    queryFn: () =>
      getDrawingEvidence({
        data: { runId: target!.runId, rowId: target!.rowId },
      }),
    enabled: target !== null,
    retry: false,
  });
  const pages = evidence.data?.pages ?? [];
  const page = pages[Math.min(pageIndex, pages.length - 1)];
  const src = page ? `/api/files/${page.fileId}#page=${page.pageNumber}` : "";

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          setPageIndex(0);
          onClose();
        }
      }}
    >
      <DialogContent className="flex h-[90vh] w-[min(95vw,1200px)] max-w-[min(95vw,1200px)] flex-col gap-3 sm:max-w-[min(95vw,1200px)]">
        <DialogHeader>
          <DialogTitle>Drawing evidence</DialogTitle>
          <DialogDescription>
            {target?.description}
            {evidence.data &&
              ` · ${evidence.data.qty ?? "no"} ${evidence.data.unit} read${
                evidence.data.tag ? ` · tag ${evidence.data.tag}` : ""
              }`}
          </DialogDescription>
        </DialogHeader>

        {evidence.isLoading && <Skeleton className="w-full flex-1" />}
        {evidence.error && (
          <p role="alert" className="text-sm text-destructive">
            {evidence.error.message}
          </p>
        )}
        {evidence.data && pages.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No drawing page was identified for this item
            {evidence.data.dwg ? ` (sheet ${evidence.data.dwg})` : ""}. Check it
            on the drawings by hand.
          </p>
        )}

        {page && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {pages.map((p, i) => (
                <Button
                  key={p.sheetId}
                  size="sm"
                  variant={p === page ? "default" : "outline"}
                  onClick={() => setPageIndex(i)}
                >
                  {p.sheetLabel ?? `Page ${p.pageNumber}`}
                  {p.qty !== null && ` · ${p.qty}`}
                </Button>
              ))}
              <a
                href={src}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-sm underline"
              >
                <IconExternalLink className="size-4" />
                Open in new tab
              </a>
            </div>
            <p className={cn("text-xs text-muted-foreground")}>
              {[page.title, page.filename, `page ${page.pageNumber}`]
                .filter(Boolean)
                .join(" · ")}
              {page.notes.length > 0 && ` — ${page.notes.join(" · ")}`}
            </p>
            <iframe
              key={src}
              title={`Drawing ${page.sheetLabel ?? page.pageNumber}`}
              src={src}
              className="w-full flex-1 rounded border"
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
