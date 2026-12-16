/**
 * src/components/analysis/analysis-queue-panel.tsx
 *
 * What the estimator sees while their documents are being read.
 *
 * The brief was complete transparency — what is happening, why, and how — so
 * this deliberately does more than spin:
 *
 *  • every row names the phase it is in, in plain English;
 *  • "What's happening" expands into a timestamped timeline where each phase
 *    also explains **why** it exists (a 40-second pause is only alarming when
 *    nothing says what it's for);
 *  • elapsed time is always visible, because the honest answer to "how long"
 *    is "it depends on the document";
 *  • a finished row says what it found and never touches the quote by itself;
 *  • a failed row shows the real reason, not "something went wrong".
 *
 * It is also honest about the one real limitation of a queue with no
 * background worker: if nobody has the app open, nothing runs. The panel says
 * that rather than showing a spinner that will never resolve.
 */

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconCircleCheck,
  IconClock,
  IconLoader2,
  IconRefresh,
  IconSparkles,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { FileTypeIcon } from "@/components/documents/file-type-icon";
import { cn } from "@/lib/utils";
import {
  ANALYSIS_STEPS,
  analysisStep,
  describeAnalysisResult,
  isActiveStatus,
  isEmptyAnalysisResult,
} from "@/lib/analysisSteps";
import {
  cancelAnalysisJob,
  deleteAnalysisJob,
  markAnalysisJobReviewed,
  retryAnalysisJob,
  type AnalysisJobView,
} from "@/services/db/analysisJobService";
import { ANALYSIS_JOBS_KEY } from "@/hooks/useAnalysisQueue";

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * A read that succeeded but found nothing is its own outcome — see
 * `isEmptyAnalysisResult`. It gets a neutral pill rather than the green one,
 * so a list of documents shows at a glance which ones actually contained a
 * job.
 */
const EMPTY_PILL = {
  label: "Nothing found",
  className: "bg-muted text-muted-foreground border-border",
};

const STATUS_PILL: Record<
  AnalysisJobView["status"],
  { label: string; className: string }
> = {
  queued: {
    label: "Waiting",
    className: "bg-muted text-muted-foreground border-border",
  },
  running: {
    label: "Reading",
    className: "bg-amber-50 text-amber-700 border-amber-200",
  },
  succeeded: {
    label: "Ready to review",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  failed: {
    label: "Couldn't read",
    className: "bg-red-50 text-red-700 border-red-200",
  },
  cancelled: {
    label: "Stopped",
    className: "bg-muted text-muted-foreground border-border",
  },
};

/**
 * The timeline. Every phase the job has entered, when, and why it exists —
 * plus the phases still ahead, greyed out, so the length of the process is
 * never a surprise.
 */
function StepTimeline({ job }: { job: AnalysisJobView }) {
  const reached = new Set(job.steps.map((s) => s.key));
  const entryFor = (key: string) => job.steps.find((s) => s.key === key);
  const visible = ANALYSIS_STEPS.filter(
    (s) => s.key !== "failed" || job.status === "failed",
  ).filter((s) => s.key !== "queued");

  return (
    <ol className="mt-2 flex flex-col gap-2 border-l pl-4">
      {visible.map((step) => {
        const entry = entryFor(step.key);
        const isCurrent = job.step === step.key && isActiveStatus(job.status);
        const isDone = reached.has(step.key) && !isCurrent;
        return (
          <li key={step.key} className="relative">
            <span
              className={cn(
                "absolute -left-[21px] top-1.5 size-2 rounded-full ring-2 ring-background",
                isCurrent
                  ? "bg-amber-500"
                  : isDone
                    ? "bg-emerald-500"
                    : "bg-border",
              )}
            />
            <div className="flex items-baseline justify-between gap-3">
              <p
                className={cn(
                  "text-xs",
                  isCurrent
                    ? "font-medium text-foreground"
                    : isDone
                      ? "text-foreground"
                      : "text-muted-foreground",
                )}
              >
                {isDone ? step.done : step.label}
                {isCurrent && (
                  <IconLoader2 className="ml-1.5 inline size-3 animate-spin text-amber-600" />
                )}
              </p>
              {entry && (
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                  {fmtClock(entry.at)}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              {step.why}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * One document's state. Exported so the Background jobs page renders the same
 * row as the inline panels — a job that looked different depending on where
 * you saw it would be its own small bug.
 */
export function AnalysisJobRow({
  job,
  onReview,
  /** Extra line under the filename — the page uses it for the project. */
  context,
}: {
  job: AnalysisJobView;
  onReview?: (job: AnalysisJobView) => void;
  context?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const active = isActiveStatus(job.status);
  const step = analysisStep(job.step);
  const empty = job.status === "succeeded" && isEmptyAnalysisResult(job.result);
  const pill = empty ? EMPTY_PILL : STATUS_PILL[job.status];

  const invalidate = () =>
    qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });

  const retry = useMutation({
    mutationFn: () => retryAnalysisJob({ data: job.id }),
    onSuccess: () => {
      invalidate();
      toast.success("Queued again", {
        description: `${job.filename} will be read again shortly.`,
      });
    },
    onError: () => toast.error("Couldn't queue that document again."),
  });

  const cancel = useMutation({
    mutationFn: () => cancelAnalysisJob({ data: job.id }),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: () => deleteAnalysisJob({ data: job.id }),
    onSuccess: () => {
      invalidate();
      toast.success("Removed from the list", {
        description: `${job.filename} — the document itself is untouched.`,
      });
    },
    onError: () => toast.error("Couldn't remove that entry."),
  });

  const review = useMutation({
    mutationFn: () => markAnalysisJobReviewed({ data: job.id }),
    onSuccess: invalidate,
  });

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-start gap-3 p-3">
        <FileTypeIcon filename={job.filename} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-medium">{job.filename}</p>
            <Badge
              variant="outline"
              className={cn("text-[10px]", pill.className)}
            >
              {pill.label}
            </Badge>
            {job.attempts > 1 && job.status !== "succeeded" && (
              <span className="text-[10px] text-muted-foreground">
                attempt {job.attempts} of {job.maxAttempts}
              </span>
            )}
            {context}
            {/* Removes just this entry. The document, and anything already
                added to the quote from it, are untouched. */}
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Remove ${job.filename} from the list`}
              title="Remove this entry. The document itself isn't deleted."
              className="ml-auto size-6 shrink-0 text-muted-foreground hover:text-destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconTrash className="size-3.5" />
              )}
            </Button>
          </div>

          {/* What is happening right now, in one line. */}
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            {active && (
              <IconLoader2 className="size-3 shrink-0 animate-spin text-amber-600" />
            )}
            {job.status === "succeeded" && (
              <IconCircleCheck
                className={cn(
                  "size-3 shrink-0",
                  empty ? "text-muted-foreground" : "text-emerald-600",
                )}
              />
            )}
            {job.status === "failed" && (
              <IconAlertTriangle className="size-3 shrink-0 text-red-600" />
            )}
            <span className="min-w-0 truncate">
              {job.status === "succeeded" && job.result
                ? empty
                  ? describeAnalysisResult(job.result)
                  : `Found ${describeAnalysisResult(job.result)}`
                : job.status === "failed"
                  ? (job.error ?? step.label)
                  : step.label}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1 font-mono text-[10px]">
              <IconClock className="size-3" />
              {fmtElapsed(job.elapsedMs)}
            </span>
          </p>

          {active && (
            <Progress
              value={job.progress}
              className="mt-2 h-1"
              aria-label={`${job.filename}: ${step.label}`}
            />
          )}

          <div className="mt-2 flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {open ? (
                <IconChevronDown className="size-3" />
              ) : (
                <IconChevronRight className="size-3" />
              )}
              What's happening
            </button>

            {job.status === "succeeded" && onReview && (
              <Button
                size="sm"
                variant={job.reviewedAt || empty ? "ghost" : "default"}
                className="ml-auto h-6 gap-1 px-2 text-[11px]"
                onClick={() => {
                  onReview(job);
                  if (!job.reviewedAt) review.mutate();
                }}
              >
                <IconSparkles className="size-3" />
                {empty ? "See why" : job.reviewedAt ? "Review again" : "Review"}
              </Button>
            )}
            {job.status === "failed" && (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-6 gap-1 px-2 text-[11px]"
                disabled={retry.isPending}
                onClick={() => retry.mutate()}
              >
                <IconRefresh className="size-3" />
                Try again
              </Button>
            )}
            {active && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-6 gap-1 px-2 text-[11px] text-muted-foreground"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                <IconX className="size-3" />
                Stop
              </Button>
            )}
          </div>

          {open && <StepTimeline job={job} />}
        </div>
      </div>
    </div>
  );
}

export function AnalysisQueuePanel({
  jobs,
  isLoading,
  onReview,
  /** Rendered above the list — e.g. an "Analyse all" button. */
  action,
  className,
}: {
  jobs: AnalysisJobView[];
  isLoading: boolean;
  onReview?: (job: AnalysisJobView) => void;
  action?: React.ReactNode;
  className?: string;
}) {
  if (isLoading) {
    return (
      <div className={cn("flex flex-col gap-2", className)}>
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (jobs.length === 0) return null;

  const active = jobs.filter((j) => isActiveStatus(j.status)).length;
  const ready = jobs.filter(
    (j) =>
      j.status === "succeeded" &&
      !j.reviewedAt &&
      !isEmptyAnalysisResult(j.result),
  ).length;
  const empty = jobs.filter(
    (j) => j.status === "succeeded" && isEmptyAnalysisResult(j.result),
  ).length;
  const failed = jobs.filter((j) => j.status === "failed").length;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-xs font-medium">
          <IconSparkles className="size-3.5 text-muted-foreground" />
          Document analysis
        </p>
        {active > 0 && (
          <Badge
            variant="outline"
            className="border-amber-200 bg-amber-50 text-[10px] text-amber-700"
          >
            {active} in progress
          </Badge>
        )}
        {ready > 0 && (
          <Badge
            variant="outline"
            className="border-emerald-200 bg-emerald-50 text-[10px] text-emerald-700"
          >
            {ready} ready to review
          </Badge>
        )}
        {empty > 0 && (
          <Badge variant="outline" className="text-[10px]">
            {empty} with nothing to price
          </Badge>
        )}
        {failed > 0 && (
          <Badge
            variant="outline"
            className="border-red-200 bg-red-50 text-[10px] text-red-700"
          >
            {failed} couldn't be read
          </Badge>
        )}
        {action && <div className="ml-auto">{action}</div>}
      </div>

      <div className="flex flex-col gap-2">
        {jobs.map((job) => (
          <AnalysisJobRow key={job.id} job={job} onReview={onReview} />
        ))}
      </div>

      {/* The one real limitation of a queue with no background worker. */}
      {active > 0 && (
        <p className="text-[11px] text-muted-foreground">
          Documents are read one at a time, and only while this app is open —
          leaving the tab open keeps the queue moving. Nothing is added to the
          quote until you review it.
        </p>
      )}
    </div>
  );
}
