/**
 * Processing status by sheet. Progress counts finished stage steps — it only
 * moves when real work is checkpointed — and every failed or unread sheet is
 * listed with its reason and a retry.
 */
import { useMutation } from "@tanstack/react-query";
import {
  IconPlayerPause,
  IconPlayerPlay,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { CATEGORY_LABEL, parseErrorInfo } from "@/lib/takeoff/aiErrors";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  RUN_STATUS_LABEL,
  sheetProgress,
  type TakeoffWorkspace,
  useInvalidateTakeoff,
} from "@/hooks/useTakeoff";
import {
  cancelTakeoffRun,
  retryTakeoff,
  testTakeoffAi,
  updateRetiredTakeoffModels,
} from "@/services/db/takeoffService";

const STEP_BADGE: Record<
  string,
  "default" | "secondary" | "destructive" | "outline"
> = {
  done: "secondary",
  pending: "outline",
  failed: "destructive",
  skipped: "outline",
  blocked: "outline",
};

function skippedPageNotes(provenance: string) {
  try {
    const p = JSON.parse(provenance) as {
      legend?: { skippedReason?: string };
      plan?: { skippedReason?: string };
    };
    return [p.legend?.skippedReason, p.plan?.skippedReason]
      .filter(Boolean)
      .join(" ");
  } catch {
    return "";
  }
}

export function TakeoffProgress({
  ws,
  projectId,
  driver,
  compact,
  onOpenSheet,
}: {
  ws: TakeoffWorkspace;
  projectId: number;
  driver: {
    log: { id: number; at: Date; text: string }[];
    paused: boolean;
    setPaused: (b: boolean) => void;
    processing: boolean;
  };
  compact?: boolean;
  onOpenSheet?: (sheetId: number) => void;
}) {
  const invalidate = useInvalidateTakeoff(projectId, ws.run.id);
  const p = sheetProgress(ws.sheets, ws.run.status === "blocked");
  const failed = ws.sheets.filter((s) =>
    [s.indexStatus, s.legendStatus, s.planStatus].includes("failed"),
  );
  const partial = ws.sheets.filter((s) => s.planStatus === "done" && s.error);
  const fname = new Map(ws.files.map((f) => [f.id, f.filename]));
  const rootError = parseErrorInfo(ws.run.errorDetail);
  const connection = useMutation({ mutationFn: () => testTakeoffAi() });
  const updateModels = useMutation({
    mutationFn: () => updateRetiredTakeoffModels(),
    onSuccess: () => {
      invalidate();
      connection.reset();
      toast.success(
        "Retired model settings updated. Prompt text and token limits preserved.",
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const retired = ws.aiStages.some((s) => s.retiredReplacement);

  const retry = useMutation({
    mutationFn: (sheetId: number | null) =>
      retryTakeoff({ data: { projectId, runId: ws.run.id, sheetId } }),
    onSuccess: () => {
      driver.setPaused(false);
      invalidate();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Retry failed"),
  });
  const cancel = useMutation({
    mutationFn: () =>
      cancelTakeoffRun({ data: { projectId, runId: ws.run.id } }),
    onSuccess: invalidate,
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base font-medium">
          Processing
          <Badge
            variant={
              ["failed", "blocked"].includes(ws.run.status)
                ? "destructive"
                : ws.run.status === "ready"
                  ? "default"
                  : "secondary"
            }
          >
            {RUN_STATUS_LABEL[ws.run.status] ?? ws.run.status}
          </Badge>
        </CardTitle>
        <CardDescription>
          {ws.sheets.length} page(s) · {p.done} successful · {p.skipped} not
          applicable · {p.failed} failed · {p.blocked} blocked · {p.pending}{" "}
          pending ({p.total} steps)
          {driver.processing &&
            " · processing runs while this page is open; closing it pauses the takeoff and reopening resumes it"}
        </CardDescription>
        <CardAction className="flex gap-2">
          {driver.processing && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => driver.setPaused(!driver.paused)}
            >
              {driver.paused ? (
                <IconPlayerPlay className="size-4" />
              ) : (
                <IconPlayerPause className="size-4" />
              )}
              {driver.paused ? "Resume" : "Pause"}
            </Button>
          )}
          {driver.processing && (
            <Button size="sm" variant="outline" onClick={() => cancel.mutate()}>
              <IconX className="size-4" /> Cancel
            </Button>
          )}
          {(failed.length > 0 ||
            ["failed", "blocked", "cancelled"].includes(ws.run.status)) && (
            <Button
              size="sm"
              variant="outline"
              disabled={retry.isPending || retired}
              onClick={() => retry.mutate(null)}
            >
              <IconRefresh className="size-4" /> Retry failed & resume
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Progress value={p.pct} />
        <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
          <p className="font-medium">Drawing analysis AI settings</p>
          {ws.aiStages.map((s) => (
            <p key={s.key}>
              {s.label}: <code>{s.model}</code> ·{" "}
              {s.source === "default" ? "Default" : "Saved override"}
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={connection.isPending}
              onClick={() => connection.mutate()}
            >
              {connection.isPending
                ? "Testing models and PDF access…"
                : "Test AI connection"}
            </Button>
            {retired && (
              <Button
                size="sm"
                disabled={updateModels.isPending}
                onClick={() => updateModels.mutate()}
              >
                Update retired model
              </Button>
            )}
          </div>
          {connection.isError && (
            <p role="alert">
              Could not test the connection: {connection.error.message}
            </p>
          )}
          {connection.data && (
            <output>
              {connection.data.ok
                ? "All three stage models passed the access and PDF checks. You can resume the takeoff."
                : connection.data.error?.message}
              {connection.data.stages
                .filter((s) => !s.ok)
                .map((s) => (
                  <p key={s.key}>
                    {s.label}: {s.error?.category} ·{" "}
                    {s.error?.requestId ?? "No request ID"}
                  </p>
                ))}
            </output>
          )}
        </div>
        {!ws.aiKeyPresent && (
          <Alert variant="destructive">
            <AlertTitle>AI is not configured</AlertTitle>
            <AlertDescription>
              The drawings cannot be read until the workspace AI key is
              available. No sample data is substituted.
            </AlertDescription>
          </Alert>
        )}
        {ws.run.error && (
          <Alert variant="destructive">
            <AlertTitle>The takeoff stopped</AlertTitle>
            <AlertDescription>{ws.run.error}</AlertDescription>
          </Alert>
        )}
        {!rootError && (failed.length > 0 || partial.length > 0) && (
          <Alert variant="destructive">
            <AlertTitle>
              {failed.length + partial.length} sheet(s) not fully read
            </AlertTitle>
            <AlertDescription>
              Quantities from these sheets are missing or incomplete — they are
              not zero.
            </AlertDescription>
          </Alert>
        )}
        <Collapsible defaultOpen={!compact} className="rounded-md border p-3">
          <CollapsibleTrigger className="cursor-pointer text-sm font-medium">
            Page coverage and review notes
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Page</TableHead>
                  <TableHead>Sheet</TableHead>
                  <TableHead>Title</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead>Index</TableHead>
                  <TableHead>Legend</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead>Note</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {ws.sheets.map((s) => {
                  const bad =
                    [s.indexStatus, s.legendStatus, s.planStatus].includes(
                      "failed",
                    ) ||
                    (s.planStatus === "done" && s.error);
                  return (
                    <TableRow
                      key={s.id}
                      className="cursor-pointer transition-colors"
                      onClick={() => onOpenSheet?.(s.id)}
                    >
                      <TableCell className="text-xs text-muted-foreground">
                        {ws.files.length > 1 ? `${fname.get(s.fileId)} p` : "p"}
                        {s.pageNumber}
                      </TableCell>
                      <TableCell className="font-medium">
                        {s.sheetLabel ?? "—"}
                      </TableCell>
                      <TableCell className="max-w-64 truncate text-sm">
                        {s.title ?? "—"}
                      </TableCell>
                      <TableCell className="text-xs">
                        {s.kind ?? "—"}
                        {s.scaleNone ? " · Scale: None" : ""}
                      </TableCell>
                      {(
                        [
                          ["index", s.indexStatus],
                          ["legend", s.legendStatus],
                          ["plan", s.planStatus],
                        ] as const
                      ).map(([stage, st]) => (
                        <TableCell key={stage}>
                          <Badge variant={STEP_BADGE[st] ?? "outline"}>
                            {st === "pending" && ws.run.status === "blocked"
                              ? "blocked"
                              : st}
                          </Badge>
                        </TableCell>
                      ))}
                      <TableCell className="max-w-72 text-xs text-muted-foreground">
                        {(rootError?.scope === "configuration"
                          ? "See run-wide configuration error above."
                          : s.error) ??
                          (skippedPageNotes(s.provenance) ||
                            (s.fromCache
                              ? "reused earlier reading (same file and page)"
                              : ""))}
                      </TableCell>
                      <TableCell>
                        {bad && !rootError && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              retry.mutate(s.id);
                            }}
                          >
                            Retry
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CollapsibleContent>
        </Collapsible>
        <Collapsible className="rounded-md border p-3 text-xs">
          <CollapsibleTrigger className="cursor-pointer font-medium">
            Technical diagnostics and stage provenance
          </CollapsibleTrigger>
          <CollapsibleContent>
            {rootError && (
              <p className="mt-2">
                {CATEGORY_LABEL[rootError.category]} · {rootError.stage} ·{" "}
                {rootError.model} · attempts {rootError.attempts} · HTTP{" "}
                {rootError.status ?? "—"} ·{" "}
                {rootError.requestId ?? "No request ID"} · {rootError.at}
              </p>
            )}
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap">
              {ws.run.diagnostics}
            </pre>
            {ws.sheets.map((s) => (
              <div key={s.id} className="mt-2 border-t pt-2">
                Page {s.pageNumber}
                <pre className="overflow-auto whitespace-pre-wrap">
                  {s.errorDetail || s.provenance}
                </pre>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
        {driver.log.length > 0 && (
          <div className="flex max-h-32 flex-col gap-1 overflow-auto rounded-md bg-muted p-2">
            {driver.log.map((l) => (
              <p key={l.id} className="text-xs text-muted-foreground">
                {l.at.toLocaleTimeString()} — {l.text}
              </p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
