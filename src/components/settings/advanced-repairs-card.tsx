/**
 * src/components/settings/advanced-repairs-card.tsx
 *
 * Settings → Advanced: the two things the app may have got wrong on its own.
 *
 * Both lists exist because of a defect that has already run. Reconciliation
 * rebuilds a pre-P2 project's costing sheet the first time anybody opens it,
 * so on any build that shipped the old version the rewrite has already
 * happened — silently, with nothing on screen to say a figure moved. And a
 * project delete that stopped half-way leaves a project with no quote, which
 * cannot be opened and therefore cannot be deleted from the projects list.
 *
 * Deliberately **read-only until somebody clicks**. Repairing automatically
 * would be a second unasked-for rewrite of a quote that may already be in
 * front of a customer, which is the original mistake one level up. So this
 * reports what it found, in the plainest terms available, and waits.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconHelpCircle,
  IconLoader2,
  IconRestore,
  IconTool,
  IconTrash,
} from "@tabler/icons-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  type ReconciledProjectReport,
  listProjectsWithoutQuote,
  listReconciledProjects,
  restoreReconciledEquipmentLines,
} from "@/services/db/reconcileAuditService";
import { deleteProject } from "@/services/db/projectService";

const RECONCILED_KEY = ["reconciled-projects"];
const ORPHANS_KEY = ["projects-without-quote"];

const money = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD" });

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Projects reconciled from the quote
// ---------------------------------------------------------------------------

/**
 * What was found, as a badge plus the lines behind it.
 *
 * "Can't be checked" is its own state and not folded into "nothing changed":
 * a project with no saved version from before the reconciliation has no
 * evidence either way, and calling that clean would be a guess.
 */
function Findings({ report }: { report: ReconciledProjectReport }) {
  if (!report.comparable) {
    return (
      <div className="flex items-start gap-1.5">
        <IconHelpCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div>
          <Badge variant="outline">Can't be checked</Badge>
          <p className="mt-1 text-xs text-muted-foreground">
            No saved version from before this project was updated, so there's
            nothing to compare it against.
          </p>
        </div>
      </div>
    );
  }

  if (report.removed.length === 0 && report.changed.length === 0) {
    return (
      <div className="flex items-center gap-1.5">
        <IconCircleCheck className="size-3.5 shrink-0 text-emerald-600" />
        <Badge variant="outline">Nothing changed</Badge>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {report.removed.length > 0 && (
          <Badge variant="destructive">
            {report.removed.length} line
            {report.removed.length === 1 ? "" : "s"} removed
          </Badge>
        )}
        {report.changed.length > 0 && (
          <Badge variant="secondary">
            {report.changed.length} amount
            {report.changed.length === 1 ? "" : "s"} changed
          </Badge>
        )}
      </div>
      <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
        {report.removed.map((line) => (
          <li key={`removed-${line.lineItemId ?? line.description}`}>
            <span className="font-medium text-foreground">
              {line.description || "(no description)"}
            </span>{" "}
            — removed, was {money(line.amount)}
          </li>
        ))}
        {report.changed.map((line) => (
          <li key={`changed-${line.lineItemId ?? line.description}`}>
            <span className="font-medium text-foreground">
              {line.description || "(no description)"}
            </span>{" "}
            — {money(line.amount)} → {money(line.amountNow)}
          </li>
        ))}
      </ul>
      {report.version && (
        <p className="text-xs text-muted-foreground">
          Compared against {report.version.label ?? "an earlier version"} (
          {shortDate(report.version.createdAt)}).
        </p>
      )}
    </div>
  );
}

function ReconciledSection() {
  const qc = useQueryClient();
  const [restoring, setRestoring] = useState<number | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: RECONCILED_KEY,
    queryFn: () => listReconciledProjects(),
    // Checked on demand rather than cached for the page's lifetime: a restore
    // changes the answer, and so does anybody opening a legacy project.
    staleTime: 0,
    retry: false,
  });

  const restore = useMutation({
    mutationFn: (projectId: number) =>
      restoreReconciledEquipmentLines({ data: projectId }),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: RECONCILED_KEY });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["quote-page"] });
      toast.success(
        result.restored.length === 0
          ? "There was nothing left to restore."
          : `Restored ${result.restored.length} equipment line${result.restored.length === 1 ? "" : "s"}.`,
        {
          description:
            result.restored.length > 0
              ? `Added back as additional items: ${result.restored.join(", ")}.`
              : undefined,
        },
      );
    },
    onError: (err) => {
      toast.error("Couldn't restore those lines", {
        description: errorMessage(err),
        duration: 10_000,
      });
    },
    onSettled: () => setRestoring(null),
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-3/4" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3">
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
        <div>
          <p className="text-sm font-medium text-amber-900">
            Couldn't run this check
          </p>
          <p className="mt-0.5 text-xs text-amber-900">{errorMessage(error)}</p>
        </div>
      </div>
    );
  }

  const reports = data ?? [];
  if (reports.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No project has been updated to match its quote. Nothing to review.
      </p>
    );
  }

  const flagged = reports.filter(
    (r) => r.removed.length > 0 || r.changed.length > 0,
  ).length;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        {reports.length} project{reports.length === 1 ? "" : "s"} updated,{" "}
        {flagged === 0 ? "none" : flagged} with something to look at.
      </p>
      <div className="rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[28%]">Project</TableHead>
              <TableHead className="w-[14%]">Updated</TableHead>
              <TableHead>What changed</TableHead>
              <TableHead className="w-[1%] text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {reports.map((report) => (
              <TableRow key={report.projectId}>
                <TableCell className="align-top whitespace-normal">
                  <p className="font-medium">{report.projectName}</p>
                  <p className="text-xs text-muted-foreground">
                    {report.referenceCode} · {report.quoteNumber}
                  </p>
                </TableCell>
                <TableCell className="align-top text-xs text-muted-foreground">
                  {shortDate(report.reconciledAt)}
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  <Findings report={report} />
                </TableCell>
                <TableCell className="align-top text-right">
                  {report.restorable > 0 ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 whitespace-normal"
                      disabled={restoring === report.projectId}
                      onClick={() => {
                        setRestoring(report.projectId);
                        restore.mutate(report.projectId);
                      }}
                    >
                      {restoring === report.projectId ? (
                        <IconLoader2 className="size-3.5 animate-spin" />
                      ) : (
                        <IconRestore className="size-3.5" />
                      )}
                      Restore missing equipment lines
                      {report.version
                        ? ` from ${shortDate(report.version.createdAt)}`
                        : ""}
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Projects with no quote
// ---------------------------------------------------------------------------

function OrphanSection() {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ORPHANS_KEY,
    queryFn: () => listProjectsWithoutQuote(),
    staleTime: 0,
    retry: false,
  });

  const remove = useMutation({
    mutationFn: (projectId: number) => deleteProject({ data: projectId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ORPHANS_KEY });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["files"] });
      toast.success("Project removed.");
    },
    onError: (err) => {
      // The real reason, not "please try again" — this list exists because a
      // delete failed once already and said nothing useful about it.
      toast.error("Couldn't finish removing that project", {
        description: errorMessage(err),
        duration: 10_000,
      });
    },
    onSettled: () => {
      setDeleting(null);
      setConfirming(null);
    },
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-2/3" />
      </div>
    );
  }

  if (error) {
    return (
      <p className="text-sm text-muted-foreground">
        Couldn't check for unfinished deletions: {errorMessage(error)}
      </p>
    );
  }

  const orphans = data ?? [];
  if (orphans.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Every project has a quote. Nothing was left half-deleted.
      </p>
    );
  }

  const pending = orphans.find((o) => o.projectId === confirming);

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[40%]">Project</TableHead>
              <TableHead className="w-[18%]">Created</TableHead>
              <TableHead>Still attached</TableHead>
              <TableHead className="w-[1%] text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orphans.map((orphan) => (
              <TableRow key={orphan.projectId}>
                <TableCell className="align-top whitespace-normal">
                  <p className="font-medium">{orphan.projectName}</p>
                  <p className="text-xs text-muted-foreground">
                    {orphan.referenceCode}
                  </p>
                </TableCell>
                <TableCell className="align-top text-xs text-muted-foreground">
                  {shortDate(orphan.createdAt)}
                </TableCell>
                <TableCell className="align-top text-xs text-muted-foreground">
                  {orphan.fileCount} document
                  {orphan.fileCount === 1 ? "" : "s"}, {orphan.chatMessageCount}{" "}
                  chat message
                  {orphan.chatMessageCount === 1 ? "" : "s"}
                </TableCell>
                <TableCell className="align-top text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-destructive"
                    disabled={deleting === orphan.projectId}
                    onClick={() => setConfirming(orphan.projectId)}
                  >
                    {deleting === orphan.projectId ? (
                      <IconLoader2 className="size-3.5 animate-spin" />
                    ) : (
                      <IconTrash className="size-3.5" />
                    )}
                    Delete
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <AlertDialog
        open={confirming != null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Finish deleting “{pending?.projectName}”?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This project has no quote, so it can't be opened — it was left
              behind by a delete that didn't finish. Removing it also removes
              its {pending?.fileCount ?? 0} document
              {pending?.fileCount === 1 ? "" : "s"} and{" "}
              {pending?.chatMessageCount ?? 0} chat message
              {pending?.chatMessageCount === 1 ? "" : "s"}. This can't be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (confirming == null) return;
                setDeleting(confirming);
                remove.mutate(confirming);
              }}
            >
              {deleting != null ? "Deleting…" : "Delete project"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

export function AdvancedRepairsCard() {
  const { data: caps } = useCapabilities();
  if (caps?.databaseEnabled !== true) return null;

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <IconTool className="size-4" />
          Advanced
        </CardTitle>
        <CardDescription>
          Checks for two problems the app can cause on its own. Nothing here
          changes anything until you ask it to.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <div>
            <h3 className="text-sm font-medium">
              Projects reconciled from the quote
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Older projects have their costing sheet rebuilt from the quote the
              first time the form is opened. This compares each one against the
              version saved just before that happened, and flags any line that
              was removed or whose amount moved.
            </p>
          </div>
          <ReconciledSection />
        </div>

        <Separator />

        <div className="flex flex-col gap-3">
          <div>
            <h3 className="text-sm font-medium">Projects with no quote</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              A project whose quote has gone was left behind by a delete that
              stopped part-way. It can't be opened, so it has to be removed from
              here.
            </p>
          </div>
          <OrphanSection />
        </div>
      </CardContent>
    </Card>
  );
}
