import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useTakeoffWorkspace,
  useTakeoffDriver,
  useInvalidateTakeoff,
  type TakeoffRowData,
} from "@/hooks/useTakeoff";
import {
  createTakeoffRun,
  updateTakeoffRow,
  reviewTakeoffRows,
  type RowPatch,
} from "@/services/db/takeoffService";
import {
  locateDrawingRead,
  addDrawingItems,
  applyDrawingChange,
} from "@/services/db/drawingReadService";
import { listFixtureSuggestions } from "@/services/db/fixtureSuggestionService";
import { quantityReady } from "@/lib/takeoff/sheetAdapter";
import { TakeoffProgress } from "./takeoff-progress";
import { LibraryMatchCell } from "@/components/library/drawing-library-match";
import { CatalogueRateCell } from "./catalogue-rate-cell";
import {
  getDisciplineRates,
  matchRunToLibrary,
} from "@/services/db/catalogueService";
import {
  applyBestCatalogueRates,
  matchRunToCatalogue,
} from "@/services/db/takeoffService";

const STAGES: Record<string, string> = {
  queued: "Checking PDF",
  indexing: "Reading sheet list",
  reading_legends: "Reading legends and schedules",
  analysing_plans: "Reading plans",
  building: "Preparing items",
  checking: "Preparing items",
};

export type DrawingApplied = {
  rowIds: string[];
  sheetRevision: number;
  /** Only on an unfinished form: the rows to add to its own grid. */
  draftRows?: ({ id: string } & Record<string, unknown>)[];
};

/** Shared by preview and Scan. All durable state belongs to the saved takeoff. */
export function DrawingReadPanel({
  projectId,
  baseRevision,
  fileId,
  s3Key,
  onApplied,
}: {
  projectId: number;
  baseRevision?: number;
  fileId?: number;
  s3Key?: string;
  onApplied?: (result: DrawingApplied) => Promise<void> | void;
}) {
  const qc = useQueryClient();
  const lookup = useQuery({
    queryKey: ["drawing-read", projectId, fileId, s3Key],
    queryFn: () => locateDrawingRead({ data: { projectId, fileId, s3Key } }),
    staleTime: 0,
    retry: false,
  });
  const [startedRun, setStartedRun] = useState<number>();
  const [revisionBase, setRevisionBase] = useState<number | null>(null);
  const runId = startedRun ?? lookup.data?.runId;
  const workspace = useTakeoffWorkspace(projectId, runId);
  const ws = workspace.data;
  const driver = useTakeoffDriver(projectId, runId, ws?.run.status);
  const invalidate = useInvalidateTakeoff(projectId, runId);
  const [evidence, setEvidence] = useState<number>();
  const evidenceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (evidence) evidenceRef.current?.scrollIntoView({ block: "nearest" });
  }, [evidence]);
  const [editing, setEditing] = useState<string>();
  const [confirmation, setConfirmation] = useState("");
  const start = useMutation({
    mutationFn: (again: boolean) =>
      createTakeoffRun({
        data: {
          projectId,
          drawingFileIds: [lookup.data!.fileId],
          disciplines: ["electrical", "fire_alarm", "communications"],
          templateFileId: null,
          rateSource: "catalogue",
          baseRunId: again ? (runId ?? null) : revisionBase,
          laborRate: null,
          documentRead: true,
        },
      }),
    onSuccess: async (r) => {
      setStartedRun(r.runId);
      setConfirmation("");
      await qc.invalidateQueries({ queryKey: ["drawing-read", projectId] });
    },
  });
  const select = useMutation({
    mutationFn: ({ id, include }: { id: string; include: boolean }) =>
      reviewTakeoffRows({
        data: {
          projectId,
          runId: runId!,
          rowIds: [id],
          action: include ? "accept" : "reject",
        },
      }),
    onSuccess: invalidate,
  });
  const bulk = useMutation({
    mutationFn: (known: boolean) =>
      reviewTakeoffRows({
        data: {
          projectId,
          runId: runId!,
          rowIds: (ws?.rows ?? [])
            .filter((r) => !r.sheetRowId && (!known || !quantityReady(r)))
            .map((r) => r.id),
          action: "reject",
        },
      }),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: (rowId: string) =>
      applyDrawingChange({
        data: {
          projectId,
          runId: runId!,
          rowId,
          baseRevision: baseRevision ?? ws?.sheetRevision ?? 0,
        },
      }),
    onSuccess: async (result, rowId) => {
      await invalidate();
      await qc.invalidateQueries({ queryKey: ["quote-page", projectId] });
      const linked = ws?.rows.find((r) => r.id === rowId)?.sheetRowId;
      await onApplied?.({
        rowIds: linked ? [linked] : [],
        sheetRevision: result.sheetRevision,
        draftRows: result.draftRows,
      });
      toast.success(
        "Reviewed drawing change applied. Existing prices preserved.",
      );
    },
  });
  const rates = useQuery({
    queryKey: ["discipline-rates", projectId > 0 ? projectId : null],
    queryFn: () =>
      getDisciplineRates({
        data: { projectId: projectId > 0 ? projectId : null },
      }),
  });
  const matchLib = useMutation({
    mutationFn: () => matchRunToLibrary({ data: { projectId, runId: runId! } }),
    onSuccess: async (r) => {
      await invalidate();
      toast.success(
        `Library: ${r.auto} suggested, ${r.ambiguous} need a choice, ${r.none} not in library. Confirm each suggestion before adding.`,
      );
    },
  });
  const matchCat = useMutation({
    mutationFn: () =>
      matchRunToCatalogue({ data: { projectId, runId: runId! } }),
    onSuccess: async (r) => {
      await invalidate();
      toast.success(
        `Rate catalogue: ${r.offered} item(s) have candidates to choose from, ${r.none} have no match.`,
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const useBest = useMutation({
    mutationFn: () =>
      applyBestCatalogueRates({ data: { projectId, runId: runId! } }),
    onSuccess: async (r) => {
      await invalidate();
      toast.success(
        `Used the top catalogue match on ${r.applied} item(s). ${r.left} item(s) had no strong match — choose those yourself.`,
      );
    },
    onError: (e) => toast.error(e.message),
  });
  // Older reads started before the catalogue existed: match them once.
  const autoMatched = useRef<number | null>(null);
  const readFinished = !!ws && ["ready", "partial"].includes(ws.run.status);
  useEffect(() => {
    if (
      runId &&
      readFinished &&
      ws?.run.rateSource !== "catalogue" &&
      autoMatched.current !== runId
    ) {
      autoMatched.current = runId;
      matchCat.mutate();
    }
  }, [runId, readFinished, ws?.run.rateSource, matchCat.mutate]);
  const candidates = (ws?.rows ?? []).filter(
    (r) => r.reviewStatus !== "merged",
  );
  const selected = candidates.filter(
    (r) => !r.sheetRowId && r.reviewStatus !== "rejected",
  );
  const add = useMutation({
    mutationFn: () =>
      addDrawingItems({
        data: {
          projectId,
          runId: runId!,
          rowIds: selected.map((r) => r.id),
          baseRevision,
        },
      }),
    onSuccess: async (r) => {
      setConfirmation(`${r.added} items added to this project.`);
      await invalidate();
      await qc.invalidateQueries({ queryKey: ["quote-page", projectId] });
      await qc.invalidateQueries({ queryKey: ["dashboard"] });
      await qc.invalidateQueries({ queryKey: ["audit-log"] });
      await onApplied?.(r);
    },
  });
  const error =
    lookup.error ??
    workspace.error ??
    start.error ??
    select.error ??
    add.error ??
    update.error ??
    bulk.error ??
    matchLib.error;
  const sheet = ws?.sheets.find((s) => s.id === evidence);
  const evidenceFor = (row: TakeoffRowData) =>
    ws?.detections.find((d) => d.rowId === row.id)?.sheetId ??
    ws?.sheets.find((s) => row.dwg?.split(", ").includes(s.sheetLabel ?? ""))
      ?.id;
  const canReview = ws && ["ready", "partial"].includes(ws.run.status);
  return (
    <section className="flex flex-col gap-3 p-4" aria-label="Read drawings">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">Read drawings</h3>
          <p className="text-sm text-muted-foreground">
            Read drawing symbols, schedules and notes to identify items and
            quantities.
          </p>
        </div>
        {!runId && (
          <Button
            disabled={!lookup.data || start.isPending}
            onClick={() => start.mutate(false)}
          >
            {start.isPending ? "Checking PDF…" : "Read drawings"}
          </Button>
        )}
        {runId && ws && !driver.processing && (
          <Button
            variant="outline"
            disabled={start.isPending || !!editing}
            onClick={() => start.mutate(true)}
          >
            Read again
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}
      {!runId && !!lookup.data?.previousReads.length && (
        <NativeSelect
          aria-label="Drawing revision"
          value={revisionBase ?? ""}
          onChange={(e) =>
            setRevisionBase(e.target.value ? Number(e.target.value) : null)
          }
        >
          <NativeSelectOption value="">
            Independent drawing — add new scope
          </NativeSelectOption>
          {lookup.data.previousReads.map((r) => (
            <NativeSelectOption key={r.id} value={r.id}>
              Replaces drawing read #{r.id} ·{" "}
              {new Date(r.createdAt).toLocaleDateString()}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {(lookup.isLoading || (runId && workspace.isLoading)) && (
        <Skeleton className="h-20 w-full" />
      )}
      {ws && (
        <>
          <p className="text-sm font-medium">
            {STAGES[ws.run.status] ??
              (ws.rows.length ? "Review drawing items" : "No usable items yet")}
          </p>
          <p className="text-sm">
            {
              ws.sheets.filter(
                (s) =>
                  s.indexStatus === "done" &&
                  ["done", "skipped"].includes(s.legendStatus) &&
                  ["done", "skipped"].includes(s.planStatus),
              ).length
            }{" "}
            of {ws.sheets.length} pages analysed;{" "}
            {
              ws.sheets.filter(
                (s) =>
                  s.error ||
                  [s.indexStatus, s.legendStatus, s.planStatus].some((v) =>
                    ["failed", "blocked"].includes(v),
                  ),
              ).length
            }{" "}
            need review.
          </p>
          <p className="text-xs text-muted-foreground">
            Read #{ws.run.id} · {lookup.data?.filename}. Progress is saved.
            Processing pauses after the current step when you close this modal;
            reopen it to continue.
          </p>
          <TakeoffProgress
            ws={ws}
            projectId={projectId}
            driver={driver}
            compact
            onOpenSheet={setEvidence}
          />
          {canReview && candidates.length > 0 && (
            <>
              <p className="text-sm text-muted-foreground">
                Select lighting fixtures explicitly; other equipment stays a
                generic project item. Match items to the equipment library to
                bring in material prices and installation times — only confirmed
                matches are used; anything else stays unresolved for the costing
                sheet.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={matchCat.isPending}
                  onClick={() => matchCat.mutate()}
                >
                  {matchCat.isPending
                    ? "Matching…"
                    : "Match rates from catalogue"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={useBest.isPending || matchCat.isPending}
                  onClick={() => useBest.mutate()}
                >
                  {useBest.isPending
                    ? "Applying…"
                    : "Use top catalogue matches"}
                </Button>
                <Button
                  size="sm"
                  disabled={matchLib.isPending}
                  onClick={() => matchLib.mutate()}
                >
                  {matchLib.isPending
                    ? "Matching…"
                    : "Match prices from library"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={bulk.isPending}
                  onClick={() => bulk.mutate(true)}
                >
                  Exclude unresolved quantities
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={bulk.isPending}
                  onClick={() => bulk.mutate(false)}
                >
                  Deselect all
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {candidates.filter((r) => quantityReady(r)).length} of{" "}
                {candidates.length} items have a quantity. Items marked “Needs
                quantity” were on sheets that could not be fully read — use Edit
                to enter the count, or leave them unselected.
              </p>
              <div className="overflow-x-auto rounded-lg border">
                <Table className="min-w-[1080px] table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10" />
                      <TableHead className="w-64">Item</TableHead>
                      <TableHead className="w-20 text-right">Qty</TableHead>
                      <TableHead className="w-32">Type</TableHead>
                      <TableHead className="w-48">
                        Library price &amp; time
                      </TableHead>
                      <TableHead className="w-60">Rate catalogue</TableHead>
                      <TableHead className="w-40">Review</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {candidates.map((row) => (
                      <TableRow
                        key={row.id}
                        className={
                          row.reviewStatus === "rejected" ? "opacity-50" : ""
                        }
                      >
                        <TableCell className="align-top">
                          <Checkbox
                            aria-label={`Select ${row.description}`}
                            checked={row.reviewStatus !== "rejected"}
                            disabled={
                              !!row.sheetRowId ||
                              select.isPending ||
                              add.isPending
                            }
                            onCheckedChange={(v) =>
                              select.mutate({ id: row.id, include: v === true })
                            }
                          />
                        </TableCell>
                        <TableCell className="whitespace-normal align-top">
                          <p className="font-medium break-words">
                            {row.rowKey.split("|")[1]}
                          </p>
                          <p className="line-clamp-2 text-xs text-muted-foreground break-words">
                            {row.description}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {[
                              row.dwg,
                              [row.manufacturer, row.model]
                                .filter(Boolean)
                                .join(" / "),
                            ]
                              .filter(Boolean)
                              .join(" · ") || "—"}
                          </p>
                        </TableCell>
                        <TableCell className="align-top whitespace-nowrap text-right tabular-nums">
                          {row.qty != null ? (
                            `${Number(row.qty)} ${row.unit}`
                          ) : (
                            <Badge variant="outline" className="text-amber-700">
                              Needs quantity
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-normal align-top text-xs">
                          {row.fixtureType ??
                            (row.itemKind === "fixture"
                              ? "Lighting fixture"
                              : "Project-specific item")}
                          {row.workStatus !== "new" && (
                            <Badge variant="outline" className="mt-1">
                              {row.workStatus}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-normal align-top">
                          <LibraryMatchCell
                            row={row}
                            projectId={projectId}
                            runId={runId!}
                            rates={rates.data}
                            onChanged={invalidate}
                            disabled={add.isPending}
                          />
                        </TableCell>
                        <TableCell className="whitespace-normal align-top">
                          <CatalogueRateCell
                            row={row}
                            projectId={projectId}
                            runId={runId!}
                            onChanged={invalidate}
                            disabled={add.isPending}
                          />
                        </TableCell>
                        <TableCell className="align-top">
                          <div className="flex flex-wrap gap-1">
                            {row.sheetRowId ? (
                              <Badge variant="secondary">
                                {row.changeKind === "changed"
                                  ? "Changed — already added"
                                  : "Already added"}
                              </Badge>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setEditing(row.id)}
                              >
                                Edit
                              </Button>
                            )}
                            {row.sheetRowId && row.changeKind === "changed" && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setEditing(row.id)}
                                >
                                  Review change
                                </Button>
                                <Button
                                  size="sm"
                                  disabled={
                                    update.isPending ||
                                    !!editing ||
                                    !quantityReady(row)
                                  }
                                  onClick={() => update.mutate(row.id)}
                                >
                                  Update description and quantity
                                </Button>
                              </>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={!evidenceFor(row)}
                              title={
                                evidenceFor(row)
                                  ? "Inspect supporting drawing page"
                                  : "No source page was identified — review this item manually"
                              }
                              onClick={() => setEvidence(evidenceFor(row))}
                            >
                              Evidence
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {editing && (
                <DrawingRowEditor
                  key={editing}
                  row={candidates.find((r) => r.id === editing)!}
                  projectId={projectId}
                  onDone={async () => {
                    await invalidate();
                    setEditing(undefined);
                  }}
                />
              )}
              {confirmation && (
                <output className="text-sm">{confirmation}</output>
              )}
              {selected.some((r) => !quantityReady(r)) && (
                <p className="text-xs text-destructive">
                  {selected.filter((r) => !quantityReady(r)).length} selected
                  item(s) have no quantity. Enter a quantity with Edit, or use
                  “Exclude unresolved quantities”.
                </p>
              )}
              <div>
                <Button
                  disabled={
                    !selected.length ||
                    selected.some((r) => !quantityReady(r)) ||
                    add.isPending ||
                    select.isPending ||
                    bulk.isPending ||
                    !!editing
                  }
                  onClick={() => add.mutate()}
                >
                  {add.isPending
                    ? "Adding…"
                    : `Add ${selected.length} drawing item${selected.length === 1 ? "" : "s"}`}
                </Button>
              </div>
            </>
          )}
          {sheet && (
            <div
              ref={evidenceRef}
              className="flex flex-col gap-2 rounded border p-3"
            >
              <div className="flex items-center justify-between">
                <span>{sheet.sheetLabel ?? `Page ${sheet.pageNumber}`}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setEvidence(undefined)}
                >
                  Close evidence
                </Button>
              </div>
              <p className="text-sm">
                {ws.detections
                  .filter((d) => d.sheetId === sheet.id)
                  .map((d) => d.note)
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <iframe
                title={`Drawing page ${sheet.pageNumber}`}
                src={`/api/files/${sheet.fileId}#page=${sheet.pageNumber}`}
                className="h-96 w-full border"
              />
              <a
                href={`/api/files/${sheet.fileId}#page=${sheet.pageNumber}`}
                target="_blank"
                rel="noreferrer"
                className="text-sm underline"
              >
                Open supporting page in a new tab
              </a>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function DrawingRowEditor({
  row,
  projectId,
  onDone,
}: {
  row: TakeoffRowData;
  projectId: number;
  onDone: () => void;
}) {
  const editorRef = useRef<HTMLElement>(null);
  useEffect(() => {
    editorRef.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const original = (() => {
    try {
      return JSON.parse(row.original) as {
        description?: string;
        qty?: number | null;
        unit?: string;
      };
    } catch {
      return {};
    }
  })();
  const [patch, setPatch] = useState<RowPatch>({
    description: row.description,
    manufacturer: row.manufacturer,
    model: row.model,
    qty: row.qty,
    unit: row.unit,
    itemKind: row.itemKind,
    fixtureType: row.fixtureType,
    spec: row.spec,
    assumptions: row.assumptions,
  });
  const suggestions = useQuery({
    queryKey: ["fixture-suggestions"],
    queryFn: () => listFixtureSuggestions({ data: {} }),
  });
  const save = useMutation({
    mutationFn: () =>
      updateTakeoffRow({
        data: { projectId, runId: row.runId, rowId: row.id, patch },
      }),
    onSuccess: onDone,
    onError: (e) => toast.error(e.message),
  });
  return (
    <section
      ref={editorRef}
      className="flex flex-col gap-3 rounded border bg-muted/20 p-4"
      aria-label="Edit drawing item"
    >
      <h4 className="font-medium">Edit item · {row.dwg}</h4>
      {row.changeKind === "changed" && (
        <p className="text-sm">
          The new drawing reads: {original.description ?? row.description} ·{" "}
          {original.qty ?? "unknown quantity"} {original.unit ?? row.unit}.
          Saved manual corrections are shown below for review.
        </p>
      )}
      {(
        ["description", "manufacturer", "model", "spec", "assumptions"] as const
      ).map((field) => (
        <Input
          key={field}
          aria-label={field}
          placeholder={field}
          value={patch[field] ?? ""}
          onChange={(e) => setPatch({ ...patch, [field]: e.target.value })}
        />
      ))}
      <div className="flex flex-wrap gap-2">
        <Input
          className="w-32"
          aria-label="Quantity"
          type="number"
          step={patch.unit === "EA" ? "1" : "any"}
          value={patch.qty ?? ""}
          onChange={(e) =>
            setPatch({
              ...patch,
              qty: e.target.value === "" ? null : Number(e.target.value),
            })
          }
        />
        <NativeSelect
          aria-label="Unit"
          value={patch.unit}
          onChange={(e) => setPatch({ ...patch, unit: e.target.value })}
        >
          {["EA", "LF", "SF", "CY", "LS"].map((u) => (
            <NativeSelectOption key={u}>{u}</NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Item kind"
          value={patch.itemKind}
          onChange={(e) =>
            setPatch({
              ...patch,
              itemKind: e.target.value as "fixture" | "equipment",
            })
          }
        >
          <NativeSelectOption value="equipment">
            Generic project item
          </NativeSelectOption>
          <NativeSelectOption value="fixture">
            Lighting fixture
          </NativeSelectOption>
        </NativeSelect>
        <NativeSelect
          aria-label="Existing fixture type"
          value={patch.fixtureType ?? ""}
          onChange={(e) =>
            setPatch({ ...patch, fixtureType: e.target.value || null })
          }
        >
          <NativeSelectOption value="">
            Project-specific (unmatched)
          </NativeSelectOption>
          {[
            ...new Set(
              (suggestions.data ?? []).map((s) =>
                String(s.value.ledRetrofit ?? s.value.description ?? ""),
              ),
            ),
          ]
            .filter(Boolean)
            .map((name) => {
              return (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              );
            })}
        </NativeSelect>
      </div>
      <p className="text-xs text-muted-foreground">
        Choosing a fixture type does not select its historical price.
        Assumptions remain separate from extracted specifications.
      </p>
      <div className="flex gap-2">
        <Button
          disabled={save.isPending || !patch.description?.trim()}
          onClick={() => save.mutate()}
        >
          Save review changes
        </Button>
        <Button variant="outline" disabled={save.isPending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
