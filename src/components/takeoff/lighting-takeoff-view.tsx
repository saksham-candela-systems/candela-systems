/**
 * Review workspace for one lighting-fixture package takeoff: progress, file
 * classification, estimate lines with drawing evidence, fixture schedule
 * counts, review flags and the rate/percentage settings. Export builds the
 * xlsx with the shared writer.
 */
import { EstimatingPanel } from "@/components/takeoff/estimating-panel";
import { VendorPackagesPanel } from "@/components/vendor/vendor-packages-panel";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { NativeRefreshBanner } from "@/components/takeoff/native-refresh-banner";
import {
  useTakeoffWorkbook,
  WorkbookBody,
  WorkbookStageBanner,
} from "@/components/takeoff/workbook-area";
import {
  EstimateWorkbook,
  PriceBookPicker,
  workbookKey,
} from "@/components/takeoff/estimate-workbook";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import {
  IconAdjustments,
  IconArrowLeft,
  IconDots,
  IconDownload,
  IconEdit,
  IconRefresh,
} from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BidReport } from "@/components/takeoff/bid-report";
import { PageEvidence } from "@/components/takeoff/lighting-evidence";
import {
  PageDispositionsCard,
  ReadingProgressPanel,
} from "@/components/takeoff/reading-progress";
import { SystemScopeCard } from "@/components/takeoff/system-scope-card";
import { ViewLinkPanel } from "@/components/takeoff/view-link-editor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ReferenceComparePanel } from "./reference-compare-panel";
import {
  LIGHTING_PROCESSING,
  LIGHTING_STATUS_LABEL,
  lightingTakeoffKey,
  useLightingDriver,
  useLightingTakeoff,
} from "@/hooks/useLightingTakeoff";
import {
  compareSheets,
  pricedLines,
  typesWithPseudo,
} from "@/lib/takeoff/lighting/build";
import {
  CONDITION_LABEL,
  type CountGroup,
  type LightingLine,
} from "@/lib/takeoff/lighting/types";
import { computeStack } from "@/lib/takeoff/lighting/workbook";
import {
  describeSource,
  PERCENT_KEYS,
  percentFromInput,
  percentToInput,
  type ProfitPolicy,
  SETTING_KEYS,
  SETTING_LABEL,
  type SettingKey,
  toLightingSettings,
} from "@/lib/takeoff/est/settingsContract";
import {
  cancelLightingTakeoff,
  decideSheetIssue,
  rebuildLightingTakeoff,
  repriceLightingTakeoff,
  updateLightingSettings,
  type LightingTakeoffView as View,
} from "@/services/db/lightingTakeoffService";

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "USD" });

export function LightingTakeoffView({
  onAllTakeoffs,
  projectId,
  takeoffId,
}: {
  projectId: number;
  takeoffId: number;
  onAllTakeoffs?: () => void;
}) {
  const q = useLightingTakeoff(projectId, takeoffId);
  const driver = useLightingDriver(projectId, takeoffId, q.data?.status);
  const qc = useQueryClient();
  const rebuild = useMutation({
    mutationFn: () =>
      rebuildLightingTakeoff({ data: { projectId, takeoffId } }),
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, takeoffId),
      }),
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not rebuild"),
  });
  const cancel = useMutation({
    mutationFn: () => cancelLightingTakeoff({ data: { projectId, takeoffId } }),
    onSuccess: () => {
      toast.success("Reading cancelled. Saved pages are kept.");
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, takeoffId),
      });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not cancel"),
  });
  const reprice = useMutation({
    mutationFn: () =>
      repriceLightingTakeoff({ data: { projectId, takeoffId } }),
    onSuccess: (r) => {
      toast.success(
        `Repriced ${r.priced} of ${r.lines} line(s) from the selected Price Book — drawings were not re-read.`,
      );
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, takeoffId),
      });
      qc.invalidateQueries({ queryKey: workbookKey(projectId, takeoffId) });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not reprice"),
  });

  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  // A failed background refresh keeps the already loaded takeoff on screen.
  if (!q.data)
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not read this saved takeoff</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>
            {q.error instanceof Error ? q.error.message : "Unknown error"}
          </span>
          <span className="text-xs">
            The saved drawings and quantities are not lost. Try again; no
            drawings are re-read.
          </span>
          <Button size="sm" variant="outline" onClick={() => q.refetch()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  const v = q.data;
  const processing = LIGHTING_PROCESSING.includes(v.status);
  const totalPages = v.files.reduce((a, f) => a + (f.pageCount ?? 0), 0);
  const donePages = v.files.reduce(
    (a, f) => a + (f.pageCount === null ? 0 : f.pagesDone),
    0,
  );
  const r = v.result;
  const blockers = r?.flags.filter((f) => f.severity === "blocker").length ?? 0;
  const reviews = r?.flags.filter((f) => f.severity === "review").length ?? 0;

  // A bid estimate opens as ONE workbook (Summary first).
  if (r?.bid)
    return (
      <BidWorkbookScreen
        view={v}
        projectId={projectId}
        processing={processing}
        driver={driver}
        donePages={donePages}
        totalPages={totalPages}
        onRebuild={() => rebuild.mutate()}
        onReprice={() => reprice.mutate()}
        onCancel={() => cancel.mutate()}
        busy={rebuild.isPending || reprice.isPending || cancel.isPending}
        onAllTakeoffs={onAllTakeoffs}
      />
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-3 sm:p-6">
      <div className="flex items-center gap-2">
        <Link
          to="/quote/$projectId"
          params={{ projectId: String(projectId) }}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <IconArrowLeft className="size-4" /> Back to quote
        </Link>
        {onAllTakeoffs && (
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={onAllTakeoffs}
          >
            All takeoffs
          </Button>
        )}
      </div>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-3">
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base font-medium">
              Bid takeoff #{v.id}
            </CardTitle>
            <CardDescription>
              Started {new Date(v.createdAt).toLocaleString()} ·{" "}
              {v.files.length} files
            </CardDescription>
          </div>
          <Badge
            variant={
              v.status === "failed" || v.status === "stopped"
                ? "destructive"
                : v.status === "ready"
                  ? "default"
                  : "secondary"
            }
          >
            {LIGHTING_STATUS_LABEL[v.status] ?? v.status}
          </Badge>
          {r && (
            <div className="flex gap-2">
              {blockers > 0 && (
                <Badge variant="destructive">{blockers} blocking</Badge>
              )}
              <Badge variant="outline">{reviews} to review</Badge>
            </div>
          )}
          <div className="ml-auto flex gap-2">
            {processing && (
              <Button
                size="sm"
                variant="outline"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                Cancel reading
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={(processing && !v.error) || rebuild.isPending}
              onClick={() => rebuild.mutate()}
            >
              <IconRefresh className="size-4" />{" "}
              {v.status === "stopped"
                ? "Resume reading"
                : v.status === "failed" || v.error
                  ? "Resume / retry failed reads"
                  : "Retry failed reads"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={v.status !== "ready" || reprice.isPending}
              onClick={() => reprice.mutate()}
              title="Apply the current Price Book and company rates to the saved quantities"
            >
              <IconRefresh className="size-4" /> Reprice
            </Button>
            {r ? (
              <a
                href={`/api/lighting-export/${v.id}`}
                download
                className={buttonVariants({ size: "sm" })}
              >
                <IconDownload className="size-4" /> Export Excel
              </a>
            ) : (
              <Button size="sm" disabled>
                <IconDownload className="size-4" /> Export Excel
              </Button>
            )}
            {r?.bid && (
              <a
                href={`/api/scope-export/${v.id}`}
                download
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                <IconDownload className="size-4" /> Scope sheet (no prices)
              </a>
            )}
          </div>
        </CardHeader>
        {(processing || v.error || driver.error || v.status === "stopped") && (
          <CardContent className="flex flex-col gap-2">
            {(processing || v.status === "stopped") && (
              <ReadingProgressPanel
                status={v.status}
                progress={v.progress}
                job={driver.job}
                stalled={driver.stalled}
                message={driver.message}
                pagesDone={donePages}
                pagesTotal={totalPages}
                processing={processing}
                startedAt={v.createdAt}
              />
            )}
            {(v.error || driver.error) && (
              <Alert variant="destructive">
                <AlertTitle>
                  {v.status === "stopped"
                    ? "Reading stopped"
                    : "Processing stopped"}
                </AlertTitle>
                <AlertDescription>
                  {v.error ?? driver.error}
                  {v.status === "stopped" &&
                    " — Saved pages are kept; Resume reading continues from them."}
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        )}
      </Card>

      {v.outdated && !processing && (
        <Alert>
          <AlertTitle>The drawing reader has been improved</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>
              This takeoff was read with an older version that could miss sheet
              numbers such as "3-E307.G" and schedules whose cells are drawn as
              graphics. Read the drawings again to get the counts.
            </span>
            <Button
              size="sm"
              disabled={rebuild.isPending}
              onClick={() => rebuild.mutate()}
            >
              <IconRefresh className="size-4" /> Re-read drawings
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {r && <ProjectDetailsFound view={v} />}

      <Tabs
        key={r ? "result" : "pending"}
        defaultValue={r?.bid ? "bid" : r ? "estimate" : "files"}
      >
        <TabsList>
          {r?.bid && <TabsTrigger value="bid">Bid takeoff</TabsTrigger>}
          <TabsTrigger value="estimate">Lighting estimate</TabsTrigger>
          <TabsTrigger value="schedule">Fixture schedule count</TabsTrigger>
          <TabsTrigger value="review">
            Review ({r?.flags.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="files">Files</TabsTrigger>
          <TabsTrigger value="sheets">Sheets</TabsTrigger>
          <TabsTrigger value="settings">Rates & markups</TabsTrigger>
          {r?.bid && (
            <TabsTrigger value="policy">Estimating policy</TabsTrigger>
          )}
          {r?.bid && <TabsTrigger value="vendors">Vendor quotes</TabsTrigger>}
          {r?.bid && (
            <TabsTrigger value="reference">Reference check</TabsTrigger>
          )}
        </TabsList>
        {r?.bid && (
          <TabsContent value="reference">
            <ReferenceComparePanel projectId={projectId} takeoffId={v.id} />
          </TabsContent>
        )}
        {r?.bid && (
          <TabsContent value="bid">
            <BidEstimateCard view={v} />
            <BidReport bid={r.bid} />
          </TabsContent>
        )}
        <TabsContent value="estimate">
          {r ? <EstimateTab view={v} /> : <NotYet />}
        </TabsContent>
        <TabsContent value="schedule">
          {r ? <ScheduleTab view={v} /> : <NotYet />}
        </TabsContent>
        <TabsContent value="review">
          {r ? <ReviewTab view={v} /> : <NotYet />}
        </TabsContent>
        <TabsContent value="files">
          <CoverageCard view={v} projectId={projectId} />
          <SystemScopeCard projectId={projectId} />
          <FilesTab view={v} />
          <PageDispositionsCard projectId={projectId} takeoffId={v.id} />
        </TabsContent>
        <TabsContent value="sheets">
          {r ? <SheetsTab view={v} projectId={projectId} /> : <NotYet />}
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab view={v} projectId={projectId} />
        </TabsContent>
        {r?.bid && (
          <TabsContent value="policy">
            <EstimatingPanel projectId={projectId} takeoffId={v.id} />
          </TabsContent>
        )}
        {r?.bid && (
          <TabsContent value="vendors">
            <VendorPackagesPanel projectId={projectId} takeoffId={v.id} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

function NotYet() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Not ready yet</EmptyTitle>
        <EmptyDescription>
          This appears once every file has been read.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function EstimateTab({ view }: { view: View }) {
  const r = view.result;
  const ls = useMemo(() => toLightingSettings(view.settings), [view.settings]);
  const lines = useMemo(() => (r ? pricedLines(r.lines, ls) : []), [r, ls]);
  const stack = computeStack(lines, ls);
  const [open, setOpen] = useState<LightingLine | null>(null);
  if (!r) return null;
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>SR</TableHead>
              <TableHead>DWG</TableHead>
              <TableHead>Description</TableHead>
              <TableHead className="text-right">Qty</TableHead>
              <TableHead>Unit</TableHead>
              <TableHead className="text-right">$/unit mat.</TableHead>
              <TableHead className="text-right">Total mat.</TableHead>
              <TableHead className="text-right">Lab. h/unit</TableHead>
              <TableHead className="text-right">Total lab. h</TableHead>
              <TableHead>Evidence</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={10}
                  className="text-sm text-muted-foreground"
                >
                  No lighting fixtures were counted. See the Review tab.
                </TableCell>
              </TableRow>
            )}
            {lines.map((l, i) => (
              <TableRow key={l.key}>
                <TableCell>{i + 1}</TableCell>
                <TableCell className="w-40 max-w-40 whitespace-normal break-words align-top text-xs">
                  {l.dwg ? l.dwg.replace(/,/g, ",\u200B") : "—"}
                </TableCell>
                <TableCell className="text-sm">
                  <div>{l.description}</div>
                  {l.details && (
                    <div className="text-xs text-muted-foreground">
                      {l.details}
                    </div>
                  )}
                  {l.flag && (
                    <Badge variant="outline" className="mt-1">
                      {l.flag}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-right font-medium">
                  {l.qty === null ? (
                    <Badge variant="destructive">Unknown</Badge>
                  ) : (
                    l.qty
                  )}
                </TableCell>
                <TableCell>EA</TableCell>
                <TableCell className="text-right">
                  {l.materialRate === null ? "Quote" : money(l.materialRate)}
                </TableCell>
                <TableCell className="text-right">
                  {money((l.materialRate ?? 0) * (l.qty ?? 0))}
                </TableCell>
                <TableCell className="text-right">{l.laborHours}</TableCell>
                <TableCell className="text-right">
                  {(l.laborHours * (l.qty ?? 0)).toFixed(1)}
                </TableCell>
                <TableCell>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setOpen(l)}
                    disabled={!l.groupIds.length}
                  >
                    {l.groupIds.length} groups
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1 border-t p-4 text-sm md:grid-cols-4">
          <span className="text-muted-foreground">Material</span>
          <span>{money(stack.subtotalK)}</span>
          <span className="text-muted-foreground">Labour hours</span>
          <span>{stack.subtotalM.toFixed(1)} h</span>
          <span className="text-muted-foreground">Labour cost</span>
          <span>{money(stack.laborRate)}</span>
          <span className="text-muted-foreground">Total</span>
          <span>{money(stack.total2)}</span>
          <span className="text-muted-foreground">Overheads + profit</span>
          <span>{money(stack.overheads + stack.profit)}</span>
          <span className="text-muted-foreground">GL + PM + bonding</span>
          <span>{money(stack.gl + stack.pm + stack.bonding)}</span>
          <span className="font-medium">Grand total</span>
          <span className="font-medium">{money(stack.grand)}</span>
        </div>
        <p className="px-4 pb-4 text-xs text-muted-foreground">
          New fixtures are priced by supplier quote, so their material is not in
          these totals. The workbook keeps every total as a live formula.
        </p>
      </CardContent>
      <EvidenceDialog
        takeoffId={view.id}
        title={open?.description ?? ""}
        groups={r.groups.filter((g) => open?.groupIds.includes(g.id))}
        onClose={() => setOpen(null)}
      />
    </Card>
  );
}

function EvidenceDialog({
  takeoffId,
  title,
  groups,
  onClose,
}: {
  takeoffId: number;
  title: string;
  groups: CountGroup[];
  onClose: () => void;
}) {
  const [sel, setSel] = useState<CountGroup | null>(null);
  useEffect(() => setSel(groups[0] ?? null), [groups]);
  return (
    <Dialog open={groups.length > 0} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-screen overflow-auto sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Count groups from the drawings. Pick one to see the page with the
            counted tags outlined.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sheet</TableHead>
                <TableHead>Tag</TableHead>
                <TableHead>Region</TableHead>
                <TableHead className="text-right">Qty</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <TableRow
                  key={g.id}
                  className="cursor-pointer transition-colors"
                  data-state={sel?.id === g.id ? "selected" : undefined}
                  onClick={() => setSel(g)}
                >
                  <TableCell className="text-xs">
                    {g.sheet}
                    <div className="text-muted-foreground">
                      p.{g.page} · {g.sheetRevision}
                    </div>
                  </TableCell>
                  <TableCell>
                    {g.tag}
                    {g.basis === "vision" && (
                      <Badge variant="outline" className="ml-1">
                        picture
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">{g.region}</TableCell>
                  <TableCell className="text-right">{g.qty ?? "?"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="lg:col-span-2">
            {sel && (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-muted-foreground">
                  {sel.fileName} · page {sel.page} · {sel.boxes.length} outlined
                  {sel.note ? ` · ${sel.note}` : ""}
                </p>
                <PageEvidence
                  takeoffId={takeoffId}
                  fileSha={sel.fileSha}
                  page={sel.page}
                  boxes={sel.boxes}
                  className="max-h-screen"
                />
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ScheduleTab({ view }: { view: View }) {
  const r = view.result;
  if (!r) return null;
  const sheets = [
    ...new Set(r.counts.flatMap((c) => Object.keys(c.perSheet))),
  ].sort(compareSheets);
  return (
    <Card>
      <CardContent className="overflow-x-auto p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tag</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Manufacturer / model</TableHead>
              <TableHead>Condition</TableHead>
              {sheets.map((s) => (
                <TableHead key={s} className="text-right">
                  {s}
                </TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {typesWithPseudo(r).flatMap((t) => {
              const cs = r.counts.filter((c) => c.tag === t.tag);
              return (cs.length ? cs : [null]).map((c) => (
                <TableRow key={`${t.tag}-${c?.condition ?? "none"}`}>
                  <TableCell className="font-medium">{t.tag}</TableCell>
                  <TableCell className="max-w-xs text-xs">
                    {t.description}
                  </TableCell>
                  <TableCell className="text-xs">
                    {[t.manufacturer, t.model].filter(Boolean).join(" / ")}
                  </TableCell>
                  <TableCell>
                    {c ? (
                      CONDITION_LABEL[c.condition]
                    ) : (
                      <Badge variant="outline">Not found on plans</Badge>
                    )}
                  </TableCell>
                  {sheets.map((s) => (
                    <TableCell key={s} className="text-right">
                      {c?.perSheet[s] === undefined
                        ? ""
                        : (c.perSheet[s] ?? "?")}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-medium">
                    {c ? (c.total ?? "?") : ""}
                  </TableCell>
                  <TableCell className="text-xs">
                    {t.sourceSheet} · {t.sourceIssue}
                  </TableCell>
                </TableRow>
              ));
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ReviewTab({ view }: { view: View }) {
  const flags = view.result?.flags ?? [];
  const order = { blocker: 0, review: 1, info: 2 } as const;
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Severity</TableHead>
              <TableHead>Topic</TableHead>
              <TableHead>What to check</TableHead>
              <TableHead>Sheet / page</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...flags]
              .sort((a, b) => order[a.severity] - order[b.severity])
              .map((f) => (
                <TableRow key={f.id}>
                  <TableCell>
                    <Badge
                      variant={
                        f.severity === "blocker"
                          ? "destructive"
                          : f.severity === "review"
                            ? "secondary"
                            : "outline"
                      }
                    >
                      {f.severity}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm">{f.topic}</TableCell>
                  <TableCell className="max-w-xl text-sm">
                    {f.message}
                  </TableCell>
                  <TableCell className="text-xs">
                    {f.sheet ?? ""}
                    {f.fileName ? ` · ${f.fileName}` : ""}
                    {f.page ? ` p.${f.page}` : ""}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function FilesTab({ view }: { view: View }) {
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead>Classified as</TableHead>
              <TableHead>Why</TableHead>
              <TableHead className="text-right">Pages read</TableHead>
              <TableHead>Identical copies</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.files.map((f) => {
              const ignored = f.kind === "admin" || f.kind === "unsupported";
              return (
                <TableRow key={f.sha256}>
                  <TableCell className="max-w-sm truncate text-sm">
                    {f.path}
                  </TableCell>
                  <TableCell>
                    {f.kind ? (
                      <Badge variant={ignored ? "outline" : "secondary"}>
                        {f.kind === "addendum" && f.addendumNo !== null
                          ? `addendum ${f.addendumNo}`
                          : f.kind}
                        {ignored ? " · ignored" : ""}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        Waiting
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">
                    {f.reason ?? ""}
                    {f.disposition && (
                      <span className="block text-muted-foreground">
                        {f.disposition}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right text-sm">
                    {f.pageCount === null
                      ? "—"
                      : ignored
                        ? "skipped"
                        : `${f.pagesDone} / ${f.pageCount}`}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {f.duplicates.join(", ") || "—"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {view.result && view.result.log.length > 0 && (
          <div className="flex flex-col gap-1 border-t p-4">
            <p className="text-sm font-medium">Run log</p>
            {view.result.log.map((l) => (
              <p key={l} className="text-xs text-muted-foreground">
                {l}
              </p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const DISPOSITION_ORDER = [
  "processed",
  "pending",
  "failed",
  "unresolved",
  "superseded",
  "duplicate",
  "excluded",
  "unsupported",
] as const;

function CoverageCard({ view, projectId }: { view: View; projectId: number }) {
  const cov = view.result?.coverage;
  const systems = view.result?.bid?.systems ?? [];
  const obs = view.result?.observations ?? [];
  if (!cov) return null;
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle className="text-base font-medium">
          Package coverage {cov.complete ? "" : "— incomplete"}
        </CardTitle>
        <CardDescription>
          Every file and physical page with its disposition ({cov.totalPages}{" "}
          pages).
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <div className="flex flex-wrap gap-2">
          {DISPOSITION_ORDER.filter((k) => cov.totals[k] > 0).map((k) => (
            <Badge
              key={k}
              variant={
                k === "failed" || k === "pending" || k === "unresolved"
                  ? "destructive"
                  : k === "processed"
                    ? "default"
                    : "secondary"
              }
            >
              {k} {cov.totals[k]}
            </Badge>
          ))}
        </div>
        {cov.extraction && !cov.extraction.complete && (
          <div className="flex flex-col gap-1">
            <p className="font-medium">
              Content not adequately read ({cov.extraction.problems.length})
            </p>
            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              {cov.extraction.problems.slice(0, 12).map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {cov.problems.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-muted-foreground">
            {cov.problems.slice(0, 12).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {systems.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="font-medium">Systems</p>
            <div className="flex flex-wrap gap-2">
              {systems.map((sc) => (
                <Badge
                  key={sc.system}
                  title={sc.why}
                  variant={
                    sc.status === "incomplete"
                      ? "destructive"
                      : sc.status === "processed"
                        ? "default"
                        : "outline"
                  }
                >
                  {sc.system.replace("_", " ")}: {sc.status.replace("_", " ")}
                </Badge>
              ))}
            </div>
          </div>
        )}
        <ViewLinkPanel view={view} projectId={projectId} />
        {obs.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="font-medium">
              Unresolved / reconciled observations ({obs.length})
            </p>
            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              {obs.slice(0, 20).map((o) => (
                <li key={`${o.sheet}-${o.tag}-${o.kind}-${o.why}`}>
                  {o.sheet} · {o.tag}: {o.why}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function BidEstimateCard({ view }: { view: View }) {
  const e = view.estimate;
  const conflicts = view.settings.conflicts;
  if (!e) return null;
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle className="text-base font-medium">Estimate totals</CardTitle>
        <CardDescription>
          Same calculation and settings as the exported workbook.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {conflicts.length > 0 && (
          <Alert>
            <AlertTitle>Settings need a decision</AlertTitle>
            <AlertDescription>
              {conflicts.map((c) => (
                <div key={c.key}>{c.note}</div>
              ))}
            </AlertDescription>
          </Alert>
        )}
        <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-2">
          {e.rows.map((r) => (
            <div
              key={r.label}
              className="flex justify-between gap-4 border-b py-1"
            >
              <span
                className={r.label === "BASE BID PRICE" ? "font-medium" : ""}
              >
                {r.label}
              </span>
              <span className="tabular-nums">
                {r.value === null ? "Incomplete" : money(r.value)}
              </span>
            </div>
          ))}
        </div>
        <p className="text-muted-foreground">
          Priced portion (material + labor of priced lines):{" "}
          {e.pricedPortion === null ? "none" : money(e.pricedPortion)}
          {e.unpricedLines ? ` · ${e.unpricedLines} line(s) not priced` : ""}
          {e.missingInputs.length
            ? ` · missing inputs: ${e.missingInputs.join(", ")}`
            : ""}
        </p>
        {view.result?.bid?.costBook && (
          <p className="text-xs text-muted-foreground">
            Rates from Price Book "{view.result.bid.costBook.title}" —{" "}
            {view.result.bid.costBook.label}.
          </p>
        )}
        {e.blockers?.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>
              Complete bid not stated — {e.blockers.length} open blocker(s)
            </AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4 text-xs">
                {e.blockers.slice(0, 15).map((bk) => (
                  <li key={`${bk.kind}-${bk.building}-${bk.message}`}>
                    <span className="font-medium">{bk.kind}</span>
                    {bk.building ? ` (${bk.building})` : ""}: {bk.message}
                  </li>
                ))}
              </ul>
              {e.blockers.length > 15 && (
                <p className="text-xs">
                  …and {e.blockers.length - 15} more (see the Readiness sheet in
                  the export).
                </p>
              )}
            </AlertDescription>
          </Alert>
        )}
        {(e.awaitingQuotes?.length ?? 0) > 0 && (
          <Alert>
            <AlertTitle>Awaiting quote — totals incomplete</AlertTitle>
            <AlertDescription>
              Supply for {e.awaitingQuotes?.join(", ")} is priced by a package
              with no accepted vendor quote. Historical package budgets are
              provisional and are not included as quotes.
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

function SheetsTab({ view, projectId }: { view: View; projectId: number }) {
  const qc = useQueryClient();
  const sheets = (view.result?.sheets ?? []).filter((s) => s.kind !== "other");
  const [pick, setPick] = useState<(typeof sheets)[number] | null>(null);
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: () => {
      if (!pick?.issueKey) throw new Error("Nothing selected");
      return decideSheetIssue({
        data: {
          projectId,
          takeoffId: view.id,
          issueKey: pick.issueKey,
          fileSha: pick.fileSha,
          page: pick.page,
          reason,
        },
      });
    },
    onSuccess: () => {
      toast.success("Issue chosen — counts recalculated.");
      setPick(null);
      setReason("");
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, view.id),
      });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  const statusOf = (s: (typeof sheets)[number]) =>
    s.status ?? (s.superseded ? "superseded" : "current");
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Sheet</TableHead>
              <TableHead>Title</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Issue</TableHead>
              <TableHead>File / page</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sheets.map((s) => (
              <TableRow key={`${s.sheet}-${s.fileSha}-${s.page}`}>
                <TableCell className="font-medium">{s.sheet}</TableCell>
                <TableCell className="text-xs">{s.title ?? "—"}</TableCell>
                <TableCell className="text-xs">
                  {s.kind.replace(/_/g, " ")}
                </TableCell>
                <TableCell className="text-xs">{s.issue}</TableCell>
                <TableCell className="text-xs">
                  {s.fileName} p.{s.page}
                  {s.revisionReason && (
                    <div className="text-muted-foreground">
                      {s.revisionReason}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  {statusOf(s) === "unresolved" ? (
                    <div className="flex flex-col items-start gap-1">
                      <Badge variant="destructive">Unresolved</Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setPick(s)}
                      >
                        Use this copy
                      </Button>
                    </div>
                  ) : (
                    <Badge variant={s.superseded ? "outline" : "secondary"}>
                      {s.superseded ? "Superseded" : "Current"}
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Dialog open={!!pick} onOpenChange={(o) => !o && setPick(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Use {pick?.fileName} p.{pick?.page} for {pick?.sheet}?
            </DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="issue-reason">Reason</FieldLabel>
            <Input
              id="issue-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Confirmed with architect: Addendum 2 copy is current"
            />
          </Field>
          <Button
            onClick={() => decide.mutate()}
            disabled={!reason.trim() || decide.isPending}
          >
            Save choice and recalculate
          </Button>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

type RateKey = keyof View["settings"]["rates"];
const RATE_LABEL: Record<RateKey, string> = {
  remove: "Remove existing lighting fixture",
  reinstall: "Remove and reinstall existing fixture",
  relocate: "Relocate existing fixture",
  track_head_remove: "Remove existing track head",
  new: "Install new fixture",
};

const SHOWN_KEYS: SettingKey[] = [
  "laborRate",
  "overhead",
  "profit",
  "bond",
  "glWorkersComp",
  "pmFees",
  "materialTax",
  "laborTax",
  "allowance",
  "mobilization",
  "subcontracts",
  "bidSecurity",
];

function SettingsTab({ view, projectId }: { view: View; projectId: number }) {
  const qc = useQueryClient();
  const st = view.settings;
  const toForm = () =>
    Object.fromEntries(
      SETTING_KEYS.map((k) => {
        const v = st.values[k].value;
        const shown = PERCENT_KEYS.has(k) ? percentToInput(v) : v;
        return [k, shown === null ? "" : String(shown)];
      }),
    ) as Record<SettingKey, string>;
  const [form, setForm] = useState(toForm);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [profitBase, setProfitBase] = useState<ProfitPolicy>(
    st.profitBase.value,
  );
  const [rates, setRates] = useState(st.rates);
  const [includeNew, setIncludeNew] = useState(st.includeNewFixtures);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on server data
  useEffect(() => {
    setForm(toForm());
    setTouched(new Set());
    setProfitBase(st.profitBase.value);
    setRates(st.rates);
    setIncludeNew(st.includeNewFixtures);
  }, [view.settings]);
  const save = useMutation({
    mutationFn: (confirmAll: boolean) => {
      const values: Partial<Record<SettingKey, number | null>> = {};
      for (const k of SETTING_KEYS) {
        if (!touched.has(k)) continue;
        const raw = form[k].trim();
        const n = raw === "" ? null : Number(raw);
        if (n !== null && !Number.isFinite(n))
          throw new Error(`${SETTING_LABEL[k]} must be a number or blank.`);
        values[k] = PERCENT_KEYS.has(k) ? percentFromInput(n) : n;
      }
      const confirm = confirmAll
        ? [...SHOWN_KEYS, "profitBase" as const, "rates" as const]
        : ([...touched] as SettingKey[]);
      return updateLightingSettings({
        data: {
          projectId,
          takeoffId: view.id,
          patch: {
            values,
            confirm,
            profitBase: touched.has("profitBase") ? profitBase : undefined,
            rates: touched.has("rates") ? rates : undefined,
            includeNewFixtures: includeNew,
          },
        },
      });
    },
    onSuccess: () => {
      toast.success("Settings saved — the estimate and export use them.");
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, view.id),
      });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  const touch = (k: string) => setTouched((t) => new Set(t).add(k));
  return (
    <Card>
      <CardContent className="flex flex-col gap-6 p-6">
        {st.conflicts.length > 0 && (
          <Alert>
            <AlertTitle>Saved settings disagree</AlertTitle>
            <AlertDescription>
              {st.conflicts.map((c) => (
                <div key={c.key}>{c.note}</div>
              ))}
            </AlertDescription>
          </Alert>
        )}
        <FieldSet>
          <FieldLegend>Scope</FieldLegend>
          <Field orientation="horizontal">
            <Checkbox
              id="inc-new"
              checked={includeNew}
              onCheckedChange={(v) => setIncludeNew(v === true)}
            />
            <FieldLabel htmlFor="inc-new">
              Include new fixtures (supply priced by quotation)
            </FieldLabel>
          </Field>
        </FieldSet>
        <FieldSet>
          <FieldLegend>Cost stack</FieldLegend>
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {SHOWN_KEYS.map((k) => (
              <Field key={k}>
                <FieldLabel htmlFor={`set-${k}`}>
                  {SETTING_LABEL[k]}
                  {PERCENT_KEYS.has(k) ? " (%)" : ""}
                </FieldLabel>
                <Input
                  id={`set-${k}`}
                  type="number"
                  step="0.01"
                  placeholder="Not set"
                  value={form[k]}
                  onChange={(e) => {
                    setForm({ ...form, [k]: e.target.value });
                    touch(k);
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {touched.has(k)
                    ? "Will be saved as estimator confirmed."
                    : describeSource(st.values[k])}
                </p>
              </Field>
            ))}
            <Field>
              <FieldLabel htmlFor="pbase">Profit applies to</FieldLabel>
              <NativeSelect
                id="pbase"
                value={profitBase}
                onChange={(e) => {
                  setProfitBase(
                    e.target.value === "direct"
                      ? "direct"
                      : "direct_plus_overhead",
                  );
                  touch("profitBase");
                }}
              >
                <NativeSelectOption value="direct_plus_overhead">
                  Direct cost + overhead
                </NativeSelectOption>
                <NativeSelectOption value="direct">
                  Direct cost only
                </NativeSelectOption>
              </NativeSelect>
              <p className="text-xs text-muted-foreground">
                {describeSource(st.profitBase)}
              </p>
            </Field>
          </FieldGroup>
        </FieldSet>
        <FieldSet>
          <FieldLegend>Lighting unit rates</FieldLegend>
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(Object.keys(RATE_LABEL) as RateKey[]).map((k) => (
              <div key={k} className="grid grid-cols-2 gap-2">
                <Field>
                  <FieldLabel htmlFor={`${k}-m`}>
                    {RATE_LABEL[k]} — $ material
                  </FieldLabel>
                  <Input
                    id={`${k}-m`}
                    type="number"
                    step="0.01"
                    disabled={k === "new"}
                    placeholder={k === "new" ? "By quotation" : undefined}
                    value={k === "new" ? "" : (rates[k].material ?? "")}
                    onChange={(e) => {
                      if (k === "new") return;
                      setRates({
                        ...rates,
                        [k]: { ...rates[k], material: Number(e.target.value) },
                      });
                      touch("rates");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${k}-l`}>Labor hours / unit</FieldLabel>
                  <Input
                    id={`${k}-l`}
                    type="number"
                    step="0.05"
                    value={rates[k].labor}
                    onChange={(e) => {
                      setRates({
                        ...rates,
                        [k]: { ...rates[k], labor: Number(e.target.value) },
                      });
                      touch("rates");
                    }}
                  />
                </Field>
              </div>
            ))}
          </FieldGroup>
        </FieldSet>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => save.mutate(false)} disabled={save.isPending}>
            Save changes
          </Button>
          <Button
            variant="outline"
            onClick={() => save.mutate(true)}
            disabled={save.isPending}
          >
            Save and confirm all shown values
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setForm(toForm());
              setTouched(new Set());
            }}
          >
            Discard changes
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ProjectDetailsFound({ view }: { view: View }) {
  const h = view.result?.header;
  if (!h) return null;
  const rows: [string, string | null][] = [
    ["Project", h.projectName],
    ["Owner / customer", h.owner],
    ["Address", h.address],
    [
      "City",
      [h.city, h.state, h.postalCode].filter(Boolean).join(", ") || null,
    ],
    ["Architect", h.architect],
    ["Bid date", h.bidDate],
  ];
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle className="text-base font-medium">
            Project details read from the drawings
          </CardTitle>
          <CardDescription>
            Filled into the project wherever it said "To be confirmed". Anything
            not found stays that way — check and complete it.
          </CardDescription>
        </div>
        <Link
          to="/new-quote"
          search={{ project: view.projectId }}
          className={buttonVariants({ size: "sm", variant: "outline" })}
        >
          <IconEdit className="size-4" /> Check project details
        </Link>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm md:grid-cols-3">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-col">
            <span className="text-xs text-muted-foreground">{label}</span>
            {value ? (
              <span>{value}</span>
            ) : (
              <span className="text-muted-foreground">Not found</span>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

// ─── the workbook screen (bid estimates) ───────────────────────────────────

function BidWorkbookScreen({
  view: v,
  projectId,
  processing,
  driver,
  donePages,
  totalPages,
  onRebuild,
  onReprice,
  onCancel,
  busy,
  onAllTakeoffs,
}: {
  view: View;
  projectId: number;
  processing: boolean;
  driver: ReturnType<typeof useLightingDriver>;
  donePages: number;
  totalPages: number;
  onRebuild: () => void;
  onReprice: () => void;
  onCancel: () => void;
  busy: boolean;
  onAllTakeoffs?: () => void;
}) {
  // Any change elsewhere (reprice, settings, quotes) changes the stamp and
  // rebuilds the workbook; edits invalidate the shared prefix.
  const stamp = JSON.stringify([v.status, v.estimate, v.settings]);
  const {
    q: wbq,
    retry: retryCalculation,
    retrying,
  } = useTakeoffWorkbook(projectId, v.id, stamp);
  const [active, setActive] = useState("Summary");
  const [panel, setPanel] = useState<
    | null
    | "review"
    | "settings"
    | "vendors"
    | "files"
    | "schedule"
    | "reference"
    | "progress"
  >(null);
  const [focus, setFocus] = useState<{ lineId: string; nonce: number } | null>(
    null,
  );
  const wb = wbq.data?.workbook;
  const review = wb?.sheets.find((s) => s.name === "Review Flags");
  const sheetPages = useMemo(
    () =>
      Object.fromEntries(
        (v.result?.bid?.index ?? []).map((x) => [
          x.sheet,
          { fileName: x.fileName, page: x.page },
        ]),
      ),
    [v.result],
  );
  const files = v.files.map((f) => ({ sha: f.sha256, name: f.name }));
  const statusLabel = processing
    ? `Reading ${donePages}/${totalPages} pages`
    : (wbq.data?.status ?? LIGHTING_STATUS_LABEL[v.status] ?? v.status);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Link
          to="/quote/$projectId"
          params={{ projectId: String(projectId) }}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <IconArrowLeft className="size-4" /> Back
        </Link>
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-base font-semibold">
            {wbq.data?.name ?? `Bid takeoff #${v.id}`}
          </h1>
          <Badge
            variant={
              v.status === "failed" || v.status === "stopped"
                ? "destructive"
                : wb?.complete && wbq.data?.state === "complete"
                  ? "default"
                  : "secondary"
            }
            className={cn(processing && "cursor-pointer")}
            onClick={() => processing && setPanel("progress")}
          >
            {statusLabel}
          </Badge>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <a
            href={`/api/lighting-export/${v.id}`}
            download
            className={buttonVariants({ size: "sm" })}
          >
            <IconDownload className="size-4" /> Export Excel
          </a>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setPanel("review")}
          >
            Review
            <Badge variant="secondary" className="ml-1 h-5 px-1.5">
              {wb?.reviewCount ?? "…"}
            </Badge>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setPanel("settings")}
          >
            <IconAdjustments className="size-4" /> Settings
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="sm" variant="outline" aria-label="More" />}
            >
              <IconDots className="size-4" /> More
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={v.status !== "ready" || busy}
                onClick={onReprice}
              >
                Reprice from the Price Book (no re-reading)
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={processing && !v.error}
                onClick={onRebuild}
              >
                {v.status === "stopped"
                  ? "Resume reading"
                  : "Retry failed reads"}
              </DropdownMenuItem>
              {processing && (
                <DropdownMenuItem onClick={onCancel}>
                  Cancel reading
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => setPanel("vendors")}>
                Vendor quotes & RFQs
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPanel("files")}>
                Files, coverage & reading progress
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPanel("schedule")}>
                Fixture schedule count
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setPanel("reference")}>
                Reference check
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  window.location.href = `/api/scope-export/${v.id}`;
                }}
              >
                Scope sheet (no prices)
              </DropdownMenuItem>
              {onAllTakeoffs && (
                <DropdownMenuItem onClick={onAllTakeoffs}>
                  All takeoffs
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {(v.error || driver.error) && (
        <div className="border-b bg-destructive/10 px-3 py-1 text-xs text-destructive">
          {v.status === "stopped"
            ? "Reading stopped: "
            : "Processing stopped: "}
          {v.error ?? driver.error}
        </div>
      )}
      {v.result?.aiRemaining && !processing && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-amber-500/10 px-3 py-1 text-xs text-amber-800 dark:text-amber-300">
          <span>
            {v.result.aiRemaining.reason}. Not yet read:{" "}
            {v.result.aiRemaining.plans.length} fixture plan(s)
            {v.result.aiRemaining.plans.length
              ? ` (${v.result.aiRemaining.plans
                  .slice(0, 8)
                  .map((p) => p.sheet)
                  .join(", ")})`
              : ""}
            , {v.result.aiRemaining.devices.length} device sheet(s)
            {v.result.aiRemaining.devices.length
              ? ` (${v.result.aiRemaining.devices
                  .slice(0, 8)
                  .map((p) => p.sheet)
                  .join(", ")})`
              : ""}
            , {v.result.aiRemaining.index.length} scanned page(s). Those
            quantities are unresolved, not zero.
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-6"
            disabled={busy}
            onClick={onRebuild}
          >
            Continue reading
          </Button>
        </div>
      )}
      {v.estimateError && !wbq.data?.stageErrors.length && (
        <div className="border-b bg-amber-500/10 px-3 py-1 text-xs text-amber-800 dark:text-amber-300">
          {v.estimateError.kind === "workbook"
            ? "Workbook calculation problem: "
            : "Pricing problem: "}
          {v.estimateError.message}
        </div>
      )}
      <NativeRefreshBanner
        projectId={projectId}
        takeoffId={v.id}
        status={v.status}
        builtWith={v.result?.nativeTagVersion}
        hasResult={!!v.result}
      />
      <WorkbookStageBanner
        data={wbq.data}
        refreshError={wbq.error}
        busy={retrying || wbq.isFetching}
        onRetry={retryCalculation}
      />
      <div className="flex min-h-0 flex-1 flex-col p-2">
        <WorkbookBody
          loading={wbq.isLoading}
          data={wbq.data}
          error={wbq.error}
          busy={retrying || wbq.isFetching}
          onRetry={retryCalculation}
        >
          {(wb) => (
            <EstimateWorkbook
              projectId={projectId}
              takeoffId={v.id}
              workbook={wb}
              files={files}
              sheetPages={sheetPages}
              active={active}
              onActive={setActive}
              focusLine={focus}
            />
          )}
        </WorkbookBody>
      </div>

      <Sheet
        open={panel === "review"}
        onOpenChange={(o) => !o && setPanel(null)}
      >
        <SheetContent className="w-[min(560px,95vw)] overflow-y-auto sm:max-w-[560px]">
          <SheetHeader>
            <SheetTitle>Review — {wb?.reviewCount ?? 0} item(s)</SheetTitle>
            <SheetDescription>
              What keeps the Bid Total from being final. Select an item to go to
              the affected row.
            </SheetDescription>
          </SheetHeader>
          <ul className="flex flex-col gap-1 px-4 pb-6 text-sm">
            {review?.sheet.rows.slice(1).map((row, i) => {
              const meta = review.meta[i + 2];
              const text = (c: number) => {
                const cell = row[c];
                return cell && cell.t === "s" ? cell.v : "";
              };
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: review rows have no stable id
                <li key={i}>
                  <button
                    type="button"
                    className="w-full rounded border p-2 text-left hover:bg-muted"
                    onClick={() => {
                      if (meta?.link) {
                        setActive(meta.link.sheet);
                        if (meta.link.lineId)
                          setFocus({
                            lineId: meta.link.lineId,
                            nonce: Date.now(),
                          });
                      } else setActive("Review Flags");
                      setPanel(null);
                    }}
                  >
                    <span className="mr-1 text-xs font-medium uppercase text-muted-foreground">
                      {text(0)}
                      {text(1) ? ` · ${text(1)}` : ""}
                    </span>
                    <span className="block">{text(2)}</span>
                    {text(3) && (
                      <span className="block text-xs text-muted-foreground">
                        {text(3)}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </SheetContent>
      </Sheet>

      <Dialog
        open={panel !== null && panel !== "review"}
        onOpenChange={(o) => !o && setPanel(null)}
      >
        <DialogContent className="max-h-[90vh] w-[min(95vw,1100px)] max-w-[min(95vw,1100px)] overflow-y-auto sm:max-w-[min(95vw,1100px)]">
          <DialogHeader>
            <DialogTitle>
              {panel === "settings"
                ? "Settings — Price Book, rates, markups & policy"
                : panel === "vendors"
                  ? "Vendor quotes & RFQs"
                  : panel === "files" || panel === "progress"
                    ? "Files, coverage & reading progress"
                    : panel === "schedule"
                      ? "Fixture schedule count"
                      : "Reference check"}
            </DialogTitle>
            <DialogDescription>
              Changes here update the workbook; drawings are not re-read.
            </DialogDescription>
          </DialogHeader>
          {panel === "settings" && (
            <div className="flex flex-col gap-4">
              <PriceBookPicker projectId={projectId} />
              <SettingsTab view={v} projectId={projectId} />
              <EstimatingPanel projectId={projectId} takeoffId={v.id} />
            </div>
          )}
          {panel === "vendors" && (
            <VendorPackagesPanel projectId={projectId} takeoffId={v.id} />
          )}
          {(panel === "files" || panel === "progress") && (
            <div className="flex flex-col gap-4">
              {(processing || v.status === "stopped") && (
                <ReadingProgressPanel
                  status={v.status}
                  progress={v.progress}
                  job={driver.job}
                  stalled={driver.stalled}
                  message={driver.message}
                  pagesDone={donePages}
                  pagesTotal={totalPages}
                  processing={processing}
                  startedAt={v.createdAt}
                />
              )}
              <CoverageCard view={v} projectId={projectId} />
              <SystemScopeCard projectId={projectId} />
              <FilesTab view={v} />
              <SheetsTab view={v} projectId={projectId} />
              <PageDispositionsCard projectId={projectId} takeoffId={v.id} />
            </div>
          )}
          {panel === "schedule" && <ScheduleTab view={v} />}
          {panel === "reference" && (
            <ReferenceComparePanel projectId={projectId} takeoffId={v.id} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
