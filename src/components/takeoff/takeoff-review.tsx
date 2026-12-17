/**
 * Review workspace: proposed estimate rows (filterable), the drawing viewer,
 * the selected row's evidence and editor, pricing, export and apply.
 *
 * The drawing viewer shows the source PDF page through the app's own
 * authenticated file route. Where the model located a group, the location is
 * drawn on a sheet outline beside the viewer; the PDF viewer itself cannot be
 * overlaid reliably, so the page is opened and the region is described — no
 * box is ever invented.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconCheck,
  IconDownload,
  IconGitMerge,
  IconPlus,
  IconTableExport,
  IconX,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type TakeoffWorkspace,
  useInvalidateTakeoff,
} from "@/hooks/useTakeoff";
import {
  computeTakeoffEstimate,
  isActiveRow,
  money,
  rowResult,
  type TakeoffAdjustment,
} from "@/lib/takeoff/estimate";
import {
  DISCIPLINE_LABEL,
  DISCIPLINES,
  type Discipline,
  type ReviewReason,
  TAKEOFF_UNITS,
} from "@/lib/takeoff/types";
import { cn } from "@/lib/utils";
import {
  addTakeoffRow,
  applyTakeoffToSheet,
  exportTakeoffWorkbook,
  mergeTakeoffRows,
  reviewTakeoffRows,
  setTakeoffPricing,
} from "@/services/db/takeoffService";
import {
  ChangeHistoryDialog,
  RowHistoryButton,
  TableHistoryButton,
} from "@/components/editable/change-history";
import { ExpressionCell } from "@/components/editable/expression-cell";
import { liveRaw } from "@/lib/cellEditPlan";
import { EDITABLE_TABLES } from "@/lib/editableFields";
import { evaluateCell } from "@/lib/numericExpression";
import {
  getTakeoffCellState,
  saveTakeoffRowCells,
} from "@/services/db/cellEditService";
import { SheetIssueChoices } from "./sheet-issue-choices";
import { TakeoffRowPanel } from "./takeoff-row-panel";

const UNCERTAIN: ReviewReason[] = [
  "ambiguous_symbol",
  "unmapped_symbol",
  "missing_quantity",
  "assumed_length",
  "possible_duplicate",
  "partial_sheet",
  "correction_conflict",
];

export function TakeoffReview({
  ws,
  projectId,
  onNewRevision,
}: {
  ws: TakeoffWorkspace;
  projectId: number;
  onNewRevision: () => void;
}) {
  const invalidateWs = useInvalidateTakeoff(projectId, ws.run.id);
  const qc = useQueryClient();
  const cellKey = ["takeoff-cell-state", projectId, ws.run.id] as const;
  const cellState = useQuery({
    queryKey: cellKey,
    queryFn: () =>
      getTakeoffCellState({ data: { projectId, runId: ws.run.id } }),
  });
  const invalidate = () => {
    invalidateWs();
    void qc.invalidateQueries({ queryKey: cellKey });
  };
  const [historyRow, setHistoryRow] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const F = EDITABLE_TABLES.takeoff_rows.fields;
  type NumField = "qty" | "materialRate" | "laborHours";
  const rawOf = (rowId: string, field: NumField, value: number | null) => {
    const c = cellState.data?.cells.find(
      (x) => x.rowId === rowId && x.field === field,
    );
    return liveRaw(c ? { raw: c.raw, value: c.value } : undefined, value);
  };
  const saveCells = async (
    items: { rowId: string; edits: Record<string, string | null> }[],
  ) => {
    const revs = cellState.data?.revisions ?? {};
    const r = await saveTakeoffRowCells({
      data: {
        projectId,
        runId: ws.run.id,
        requestId: crypto.randomUUID().replace(/-/g, ""),
        items: items.map((i) => ({
          rowId: i.rowId,
          baseRevision: revs[i.rowId] ?? 0,
          edits: i.edits,
        })),
      },
    });
    if (!r.ok) {
      const msg = r.rejected
        .map((x) => `${x.error}`)
        .slice(0, 3)
        .join(" ");
      throw new Error(`Nothing saved. ${msg}`);
    }
    invalidate();
    return r;
  };
  const saveCell = (rowId: string, field: NumField) => (raw: string) =>
    saveCells([{ rowId, edits: { [field]: raw } }]).catch((e) => {
      toast.error(e instanceof Error ? e.message : "Could not save");
      if (/changed by/.test(String(e))) invalidate();
      throw e;
    });
  /** Paste a column of values down from `rowId` (atomic: all or nothing). */
  const pasteColumn =
    (rowId: string, field: NumField) =>
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      const text = e.clipboardData.getData("text/plain");
      const lines = text
        .replace(/\r/g, "")
        .split("\n")
        .filter((l) => l !== "");
      if (lines.length < 2) return; // single value: normal paste
      e.preventDefault();
      const start = rows.findIndex((x) => x.id === rowId);
      const targets = rows.slice(start, start + lines.length);
      const checks = targets.map((t, i) => ({
        row: t,
        raw: lines[i].split("\t")[0].trim(),
      }));
      const bad = checks
        .map((c, i) => ({ i, r: evaluateCell(c.raw, F[field]) }))
        .filter((x) => !x.r.ok);
      if (bad.length) {
        toast.error(
          `Paste not saved: ${bad.length} of ${checks.length} cells are invalid (first: row ${bad[0].i + 1} — ${(bad[0].r as { error: string }).error}).`,
        );
        return;
      }
      saveCells(
        checks.map((c) => ({ rowId: c.row.id, edits: { [field]: c.raw } })),
      )
        .then((r) =>
          toast.success(
            r.status === "noop"
              ? "Nothing changed."
              : `Pasted ${checks.length} value(s) — saved together.`,
          ),
        )
        .catch((err) =>
          toast.error(err instanceof Error ? err.message : "Paste not saved"),
        );
    };
  const runId = ws.run.id;
  const [tab, setTab] = useState<Discipline | "all">("all");
  const [floor, setFloor] = useState("all");
  const [status, setStatus] = useState("all");
  const [onlyMissingRate, setOnlyMissingRate] = useState(false);
  const [onlyUncertain, setOnlyUncertain] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [viewer, setViewer] = useState<{
    sheetId: number;
    locator: string | null;
  } | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);

  const floors = useMemo(
    () => [
      ...new Set(
        ws.rows.flatMap((r) => (r.floor ?? "").split(", ")).filter(Boolean),
      ),
    ],
    [ws.rows],
  );
  const rows = ws.rows.filter((r) => {
    if (r.reviewStatus === "merged") return false;
    if (tab !== "all" && r.tab !== tab) return false;
    if (floor !== "all" && !(r.floor ?? "").split(", ").includes(floor))
      return false;
    if (status !== "all" && r.reviewStatus !== status) return false;
    if (onlyMissingRate && r.materialRate !== null && r.laborHours !== null)
      return false;
    const reasons = JSON.parse(r.reviewReasons) as ReviewReason[];
    if (
      onlyUncertain &&
      !(
        r.qty === null ||
        ["assumed", "unknown", "reference"].includes(r.qtyBasis) ||
        reasons.some((x) => UNCERTAIN.includes(x))
      )
    )
      return false;
    return true;
  });
  const sel = ws.rows.find((r) => r.id === selected) ?? null;
  const adjustments = JSON.parse(ws.run.adjustments) as TakeoffAdjustment[];
  const processingComplete = ws.run.status === "ready";
  const totals = computeTakeoffEstimate(
    ws.rows,
    ws.run.laborRate,
    adjustments,
    { processingComplete },
  );
  const unreviewed = ws.rows.filter(
    (r) => r.reviewStatus === "proposed",
  ).length;
  const failureReport = ["failed", "blocked"].includes(ws.run.status);
  const activeRows = ws.rows.filter(
    (r) => !["rejected", "merged"].includes(r.reviewStatus),
  );
  const canApply =
    activeRows.length > 0 &&
    unreviewed === 0 &&
    activeRows.some(
      (r) => r.qty !== null && r.materialRate !== null && r.laborHours !== null,
    ) &&
    (["ready", "partial"].includes(ws.run.status) ||
      (failureReport &&
        activeRows.every((r) => r.rowKey.startsWith("manual|"))));

  const bulk = useMutation({
    mutationFn: (action: "accept" | "reject") =>
      reviewTakeoffRows({
        data: { projectId, runId, rowIds: checked, action },
      }),
    onSuccess: () => {
      setChecked([]);
      invalidate();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });
  const merge = useMutation({
    mutationFn: () =>
      mergeTakeoffRows({ data: { projectId, runId, rowIds: checked } }),
    onSuccess: () => {
      setChecked([]);
      invalidate();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not merge"),
  });
  const exportWb = useMutation({
    mutationFn: () => exportTakeoffWorkbook({ data: { projectId, runId } }),
    onSuccess: (r) => {
      const bin = atob(r.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(
        new Blob([bytes], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = r.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast.success(
        r.failureReport
          ? "Failure report exported — not a completed estimate"
          : r.unresolved
            ? `Draft exported — ${r.unresolved} unresolved row(s) are marked in the workbook`
            : "Workbook exported",
      );
      invalidate();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Export failed"),
  });
  const apply = useMutation({
    mutationFn: () => applyTakeoffToSheet({ data: { projectId, runId } }),
    onSuccess: (r) => {
      setApplyOpen(false);
      toast.success(
        `${r.applied} row(s) written to the costing sheet${r.skipped.length ? ` · ${r.skipped.length} left out (unknown quantity or rate)` : ""}`,
      );
      invalidate();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not apply"),
  });

  const viewerSheet = viewer
    ? ws.sheets.find((s) => s.id === viewer.sheetId)
    : null;
  const openSheet = (sheetId: number, locator: string | null) =>
    setViewer({ sheetId, locator });
  const selectRow = (id: string) => {
    setSelected(id);
    const first = ws.detections.find((d) => d.rowId === id);
    if (first) openSheet(first.sheetId, first.locator);
  };
  const openIssues = ws.issues.filter((i) => !i.resolved);

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">Estimate</CardTitle>
          <CardDescription>
            {failureReport
              ? "Drawing extraction failed. Any manual rows are separate from missing drawing quantities."
              : ws.rows.length === 0
                ? "Analysis completed with no applicable estimate items."
                : totals.complete
                  ? "All rows quantified and priced."
                  : `Priced portion only — ${totals.incompleteReasons.join("; ")}.`}{" "}
            Rates are supplied estimating inputs.
          </CardDescription>
          <CardAction className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportWb.mutate()}
              disabled={exportWb.isPending}
            >
              <IconTableExport className="size-4" />{" "}
              {failureReport
                ? "Export failure report"
                : unreviewed || !totals.complete
                  ? "Export draft Excel"
                  : "Export Excel"}
            </Button>
            <Button
              size="sm"
              onClick={() => setApplyOpen(true)}
              disabled={!canApply}
            >
              Apply to costing sheet
            </Button>
            <Button size="sm" variant="ghost" onClick={onNewRevision}>
              Revised drawings…
            </Button>
          </CardAction>
        </CardHeader>
        {activeRows.length > 0 && (
          <CardContent className="grid grid-cols-2 gap-4 md:grid-cols-5">
            <Metric label="Priced material" value={money(totals.material)} />
            <Metric
              label="Priced labour hours"
              value={totals.laborHours.toLocaleString("en-US", {
                maximumFractionDigits: 2,
              })}
            />
            <Metric label="Labour cost" value={money(totals.laborCost)} />
            <Metric
              label={totals.complete ? "Total" : "Priced total (incomplete)"}
              value={money(totals.pricedTotal)}
            />
            <Metric label="Rows to review" value={String(unreviewed)} />
          </CardContent>
        )}
        <CardContent>
          <PricingEditor
            ws={ws}
            projectId={projectId}
            adjustments={adjustments}
            totals={totals}
            onSaved={invalidate}
          />
        </CardContent>
        {ws.exports.length > 0 && (
          <CardContent className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            Exports:
            {ws.exports.map((e) =>
              e.s3Key ? (
                <a
                  key={e.id}
                  className="inline-flex items-center gap-1 underline"
                  href={`/api/takeoff-exports/${e.id}`}
                >
                  <IconDownload className="size-3" />v{e.version} (rev{" "}
                  {e.runRevision}
                  {e.unresolvedCount ? `, ${e.unresolvedCount} unresolved` : ""}
                  )
                </a>
              ) : (
                <span key={e.id}>
                  v{e.version} (not stored — storage unavailable)
                </span>
              ),
            )}
          </CardContent>
        )}
      </Card>

      <SheetIssueChoices ws={ws} projectId={projectId} onSaved={invalidate} />

      {openIssues.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">
              Assumptions and review items ({openIssues.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="flex max-h-48 flex-col gap-1 overflow-auto">
            {openIssues.map((i) => (
              <p key={i.id} className="text-xs">
                <Badge
                  variant={
                    i.severity === "blocker"
                      ? "destructive"
                      : i.severity === "review"
                        ? "secondary"
                        : "outline"
                  }
                  className="mr-2"
                >
                  {i.severity}
                </Badge>
                {i.message}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-3">
          <CardHeader>
            <CardTitle className="text-base font-medium">
              Proposed rows
            </CardTitle>
            <CardAction className="flex gap-2">
              <TableHistoryButton
                target={{ table: "takeoff_rows", projectId, runId }}
              />
              <AddRowButton
                projectId={projectId}
                runId={runId}
                onDone={invalidate}
              />
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-3">
            <NativeSelect
              value={tab}
              onChange={(e) => setTab(e.target.value as Discipline | "all")}
            >
              <NativeSelectOption value="all">All scopes</NativeSelectOption>
              {DISCIPLINES.map((d) => (
                <NativeSelectOption key={d} value={d}>
                  {DISCIPLINE_LABEL[d]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              value={floor}
              onChange={(e) => setFloor(e.target.value)}
            >
              <NativeSelectOption value="all">All floors</NativeSelectOption>
              {floors.map((f) => (
                <NativeSelectOption key={f} value={f}>
                  {f}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <NativeSelectOption value="all">
                Any review status
              </NativeSelectOption>
              {["proposed", "accepted", "edited", "rejected"].map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {s}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Field orientation="horizontal" className="w-auto">
              <Switch
                id="flt-missing-rate"
                checked={onlyMissingRate}
                onCheckedChange={setOnlyMissingRate}
              />
              <FieldLabel htmlFor="flt-missing-rate">Missing rate</FieldLabel>
            </Field>
            <Field orientation="horizontal" className="w-auto">
              <Switch
                id="flt-uncertain"
                checked={onlyUncertain}
                onCheckedChange={setOnlyUncertain}
              />
              <FieldLabel htmlFor="flt-uncertain">
                Uncertain quantity
              </FieldLabel>
            </Field>
            {checked.length > 0 && (
              <div className="ml-auto flex gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => bulk.mutate("accept")}
                >
                  <IconCheck className="size-4" /> Accept {checked.length}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => bulk.mutate("reject")}
                >
                  <IconX className="size-4" /> Reject
                </Button>
                {checked.length > 1 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => merge.mutate()}
                  >
                    <IconGitMerge className="size-4" /> Merge
                  </Button>
                )}
              </div>
            )}
          </CardContent>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead>Scope</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>Unit</TableHead>
                  <TableHead className="text-right">$/unit</TableHead>
                  <TableHead className="text-right">Hrs/unit</TableHead>
                  <TableHead className="text-right">Material</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-8">
                    <span className="sr-only">History</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={10}
                      className="text-sm text-muted-foreground"
                    >
                      {ws.rows.length === 0
                        ? "No rows were produced. Check the sheet list for unread sheets."
                        : "No rows match these filters."}
                    </TableCell>
                  </TableRow>
                )}
                {rows.map((r) => {
                  const res = rowResult(r, ws.run.laborRate);
                  const reasons = JSON.parse(r.reviewReasons) as string[];
                  return (
                    <TableRow
                      key={r.id}
                      onClick={() => selectRow(r.id)}
                      className={cn(
                        "cursor-pointer transition-colors",
                        selected === r.id && "bg-muted",
                        !isActiveRow(r) && "opacity-50",
                      )}
                    >
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          checked={checked.includes(r.id)}
                          onCheckedChange={() =>
                            setChecked((l) =>
                              l.includes(r.id)
                                ? l.filter((x) => x !== r.id)
                                : [...l, r.id],
                            )
                          }
                        />
                      </TableCell>
                      <TableCell className="text-xs">
                        {DISCIPLINE_LABEL[r.tab]}
                      </TableCell>
                      <TableCell className="max-w-80">
                        <p className="truncate text-sm">{r.description}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {[
                            r.building ? `Building ${r.building}` : null,
                            r.dwg,
                            r.qtyBasis,
                            reasons.length
                              ? `${reasons.length} review item(s)`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <ExpressionCell
                          label={`Quantity — ${r.description}`}
                          value={r.qty}
                          raw={rawOf(r.id, "qty", r.qty)}
                          spec={F.qty}
                          placeholder="unknown"
                          className={cn(
                            r.qty === null && "placeholder:text-destructive",
                          )}
                          onCommit={saveCell(r.id, "qty")}
                          onPaste={pasteColumn(r.id, "qty")}
                        />
                      </TableCell>
                      <TableCell className="text-xs">{r.unit}</TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <ExpressionCell
                          label={`Material $/unit — ${r.description}`}
                          value={r.materialRate}
                          raw={rawOf(r.id, "materialRate", r.materialRate)}
                          spec={F.materialRate}
                          placeholder={
                            r.rateStatus === "placeholder" ? "quote" : "—"
                          }
                          onCommit={saveCell(r.id, "materialRate")}
                          onPaste={pasteColumn(r.id, "materialRate")}
                        />
                      </TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <ExpressionCell
                          label={`Labour hours/unit — ${r.description}`}
                          value={r.laborHours}
                          raw={rawOf(r.id, "laborHours", r.laborHours)}
                          spec={F.laborHours}
                          placeholder="—"
                          onCommit={saveCell(r.id, "laborHours")}
                          onPaste={pasteColumn(r.id, "laborHours")}
                        />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {res.materialTotal === null
                          ? "—"
                          : money(res.materialTotal)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            r.reviewStatus === "proposed"
                              ? "outline"
                              : r.reviewStatus === "rejected"
                                ? "destructive"
                                : "secondary"
                          }
                        >
                          {r.reviewStatus}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <RowHistoryButton
                          label={r.description}
                          onClick={() =>
                            setHistoryRow({ id: r.id, label: r.description })
                          }
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {historyRow && (
              <ChangeHistoryDialog
                target={{ table: "takeoff_rows", projectId, runId }}
                row={historyRow}
                open={!!historyRow}
                onOpenChange={(o) => !o && setHistoryRow(null)}
              />
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-4 xl:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base font-medium">Drawing</CardTitle>
              <CardDescription>
                {viewerSheet
                  ? `${viewerSheet.sheetLabel ?? "Unlabelled sheet"} · page ${viewerSheet.pageNumber}${viewerSheet.title ? ` · ${viewerSheet.title}` : ""}`
                  : "Select a row or a sheet to open it."}
              </CardDescription>
              <CardAction>
                <NativeSelect
                  value={viewer?.sheetId ?? ""}
                  onChange={(e) =>
                    e.target.value && openSheet(Number(e.target.value), null)
                  }
                >
                  <NativeSelectOption value="">Go to sheet…</NativeSelectOption>
                  {ws.sheets.map((s) => (
                    <NativeSelectOption key={s.id} value={s.id}>
                      {s.sheetLabel ?? "—"} (p{s.pageNumber})
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </CardAction>
            </CardHeader>
            {viewerSheet && (
              <CardContent className="flex flex-col gap-2">
                <LocatorOutline
                  sheet={viewerSheet}
                  locator={viewer?.locator ?? null}
                />
                <iframe
                  key={`${viewerSheet.fileId}-${viewerSheet.pageNumber}`}
                  title="Drawing"
                  className="h-96 w-full rounded-md border"
                  src={`/api/files/${viewerSheet.fileId}#page=${viewerSheet.pageNumber}&view=Fit`}
                />
              </CardContent>
            )}
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base font-medium">
                {sel ? sel.description : "Row details"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {sel ? (
                <TakeoffRowPanel
                  key={sel.id}
                  ws={ws}
                  row={sel}
                  projectId={projectId}
                  onOpenSheet={openSheet}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Select a row to see where it comes from and to correct it.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={applyOpen} onOpenChange={setApplyOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apply to the costing sheet?</DialogTitle>
            <DialogDescription>
              Reviewed rows with a known quantity, material rate and labour
              hours are written to this project's costing sheet as lines (labour
              hours become minutes per unit; markup 0% — the quote's own pricing
              then applies). Rows applied before are updated, not duplicated.
              Takeoff markups are not carried into the quote.
            </DialogDescription>
          </DialogHeader>
          {unreviewed > 0 && (
            <Alert variant="destructive">
              <AlertTitle>{unreviewed} row(s) still need review</AlertTitle>
              <AlertDescription>
                Accept, edit or reject every row first.
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setApplyOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!canApply || apply.isPending}
              onClick={() => apply.mutate()}
            >
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function LocatorOutline({
  sheet,
  locator,
}: {
  sheet: { widthPt: number | null; heightPt: number | null };
  locator: string | null;
}) {
  const box = locator
    ? (JSON.parse(locator) as { x: number; y: number; w: number; h: number })
    : null;
  const landscape = (sheet.widthPt ?? 3) >= (sheet.heightPt ?? 2);
  return (
    <div className="flex items-center gap-3">
      <svg
        viewBox={landscape ? "0 0 150 100" : "0 0 100 150"}
        className="h-16 shrink-0 rounded-sm border bg-muted"
        role="img"
        aria-label="Location on sheet"
      >
        {box && (
          <rect
            x={box.x * (landscape ? 150 : 100)}
            y={box.y * (landscape ? 100 : 150)}
            width={Math.max(2, box.w * (landscape ? 150 : 100))}
            height={Math.max(2, box.h * (landscape ? 100 : 150))}
            className="fill-primary/30 stroke-primary"
          />
        )}
      </svg>
      <p className="text-xs text-muted-foreground">
        {box
          ? `Approximate location: ${Math.round(box.x * 100)}–${Math.round((box.x + box.w) * 100)}% across, ${Math.round(box.y * 100)}–${Math.round((box.y + box.h) * 100)}% down the sheet (as reported by the reader).`
          : "No location box for this evidence — page-level reference only."}
      </p>
    </div>
  );
}

function PricingEditor({
  ws,
  projectId,
  adjustments,
  totals,
  onSaved,
}: {
  ws: TakeoffWorkspace;
  projectId: number;
  adjustments: TakeoffAdjustment[];
  totals: ReturnType<typeof computeTakeoffEstimate>;
  onSaved: () => void;
}) {
  const [rate, setRate] = useState(
    ws.run.laborRate === null ? "" : String(ws.run.laborRate),
  );
  const [adj, setAdj] = useState(
    adjustments.map((a) => ({
      ...a,
      pctText: a.pct === null ? "" : String(Math.round(a.pct * 10000) / 100),
    })),
  );
  const save = useMutation({
    mutationFn: () =>
      setTakeoffPricing({
        data: {
          projectId,
          runId: ws.run.id,
          laborRate: rate.trim() === "" ? null : Number(rate),
          adjustments: adj.map(({ pctText, ...a }) => ({
            ...a,
            pct: pctText.trim() === "" ? null : Number(pctText) / 100,
          })),
        },
      }),
    onSuccess: () => {
      toast.success("Pricing saved");
      onSaved();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">
        Labour rate and markups
      </summary>
      <div className="mt-3 flex flex-col gap-2">
        <Field orientation="horizontal" className="w-auto">
          <FieldLabel className="w-40">Labour rate ($/hr)</FieldLabel>
          <Input
            className="max-w-32"
            placeholder="Unknown"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
        </Field>
        {adj.map((a, i) => (
          <div key={a.id} className="flex flex-wrap items-center gap-2 text-sm">
            <Input
              className="max-w-56"
              value={a.label}
              onChange={(e) =>
                setAdj(
                  adj.map((x, j) =>
                    j === i ? { ...x, label: e.target.value } : x,
                  ),
                )
              }
            />
            <Input
              className="max-w-20"
              placeholder="%"
              value={a.pctText}
              onChange={(e) =>
                setAdj(
                  adj.map((x, j) =>
                    j === i ? { ...x, pctText: e.target.value } : x,
                  ),
                )
              }
            />
            <span className="text-xs">% of</span>
            <NativeSelect
              value={a.basis}
              onChange={(e) =>
                setAdj(
                  adj.map((x, j) =>
                    j === i
                      ? {
                          ...x,
                          basis: e.target.value as TakeoffAdjustment["basis"],
                        }
                      : x,
                  ),
                )
              }
            >
              <NativeSelectOption value="material">material</NativeSelectOption>
              <NativeSelectOption value="labor_cost">
                labour cost
              </NativeSelectOption>
              <NativeSelectOption value="direct">
                direct cost
              </NativeSelectOption>
              <NativeSelectOption value="running_subtotal">
                running subtotal
              </NativeSelectOption>
              <NativeSelectOption value="unknown">
                unknown — not applied
              </NativeSelectOption>
            </NativeSelect>
            <span className="text-xs tabular-nums">
              {money(totals.adjustments[i]?.amount ?? null)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setAdj(adj.filter((_, j) => j !== i))}
            >
              <IconX className="size-4" />
            </Button>
            <span className="w-full text-xs text-muted-foreground">
              {a.source}
            </span>
          </div>
        ))}
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setAdj([
                ...adj,
                {
                  id: `adj-${Date.now()}`,
                  label: "Markup",
                  pct: null,
                  pctText: "",
                  basis: "unknown",
                  source: "Added by reviewer",
                },
              ])
            }
          >
            <IconPlus className="size-4" /> Add markup
          </Button>
          <Button
            size="sm"
            onClick={() => save.mutate()}
            disabled={save.isPending}
          >
            Save pricing
          </Button>
        </div>
      </div>
    </details>
  );
}

function AddRowButton({
  projectId,
  runId,
  onDone,
}: {
  projectId: number;
  runId: number;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({
    tab: "electrical" as Discipline,
    description: "",
    unit: "EA",
    qty: "",
    note: "",
  });
  const add = useMutation({
    mutationFn: () => {
      const q = v.qty.trim() === "" ? null : Number(v.qty);
      if (q !== null && !(q >= 0))
        throw new Error("Quantity must be a non-negative number or blank.");
      return addTakeoffRow({
        data: {
          projectId,
          runId,
          tab: v.tab,
          description: v.description,
          unit: v.unit,
          qty: q,
          basis: "manual",
          note: v.note || null,
        },
      });
    },
    onSuccess: () => {
      setOpen(false);
      onDone();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not add"),
  });
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <IconPlus className="size-4" /> Add row
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a row the reading missed</DialogTitle>
            <DialogDescription>
              The quantity is recorded as manually entered.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <NativeSelect
              className="w-full"
              value={v.tab}
              onChange={(e) =>
                setV({ ...v, tab: e.target.value as Discipline })
              }
            >
              {DISCIPLINES.map((d) => (
                <NativeSelectOption key={d} value={d}>
                  {DISCIPLINE_LABEL[d]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Input
              placeholder="Description"
              value={v.description}
              onChange={(e) => setV({ ...v, description: e.target.value })}
            />
            <div className="flex gap-2">
              <Input
                placeholder="Quantity (blank = unknown)"
                value={v.qty}
                onChange={(e) => setV({ ...v, qty: e.target.value })}
              />
              <NativeSelect
                value={v.unit}
                onChange={(e) => setV({ ...v, unit: e.target.value })}
              >
                {TAKEOFF_UNITS.map((u) => (
                  <NativeSelectOption key={u} value={u}>
                    {u}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <Input
              placeholder="Where it comes from / assumption"
              value={v.note}
              onChange={(e) => setV({ ...v, note: e.target.value })}
            />
          </div>
          <DialogFooter>
            <Button
              disabled={!v.description.trim() || add.isPending}
              onClick={() => add.mutate()}
            >
              Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
