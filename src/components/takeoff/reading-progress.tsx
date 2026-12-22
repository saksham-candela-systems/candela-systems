import { IconAlertTriangle, IconLoader2 } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { LIGHTING_STATUS_LABEL } from "@/hooks/useLightingTakeoff";
import type { ReadingProgress } from "@/server/takeoff/lightingPackage";
import {
  type LightingJobState,
  listPageDispositions,
} from "@/services/db/lightingTakeoffService";

const ago = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(iso).toLocaleString();
};

const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;

const TASK_LABEL: Record<string, string> = {
  index: "Sheet index (scans)",
  schedule: "Fixture schedules",
  plan: "Lighting plans",
  legend: "Trade legends",
  devices: "Device sheets",
};

/** Honest reading progress: stage, tasks, attempts, heartbeat and timings. */
export function ReadingProgressPanel({
  status,
  progress,
  job,
  stalled,
  message,
  pagesDone,
  pagesTotal,
  processing,
  startedAt,
}: {
  /** Run start (ISO): wall-clock elapsed is measured from it. */
  startedAt?: string;
  status: string;
  progress: ReadingProgress | null;
  job: LightingJobState | null;
  stalled: boolean;
  message: string | null;
  pagesDone: number;
  pagesTotal: number;
  processing: boolean;
}) {
  const vis = progress?.visual;
  const nat = progress?.native;
  const visTotal = vis
    ? vis.done + vis.failed + vis.waiting + vis.remaining
    : 0;
  const natPct = nat?.total ? (nat.done / nat.total) * 100 : 0;
  const visPct = visTotal
    ? ((vis?.done ?? 0) + (vis?.failed ?? 0)) / visTotal
    : 0;
  const pct =
    vis?.planned && visTotal
      ? natPct * 0.4 + visPct * 60
      : pagesTotal
        ? (pagesDone / pagesTotal) * 100
        : natPct;
  const t = progress?.timings;
  return (
    <div className="flex flex-col gap-3">
      {processing && <Progress value={Math.max(3, Math.min(100, pct))} />}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {processing && <IconLoader2 className="size-3 animate-spin" />}
        <span className="font-medium text-foreground">
          {LIGHTING_STATUS_LABEL[progress?.stage ?? status] ?? status}
        </span>
        <span>· {message ?? progress?.message ?? "Working…"}</span>
      </div>
      <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Text pages (rules)"
          value={
            nat
              ? `${nat.done} of ${nat.total}`
              : `${pagesDone} of ${pagesTotal || "?"}`
          }
          hint={
            progress?.currentFile ? `Now: ${progress.currentFile}` : undefined
          }
        />
        <Stat
          label="Picture tasks (AI)"
          value={
            vis?.planned
              ? `${vis.done} done · ${vis.remaining} left`
              : "Planned after text is read"
          }
          hint={
            vis?.planned
              ? [
                  progress?.scheduler && processing
                    ? `${progress.scheduler.active} running · ${progress.scheduler.queued} queued (max ${progress.scheduler.concurrency} at once)`
                    : null,
                  vis.waiting ? `${vis.waiting} waiting to retry` : null,
                  vis.failed ? `${vis.failed} failed` : null,
                  `${vis.excluded} sheet(s) not relevant`,
                  vis.uncertain ? `${vis.uncertain} uncertain (read)` : null,
                  vis.review ? `${vis.review} to review (not auto-read)` : null,
                  progress?.manifest
                    ? `plan: ${progress.manifest.byDecision.ai} AI · ${progress.manifest.byDecision.native} native · ${progress.manifest.byDecision.cached} reused · ${progress.manifest.byDecision.review} review · ${progress.manifest.byDecision.skip} skipped`
                    : null,
                  t?.aiInputBytes
                    ? `${(t.aiInputBytes / 1e6).toFixed(1)} MB sent to AI`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
        />
        <Stat
          label="Worker"
          value={
            job
              ? `${job.status}${job.attempts ? ` · retry ${job.attempts} of 5` : ""}`
              : "—"
          }
          hint={
            job
              ? `Heartbeat ${ago(job.heartbeatAt)} · ${job.stepsDone} steps`
              : undefined
          }
        />
        <Stat
          label="Last saved progress"
          value={ago(progress?.lastCommitAt ?? job?.progressAt)}
          hint={
            progress?.nextRetryAt
              ? `Next retry ${new Date(progress.nextRetryAt).toLocaleTimeString()}`
              : progress
                ? `${progress.aiCalls} AI attempt(s) sent${progress.aiReserved !== undefined ? ` · ${progress.aiReserved} of ${progress.aiLimit ?? "?"} reserved` : ""}`
                : undefined
          }
        />
      </div>
      {vis?.planned && Object.keys(vis.byTask).length > 0 && (
        <div className="flex flex-wrap gap-2">
          {Object.entries(vis.byTask).map(([k, x]) => (
            <Badge key={k} variant="outline" className="font-normal">
              {TASK_LABEL[k] ?? k}: {x.done}/
              {x.done + x.failed + x.waiting + x.remaining}
              {x.failed ? ` · ${x.failed} failed` : ""}
              {x.waiting ? ` · ${x.waiting} waiting` : ""}
            </Badge>
          ))}
        </div>
      )}
      {t && (
        <p className="text-xs text-muted-foreground">
          {startedAt && (
            <>
              Elapsed (wall clock) since start:{" "}
              <span className="font-medium text-foreground">
                {elapsed(startedAt, progress?.lastCommitAt ?? null, processing)}
              </span>
              .{" "}
            </>
          )}
          Accumulated work (summed across parallel tasks, so it can exceed the
          elapsed time) — download {secs(t.download)}, PDF open{" "}
          {secs(t.pdfOpen)}, text {secs(t.text)}, graphics {secs(t.graphics)},
          page subsets {secs(t.subset)}, AI {secs(t.ai)}, database {secs(t.db)}.
        </p>
      )}
      {stalled && processing && (
        <Alert variant="destructive">
          <IconAlertTriangle className="size-4" />
          <AlertTitle>No progress for over 10 minutes</AlertTitle>
          <AlertDescription>
            The reader has not saved new work recently. Cancel reading and then
            Resume — saved pages are kept.
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function elapsed(start: string, lastCommit: string | null, live: boolean) {
  const end = live ? Date.now() : Date.parse(lastCommit ?? "") || Date.now();
  const ms = Math.max(0, end - Date.parse(start));
  const m = Math.floor(ms / 60_000);
  const sec = Math.round((ms % 60_000) / 1000);
  return m >= 60
    ? `${Math.floor(m / 60)} h ${m % 60} min`
    : `${m} min ${sec} s`;
}

function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-md border p-2">
      <div className="text-muted-foreground">{label}</div>
      <div className="font-medium tabular-nums">{value}</div>
      {hint && <div className="text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** Every page's disposition: text read, picture read, device triage. */
export function PageDispositionsCard({
  projectId,
  takeoffId,
}: {
  projectId: number;
  takeoffId: number;
}) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["lighting-page-dispositions", projectId, takeoffId],
    queryFn: () => listPageDispositions({ data: { projectId, takeoffId } }),
    enabled: open,
  });
  return (
    <Card className="mt-4">
      <CardHeader className="flex flex-row items-center gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle className="text-base font-medium">
            Page dispositions
          </CardTitle>
          <CardDescription>
            What happened to every stored page: text, picture reading and
            whether it was sent to the device reader (with the reason).
          </CardDescription>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Hide" : "Show pages"}
        </Button>
      </CardHeader>
      {open && (
        <CardContent className="p-0">
          {q.isLoading ? (
            <p className="p-4 text-sm text-muted-foreground">Loading…</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Page</TableHead>
                  <TableHead>Sheet</TableHead>
                  <TableHead>Text</TableHead>
                  <TableHead>Picture</TableHead>
                  <TableHead>Device reader</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(q.data ?? []).map((p) => (
                  <TableRow key={`${p.fileSha}:${p.page}`}>
                    <TableCell className="tabular-nums">{p.page}</TableCell>
                    <TableCell>{p.sheet ?? "—"}</TableCell>
                    <TableCell className="text-xs">
                      {p.text === "read"
                        ? "Read"
                        : p.text === "skipped"
                          ? "Skipped (administrative)"
                          : "No text layer"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {p.picture ?? "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {p.devices ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      )}
    </Card>
  );
}
