/**
 * src/routes/_protected/jobs.tsx
 *
 * Background jobs — every document the AI has been asked to read, across the
 * whole workspace.
 *
 * The inline panels on the quote and the intake form answer "what is happening
 * to *these* documents". This answers "what is happening at all" — which is
 * the question you have when something you queued an hour ago never came back,
 * when you want to know whether anything is stuck, or when you're deciding
 * whether automatic reading is worth leaving on.
 *
 * Rows are the same `AnalysisJobRow` the panels use, so a job never looks
 * different depending on where you happen to see it.
 */

import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconClock,
  IconLoader2,
  IconSearch,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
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
import { cn } from "@/lib/utils";
import { useCapabilities } from "@/hooks/useCapabilities";
import { useDocumentSettings } from "@/hooks/useDocumentSettings";
import { ANALYSIS_JOBS_KEY } from "@/hooks/useAnalysisQueue";
import { AnalysisJobRow } from "@/components/analysis/analysis-queue-panel";
import { AnalysisResultDialog } from "@/components/analysis/analysis-result-dialog";
import { isActiveStatus, isEmptyAnalysisResult } from "@/lib/analysisSteps";
import {
  clearFinishedAnalysisJobs,
  listAllAnalysisJobs,
  type AnalysisJobFilter,
  type AnalysisJobView,
} from "@/services/db/analysisJobService";

export const Route = createFileRoute("/_protected/jobs")({
  component: JobsPage,
});

const FILTERS: { id: AnalysisJobFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "In progress" },
  { id: "ready", label: "Finished" },
  { id: "failed", label: "Couldn't read" },
];

function StatCard({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  tone?: "amber" | "emerald" | "red";
}) {
  return (
    <Card className="shadow-none">
      <CardContent className="flex items-center gap-3 py-4">
        <div
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-md",
            tone === "amber" && "bg-amber-50 text-amber-700",
            tone === "emerald" && "bg-emerald-50 text-emerald-700",
            tone === "red" && "bg-red-50 text-red-700",
            !tone && "bg-muted text-muted-foreground",
          )}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <p className="text-xl font-semibold tabular-nums leading-none">
            {value}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function JobsPage() {
  const qc = useQueryClient();
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const { aiEnabled } = useDocumentSettings();
  const [filter, setFilter] = useState<AnalysisJobFilter>("all");
  const [search, setSearch] = useState("");
  const [reviewJob, setReviewJob] = useState<AnalysisJobView | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const {
    data: jobs,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: [...ANALYSIS_JOBS_KEY, "all", filter],
    queryFn: () => listAllAnalysisJobs({ data: { filter } }),
    enabled: caps?.databaseEnabled === true,
    // Tracks work in flight, so the router's global 5-minute staleTime is
    // wrong for it — same reasoning as the inline panels.
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const rows = q.state.data as AnalysisJobView[] | undefined;
      return rows?.some((j) => isActiveStatus(j.status)) ? 2000 : false;
    },
  });

  const clearMut = useMutation({
    mutationFn: () => clearFinishedAnalysisJobs(),
    onSuccess: ({ removed }) => {
      qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
      setConfirmClear(false);
      toast.success(
        removed === 0
          ? "Nothing to clear"
          : `Cleared ${removed} finished job${removed === 1 ? "" : "s"}`,
      );
    },
    onError: () => toast.error("Couldn't clear the finished jobs."),
  });

  const all = jobs ?? [];
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (j) =>
        j.filename.toLowerCase().includes(q) ||
        (j.projectName ?? "").toLowerCase().includes(q),
    );
  }, [all, search]);

  // Counts come from the unfiltered list so the cards don't change meaning
  // when a filter pill is selected.
  const { data: everything } = useQuery({
    queryKey: [...ANALYSIS_JOBS_KEY, "all", "all"],
    queryFn: () => listAllAnalysisJobs({ data: { filter: "all" } }),
    enabled: caps?.databaseEnabled === true,
    staleTime: 0,
  });
  const totals = useMemo(() => {
    const rows = everything ?? [];
    return {
      waiting: rows.filter((j) => j.status === "queued").length,
      reading: rows.filter((j) => j.status === "running").length,
      ready: rows.filter(
        (j) => j.status === "succeeded" && !isEmptyAnalysisResult(j.result),
      ).length,
      failed: rows.filter((j) => j.status === "failed").length,
      finished: rows.filter((j) => !isActiveStatus(j.status)).length,
    };
  }, [everything]);

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          Background jobs
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every document the AI has been asked to read. Nothing here is added to
          a quote until you review it.
        </p>
      </div>
      {totals.finished > 0 && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setConfirmClear(true)}
          disabled={clearMut.isPending}
        >
          <IconTrash className="size-4" />
          Clear finished
        </Button>
      )}
    </div>
  );

  if (capsLoading) {
    return (
      <div className="max-w-5xl space-y-6 page-enter">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (caps?.databaseEnabled !== true) {
    return (
      <div className="max-w-5xl space-y-6 page-enter">
        {header}
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconSparkles />
            </EmptyMedia>
            <EmptyTitle>Database not configured</EmptyTitle>
            <EmptyDescription>
              Document reading needs a database to keep track of what's been
              queued.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="max-w-5xl space-y-6 page-enter">
      {header}

      {!aiEnabled && (
        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          AI document reading is switched off, so nothing new will run. What's
          below is the history. An admin can turn it back on in Settings.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard
          label="Waiting"
          value={totals.waiting}
          icon={<IconClock className="size-4" />}
        />
        <StatCard
          label="Being read"
          value={totals.reading}
          tone="amber"
          icon={<IconLoader2 className="size-4" />}
        />
        <StatCard
          label="Ready to review"
          value={totals.ready}
          tone="emerald"
          icon={<IconCircleCheck className="size-4" />}
        />
        <StatCard
          label="Couldn't read"
          value={totals.failed}
          tone="red"
          icon={<IconAlertTriangle className="size-4" />}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <Button
              key={f.id}
              size="sm"
              variant={filter === f.id ? "secondary" : "ghost"}
              className="h-7 px-2.5 text-xs"
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </Button>
          ))}
        </div>
        <div className="relative ml-auto w-full sm:w-64">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-8 pl-8 text-xs"
            placeholder="Search by document or project…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {isLoading && (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-3/4" />
        </div>
      )}

      {!isLoading && isError && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
          <p className="text-sm text-destructive">
            Couldn't load the job list.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={() => void refetch()}
          >
            Try again
          </Button>
        </div>
      )}

      {!isLoading && !isError && visible.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconSparkles />
            </EmptyMedia>
            <EmptyTitle>
              {all.length === 0
                ? "No documents have been read yet"
                : "Nothing matches that"}
            </EmptyTitle>
            <EmptyDescription>
              {all.length === 0
                ? "Attach an audit, an email or a distributor quote to a project and press Analyse — it'll show up here while it's read."
                : "Try a different filter or search term."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {!isLoading && !isError && visible.length > 0 && (
        <div className="flex flex-col gap-2">
          {visible.map((job) => (
            <AnalysisJobRow
              key={job.id}
              job={job}
              onReview={setReviewJob}
              context={
                job.projectId ? (
                  <Link
                    to="/quote/$projectId"
                    params={{ projectId: String(job.projectId) }}
                    className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    {job.projectName ?? `Project ${job.projectId}`}
                  </Link>
                ) : (
                  <Badge variant="outline" className="text-[10px]">
                    Not yet a project
                  </Badge>
                )
              }
            />
          ))}
        </div>
      )}

      {/* No Apply here: the costing sheet lives in the intake form, so this
          reads out the findings rather than offering a button that couldn't
          do anything from this page. */}
      <AnalysisResultDialog
        job={reviewJob}
        onClose={() => setReviewJob(null)}
        applyHint="Open the project's form to add these to the costing sheet."
      />

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear finished jobs?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the {totals.finished} finished{" "}
              {totals.finished === 1 ? "entry" : "entries"} from this list.
              Anything still waiting or being read is left alone, and no
              document or quote is affected — only this history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                clearMut.mutate();
              }}
              disabled={clearMut.isPending}
            >
              {clearMut.isPending && (
                <IconLoader2 className="size-4 animate-spin" />
              )}
              Clear
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
