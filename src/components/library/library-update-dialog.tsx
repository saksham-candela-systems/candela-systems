/**
 * Explicit "Update from library": the only way library edits reach an existing
 * estimate. Shows each changed value before anything is written.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconRefresh } from "@tabler/icons-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  applyLibraryUpdate,
  previewLibraryUpdate,
} from "@/services/db/catalogueService";
import { money } from "./library-format";

export function LibraryUpdateButton({
  projectId,
  className,
}: {
  projectId: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className={className}
        onClick={() => setOpen(true)}
        title="Preview price and time changes from the equipment library"
      >
        <IconRefresh className="size-3.5" />
        Update from library
      </Button>
      {open && (
        <LibraryUpdateDialog
          projectId={projectId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function LibraryUpdateDialog({
  projectId,
  onClose,
}: {
  projectId: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const preview = useQuery({
    queryKey: ["library-update", projectId],
    queryFn: () => previewLibraryUpdate({ data: { projectId } }),
    staleTime: 0,
  });
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const changes = preview.data?.changes ?? [];
  const keys = picked ?? new Set(changes.map((c) => `${c.rowId}:${c.field}`));
  const apply = useMutation({
    mutationFn: () =>
      applyLibraryUpdate({
        data: {
          projectId,
          baseRevision: preview.data!.revision,
          keys: [...keys],
        },
      }),
    onSuccess: async () => {
      toast.success("Estimate updated from the library.");
      await qc.invalidateQueries({ queryKey: ["quote-page", projectId] });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const fmt = (field: string, v: number | null) =>
    field === "materialCost" ? money(v) : v === null ? "Unknown" : `${v} min`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-screen overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Update from library</DialogTitle>
          <DialogDescription>
            Library prices and installation times that differ from what this
            estimate was built with. Nothing changes until you apply.
          </DialogDescription>
        </DialogHeader>
        {preview.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : preview.error ? (
          <p className="text-sm text-destructive">
            {(preview.error as Error).message}
          </p>
        ) : changes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This estimate already matches the library.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>Item</TableHead>
                <TableHead>Value</TableHead>
                <TableHead className="text-right">In estimate</TableHead>
                <TableHead className="text-right">Library</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {changes.map((c) => {
                const k = `${c.rowId}:${c.field}`;
                return (
                  <TableRow key={k}>
                    <TableCell>
                      <Checkbox
                        checked={keys.has(k)}
                        onCheckedChange={() => {
                          const n = new Set(keys);
                          n.has(k) ? n.delete(k) : n.add(k);
                          setPicked(n);
                        }}
                      />
                    </TableCell>
                    <TableCell className="text-sm">
                      {c.description}
                      <div className="text-xs text-muted-foreground">
                        {c.code}
                        {c.sourceRef ? ` · ${c.sourceRef}` : ""}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      {c.field === "materialCost"
                        ? "Material / unit"
                        : "Labour / unit"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmt(c.field, c.current)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmt(c.field, c.library)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!keys.size || !changes.length || apply.isPending}
            onClick={() => apply.mutate()}
          >
            Apply {keys.size} change{keys.size === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
