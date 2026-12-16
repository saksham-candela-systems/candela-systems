/**
 * src/components/documents/storage-check-card.tsx
 *
 * "Can we get these files back?" — answered, rather than guessed at.
 *
 * A document row with no stored content has two possible histories, and they
 * need opposite actions:
 *
 *  • the bytes are in the bucket but nothing points at them → one click
 *    restores it;
 *  • the bytes were never written → nothing can bring them back, and the file
 *    has to be re-uploaded.
 *
 * Telling the user which applies is the whole job of this card. It stays
 * collapsed and out of the way when there is nothing wrong.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconLoader2,
  IconRestore,
  IconTrash,
} from "@tabler/icons-react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useCapabilities } from "@/hooks/useCapabilities";
import { fmtFileSize } from "@/components/documents/file-type-icon";
import {
  auditStorage,
  deleteOrphanObjects,
  restoreFileFromStorage,
} from "@/services/db/storageAuditService";

export const STORAGE_AUDIT_KEY = ["storage-audit"] as const;

export function StorageCheckCard() {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();
  const [open, setOpen] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  const {
    data: audit,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: STORAGE_AUDIT_KEY,
    queryFn: () => auditStorage(),
    enabled: caps?.databaseEnabled === true,
    // Lists the whole bucket, so it isn't something to re-run on every render.
    staleTime: 60_000,
    retry: false,
  });

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: STORAGE_AUDIT_KEY });
    qc.invalidateQueries({ queryKey: ["files"] });
    qc.invalidateQueries({ queryKey: ["project-files"] });
  };

  const restore = useMutation({
    mutationFn: (v: { fileId: number; s3Key: string }) =>
      restoreFileFromStorage({ data: v }),
    onSuccess: () => {
      refreshAll();
      toast.success("File restored", {
        description: "It can now be previewed, downloaded and analysed.",
      });
    },
    onError: (err) =>
      toast.error("Couldn't restore that file", {
        description: err instanceof Error ? err.message : "Please try again.",
      }),
    onSettled: () => setRestoringId(null),
  });

  const removeOrphans = useMutation({
    mutationFn: (keys: string[]) => deleteOrphanObjects({ data: { keys } }),
    onSuccess: ({ removed }) => {
      refreshAll();
      toast.success(
        removed === 0
          ? "Nothing was removed"
          : `Removed ${removed} unused file${removed === 1 ? "" : "s"}`,
      );
    },
    onError: () => toast.error("Couldn't remove those files."),
  });

  if (caps?.databaseEnabled !== true) return null;
  if (isLoading) return <Skeleton className="h-20 w-full" />;
  if (!audit) return null;

  if (audit.status === "unavailable") {
    return (
      <Card className="border-amber-300 bg-amber-50 shadow-none">
        <CardContent className="flex items-start gap-2.5 py-4">
          <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-amber-900">
              Storage check couldn't run
            </p>
            <p className="mt-0.5 text-xs text-amber-900">{audit.reason}</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const problems =
    audit.recoverable.length +
    audit.unrecoverable.length +
    audit.orphans.length;

  // Nothing wrong: one quiet line, not a card demanding attention.
  if (problems === 0) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <IconCircleCheck className="size-3.5 text-emerald-600" />
        Storage check: all {audit.objectCount} stored file
        {audit.objectCount === 1 ? "" : "s"} accounted for.
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground"
          onClick={() => void refetch()}
        >
          Re-check
        </button>
      </p>
    );
  }

  return (
    <Card className="border-amber-300 shadow-none">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base font-medium">
          <IconAlertTriangle className="size-4 text-amber-600" />
          Storage check
          {audit.recoverable.length > 0 && (
            <Badge className="border-emerald-200 bg-emerald-50 text-[10px] text-emerald-700">
              {audit.recoverable.length} can be restored
            </Badge>
          )}
          {audit.unrecoverable.length > 0 && (
            <Badge variant="outline" className="text-[10px]">
              {audit.unrecoverable.length} missing
            </Badge>
          )}
          {audit.orphans.length > 0 && (
            <Badge variant="outline" className="text-[10px]">
              {audit.orphans.length} unused
            </Badge>
          )}
        </CardTitle>
        <CardDescription className="text-xs">
          Compares the documents listed here against what's actually in storage.{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={() => void refetch()}
          >
            {isFetching ? "Checking…" : "Re-check"}
          </button>
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* ── Recoverable ─────────────────────────────────────────────── */}
        {audit.recoverable.length > 0 && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
              Found in storage — can be restored
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              These documents lost their link to the stored file. The file
              itself is still there, so restoring puts it back exactly as it
              was.
            </p>
            <div className="mt-2 flex flex-col gap-1.5">
              {audit.recoverable.map((f) => (
                <div
                  key={f.fileId}
                  className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {f.filename}
                  </span>
                  {f.projectName && (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {f.projectName}
                    </span>
                  )}
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {fmtFileSize(f.candidateSize)}
                  </span>
                  <Button
                    size="sm"
                    className="h-7 shrink-0 gap-1 px-2 text-xs"
                    disabled={restore.isPending}
                    onClick={() => {
                      setRestoringId(f.fileId);
                      restore.mutate({
                        fileId: f.fileId,
                        s3Key: f.candidateKey,
                      });
                    }}
                  >
                    {restore.isPending && restoringId === f.fileId ? (
                      <IconLoader2 className="size-3.5 animate-spin" />
                    ) : (
                      <IconRestore className="size-3.5" />
                    )}
                    Restore
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Unrecoverable ───────────────────────────────────────────── */}
        {audit.unrecoverable.length > 0 && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Content was never stored
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Nothing matching these is in storage, so the file itself can't be
              recovered — it only ever existed on the computer it was uploaded
              from. Use <span className="font-medium">Attach the file</span> on
              the document to put it back without losing its place.
            </p>
            <div className="mt-2 flex flex-col gap-1">
              {audit.unrecoverable.map((f) => (
                <div
                  key={f.fileId}
                  className="flex flex-wrap items-center gap-2 px-1 text-xs"
                >
                  <span className="min-w-0 flex-1 truncate">{f.filename}</span>
                  {f.projectName && (
                    <span className="shrink-0 text-muted-foreground">
                      {f.projectName}
                    </span>
                  )}
                  <span className="shrink-0 text-muted-foreground">
                    was {fmtFileSize(f.recordedSize)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Orphans ─────────────────────────────────────────────────── */}
        {audit.orphans.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
            >
              {open ? (
                <IconChevronDown className="size-3" />
              ) : (
                <IconChevronRight className="size-3" />
              )}
              {audit.orphans.length} file
              {audit.orphans.length === 1 ? "" : "s"} in storage nothing uses
            </button>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Usually left behind by a delete that didn't finish. They cost
              storage and nothing else — removing them affects no document.
            </p>
            {open && (
              <>
                <div className="mt-2 flex flex-col gap-1">
                  {audit.orphans.map((o) => (
                    <div
                      key={o.key}
                      className="flex items-center gap-2 px-1 text-xs"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
                        {o.key}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {fmtFileSize(o.size)}
                      </span>
                    </div>
                  ))}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 h-7 gap-1 px-2 text-xs"
                  disabled={removeOrphans.isPending}
                  onClick={() =>
                    removeOrphans.mutate(audit.orphans.map((o) => o.key))
                  }
                >
                  {removeOrphans.isPending ? (
                    <IconLoader2 className="size-3.5 animate-spin" />
                  ) : (
                    <IconTrash className="size-3.5" />
                  )}
                  Remove unused files
                </Button>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
