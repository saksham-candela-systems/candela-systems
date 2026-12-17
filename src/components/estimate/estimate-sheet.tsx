/**
 * The Job Costing grid in the contractor "Estimate" layout.
 *
 * # | DWG | CSI no. | Description | Qty | Calc | Unit | $/Unit mat | $ Total mat
 * | Unit hrs | Total hrs | Labor $ | Line total | Source | Status | Evidence
 *
 * Tabs for Electrical / Fire Alarm / Communications; inside each, collapsible
 * CSI division > section > sub-group header rows that show subtotals only.
 * Computed columns are read-only and a missing input shows blank, never
 * $0.00. Each tab ends with its subtotal, markup lines (explicit basis) and
 * tab total; the grand total adds the tabs.
 */
import {
  IconChevronDown,
  IconChevronRight,
  IconDownload,
  IconEye,
  IconFileSpreadsheet,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { Fragment, useMemo, useState } from "react";
import {
  ChangeHistoryDialog,
  RowHistoryButton,
  TableHistoryButton,
} from "@/components/editable/change-history";
import { ExpressionCell } from "@/components/editable/expression-cell";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  buildEstimate,
  ESTIMATE_TABS,
  ESTIMATE_UNITS,
  type EstimateLine,
  type EstimateMarkup,
  type EstimateSourceRow,
  type EstimateTab,
  MARKUP_BASIS_LABEL,
  type MarkupBasis,
  type MarkupKind,
  type Money,
  RATE_STATUS_LABEL,
  type RateStatus,
  type SectionNode,
  TAB_LABEL,
  toEstimateLines,
} from "@/lib/estimate/model";
import {
  ESTIMATE_COLUMNS,
  type EstimateField,
  type PastedLine,
  parseEstimatePaste,
} from "@/lib/estimate/paste";
import { PRESETS, type PresetId } from "@/lib/estimating/policy";
import { evaluateCell } from "@/lib/numericExpression";
import {
  ESTIMATE_SPECS,
  liveRaw,
  type RowExprField,
} from "@/lib/sheetExpressions";
import { cn } from "@/lib/utils";
import { EstimateEvidenceDialog } from "./estimate-evidence-dialog";
import { EstimateRatePicker, type PickedRate } from "./estimate-rate-picker";

export type EstimateRowPatch = {
  dwg?: string | null;
  csi?: string | null;
  description?: string;
  qty?: number | null;
  calcText?: string | null;
  unit?: string;
  matUnit?: number | null;
  unitHours?: number | null;
  rateSource?: string | null;
  rateStatus?: RateStatus | null;
  tab?: EstimateTab;
  sectionPath?: string | null;
  /** Raw arithmetic entries for the numbers set in this patch. */
  rawInputs?: Partial<Record<RowExprField, string | null>>;
};

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});
const HRS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const money = (n: number | null) => (n === null ? "" : USD.format(n));
const hours = (n: number | null) => (n === null ? "" : HRS.format(n));

const STATUS_CLASS: Record<RateStatus, string> = {
  matched: "border-emerald-300 bg-emerald-50 text-emerald-800",
  ambiguous: "border-amber-300 bg-amber-50 text-amber-800",
  unmatched: "border-red-300 bg-red-50 text-red-800",
  manual: "border-sky-300 bg-sky-50 text-sky-800",
  placeholder: "border-muted bg-muted text-muted-foreground",
};

const CELL =
  "h-8 w-full rounded-none border-0 bg-transparent px-2 text-sm shadow-none " +
  "hover:bg-muted/40 focus-visible:bg-background focus-visible:ring-2 " +
  "focus-visible:ring-inset focus-visible:ring-primary/60";
const TD = "border-r border-b border-border p-0 align-middle";
const RO =
  "border-r border-b border-border bg-muted/30 px-2 text-right text-sm tabular-nums";

const WIDTH: Record<EstimateField, string> = {
  index: "w-10",
  dwg: "w-20",
  csi: "w-24",
  description: "w-72",
  qty: "w-20",
  calcText: "w-32",
  unit: "w-20",
  matUnit: "w-24",
  totalMat: "w-28",
  unitHours: "w-20",
  totalHrs: "w-24",
  laborDollars: "w-28",
  lineTotal: "w-28",
  rateSource: "w-48",
  rateStatus: "w-28",
  evidence: "w-20",
};

/** Text/number cell that commits on blur or Enter (so typing is smooth). */
function CellInput({
  value,
  onCommit,
  numeric,
  label,
  onPaste,
  onFocus,
  placeholder,
}: {
  value: string;
  onCommit: (v: string) => void;
  numeric?: boolean;
  label: string;
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  onFocus?: () => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      aria-label={label}
      className={cn(CELL, numeric && "text-right tabular-nums")}
      value={draft ?? value}
      placeholder={placeholder}
      inputMode={numeric ? "decimal" : undefined}
      onFocus={onFocus}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft !== value) onCommit(draft);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setDraft(null);
          (e.target as HTMLInputElement).blur();
        }
      }}
      onPaste={onPaste}
    />
  );
}

export function EstimateSheet({
  rows,
  laborRate,
  laborRateRaw = null,
  onLaborRateChange,
  markups,
  onMarkupsChange,
  onRowChange,
  onAddRow,
  onRemoveRow,
  onPasteLines,
  scopeId,
  projectName,
  historyProjectId = null,
}: {
  rows: EstimateSourceRow[];
  /** $/hr; null = blank → hours only. */
  laborRate: number | null;
  laborRateRaw?: string | null;
  onLaborRateChange: (rate: number | null, raw?: string | null) => void;
  markups: EstimateMarkup[];
  onMarkupsChange: (m: EstimateMarkup[]) => void;
  onRowChange: (id: string, patch: EstimateRowPatch) => void;
  onAddRow: (tab: EstimateTab) => void;
  onRemoveRow: (id: string) => void;
  /** Write pasted lines starting at `fromRowId` (or append when null). */
  onPasteLines: (
    tab: EstimateTab,
    fromRowId: string | null,
    lines: PastedLine[],
    overwrite: boolean,
  ) => void;
  /** Takeoff scope (project id, or −draft id) for evidence and rate choices. */
  scopeId: number | null;
  projectName: string;
  /** Saved project whose change history the History buttons show. */
  historyProjectId?: number | null;
}) {
  const [tab, setTab] = useState<EstimateTab>("electrical");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<EstimateLine | null>(null);
  const [historyRow, setHistoryRow] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyTarget =
    historyProjectId !== null
      ? ({ table: "estimate_rows", projectId: historyProjectId } as const)
      : null;
  const [evidence, setEvidence] = useState<EstimateLine | null>(null);
  const [pasteReport, setPasteReport] = useState<
    { row: number; reason: string; text: string }[] | null
  >(null);
  const [focus, setFocus] = useState<{
    rowId: string;
    field: EstimateField;
  } | null>(null);

  const lines = useMemo(
    () => toEstimateLines(rows, laborRate),
    [rows, laborRate],
  );
  const totals = useMemo(() => buildEstimate(lines, markups), [lines, markups]);
  const tabNode = totals.tabs.find((t) => t.tab === tab)!;
  const sourceById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  const editions = useMemo(() => {
    const years = new Set<number>();
    for (const l of lines) {
      if (!l.rateSource || !/\(supplied estimating input\)$/.test(l.rateSource))
        continue;
      const y = /\b(19|20)\d{2}\b/.exec(l.rateSource);
      if (y) years.add(Number(y[0]));
    }
    return [...years].sort();
  }, [lines]);
  const legacyCount = lines.filter((l) => l.legacy).length;

  const toggle = (key: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const handlePaste = (
    e: React.ClipboardEvent<HTMLInputElement>,
    rowId: string,
    field: EstimateField,
  ) => {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(text.trim())) return; // single value → normal paste
    e.preventDefault();
    const res = parseEstimatePaste(text, field);
    onPasteLines(tab, res.byHeader ? null : rowId, res.lines, !res.byHeader);
    setPasteReport(res.problems.length ? res.problems : null);
    toast.success(
      `Pasted ${res.lines.length} line(s)${res.byHeader ? " by header name" : ""}${res.problems.length ? ` — ${res.problems.length} row(s) need a look` : ""}.`,
    );
  };

  const addMarkup = () =>
    onMarkupsChange([
      ...markups,
      {
        id: `mk-${Date.now().toString(36)}`,
        tab,
        kind: "overhead",
        label: "Overhead",
        basis: "subtotal",
        pct: null,
      },
    ]);
  const setMarkup = (id: string, patch: Partial<EstimateMarkup>) =>
    onMarkupsChange(markups.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  const download = async (kind: "csv" | "xlsx") => {
    const { estimateCsv, estimateWorkbook } = await import(
      "@/lib/estimate/export"
    );
    const name = (projectName || "estimate").replace(/[^\w.-]+/g, "_");
    const blob =
      kind === "csv"
        ? new Blob([estimateCsv(totals, laborRate)], { type: "text/csv" })
        : new Blob(
            [
              estimateWorkbook(
                totals,
                laborRate,
                projectName || "Estimate",
              ) as BlobPart,
            ],
            {
              type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            },
          );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name}-estimate.${kind}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const subtotalCells = (m: Money, strong = false) => (
    <>
      <td className={cn(RO, strong && "font-semibold")}>{money(m.mat)}</td>
      <td className={RO} />
      <td className={cn(RO, strong && "font-semibold")}>{hours(m.hrs)}</td>
      <td className={cn(RO, strong && "font-semibold")}>
        {laborRate ? money(m.labor) : ""}
      </td>
      <td className={cn(RO, strong && "font-semibold")}>{money(m.total)}</td>
      <td className={RO} colSpan={3} />
    </>
  );

  const headerRow = (key: string, title: string, m: Money, depth: number) => (
    <tr
      key={key}
      className={cn(
        depth === 0
          ? "bg-muted/70"
          : depth === 1
            ? "bg-muted/40"
            : "bg-muted/20",
      )}
    >
      <td className={cn(TD, "px-2")} colSpan={8}>
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-1 text-left text-sm",
            depth === 0
              ? "font-semibold"
              : depth === 1
                ? "font-medium"
                : "italic",
          )}
          style={{ paddingLeft: depth * 12 }}
          onClick={() => toggle(key)}
          aria-expanded={!collapsed.has(key)}
        >
          {collapsed.has(key) ? (
            <IconChevronRight className="size-4 shrink-0" />
          ) : (
            <IconChevronDown className="size-4 shrink-0" />
          )}
          {title}
        </button>
      </td>
      {subtotalCells(m)}
    </tr>
  );

  const lineRow = (l: EstimateLine) => {
    const src = sourceById.get(l.id);
    const status: RateStatus | null =
      l.rateStatus ??
      (l.matUnit !== null || l.unitHours !== null ? "manual" : null);
    const cell = (
      field: EstimateField,
      value: string,
      commit: (v: string) => void,
      numeric = false,
      placeholder?: string,
    ) => (
      <td className={TD}>
        <CellInput
          label={`${ESTIMATE_COLUMNS.find((c) => c.field === field)?.label} line ${l.index + 1}`}
          value={value}
          numeric={numeric}
          placeholder={placeholder}
          onCommit={commit}
          onFocus={() => setFocus({ rowId: l.id, field })}
          onPaste={(e) => handlePaste(e, l.id, field)}
        />
      </td>
    );
    const exprCell = (field: RowExprField, value: number | null) => {
      const spec = ESTIMATE_SPECS[field];
      return (
        <td className={TD}>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: focus tracking only */}
          <div onFocus={() => setFocus({ rowId: l.id, field })}>
            <ExpressionCell
              label={`${ESTIMATE_COLUMNS.find((c) => c.field === field)?.label} line ${l.index + 1}`}
              value={value}
              raw={liveRaw(src?.cellInputs?.[field], value, spec)}
              spec={spec}
              className={cn(CELL, "h-8")}
              onPaste={(e) => handlePaste(e, l.id, field)}
              onCommit={async (raw) => {
                const r = evaluateCell(raw, spec);
                if (!r.ok) throw new Error(r.error);
                onRowChange(l.id, {
                  [field]: r.stored,
                  rawInputs: { [field]: r.isExpression ? r.raw : null },
                });
              }}
            />
          </div>
        </td>
      );
    };
    return (
      <tr
        key={l.id}
        className={cn(
          "hover:bg-muted/20",
          focus?.rowId === l.id && "bg-primary/5",
        )}
      >
        <td
          className={cn(TD, "px-2 text-center text-xs text-muted-foreground")}
        >
          <div className="flex items-center justify-between gap-1">
            <span>{l.index + 1}</span>
            <button
              type="button"
              aria-label={`Remove line ${l.index + 1}`}
              className="text-muted-foreground opacity-40 hover:text-destructive hover:opacity-100"
              onClick={() => onRemoveRow(l.id)}
            >
              <IconTrash className="size-3.5" />
            </button>
          </div>
        </td>
        {cell("dwg", l.dwg ?? "", (v) =>
          onRowChange(l.id, { dwg: v.trim() || null }),
        )}
        {cell("csi", l.csi ?? "", (v) =>
          onRowChange(l.id, { csi: v.trim() || null, sectionPath: null }),
        )}
        <td className={TD}>
          <CellInput
            label={`Description line ${l.index + 1}`}
            value={l.description}
            placeholder="Item description"
            onCommit={(v) => onRowChange(l.id, { description: v })}
            onFocus={() => setFocus({ rowId: l.id, field: "description" })}
            onPaste={(e) => handlePaste(e, l.id, "description")}
          />
          {l.details && (
            <p
              className="truncate px-2 pb-1 text-xs text-muted-foreground"
              title={l.details}
            >
              {l.details}
            </p>
          )}
        </td>
        {exprCell("qty", l.qty === 0 && !src?.cellInputs?.qty ? null : l.qty)}
        {cell("calcText", l.calcText ?? "", (v) =>
          onRowChange(l.id, { calcText: v.trim() || null }),
        )}
        <td className={TD}>
          <NativeSelect
            aria-label={`Unit line ${l.index + 1}`}
            className="h-8 w-full rounded-none border-0 bg-transparent text-sm shadow-none"
            value={l.unit}
            onChange={(e) => onRowChange(l.id, { unit: e.target.value })}
          >
            {ESTIMATE_UNITS.map((u) => (
              <NativeSelectOption key={u} value={u}>
                {u}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </td>
        {exprCell("matUnit", l.matUnit)}
        <td className={RO}>{money(l.maths.totalMat)}</td>
        {exprCell("unitHours", l.unitHours)}
        <td className={RO}>{hours(l.maths.totalHrs)}</td>
        <td className={RO}>{money(l.maths.laborDollars)}</td>
        <td
          className={cn(RO, "font-medium")}
          title={
            l.legacy
              ? "Original retrofit pricing — kept until this line is edited"
              : l.maths.partial
                ? "Part of this line is missing (material, hours or labour rate)"
                : undefined
          }
        >
          {money(l.maths.lineTotal)}
          {l.legacy && (
            <span className="ml-1 text-[10px] text-muted-foreground">
              orig.
            </span>
          )}
          {!l.legacy && l.maths.partial && (
            <span className="ml-1 text-[10px] text-amber-700">part</span>
          )}
        </td>
        <td className={cn(TD, "px-1")}>
          <button
            type="button"
            className="w-full truncate rounded px-1 py-1 text-left text-xs hover:bg-muted"
            title={l.rateSource ?? "Choose a rate"}
            onClick={() => setPicker(l)}
          >
            {l.rateSource ?? <span className="text-primary">Choose rate…</span>}
          </button>
        </td>
        <td className={cn(TD, "px-1")}>
          {status && (
            <Badge
              variant="outline"
              className={cn("text-[11px]", STATUS_CLASS[status])}
            >
              {RATE_STATUS_LABEL[status]}
            </Badge>
          )}
        </td>
        <td className={cn(TD, "px-1 text-center")}>
          {src?.drawingSource && scopeId !== null ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2"
              onClick={() => setEvidence(l)}
            >
              <IconEye className="size-3.5" />
              View
            </Button>
          ) : null}
          {historyTarget && (
            <RowHistoryButton
              label={l.description || `line ${l.index + 1}`}
              onClick={() => {
                setHistoryRow({
                  id: l.id,
                  label: l.description || `Line ${l.index + 1}`,
                });
                setHistoryOpen(true);
              }}
            />
          )}
        </td>
      </tr>
    );
  };

  const sectionRows = (sec: SectionNode) => (
    <Fragment key={sec.key}>
      {headerRow(sec.key, sec.title, sec.totals, 1)}
      {!collapsed.has(sec.key) && (
        <>
          {sec.lines.map(lineRow)}
          {sec.subgroups.map((g) => (
            <Fragment key={g.key}>
              {headerRow(g.key, g.title, g.totals, 2)}
              {!collapsed.has(g.key) && g.lines.map(lineRow)}
            </Fragment>
          ))}
        </>
      )}
    </Fragment>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-3">
        <div className="flex flex-wrap items-end gap-3">
          {/* biome-ignore lint/a11y/noLabelWithoutControl: the input is nested inside the label */}
          <label className="flex flex-col gap-1 text-xs font-medium">
            Labour rate ($/hr)
            <ExpressionCell
              label="Labour rate per hour"
              value={laborRate}
              raw={liveRaw(laborRateRaw, laborRate, ESTIMATE_SPECS.laborRate)}
              spec={ESTIMATE_SPECS.laborRate}
              placeholder="e.g. 81"
              className="w-28"
              onCommit={async (raw) => {
                const r = evaluateCell(raw, ESTIMATE_SPECS.laborRate);
                if (!r.ok) throw new Error(r.error);
                onLaborRateChange(r.stored, r.isExpression ? r.raw : null);
              }}
            />
          </label>
          <p className="max-w-md pb-1 text-xs text-muted-foreground">
            Labor $ = Total hrs × this rate. Leave it blank to show hours only.
          </p>
        </div>
        <div className="flex gap-2">
          {historyTarget ? (
            <TableHistoryButton target={historyTarget} />
          ) : (
            <span className="self-center text-xs text-muted-foreground">
              History starts once the project is created.
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => download("csv")}
          >
            <IconDownload className="size-3.5" />
            CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => download("xlsx")}
          >
            <IconFileSpreadsheet className="size-3.5" />
            Excel
          </Button>
        </div>
      </div>

      {editions.length > 1 && (
        <Alert className="mx-4 w-auto border-amber-300 bg-amber-50 text-amber-900">
          <AlertTitle>Mixed editions</AlertTitle>
          <AlertDescription>
            Catalogue rates on this estimate come from {editions.join(", ")}.
            Check this is intended.
          </AlertDescription>
        </Alert>
      )}
      {legacyCount > 0 && (
        <p className="mx-4 text-xs text-muted-foreground">
          {legacyCount} line(s) still carry their original pricing (marked
          “orig.”). The quote keeps that total until you edit the line.
        </p>
      )}
      {pasteReport && (
        <Alert className="mx-4 w-auto" variant="destructive">
          <AlertTitle>Some pasted rows need a look</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {pasteReport.slice(0, 12).map((p) => (
                <li key={`${p.row}-${p.text}`}>
                  Row {p.row}: {p.reason}
                </li>
              ))}
            </ul>
            <Button
              variant="ghost"
              size="sm"
              className="mt-1 h-7 px-2"
              onClick={() => setPasteReport(null)}
            >
              Dismiss
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className="px-4">
        <Tabs value={tab} onValueChange={(v) => setTab(v as EstimateTab)}>
          <TabsList>
            {totals.tabs.map((t) => (
              <TabsTrigger key={t.tab} value={t.tab} className="gap-1.5">
                {TAB_LABEL[t.tab]}
                <span className="text-xs text-muted-foreground">
                  {t.lineCount} · {money(t.total)}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      <div className="max-h-[70vh] overflow-auto border-y">
        <table className="w-max min-w-full table-fixed border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              {ESTIMATE_COLUMNS.map((c) => (
                <th
                  key={c.field}
                  className={cn(
                    "border-r border-b border-border px-2 py-2 text-left text-xs font-semibold whitespace-nowrap",
                    WIDTH[c.field],
                    c.computed && c.field !== "index" && "text-right",
                    (c.field === "rateStatus" || c.field === "evidence") &&
                      "text-left",
                  )}
                >
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tabNode.divisions.map((d) => (
              <Fragment key={d.key}>
                {headerRow(d.key, d.title, d.totals, 0)}
                {!collapsed.has(d.key) && d.sections.map(sectionRows)}
              </Fragment>
            ))}
            {tabNode.lineCount === 0 && (
              <tr>
                <td
                  colSpan={16}
                  className="px-4 py-6 text-center text-sm text-muted-foreground"
                >
                  No lines on {TAB_LABEL[tab]} yet. Add a line, paste from
                  Excel, or read drawings.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="bg-muted/60">
              <td className={cn(TD, "px-2 font-semibold")} colSpan={8}>
                {TAB_LABEL[tab]} subtotal
              </td>
              {subtotalCells(tabNode.subtotal, true)}
            </tr>
            {tabNode.markups.map((m) => (
              <tr key={m.id}>
                <td className={cn(TD, "px-2")} colSpan={4}>
                  <div className="flex items-center gap-2 py-1">
                    <NativeSelect
                      aria-label="Markup kind"
                      className="h-7 w-32 text-xs"
                      value={m.kind}
                      onChange={(e) => {
                        const kind = e.target.value as MarkupKind;
                        setMarkup(m.id, {
                          kind,
                          label:
                            kind === "other"
                              ? m.label
                              : kind[0].toUpperCase() + kind.slice(1),
                        });
                      }}
                    >
                      {(
                        [
                          "overhead",
                          "profit",
                          "tax",
                          "bond",
                          "contingency",
                          "other",
                        ] as MarkupKind[]
                      ).map((k) => (
                        <NativeSelectOption key={k} value={k}>
                          {k[0].toUpperCase() + k.slice(1)}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <Input
                      aria-label="Markup label"
                      className="h-7 text-xs"
                      defaultValue={m.label}
                      onBlur={(e) =>
                        setMarkup(m.id, {
                          label: e.target.value.trim() || m.label,
                        })
                      }
                    />
                  </div>
                </td>
                <td className={cn(TD, "px-1")} colSpan={2}>
                  <div className="flex items-center gap-1">
                    <ExpressionCell
                      label="Markup percent"
                      value={m.pct}
                      raw={liveRaw(
                        markups.find((x) => x.id === m.id)?.pctRaw,
                        m.pct,
                        ESTIMATE_SPECS.markupPct,
                      )}
                      spec={ESTIMATE_SPECS.markupPct}
                      placeholder="%"
                      className="h-7 w-20 text-xs"
                      onCommit={async (raw) => {
                        const r = evaluateCell(
                          raw.replace(/%\s*$/, ""),
                          ESTIMATE_SPECS.markupPct,
                        );
                        if (!r.ok) throw new Error(r.error);
                        setMarkup(m.id, {
                          pct: r.stored,
                          pctRaw: r.isExpression ? r.raw : null,
                        });
                      }}
                    />
                    <span className="text-xs">%</span>
                  </div>
                </td>
                <td className={cn(TD, "px-1")} colSpan={4}>
                  <NativeSelect
                    aria-label="Markup basis"
                    className="h-7 w-full text-xs"
                    value={m.basis}
                    onChange={(e) =>
                      setMarkup(m.id, { basis: e.target.value as MarkupBasis })
                    }
                  >
                    {(Object.keys(MARKUP_BASIS_LABEL) as MarkupBasis[]).map(
                      (b) => (
                        <NativeSelectOption key={b} value={b}>
                          {MARKUP_BASIS_LABEL[b]}
                        </NativeSelectOption>
                      ),
                    )}
                  </NativeSelect>
                </td>
                <td
                  className={cn(RO, "text-xs text-muted-foreground")}
                  colSpan={2}
                >
                  on {money(m.base)}
                </td>
                <td className={cn(RO, "font-medium")}>{money(m.amount)}</td>
                <td className={TD} colSpan={3}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-muted-foreground"
                    onClick={() =>
                      onMarkupsChange(markups.filter((x) => x.id !== m.id))
                    }
                  >
                    <IconTrash className="size-3.5" />
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
            <tr className="bg-muted/80">
              <td className={cn(TD, "px-2 font-semibold")} colSpan={12}>
                {TAB_LABEL[tab]} total
              </td>
              <td className={cn(RO, "font-semibold")}>
                {money(tabNode.total)}
              </td>
              <td className={TD} colSpan={3} />
            </tr>
            <tr className="bg-primary/5">
              <td className={cn(TD, "px-2 font-semibold")} colSpan={12}>
                Grand total (all tabs)
              </td>
              <td className={cn(RO, "font-semibold text-primary")}>
                {money(totals.grandTotal)}
              </td>
              <td className={TD} colSpan={3} />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap gap-2 px-4 pb-3">
        <Button size="sm" className="gap-1.5" onClick={() => onAddRow(tab)}>
          <IconPlus className="size-3.5" />
          Add line to {TAB_LABEL[tab]}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={addMarkup}
        >
          <IconPlus className="size-3.5" />
          Add markup line
        </Button>
        <NativeSelect
          aria-label="Apply pricing preset to this tab"
          className="h-8 w-64 text-xs"
          value=""
          onChange={(e) => {
            const id = e.target.value as PresetId;
            if (!id) return;
            const p = PRESETS[id];
            const pol = p.policy;
            const basis = (b: string): MarkupBasis =>
              b === "material"
                ? "material"
                : b === "labor"
                  ? "labor"
                  : b === "direct"
                    ? "subtotal"
                    : "running";
            const mk = (
              kind: MarkupKind,
              label: string,
              r: { rate: number | null; base: string },
            ) => ({
              id: `mk-${id}-${kind}-${label}-${Date.now().toString(36)}`.replace(
                /\W+/g,
                "-",
              ),
              tab,
              kind,
              label: `${label} (${p.label.replace(/ \(historical\)/, "")} v${p.version})`,
              basis: basis(r.base),
              pct: r.rate === null ? null : Math.round(r.rate * 1e8) / 1e6,
            });
            const lines: EstimateMarkup[] = [
              mk("overhead", "Overhead", pol.overhead),
              mk("profit", "Profit", pol.profit),
              mk("other", "PM fee", pol.pm),
              mk("other", "GL/WC", pol.gl),
              // Bond only once the estimator confirms it is required.
              {
                ...mk("bond", "Bond 3.65% when required — confirm", {
                  rate: null,
                  base: "running",
                }),
              },
            ];
            onMarkupsChange([
              ...markups.filter((m) => m.tab !== tab),
              ...lines,
            ]);
            toast.success(
              `${p.label} markups applied to ${TAB_LABEL[tab]}. Historical values — the preset wage ($${pol.wage.value}/h) is NOT applied; confirm the labour rate and enter the bond % if a bond is required.`,
            );
          }}
        >
          <NativeSelectOption value="">
            Apply pricing preset to this tab…
          </NativeSelectOption>
          {Object.values(PRESETS).map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              {p.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <p className="self-center text-xs text-muted-foreground">
          Paste a block from Excel into any cell. With headers, columns are
          matched by name.
        </p>
      </div>

      {picker && (
        <EstimateRatePicker
          line={picker}
          source={sourceById.get(picker.id) ?? null}
          scopeId={scopeId}
          otherEditions={editions}
          onClose={() => setPicker(null)}
          onPick={(p: PickedRate) => {
            onRowChange(picker.id, {
              matUnit: p.materialRate,
              unitHours: p.laborHours,
              rateSource: p.rateSource,
              rateStatus: p.status,
            });
            setPicker(null);
          }}
        />
      )}
      {historyTarget && (
        <ChangeHistoryDialog
          target={historyTarget}
          row={historyRow}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
        />
      )}
      {evidence && scopeId !== null && (
        <EstimateEvidenceDialog
          line={evidence}
          drawingSource={sourceById.get(evidence.id)?.drawingSource ?? null}
          scopeId={scopeId}
          onClose={() => setEvidence(null)}
        />
      )}
    </div>
  );
}

export { ESTIMATE_TABS };
