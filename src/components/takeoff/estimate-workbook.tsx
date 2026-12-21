/**
 * The estimate as ONE workbook: renders the same structured cell model the
 * Excel export writes (Summary, trade sheets, supporting sheets). Editable
 * cells (QTY., $/UNIT MAT., UNIT LAB.) accept numbers or arithmetic; the
 * server validates and keeps history. Sheet tabs sit at the bottom like a
 * spreadsheet.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet as SidePanel,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { PageEvidence } from "@/components/takeoff/lighting-evidence";
import type { RowMeta, WbSheet, Workbook } from "@/lib/takeoff/est/bidWorkbook";
import type { Cell } from "@/lib/takeoff/xlsxWriter";
import { cn } from "@/lib/utils";
import {
  getProjectCostBook,
  listCostBookSets,
  selectProjectCostBook,
} from "@/services/db/costBookService";
import {
  saveTakeoffCell,
  takeoffLineHistory,
} from "@/services/db/takeoffWorkbookService";

type Field = "qty" | "materialRate" | "hoursPerUnit";
/** Editable columns on trade sheets → the line field they change. */
const EDITABLE: Record<number, Field> = {
  5: "qty",
  8: "materialRate",
  10: "hoursPerUnit",
};
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const workbookKey = (projectId: number, takeoffId: number) =>
  ["takeoff-workbook", projectId, takeoffId] as const;

const money = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const dec = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

function display(c: Cell): string {
  if (!c || c.t === "b") return "";
  const v = c.t === "f" ? c.cached : c.v;
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "string") return v;
  const st = c.s ?? "default";
  if (st === "money" || st === "totalMoney" || st === "inputMoney")
    return money.format(v);
  if (st === "percent") return `${dec.format(v * 100)}%`;
  return dec.format(v);
}
const numeric = (c: Cell) =>
  !!c && (c.t === "n" || (c.t === "f" && typeof c.cached === "number"));

export type EvidenceFile = { sha: string; name: string };

export function EstimateWorkbook({
  projectId,
  takeoffId,
  workbook,
  files,
  sheetPages,
  active,
  onActive,
  focusLine,
}: {
  projectId: number;
  takeoffId: number;
  workbook: Workbook;
  files: EvidenceFile[];
  /** Drawing sheet → file name + page, for the evidence panel. */
  sheetPages: Record<string, { fileName: string; page: number }>;
  active: string;
  onActive: (name: string) => void;
  /** Scroll to and select this line (from Review). */
  focusLine?: { lineId: string; nonce: number } | null;
}) {
  const ws =
    workbook.sheets.find((s) => s.name === active) ?? workbook.sheets[0];
  const main = workbook.sheets.filter((s) => s.kind !== "support");
  const support = workbook.sheets.filter((s) => s.kind === "support");
  const [panel, setPanel] = useState<{ row: number; meta: RowMeta } | null>(
    null,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border bg-background">
      <Grid
        key={ws.name}
        ws={ws}
        projectId={projectId}
        takeoffId={takeoffId}
        onOpenRow={(row, meta) => setPanel({ row, meta })}
        onLink={(l) => onActive(l.sheet)}
        focusLine={focusLine}
      />
      <div className="flex items-center gap-0.5 overflow-x-auto border-t bg-muted/40 px-1 text-sm">
        {main.map((s) => (
          <button
            type="button"
            key={s.name}
            onClick={() => onActive(s.name)}
            className={cn(
              "whitespace-nowrap border-x border-b-2 border-transparent px-3 py-1.5",
              s.name === ws.name
                ? "border-b-primary bg-background font-medium"
                : "text-muted-foreground hover:bg-background/60",
            )}
          >
            {s.name}
          </button>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                className={cn(
                  "flex items-center gap-1 whitespace-nowrap px-3 py-1.5",
                  ws.kind === "support"
                    ? "bg-background font-medium"
                    : "text-muted-foreground hover:bg-background/60",
                )}
              />
            }
          >
            {ws.kind === "support" ? ws.name : "More sheets"}
            <IconChevronDown className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            {support.map((s) => (
              <DropdownMenuItem key={s.name} onClick={() => onActive(s.name)}>
                {s.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SourcePanel
        projectId={projectId}
        takeoffId={takeoffId}
        target={panel}
        files={files}
        sheetPages={sheetPages}
        onClose={() => setPanel(null)}
      />
    </div>
  );
}

function Grid({
  ws,
  projectId,
  takeoffId,
  onOpenRow,
  onLink,
  focusLine,
}: {
  ws: WbSheet;
  projectId: number;
  takeoffId: number;
  onOpenRow: (row: number, meta: RowMeta) => void;
  onLink: (l: NonNullable<RowMeta["link"]>) => void;
  focusLine?: { lineId: string; nonce: number } | null;
}) {
  const qc = useQueryClient();
  const width = Math.max(...ws.sheet.rows.map((r) => r.length), 1);
  const [showHeader, setShowHeader] = useState(ws.kind !== "trade");
  const firstRow = showHeader ? 1 : ws.headerRow;
  const rows = useMemo(
    () =>
      ws.sheet.rows
        .map((cells, i) => ({ r: i + 1, cells }))
        .filter((x) => x.r >= firstRow),
    [ws, firstRow],
  );
  const [sel, setSel] = useState<{ r: number; c: number }>({
    r: ws.headerRow + 1,
    c: ws.kind === "trade" ? 5 : 0,
  });
  const [edit, setEdit] = useState<{
    r: number;
    c: number;
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const editable = (r: number, c: number) =>
    ws.kind === "trade" && ws.meta[r]?.kind === "line" && c in EDITABLE;
  const rawFor = (r: number, c: number): string => {
    const meta = ws.meta[r];
    const field = EDITABLE[c];
    const saved = meta?.expressions?.[field];
    if (saved) return saved;
    const cell = ws.sheet.rows[r - 1]?.[c];
    return cell && cell.t === "n" ? String(cell.v) : "";
  };

  const save = useMutation({
    mutationFn: (v: { r: number; c: number; text: string }) =>
      saveTakeoffCell({
        data: {
          projectId,
          takeoffId,
          lineId: ws.meta[v.r]?.lineId as string,
          field: EDITABLE[v.c],
          expression: v.text,
        },
      }),
    onSuccess: (res) => {
      if (!res.ok) {
        setError(res.error);
        toast.error(`Not saved: ${res.error}`);
        return;
      }
      setError(null);
      qc.invalidateQueries({ queryKey: workbookKey(projectId, takeoffId) });
      qc.invalidateQueries({ queryKey: ["takeoff-line-history"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save the cell"),
  });

  // Jump to a line requested from Review.
  useEffect(() => {
    if (!focusLine) return;
    const hit = Object.entries(ws.meta).find(
      ([, m]) => m.lineId === focusLine.lineId,
    );
    if (!hit) return;
    const r = Number(hit[0]);
    setShowHeader(false);
    setSel({ r, c: 5 });
    requestAnimationFrame(() =>
      box.current
        ?.querySelector(`[data-row="${r}"]`)
        ?.scrollIntoView({ block: "center" }),
    );
  }, [focusLine, ws]);

  // Enter/Tab commit and then blur: only the first commit saves.
  const committed = useRef(false);
  const commit = (move: { dr: number; dc: number } | null) => {
    if (!edit || committed.current) return;
    committed.current = true;
    const before = rawFor(edit.r, edit.c);
    if (edit.text.trim() !== before.trim()) save.mutate(edit);
    setEdit(null);
    if (move) go(move.dr, move.dc);
    box.current?.focus();
  };
  const go = (dr: number, dc: number) =>
    setSel((s) => {
      const visible = rows.map((x) => x.r);
      const i = visible.indexOf(s.r);
      const r =
        visible[Math.min(visible.length - 1, Math.max(0, i + dr))] ?? s.r;
      return { r, c: Math.min(width - 1, Math.max(0, s.c + dc)) };
    });

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (edit) return;
    committed.current = false;
    const k = e.key;
    if (k === "ArrowDown") go(1, 0);
    else if (k === "ArrowUp") go(-1, 0);
    else if (k === "ArrowLeft") go(0, -1);
    else if (k === "ArrowRight" || k === "Tab") go(0, e.shiftKey ? -1 : 1);
    else if (k === "Enter" || k === "F2") {
      if (editable(sel.r, sel.c))
        setEdit({ ...sel, text: rawFor(sel.r, sel.c) });
      else if (ws.meta[sel.r]?.link)
        onLink(ws.meta[sel.r].link as NonNullable<RowMeta["link"]>);
    } else if ((k === "Delete" || k === "Backspace") && editable(sel.r, sel.c))
      save.mutate({ ...sel, text: "" });
    else if (k.length === 1 && /[\d.=+\-(]/.test(k) && editable(sel.r, sel.c))
      setEdit({ ...sel, text: k });
    else return;
    e.preventDefault();
  };

  const onPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (edit || !editable(sel.r, sel.c)) return;
    e.preventDefault();
    const values = e.clipboardData
      .getData("text/plain")
      .replace(/\r/g, "")
      .split("\n")
      .filter((x, i, a) => x !== "" || i < a.length - 1)
      .map((line) => line.split("\t")[0].trim());
    // Down the same column, editable line rows only.
    const targets = rows
      .map((x) => x.r)
      .filter((r) => r >= sel.r && editable(r, sel.c))
      .slice(0, values.length);
    targets.forEach((r, i) => {
      save.mutate({ r, c: sel.c, text: values[i] });
    });
    toast.info(
      `Pasting ${targets.length} value(s) into ${ws.sheet.rows[ws.headerRow - 1]?.[sel.c] && display(ws.sheet.rows[ws.headerRow - 1][sel.c])}`,
    );
  };

  const widths = ws.sheet.colWidths ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {ws.kind === "trade" && (
        <button
          type="button"
          onClick={() => setShowHeader((x) => !x)}
          className="flex items-center gap-1 border-b px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted/50"
        >
          {showHeader ? (
            <IconChevronDown className="size-3.5" />
          ) : (
            <IconChevronRight className="size-3.5" />
          )}
          Project information (rows 1–{ws.headerRow - 1})
        </button>
      )}
      {error && (
        <div className="border-b bg-destructive/10 px-2 py-1 text-xs text-destructive">
          {error} — the previous value was kept.
        </div>
      )}
      <div
        ref={box}
        role="application"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the spreadsheet grid takes keyboard focus for arrow-key navigation
        tabIndex={0}
        aria-label={`${ws.name} worksheet`}
        onKeyDown={onKey}
        onPaste={onPaste}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        <table className="border-separate border-spacing-0 text-[13px]">
          <colgroup>
            <col className="w-10" />
            {Array.from({ length: width }, (_, c) => (
              <col
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed column positions
                key={c}
                style={{ width: `${Math.max(4, widths[c] ?? 12) * 7.5}px` }}
              />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="sticky top-0 left-0 z-30 h-6 border-b border-r bg-muted" />
              {Array.from({ length: width }, (_, c) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed column positions
                  key={c}
                  className="sticky top-0 z-20 h-6 border-b border-r bg-muted px-1 text-center text-[11px] font-normal text-muted-foreground"
                >
                  {LETTERS[c]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ r, cells }) => {
              const meta = ws.meta[r];
              const isHeader = r === ws.headerRow;
              return (
                <tr
                  key={r}
                  data-row={r}
                  className={cn(
                    meta?.kind === "line" &&
                      meta.budget &&
                      "bg-amber-50/70 dark:bg-amber-950/20",
                    (meta?.kind === "subtotal" || meta?.kind === "total") &&
                      "font-medium",
                    (meta?.kind === "section" ||
                      meta?.kind === "division" ||
                      meta?.kind === "csi") &&
                      "bg-muted/40",
                  )}
                >
                  <td
                    className={cn(
                      "sticky left-0 z-10 border-b border-r bg-muted px-1 text-right text-[11px] text-muted-foreground",
                      isHeader && "top-6 z-20",
                    )}
                  >
                    {r}
                  </td>
                  {Array.from({ length: width }, (_, c) => {
                    const cell = cells[c] ?? null;
                    const selected = sel.r === r && sel.c === c;
                    const canEdit = editable(r, c);
                    const editing = edit && edit.r === r && edit.c === c;
                    const field = EDITABLE[c];
                    const expr = canEdit
                      ? meta?.expressions?.[field]
                      : undefined;
                    const isNotes =
                      ws.kind === "trade" && c === 12 && meta?.kind === "line";
                    const linkable = meta?.link && c === 0;
                    return (
                      // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard is handled by the grid (arrows, Enter, F2)
                      <td
                        // biome-ignore lint/suspicious/noArrayIndexKey: fixed column positions
                        key={c}
                        onClick={() => {
                          setSel({ r, c });
                          if (isNotes && meta) onOpenRow(r, meta);
                          if (linkable && meta?.link) onLink(meta.link);
                        }}
                        onDoubleClick={() => {
                          if (!canEdit) return;
                          committed.current = false;
                          setEdit({ r, c, text: rawFor(r, c) });
                        }}
                        title={
                          expr
                            ? `Saved entry: ${expr}`
                            : meta?.kind === "line" && meta.partial && c === 5
                              ? "Minimum quantity — part of the scope is unread or ambiguous"
                              : undefined
                        }
                        className={cn(
                          "relative h-[22px] border-b border-r border-border/60 px-1.5 align-top",
                          isHeader &&
                            "sticky top-6 z-10 bg-muted font-medium text-foreground",
                          cell?.s === "wrap" || cell?.s === "note"
                            ? "whitespace-normal break-words"
                            : "truncate whitespace-nowrap",
                          cell?.s === "note" && "text-xs text-muted-foreground",
                          cell?.s === "title" && "text-base font-semibold",
                          cell?.s === "bold" && "font-medium",
                          numeric(cell) && "text-right tabular-nums",
                          canEdit && "bg-yellow-50 dark:bg-yellow-950/30",
                          canEdit &&
                            cell?.t === "b" &&
                            "bg-yellow-100/80 dark:bg-yellow-900/30",
                          meta?.partial &&
                            c === 5 &&
                            meta.kind === "line" &&
                            "text-amber-700 dark:text-amber-400",
                          (isNotes || linkable) &&
                            "cursor-pointer hover:underline",
                          linkable && "text-primary",
                          selected &&
                            "outline outline-2 -outline-offset-2 outline-primary",
                        )}
                      >
                        {editing ? (
                          <input
                            // biome-ignore lint/a11y/noAutofocus: spreadsheet cell editor
                            autoFocus
                            aria-label={`Edit ${field}`}
                            className="absolute inset-0 w-full bg-background px-1.5 text-right tabular-nums outline outline-2 outline-primary"
                            value={edit.text}
                            onChange={(e) =>
                              setEdit({ ...edit, text: e.target.value })
                            }
                            onBlur={() => commit(null)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commit({ dr: 1, dc: 0 });
                              } else if (e.key === "Tab") {
                                e.preventDefault();
                                commit({ dr: 0, dc: e.shiftKey ? -1 : 1 });
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setEdit(null);
                                box.current?.focus();
                              }
                            }}
                          />
                        ) : (
                          <>
                            {ws.kind === "trade" &&
                            meta?.kind === "line" &&
                            (cell?.s === "wrap" || cell?.s === "note") ? (
                              <span className="line-clamp-3">
                                {display(cell)}
                              </span>
                            ) : (
                              display(cell)
                            )}
                            {canEdit && cell?.t === "b" && (
                              <span className="text-[11px] text-muted-foreground">
                                missing
                              </span>
                            )}
                            {c === 4 &&
                              ws.kind === "trade" &&
                              meta?.kind === "line" &&
                              meta.budget && (
                                <Badge
                                  variant="outline"
                                  className="ml-1 h-4 border-amber-400 px-1 text-[10px] text-amber-700"
                                >
                                  Budget
                                </Badge>
                              )}
                            {c === 4 &&
                              ws.kind === "trade" &&
                              meta?.kind === "line" &&
                              meta.partial && (
                                <Badge
                                  variant="outline"
                                  className="ml-1 h-4 px-1 text-[10px]"
                                >
                                  At least
                                </Badge>
                              )}
                            {c === 4 && (meta?.issues?.length ?? 0) > 0 && (
                              <Badge
                                variant="outline"
                                className="ml-1 h-4 border-destructive/50 px-1 text-[10px] text-destructive"
                              >
                                {meta?.issues?.length} issue
                              </Badge>
                            )}
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SourcePanel({
  projectId,
  takeoffId,
  target,
  files,
  sheetPages,
  onClose,
}: {
  projectId: number;
  takeoffId: number;
  target: { row: number; meta: RowMeta } | null;
  files: EvidenceFile[];
  sheetPages: Record<string, { fileName: string; page: number }>;
  onClose: () => void;
}) {
  const lineId = target?.meta.lineId;
  const history = useQuery({
    queryKey: ["takeoff-line-history", takeoffId, lineId],
    queryFn: () =>
      takeoffLineHistory({
        data: { projectId, takeoffId, lineId: lineId as string },
      }),
    enabled: !!lineId,
  });
  const sheets = (target?.meta.dwg ?? "")
    .split(/,\s*/)
    .filter(Boolean)
    .slice(0, 4);
  const LABEL: Record<string, string> = {
    qty: "Quantity",
    materialRate: "$/unit material",
    hoursPerUnit: "Unit labor (h)",
  };
  return (
    <SidePanel open={!!target} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-[min(560px,95vw)] overflow-y-auto sm:max-w-[560px]">
        <SheetHeader>
          <SheetTitle>Source & history — row {target?.row}</SheetTitle>
          <SheetDescription>
            Drawing evidence, linked issues and every saved change to this line.
            Your place in the worksheet is kept.
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-6 text-sm">
          {(target?.meta.issues?.length ?? 0) > 0 && (
            <section className="flex flex-col gap-1">
              <h3 className="font-medium">Review issues</h3>
              <ul className="list-disc pl-4 text-xs">
                {target?.meta.issues?.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </section>
          )}
          <section className="flex flex-col gap-1">
            <h3 className="font-medium">Source</h3>
            <p className="whitespace-pre-wrap text-xs text-muted-foreground">
              {target?.meta.source ?? "—"}
            </p>
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">
              Drawings ({target?.meta.dwg || "none"})
            </h3>
            {sheets.map((sh) => {
              const p = sheetPages[sh];
              const f = p && files.find((x) => x.name === p.fileName);
              return f && p ? (
                <div key={sh} className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    {sh} · {p.fileName} p.{p.page}
                  </span>
                  <PageEvidence
                    takeoffId={takeoffId}
                    fileSha={f.sha}
                    page={p.page}
                    boxes={[]}
                    className="max-h-80"
                  />
                </div>
              ) : (
                <span key={sh} className="text-xs text-muted-foreground">
                  {sh}: page not found in the uploaded files
                </span>
              );
            })}
          </section>
          {lineId && (
            <section className="flex flex-col gap-1">
              <h3 className="font-medium">Cell history</h3>
              {history.isLoading ? (
                <Skeleton className="h-16 w-full" />
              ) : !history.data?.length ? (
                <p className="text-xs text-muted-foreground">
                  No edits — values are from the drawings and the Price Book.
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5 text-xs">
                  {history.data.map((h) => (
                    <li key={h.id} className="rounded border p-2">
                      <div className="font-medium">
                        {LABEL[h.field] ?? h.field}:{" "}
                        {h.prevExpression ?? h.prevValue ?? "blank"} →{" "}
                        {h.expression === ""
                          ? "reverted to reader value"
                          : h.expression}
                        {h.value !== null && h.expression !== String(h.value)
                          ? ` = ${h.value}`
                          : ""}
                      </div>
                      <div className="text-muted-foreground">
                        {h.actor ?? "Unknown"} ·{" "}
                        {new Date(h.at).toLocaleString()}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {target?.meta.expressions && (
                <Button
                  size="sm"
                  variant="outline"
                  className="self-start"
                  onClick={() =>
                    toast.info(
                      "Select the cell and press Delete to revert it to the reader value.",
                    )
                  }
                >
                  How to revert
                </Button>
              )}
            </section>
          )}
        </div>
      </SheetContent>
    </SidePanel>
  );
}

/** Project Price Book selection / confirmation (reprices without re-reading). */
export function PriceBookPicker({ projectId }: { projectId: number }) {
  const qc = useQueryClient();
  const sets = useQuery({
    queryKey: ["cost-book-sets"],
    queryFn: () => listCostBookSets(),
  });
  const current = useQuery({
    queryKey: ["project-cost-book", projectId],
    queryFn: () => getProjectCostBook({ data: projectId }),
  });
  const select = useMutation({
    mutationFn: (setId: number | null) =>
      selectProjectCostBook({ data: { projectId, setId } }),
    onSuccess: () => {
      toast.success(
        "Price Book saved — the estimate was repriced from saved quantities (no drawings re-read).",
      );
      qc.invalidateQueries({ queryKey: ["project-cost-book", projectId] });
      qc.invalidateQueries({ queryKey: ["takeoff-workbook"] });
      qc.invalidateQueries();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not select"),
  });
  const cur = current.data;
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <div className="font-medium">Price Book for this project</div>
      <p className="text-xs text-muted-foreground">
        {cur
          ? `Selected: "${cur.title}" (${cur.label}) by ${cur.selectedBy ?? "unknown"} on ${new Date(cur.selectedAt).toLocaleDateString()}. Historical rates are provisional starter data until reviewed; vendor budgets are never treated as accepted quotes.`
          : "None selected — lines stay unpriced (blank, never zero) until you choose one."}
      </p>
      <div className="flex flex-wrap gap-2">
        {(sets.data ?? []).map((s) => (
          <Button
            key={s.id}
            size="sm"
            variant={cur?.setId === s.id ? "default" : "outline"}
            disabled={select.isPending}
            onClick={() => select.mutate(s.id)}
          >
            {cur?.setId === s.id ? "✓ " : ""}
            {s.title} ({s.rowCount} rates)
          </Button>
        ))}
        {cur && (
          <Button
            size="sm"
            variant="ghost"
            disabled={select.isPending}
            onClick={() => select.mutate(null)}
          >
            Clear selection
          </Button>
        )}
        {sets.data?.length === 0 && (
          <span className="text-xs text-muted-foreground">
            No Price Books imported yet — import one on the Price Book page.
          </span>
        )}
      </div>
    </div>
  );
}
