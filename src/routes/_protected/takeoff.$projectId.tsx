/**
 * Drawing Takeoff for one project.
 *
 *   /takeoff/12            → list of takeoffs (or setup when there are none)
 *   /takeoff/12?setup=1    → start a new takeoff
 *   /takeoff/12?run=5      → processing + review workspace for run 5
 *
 * Reached from the project's Documents card ("Drawing Takeoff") and from the
 * Lumen panel on the quote ("Create a drawing-based estimate").
 */
import { cn } from "@/lib/utils";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { IconArrowLeft, IconPlus } from "@tabler/icons-react";
import { useState } from "react";
import { TakeoffProgress } from "@/components/takeoff/takeoff-progress";
import { TakeoffReview } from "@/components/takeoff/takeoff-review";
import { LightingPackageSetup } from "@/components/takeoff/lighting-package-setup";
import { LightingTakeoffView } from "@/components/takeoff/lighting-takeoff-view";
import { TakeoffSetup } from "@/components/takeoff/takeoff-setup";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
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
  PROCESSING_STATUSES,
  RUN_STATUS_LABEL,
  useTakeoffDriver,
  useTakeoffRuns,
  useTakeoffWorkspace,
} from "@/hooks/useTakeoff";
import {
  LIGHTING_STATUS_LABEL,
  useLightingTakeoffs,
} from "@/hooks/useLightingTakeoff";
import { DISCIPLINE_LABEL, type Discipline } from "@/lib/takeoff/types";

type Search = {
  run?: number;
  setup?: number;
  base?: number;
  lighting?: number;
};

export const Route = createFileRoute("/_protected/takeoff/$projectId")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    run:
      Number.isInteger(Number(s.run)) && Number(s.run) > 0
        ? Number(s.run)
        : undefined,
    setup: s.setup ? 1 : undefined,
    base:
      Number.isInteger(Number(s.base)) && Number(s.base) > 0
        ? Number(s.base)
        : undefined,
    lighting:
      Number.isInteger(Number(s.lighting)) && Number(s.lighting) > 0
        ? Number(s.lighting)
        : undefined,
  }),
  component: TakeoffPage,
});

function TakeoffPage() {
  const { projectId: pid } = Route.useParams();
  const search = Route.useSearch();
  const projectId = Number(pid);
  const navigate = useNavigate();
  const runs = useTakeoffRuns(projectId);
  const lightingRuns = useLightingTakeoffs(projectId);
  const [lightingOnly, setLightingOnly] = useState(true);
  const go = (s: Search) =>
    navigate({
      to: "/takeoff/$projectId",
      params: { projectId: pid },
      search: s,
    });

  // One estimate opens straight into its workbook (own compact toolbar).
  if (search.lighting !== undefined)
    return (
      <div data-flush className="flex h-full min-h-0 flex-col">
        <LightingTakeoffView
          projectId={projectId}
          takeoffId={search.lighting}
          onAllTakeoffs={() => go({})}
        />
      </div>
    );

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to="/quote/$projectId"
          params={{ projectId: pid }}
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "-ml-2",
          )}
        >
          <IconArrowLeft className="size-4" /> Back to quote
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          Drawing Takeoff
        </h1>
        {(search.run || search.lighting) && (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => go({})}
          >
            All takeoffs
          </Button>
        )}
      </div>

      {search.lighting !== undefined ? (
        <LightingTakeoffView
          projectId={projectId}
          takeoffId={search.lighting}
        />
      ) : search.setup ||
        (search.run === undefined &&
          runs.data?.length === 0 &&
          lightingRuns.data?.length === 0) ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3 rounded-md border bg-card p-3">
            <Switch
              id="lighting-only"
              checked={lightingOnly && !search.base}
              disabled={!!search.base}
              onCheckedChange={setLightingOnly}
            />
            <Label
              htmlFor="lighting-only"
              className="flex flex-col items-start gap-1"
            >
              <span>Lighting fixtures only</span>
              <span className="text-xs font-normal text-muted-foreground">
                Upload a whole bid package (folder or .zip) and get the lighting
                fixture estimate. Turn off for the full multi-trade takeoff.
              </span>
            </Label>
          </div>
          {lightingOnly && !search.base ? (
            <LightingPackageSetup
              projectId={projectId}
              onCreated={(id) => go({ lighting: id })}
            />
          ) : (
            <TakeoffSetup
              projectId={projectId}
              baseRunId={search.base ?? null}
              onCreated={(id) => go({ run: id })}
            />
          )}
        </div>
      ) : search.run !== undefined ? (
        <RunView
          projectId={projectId}
          runId={search.run}
          onNewRevision={() => go({ setup: 1, base: search.run })}
        />
      ) : runs.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : runs.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load takeoffs</AlertTitle>
          <AlertDescription>
            {runs.error instanceof Error ? runs.error.message : "Unknown error"}
          </AlertDescription>
        </Alert>
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base font-medium">
              Takeoffs for this project
            </CardTitle>
            <Button size="sm" onClick={() => go({ setup: 1 })}>
              <IconPlus className="size-4" /> New takeoff
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <Table className="[&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Revision of</TableHead>
                  <TableHead>Applied</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(runs.data ?? []).map((r) => (
                  <TableRow
                    key={r.id}
                    className="cursor-pointer transition-colors"
                    onClick={() => go({ run: r.id })}
                  >
                    <TableCell className="font-medium">{r.id}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          r.status === "failed"
                            ? "destructive"
                            : r.status === "ready"
                              ? "default"
                              : "secondary"
                        }
                      >
                        {RUN_STATUS_LABEL[r.status] ?? r.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm">
                      {(JSON.parse(r.disciplines) as Discipline[])
                        .map((d) => DISCIPLINE_LABEL[d])
                        .join(", ")}
                    </TableCell>
                    <TableCell className="text-sm">
                      {new Date(r.createdAt).toLocaleString()} ·{" "}
                      {r.createdBy ?? ""}
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.baseRunId ? `#${r.baseRunId}` : "—"}
                    </TableCell>
                    <TableCell className="text-sm">
                      {r.appliedAt
                        ? new Date(r.appliedAt).toLocaleDateString()
                        : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
      {search.run === undefined &&
        search.lighting === undefined &&
        !search.setup &&
        (lightingRuns.data?.length ?? 0) > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base font-medium">
                Lighting fixture takeoffs
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table className="[&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Files</TableHead>
                    <TableHead>Started</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(lightingRuns.data ?? []).map((r) => (
                    <TableRow
                      key={r.id}
                      className="cursor-pointer transition-colors"
                      onClick={() => go({ lighting: r.id })}
                    >
                      <TableCell className="font-medium">{r.id}</TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            r.status === "failed"
                              ? "destructive"
                              : r.status === "ready"
                                ? "default"
                                : "secondary"
                          }
                        >
                          {LIGHTING_STATUS_LABEL[r.status] ?? r.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{r.fileCount}</TableCell>
                      <TableCell className="text-sm">
                        {new Date(r.createdAt).toLocaleString()} ·{" "}
                        {r.createdBy ?? ""}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
    </div>
  );
}

function RunView({
  projectId,
  runId,
  onNewRevision,
}: {
  projectId: number;
  runId: number;
  onNewRevision: () => void;
}) {
  const ws = useTakeoffWorkspace(projectId, runId);
  const driver = useTakeoffDriver(projectId, runId, ws.data?.run.status);
  const [showSheets, setShowSheets] = useState(false);

  if (ws.isLoading) return <Skeleton className="h-64 w-full" />;
  // A failed background refresh keeps already loaded data on screen.
  if (!ws.data)
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not read this saved takeoff</AlertTitle>
        <AlertDescription>
          {ws.error instanceof Error ? ws.error.message : "Unknown error"}
        </AlertDescription>
      </Alert>
    );
  const data = ws.data;
  const processing = PROCESSING_STATUSES.includes(data.run.status);
  const reviewable =
    ["ready", "partial", "failed", "blocked"].includes(data.run.status) ||
    data.rows.length > 0;

  return (
    <div className="flex flex-col gap-4">
      <TakeoffProgress
        ws={data}
        projectId={projectId}
        driver={driver}
        compact={!processing && !showSheets && reviewable}
      />
      {!processing && reviewable && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => setShowSheets((v) => !v)}
        >
          {showSheets
            ? "Hide sheet list"
            : `Show sheet inventory (${data.sheets.length})`}
        </Button>
      )}
      {reviewable ? (
        <TakeoffReview
          ws={data}
          projectId={projectId}
          onNewRevision={onNewRevision}
        />
      ) : processing ? null : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No estimate rows</EmptyTitle>
            <EmptyDescription>
              The takeoff did not produce rows. Retry the failed sheets above.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
