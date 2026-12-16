/**
 * Review workspace for one lighting-fixture package takeoff: progress, file
 * classification, estimate lines with drawing evidence, fixture schedule
 * counts, review flags and the rate/percentage settings. Export builds the
 * xlsx with the shared writer.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  IconDownload,
  IconEdit,
  IconLoader2,
  IconRefresh,
} from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BidReport } from "@/components/takeoff/bid-report";
import { PageEvidence } from "@/components/takeoff/lighting-evidence";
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
import { Progress } from "@/components/ui/progress";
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
  type LightingSettings,
} from "@/lib/takeoff/lighting/types";
import { computeStack } from "@/lib/takeoff/lighting/workbook";
import {
  rebuildLightingTakeoff,
  updateLightingSettings,
  type LightingTakeoffView as View,
} from "@/services/db/lightingTakeoffService";

const money = (n: number) =>
  n.toLocaleString(undefined, { style: "currency", currency: "USD" });

export function LightingTakeoffView({
  projectId,
  takeoffId,
}: {
  projectId: number;
  takeoffId: number;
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

  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (q.isError || !q.data)
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not open this takeoff</AlertTitle>
        <AlertDescription>
          {q.error instanceof Error ? q.error.message : "Unknown error"}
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

  return (
    <div className="flex flex-col gap-4">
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
              v.status === "failed"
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
            <Button
              size="sm"
              variant="outline"
              disabled={processing || rebuild.isPending}
              onClick={() => rebuild.mutate()}
            >
              <IconRefresh className="size-4" />{" "}
              {v.status === "failed" ? "Resume" : "Rebuild"}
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
          </div>
        </CardHeader>
        {(processing || v.error || driver.error) && (
          <CardContent className="flex flex-col gap-2">
            {processing && (
              <>
                <Progress
                  value={totalPages ? (donePages / totalPages) * 100 : 5}
                />
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <IconLoader2 className="size-3 animate-spin" />
                  {driver.message ?? "Working…"} ({donePages} of{" "}
                  {totalPages || "?"} pages)
                </p>
              </>
            )}
            {(v.error || driver.error) && (
              <Alert variant="destructive">
                <AlertTitle>Processing stopped</AlertTitle>
                <AlertDescription>{v.error ?? driver.error}</AlertDescription>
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
        </TabsList>
        {r?.bid && (
          <TabsContent value="bid">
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
          <FilesTab view={v} />
        </TabsContent>
        <TabsContent value="sheets">
          {r ? <SheetsTab view={v} /> : <NotYet />}
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab view={v} projectId={projectId} />
        </TabsContent>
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
  const lines = useMemo(
    () => (r ? pricedLines(r.lines, view.settings) : []),
    [r, view.settings],
  );
  const stack = computeStack(lines, view.settings);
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
                  <TableCell className="text-xs">{f.reason ?? ""}</TableCell>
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

function SheetsTab({ view }: { view: View }) {
  const sheets = (view.result?.sheets ?? []).filter((s) => s.kind !== "other");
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
                </TableCell>
                <TableCell>
                  <Badge variant={s.superseded ? "outline" : "secondary"}>
                    {s.superseded ? "Superseded" : "Current"}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

type RateKey = keyof LightingSettings["rates"];
const RATE_LABEL: Record<RateKey, string> = {
  remove: "Remove existing lighting fixture",
  reinstall: "Remove and reinstall existing fixture",
  relocate: "Relocate existing fixture",
  track_head_remove: "Remove existing track head",
  new: "Install new fixture",
};

function SettingsTab({ view, projectId }: { view: View; projectId: number }) {
  const qc = useQueryClient();
  const [s, setS] = useState<LightingSettings>(view.settings);
  useEffect(() => setS(view.settings), [view.settings]);
  const save = useMutation({
    mutationFn: () =>
      updateLightingSettings({
        data: { projectId, takeoffId: view.id, settings: s },
      }),
    onSuccess: () => {
      toast.success("Settings saved — the next export uses them.");
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, view.id),
      });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  const pct = (
    k:
      | "overheadPct"
      | "profitPct"
      | "glWorkersCompPct"
      | "pmFeesPct"
      | "bondingPct",
    label: string,
    hint: string,
  ) => (
    <Field>
      <FieldLabel htmlFor={k}>{label} (%)</FieldLabel>
      <Input
        id={k}
        type="number"
        step="0.01"
        value={Number((s[k] * 100).toFixed(4))}
        onChange={(e) => setS({ ...s, [k]: Number(e.target.value) / 100 })}
      />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </Field>
  );
  return (
    <Card>
      <CardContent className="flex flex-col gap-6 p-6">
        <FieldSet>
          <FieldLegend>Scope</FieldLegend>
          <Field orientation="horizontal">
            <Checkbox
              id="inc-new"
              checked={s.includeNewFixtures}
              onCheckedChange={(v) =>
                setS({ ...s, includeNewFixtures: v === true })
              }
            />
            <FieldLabel htmlFor="inc-new">
              Include new fixtures (supply priced by quotation)
            </FieldLabel>
          </Field>
        </FieldSet>
        <FieldSet>
          <FieldLegend>Unit rates</FieldLegend>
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
                    value={k === "new" ? "" : (s.rates[k].material ?? "")}
                    onChange={(e) =>
                      k !== "new" &&
                      setS({
                        ...s,
                        rates: {
                          ...s.rates,
                          [k]: {
                            ...s.rates[k],
                            material: Number(e.target.value),
                          },
                        },
                      })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${k}-l`}>
                    Labour hours / unit
                  </FieldLabel>
                  <Input
                    id={`${k}-l`}
                    type="number"
                    step="0.05"
                    value={s.rates[k].labor}
                    onChange={(e) =>
                      setS({
                        ...s,
                        rates: {
                          ...s.rates,
                          [k]: { ...s.rates[k], labor: Number(e.target.value) },
                        },
                      })
                    }
                  />
                </Field>
              </div>
            ))}
          </FieldGroup>
        </FieldSet>
        <FieldSet>
          <FieldLegend>Cost stack</FieldLegend>
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="lab">Labor per hour ($)</FieldLabel>
              <Input
                id="lab"
                type="number"
                step="0.01"
                value={s.laborRatePerHour}
                onChange={(e) =>
                  setS({ ...s, laborRatePerHour: Number(e.target.value) })
                }
              />
              <p className="text-xs text-muted-foreground">
                Labour cost = total hours × this rate.
              </p>
            </Field>
            {pct(
              "overheadPct",
              "Overheads",
              "Applied to Total (material + labour cost).",
            )}
            {pct("profitPct", "Profit", "Base chosen below.")}
            <Field>
              <FieldLabel htmlFor="pbase">Profit applies to</FieldLabel>
              <NativeSelect
                id="pbase"
                value={s.profitBase}
                onChange={(e) =>
                  setS({
                    ...s,
                    profitBase:
                      e.target.value === "total"
                        ? "total"
                        : "total_plus_overheads",
                  })
                }
              >
                <NativeSelectOption value="total_plus_overheads">
                  Total + Overheads
                </NativeSelectOption>
                <NativeSelectOption value="total">
                  Total only
                </NativeSelectOption>
              </NativeSelect>
            </Field>
            {pct(
              "glWorkersCompPct",
              "GL & Worker's Comp.",
              "Applied to Total.",
            )}
            {pct("pmFeesPct", "PM fees", "Applied to Total.")}
            {pct(
              "bondingPct",
              "Bonding",
              "Applied to Total + Overheads + Profit + PM fees.",
            )}
          </FieldGroup>
          <p className="text-xs text-muted-foreground">
            These bases were inferred from the reference workbook and are
            flagged in the export for the estimator to confirm.
          </p>
        </FieldSet>
        <div className="flex gap-2">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            Save settings
          </Button>
          <Button variant="ghost" onClick={() => setS(view.settings)}>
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
