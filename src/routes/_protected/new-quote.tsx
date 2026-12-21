import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useViewer } from "@/hooks/useViewer";
import { useCapabilities } from "@/hooks/useCapabilities";
import { getPricingSettings } from "@/services/db/pricingService";
import { toast } from "sonner";
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBolt,
  IconBriefcase,
  IconCheck,
  IconCloudUpload,
  IconDeviceFloppy,
  IconRulerMeasure,
  IconDownload,
  IconEye,
  IconFileDescription,
  IconFileText,
  IconFileSpreadsheet,
  IconGift,
  IconLoader2,
  IconRefresh,
  IconMapPin,
  IconUser,
  IconMaximize,
  IconMinimize,
  IconNotes,
  IconPackage,
  IconPhoto,
  IconPlus,
  IconReceipt2,
  IconSparkles,
  IconTable,
  IconFolderUp,
  IconPlayerPlay,
  IconTool,
  IconTrash,
  IconTrashX,
  IconX,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconCamera,
} from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { InfoHint, LabelWithHint } from "@/components/info-hint";
import { FIELD_HELP } from "@/lib/fieldHelp";
import {
  columnIdentifiers,
  defaultSheetColumns,
  ensureSeededColumns,
  evaluateSheetRow,
  formatLabourMinutes,
  isColumnApplicable,
  isHiddenColumn,
  isInputColumn,
  readCell,
  standardRoleValues,
  totalLabourMinutes,
  withItemTaxColumns,
  writeCell,
  type SheetColumn,
  type SheetRow,
  type SheetRowResult,
} from "@/lib/sheetColumns";
import { isSheetConflict, sheetConflictMessage } from "@/lib/sheetConflict";
import { LumenChatPanel } from "@/components/lumen/chat-panel";
import {
  LUMEN_RAIL_OFFSET,
  LUMEN_RAIL_RIGHT_INSET,
  LumenLauncher,
  LumenRail,
} from "@/components/lumen/lumen-rail";
import {
  DraftNeedsDetails,
  draftStateKey,
  useDraftState,
} from "@/components/lumen/draft-needs-details";
import { unknownSheetCells } from "@/lib/draftIntake";
import {
  matchDraftAnswer,
  matchDraftIssueValue,
  resolveDraftIssue,
  type DraftAnswerMatch,
} from "@/services/db/lumenDraftService";
import { StagedBanner } from "@/components/lumen/staged-banner";
import type { ChatAdapter } from "@/components/lumen/types";
import { sheetDiff } from "@/lib/sheetDiff";
import { sheetInsights } from "@/lib/sheetInsights";
import {
  applySheetOps,
  normalizeUnit,
  type SheetOp,
  sheetQty,
  sheetTaxErrors,
} from "@/lib/sheetModel";
import { roundToCent } from "@/lib/round";
import {
  computeItemTax,
  defaultTaxPct,
  formatTaxPct,
  normalizeTaxMode,
  parseTaxRatePct,
  type TaxMode,
} from "@/lib/itemTax";
import { salesTaxBreakdown, salesTaxPctError } from "@/lib/pricing";
import { askLumenProposer } from "@/services/ai/lumenProposer";
import {
  cellRangeToTsv,
  isSingleCell,
  normalizeRange,
  type CellAddress,
  type CellRange,
} from "@/lib/sheetRange";
import { SheetScanDialog } from "@/components/sheet/sheet-scan-dialog";
import type { DrawingApplied } from "@/components/takeoff/drawing-read-panel";
import {
  DrawingEvidenceDialog,
  type DrawingEvidenceTarget,
} from "@/components/takeoff/drawing-evidence-dialog";
import { AnalysisQueuePanel } from "@/components/analysis/analysis-queue-panel";
import { FilePreviewModal } from "@/components/FilePreviewModal";
import {
  getFileDownloadUrlByKey,
  uploadAuditFile,
} from "@/services/db/fileService";
import { AnalysisResultDialog } from "@/components/analysis/analysis-result-dialog";
import { ANALYSIS_JOBS_KEY, useAnalysisJobs } from "@/hooks/useAnalysisQueue";
import { useDocumentSettings } from "@/hooks/useDocumentSettings";
import {
  enqueueAnalysisJobs,
  type AnalysisJobView,
} from "@/services/db/analysisJobService";
import type { ScanAddPayload } from "@/components/sheet/sheet-scan-dialog";
import { listFixtureSuggestions } from "@/services/db/fixtureSuggestionService";
import type { FixtureSuggestion } from "@/lib/fixtureLibrary";
import { normalizeFixtureName } from "@/lib/fixtureLibrary";
import { MAX_OUTLIER_INSIGHTS } from "@/lib/sheetInsights";

/**
 * The suggested figure, in the units of the cell it would land in.
 *
 * Minutes are not money, and "Use $30.00" on a labour-minutes warning would
 * be the kind of small wrongness that makes a whole feature look unreliable.
 */
function formatSuggested(field: string, value: number): string {
  if (field === "laborMinutes") return `${Math.round(value)} min`;
  if (field === "wattsAfter") return `${Math.round(value)} W`;
  return fmtCurrency(value);
}
import {
  createProjectFromIntake,
  getProjectIntake,
  updateProjectFromIntake,
  type AdditionalItem,
} from "@/services/db/projectIntakeService";
import {
  deleteDraft,
  DRAFT_PAYLOAD_VERSION,
  getDraft,
  saveDraft,
  discardDraftAttachment,
  type DraftAttachment,
  type DraftPayload,
} from "@/services/db/draftService";
import { DRAFTS_QUERY_KEY } from "@/components/drafts/draft-list";
import {
  EstimateSheet,
  type EstimateRowPatch,
} from "@/components/estimate/estimate-sheet";
import {
  type EstimateMarkup,
  type EstimateSourceRow,
  type EstimateTab,
  parseMarkups,
  type RateStatus,
} from "@/lib/estimate/model";
import type { PastedLine } from "@/lib/estimate/paste";
import {
  BidPackagePicker,
  type PreparedPackage,
  uploadBidPackage,
} from "@/components/takeoff/bid-package";
import {
  UploadProgress,
  VisionOption,
} from "@/components/takeoff/lighting-package-setup";
import { TO_CONFIRM } from "@/lib/takeoff/lighting/projectAutofill";

/**
 * A fresh name for one staged operation.
 *
 * Module level and dependency-free so the memoised adapters below do not have
 * to list it. It only has to be unique within the proposal currently on
 * screen — nothing stores these, because the form's staging lives in
 * component state until it is accepted.
 */
function newStagedOpId(): string {
  return `op-${Math.random().toString(36).slice(2, 10)}`;
}

export const Route = createFileRoute("/_protected/new-quote")({
  component: NewProjectPage,
  // `?draft=<id>` resumes a saved draft; `?project=<id>` reopens the form for a
  // project that already exists so its quote can be rebuilt. Both are coerced
  // because search params arrive as strings; an unparseable value is ignored
  // and the form simply opens blank.
  validateSearch: z.object({
    draft: z.coerce.number().int().positive().optional().catch(undefined),
    project: z.coerce.number().int().positive().optional().catch(undefined),
    /** `?lumen=1` opens the form's Lumen panel — set by the dashboard handoff. */
    lumen: z.enum(["1"]).optional().catch(undefined),
  }),
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type MaterialMode = "material_supply" | "labor_only" | "mix";

const MATERIAL_MODE_LABEL: Record<MaterialMode, string> = {
  material_supply: "Material Supply + Labor",
  labor_only: "Labor Only",
  mix: "Mix of Both",
};

const MATERIAL_MODE_HINT: Record<MaterialMode, string> = {
  material_supply: "We supply the fixtures and do the install.",
  labor_only: "Customer supplies material — we bill labor only.",
  mix: "Some material supplied by us, some by the customer.",
};

/**
 * What a column IS — its types, its labels, the names a formula can use and
 * how a value is displayed — lives in `@/lib/sheetColumns`, and the editing of
 * it in `@/components/sheet/column-editor`. This file used to declare its own
 * `ColumnType`/`ColumnFormat` unions and label maps, which is how the quote
 * page ended up with a second, weaker copy of the same model.
 */

/**
 * A column of the Job Costing sheet.
 *
 * Every column is one of these — the ones a new project starts with as much as
 * the ones a user adds. What each does on the quote is carried by `role`
 * (see `@/lib/sheetColumns`), never by its position or its name, so all of
 * them can be renamed, re-formulated, reordered and removed.
 */
type CustomColumnState = SheetColumn;

type GridRow = {
  /** Raw arithmetic entries ("1+1") beside the evaluated numbers. */
  cellInputs?: { qty?: string; matUnit?: string; unitHours?: string };
  // Estimate layout — absent on rows saved by the retired retrofit layout,
  // which keep their stored pricing until edited.
  tab?: EstimateTab;
  csi?: string | null;
  dwg?: string | null;
  details?: string | null;
  calcText?: string | null;
  rateSource?: string | null;
  rateStatus?: RateStatus | null;
  sectionPath?: string | null;
  itemKind?: "fixture" | "equipment";
  drawingSource?: string;
  unresolvedRates?: string;
  id: string;
  /** Unit of measure; absent = EA. Set by drawing takeoff rows. */
  unit?: string;
  description: string; // Existing Fixture Type
  ledRetrofit: string; // Proposed Retrofit Solution
  qty: number;
  /** Per-fixture wattage. `null` means unknown — deliberately not 0. */
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutes: number;
  materialCost: number;
  markupPct: number;
  miscCost: number;
  /** Disposal/recycling per fixture. */
  recyclingCost: number;
  incentivePerFixture: number;
  customFields: Record<string, string>;
  /** Internal per-line note. Kept out of the client-facing summary PDF. */
  notes: string;
  /** Typo checks waved away on this row — see `@/lib/outlierChecks`. */
  dismissedChecks?: string[];
  /** Item-level sales tax: absent = project default. */
  taxChoice?: "default" | "custom" | "none";
  /** Custom rate (percentage) as typed. */
  taxRatePct?: number | string | null;
};

type AdditionalItemRow = {
  id: string;
  label: string;
  amount: number;
  notes: string;
};

let idCounter = 0;
function nextId(prefix: string) {
  idCounter += 1;
  return `${prefix}-${Date.now()}-${idCounter}`;
}

function newRow(): GridRow {
  return {
    id: nextId("row"),
    description: "",
    ledRetrofit: "",
    qty: 1,
    // Unknown until somebody types a figure. Starting these at 0 would claim
    // every new line has no load reduction, which is the bug this replaces.
    wattsBefore: null,
    wattsAfter: null,
    laborMinutes: 0,
    materialCost: 0,
    markupPct: 15,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
  };
}

/** A new, blank Estimate line: nothing priced, so nothing shows as $0.00. */
function newEstimateRow(tab: EstimateTab): GridRow {
  return {
    ...newRow(),
    tab,
    qty: 0,
    markupPct: 0,
    unresolvedRates: "materialCost,laborMinutes",
    rateStatus: null,
  };
}

/** A row the Estimate grid is editing: retrofit-only charges no longer apply. */
function asEstimateRow(row: GridRow): GridRow {
  if (row.tab) return row;
  return {
    ...row,
    tab: "electrical",
    markupPct: 0,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
  };
}

function withUnresolved(row: GridRow, field: string, unknown: boolean): string {
  const set = new Set((row.unresolvedRates ?? "").split(",").filter(Boolean));
  if (unknown) set.add(field);
  else set.delete(field);
  return [...set].join(",");
}

/** Applies an Estimate grid edit to a sheet row. */
function applyEstimatePatch(row: GridRow, patch: EstimateRowPatch): GridRow {
  let next: GridRow = asEstimateRow({ ...row });
  const typedRate =
    (patch.matUnit !== undefined || patch.unitHours !== undefined) &&
    patch.rateSource === undefined;
  for (const key of [
    "dwg",
    "csi",
    "description",
    "calcText",
    "unit",
    "tab",
    "sectionPath",
    "rateSource",
    "rateStatus",
  ] as const) {
    if (patch[key] !== undefined) next = { ...next, [key]: patch[key] };
  }
  // Arithmetic entries: a number set with a raw entry keeps that text; a
  // number set any other way (rate pick, paste) drops the old entry.
  for (const f of ["qty", "matUnit", "unitHours"] as const) {
    if (patch[f] === undefined) continue;
    const raw = patch.rawInputs?.[f]?.trim() || null;
    const inputs = { ...(next.cellInputs ?? {}) };
    if (raw) inputs[f] = raw;
    else delete inputs[f];
    next.cellInputs = Object.keys(inputs).length ? inputs : undefined;
    if (!next.cellInputs) delete next.cellInputs;
  }
  if (patch.qty !== undefined) next.qty = patch.qty ?? 0;
  if (patch.matUnit !== undefined) {
    next.materialCost = patch.matUnit ?? 0;
    next.unresolvedRates = withUnresolved(
      next,
      "materialCost",
      patch.matUnit === null,
    );
  }
  if (patch.unitHours !== undefined) {
    next.laborMinutes =
      patch.unitHours === null
        ? 0
        : Math.round(patch.unitHours * 60 * 10000) / 10000;
    next.unresolvedRates = withUnresolved(
      next,
      "laborMinutes",
      patch.unitHours === null,
    );
  }
  if (typedRate) {
    next.rateSource = "Entered by estimator";
    next.rateStatus = "manual";
  }
  return next;
}

/** A pasted line as sheet-row values. */
function pastedPatch(line: PastedLine): EstimateRowPatch {
  return {
    ...(line.dwg !== undefined ? { dwg: line.dwg } : {}),
    ...(line.csi !== undefined ? { csi: line.csi, sectionPath: null } : {}),
    ...(line.description !== undefined
      ? { description: line.description }
      : {}),
    ...(line.qty !== undefined ? { qty: line.qty } : {}),
    ...(line.calcText !== undefined ? { calcText: line.calcText } : {}),
    ...(line.unit !== undefined ? { unit: line.unit } : {}),
    ...(line.matUnit !== undefined ? { matUnit: line.matUnit } : {}),
    ...(line.unitHours !== undefined ? { unitHours: line.unitHours } : {}),
    ...(line.rateSource !== undefined
      ? { rateSource: line.rateSource, rateStatus: "manual" as const }
      : {}),
    ...(line.rawInputs ? { rawInputs: line.rawInputs } : {}),
  };
}

/**
 * Fills in anything a stored row is missing, so a draft or project saved
 * before a field existed opens with it blank rather than `undefined` — which
 * would read as 0 in some places and as an empty cell in others.
 */
function normaliseRow(row: GridRow): GridRow {
  return {
    ...newRow(),
    ...row,
    id: row.id || nextId("row"),
    wattsBefore: row.wattsBefore ?? null,
    wattsAfter: row.wattsAfter ?? null,
    recyclingCost: Number(row.recyclingCost) || 0,
    customFields: row.customFields ?? {},
    notes: row.notes ?? "",
  };
}

/** Identifies one cell of the sheet, for the focus/ref bookkeeping. */
function cellKey(rowId: string, field: string) {
  return `${rowId}:${field}`;
}

function fmtCurrency(n: number) {
  if (!Number.isFinite(n)) return "$0.00";
  return `$${n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtBytes(b: number) {
  return b < 1_000_000
    ? `${Math.round(b / 1000)} KB`
    : `${(b / 1_000_000).toFixed(1)} MB`;
}

function fileIcon(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["xlsx", "xls", "csv"].includes(ext))
    return <IconFileSpreadsheet className="size-4 text-emerald-600" />;
  if (["pdf"].includes(ext))
    return <IconFileText className="size-4 text-red-500" />;
  return <IconPhoto className="size-4 text-blue-500" />;
}

/** Idle time before the form quietly saves itself as a draft. */
const AUTOSAVE_DELAY_MS = 2000;

/** Identifies a picked file across re-renders, for de-duping and per-file state. */
function fileKeyOf(f: File) {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

/** Reads a picked file as base64, ready to be sent to the server. */
function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const r = reader.result as string;
      resolve(r.split(",")[1] ?? r);
    };
    reader.onerror = () =>
      reject(new Error(`Couldn't read "${file.name}" from your computer.`));
    reader.readAsDataURL(file);
  });
}

/**
 * Quiet period before the sheet's current state becomes an undo step.
 *
 * Without this, typing "120" into a cell would be three separate undo steps
 * and Ctrl+Z would feel broken. A pause of this length is treated as the end
 * of one edit.
 */
const HISTORY_DEBOUNCE_MS = 400;

/** How many undo steps the sheet remembers. */
const HISTORY_LIMIT = 80;

/** A point in the sheet's history: the rows and the columns, together. */
type SheetSnapshot = {
  rows: GridRow[];
  columns: CustomColumnState[];
};

/**
 * Undo/redo for the Job Costing sheet.
 *
 * Rows and columns are versioned **together**, because one action routinely
 * changes both (removing a column, resetting the sheet) and undoing half of
 * that would leave a sheet whose values no longer match its columns.
 *
 * Snapshots are cheap: every update to `rows`/`columns` is already immutable,
 * so a step holds references to arrays that exist anyway rather than copies.
 * Steps are only recorded once typing pauses, so a typed number is one step
 * and not one per keystroke.
 */
function useSheetHistory({
  rows,
  columns,
  setRows,
  setColumns,
  paused,
}: {
  rows: GridRow[];
  columns: CustomColumnState[];
  setRows: (rows: GridRow[]) => void;
  setColumns: (columns: CustomColumnState[]) => void;
  /** True while a draft/project is loading — that is not an editing step. */
  paused: boolean;
}) {
  const stack = useRef<SheetSnapshot[]>([]);
  const cursor = useRef(-1);
  /** Set while an undo/redo is being applied, so it isn't recorded as a step. */
  const applying = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState({ canUndo: false, canRedo: false });

  const sync = useCallback(() => {
    setState({
      canUndo: cursor.current > 0,
      canRedo: cursor.current < stack.current.length - 1,
    });
  }, []);

  const reset = useCallback(
    (snapshot: SheetSnapshot) => {
      stack.current = [snapshot];
      cursor.current = 0;
      sync();
    },
    [sync],
  );

  useEffect(() => {
    if (applying.current) {
      applying.current = false;
      return;
    }
    // Loading a draft or project replaces the baseline instead of adding a
    // step, so undo can never rewind past what the form opened with.
    if (paused || stack.current.length === 0) {
      reset({ rows, columns });
      return;
    }
    timer.current = setTimeout(() => {
      const current = stack.current[cursor.current];
      if (current?.rows === rows && current?.columns === columns) return;
      // Anything that was undone is dropped — the user has taken a new branch.
      const next = stack.current.slice(0, cursor.current + 1);
      next.push({ rows, columns });
      if (next.length > HISTORY_LIMIT) next.shift();
      stack.current = next;
      cursor.current = next.length - 1;
      sync();
    }, HISTORY_DEBOUNCE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [rows, columns, paused, reset, sync]);

  const step = useCallback(
    (delta: number) => {
      // A step still waiting out its debounce would otherwise be recorded
      // after the jump, re-adding the state just undone.
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      const target = cursor.current + delta;
      const snapshot = stack.current[target];
      if (!snapshot) return false;
      applying.current = true;
      cursor.current = target;
      setRows(snapshot.rows);
      setColumns(snapshot.columns);
      sync();
      return true;
    },
    [setRows, setColumns, sync],
  );

  const undo = useCallback(() => step(-1), [step]);
  const redo = useCallback(() => step(1), [step]);

  return { canUndo: state.canUndo, canRedo: state.canRedo, undo, redo };
}

/**
 * Signature used to decide (a) whether the form differs from a blank one and
 * (b) whether anything changed since the last draft save. Row/column/item ids
 * are generated per session, so they're stripped — otherwise every reload would
 * look like a change and auto-save would write pointless revisions.
 */
function payloadSignature(payload: DraftPayload): string {
  return JSON.stringify({
    ...payload,
    rows: payload.rows.map(({ id: _id, ...rest }) => rest),
    additionalItems: payload.additionalItems.map(
      ({ id: _id, ...rest }) => rest,
    ),
    columns: payload.columns.map(({ key: _key, ...rest }) => rest),
  });
}

/** "Saved 2 min ago" text for the draft status line. */
function fmtSavedAgo(at: Date): string {
  const secs = Math.max(0, Math.round((Date.now() - at.getTime()) / 1000));
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return at.toLocaleDateString();
}

/**
 * One per-project rate: blank means the workspace default.
 *
 * The placeholder shows the value it would inherit, so "blank" is legible as
 * a choice rather than an empty box. The reset only appears once there is
 * something to reset — a permanently visible "Use workspace default" on a
 * field that is already the workspace default is noise.
 */
function ProjectRateField({
  id,
  label,
  hint,
  prefix,
  suffix,
  step,
  value,
  onChange,
  workspaceValue,
}: {
  id: string;
  label: string;
  hint: string;
  prefix?: string;
  suffix?: string;
  step?: string;
  value: string;
  onChange: (next: string) => void;
  workspaceValue: string | null;
}) {
  const overridden = value.trim() !== "";
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <LabelWithHint htmlFor={id} hint={hint}>
          {label}
        </LabelWithHint>
        {overridden && (
          <button
            type="button"
            className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
            onClick={() => onChange("")}
          >
            Use workspace default
          </button>
        )}
      </div>
      <div className="flex items-center gap-1">
        {prefix && (
          <span className="text-xs text-muted-foreground">{prefix}</span>
        )}
        <Input
          id={id}
          type="number"
          min={0}
          step={step}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={workspaceValue ?? ""}
        />
        {suffix && (
          <span className="shrink-0 text-xs text-muted-foreground">
            {suffix}
          </span>
        )}
      </div>
      {/*
        The default is shown whether or not it is being used. It used to be
        the input's placeholder, which disappears the moment anything is
        typed — exactly when knowing what you have departed from matters, and
        leaving no way to tell an overridden field from an inherited one.
      */}
      <p className="text-[11px] text-muted-foreground">
        {workspaceValue != null ? (
          <>
            <span className={overridden ? "font-medium text-foreground" : ""}>
              {overridden ? "This project only" : "Using the workspace default"}
            </span>
            <span className="text-muted-foreground/70">
              {" · workspace default "}
              {prefix ?? ""}
              {workspaceValue}
              {suffix ?? ""}
            </span>
          </>
        ) : overridden ? (
          "This project only."
        ) : (
          "Using the workspace default."
        )}
      </p>
    </div>
  );
}

/**
 * A typed rate on its way into the payload.
 *
 * Blank means "use the workspace default" and must stay null — `Number("")`
 * is 0, which would silently set this job's incentive to $0.00/W.
 */
function blankToNull(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * The pricing the quote itself will apply to a row: labor + material sell +
 * misc. Used for the "what would this line normally cost" comparison, so the
 * form knows when a rewritten formula has moved a price away from the standard
 * one and the sheet's own figure has to be sent along with the quote.
 */
function computeRow(row: GridRow, laborRate: number, isLabor: boolean) {
  const std = standardRoleValues(row, {
    laborRate,
    isLaborOnly: isLabor,
    incentivesEnabled: true,
  });
  return {
    laborCostPer: std.laborCost,
    materialSellPer: std.materialSell,
    unitPrice: std.unitPrice,
    subtotal: std.subtotal,
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function NewProjectPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: viewer } = useViewer();
  const { data: caps } = useCapabilities();
  /**
   * The workspace defaults, shown as the placeholder in each rate field so
   * the estimator can see what they would get by leaving it blank. Read-only
   * here — changing a default is a Settings decision, not a per-job one.
   */
  const { data: workspaceRates } = useQuery({
    queryKey: ["pricing-settings"],
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });

  // ── Project details ──────────────────────────────────────────────────────
  const [projectName, setProjectName] = useState("");
  const [customer, setCustomer] = useState("");
  const [estimatorName, setEstimatorName] = useState("");
  const [estimatorEmail, setEstimatorEmail] = useState("");
  const [address, setAddress] = useState("");
  const [buildingUnit, setBuildingUnit] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("IL");
  const [postalCode, setPostalCode] = useState("");
  const [country, setCountry] = useState("United States");
  /**
   * The customer-facing details the quote's Project Information block
   * prints. They had no input anywhere: every quote showed them and the
   * only way to fill one in was to finish the project and edit the quote.
   *
   * `contactEmail` is the CUSTOMER's — `estimatorEmail` above is the
   * letterhead contact, and they are deliberately separate.
   */
  const [contactPerson, setContactPerson] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [buildingType, setBuildingType] = useState("");
  const [utilityCompany, setUtilityCompany] = useState("");
  const [scope, setScope] = useState("");
  const [internalLaborRate, setInternalLaborRate] = useState(100);
  const [estimateMarkups, setEstimateMarkups] = useState<EstimateMarkup[]>([]);
  /** Raw arithmetic entry of the labour rate on the Estimate grid. */
  const [laborRateRaw, setLaborRateRaw] = useState<string | null>(null);
  const [materialMode, setMaterialMode] =
    useState<MaterialMode>("material_supply");

  // ── Incentives ───────────────────────────────────────────────────────────
  const [incentivesEnabled, setIncentivesEnabled] = useState(false);
  const [incentiveAmount, setIncentiveAmount] = useState(0);
  const [incentiveProgramName, setIncentiveProgramName] = useState("");

  /**
   * This job's own energy and incentive rates, as typed.
   *
   * Held as STRINGS rather than numbers because the empty string is the
   * meaningful state: it means "use the workspace default", and a numeric
   * `0` would mean "$0.00/W", which is a real and very different answer. The
   * same reason the wattage cells hold null rather than 0.
   */
  const [energyRatePerKwh, setEnergyRatePerKwh] = useState("");
  const [annualOperatingHours, setAnnualOperatingHours] = useState("");
  const [incentivePerWatt, setIncentivePerWatt] = useState("");
  /**
   * Optional sales tax on this job, as a PERCENTAGE — "10.5" is 10.5%.
   *
   * A string for the same reason as the three rates above: blank is the
   * meaningful state. Blank means no sales tax, and it has to stay
   * distinguishable from a typed 0 all the way to the column, so that an
   * unrelated save can leave a rate somebody set alone.
   */
  const [salesTaxPct, setSalesTaxPct] = useState("");
  /**
   * "item" for every new form; a draft/project saved before item-level tax
   * loads as "project" and keeps its old calculation until converted.
   */
  const [taxMode, setTaxMode] = useState<TaxMode>("item");
  const [convertTaxOpen, setConvertTaxOpen] = useState(false);

  // ── Budgets ──────────────────────────────────────────────────────────────
  const [equipmentBudget, setEquipmentBudget] = useState(0);
  const [equipmentBudgetNotes, setEquipmentBudgetNotes] = useState("");
  const [dumpsterBudget, setDumpsterBudget] = useState(0);
  const [dumpsterBudgetNotes, setDumpsterBudgetNotes] = useState("");
  const [sampleBudget, setSampleBudget] = useState(0);
  const [sampleBudgetNotes, setSampleBudgetNotes] = useState("");
  const [miscCostsBudget, setMiscCostsBudget] = useState(0);
  const [miscCostsNotes, setMiscCostsNotes] = useState("");
  const [additionalItems, setAdditionalItems] = useState<AdditionalItemRow[]>(
    [],
  );

  // ── Notes ────────────────────────────────────────────────────────────────
  const [note, setNote] = useState("");

  // ── File upload (multiple) ───────────────────────────────────────────────
  /** Files picked in this session, not yet uploaded. */
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  /** Files already uploaded and remembered by the draft. */
  const [savedAttachments, setSavedAttachments] = useState<DraftAttachment[]>(
    [],
  );
  /** Picked files currently being written to storage, keyed by `fileKeyOf`. */
  const [uploadingKeys, setUploadingKeys] = useState<string[]>([]);
  /**
   * Why a picked file couldn't be stored, keyed by `fileKeyOf`. Without this a
   * file that failed went on claiming it was "Saving…" for the rest of the
   * session.
   */
  const [attachmentErrors, setAttachmentErrors] = useState<
    Record<string, string>
  >({});
  /**
   * Mirror of `selectedFiles`, so the save routine can look up which picked
   * file a server-reported failure refers to without taking `selectedFiles`
   * as a dependency (which would rebuild the save callback on every pick and
   * restart the auto-save timer).
   */
  const pendingFilesRef = useRef<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Pricing grid ─────────────────────────────────────────────────────────
  // A new project starts with the standard sheet already laid out. Every one
  // of these can then be renamed, re-formulated, reordered or removed.
  const [columns, setColumns] = useState<CustomColumnState[]>(() =>
    defaultSheetColumns(),
  );
  const [rows, setRows] = useState<GridRow[]>(() => [
    newEstimateRow("electrical"),
  ]);
  const [sheetExpanded, setSheetExpanded] = useState(false);

  // ── Lumen, the underwriting side ─────────────────────────────────────────
  // `?lumen=1` (the dashboard handoff) opens the panel on arrival.
  const { lumen: lumenParam } = Route.useSearch();
  const [chatOpen, setChatOpen] = useState(lumenParam === "1");
  /**
   * What Lumen has proposed but nobody has accepted yet.
   *
   * Held here rather than in the database, unlike the quote's chat: this
   * surface works on a project that may never have been saved, so there is
   * nothing to stage against. Accepting runs the ops into form state through
   * the same `applySheetOps` the server uses, and the form's own autosave and
   * revision-guarded save persist it — so the chat cannot go around them.
   */
  const [staged, setStaged] = useState<{
    instruction: string;
    summary: string;
    sheetOps: SheetOp[];
    /**
     * One stable name per op, same order and same length.
     *
     * Each op is accepted or discarded on its own, so each needs a name that
     * does not move when the list around it changes: discard the second of
     * seven and the third becomes the second, and a click queued against
     * "op 3" would land on a change nobody looked at.
     */
    opIds: string[];
  } | null>(null);
  /** Key of the column whose edge is being dragged, for the grip's styling. */

  const [submitting, setSubmitting] = useState(false);
  /** Optional bid package: uploaded and read right after the save. */
  const [bidPackage, setBidPackage] = useState<PreparedPackage | null>(null);
  const [bidVision, setBidVision] = useState(true);
  const [bidProgress, setBidProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  /**
   * Uploads the chosen bid package to the saved project and opens its
   * lighting takeoff. Returns false (and keeps the normal redirect) if the
   * upload fails — the project itself is already saved.
   */
  const startBidPackage = async (pid: number): Promise<boolean> => {
    if (!bidPackage) return false;
    try {
      const id = await uploadBidPackage(pid, bidPackage, {
        useVision: bidVision,
        onProgress: (done, total) => setBidProgress({ done, total }),
      });
      toast.success("Bid package uploaded — reading the drawings now.");
      navigate({
        to: "/takeoff/$projectId",
        params: { projectId: String(pid) },
        search: { lighting: id },
      });
      return true;
    } catch (err) {
      toast.error("The project was saved, but the bid package upload failed", {
        description:
          err instanceof Error
            ? `${err.message} You can upload it again from the project's Documents card.`
            : "You can upload it again from the project's Documents card.",
        duration: 10000,
      });
      setBidProgress(null);
      return false;
    }
  };

  // ── Draft state ──────────────────────────────────────────────────────────
  const { draft: draftIdParam, project: projectIdParam } = Route.useSearch();
  /**
   * `?project=<id>` turns this page into "edit an existing project": the form
   * is filled from that project's saved intake, Create Project becomes Save &
   * Rebuild Quote, and drafts are switched off entirely (there is nothing to
   * draft — the project already exists).
   */
  const editingProject = projectIdParam != null;
  const [draftId, setDraftId] = useState<number | null>(draftIdParam ?? null);
  const [savingDraft, setSavingDraft] = useState(false);
  /** Set when a save (usually a silent auto-save) failed; cleared on success. */
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  /** True while a draft/project is being loaded into the form — blocks auto-save. */
  const [hydrating, setHydrating] = useState(
    Boolean(draftIdParam) || Boolean(projectIdParam),
  );
  const [draftLoadFailed, setDraftLoadFailed] = useState(false);
  /** Set when an admin opened a draft somebody else started. */
  const [draftOwnerName, setDraftOwnerName] = useState<string | null>(null);

  // ── Existing-project (rebuild) state ─────────────────────────────────────
  const [projectMeta, setProjectMeta] = useState<{
    quoteNumber: string;
    projectName: string;
    reconstructed: boolean;
    quoteSent: boolean;
    /**
     * The sheet revision this form was loaded at, sent back on save so a
     * change made on the quote in the meantime refuses the save instead of
     * being silently reverted.
     */
    sheetRevision: number;
    /** Set when this project's sheet was rebuilt to match its quote. */
    reconciledAt: string | null;
  } | null>(null);
  /**
   * A save refused because somebody changed the quote while this form was
   * open. Holds who and when, so the banner can say so rather than just
   * "something changed".
   */
  const [sheetConflict, setSheetConflict] = useState<{
    message: string;
    draftSaved: boolean;
  } | null>(null);
  const [projectLoadFailed, setProjectLoadFailed] = useState(false);
  /** Attachments removed while editing — deleted from the project on save. */
  const [removedFileIds, setRemovedFileIds] = useState<number[]>([]);
  /** Signature of the last successfully saved payload — skips no-op saves. */
  const lastSavedSignature = useRef<string | null>(null);
  /** Re-renders the "Saved X ago" label without touching any other state. */
  const [, setSavedAgoTick] = useState(0);

  /**
   * Prefills the estimator name and email from the signed-in user, ONCE.
   *
   * It has to be once, and the ref is what makes it once. The first version
   * depended on `estimatorName`/`estimatorEmail` and refilled whenever they
   * were empty — so clearing either field with Backspace re-ran the effect
   * and typed the value straight back in, and there was no way to leave them
   * blank. A convenience default must not become a value the user cannot
   * remove.
   *
   * Skipped while a draft or project is loading, so it can't clobber a saved
   * value (including a deliberately blank one). The values are read through
   * the functional form of `setState`, so this effect never depends on the
   * fields it fills. Captured here and then travelling with the quote is the
   * point: the letterhead must keep showing whoever wrote the estimate, not
   * whoever opens it later.
   */
  const estimatorPrefilled = useRef(
    // A saved form is the answer about these two fields, including when the
    // answer is "blank" — so a draft or project never gets prefilled at all.
    // Otherwise clearing the field, letting it save, and reopening the form
    // would type it straight back in, i.e. the same bug one step later.
    Boolean(draftIdParam) || Boolean(projectIdParam),
  );
  useEffect(() => {
    if (hydrating || estimatorPrefilled.current) return;
    const name = viewer?.name;
    const email = viewer?.email;
    // Wait for auth to resolve rather than burning the one prefill on nothing.
    if (!name && !email) return;
    estimatorPrefilled.current = true;
    if (name) setEstimatorName((current) => current || name);
    if (email) setEstimatorEmail((current) => current || email);
  }, [viewer, hydrating]);

  // Esc leaves full-screen sheet editing; also lock page scroll behind it.
  useEffect(() => {
    if (!sheetExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSheetExpanded(false);
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [sheetExpanded]);

  // ── Draft: snapshot / restore / save ─────────────────────────────────────

  /**
   * Everything on the form that's worth keeping, in the shape the draft table
   * stores. Typed as `DraftPayload`, so adding a form field without persisting
   * it here is a compile error rather than a value that quietly disappears.
   */
  const draftPayload: DraftPayload = useMemo(
    () => ({
      projectName,
      customer,
      estimatorName,
      estimatorEmail,
      address,
      buildingUnit,
      city,
      state,
      postalCode,
      country,
      contactPerson,
      contactEmail,
      buildingType,
      utilityCompany,
      scope,
      internalLaborRate,
      estimateMarkups: JSON.stringify(estimateMarkups),
      estimateInputs: laborRateRaw ? { laborRate: laborRateRaw } : null,
      materialMode,
      incentivesEnabled,
      incentiveAmount,
      incentiveProgramName,
      energyRatePerKwh: blankToNull(energyRatePerKwh),
      annualOperatingHours: blankToNull(annualOperatingHours),
      incentivePerWatt: blankToNull(incentivePerWatt),
      salesTaxPct: blankToNull(salesTaxPct),
      taxMode,
      equipmentBudget,
      equipmentBudgetNotes,
      dumpsterBudget,
      dumpsterBudgetNotes,
      sampleBudget,
      sampleBudgetNotes,
      miscCostsBudget,
      miscCostsNotes,
      additionalItems,
      note,
      columns,
      rows,
      attachedFiles: savedAttachments,
    }),
    [
      projectName,
      customer,
      estimatorName,
      estimatorEmail,
      address,
      buildingUnit,
      city,
      state,
      postalCode,
      country,
      contactPerson,
      contactEmail,
      buildingType,
      utilityCompany,
      scope,
      internalLaborRate,
      estimateMarkups,
      laborRateRaw,
      materialMode,
      incentivesEnabled,
      incentiveAmount,
      incentiveProgramName,
      energyRatePerKwh,
      annualOperatingHours,
      incentivePerWatt,
      salesTaxPct,
      taxMode,
      equipmentBudget,
      equipmentBudgetNotes,
      dumpsterBudget,
      dumpsterBudgetNotes,
      sampleBudget,
      sampleBudgetNotes,
      miscCostsBudget,
      miscCostsNotes,
      additionalItems,
      note,
      columns,
      rows,
      savedAttachments,
    ],
  );

  const currentSignature = useMemo(
    () => payloadSignature(draftPayload),
    [draftPayload],
  );

  /**
   * Signature of an untouched form. Compared against the live one so auto-save
   * never creates an empty draft just because the page was opened. The
   * estimator name and the location defaults are excluded by construction —
   * they're prefilled by the app, not typed by the user.
   */
  const blankSignature = useMemo(
    () =>
      payloadSignature({
        ...draftPayload,
        projectName: "",
        customer: "",
        address: "",
        buildingUnit: "",
        city: "",
        state: "IL",
        postalCode: "",
        country: "United States",
        contactPerson: "",
        contactEmail: "",
        buildingType: "",
        utilityCompany: "",
        scope: "",
        internalLaborRate: 100,
        materialMode: "material_supply",
        incentivesEnabled: false,
        incentiveAmount: 0,
        incentiveProgramName: "",
        // A blank form has no rate overrides, so simply opening the page
        // must not look like a change worth auto-saving.
        energyRatePerKwh: null,
        annualOperatingHours: null,
        incentivePerWatt: null,
        salesTaxPct: null,
        equipmentBudget: 0,
        equipmentBudgetNotes: "",
        dumpsterBudget: 0,
        dumpsterBudgetNotes: "",
        sampleBudget: 0,
        sampleBudgetNotes: "",
        miscCostsBudget: 0,
        miscCostsNotes: "",
        additionalItems: [],
        note: "",
        columns: defaultSheetColumns(),
        rows: [newRow()],
        attachedFiles: [],
      }),
    [draftPayload],
  );

  const hasContent =
    currentSignature !== blankSignature || selectedFiles.length > 0;

  useEffect(() => {
    pendingFilesRef.current = selectedFiles;
  }, [selectedFiles]);

  /**
   * Picked files still worth trying to save. One that storage has already
   * rejected is excluded on purpose — counting it would have auto-save
   * retrying the same doomed upload every couple of seconds. Those wait for
   * the explicit Retry on the row.
   */
  const pendingFileCount = useMemo(
    () => selectedFiles.filter((f) => !attachmentErrors[fileKeyOf(f)]).length,
    [selectedFiles, attachmentErrors],
  );

  /** Base64-encodes the files picked since the last save, for upload. */
  const encodeNewFiles = useCallback(async () => {
    return Promise.all(
      selectedFiles.map(async (f) => ({
        base64: await readFileAsBase64(f),
        filename: f.name,
        mimeType: f.type || "application/octet-stream",
      })),
    );
  }, [selectedFiles]);

  /**
   * Persists the form. `silent` is used by auto-save (no toast, failures stay
   * quiet apart from the status line) and false for the explicit button.
   */
  const lastAttachedRef = useRef<DraftAttachment[]>([]);
  const persistDraft = useCallback(
    async (opts?: { silent?: boolean; force?: boolean }) => {
      const silent = opts?.silent ?? false;
      /**
       * `force` exists for one caller: parking the form after a save was
       * refused as stale. `submitting` is still true at that moment (the
       * submit handler is in its catch block), and the ordinary guard would
       * skip the save — losing exactly the work this is meant to rescue.
       */
      if (!opts?.force && (savingDraft || submitting)) return;
      setSavingDraft(true);
      try {
        const newFiles = await encodeNewFiles();
        const touched = [...touchedCellsRef.current];
        const result = await saveDraft({
          data: {
            id: draftId,
            payload: draftPayload,
            newFiles,
            touchedCells: touched,
          },
        });
        for (const k of touched) touchedCellsRef.current.delete(k);
        if (touched.length)
          void queryClient.invalidateQueries({
            queryKey: draftStateKey({ kind: "form_draft", draftId: result.id }),
          });
        setDraftId(result.id);
        setSaveError(null);
        // Uploaded files move from "picked locally" to "saved with the draft",
        // so they can't be uploaded twice by the next save.
        setSavedAttachments(result.attachedFiles);
        /**
         * Keep anything the server couldn't store.
         *
         * Clearing the whole pending list here — while the server had silently
         * dropped a file — is how an attachment vanishes from the form with no
         * message at all. What it couldn't store stays picked, so it is still
         * visible and still retried on the next save.
         */
        const dropped = new Set(
          (result.failedAttachments ?? []).map((n) => n.toLowerCase()),
        );
        setSelectedFiles((prev) =>
          dropped.size === 0
            ? []
            : prev.filter((f) => dropped.has(f.name.toLowerCase())),
        );
        // Mark what was rejected, so the row says "Couldn't save" with a Retry
        // instead of going on claiming it's still saving.
        setAttachmentErrors((errs) => {
          const next: Record<string, string> = {};
          for (const [key, msg] of Object.entries(errs)) {
            const [name] = key.split("|");
            if (dropped.has((name ?? "").toLowerCase())) next[key] = msg;
          }
          for (const name of result.failedAttachments ?? []) {
            const match = pendingFilesRef.current.find(
              (f) => f.name.toLowerCase() === name.toLowerCase(),
            );
            if (match) {
              next[fileKeyOf(match)] =
                "File storage rejected this document. Check Settings → Document analysis.";
            }
          }
          return next;
        });
        if (dropped.size > 0) {
          toast.error(
            dropped.size === 1
              ? `"${result.failedAttachments[0]}" couldn't be saved`
              : `${dropped.size} files couldn't be saved`,
            {
              description:
                "They're still attached here and will be retried. Check Settings → Document analysis if it keeps happening.",
              duration: 8000,
            },
          );
        }
        const savedAt = new Date(result.updatedAt);
        setLastSavedAt(savedAt);
        lastSavedSignature.current = payloadSignature({
          ...draftPayload,
          attachedFiles: result.attachedFiles,
        });
        // Without this the Drafts page/card can keep serving a cached list that
        // predates this save (the app's global staleTime is 5 minutes), which
        // reads as "my draft isn't there".
        queryClient.invalidateQueries({ queryKey: DRAFTS_QUERY_KEY });
        if (!silent) toast.success("Draft saved.");
        lastAttachedRef.current = result.attachedFiles;
        return result.id;
      } catch (err) {
        console.error(err);
        /**
         * An auto-save that fails must not stay quiet.
         *
         * The status line would simply stop updating, so the form goes on
         * looking saved while the work isn't — and the tab gets closed. The
         * banner stays until a save succeeds.
         */
        setSaveError(
          err instanceof Error
            ? err.message
            : "Something went wrong while saving.",
        );
        if (!silent) toast.error("Couldn't save the draft. Please try again.");
      } finally {
        setSavingDraft(false);
      }
    },
    [
      draftId,
      draftPayload,
      encodeNewFiles,
      savingDraft,
      submitting,
      queryClient,
    ],
  );

  /**
   * Writes a saved form (a draft's payload, or an existing project's intake
   * snapshot) into every piece of form state. Shared by both hydration paths so
   * one of them can't quietly forget a field the other restores.
   */
  const applyPayload = useCallback(
    (p: DraftPayload, savedVersion?: number | null) => {
      setProjectName(p.projectName ?? "");
      setCustomer(p.customer ?? "");
      setEstimatorName(p.estimatorName ?? "");
      setEstimatorEmail(p.estimatorEmail ?? "");
      setAddress(p.address ?? "");
      setBuildingUnit(p.buildingUnit ?? "");
      setCity(p.city ?? "");
      setState(p.state ?? "IL");
      setPostalCode(p.postalCode ?? "");
      setCountry(p.country ?? "United States");
      // `?? ""` matters: a draft or snapshot saved before these existed has
      // no such key, and the form must open blank rather than "undefined".
      setContactPerson(p.contactPerson ?? "");
      setContactEmail(p.contactEmail ?? "");
      setBuildingType(p.buildingType ?? "");
      setUtilityCompany(p.utilityCompany ?? "");
      setScope(p.scope ?? "");
      setInternalLaborRate(p.internalLaborRate ?? 100);
      setLaborRateRaw(p.estimateInputs?.laborRate ?? null);
      setMaterialMode(p.materialMode ?? "material_supply");
      setIncentivesEnabled(Boolean(p.incentivesEnabled));
      setIncentiveAmount(p.incentiveAmount ?? 0);
      setIncentiveProgramName(p.incentiveProgramName ?? "");
      // `?? ""` not `?? "0"`: a payload saved before these existed has no
      // value, which is exactly "use the workspace default".
      setEnergyRatePerKwh(
        p.energyRatePerKwh != null ? String(p.energyRatePerKwh) : "",
      );
      setAnnualOperatingHours(
        p.annualOperatingHours != null ? String(p.annualOperatingHours) : "",
      );
      setIncentivePerWatt(
        p.incentivePerWatt != null ? String(p.incentivePerWatt) : "",
      );
      // Blank for a draft or project saved before the field existed, which
      // is exactly "no sales tax" — so an old draft resumes on its old total.
      setSalesTaxPct(p.salesTaxPct != null ? String(p.salesTaxPct) : "");
      // Absent on anything saved before item-level tax: legacy mode, so the
      // old total is preserved until somebody explicitly converts it.
      setTaxMode(normalizeTaxMode(p.taxMode));
      setEquipmentBudget(p.equipmentBudget ?? 0);
      setEquipmentBudgetNotes(p.equipmentBudgetNotes ?? "");
      setDumpsterBudget(p.dumpsterBudget ?? 0);
      setDumpsterBudgetNotes(p.dumpsterBudgetNotes ?? "");
      setSampleBudget(p.sampleBudget ?? 0);
      setSampleBudgetNotes(p.sampleBudgetNotes ?? "");
      setMiscCostsBudget(p.miscCostsBudget ?? 0);
      setMiscCostsNotes(p.miscCostsNotes ?? "");
      setAdditionalItems(p.additionalItems ?? []);
      setNote(p.note ?? "");
      // A sheet saved before the standard columns became configurable only
      // stored the user's extra columns — seed the rest back in so an old draft
      // or project opens as the same sheet, now fully editable.
      // `savedVersion` lets a sheet saved before a column existed pick it up,
      // while leaving a sheet saved at the current version exactly as it is (so a
      // column the user removed is not silently reinstated).
      setColumns(
        ensureSeededColumns(p.columns as CustomColumnState[], savedVersion),
      );
      // A form saved with an empty grid still needs one editable row, and a
      // row saved before the wattage/recycling fields existed needs them
      // filled in as blank rather than missing.
      setRows(
        p.rows?.length
          ? p.rows.map(normaliseRow)
          : [newEstimateRow("electrical")],
      );
      setEstimateMarkups(parseMarkups(p.estimateMarkups));
      setSavedAttachments(p.attachedFiles ?? []);
    },
    [],
  );

  const syncDrawingItems = async (result: DrawingApplied) => {
    // New project: no saved sheet yet, so the rows land in this form's grid.
    if (!projectIdParam) {
      const incoming = (result.draftRows ?? []).map((r) =>
        normaliseRow(r as unknown as GridRow),
      );
      setRows((current) => {
        // An untouched blank starter row is replaced, not kept above them.
        const base =
          current.length === 1 && !current[0].description.trim() ? [] : current;
        return [
          ...base.map((row) => incoming.find((r) => r.id === row.id) ?? row),
          ...incoming.filter((r) => !base.some((c) => c.id === r.id)),
        ];
      });
      return;
    }
    const latest = await getProjectIntake({ data: projectIdParam });
    const imported = latest.snapshot.rows.filter((r) =>
      result.rowIds.includes(r.id),
    );
    setRows((current) => [
      ...current.map((row) => {
        const changed = imported.find((r) => r.id === row.id);
        return changed
          ? {
              ...row,
              description: changed.description,
              qty: changed.qty,
              unit: changed.unit,
              itemKind: changed.itemKind,
              drawingSource: changed.drawingSource,
            }
          : row;
      }),
      ...imported
        .filter((r) => !current.some((c) => c.id === r.id))
        .map(normaliseRow),
    ]);
    setProjectMeta((meta) =>
      meta ? { ...meta, sheetRevision: result.sheetRevision } : meta,
    );
  };

  // Load a draft when the page is opened with `?draft=<id>`.
  useEffect(() => {
    if (!draftIdParam) return;
    let cancelled = false;
    (async () => {
      try {
        const result = await getDraft({ data: draftIdParam });
        if (cancelled) return;
        if (!result) {
          setDraftLoadFailed(true);
          // Anything typed now starts a NEW draft; it never writes over the
          // id in the address bar.
          setDraftId(null);
          return;
        }
        applyPayload(result.payload, result.payloadVersion);
        setDraftOwnerName(result.isOwn ? null : result.ownerName);
        setLastSavedAt(new Date(result.updatedAt));
        lastSavedSignature.current = payloadSignature(result.payload);
      } catch (err) {
        console.error(err);
        if (!cancelled) {
          setDraftLoadFailed(true);
          setDraftId(null);
        }
      } finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draftIdParam, applyPayload]);

  // Load an existing project when the page is opened with `?project=<id>`.
  useEffect(() => {
    if (!projectIdParam) return;
    let cancelled = false;
    (async () => {
      try {
        const result = await getProjectIntake({ data: projectIdParam });
        if (cancelled) return;
        applyPayload(result.snapshot, result.snapshotVersion);
        setProjectMeta({
          quoteNumber: result.quoteNumber,
          projectName: result.projectName,
          reconstructed: result.reconstructed,
          quoteSent: result.quoteSent,
          sheetRevision: result.sheetRevision,
          reconciledAt: result.reconciledAt,
        });
      } catch (err) {
        console.error(err);
        if (!cancelled) setProjectLoadFailed(true);
      } finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectIdParam, applyPayload]);

  // Auto-save ~2s after typing stops, so closing the tab can't lose the form.
  // Never runs while editing an existing project: that work belongs to the
  // project itself and is saved by "Save & Rebuild Quote", not to a draft.
  useEffect(() => {
    if (editingProject) return;
    if (hydrating || submitting || !hasContent) return;
    /**
     * Attaching a file has to count as a change on its own.
     *
     * The signature is built from `draftPayload`, whose file field is the
     * already-saved list — a file still waiting to be uploaded isn't in it. So
     * attaching one to an otherwise-unchanged form left the signature equal to
     * the last saved one, no save was ever scheduled, and the file sat on
     * "Saving…" forever. Hence the pending-count check before the bail-out,
     * and `pendingFileCount` in the dependencies.
     */
    if (
      pendingFileCount === 0 &&
      lastSavedSignature.current === currentSignature
    )
      return;
    const timer = setTimeout(() => {
      void persistDraft({ silent: true });
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    currentSignature,
    hasContent,
    hydrating,
    submitting,
    persistDraft,
    editingProject,
    pendingFileCount,
  ]);

  // Keeps the "Saved 2 min ago" label honest without re-rendering the form.
  useEffect(() => {
    if (!lastSavedAt) return;
    const interval = setInterval(() => setSavedAgoTick((t) => t + 1), 30_000);
    return () => clearInterval(interval);
  }, [lastSavedAt]);

  const addEstimateRow = useCallback(
    (tab: EstimateTab) => setRows((r) => [...r, newEstimateRow(tab)]),
    [],
  );
  const changeEstimateRow = useCallback(
    (id: string, patch: EstimateRowPatch) =>
      setRows((r) =>
        r.map((row) => (row.id === id ? applyEstimatePatch(row, patch) : row)),
      ),
    [],
  );
  const pasteEstimateLines = useCallback(
    (
      tab: EstimateTab,
      fromRowId: string | null,
      lines: PastedLine[],
      overwrite: boolean,
    ) =>
      setRows((current) => {
        const next = [...current];
        const tabRows = next
          .map((row, i) => ({ row, i }))
          .filter(({ row }) => (row.tab ?? "electrical") === tab);
        let start = fromRowId
          ? tabRows.findIndex(({ row }) => row.id === fromRowId)
          : -1;
        if (!overwrite) start = -1;
        lines.forEach((line, k) => {
          const target = start >= 0 ? tabRows[start + k] : undefined;
          if (target) {
            next[target.i] = applyEstimatePatch(
              next[target.i],
              pastedPatch(line),
            );
          } else {
            next.push(
              applyEstimatePatch(newEstimateRow(tab), pastedPatch(line)),
            );
          }
        });
        return next;
      }),
    [],
  );
  const removeRow = useCallback(
    (id: string) =>
      setRows((r) => (r.length > 1 ? r.filter((row) => row.id !== id) : r)),
    [],
  );

  // ── Lumen draft completeness ─────────────────────────────────────────────
  /**
   * Drafts created by dashboard Lumen carry saved issues: what is missing,
   * conflicting or unread. Cells they target hold a numeric placeholder the
   * form must not present as a value. Hand-started drafts have no record and
   * none of this shows.
   */
  const draftTarget = useMemo(
    () =>
      draftId && !editingProject
        ? ({ kind: "form_draft", draftId } as const)
        : null,
    [draftId, editingProject],
  );
  const { data: draftState } = useDraftState(draftTarget, !hydrating);
  /** Cells typed into while "Not provided"; sent with the next save. */
  const touchedCellsRef = useRef<Set<string>>(new Set());
  const [touchedLocal] = useState<Set<string>>(() => new Set());
  const unknownCellSet = useMemo(() => {
    const out = new Set<string>();
    if (!draftState?.exists) return out;
    for (const k of unknownSheetCells(draftState.issues))
      if (!touchedLocal.has(k)) out.add(k);
    return out;
  }, [draftState, touchedLocal]);
  const unknownCellRef = useRef(unknownCellSet);
  unknownCellRef.current = unknownCellSet;

  // ── Column helpers ───────────────────────────────────────────────────────
  /**
   * A new column is drafted in the same editor that edits an existing one, so
   * a column that does maths can be built at the moment it is created rather
   * than added blank and then reopened. Nothing is added to the sheet until
   * it is confirmed.
   */

  /**
   * The formula-safe name of each column, in column order.
   *
   * Still needed even though the editor now offers the names as chips: the
   * saved payload stores an `identifier` per column, and that stored shape is
   * not changing.
   */
  const identifiers = useMemo(() => columnIdentifiers(columns), [columns]);

  const isLabor = materialMode === "labor_only";
  /**
   * Rows as the Estimate grid reads them. A row saved by the retired
   * retrofit layout keeps showing the line total its stored pricing gives,
   * so the project keeps its total until the row is edited.
   */
  const estimateRows = useMemo<EstimateSourceRow[]>(
    () =>
      rows.map((row) =>
        row.tab || !row.description.trim()
          ? { ...row, tab: row.tab ?? "electrical" }
          : {
              ...row,
              legacyLineTotal: computeRow(row, internalLaborRate, isLabor)
                .subtotal,
            },
      ),
    [rows, internalLaborRate, isLabor],
  );

  /**
   * The columns actually shown. A labor-only job prices no material and a job
   * without incentives has no per-fixture rebate, so those columns step aside —
   * keyed on each column's role, so this still works after they are renamed or
   * moved. Their values are kept, and come back when the mode changes back.
   */
  /**
   * The columns this job HAS — the labor-only/incentives applicability filter
   * and nothing else.
   *
   * Everything that leaves this page uses this list, never `visibleColumns`:
   * the CSV export and the projection onto the quote must carry a column the
   * user has merely hidden from the grid. Hiding is for reading a wide sheet;
   * it must never take a charge off the customer's total.
   */
  const applicableColumns = useMemo(() => {
    const shown = columns.filter((col) =>
      isColumnApplicable(col, {
        isLaborOnly: isLabor,
        incentivesEnabled,
      }),
    );
    // Item-level tax adds the built-in Sales tax + Tax amount columns after
    // Subtotal. They are never written into the saved column list.
    return taxMode === "item" ? withItemTaxColumns(shown) : shown;
  }, [columns, isLabor, incentivesEnabled, taxMode]);

  /** Saved columns plus the tax columns — what formulas and cell writes see. */
  const evalColumns = useMemo(
    () => (taxMode === "item" ? withItemTaxColumns(columns) : columns),
    [columns, taxMode],
  );

  /** What the grid draws: the above, less anything hidden. */
  const visibleColumns = useMemo(
    () => applicableColumns.filter((col) => !isHiddenColumn(col)),
    [applicableColumns],
  );

  const sheetContext = useMemo(
    () => ({
      laborRate: Number(internalLaborRate) || 0,
      isLaborOnly: isLabor,
      incentivesEnabled,
      defaultTaxPct: salesTaxPct,
    }),
    [internalLaborRate, isLabor, incentivesEnabled, salesTaxPct],
  );

  /**
   * Every calculated value for every row. The grid, the totals, the CSV export
   * and the submit payload all read these, so they can never disagree.
   *
   * Cached **per row object**, not per render. Rows are updated immutably, so
   * an untouched row is the same object as last time and keeps the same result
   * object — which means (a) editing one cell only re-evaluates that one row
   * instead of all of them, and (b) every other row's props are unchanged, so
   * the memoised row components below can skip re-rendering entirely. On a
   * sheet with a pasted-in audit of a few hundred lines that is the difference
   * between typing feeling instant and feeling stuck.
   *
   * The cache is thrown away whenever the columns or the pricing context
   * change, since those affect every row's arithmetic.
   */
  const resultCache = useRef<{
    columns: CustomColumnState[] | null;
    context: typeof sheetContext | null;
    byRow: WeakMap<GridRow, SheetRowResult>;
  }>({ columns: null, context: null, byRow: new WeakMap() });

  const rowResults = useMemo(() => {
    const cache = resultCache.current;
    if (cache.columns !== evalColumns || cache.context !== sheetContext) {
      cache.columns = evalColumns;
      cache.context = sheetContext;
      cache.byRow = new WeakMap();
    }
    const map = new Map<string, SheetRowResult>();
    for (const row of rows) {
      let result = cache.byRow.get(row);
      if (!result) {
        result = evaluateSheetRow(evalColumns, row, sheetContext);
        cache.byRow.set(row, result);
      }
      map.set(row.id, result);
    }
    return map;
  }, [rows, evalColumns, sheetContext]);

  // ── Lumen: what a staged proposal will do to this sheet ──────────────────

  /**
   * The before-and-after of the staged proposal.
   *
   * Computed by applying the ops to a copy and comparing — so the tinting in
   * the grid and the result of pressing Accept come from the same function
   * and cannot disagree about what is about to happen.
   */
  const stagedDiff = useMemo(
    () => (staged ? sheetDiff(draftPayload, staged.sheetOps) : null),
    [staged, draftPayload],
  );

  /**
   * The sheet as it WILL be, for the preview.
   *
   * While a proposal is staged the grid shows the outcome rather than the
   * current state: a changed cell has to show the new value for "the old one
   * on hover" to mean anything, and an added row has nowhere else to appear.
   * Rows the proposal removes are put back at their original position so they
   * can be struck through — leaving them out would make a removal look like
   * the row had already gone.
   */
  const previewRows = useMemo(() => {
    if (!staged || !stagedDiff || stagedDiff.empty) return rows;
    let after: DraftPayload;
    try {
      after = applySheetOps(draftPayload, staged.sheetOps);
    } catch {
      return rows;
    }
    const out: GridRow[] = (after.rows ?? []).map(normaliseRow);
    // Put each removed row back where it was, so the sheet keeps its shape.
    rows.forEach((row, index) => {
      if (!stagedDiff.removed.has(row.id)) return;
      out.splice(Math.min(index, out.length), 0, row);
    });
    return out;
  }, [staged, stagedDiff, rows, draftPayload]);

  const previewing = staged !== null && previewRows !== rows;

  /**
   * What the column totals will be.
   *
   * The rows about to be REMOVED are excluded, even though they are still
   * drawn (struck through): a footer that counted a line the proposal takes
   * away would contradict the strike-through directly above it.
   */
  const totalledRows = useMemo(
    () =>
      previewing && stagedDiff
        ? previewRows.filter((r) => !stagedDiff.removed.has(r.id))
        : rows,
    [previewing, stagedDiff, previewRows, rows],
  );

  /** The subtotal a row contributes, as the sheet calculates it. */
  const rowSubtotal = useCallback(
    (row: GridRow) => {
      const result = rowResults.get(row.id);
      const subtotalCol = columns.find((c) => c.role === "subtotal");
      const fromColumn = subtotalCol
        ? result?.values[subtotalCol.key]
        : undefined;
      if (fromColumn != null && Number.isFinite(fromColumn)) return fromColumn;
      // No Subtotal column (deleted, or turned into a plain input): fall back
      // to the standard arithmetic so the totals never silently read zero.
      return result?.scope.subtotal ?? 0;
    },
    [rowResults, columns],
  );

  // ── Keyboard-friendly, spreadsheet-style cell navigation ────────────────
  // Arrow keys move between cells like Excel/Google Sheets: Up/Down always
  // move a row, Left/Right move a column once the cursor is at that edge of
  // the text (so you can still move the cursor inside a cell), Enter moves
  // down, Tab moves across and wraps onto the next row.
  const cellRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const focusCell = useCallback((rowId: string, field: string) => {
    const el = cellRefs.current.get(cellKey(rowId, field));
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  /**
   * Left-to-right order of the editable cells, used by the arrow-key
   * navigation. Derived from the columns as they are currently arranged and
   * filtered, so moving a column moves where the cursor goes next.
   */
  const fieldOrder = useMemo(
    () => visibleColumns.filter(isInputColumn).map((col) => col.key),
    [visibleColumns],
  );

  /**
   * The keyboard handler is handed to every cell, so it must not change
   * identity on every keystroke or no row could ever skip a re-render. It
   * therefore reads the current rows/columns/field order out of refs rather
   * than closing over them. Keyboard events always arrive after the render
   * that produced them has committed, so these are never stale.
   */
  const rowsRef = useRef(rows);
  const columnsRef = useRef(evalColumns);
  const fieldOrderRef = useRef(fieldOrder);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  useEffect(() => {
    columnsRef.current = evalColumns;
  }, [evalColumns]);
  useEffect(() => {
    fieldOrderRef.current = fieldOrder;
  }, [fieldOrder]);

  /**
   * A cell to put the cursor in once the rows have been re-rendered — used
   * whenever a keystroke creates the row it needs to move into, which cannot
   * be focused until it exists in the DOM.
   */
  const pendingFocus = useRef<{ rowId: string; field: string } | null>(null);
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    // Wait until the row actually exists in the rendered sheet, otherwise
    // there is no input to focus yet.
    if (!rows.some((r) => r.id === target.rowId)) return;
    pendingFocus.current = null;
    focusCell(target.rowId, target.field);
  }, [rows, focusCell]);

  // ── Cell range selection ─────────────────────────────────────────────────
  // Addressed by position — row index and index into `fieldOrder` — so
  // calculated columns are simply not selectable, exactly as they are not
  // navigable or pasteable.
  const [selection] = useState<CellRange | null>(null);
  const selectionRef = useRef<CellRange | null>(null);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  /**
   * Set on pointer-down in a cell. A drag that stays inside one cell is left
   * alone so the text caret still works; the moment the pointer enters a
   * *different* cell we take over and select a range instead.
   */
  const dragAnchor = useRef<CellAddress | null>(null);
  const [rangeDragging, setRangeDragging] = useState(false);

  /** Live state of a fill-handle drag: which column(s), and how far. */
  const [fillTo, setFillTo] = useState<number | null>(null);
  const fillToRef = useRef<number | null>(null);
  useEffect(() => {
    fillToRef.current = fillTo;
  }, [fillTo]);
  const fillRef = useRef<{ top: number; left: number; right: number } | null>(
    null,
  );

  /**
   * Copies the source row's values for the filled columns into every row the
   * drag covered — the spreadsheet fill-handle gesture.
   *
   * Vertical only. Filling sideways would push a value from one column into
   * another that means something entirely different (a quantity into a labor
   * time), which is never what is wanted on a costing sheet.
   */
  const applyFill = useCallback(
    (block: { top: number; left: number; right: number }, toRow: number) => {
      const fields = fieldOrderRef.current;
      const byKey = new Map(columnsRef.current.map((c) => [c.key, c]));
      const from = Math.min(block.top, toRow);
      const to = Math.max(block.top, toRow);

      setRows((prev) => {
        const source = prev[block.top];
        if (!source) return prev;
        const next = [...prev];
        for (let r = from; r <= to; r++) {
          if (r === block.top) continue;
          let row = next[r];
          if (!row) continue;
          for (let c = block.left; c <= block.right; c++) {
            const col = byKey.get(fields[c]);
            if (!col) continue;
            row = { ...row, ...writeCell(row, col, readCell(source, col)) };
          }
          next[r] = row;
        }
        return next;
      });

      const filled = to - from;
      if (filled > 0) {
        toast.success(
          `Filled ${filled} ${filled === 1 ? "cell" : "cells"} down.`,
          { description: "Ctrl+Z undoes this." },
        );
      }
    },
    [],
  );

  // End any drag on pointer-up, wherever it happens.
  useEffect(() => {
    const onUp = () => {
      dragAnchor.current = null;
      setRangeDragging(false);
      const fill = fillRef.current;
      if (!fill) return;
      fillRef.current = null;
      // Read the reach out of a ref, not by peeking inside a state updater —
      // an updater must stay pure, and React may run it more than once.
      const to = fillToRef.current;
      setFillTo(null);
      if (to !== null && to !== fill.top) applyFill(fill, to);
    };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [applyFill]);

  /**
   * Stop the browser highlighting text while a range is being dragged out.
   * Without this the drag paints a blue text selection across the cells it
   * crosses, on top of the range highlight, which looks broken.
   */
  useEffect(() => {
    if (!rangeDragging) return;
    const previous = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.userSelect = previous;
    };
  }, [rangeDragging]);

  /** The values inside the current selection, as a grid of strings. */
  const selectedCells = useCallback((): string[][] => {
    const sel = selectionRef.current;
    if (!sel) return [];
    const r = normalizeRange(sel);
    const fields = fieldOrderRef.current;
    const byKey = new Map(columnsRef.current.map((c) => [c.key, c]));
    const out: string[][] = [];
    for (let row = r.top; row <= r.bottom; row++) {
      const source = rowsRef.current[row];
      if (!source) continue;
      const line: string[] = [];
      for (let col = r.left; col <= r.right; col++) {
        const column = byKey.get(fields[col]);
        line.push(column ? readCell(source, column) : "");
      }
      out.push(line);
    }
    return out;
  }, []);

  /**
   * Sets the sales tax choice on the selected rows — or just this row when it
   * is outside the selection. One `setRows`, so it is one undo step.
   */
  const setRowsTax = useCallback(
    (
      rowId: string,
      patch: {
        taxChoice: "default" | "custom" | "none";
        taxRatePct?: string | null;
      },
    ) => {
      setRows((prev) => {
        const idx = prev.findIndex((r) => r.id === rowId);
        if (idx === -1) return prev;
        const sel = selectionRef.current
          ? normalizeRange(selectionRef.current)
          : null;
        const inSel = sel && idx >= sel.top && idx <= sel.bottom;
        const top = inSel ? sel.top : idx;
        const bottom = inSel ? sel.bottom : idx;
        return prev.map((row, i) => {
          if (i < top || i > bottom) return row;
          if (patch.taxChoice === "custom") {
            return {
              ...row,
              taxChoice: "custom",
              taxRatePct: patch.taxRatePct ?? "",
            };
          }
          // Keep a typed custom rate around so flipping back restores it.
          return { ...row, taxChoice: patch.taxChoice };
        });
      });
    },
    [],
  );
  /** Rows the custom-rate dialog will apply to (anchor row id), or null when closed. */
  const [customTaxFor, setCustomTaxFor] = useState<string | null>(null);
  const [customTaxValue, setCustomTaxValue] = useState("");
  const customTaxCheck = parseTaxRatePct(customTaxValue);
  /** How many rows a tax choice from this row's menu would change. */
  const taxTargetCount = useCallback((rowId: string) => {
    const idx = rowsRef.current.findIndex((r) => r.id === rowId);
    const sel = selectionRef.current
      ? normalizeRange(selectionRef.current)
      : null;
    if (sel && idx >= sel.top && idx <= sel.bottom)
      return sel.bottom - sel.top + 1;
    return 1;
  }, []);

  // ── Read the job's documents into the sheet ──────────────────────────────
  const [scanOpen, setScanOpen] = useState(false);
  const [evidenceTarget, setEvidenceTarget] =
    useState<DrawingEvidenceTarget | null>(null);
  /**
   * The AI draft this sheet started from (`ai_suggestions.id`), if any. Sent with
   * the project so what was proposed can be compared with what was submitted.
   */
  const [aiSuggestionId, setAiSuggestionId] = useState<number | null>(null);

  /**
   * Takes what the estimator accepted in the review step: fixture lines, other
   * costs, and any project detail the documents stated.
   *
   * Three rules, all about never destroying work already on the form:
   *  • Fixture lines are APPENDED, never merged into existing rows. A read is a
   *    new batch of work, and silently overwriting the sheet is the one
   *    unrecoverable thing this could do. The single blank starter row is
   *    reused, so reading into an untouched sheet leaves no empty first line.
   *  • Other costs become "additional overall items" — the same place a
   *    manually-typed lift or dumpster goes.
   *  • Project fields only fill blanks. If the estimator already typed a
   *    customer name, a document does not get to change it.
   */
  const applyScanResult = useCallback(
    (payload: ScanAddPayload) => {
      const { lines: scanned, costs: scannedCosts, project } = payload;
      if (scanned.length === 0 && scannedCosts.length === 0) return;
      // Remembered so the created project can be tied back to what the AI
      // proposed — the accepted-vs-edited signal.
      if (payload.suggestionId) setAiSuggestionId(payload.suggestionId);

      if (scanned.length > 0) {
        setRows((prev) => {
          const fresh = scanned.map((line) => ({
            ...newRow(),
            description: line.description,
            ledRetrofit: line.ledRetrofit,
            qty: line.qty > 0 ? line.qty : 1,
            // Null when the document didn't state it, so an unread wattage
            // stays visibly missing rather than reading as a measured 0.
            wattsBefore: line.wattsBefore,
            wattsAfter: line.wattsAfter,
            laborMinutes: line.laborMinutes,
            materialCost: line.materialCost,
            notes: line.notes,
          }));
          const onlyBlankStarter =
            prev.length === 1 &&
            !prev[0].description.trim() &&
            !prev[0].ledRetrofit.trim() &&
            !prev[0].materialCost &&
            !prev[0].laborMinutes;
          return onlyBlankStarter ? fresh : [...prev, ...fresh];
        });
      }

      if (scannedCosts.length > 0) {
        setAdditionalItems((prev) => [
          ...prev,
          ...scannedCosts.map((cost) => ({
            id: nextId("item"),
            label: cost.label,
            amount: cost.amount,
            notes: cost.notes,
          })),
        ]);
      }

      // Blanks only — see the rule above.
      const filled: string[] = [];
      const fillIfBlank = (
        current: string,
        value: string | null,
        set: (v: string) => void,
        label: string,
      ) => {
        if (current.trim() !== "" || !value || !value.trim()) return;
        set(value.trim());
        filled.push(label);
      };
      // Every project detail the reader can produce now has an input, so
      // none of them is dropped. `fillIfBlank` only ever fills a field
      // nobody has typed in — a document never overwrites the estimator.
      fillIfBlank(customer, project.customer, setCustomer, "customer");
      fillIfBlank(address, project.address, setAddress, "address");
      fillIfBlank(city, project.city, setCity, "city");
      fillIfBlank(
        buildingType,
        project.buildingType,
        setBuildingType,
        "building type",
      );
      fillIfBlank(
        utilityCompany,
        project.utilityCompany,
        setUtilityCompany,
        "utility",
      );
      fillIfBlank(scope, project.scope, setScope, "scope");

      const added = scanned.length + scannedCosts.length;
      toast.success(
        `Added ${added} ${added === 1 ? "item" : "items"} from the documents.`,
        {
          description: filled.length
            ? `Check the numbers — Ctrl+Z undoes the sheet changes. Also filled in: ${filled.join(", ")}.`
            : "Check the numbers — Ctrl+Z undoes this.",
        },
      );
    },
    [customer, address, city, buildingType, utilityCompany, scope],
  );

  // ── Cell suggestions ─────────────────────────────────────────────────────
  /**
   * What to offer in the fixture and retrofit cells: everything this company
   * has quoted before, plus a starter library for whatever they haven't.
   * Fetched once — it is read-only reference data, not something the form edits.
   */
  const { data: fixtureSuggestions = [] } = useQuery({
    // Keyed by the project, because the project is excluded from its own
    // comparison set — a job must not be an outlier against itself.
    queryKey: ["fixture-suggestions", projectIdParam ?? null],
    queryFn: () =>
      listFixtureSuggestions({
        data: { excludeProjectId: projectIdParam ?? null },
      }),
    enabled: caps?.databaseEnabled === true,
    staleTime: 10 * 60 * 1000,
  });

  /**
   * The cells the last accepted suggestion filled, so they can be outlined
   * for a moment.
   *
   * Several numbers appearing at once is startling if nothing points at them:
   * the estimator typed in one cell and four others changed. The outline says
   * which, the toast says how many and where they came from, and Undo takes
   * back exactly those.
   */
  const suggestionFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  useEffect(
    () => () => {
      if (suggestionFlashTimer.current) {
        clearTimeout(suggestionFlashTimer.current);
      }
    },
    [],
  );

  // ── Undo / redo ──────────────────────────────────────────────────────────
  const { canUndo, canRedo, undo, redo } = useSheetHistory({
    rows,
    columns,
    setRows,
    setColumns,
    paused: hydrating,
  });

  // ── Lumen: accepting or discarding a proposal ────────────────────────────
  // (What it will DO is worked out further up, next to the sheet's own
  // totals, because the footer has to agree with the previewed cells.)

  /**
   * The form exactly as it was before the last Accept — one level of undo.
   *
   * A ref rather than state: nothing renders from it, and it must not be a
   * dependency of anything. Deliberately NOT the sheet's Ctrl+Z history,
   * which versions rows and columns only — a proposal that sets this
   * project's energy rate changes neither, so Ctrl+Z would appear to undo
   * the change while quietly leaving the rate where Lumen put it.
   */
  const beforeAccept = useRef<DraftPayload | null>(null);

  /**
   * Accept — all of it, or one change out of it.
   *
   * Runs the ops into form state with the SAME pure function the server
   * uses, through the same `applyPayload` a draft load goes through — so the
   * existing autosave picks it up like any other edit and the
   * revision-guarded save is still the only way it reaches the database.
   *
   * `only` names a single staged op. Everything else stays staged and stays
   * previewed: a request that halves five quantities and drops the labour
   * rate is one sentence and six decisions, and taking the labour rate must
   * not quietly take the quantities with it.
   */
  const applyStaged = useCallback(
    (only?: string) => {
      if (!staged) return;
      // By POSITION, not by object identity: two ops can be deeply equal
      // (the same field set to the same value on two rows is not, but a
      // future op shape could be) and `indexOf` would then resolve both to
      // the first one.
      const takeIndexes = staged.sheetOps
        .map((_, i) => i)
        .filter((i) => only == null || staged.opIds[i] === only);
      if (takeIndexes.length === 0) return;
      const taking = new Set(takeIndexes);
      const take = takeIndexes.map((i) => staged.sheetOps[i]);
      const keptOps = staged.sheetOps.filter((_, i) => !taking.has(i));
      const keptIds = staged.opIds.filter((_, i) => !taking.has(i));
      const previous = draftPayload;
      try {
        applyPayload(applySheetOps(draftPayload, take), DRAFT_PAYLOAD_VERSION);
        beforeAccept.current = previous;
        setStaged(
          keptOps.length > 0
            ? { ...staged, sheetOps: keptOps, opIds: keptIds }
            : null,
        );
        toast.success(
          only == null
            ? "Applied to the sheet."
            : "Change applied to the sheet.",
          {
            id: "lumen-sheet-accept",
            description:
              keptOps.length > 0
                ? `${keptOps.length} change${keptOps.length === 1 ? "" : "s"} still waiting for you.`
                : "Your next save puts it on the quote.",
            action: {
              label: "Undo",
              onClick: () => {
                if (!beforeAccept.current) return;
                applyPayload(beforeAccept.current, DRAFT_PAYLOAD_VERSION);
                beforeAccept.current = null;
                toast.success("Put back the way it was.");
              },
            },
            duration: 10000,
          },
        );
      } catch (err) {
        toast.error("Couldn't apply that change", {
          description:
            err instanceof Error ? err.message : "Please try asking again.",
          duration: 8000,
        });
      }
    },
    [staged, draftPayload, applyPayload],
  );

  /** Drop one staged change, leaving the rest to be decided. */
  const discardStagedOne = useCallback(
    (id: string) => {
      if (!staged) return;
      const keptOps = staged.sheetOps.filter((_, i) => staged.opIds[i] !== id);
      const keptIds = staged.opIds.filter((opId) => opId !== id);
      setStaged(
        keptOps.length > 0
          ? { ...staged, sheetOps: keptOps, opIds: keptIds }
          : null,
      );
      toast(
        keptOps.length > 0
          ? `Change discarded — ${keptOps.length} still waiting.`
          : "Discarded — nothing changed.",
      );
    },
    [staged],
  );

  const acceptStagedOne = useCallback(
    (id: string) => applyStaged(id),
    [applyStaged],
  );

  /** Kept for the legacy shape below. */
  /** Accept everything still staged. */
  const acceptStaged = useCallback(() => applyStaged(), [applyStaged]);

  /** Discard. The ops are only ever in component state, so this is all of it. */
  const discardStaged = useCallback(() => {
    setStaged(null);
    toast("Discarded — nothing changed.");
  }, []);

  /**
   * Waves a finding away for good, against the value that was flagged.
   *
   * Written onto the row, so it survives a save and a reopen — and keyed by
   * the value, so changing the figure asks the question again. See
   * `@/lib/outlierChecks`.
   */
  const dismissCheck = useCallback((rowId: string, key: string) => {
    setRows((current) =>
      current.map((r) =>
        r.id === rowId
          ? {
              ...r,
              dismissedChecks: [
                ...new Set([...(r.dismissedChecks ?? []), key]),
              ],
            }
          : r,
      ),
    );
    toast("Dismissed — I won't flag that figure again.");
  }, []);

  /**
   * What this workspace has quoted before, matched the way the suggestion
   * engine matches: on the normalised fixture name, so like is compared
   * with like. Built once per suggestion list rather than per keystroke.
   */
  const historyLookup = useMemo(() => {
    const byName = new Map<string, FixtureSuggestion>();
    for (const s of fixtureSuggestions) {
      const name = normalizeFixtureName(String(s.value.description ?? ""));
      if (name && !byName.has(name)) byName.set(name, s);
    }
    return (row: { description?: string }) =>
      byName.get(normalizeFixtureName(row.description ?? "")) ?? null;
  }, [fixtureSuggestions]);

  const allInsights = useMemo(
    () => sheetInsights(draftPayload, workspaceRates ?? null, historyLookup),
    [draftPayload, workspaceRates, historyLookup],
  );

  /**
   * Capped, strongest first.
   *
   * `sheetInsights` returns the gaps and then the typo checks already
   * ordered by money at stake, so the cap takes the ones worth looking at.
   * Twenty warnings is the same as none.
   */
  const chatInsights = useMemo(() => {
    const actionable = allInsights.filter((i) => i.action);
    const plain = allInsights.filter((i) => !i.action);
    const shown = [...plain, ...actionable.slice(0, MAX_OUTLIER_INSIGHTS)];
    const hidden = actionable.length - MAX_OUTLIER_INSIGHTS;

    const mapped = shown.map((i) => ({
      id: i.id,
      tone: i.tone,
      headline: i.headline,
      detail: i.detail,
      evidence:
        i.action?.evidenceProjectId != null
          ? {
              label: `Seen on ${i.action.evidenceProjectName ?? "a past project"}`,
              projectId: i.action.evidenceProjectId,
            }
          : null,
      dismiss: i.action
        ? {
            label: "That's right",
            run: () =>
              dismissCheck(i.action?.rowId ?? "", i.action?.dismissKey ?? ""),
          }
        : null,
      action:
        i.action && i.action.suggested != null
          ? {
              label: `Use ${formatSuggested(i.action.field, i.action.suggested)}`,
              run: async () => {
                const act = i.action;
                if (!act || act.suggested == null) return;
                /**
                 * Staged, not applied. It goes through exactly the path a
                 * Lumen proposal takes, so the change is previewed in the
                 * grid and accepted deliberately — a warning that edits a
                 * price on one click is a warning nobody can trust.
                 */
                setStaged({
                  instruction: `Fix ${act.field} on this line`,
                  summary: i.detail,
                  sheetOps: [
                    {
                      type: "set_row_field",
                      rowId: act.rowId,
                      field: act.field,
                      value: act.suggested,
                    },
                  ],
                  opIds: [newStagedOpId()],
                });
              },
            }
          : null,
    }));

    if (hidden > 0) {
      mapped.push({
        id: "outliers-more",
        tone: "info" as const,
        headline: `${hidden} more figure${hidden === 1 ? "" : "s"} worth a look`,
        detail:
          "Only the three biggest are shown. Fix or dismiss one and the next appears.",
        evidence: null,
        dismiss: null,
        action: null,
      });
    }
    return mapped;
  }, [allInsights, dismissCheck]);

  /**
   * The findings as sentences for the model, and as questions for the
   * starter chips.
   *
   * Both derived from the same list the panel shows, so the chat and the
   * panel can never be describing different problems.
   */
  const outlierBriefing = useMemo(
    () => allInsights.filter((i) => i.action).map((i) => i.detail),
    [allInsights],
  );

  const outlierStarters = useMemo(
    () =>
      allInsights
        .filter((i) => i.action?.suggested != null)
        .slice(0, 2)
        .map((i) => {
          const act = i.action;
          if (!act) return "";
          const row = rows.find((r) => r.id === act.rowId);
          const where = row?.description?.trim()
            ? `"${row.description.trim()}"`
            : "this line";
          return `${i.headline} on ${where} — should it be ${formatSuggested(act.field, act.suggested ?? 0)}?`;
        })
        .filter(Boolean),
    [allInsights, rows],
  );

  /**
   * Applies a validated completion answer through the form's own update
   * path: the same `applySheetOps` staged proposals use, saved as this
   * draft, then the issue resolved. Saving comes first — if it fails the
   * form, the draft and the issue are all left unchanged and the error is
   * shown (never turned into an ordinary chat answer).
   */
  const applyLumenMatch = useCallback(
    async (m: Extract<DraftAnswerMatch, { handled: true }>) => {
      if (!draftId) throw new Error("Save the draft first.");
      const next = m.ops.length
        ? applySheetOps(draftPayload, m.ops)
        : draftPayload;
      const result = await saveDraft({ data: { id: draftId, payload: next } });
      applyPayload(next, DRAFT_PAYLOAD_VERSION);
      lastSavedSignature.current = payloadSignature({
        ...next,
        attachedFiles: result.attachedFiles,
      });
      setLastSavedAt(new Date(result.updatedAt));
      const r = await resolveDraftIssue({
        data: { draftId, issueId: m.issueId, shown: m.shown },
      });
      await queryClient.invalidateQueries({
        queryKey: draftStateKey({ kind: "form_draft", draftId }),
      });
      return r.text;
    },
    [draftId, draftPayload, applyPayload, queryClient],
  );
  const liveSheetRef = useMemo(
    () => ({
      rows: draftPayload.rows.map((r) => ({ id: r.id })),
      internalLaborRate: draftPayload.internalLaborRate,
    }),
    [draftPayload],
  );

  /** The form's chat, as an adapter. Rebuilt per render — it reads the sheet. */
  const sheetAdapter: ChatAdapter = useMemo(
    () => ({
      surface: "sheet",
      subtitle: "Costing & underwriting",
      badge: editingProject ? "Editing" : draftId ? "Draft" : "Not saved yet",
      badgeKind: "status",
      historyKey: {
        surface: "sheet",
        projectId: projectIdParam ?? null,
        draftId: projectIdParam ? null : draftId,
      },
      /**
       * Anchor the conversation before the first answer.
       *
       * A brand-new form has neither a project nor a draft, so there is
       * nothing to key the history to. Sending forces the draft save
       * autosave was about to do anyway, which is why the first exchange
       * survives a refresh instead of being silently dropped.
       */
      ensureConversation: async () => {
        if (projectIdParam) {
          return { surface: "sheet" as const, projectId: projectIdParam };
        }
        if (draftId) return { surface: "sheet" as const, draftId };
        // `persistDraft` returns the new draft's id.
        const savedId = await persistDraft({ silent: true, force: true });
        return {
          surface: "sheet" as const,
          draftId: savedId ?? null,
        };
      },
      /**
       * A clear answer to one of Lumen's own "Needs details" questions is
       * applied straight to this form (no second confirmation). Anything
       * else — discretionary suggestions, broad or ambiguous changes —
       * falls through to `ask` and the staged review.
       */
      intercept:
        draftState?.exists && draftId
          ? async (text: string) => {
              const m = await matchDraftAnswer({
                data: { draftId, text, sheet: liveSheetRef },
              });
              if (!m.handled) return null;
              return applyLumenMatch(m);
            }
          : undefined,
      ask: (messages) =>
        askLumenProposer({
          data: {
            surface: "sheet",
            projectId: projectIdParam ?? undefined,
            draftId: draftId ?? undefined,
            sheet: draftPayload,
            /**
             * The computed checks travel with the question, so "does this
             * costing look right?" is answered from them rather than from
             * the model's impression of the numbers.
             */
            checks: outlierBriefing,
            messages,
          },
        }),
      stage: async (proposal) => {
        if (!proposal.sheetOps || proposal.sheetOps.length === 0) return;
        setStaged({
          instruction: proposal.instruction,
          summary: proposal.summary,
          sheetOps: proposal.sheetOps,
          opIds: proposal.sheetOps.map(() => newStagedOpId()),
        });
      },
      /**
       * The computed findings lead, phrased as the question an estimator
       * would ask — "Material on line 4 looks 15× low compared with 7 past
       * projects. Want me to set it to $150?" Lumen does not do the
       * detection; it puts what the checks found into words and routes the
       * fix through the same staged-change path as anything else.
       */
      starters: [
        ...(draftState?.exists && !draftState.readiness.ready
          ? ["What details are still missing?"]
          : []),
        ...outlierStarters,
        "Does this costing look right?",
        "What's missing from this costing?",
        "What did we last charge for a 2x4 T8 retrofit?",
      ].slice(0, 4),
      insights: chatInsights,
      canEdit: true,
      cannotEditReason:
        "You can ask questions and look up past pricing, but your session has ended, so nothing can be changed.",
      /**
       * The staged change is shown in this panel, above the composer — a
       * proposal announced in the chat and then reviewed somewhere else on a
       * long costing sheet is a proposal that gets missed.
       */
      reviewHint: "Review it in this chat.",
    }),
    [
      draftPayload,
      draftId,
      projectIdParam,
      editingProject,
      persistDraft,
      // The findings are part of the adapter the panel renders: without
      // these three, dismissing a warning would leave it on screen until
      // something unrelated rebuilt the adapter.
      chatInsights,
      outlierStarters,
      outlierBriefing,
      draftState?.exists,
      draftState?.readiness.ready,
      applyLumenMatch,
      liveSheetRef,
    ],
  );

  /**
   * Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y, but **only while the focus is inside the
   * sheet**. Scoped deliberately: Ctrl+Z in the customer name or a note must
   * stay the browser's own text undo, and hijacking it everywhere on the page
   * would be worse than not having it.
   */
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y" && key !== "c") return;
      const active = document.activeElement;
      if (!active || !sheetRef.current?.contains(active)) return;

      // Ctrl+C: copy the selected block out as tab-separated text, so it can
      // be pasted straight into Excel. A single cell is left to the browser —
      // copying part of the text you have highlighted still works normally.
      if (key === "c") {
        if (isSingleCell(selectionRef.current)) return;
        const cells = selectedCells();
        if (cells.length === 0) return;
        e.preventDefault();
        const tsv = cellRangeToTsv(cells);
        navigator.clipboard?.writeText(tsv).then(
          () => {
            const rowCount = cells.length;
            const colCount = cells[0]?.length ?? 0;
            toast.success(`Copied ${rowCount} × ${colCount} cells.`, {
              description: "Paste straight into Excel.",
            });
          },
          () => toast.error("Couldn't reach the clipboard."),
        );
        return;
      }

      e.preventDefault();
      const wantsRedo = key === "y" || (key === "z" && e.shiftKey);
      const moved = wantsRedo ? redo() : undo();
      if (!moved) {
        toast.info(wantsRedo ? "Nothing to redo." : "Nothing to undo.");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undo, redo, selectedCells]);

  // ── Additional items helpers ─────────────────────────────────────────────
  const addAdditionalItem = () =>
    setAdditionalItems((items) => [
      ...items,
      { id: nextId("item"), label: "", amount: 0, notes: "" },
    ]);
  const updateAdditionalItem = <K extends keyof AdditionalItemRow>(
    id: string,
    key: K,
    value: AdditionalItemRow[K],
  ) =>
    setAdditionalItems((items) =>
      items.map((it) => (it.id === id ? { ...it, [key]: value } : it)),
    );
  const removeAdditionalItem = (id: string) =>
    setAdditionalItems((items) => items.filter((it) => it.id !== id));

  // ── File handlers ────────────────────────────────────────────────────────
  /**
   * Appends the picked files to the existing selection, skipping anything the
   * user already added (same name + size + last-modified), so picking twice or
   * dropping a second batch adds to the list instead of replacing it.
   */
  /**
   * Stores freshly attached files against the project being edited.
   *
   * This page switches auto-save off in edit mode — that work belongs to the
   * project, not to a draft — which used to leave a newly attached file
   * reading "Saving…" indefinitely, un-previewable and impossible to queue for
   * analysis, until the whole form was submitted. The project already exists,
   * so its documents are stored the moment they're attached, exactly as they
   * are from the quote's Documents card.
   *
   * Each file is independent: one that storage rejects can't take the others
   * with it, and it stays listed with the real reason rather than vanishing.
   */
  const uploadToProject = useCallback(
    async (batch: File[]) => {
      if (!projectIdParam) return;
      for (const f of batch) {
        const key = fileKeyOf(f);
        setUploadingKeys((keys) => [...keys, key]);
        try {
          const base64 = await readFileAsBase64(f);
          const row = await uploadAuditFile({
            data: {
              projectId: projectIdParam,
              filename: f.name,
              type: "audit",
              base64,
              mimeType: f.type || "application/octet-stream",
            },
          });
          setSavedAttachments((prev) => [
            ...prev,
            {
              s3Key: row?.s3Key ?? null,
              filename: row?.filename ?? f.name,
              size: row?.size ?? f.size,
              mimeType: f.type || "application/octet-stream",
              // Marks it as an existing row on this project, so saving the
              // form links it rather than uploading a second copy.
              fileId: row?.id ?? null,
            },
          ]);
          setSelectedFiles((prev) => prev.filter((x) => fileKeyOf(x) !== key));
          setAttachmentErrors((prev) => {
            if (!(key in prev)) return prev;
            const { [key]: _gone, ...rest } = prev;
            return rest;
          });
          queryClient.invalidateQueries({
            queryKey: ["project-files", projectIdParam],
          });
          queryClient.invalidateQueries({ queryKey: ["files"] });
          queryClient.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
        } catch (err) {
          console.error(err);
          const reason =
            err instanceof Error ? err.message : "Please try again.";
          setAttachmentErrors((prev) => ({ ...prev, [key]: reason }));
          toast.error(`"${f.name}" couldn't be saved`, {
            description: reason,
            duration: 8000,
          });
        } finally {
          setUploadingKeys((keys) => keys.filter((x) => x !== key));
        }
      }
    },
    [projectIdParam, queryClient],
  );

  const handleFilesPick = (picked: FileList | File[] | null | undefined) => {
    if (!picked) return;
    const incoming = Array.from(picked);
    if (incoming.length === 0) return;
    /**
     * Worked out here rather than inside the state updater: an updater is not
     * guaranteed to run synchronously (and runs twice in development), so a
     * value read back out of one is unreliable — the same mistake once made
     * the paste handler report "Pasted 0 rows".
     */
    const seen = new Set([
      ...selectedFiles.map(fileKeyOf),
      // In edit mode a file leaves the picked list as soon as it's stored, so
      // the saved list has to be checked too or the same document can be
      // attached twice over.
      ...savedAttachments.map((a) => `${a.filename}|${a.size}`),
    ]);
    const additions = incoming.filter((f) => {
      if (seen.has(fileKeyOf(f)) || seen.has(`${f.name}|${f.size}`))
        return false;
      seen.add(fileKeyOf(f));
      return true;
    });
    if (additions.length > 0)
      setSelectedFiles((prev) => [...prev, ...additions]);
    // Reset the native input so re-picking the same file still fires onChange.
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (editingProject && additions.length > 0) void uploadToProject(additions);
  };

  const removeFileAt = (index: number) =>
    setSelectedFiles((prev) => {
      const target = prev[index];
      if (target) {
        setAttachmentErrors((errs) => {
          const key = fileKeyOf(target);
          if (!(key in errs)) return errs;
          const { [key]: _gone, ...rest } = errs;
          return rest;
        });
      }
      return prev.filter((_, i) => i !== index);
    });

  /** Re-attempts a single file that failed to store. */
  const retryPendingFile = (f: File) => {
    if (editingProject) {
      void uploadToProject([f]);
      return;
    }
    void persistDraft();
  };

  /**
   * Drops a file that was already saved.
   *
   * For a draft the stored object is left in place — the next auto-save simply
   * stops referencing it, and the eventual draft delete cleans up whatever the
   * draft still points at. For a real project the file is a `files` row, so its
   * id is remembered and the row (and its stored object) is deleted when the
   * rebuild is saved — never before, so cancelling out of the page changes
   * nothing.
   */
  const removeSavedAttachmentAt = (index: number) => {
    const target = savedAttachments[index];
    setRemoveAttachment(null);
    if (target?.fileId) {
      // Belongs to a real project: queued so the rebuild deletes the row, its
      // stored file and its analysis together.
      const id = target.fileId;
      setRemovedFileIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    } else if (target?.s3Key) {
      /**
       * A draft attachment has no `files` row to delete later, so dropping it
       * from this list was previously the whole story — leaving the stored
       * file orphaned and its analysis rows pointing at a document that had
       * gone. Clean both up now.
       */
      void discardDraftAttachment({ data: target.s3Key })
        .then(() => {
          queryClient.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
        })
        .catch((err) => {
          console.error(err);
          toast.error("Couldn't fully remove that document", {
            description:
              "It's gone from this form, but its stored copy may remain. Audits & Files can clear it up.",
          });
        });
    }
    setSavedAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  /** Attached files = already saved with the draft + picked in this session. */
  const totalFileCount = savedAttachments.length + selectedFiles.length;

  // ── Document analysis queue ──────────────────────────────────────────────
  // Only attachments that have reached storage can be queued: a file still
  // sitting in the browser has nothing for a background job to fetch. The
  // draft auto-save uploads them within a couple of seconds, and the button
  // below says so rather than appearing broken in the meantime.
  const analysisKeys = useMemo(
    () =>
      savedAttachments
        .map((a) => a.s3Key)
        .filter((k): k is string => Boolean(k)),
    [savedAttachments],
  );
  const {
    jobs: analysisJobs,
    isLoading: analysisLoading,
    byKey: analysisByKey,
  } = useAnalysisJobs({
    projectId: projectIdParam ?? null,
    s3Keys: analysisKeys,
  });
  const [reviewJob, setReviewJob] = useState<AnalysisJobView | null>(null);
  // Workspace switches. Off means the buttons simply aren't here — see
  // `@/lib/documentSettings`.
  const { aiEnabled: docAiEnabled, canAnalyseOnDemand } = useDocumentSettings();

  // ── Attachment preview / download ────────────────────────────────────────
  // Addressed by storage key, because a form's attachments have no `files`
  // row until the project is created.
  const [previewFile, setPreviewFile] = useState<{
    s3Key: string;
    filename: string;
  } | null>(null);
  /**
   * The saved document awaiting removal confirmation. Removing one used to
   * happen on a single click of a small ✕, with no warning — and for a draft
   * it deletes the stored file there and then.
   */
  const [removeAttachment, setRemoveAttachment] = useState<{
    index: number;
    filename: string;
    /** True once the project owns it: removal takes effect when the form saves. */
    onProject: boolean;
  } | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  /**
   * A document that couldn't reach storage is dropped rather than recorded as
   * a row with no content — but the user has to be told, or they'd discover it
   * weeks later when Preview is greyed out.
   */
  const warnAboutDroppedAttachments = (names: string[] | undefined) => {
    if (!names?.length) return;
    toast.error(
      names.length === 1
        ? `"${names[0]}" couldn't be saved`
        : `${names.length} documents couldn't be saved`,
      {
        description:
          "The project was created, but file storage rejected these. Check Settings → Document analysis, then attach them again.",
        duration: 10000,
      },
    );
  };

  const handleAttachmentDownload = async (s3Key: string) => {
    setDownloadingKey(s3Key);
    try {
      const result = await getFileDownloadUrlByKey({ data: s3Key });
      if (!result.available) {
        toast.error("Download unavailable", { description: result.reason });
        return;
      }
      const a = document.createElement("a");
      a.href = result.url;
      a.download = result.filename;
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      toast.error("Download failed", {
        description: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setDownloadingKey(null);
    }
  };

  const unqueuedAttachments = savedAttachments.filter((a) => {
    if (!a.s3Key) return false;
    const job = analysisByKey.get(a.s3Key);
    return !job || job.status === "cancelled";
  });

  const enqueueAnalysis = useMutation({
    mutationFn: (
      docs: { s3Key: string; filename: string; fileId?: number | null }[],
    ) =>
      enqueueAnalysisJobs({
        data: {
          documents: docs.map((d) => ({
            s3Key: d.s3Key,
            filename: d.filename,
            fileId: d.fileId ?? null,
            projectId: projectIdParam ?? null,
          })),
        },
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
      if (res.queued === 0) {
        toast.info("Already queued", {
          description: "Those documents are already waiting to be read.",
        });
        return;
      }
      toast.success(
        res.queued === 1
          ? "Queued 1 document"
          : `Queued ${res.queued} documents`,
        {
          description:
            "They're read one at a time in the background. Progress shows below.",
        },
      );
    },
    onError: () => toast.error("Couldn't queue those documents."),
  });
  const totalFileBytes =
    savedAttachments.reduce((sum, f) => sum + (f.size || 0), 0) +
    selectedFiles.reduce((sum, f) => sum + f.size, 0);

  // ── Live totals ──────────────────────────────────────────────────────────
  // Straight from the sheet, so a rewritten Unit Price or Subtotal formula is
  // reflected in the project total exactly as the user set it up.
  /**
   * The rows these figures are counted from.
   *
   * `totalledRows` while a proposal is on screen, so this strip agrees with
   * the Σ row at the foot of the grid directly above it. They used to
   * disagree — the column totals previewed and these did not — so a halved
   * sheet showed "Fixture Qty 65" beside a Σ of 33, which reads as a change
   * that half-happened. Marked as proposed below rather than presented as
   * the saved figure.
   */
  const gridSubtotal = totalledRows.reduce(
    (sum, row) => sum + rowSubtotal(row),
    0,
  );
  const fixtureCount = totalledRows.reduce(
    (sum, row) =>
      sum +
      (row.itemKind !== "equipment" && normalizeUnit(row.unit) === null
        ? Number(row.qty) || 0
        : 0),
    0,
  );
  /**
   * Labour on the whole job, in minutes.
   *
   * This used to be the Σ cell of the Labor Min/fixture column, where
   * Σ(minutes × qty) sat under a header reading *per fixture* — a true
   * number making its own heading false. Here the label is its own.
   */
  const labourMinutes = totalLabourMinutes(totalledRows as SheetRow[]);
  const budgetsTotal =
    (equipmentBudget || 0) +
    (dumpsterBudget || 0) +
    (sampleBudget || 0) +
    (miscCostsBudget || 0) +
    additionalItems.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const estimatedTotal = gridSubtotal + budgetsTotal;

  /**
   * Sales tax on the estimate, through the SAME function the quote uses.
   *
   * The base is this strip's own "Estimated Project Total", which is the
   * grid plus the budgets and — as it always has been — before incentives.
   * The quote taxes the investment after incentives, so these two figures
   * differ on a job with a rebate, exactly as the totals above them already
   * do. The labels say "Est." for that reason; the quote is the authority.
   *
   * What is NOT duplicated is the arithmetic: the rate is validated and
   * applied by `@/lib/pricing`, so a decimal rate, a blank and a junk value
   * behave here precisely as they will on the server.
   */
  const legacyEstimatedTax = salesTaxBreakdown(estimatedTotal, salesTaxPct);
  /**
   * Item-level mode: the SAME `computeItemTax` the quote runs, on the same
   * inputs — each priced row's standard material sell × qty and the budgets
   * as project-level charges. Tax is before incentives in this mode, so the
   * sales tax figure here equals the quote's exactly (no "Est." caveat on it).
   */
  const itemTax = (() => {
    if (taxMode !== "item") return null;
    const priced = rows.filter(
      (r) => r.description?.trim() && sheetQty(r.qty) > 0,
    );
    return computeItemTax(
      priced.map((r) => ({
        taxable:
          standardRoleValues(r as SheetRow, sheetContext).materialSell *
          sheetQty(r.qty),
        choice: r.taxChoice,
        customPct: r.taxRatePct,
      })),
      budgetsTotal,
      salesTaxPct,
    );
  })();
  const estimatedTax = itemTax
    ? {
        pct: itemTax.otherChargesPct,
        taxable: estimatedTotal,
        tax: itemTax.totalTax,
        total: roundToCent(estimatedTotal + itemTax.totalTax),
      }
    : legacyEstimatedTax;
  const salesTaxProblem = salesTaxPctError(salesTaxPct);
  /** Rows whose custom rate can't be saved — shown inline and block Create/Save. */
  const rowTaxProblems = sheetTaxErrors({ rows, taxMode });
  /** What item-level tax would come to — shown before converting a legacy sheet. */
  const convertPreviewTax =
    taxMode === "project"
      ? computeItemTax(
          rows
            .filter((r) => r.description?.trim() && sheetQty(r.qty) > 0)
            .map((r) => ({
              taxable:
                standardRoleValues(r as SheetRow, sheetContext).materialSell *
                sheetQty(r.qty),
              choice: r.taxChoice,
              customPct: r.taxRatePct,
            })),
          budgetsTotal,
          salesTaxPct,
        ).totalTax
      : 0;

  /** Leaving the form returns to wherever it was opened from. */
  const goBack = () => {
    if (editingProject && projectIdParam) {
      navigate({
        to: "/quote/$projectId",
        params: { projectId: String(projectIdParam) },
      });
      return;
    }
    navigate({ to: "/" });
  };

  // ── Submit ───────────────────────────────────────────────────────────────
  /**
   * Create Project: if a Lumen draft still has blocking details, show them
   * in a dialog first (they aren't shown on the form before this).
   */
  const [detailsOpen, setDetailsOpen] = useState(false);
  const requestSubmit = () => {
    if (draftState?.exists && !draftState.readiness.ready) {
      setDetailsOpen(true);
      return;
    }
    void handleSubmit();
  };

  /**
   * `fromPackage`: started from the bid package alone. Nothing on the form is
   * required — blank details are saved as "To be confirmed" and filled from
   * the drawings once they are read.
   */
  const handleSubmit = async (opts?: { fromPackage?: boolean }) => {
    const fromPackage = opts?.fromPackage === true && !editingProject;
    const orTbc = (v: string) => v.trim() || (fromPackage ? TO_CONFIRM : "");
    if (!fromPackage && !customer.trim()) {
      toast.error("Customer name is required.");
      return;
    }
    if (!fromPackage && (!address.trim() || !city.trim() || !state.trim())) {
      toast.error("Street address, city and state are required.");
      return;
    }
    /**
     * A junk tax rate stops the save rather than being silently dropped.
     *
     * The server validates it again — it has to, a form is not a gate — but
     * refusing here means the person who typed it sees why, next to the
     * field, instead of watching a quote save with no tax on it.
     */
    if (rowTaxProblems.length > 0) {
      const first = rowTaxProblems[0];
      toast.error(
        `Sales tax on line ${first.index + 1}: ${first.message}${
          rowTaxProblems.length > 1
            ? ` (${rowTaxProblems.length - 1} more line${rowTaxProblems.length === 2 ? "" : "s"} to fix)`
            : ""
        }`,
      );
      return;
    }
    if (salesTaxProblem) {
      toast.error(salesTaxProblem);
      return;
    }
    const validRows = rows.filter((r) => r.description.trim() && r.qty > 0);
    if (!fromPackage && validRows.length === 0 && budgetsTotal === 0) {
      toast.error(
        editingProject
          ? "Keep at least one fixture line item or a budget amount — a quote can't be rebuilt from an empty sheet."
          : "Add at least one fixture line item or a budget amount before creating the project.",
      );
      return;
    }

    setSubmitting(true);
    try {
      const auditFiles = await Promise.all(
        selectedFiles.map(async (f) => ({
          base64: await readFileAsBase64(f),
          filename: f.name,
          mimeType: f.type || "application/octet-stream",
        })),
      );

      const additionalItemsPayload: AdditionalItem[] = additionalItems
        .filter((it) => it.label.trim() && Number(it.amount))
        .map((it) => ({
          label: it.label.trim(),
          amount: Number(it.amount) || 0,
          notes: it.notes.trim() || null,
        }));

      const intakePayload = {
        aiSuggestionId,
        name: projectName.trim() || (fromPackage ? TO_CONFIRM : null),
        customer: orTbc(customer),
        address: orTbc(address),
        buildingUnit: buildingUnit.trim() || null,
        city: orTbc(city),
        state: state.trim() || (fromPackage ? TO_CONFIRM : "IL"),
        postalCode: postalCode.trim() || null,
        country: country.trim() || null,
        estimatorName: estimatorName.trim() || null,
        estimatorEmail: estimatorEmail.trim() || null,
        notes: note.trim() || null,
        contactPerson: contactPerson.trim() || null,
        contactEmail: contactEmail.trim() || null,
        buildingType: buildingType.trim() || null,
        utilityCompany: utilityCompany.trim() || null,
        scope: scope.trim() || null,
        internalLaborRate: Number(internalLaborRate) || 0,
        materialSupplyMode: materialMode,
        incentivesEnabled,
        incentiveAmount: incentivesEnabled
          ? Number(incentiveAmount) || 0
          : null,
        incentiveProgramName: incentivesEnabled
          ? incentiveProgramName.trim() || null
          : null,
        equipmentBudget: equipmentBudget || null,
        equipmentBudgetNotes: equipmentBudgetNotes.trim() || null,
        dumpsterBudget: dumpsterBudget || null,
        dumpsterBudgetNotes: dumpsterBudgetNotes.trim() || null,
        sampleBudget: sampleBudget || null,
        sampleBudgetNotes: sampleBudgetNotes.trim() || null,
        miscCostsBudget: miscCostsBudget || null,
        miscCostsNotes: miscCostsNotes.trim() || null,
        additionalItems: additionalItemsPayload,
        // The whole sheet layout — the seeded columns as well as any the user
        // added — so the project reopens with the same sheet and the quote can
        // tell the two apart by their `role`.
        customColumns: columns.map((c, idx) => ({
          key: c.key,
          label: c.label.trim() || c.key,
          type: c.type,
          formula: c.type === "formula" ? c.formula.trim() : "",
          format: c.format,
          identifier: identifiers[idx],
          ...(c.role ? { role: c.role } : {}),
          ...(c.width ? { width: c.width } : {}),
        })),
        lineItems: validRows.map((r) => {
          const result = rowResults.get(r.id);
          const standard = computeRow(r, internalLaborRate, isLabor);
          const sheetSubtotal = rowSubtotal(r);
          const qty = Number(r.qty) || 0;
          /**
           * What the sheet says this fixture costs per unit. When the standard
           * arithmetic would produce the same figure it is left off entirely,
           * so an ordinary quote is priced by the quote engine exactly as
           * before; it is only sent when someone has rewritten one of the
           * pricing formulas, and is derived from the line's subtotal so a
           * rewritten Subtotal formula is honoured too.
           */
          const sheetUnitPrice = qty > 0 ? sheetSubtotal / qty : 0;
          const divergesFromStandard =
            Math.abs(sheetUnitPrice - standard.unitPrice) > 0.005;
          return {
            description: r.description.trim(),
            ledRetrofit: r.ledRetrofit.trim(),
            qty,
            // `?? null`, never `|| null`: a typed 0 is a real wattage (a
            // fixture being removed) and must not be flattened into "unknown".
            wattsBefore: r.wattsBefore ?? null,
            wattsAfter: r.wattsAfter ?? null,
            laborMinutesPerFixture: r.laborMinutes || null,
            materialCostPer: isLabor ? 0 : r.materialCost || null,
            materialMarkupPct: r.markupPct || null,
            miscCostPer: r.miscCost || null,
            recyclingCostPer: r.recyclingCost || null,
            incentivePerFixture: incentivesEnabled
              ? r.incentivePerFixture || null
              : null,
            unitPriceOverride: divergesFromStandard
              ? Math.round(sheetUnitPrice * 100) / 100
              : null,
            // Only the user's own columns are stored per line: the seeded ones
            // already have their own fields above, and repeating them here
            // would show every price twice on the quote document.
            // Manual (text/number) values are kept as typed; formula columns
            // are persisted as their computed result so the saved quote and
            // any future AI training data reflect real numbers, not formulas.
            customFields: Object.fromEntries(
              columns
                .filter((c) => !c.role)
                .map((c) => [
                  c.key,
                  c.type === "text"
                    ? (r.customFields[c.key] ?? "")
                    : String(result?.values[c.key] ?? ""),
                ]),
            ),
            notes: r.notes.trim() || null,
          };
        }),
        auditFiles,
        // Attachments already uploaded (with a draft, or on the project being
        // edited) — linked, not re-sent.
        existingFiles: savedAttachments,
        // The form itself, so "Edit intake" can reopen it exactly as typed.
        intakeSnapshot: { ...draftPayload, attachedFiles: [] },
        // So the chat that was had on this draft follows it to the project.
        // Ignored on the rebuild path, where the conversation is already
        // keyed to the project.
        draftId,
      };

      // ── Rebuild an existing project ──────────────────────────────────────
      if (editingProject && projectIdParam) {
        const rebuilt = await updateProjectFromIntake({
          data: {
            projectId: projectIdParam,
            payload: intakePayload,
            removedFileIds,
            // What this form was opened at. If the quote has moved since,
            // the save is refused rather than reverting somebody's work.
            baseRevision: projectMeta?.sheetRevision ?? null,
            requestId: crypto.randomUUID().replace(/-/g, ""),
          },
        });
        queryClient.invalidateQueries({ queryKey: ["dashboard"] });
        queryClient.invalidateQueries({
          queryKey: ["quote-page", projectIdParam],
        });
        // Attachments may have been added or removed by this save, so the
        // quote page's Documents card and the Audits & Files table must refresh.
        queryClient.invalidateQueries({
          queryKey: ["project-files", projectIdParam],
        });
        queryClient.invalidateQueries({ queryKey: ["files"] });
        warnAboutDroppedAttachments(rebuilt?.failedAttachments);
        toast.success("Quote rebuilt from the updated form.");
        if (await startBidPackage(projectIdParam)) return;
        navigate({
          to: "/quote/$projectId",
          params: { projectId: String(projectIdParam) },
        });
        return;
      }

      // ── Create a brand-new project ───────────────────────────────────────
      const result = await createProjectFromIntake({ data: intakePayload });

      // The project now owns the draft's uploads, so keep the S3 objects and
      // just remove the draft itself. A failure here must not block the
      // redirect — the project exists either way.
      if (draftId) {
        try {
          await deleteDraft({ data: { id: draftId, keepFiles: true } });
          queryClient.invalidateQueries({ queryKey: DRAFTS_QUERY_KEY });
        } catch (err) {
          console.error(err);
        }
      }
      // The new project must show up in the projects list straight away.
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      // Its intake attachments are new `files` rows.
      queryClient.invalidateQueries({ queryKey: ["files"] });

      warnAboutDroppedAttachments(result?.failedAttachments);
      toast.success("Project created.");
      if (await startBidPackage(result.projectId)) return;
      navigate({
        to: "/quote/$projectId",
        params: { projectId: String(result.projectId) },
      });
    } catch (err) {
      console.error(err);

      /**
       * Somebody changed the quote while this form was open.
       *
       * Refusing the save is the whole point — applying it would revert their
       * change, which is the bug this work exists to fix. But the estimator
       * has typed a formful of work and must not lose it, so it goes into a
       * draft FIRST and the banner says so before offering Reload.
       */
      if (isSheetConflict(err)) {
        let draftSaved = false;
        try {
          await persistDraft({ silent: true, force: true });
          draftSaved = true;
        } catch (draftErr) {
          console.error(
            "[new-quote] could not park the form as a draft",
            draftErr,
          );
        }
        setSheetConflict({
          message: sheetConflictMessage(err),
          draftSaved,
        });
        setSubmitting(false);
        return;
      }

      // The real reason. "Please try again" was wrong for the likeliest
      // failure — not being allowed to edit — where trying again never helps.
      toast.error(
        editingProject
          ? "Couldn't rebuild the quote"
          : "Couldn't create the project",
        {
          description: err instanceof Error ? err.message : "Please try again.",
          duration: 8000,
        },
      );
      setSubmitting(false);
    }
  };

  return (
    <div
      className={cn(
        "px-4 py-6 space-y-6",
        // The chat is a fixed right-hand panel, exactly as on the quote, so
        // the content column gives up the same width rather than sliding
        // underneath it.
        chatOpen ? cn(LUMEN_RAIL_OFFSET, "max-w-none") : "mx-auto max-w-6xl",
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={goBack}
            aria-label={editingProject ? "Back to quote" : "Back to Projects"}
          >
            <IconArrowLeft className="size-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                {editingProject ? "Edit Project" : "New Project"}
              </h1>
              {editingProject && projectMeta && (
                <Badge variant="secondary" className="gap-1 font-mono">
                  {projectMeta.quoteNumber}
                </Badge>
              )}
              {!editingProject && draftId !== null && (
                <Badge variant="secondary" className="gap-1">
                  <IconFileDescription className="size-3" />
                  Draft
                </Badge>
              )}
              {!editingProject && draftOwnerName && (
                <Badge variant="outline" className="gap-1">
                  Started by {draftOwnerName}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {hydrating
                ? editingProject
                  ? "Opening this project's form…"
                  : "Opening your saved draft…"
                : editingProject
                  ? "Change anything below, then save to rebuild this quote from the updated numbers."
                  : "Enter the project details and price out the job below. Your work is saved as a draft automatically."}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {!editingProject && (
            <>
              <div className="hidden text-right text-xs text-muted-foreground sm:block">
                {savingDraft ? (
                  <span className="flex items-center gap-1.5">
                    <IconLoader2 className="size-3 animate-spin" />
                    Saving draft…
                  </span>
                ) : saveError ? (
                  // Checked BEFORE `lastSavedAt`: after a failure the last
                  // success is stale and "Draft saved 2 min ago" is a lie.
                  <span className="flex items-center gap-1.5 font-medium text-destructive">
                    <IconAlertTriangle className="size-3" />
                    Not saved
                  </span>
                ) : lastSavedAt ? (
                  <span className="flex items-center gap-1.5">
                    <IconCheck className="size-3 text-emerald-600" />
                    Draft saved {fmtSavedAgo(lastSavedAt)}
                  </span>
                ) : hasContent ? (
                  <span>Not saved yet</span>
                ) : null}
              </div>
              <Button
                variant="outline"
                onClick={() => void persistDraft()}
                disabled={savingDraft || submitting || hydrating || !hasContent}
                className="gap-1.5"
                title={
                  hasContent
                    ? "Save this form and finish it later"
                    : "Fill in something first"
                }
              >
                {savingDraft ? (
                  <IconLoader2 className="size-4 animate-spin" />
                ) : (
                  <IconDeviceFloppy className="size-4" />
                )}
                Save Draft
              </Button>
            </>
          )}
          <span
            title={
              projectIdParam
                ? "Read drawing PDFs into a reviewable estimate"
                : "Create the project first — drawing takeoff is attached to a project"
            }
          >
            <Button
              variant="outline"
              className="gap-1.5"
              disabled={!projectIdParam || submitting}
              onClick={() =>
                projectIdParam &&
                navigate({
                  to: "/takeoff/$projectId",
                  params: { projectId: String(projectIdParam) },
                  search: { run: undefined, setup: undefined },
                })
              }
            >
              <IconRulerMeasure className="size-4" />
              Drawing history
            </Button>
          </span>
          {editingProject && (
            <Button variant="outline" onClick={goBack} disabled={submitting}>
              Cancel
            </Button>
          )}
          <Button
            onClick={requestSubmit}
            disabled={submitting || hydrating || projectLoadFailed}
            className="gap-1.5"
          >
            {submitting ? (
              <IconLoader2 className="size-4 animate-spin" />
            ) : (
              <IconBolt className="size-4" />
            )}
            {editingProject ? "Save & Rebuild Quote" : "Create Project"}
          </Button>
        </div>
      </div>

      {/* A failed auto-save is otherwise invisible: the status line just stops
          updating, so the form goes on looking saved while the work isn't. */}
      {saveError && (
        <div className="flex flex-wrap items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-destructive">
              This form hasn't been saved
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              The last attempt failed, so anything typed since then only exists
              in this tab. Don't close it until this clears.
            </p>
            <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
              {saveError}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={savingDraft}
            onClick={() => void persistDraft()}
          >
            {savingDraft ? (
              <IconLoader2 className="size-4 animate-spin" />
            ) : (
              <IconDeviceFloppy className="size-4" />
            )}
            Try saving again
          </Button>
        </div>
      )}

      {draftLoadFailed && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          {lumenParam === "1"
            ? "The draft Lumen prepared couldn't be opened — it may have been deleted, already turned into a project, or you may not have access. Nothing was replaced; go back to Lumen and try again, or start a new form below."
            : "That draft couldn't be found — it may have been deleted or already turned into a project. You can start a new one below."}
        </div>
      )}

      {/* Missing details are asked for only when Create Project is clicked. */}
      <Dialog
        open={customTaxFor !== null}
        onOpenChange={(open) => !open && setCustomTaxFor(null)}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Custom sales tax rate</DialogTitle>
            <DialogDescription>
              {customTaxFor && taxTargetCount(customTaxFor) > 1
                ? `Applies to the ${taxTargetCount(customTaxFor)} selected rows.`
                : "Applies to this row only."}{" "}
              Enter a percentage, e.g. 5 or 8.25. 0 means an explicit 0%.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!customTaxFor || !customTaxCheck.ok) return;
              setRowsTax(customTaxFor, {
                taxChoice: "custom",
                taxRatePct: String(customTaxCheck.value),
              });
              setCustomTaxFor(null);
            }}
            className="space-y-2"
          >
            <Label htmlFor="customTaxRate">Rate %</Label>
            <Input
              id="customTaxRate"
              autoFocus
              inputMode="decimal"
              value={customTaxValue}
              onChange={(e) => setCustomTaxValue(e.target.value)}
              aria-invalid={
                customTaxValue !== "" && !customTaxCheck.ok ? true : undefined
              }
              placeholder="8.25"
            />
            {customTaxValue !== "" && !customTaxCheck.ok && (
              <p className="text-xs text-destructive">{customTaxCheck.error}</p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCustomTaxFor(null)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!customTaxCheck.ok}>
                Apply
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={convertTaxOpen} onOpenChange={setConvertTaxOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Switch to item-level sales tax?</DialogTitle>
            <DialogDescription>
              Each costing row gets its own tax choice. This changes how tax is
              calculated, so the total can change.
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            <li>
              Every row starts on <strong>Use project default</strong> (
              {formatTaxPct(defaultTaxPct(salesTaxPct))}). You can then set a
              custom rate or No tax per row.
            </li>
            <li>
              Only each row&apos;s <strong>material selling amount</strong>{" "}
              (material cost with markup) is taxed. Labor, misc and recycling
              are no longer taxed.
            </li>
            <li>Budgets and extra items are taxed at the default rate.</li>
            <li>
              Tax is worked out <strong>before</strong> incentives and the
              bonus; they come off afterwards. Today tax is charged after
              incentives.
            </li>
          </ul>
          <div className="grid grid-cols-2 gap-3 rounded-md bg-muted/50 p-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">
                Sales tax now (sheet estimate)
              </p>
              <p className="font-semibold tabular-nums">
                {fmtCurrency(legacyEstimatedTax.tax)}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                Sales tax after switching
              </p>
              <p className="font-semibold tabular-nums">
                {fmtCurrency(convertPreviewTax)}
              </p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Nothing is saved until you{" "}
            {editingProject ? "save the project" : "create the project"}. You
            can't switch back to one project-wide rate afterwards.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConvertTaxOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setTaxMode("item");
                setConvertTaxOpen(false);
                toast.success("Switched to item-level sales tax.");
              }}
            >
              Switch to item-level tax
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Some details are still missing</DialogTitle>
            <DialogDescription>
              Fill them in here, or create the project now and finish them later
              — the quote can't be sent until they're resolved.
            </DialogDescription>
          </DialogHeader>
          {draftState?.exists && draftTarget && (
            <DraftNeedsDetails
              state={draftState}
              onAskLumen={() => {
                setDetailsOpen(false);
                setChatOpen(true);
              }}
              controller={{
                canEdit: true,
                answer: async (issue, value) => {
                  const m = await matchDraftIssueValue({
                    data: {
                      draftId: draftTarget.draftId,
                      issueId: issue.id,
                      value,
                      sheet: liveSheetRef,
                    },
                  });
                  if (m.handled) await applyLumenMatch(m);
                },
              }}
            />
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setDetailsOpen(false)}>
              Keep editing
            </Button>
            <Button
              disabled={submitting}
              onClick={() => {
                setDetailsOpen(false);
                void handleSubmit();
              }}
            >
              {draftState?.readiness.ready
                ? "Create Project"
                : "Create project anyway"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {projectLoadFailed && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          This project's form couldn't be opened. Go back to the quote and try
          again — nothing has been changed.
        </div>
      )}

      {editingProject && projectMeta && (
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
          <p>
            You're editing the form behind{" "}
            <span className="font-medium">{projectMeta.projectName}</span>.
            Saving replaces this quote's fixture and equipment lines with what's
            below and recalculates the totals. The current version is kept in
            the quote's version history.
          </p>
          {projectMeta.reconstructed && (
            <p className="mt-2 text-muted-foreground">
              This project was created before the form was saved with it, so the
              values below were rebuilt from the quote itself. Check them over —
              anything the quote doesn't store (such as a custom column's
              formula) may need re-entering.
            </p>
          )}
          {projectMeta.quoteSent && (
            <p className="mt-2 text-amber-700">
              This quote has already been sent to the customer. Rebuilding it
              will change what they were quoted.
            </p>
          )}
          {projectMeta.reconciledAt && (
            <p className="mt-2 text-muted-foreground">
              Updated to match changes made on the quote. This project was
              edited on the quote before the two were kept in step, so the lines
              below now show what the quote says.
            </p>
          )}
        </div>
      )}

      {/*
        A save refused because the quote moved while this form was open.
        Applying it would have reverted whoever made that change — the exact
        thing this form used to do silently. Nothing typed here is lost: it is
        parked as a draft before this appears.
      */}
      {sheetConflict && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-500/5 p-4 text-sm">
          <p className="font-medium text-amber-900 dark:text-amber-200">
            This form wasn't saved
          </p>
          <p className="mt-1">{sheetConflict.message}</p>
          <p className="mt-2 text-muted-foreground">
            {sheetConflict.draftSaved
              ? "What you typed has been kept as a draft, so nothing is lost. Reload to pick up their change, then re-apply your edits."
              : "Copy anything you need before reloading — this form could not be saved as a draft."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => window.location.reload()}
            >
              Reload the form
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setSheetConflict(null)}
            >
              Keep editing
            </Button>
          </div>
        </div>
      )}

      {/* ── Top section: Project details ─────────────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <div className="flex size-8 items-center justify-center rounded-md bg-primary/10 text-primary">
              <IconBriefcase className="size-4" />
            </div>
            <div>
              <CardTitle>Project Details</CardTitle>
              <CardDescription>
                Project-level questions and inputs that apply to the overall
                job. Fields marked <RequiredMark /> are required.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-4">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide">
              <IconBriefcase className="size-3.5" />
              Basic information
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="customer">
                  Customer Name <RequiredMark />
                </Label>
                <Input
                  id="customer"
                  value={customer}
                  onChange={(e) => setCustomer(e.target.value)}
                  placeholder="Acme Corporation"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="projectName">Project Name</Label>
                <Input
                  id="projectName"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="Defaults to customer name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="estimator">Estimator</Label>
                <Input
                  id="estimator"
                  value={estimatorName}
                  onChange={(e) => setEstimatorName(e.target.value)}
                  placeholder="Your name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="estimatorEmail">Estimator email</Label>
                <Input
                  id="estimatorEmail"
                  type="email"
                  value={estimatorEmail}
                  onChange={(e) => setEstimatorEmail(e.target.value)}
                  placeholder="you@company.com"
                />
                <p className="text-xs text-muted-foreground">
                  Printed in the quote letterhead as the contact for this
                  estimate.
                </p>
              </div>
            </div>
          </div>

          <Separator />

          <div className="space-y-4">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide">
              <IconMapPin className="size-3.5" />
              Jobsite location
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5 lg:col-span-2">
                <Label htmlFor="address">
                  Street Address <RequiredMark />
                </Label>
                <Input
                  id="address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="123 Main St"
                />
              </div>
              <div className="space-y-1.5 lg:col-span-2">
                <Label htmlFor="buildingUnit">Building / Unit</Label>
                <Input
                  id="buildingUnit"
                  value={buildingUnit}
                  onChange={(e) => setBuildingUnit(e.target.value)}
                  placeholder="Building C, Suite 400"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="city">
                  City <RequiredMark />
                </Label>
                <Input
                  id="city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="Chicago"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="state">
                  State <RequiredMark />
                </Label>
                <Input
                  id="state"
                  value={state}
                  onChange={(e) => setState(e.target.value.toUpperCase())}
                  maxLength={2}
                  placeholder="IL"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="postalCode">ZIP Code</Label>
                <Input
                  id="postalCode"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  placeholder="60611"
                  inputMode="numeric"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="country">Country</Label>
                <Input
                  id="country"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  placeholder="United States"
                />
              </div>
            </div>
          </div>

          <Separator />

          {/* The five details the quote's Project Information block prints.
              They were printed on every quote and typed nowhere — the only
              way in was to finish the project and edit the finished quote. */}
          <div className="space-y-4">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide">
              <IconUser className="size-3.5" />
              Customer details
              <span className="ml-1 normal-case tracking-normal text-[11px] font-normal text-muted-foreground/80">
                printed on the quote — all optional
              </span>
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <LabelWithHint
                  htmlFor="contactPerson"
                  hint={FIELD_HELP.contactPerson}
                  hintLabel="Contact"
                >
                  Contact
                </LabelWithHint>
                <Input
                  id="contactPerson"
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="Dana Reyes"
                />
              </div>
              <div className="space-y-1.5">
                <LabelWithHint
                  htmlFor="contactEmail"
                  hint={FIELD_HELP.contactEmail}
                  hintLabel="Contact email"
                >
                  Contact email
                </LabelWithHint>
                <Input
                  id="contactEmail"
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="dana@example.com"
                />
              </div>
              <div className="space-y-1.5">
                <LabelWithHint
                  htmlFor="buildingType"
                  hint={FIELD_HELP.buildingType}
                  hintLabel="Building type"
                >
                  Building type
                </LabelWithHint>
                <Input
                  id="buildingType"
                  value={buildingType}
                  onChange={(e) => setBuildingType(e.target.value)}
                  placeholder="Office"
                />
              </div>
              <div className="space-y-1.5">
                <LabelWithHint
                  htmlFor="utilityCompany"
                  hint={FIELD_HELP.utilityCompany}
                  hintLabel="Utility"
                >
                  Utility
                </LabelWithHint>
                <Input
                  id="utilityCompany"
                  value={utilityCompany}
                  onChange={(e) => setUtilityCompany(e.target.value)}
                  placeholder="ComEd"
                />
              </div>
              <div className="space-y-1.5 lg:col-span-2">
                <LabelWithHint
                  htmlFor="scope"
                  hint={FIELD_HELP.scopeLine}
                  hintLabel="Scope"
                >
                  Scope
                </LabelWithHint>
                <Input
                  id="scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  placeholder="Interior LED retrofit — all floors"
                />
              </div>
            </div>
          </div>

          <Separator />

          <div className="space-y-4">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground uppercase tracking-wide">
              <IconReceipt2 className="size-3.5" />
              Pricing setup
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <LabelWithHint
                  htmlFor="laborRate"
                  hint={FIELD_HELP.internalLaborRate}
                  hintLabel="Internal Labor Rate"
                >
                  Internal Labor Rate ($/hr) <RequiredMark />
                </LabelWithHint>
                <Input
                  id="laborRate"
                  type="number"
                  min={0}
                  step="0.01"
                  value={internalLaborRate}
                  onChange={(e) => {
                    setInternalLaborRate(Number(e.target.value) || 0);
                    setLaborRateRaw(null);
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  Example: $100.00/hr — used to price labor minutes per fixture.
                </p>
              </div>

              {/*
                Sales tax — optional, and blank by default.

                Beside the labour rate because it is a pricing INPUT, not a
                figure: the totals strip at the foot of the page shows what it
                works out to. Entered as a percentage, so 10.5 is 10.5%.
              */}
              <div className="space-y-1.5">
                <LabelWithHint
                  htmlFor="salesTaxPct"
                  hint={FIELD_HELP.salesTaxPct}
                  hintLabel="Default sales tax %"
                >
                  Default sales tax %
                </LabelWithHint>
                <Input
                  id="salesTaxPct"
                  type="number"
                  min={0}
                  max={100}
                  step="0.001"
                  inputMode="decimal"
                  placeholder="None"
                  value={salesTaxPct}
                  onChange={(e) => setSalesTaxPct(e.target.value)}
                  aria-invalid={salesTaxProblem ? true : undefined}
                  aria-describedby="salesTaxPct-help"
                />
                <p
                  id="salesTaxPct-help"
                  className={cn(
                    "text-xs",
                    salesTaxProblem
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                >
                  {salesTaxProblem ??
                    (taxMode === "item"
                      ? "Used by rows set to Use project default, and by budgets and extra items. 10.5 means 10.5%; blank means 0%."
                      : "Leave blank for no sales tax. Charged on the investment after incentives — 10.5 means 10.5%.")}
                </p>
                {taxMode === "project" && (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">
                    <span>
                      This {editingProject ? "project" : "draft"} uses one
                      project-wide tax rate.
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7"
                      onClick={() => setConvertTaxOpen(true)}
                    >
                      Switch to item-level tax
                    </Button>
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <LabelWithHint
                hint={FIELD_HELP.materialMode}
                hintLabel="Material Supply / Labor Only / Mix"
              >
                Material Supply / Labor Only / Mix <RequiredMark />
              </LabelWithHint>
              <RadioGroup
                value={materialMode}
                onValueChange={(v) => setMaterialMode(v as MaterialMode)}
                className="grid grid-cols-1 sm:grid-cols-3 gap-3"
              >
                {(Object.keys(MATERIAL_MODE_LABEL) as MaterialMode[]).map(
                  (m) => (
                    <Label
                      key={m}
                      htmlFor={`material-mode-${m}`}
                      className={cn(
                        "flex cursor-pointer items-start gap-2.5 rounded-md border p-3 transition-colors",
                        materialMode === m
                          ? "border-primary/50 bg-primary/5"
                          : "bg-card hover:bg-muted/40",
                      )}
                    >
                      <RadioGroupItem
                        id={`material-mode-${m}`}
                        value={m}
                        className="mt-0.5"
                      />
                      <span className="space-y-0.5">
                        <span className="block text-sm font-medium">
                          {MATERIAL_MODE_LABEL[m]}
                        </span>
                        <span className="block text-xs font-normal text-muted-foreground">
                          {MATERIAL_MODE_HINT[m]}
                        </span>
                      </span>
                    </Label>
                  ),
                )}
              </RadioGroup>
            </div>
          </div>

          {/* Incentives */}
          <div
            className={cn(
              "rounded-lg border p-4 space-y-4 transition-colors",
              incentivesEnabled
                ? "border-primary/40 bg-primary/5"
                : "bg-muted/20",
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-md",
                    incentivesEnabled
                      ? "bg-primary/15 text-primary"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  <IconGift className="size-4" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="incentives" className="text-sm font-medium">
                      Incentives?
                    </Label>
                    <InfoHint
                      text={FIELD_HELP.incentivesEnabled}
                      label="Incentives"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Turn on if this job qualifies for a utility rebate or other
                    incentive program.
                  </p>
                </div>
              </div>
              <Switch
                id="incentives"
                checked={incentivesEnabled}
                onCheckedChange={setIncentivesEnabled}
              />
            </div>
            {incentivesEnabled && (
              /*
               * Both inputs are editable, and both are RECORDED BUT NOT
               * PRICED.
               *
               * `incentiveAmount` and `incentiveProgramName` are sheet
               * fields (`SHEET_FIELDS`), so what is typed here persists to
               * `projects`, survives a rebuild, travels with a copy and is
               * offered to Lumen — but `incentiveAmount` appears zero times
               * in `@/lib/pricing` and neither is printed on the quote. A
               * whole-job incentive could reasonably stand in for the
               * per-watt rebate, replace it, or cap it, and those are three
               * different quotes; guessing would change what a customer is
               * charged on no authority at all. So the note below says
               * exactly that rather than letting anyone assume the total
               * moved.
               *
               * What to do when the rule is decided: implement it in
               * `computeQuote` (never in a renderer) and report which rule
               * fired, so the incentive row's caption can state it; the
               * programme name should reach the row through `summaryLabel`
               * rather than replacing the hardcoded label.
               */
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-primary/20 pt-4">
                <div className="space-y-1.5">
                  <LabelWithHint
                    htmlFor="incentiveAmount"
                    hint={FIELD_HELP.incentiveAmount}
                  >
                    Incentive Amount ($)
                  </LabelWithHint>
                  <Input
                    id="incentiveAmount"
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder="0.00"
                    value={incentiveAmount || ""}
                    onChange={(e) =>
                      setIncentiveAmount(Number(e.target.value) || 0)
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <LabelWithHint
                    htmlFor="incentiveProgram"
                    hint={FIELD_HELP.incentiveProgramName}
                  >
                    Incentive Program Name
                  </LabelWithHint>
                  <Input
                    id="incentiveProgram"
                    value={incentiveProgramName}
                    onChange={(e) => setIncentiveProgramName(e.target.value)}
                    placeholder="e.g. ComEd DI&T Custom"
                  />
                </div>
                <div className="sm:col-span-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-1">
                  <p className="font-medium">
                    Recorded with the project — but not deducted from the total
                    yet.
                  </p>
                  <p>
                    Both are saved, kept when you copy the project, and Lumen
                    can read them. Nothing prices a whole-job rebate yet: we
                    need to know whether it should stand in for the per-watt
                    rebate, replace it, or cap it — each gives a different
                    quote. To credit a rebate on the quote today, set the{" "}
                    <strong>$/watt rate</strong> below or use the{" "}
                    <strong>Incentive/fixture</strong> column in the grid.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/*
            Energy & incentive rates for THIS job.

            Rates are a property of the site and its utility, not of the
            company: a different tariff, different operating hours, a
            different incentive programme. Until now the only place to change
            one was Settings, which changes every quote in the workspace.

            Each field is blank by default and shows the workspace value as
            its placeholder, so leaving it alone visibly means "use that".
          */}
          <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
            <div className="flex items-center gap-1.5">
              <IconBolt className="size-4 text-muted-foreground" />
              <p className="text-sm font-medium">
                Energy &amp; incentive rates
              </p>
              <InfoHint
                text={FIELD_HELP.projectRates}
                label="Energy and incentive rates"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Leave a field blank to use the workspace default. Set one here
              when this site's utility, tariff or operating hours differ — it
              changes this project only.
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <ProjectRateField
                id="energyRatePerKwh"
                label="Energy rate"
                hint={FIELD_HELP.energyRatePerKwh}
                prefix="$"
                suffix="/kWh"
                step="0.001"
                value={energyRatePerKwh}
                onChange={setEnergyRatePerKwh}
                workspaceValue={
                  workspaceRates
                    ? Number(workspaceRates.energyRatePerKwh).toFixed(3)
                    : null
                }
              />
              <ProjectRateField
                id="annualOperatingHours"
                label="Operating hours"
                hint={FIELD_HELP.annualOperatingHours}
                suffix="h/yr"
                step="1"
                value={annualOperatingHours}
                onChange={setAnnualOperatingHours}
                workspaceValue={
                  workspaceRates
                    ? String(workspaceRates.annualOperatingHours)
                    : null
                }
              />
              <ProjectRateField
                id="incentivePerWatt"
                label="Incentive rate"
                hint={FIELD_HELP.incentivePerWatt}
                prefix="$"
                suffix="/W"
                step="0.01"
                value={incentivePerWatt}
                onChange={setIncentivePerWatt}
                workspaceValue={
                  workspaceRates
                    ? Number(workspaceRates.incentivePerWatt).toFixed(2)
                    : null
                }
              />
            </div>
          </div>

          {/* Budgets */}
          <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <IconReceipt2 className="size-4 text-muted-foreground" />
              Overall budgets
              <InfoHint text={FIELD_HELP.budgets} label="Overall budgets" />
            </p>
            {/*
              Stated on the panel rather than only in the tooltip above: these
              are charges, and every one of them reaches the customer. It is
              the fact somebody needs before typing a figure, not after.
            */}
            <p className="text-xs text-muted-foreground">
              Every bucket below — and every additional item — is added to the
              customer's total as its own line on the quote.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <BudgetField
                label="Equipment Budget"
                hint={FIELD_HELP.equipmentBudget}
                icon={IconTool}
                amount={equipmentBudget}
                onAmount={setEquipmentBudget}
                notes={equipmentBudgetNotes}
                onNotes={setEquipmentBudgetNotes}
              />
              <BudgetField
                label="Dumpster Budget"
                hint={FIELD_HELP.dumpsterBudget}
                icon={IconTrashX}
                amount={dumpsterBudget}
                onAmount={setDumpsterBudget}
                notes={dumpsterBudgetNotes}
                onNotes={setDumpsterBudgetNotes}
              />
              <BudgetField
                label="Sample Budget"
                hint={FIELD_HELP.sampleBudget}
                icon={IconPackage}
                amount={sampleBudget}
                onAmount={setSampleBudget}
                notes={sampleBudgetNotes}
                onNotes={setSampleBudgetNotes}
              />
              <BudgetField
                label="Misc. Costs"
                hint={FIELD_HELP.miscCostsBudget}
                icon={IconReceipt2}
                amount={miscCostsBudget}
                onAmount={setMiscCostsBudget}
                notes={miscCostsNotes}
                onNotes={setMiscCostsNotes}
              />
            </div>

            {/* Additional items */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  Additional overall items
                  <InfoHint
                    text={FIELD_HELP.additionalItems}
                    label="Additional overall items"
                  />
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={addAdditionalItem}
                >
                  <IconPlus className="size-3.5" />
                  Add Item
                </Button>
              </div>
              {additionalItems.length > 0 ? (
                <div className="space-y-2">
                  {additionalItems.map((item) => (
                    <div
                      key={item.id}
                      className="grid grid-cols-1 sm:grid-cols-[2fr_1fr_2fr_auto] gap-2 items-start rounded-md border bg-card p-2"
                    >
                      <Input
                        placeholder="Item label"
                        value={item.label}
                        onChange={(e) =>
                          updateAdditionalItem(item.id, "label", e.target.value)
                        }
                      />
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        placeholder="Amount"
                        value={item.amount || ""}
                        onChange={(e) =>
                          updateAdditionalItem(
                            item.id,
                            "amount",
                            Number(e.target.value) || 0,
                          )
                        }
                      />
                      <Textarea
                        placeholder="Notes (optional)"
                        value={item.notes}
                        onChange={(e) =>
                          updateAdditionalItem(item.id, "notes", e.target.value)
                        }
                        className="min-h-[36px] py-2 text-sm"
                        rows={1}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => removeAdditionalItem(item.id)}
                        aria-label="Remove item"
                      >
                        <IconTrash className="size-4 text-muted-foreground hover:text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground italic">
                  No additional items yet.
                </p>
              )}
            </div>
          </div>

          {/* File upload — any number of files */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Label className="flex items-center gap-1.5">
                  <IconCloudUpload className="size-3.5 text-muted-foreground" />
                  File Upload
                </Label>
                <InfoHint text={FIELD_HELP.fileUpload} label="File Upload" />
              </div>
              {totalFileCount > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {totalFileCount} file{totalFileCount > 1 ? "s" : ""} ·{" "}
                    {fmtBytes(totalFileBytes)}
                  </span>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      setSelectedFiles([]);
                      setAttachmentErrors({});
                      /**
                       * Route every saved file through the same removal as the
                       * ✕. Blanking the list outright skipped that entirely —
                       * a project's documents were never queued for deletion,
                       * and a draft's stored copies were orphaned in storage.
                       * Back to front, so each index is still valid.
                       */
                      for (let i = savedAttachments.length - 1; i >= 0; i--) {
                        removeSavedAttachmentAt(i);
                      }
                    }}
                  >
                    Clear all
                  </button>
                </div>
              )}
            </div>
            {caps?.s3Enabled === false && (
              <p className="text-xs text-muted-foreground">
                File metadata will be saved; storage isn't configured for
                content.
              </p>
            )}
            <section
              className={cn(
                "rounded-lg border-2 border-dashed transition-colors",
                dragging
                  ? "border-primary bg-primary/5"
                  : totalFileCount > 0
                    ? "border-primary/50 bg-primary/5"
                    : "border-border bg-muted/20 hover:bg-muted/40",
              )}
              aria-label="Drop files here to attach them"
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                handleFilesPick(e.dataTransfer.files);
              }}
            >
              <label
                htmlFor="new-project-file"
                className="flex items-center gap-3 cursor-pointer px-4 py-4"
              >
                <IconCloudUpload className="size-5 text-muted-foreground shrink-0" />
                <span className="text-sm text-muted-foreground">
                  {totalFileCount > 0
                    ? "Drop more files or click to add (optional)"
                    : "Drop files or click to browse (optional)"}
                </span>
              </label>
              {totalFileCount > 0 && (
                <ul className="space-y-1 border-t border-dashed px-3 py-2">
                  {/* Files already stored with the draft. Shown first, with a
                   * "Saved" marker, so it's obvious they survived the reload. */}
                  {savedAttachments.map((f, i) => (
                    <li
                      key={`saved-${f.s3Key ?? `${f.filename}-${f.size}`}`}
                      className="flex items-center gap-2 rounded-md bg-background/70 px-2 py-1.5 text-sm min-w-0"
                    >
                      {fileIcon(f.filename)}
                      <span className="font-medium truncate">{f.filename}</span>
                      <span className="text-muted-foreground shrink-0">
                        ({fmtBytes(f.size)})
                      </span>
                      <Badge
                        variant="secondary"
                        className="shrink-0 gap-1 px-1.5 py-0 text-[10px]"
                      >
                        <IconCheck className="size-2.5" />
                        Saved
                      </Badge>
                      {/* Preview/Download reach these by storage key: a
                       * document attached to an unfinished form has no `files`
                       * row to address it by. */}
                      <div className="ml-auto flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 px-1.5 text-[11px]"
                          disabled={!f.s3Key}
                          title={
                            f.s3Key
                              ? `Preview ${f.filename}`
                              : "File content wasn't stored"
                          }
                          onClick={() =>
                            setPreviewFile({
                              s3Key: f.s3Key as string,
                              filename: f.filename,
                            })
                          }
                        >
                          <IconEye className="size-3.5" />
                          Preview
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 px-1.5 text-[11px]"
                          disabled={!f.s3Key || downloadingKey === f.s3Key}
                          title={
                            f.s3Key
                              ? `Download ${f.filename}`
                              : "File content wasn't stored"
                          }
                          onClick={() =>
                            void handleAttachmentDownload(f.s3Key as string)
                          }
                        >
                          {downloadingKey === f.s3Key ? (
                            <IconLoader2 className="size-3.5 animate-spin" />
                          ) : (
                            <IconDownload className="size-3.5" />
                          )}
                          Download
                        </Button>
                        <button
                          type="button"
                          className="ml-1"
                          onClick={() =>
                            setRemoveAttachment({
                              index: i,
                              filename: f.filename,
                              onProject: Boolean(f.fileId),
                            })
                          }
                          aria-label={`Remove ${f.filename}`}
                        >
                          <IconX className="size-4 text-muted-foreground hover:text-destructive" />
                        </button>
                      </div>
                    </li>
                  ))}
                  {selectedFiles.map((f, i) => {
                    /**
                     * This row used to read "Saving…" unconditionally, which
                     * was a lie in two common cases: a save that failed, and
                     * edit mode, where nothing was uploading at all. It now
                     * reflects what is actually happening to this file.
                     */
                    const key = fileKeyOf(f);
                    const failure = attachmentErrors[key];
                    const busy = uploadingKeys.includes(key) || savingDraft;
                    return (
                      <li
                        key={`${f.name}-${f.size}-${f.lastModified}`}
                        className="flex items-center gap-2 rounded-md bg-background/70 px-2 py-1.5 text-sm min-w-0"
                      >
                        {fileIcon(f.name)}
                        <span className="font-medium truncate">{f.name}</span>
                        <span className="text-muted-foreground shrink-0">
                          ({fmtBytes(f.size)})
                        </span>
                        {failure ? (
                          <span className="ml-auto flex shrink-0 items-center gap-1.5">
                            <span
                              className="text-[11px] font-medium text-destructive"
                              title={failure}
                            >
                              Couldn't save
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 gap-1 px-1.5 text-[11px]"
                              disabled={busy}
                              onClick={() => retryPendingFile(f)}
                            >
                              {busy ? (
                                <IconLoader2 className="size-3 animate-spin" />
                              ) : (
                                <IconRefresh className="size-3" />
                              )}
                              Retry
                            </Button>
                          </span>
                        ) : (
                          <span
                            className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
                            title="Stored automatically a moment after you attach it — then it can be previewed and analysed."
                          >
                            <IconLoader2 className="size-3 animate-spin" />
                            Saving…
                          </span>
                        )}
                        <button
                          type="button"
                          className="shrink-0"
                          onClick={() => removeFileAt(i)}
                          aria-label={`Remove ${f.name}`}
                        >
                          <IconX className="size-4 text-muted-foreground hover:text-destructive" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <input
                ref={fileInputRef}
                id="new-project-file"
                type="file"
                multiple
                className="hidden"
                accept=".pdf,.xlsx,.xls,.csv,.png,.jpg,.jpeg,.docx,.txt"
                onChange={(e) => handleFilesPick(e.target.files)}
              />
            </section>

            {/* Let the assistant read whatever was attached and propose the
             * costing lines, instead of every document being re-typed by hand.
             * Nothing is written to the sheet until the estimator accepts it. */}
            {totalFileCount > 0 && canAnalyseOnDemand && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setScanOpen(true)}
                >
                  <IconCamera className="size-3.5" />
                  Draft costing sheet from these documents
                </Button>
                {/* The queued route: same reader, but it runs in the
                 * background so the form stays usable while it works. */}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    unqueuedAttachments.length === 0 ||
                    enqueueAnalysis.isPending
                  }
                  title={
                    unqueuedAttachments.length === 0
                      ? savedAttachments.length === 0
                        ? "Files are saved a moment after you attach them — then they can be analysed."
                        : "Every saved document is already queued or read."
                      : "Read these in the background while you carry on"
                  }
                  onClick={() =>
                    enqueueAnalysis.mutate(
                      unqueuedAttachments.map((a) => ({
                        s3Key: a.s3Key as string,
                        filename: a.filename,
                        fileId: a.fileId ?? null,
                      })),
                    )
                  }
                >
                  {enqueueAnalysis.isPending ? (
                    <IconLoader2 className="size-3.5 animate-spin" />
                  ) : (
                    <IconSparkles className="size-3.5" />
                  )}
                  Analyse in the background
                  {unqueuedAttachments.length > 1
                    ? ` (${unqueuedAttachments.length})`
                    : ""}
                </Button>
                <span className="text-xs text-muted-foreground">
                  Reviews before anything is added.
                </span>
              </div>
            )}

            {docAiEnabled && (analysisJobs.length > 0 || analysisLoading) && (
              <AnalysisQueuePanel
                jobs={analysisJobs}
                isLoading={analysisLoading}
                onReview={setReviewJob}
                className="pt-2"
              />
            )}
          </div>

          {/* General notes sit at the end of the card, directly below the file
           * upload, so any remark about the job (or the attached files) is
           * written last — after every other project detail is filled in. */}
          <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
            <Label htmlFor="note" className="flex items-center gap-1.5">
              <IconNotes className="size-3.5 text-muted-foreground" />
              General Notes
              <span className="text-xs font-normal text-muted-foreground">
                (internal — never shown to the customer)
              </span>
            </Label>
            <Textarea
              id="note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Anything the estimating team should know about this job…"
              className="min-h-[70px] bg-background"
            />
          </div>
        </CardContent>
      </Card>

      {/*
        What Lumen has proposed, and what it will do to the sheet below.

        Only HERE while the chat is closed. With the chat open the same banner
        is rendered inside it, pinned above the composer — a proposal made in
        the chat was being announced in the chat and then shown somewhere the
        estimator had to go and find, which on a long costing sheet meant it
        was simply missed. One banner, never two.
      */}
      {staged && stagedDiff && !chatOpen && (
        <StagedBanner
          summary={staged.summary}
          diff={stagedDiff}
          sheet={draftPayload}
          ops={staged.sheetOps}
          opIds={staged.opIds}
          onAccept={acceptStaged}
          onDiscard={discardStaged}
          onAcceptOne={acceptStagedOne}
          onDiscardOne={discardStagedOne}
          disabled={submitting}
        />
      )}

      {/* ── Bid package (optional) ───────────────────────────────────────── */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <IconFolderUp className="size-4" />
            </div>
            <div>
              <CardTitle>Bid package (optional)</CardTitle>
              <CardDescription>
                Add the whole bid folder or its .zip. When you{" "}
                {editingProject ? "save" : "create the project"}, the lighting
                fixtures are counted from the drawings and the Excel estimate is
                prepared.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <BidPackagePicker
            value={bidPackage}
            onChange={setBidPackage}
            disabled={submitting}
            showFiles={false}
          />
          {bidPackage && (
            <VisionOption
              id="bid-vision"
              checked={bidVision}
              onChange={setBidVision}
            />
          )}
          {bidPackage && !bidProgress && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/40 p-3">
              <p className="text-sm text-muted-foreground">
                {editingProject
                  ? "Read the drawings now. You'll follow progress on the lighting takeoff and download the Excel file there."
                  : "No other details are needed. The project name, owner and address are read from the drawings and filled in for you — you can check them afterwards."}
              </p>
              <Button
                type="button"
                disabled={submitting}
                onClick={() =>
                  editingProject && projectIdParam
                    ? void startBidPackage(projectIdParam)
                    : void handleSubmit({ fromPackage: true })
                }
              >
                <IconPlayerPlay className="size-4" />
                {editingProject
                  ? "Upload and read drawings"
                  : "Create project and read drawings"}
              </Button>
            </div>
          )}
          {bidProgress && <UploadProgress {...bidProgress} />}
        </CardContent>
      </Card>

      {/* ── Bottom section: pricing grid ─────────────────────────────────── */}
      <Card
        className={cn(
          "gap-0",
          sheetExpanded &&
            "fixed inset-0 z-50 m-0 flex flex-col rounded-none border-0 shadow-2xl",
          sheetExpanded && chatOpen && LUMEN_RAIL_RIGHT_INSET,
        )}
      >
        <CardHeader className="flex flex-row items-start justify-between gap-3 pb-4">
          <div className="flex items-center gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <IconTable className="size-4" />
            </div>
            <div>
              <CardTitle>Job Costing</CardTitle>
              {sheetExpanded ? (
                // The totals card is behind the overlay in full screen, so keep
                // the running numbers visible right here instead.
                <CardDescription className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1">
                    Fixture Qty
                    <InfoHint
                      text={FIELD_HELP.fixtureQty}
                      label="Fixture Qty"
                    />
                    <span className="font-medium text-foreground">
                      {fixtureCount}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    Total labour
                    <InfoHint
                      text={FIELD_HELP.totalLabour}
                      label="Total labour"
                    />
                    <span className="font-medium text-foreground">
                      {formatLabourMinutes(labourMinutes)}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    Grid Subtotal
                    <InfoHint
                      text={FIELD_HELP.gridSubtotal}
                      label="Grid Subtotal"
                    />
                    <span className="font-medium text-foreground">
                      {fmtCurrency(gridSubtotal)}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    Estimated Total
                    <InfoHint
                      text={FIELD_HELP.estimatedTotal}
                      label="Estimated Total"
                    />
                    <span className="font-medium text-primary">
                      {fmtCurrency(estimatedTotal)}
                    </span>
                  </span>
                  <span className="text-xs">Press Esc to exit full screen</span>
                </CardDescription>
              ) : (
                <CardDescription>
                  Works like a spreadsheet.{" "}
                  <strong className="font-medium text-foreground">
                    Copy a block of cells in Excel and paste it straight in
                  </strong>{" "}
                  — rows are created as needed. Tab and Enter move cell to cell
                  and start a new row at the end, Ctrl+D copies the cell above,
                  Delete empties a cell and Ctrl+Z undoes. Hover a heading for
                  the ⓘ and its gear, or drag its edge to resize.
                </CardDescription>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {/* Undo/redo. Visible controls as well as the shortcuts, because a
             * paste is the one action here big enough that people want to see
             * that it can be taken back before they try it. */}
            <div className="flex items-center rounded-md border">
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-r-none"
                onClick={() => undo()}
                disabled={!canUndo}
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
              >
                <IconArrowBackUp className="size-4" />
              </Button>
              <Separator orientation="vertical" className="h-5" />
              <Button
                variant="ghost"
                size="icon"
                className="size-8 rounded-l-none"
                onClick={() => redo()}
                disabled={!canRedo}
                aria-label="Redo"
                title="Redo (Ctrl+Shift+Z)"
              >
                <IconArrowForwardUp className="size-4" />
              </Button>
            </div>
            {canAnalyseOnDemand && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setScanOpen(true)}
                title="Read a photo of hand-written notes, a PDF or a spreadsheet into this sheet"
              >
                <IconCamera className="size-3.5" />
                Scan
              </Button>
            )}
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              onClick={() => setSheetExpanded((v) => !v)}
              aria-label={
                sheetExpanded
                  ? "Exit full screen"
                  : "Expand sheet to full screen"
              }
              title={
                sheetExpanded ? "Exit full screen (Esc)" : "Full screen editing"
              }
            >
              {sheetExpanded ? (
                <IconMinimize className="size-4" />
              ) : (
                <IconMaximize className="size-4" />
              )}
            </Button>
          </div>
        </CardHeader>
        <Separator />
        <CardContent
          className={cn("p-0", sheetExpanded && "min-h-0 flex-1 overflow-auto")}
        >
          <EstimateSheet
            rows={estimateRows}
            laborRate={internalLaborRate > 0 ? internalLaborRate : null}
            laborRateRaw={laborRateRaw}
            onLaborRateChange={(r, raw) => {
              setInternalLaborRate(r ?? 0);
              setLaborRateRaw(raw ?? null);
            }}
            markups={estimateMarkups}
            onMarkupsChange={setEstimateMarkups}
            onRowChange={changeEstimateRow}
            onAddRow={addEstimateRow}
            onRemoveRow={removeRow}
            onPasteLines={pasteEstimateLines}
            scopeId={projectIdParam ?? (draftId ? -draftId : null)}
            projectName={projectName || customer}
            historyProjectId={editingProject ? projectIdParam : null}
          />
        </CardContent>
      </Card>

      <SheetScanDialog
        projectId={projectIdParam}
        baseRevision={projectMeta?.sheetRevision}
        onDrawingApplied={syncDrawingItems}
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        laborRate={Number(internalLaborRate) || 0}
        onAdd={applyScanResult}
        initialFiles={selectedFiles}
        initialStoredFiles={savedAttachments
          .filter((a) => Boolean(a.s3Key))
          .map((a) => ({ s3Key: a.s3Key as string, filename: a.filename }))}
        userName={viewer?.name ?? null}
        draft={
          projectIdParam
            ? undefined
            : {
                ensure: async () => {
                  const id = await persistDraft({ silent: true, force: true });
                  return id
                    ? { id, attachedFiles: lastAttachedRef.current }
                    : null;
                },
              }
        }
      />

      <DrawingEvidenceDialog
        target={evidenceTarget}
        onClose={() => setEvidenceTarget(null)}
      />

      {/* A queued read ends here: the same review step the interactive Scan
       * dialog uses, so a background job and a manual one add rows the same
       * way. */}
      <AnalysisResultDialog
        job={reviewJob}
        onClose={() => setReviewJob(null)}
        onApply={applyScanResult}
      />

      <FilePreviewModal
        projectId={projectIdParam}
        baseRevision={projectMeta?.sheetRevision}
        onDrawingApplied={syncDrawingItems}
        fileId={null}
        s3Key={previewFile?.s3Key ?? null}
        filename={previewFile?.filename}
        onClose={() => setPreviewFile(null)}
      />

      {/* Removing a stored document is destructive, so it gets asked about. */}
      <Dialog
        open={!!removeAttachment}
        onOpenChange={(open) => {
          if (!open) setRemoveAttachment(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove this document?</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">
                "{removeAttachment?.filename}"
              </span>{" "}
              {removeAttachment?.onProject
                ? "will be deleted from this project, along with anything the AI read from it, when you save the form."
                : "will be deleted, along with anything the AI read from it. This can't be undone."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setRemoveAttachment(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="gap-1.5"
              onClick={() => {
                if (removeAttachment)
                  removeSavedAttachmentAt(removeAttachment.index);
              }}
            >
              <IconTrash className="size-4" />
              Remove document
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Totals footer ─────────────────────────────────────────────────── */}
      <Card
        className={cn("border-primary/30", previewing && "border-amber-400")}
      >
        <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
          {/* Says so, rather than letting proposed figures pass for saved
              ones. The grid above is previewing the same rows. */}
          {previewing && (
            <p className="flex w-full items-center gap-1.5 text-xs font-medium text-amber-700">
              <IconSparkles className="size-3.5 shrink-0" />
              These are the <strong>proposed</strong> figures. Accept the
              changes to make them permanent.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <div>
              <p className="flex items-center gap-1 text-muted-foreground text-xs">
                Fixture Qty
                <InfoHint text={FIELD_HELP.fixtureQty} label="Fixture Qty" />
              </p>
              <p className="font-semibold">{fixtureCount}</p>
            </div>
            <Separator orientation="vertical" className="h-8" />
            <div>
              <p className="flex items-center gap-1 text-muted-foreground text-xs">
                Total labour
                <InfoHint text={FIELD_HELP.totalLabour} label="Total labour" />
              </p>
              {/* Raw minutes in the title: the hours-and-minutes form is the
                  readable one, and the figure somebody checks against a
                  crew schedule is the minutes. */}
              <p
                className="font-semibold"
                title={`${new Intl.NumberFormat("en-US").format(Math.round(labourMinutes))} minutes`}
              >
                {formatLabourMinutes(labourMinutes)}
              </p>
            </div>
            <Separator orientation="vertical" className="h-8" />
            <div>
              <p className="flex items-center gap-1 text-muted-foreground text-xs">
                Grid Subtotal
                <InfoHint
                  text={FIELD_HELP.gridSubtotal}
                  label="Grid Subtotal"
                />
              </p>
              <p className="font-semibold">{fmtCurrency(gridSubtotal)}</p>
            </div>
            <Separator orientation="vertical" className="h-8" />
            <div>
              <p className="flex items-center gap-1 text-muted-foreground text-xs">
                Budgets + Items
                <InfoHint
                  text={FIELD_HELP.budgetsTotal}
                  label="Budgets + Items"
                />
              </p>
              <p className="font-semibold">{fmtCurrency(budgetsTotal)}</p>
            </div>
            <Separator orientation="vertical" className="h-8" />
            {/*
              With a rate entered, the estimate breaks into the same three
              figures the quote prints: before tax, the tax, and the total
              including it. With no rate the strip is exactly what it was —
              one "Estimated Project Total" and no $0.00 tax chip.
            */}
            {itemTax && itemTax.totalTax > 0 ? (
              <>
                <div>
                  <p className="flex items-center gap-1 text-muted-foreground text-xs">
                    Subtotal before tax
                  </p>
                  <p className="font-semibold">{fmtCurrency(estimatedTotal)}</p>
                </div>
                <Separator orientation="vertical" className="h-8" />
                <div>
                  <p className="flex items-center gap-1 text-muted-foreground text-xs">
                    Sales tax
                    <InfoHint
                      text={`${FIELD_HELP.itemSalesTax}\n\n${itemTax.byRate
                        .filter((g) => g.tax > 0)
                        .map(
                          (g) =>
                            `${formatTaxPct(g.pct)} on ${fmtCurrency(g.taxable)}: ${fmtCurrency(g.tax)}`,
                        )
                        .join("\n")}`}
                      label="Sales tax"
                    />
                  </p>
                  <p
                    className="font-semibold"
                    data-testid="item-sales-tax-total"
                  >
                    {fmtCurrency(itemTax.totalTax)}
                  </p>
                  {itemTax.mixedRates && (
                    <p className="text-[11px] text-muted-foreground">
                      {itemTax.byRate
                        .filter((g) => g.tax > 0)
                        .map(
                          (g) =>
                            `${formatTaxPct(g.pct)}: ${fmtCurrency(g.tax)}`,
                        )
                        .join(" · ")}
                    </p>
                  )}
                </div>
                <Separator orientation="vertical" className="h-8" />
                <div className="rounded-md bg-primary/10 px-3 py-1.5">
                  <p className="flex items-center gap-1 text-primary/80 text-xs font-medium">
                    Total including tax
                    <InfoHint
                      text="Subtotal before tax + sales tax. Incentives and the bonus are deducted after tax on the quote, so its final investment can be lower than this."
                      label="Total including tax"
                      className="text-primary/70 hover:text-primary"
                    />
                  </p>
                  <p className="font-semibold text-base text-primary">
                    {fmtCurrency(estimatedTax.total)}
                  </p>
                  <p className="text-[11px] text-primary/70">
                    before incentives
                  </p>
                </div>
              </>
            ) : !itemTax && estimatedTax.tax > 0 ? (
              <>
                <div>
                  <p className="flex items-center gap-1 text-muted-foreground text-xs">
                    Est. investment before tax
                  </p>
                  <p className="font-semibold">
                    {fmtCurrency(estimatedTax.taxable)}
                  </p>
                </div>
                <Separator orientation="vertical" className="h-8" />
                <div>
                  <p className="flex items-center gap-1 text-muted-foreground text-xs">
                    Est. sales tax ({estimatedTax.pct}%)
                    <InfoHint text={FIELD_HELP.salesTaxPct} label="Sales tax" />
                  </p>
                  <p className="font-semibold">
                    {fmtCurrency(estimatedTax.tax)}
                  </p>
                </div>
                <Separator orientation="vertical" className="h-8" />
                <div className="rounded-md bg-primary/10 px-3 py-1.5">
                  <p className="flex items-center gap-1 text-primary/80 text-xs font-medium">
                    Est. total including tax
                    <InfoHint
                      text={FIELD_HELP.estimatedTotal}
                      label="Estimated Project Total"
                      className="text-primary/70 hover:text-primary"
                    />
                  </p>
                  <p className="font-semibold text-base text-primary">
                    {fmtCurrency(estimatedTax.total)}
                  </p>
                </div>
              </>
            ) : (
              <div className="rounded-md bg-primary/10 px-3 py-1.5">
                <p className="flex items-center gap-1 text-primary/80 text-xs font-medium">
                  Estimated Project Total
                  <InfoHint
                    text={FIELD_HELP.estimatedTotal}
                    label="Estimated Project Total"
                    className="text-primary/70 hover:text-primary"
                  />
                </p>
                <p className="font-semibold text-base text-primary">
                  {fmtCurrency(estimatedTotal)}
                </p>
              </div>
            )}
          </div>
          <Button
            onClick={requestSubmit}
            disabled={submitting || hydrating || projectLoadFailed}
            className="gap-1.5"
          >
            {submitting ? (
              <IconLoader2 className="size-4 animate-spin" />
            ) : (
              <IconBolt className="size-4" />
            )}
            {editingProject ? "Save & Rebuild Quote" : "Create Project"}
          </Button>
        </CardContent>
      </Card>

      {/* ── Lumen, the underwriting side ──────────────────────────────────
          A fixed right-hand rail, exactly as on the quote — the content
          column gives up the same width above rather than sliding underneath
          it. Hidden below `lg`, where there is no room for both. */}
      {chatOpen && (
        <LumenRail elevated={sheetExpanded}>
          <LumenChatPanel
            adapter={sheetAdapter}
            title={projectName.trim() || customer.trim() || "New project"}
            onClose={() => setChatOpen(false)}
            review={
              staged && stagedDiff ? (
                <StagedBanner
                  compact
                  summary={staged.summary}
                  diff={stagedDiff}
                  sheet={draftPayload}
                  ops={staged.sheetOps}
                  opIds={staged.opIds}
                  onAccept={acceptStaged}
                  onDiscard={discardStaged}
                  onAcceptOne={acceptStagedOne}
                  onDiscardOne={discardStagedOne}
                  disabled={submitting}
                />
              ) : null
            }
          />
        </LumenRail>
      )}

      {/* The way in — on every size, and over the full-screen sheet too. */}
      {!chatOpen && (
        <LumenLauncher
          onClick={() => setChatOpen(true)}
          tooltip="Ask Lumen about this costing"
          elevated={sheetExpanded}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small reusable sub-component
// ---------------------------------------------------------------------------

/** Consistent required-field marker used on every mandatory label. */
function RequiredMark() {
  return (
    <span className="text-destructive" aria-hidden="true">
      *
    </span>
  );
}

function BudgetField({
  label,
  icon: Icon,
  hint,
  amount,
  onAmount,
  notes,
  onNotes,
}: {
  label: string;
  icon: typeof IconTool;
  /** What this budget covers — shown on the ⓘ beside the label. */
  hint?: string;
  amount: number;
  onAmount: (v: number) => void;
  notes: string;
  onNotes: (v: string) => void;
}) {
  return (
    <div className="space-y-1.5 rounded-md border bg-card p-3">
      <div className="flex items-center gap-1.5">
        <Label className="flex items-center gap-1.5 text-xs font-medium">
          <Icon className="size-3.5 text-muted-foreground" />
          {label}
        </Label>
        {hint ? <InfoHint text={hint} label={label} /> : null}
      </div>
      {/* Amount and notes are stacked rather than side by side: an <input>
       * centres its text vertically while a <textarea> starts it at the top,
       * so the two never share a baseline, and a growing note made the row of
       * cards look ragged. Stacking also gives the note the full card width. */}
      <div className="space-y-2">
        <Input
          type="number"
          min={0}
          step="0.01"
          placeholder="$0.00"
          value={amount || ""}
          onChange={(e) => onAmount(Number(e.target.value) || 0)}
          className="w-full sm:max-w-[180px]"
        />
        <Textarea
          placeholder="Notes (optional)"
          value={notes}
          onChange={(e) => onNotes(e.target.value)}
          className="min-h-[36px] py-2 text-sm"
          rows={1}
        />
      </div>
    </div>
  );
}
