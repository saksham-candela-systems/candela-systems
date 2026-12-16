import { formatTaxPct, taxChoiceLabel } from "@/lib/itemTax";
import { LibraryUpdateButton } from "@/components/library/library-update-dialog";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  useQuery,
  useQueries,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  createContext,
  useContext,
  Fragment,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  IconArrowLeft,
  IconPrinter,
  IconSend,
  IconBolt,
  IconMapPin,
  IconUser,
  IconMail,
  IconBuilding,
  IconTool,
  IconPackage,
  IconPencil,
  IconFunction,
  IconEdit,
  IconDeviceFloppy,
  IconFlag,
  IconBookmark,
  IconCircleMinus,
  IconX,
  IconLoader2,
  IconFileDescription,
  IconTrash,
  IconCopy,
  IconHistory,
  IconDotsVertical,
  IconChevronDown,
  IconClipboardList,
  IconSparkles,
  IconCircleCheck,
  IconCircleX,
  IconClockQuestion,
  IconInfoCircle,
  IconTable,
  IconAdjustments,
  IconRulerMeasure,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { useCapabilities } from "@/hooks/useCapabilities";
import { useViewer } from "@/hooks/useViewer";
import { getQuotePageData } from "@/services/db/quotePageService";
import { updateQuote } from "@/services/db/quoteService";
import { updateProject, deleteProject } from "@/services/db/projectService";
import {
  describeQuoteEdit,
  QuoteEditError,
  sheetOpsForEdits,
  willLeaveQuote,
} from "@/lib/quoteSheetEdits";
import {
  countsAsFixture,
  type SheetField,
  type SheetOp,
} from "@/lib/sheetModel";
import { LumenChatPanel } from "@/components/lumen/chat-panel";
import {
  LUMEN_RAIL_OFFSET,
  LumenLauncher,
  LumenRail,
} from "@/components/lumen/lumen-rail";
import {
  buildProposalAdapter,
  insightsFromAnalysis,
} from "@/components/lumen/proposal-adapter";
import {
  DraftNeedsDetails,
  NotProvided,
  ProvisionalStamp,
  UnknownCellsContext,
  draftStateKey,
  lineItemUnknownCells,
  useDraftState,
} from "@/components/lumen/draft-needs-details";
import {
  answerDraftIssue,
  answerDraftQuestion,
} from "@/services/db/lumenDraftService";
import { applySheetOpsFromClient } from "@/services/db/sheetWriteService";
import { flagQuoteForApproval } from "@/services/db/approvalService";
import { cloneProject } from "@/services/db/cloneProjectService";
import {
  saveQuoteSnapshot,
  listQuoteSnapshots,
} from "@/services/db/snapshotService";
import { sendQuoteEmail } from "@/services/ai/sendQuoteEmail";
import {
  getPendingChanges,
  savePendingBatch,
} from "@/services/db/pendingChangesService";
import { PendingChangesReview } from "@/components/quote/pending-changes-review";
import {
  AUDIT_LOG_KEY,
  auditLogKey,
  getAuditLog,
} from "@/services/db/auditLogService";
import { recordQuoteOutcome } from "@/services/db/quoteOutcomeService";
import { RecordOutcomeDialog } from "@/components/quote/record-outcome-dialog";
import { OUTCOME_LABEL, type QuoteOutcome } from "@/lib/managerReport";
import { downloadCsv, slugify, toCsv } from "@/lib/csv";
import {
  DEFAULT_PRESENTATION,
  describePresentation,
  parseProposalPresentation,
  serializeProposalPresentation,
  type ProposalPresentation,
} from "@/lib/summaryOptions";
import {
  buildEnergyStats,
  buildSummaryFinance,
  buildSummaryInfo,
  buildSummaryScope,
  describeIncentiveRows,
  type EnergyStatKey,
} from "@/lib/summaryRows";
import {
  formatKw,
  formatKwAxis,
  formatKwValue,
  roundToCent,
} from "@/lib/round";
import {
  DEFAULT_TERMS,
  buildScopeText,
  resolveScopeText,
  resolveTermsText,
} from "@/lib/quoteBoilerplate";
import { SummaryCustomizerDialog } from "@/components/quote/summary-customizer";
import { InfoHint } from "@/components/info-hint";
import { ProjectDocumentsCard } from "@/components/documents/project-documents-card";
import { FIELD_HELP, QUOTE_HELP } from "@/lib/fieldHelp";
import {
  type FixtureTableView,
  fixtureMoneyColumns,
  fixtureTableFootnote,
  lineTotalBreakdown,
  materialCostHelp,
  materialSellHelp,
  roundingShows,
} from "@/lib/lineBreakdown";
import type { AuditEntry } from "@/services/db/auditLogService";
import {
  applyOpsToItems,
  itemsForCompute,
  type PendingCtx,
  type VirtualLineItem,
} from "@/lib/pendingOps";
import { analyzeQuote, type QuoteAnalysis } from "@/lib/quoteAnalyzer";

import {
  type CalcSettings,
  computeQuote,
  effectivePricingSettings,
  isEstimateQuote,
  normalizeSalesTaxPct,
  salesTaxPctError,
  type QuoteSummary,
  type RateSource,
  rateSource,
  wattageCoverage,
  withLineCalcs,
} from "@/lib/pricing";
import type { QuotePageData } from "@/services/db/quotePageService";
import type { LineItem, Project, Quote } from "@/server/db/schema";
import { cn } from "@/lib/utils";
import { DocText } from "@/components/quote/doc-text";
import { QuoteHeaderDialog } from "@/components/quote/quote-header-dialog";
import { ColumnEditor } from "@/components/sheet/column-editor";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  additionalColumns,
  formatCellValue,
  formulaReferences,
  parseSheetColumns,
  type SheetColumn,
} from "@/lib/sheetColumns";
import {
  DocumentHeader,
  type HeaderAsset,
  leadBlockKey,
} from "@/components/quote/document-header";
import {
  BRANDING_ROLES,
  HEADER_SLOTS,
  type HeaderContext,
  type HeaderField,
  type HeaderLayout,
  type HeaderSlotName,
  defaultHeaderLayout,
  effectiveHeaderDocument,
  hasHeaderOverride,
  resolveHeaderLayout,
  serializeHeaderFields,
} from "@/lib/documentHeader";
import {
  PDF_HEADER_ASSET_BOX,
  fitWithin,
  isSvgAsset,
  pdfImageFormat,
} from "@/lib/brandingAssets";
import { getBrandingAssetBytes } from "@/services/db/brandingService";
import { layoutTextBlocks } from "@/lib/scopeText";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/_protected/quote/$projectId")({
  component: QuotePage,
  /** `?lumen=1` opens the Lumen panel — used right after a draft is created. */
  validateSearch: (s: Record<string, unknown>): { lumen?: string } => ({
    lumen: typeof s.lumen === "string" ? s.lumen : undefined,
  }),
});

// ─────────────────────────────────────────────────────────────────────────────
// Formatting helpers
// ─────────────────────────────────────────────────────────────────────────────

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const INT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function fmtCurrency(n: number) {
  return USD.format(n);
}
function fmtCredit(n: number) {
  return n === 0 ? "—" : `(${USD.format(n)})`;
}
function fmtDate(s: string | Date | null | undefined) {
  if (!s) return "—";
  return new Date(s).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
/**
 * Shared, and to two decimals — see `@/lib/round`.
 *
 * It was `(w / 1000).toFixed(1)` here and an identical copy in
 * `lumen.$projectId.tsx`, which rounded 4,850 W DOWN to "4.8 kW" (4.85 is
 * 4.8499… in binary) while every figure beside it was computed from 4.85.
 */
const fmtKw = formatKw;

/**
 * The load reduction as it should be printed, with its caveat.
 *
 * Wattage is optional on a fixture line, and until now a quote whose lines had
 * none stated "0.0 kW" — indistinguishable from a retrofit that genuinely
 * saves nothing. Every place that prints a wattage-derived figure goes through
 * here (or through `wattageCoverage` directly), so the document, the Proposal
 * Summary and both PDFs qualify it identically.
 */
function loadReductionStat(summary: QuoteSummary): {
  value: string;
  note: string | null;
} {
  const coverage = wattageCoverage(summary);
  return {
    value: coverage.noneKnown ? "—" : fmtKw(summary.wattsReduced),
    note: coverage.note,
  };
}

/**
 * The sheet's columns, read with the SAME model the New Project form uses.
 *
 * This file used to declare its own `IntakeCustomColumn` type, its own parser
 * and its own value formatter — a second, weaker copy of
 * `@/lib/sheetColumns`, which is how a column could read as currency on one
 * screen and a bare number on the other. Everything now comes from the
 * registry: `parseSheetColumns` to read the stored JSON,
 * `additionalColumns` for the role-less ones this page prints (the roled ones
 * are already columns of the fixture table above), and `formatCellValue` to
 * show a value.
 */

/** Parses a `lineItems.customFields` (JSON text) row value — never throws. */
function parseCustomFields(
  json: string | null | undefined,
): Record<string, string> {
  try {
    const obj = JSON.parse(json || "{}");
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

/**
 * Builds the one-line jobsite address from the project's separate address
 * parts. Optional parts (building/unit, ZIP, country) are skipped when blank,
 * and the default country is omitted so domestic quotes stay uncluttered.
 */
function formatSiteAddress(project: {
  address: string | null;
  buildingUnit?: string | null;
  city: string | null;
  state: string | null;
  postalCode?: string | null;
  country?: string | null;
}): string {
  const cityStateZip = [
    project.city?.trim(),
    [project.state?.trim(), project.postalCode?.trim()]
      .filter(Boolean)
      .join(" "),
  ]
    .filter(Boolean)
    .join(", ");
  const country = project.country?.trim();
  return (
    [
      project.address?.trim(),
      project.buildingUnit?.trim(),
      cityStateZip,
      country && country.toLowerCase() !== "united states" ? country : null,
    ]
      .filter(Boolean)
      .join(", ") || "—"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Editable state shape
// ─────────────────────────────────────────────────────────────────────────────

type EditedProject = {
  /**
   * The project's own name. Editable here because a copied project keeps the
   * original's name with a suffix, and renaming it used to mean reopening the
   * whole New Project intake form — for one text field.
   */
  name: string;
  customer: string;
  contactPerson: string;
  contactEmail: string;
  address: string;
  city: string;
  state: string;
  buildingType: string;
  utilityCompany: string;
  scope: string;
  marginTargetPct: string; // UI: "20" = 20% → DB: 0.20
  /**
   * Optional sales tax on this job, as a PERCENTAGE — "10.5" is 10.5%.
   *
   * Blank means no sales tax, and it stays distinguishable from "0" all the
   * way to the column, so an edit that never touches this field cannot
   * write a zero over a rate somebody set.
   *
   * It is a `SHEET_FIELD`, so the save below sends it as a sheet op rather
   * than writing the project column directly — exactly like the name, the
   * customer and the address. Writing it straight to `projects` would be
   * undone by the next sheet write.
   */
  salesTaxPct: string;
};

type EditedQuote = {
  estimatorName: string;
  /**
   * Email printed in the letterhead. Editable here because the customer asked
   * for that block to be editable — it is captured at intake and then belongs
   * to the quote, so correcting it edits the quote rather than the workspace.
   */
  estimatorEmail: string;
  validUntil: string;
  notes: string;
  /**
   * The Scope of Work narrative shown on the document.
   *
   * Stored on `quotes.scopeText`. Blank means "use the generated wording"
   * (`buildScopeText`), so an untouched quote keeps reading exactly as before
   * and a rewritten one keeps the person's own words.
   */
  scopeText: string;
};

// ─────────────────────────────────────────────────────────────────────────────
// EditContext — owned by QuotePage, consumed by every section component
// ─────────────────────────────────────────────────────────────────────────────

type EditContextValue = {
  editing: boolean;
  saving: boolean;
  // Line items
  editedItems: LineItem[];
  updateItemNumeric: (id: number, field: keyof LineItem, val: number) => void;
  updateItemText: (id: number, field: keyof LineItem, val: string) => void;
  removeItem: (id: number) => void;
  // Project fields
  editedProject: EditedProject;
  setEditedProject: (f: keyof EditedProject, v: string) => void;
  // Quote header fields
  editedQuote: EditedQuote;
  setEditedQuote: (f: keyof EditedQuote, v: string) => void;
  /**
   * The document header lines being edited — this quote's own copy (see
   * `@/lib/documentHeader`). Seeded from the quote's override if it has one,
   * otherwise from the workspace default.
   */
  editedHeaderFields: HeaderField[];
  /** False while this quote is still following the workspace default. */
  headerCustomized: boolean;
  /** Editing a line is what makes the quote's own copy. */
  setEditedHeaderFields: (fields: HeaderField[]) => void;
  /** Back to the workspace default — the override is dropped on save. */
  resetHeaderToWorkspace: () => void;
  // Terms (UI-only; printed)
  editedTerms: string;
  setEditedTerms: (v: string) => void;
};

const EditContext = createContext<EditContextValue | null>(null);

function useEdit(): EditContextValue {
  const ctx = useContext(EditContext);
  if (!ctx) throw new Error("useEdit must be used inside EditContext.Provider");
  return ctx;
}

// ─────────────────────────────────────────────────────────────────────────────
// Status pill config
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_BAR: Record<
  Quote["status"],
  { label: string; className: string }
> = {
  draft: {
    label: "Draft",
    className: "bg-muted text-muted-foreground border-border",
  },
  flagged: {
    label: "Awaiting Approval",
    className: "bg-amber-50 text-amber-700 border-amber-200",
  },
  sent: {
    label: "Sent",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Lumen starter chips — generated from the live quote analysis
// ─────────────────────────────────────────────────────────────────────────────

function buildStarters(analysis: QuoteAnalysis): string[] {
  const starters: string[] = [];
  const { suggestions, category, isHealthy } = analysis;

  // Map each insight into a targeted question
  for (const s of suggestions) {
    switch (s.id) {
      case "margin-below-target":
        starters.push("How do I get material margin up to target?");
        break;
      case "incentive-rate-zero":
        starters.push(
          "How much ComEd incentive should this project qualify for?",
        );
        break;
      case "bonus-rate-zero":
        starters.push(
          "What is the Made-in-IL bonus and does this job qualify?",
        );
        break;
      case "competitive-payback":
        starters.push(
          "What's driving the long payback and how can I shorten it?",
        );
        break;
      case "labor-below-cost":
      case "labor-below-cost-tk":
        starters.push(
          "Is the billed labor rate covering crew cost on this job?",
        );
        break;
      case "equipment-lift-exterior":
      case "equipment-lift-interior":
        starters.push(
          "What lift access is needed for this job and what should it cost?",
        );
        break;
      case "equipment-recycling":
        starters.push(
          "What recycling or haul-off cost is standard for a job like this?",
        );
        break;
      case "anomaly-watts":
        starters.push(
          "Which fixture rows have wattage issues and what should they be?",
        );
        break;
      case "anomaly-labor-materials":
        starters.push(
          "Why does a labor-only quote show material cost on fixtures?",
        );
        break;
      case "tenant-after-hours":
        starters.push(
          "What after-hours labor premium is standard for tenant fit-outs?",
        );
        break;
      default:
        break;
    }
    if (starters.length >= 2) break;
  }

  // Fill remaining slots with category-appropriate Q&A questions
  const categoryFills: Record<QuoteAnalysis["category"], string[]> = {
    "labor-only": [
      "How does this compare on crew-days vs a typical ESCO install?",
      "Is the labor rate competitive for this fixture type and market?",
      "What would change if the recycling scope doubled?",
      "Walk me through the total labor cost breakdown.",
    ],
    "turnkey-exterior": [
      "What energy savings and payback does this exterior job deliver?",
      "Is the ComEd incentive maximized on this project?",
      "What are the top cost drivers on this exterior quote?",
      "How does night-only operation affect payback vs 24-hr?",
    ],
    "turnkey-tenant": [
      "What would change if this job required two weekends of after-hours work?",
      "Is the payback period reasonable for a tenant fit-out?",
      "What are the top cost drivers on this quote?",
      "How does operating schedule affect the savings calculation?",
    ],
    "turnkey-interior": [
      "What would happen if labor runs 10% higher?",
      "Is the ComEd incentive fully applied on this quote?",
      "What are the top cost drivers on this project?",
      "How competitive is this payback for this building type?",
    ],
  };

  const fills = (
    categoryFills[category] ?? categoryFills["turnkey-interior"]
  ).filter((q) => !starters.includes(q));

  // If quote is healthy, lead with a positive framing
  if (isHealthy && starters.length === 0) {
    starters.push("Give me a full breakdown of this quote.");
  }

  for (const q of fills) {
    if (starters.length >= 4) break;
    starters.push(q);
  }

  return starters.slice(0, 4);
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared layout primitives
// ─────────────────────────────────────────────────────────────────────────────

function DocSection({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-4", className)}>
      <div className="flex items-center gap-3">
        <h2 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
          {title}
        </h2>
        <div className="flex-1 h-px bg-border" />
      </div>
      {children}
    </section>
  );
}

/**
 * Let React paint the loading overlay before canvas rendering blocks the
 * main thread. Module scope, not a component body: it closes over nothing,
 * and as a per-render function it silently invalidated every callback that
 * depended on it.
 */
const waitFrames = (n = 3) =>
  new Promise<void>((resolve) => {
    let count = 0;
    const tick = () => {
      if (++count >= n) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

function EditText({
  value,
  onChange,
  className,
  placeholder,
  multiline = false,
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  placeholder?: string;
  multiline?: boolean;
}) {
  const { editing } = useEdit();
  if (!editing) return <span className={className}>{value || "—"}</span>;
  if (multiline) {
    return (
      <Textarea
        className={cn("text-xs min-h-[60px] resize-y", className)}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <Input
      className={cn("h-7 text-xs px-2", className)}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

// Inline editable number
function EditableNumber({
  value,
  onChange,
  prefix,
}: {
  value: number;
  onChange: (v: number) => void;
  prefix?: string;
}) {
  const { editing } = useEdit();
  if (!editing)
    return (
      <span>
        {prefix}
        {value.toFixed(2)}
      </span>
    );
  return (
    <div className="flex items-center justify-end gap-0.5">
      {prefix && (
        <span className="text-xs text-muted-foreground">{prefix}</span>
      )}
      <Input
        type="number"
        min="0"
        step="0.01"
        className="h-7 w-24 text-xs tabular-nums px-2"
        /**
         * Shown to the cent, even though the stored figure is finer.
         *
         * Per-unit money is stored at 4dp so that × qty is right (see
         * `UNIT_MONEY_DP`), but 25 minutes at $100/hr is $41.6667 and a
         * dollar box reading "41.6667" is not something to hand an
         * estimator. Only the DISPLAY is rounded: the underlying value stays
         * as it is until somebody types, so opening edit mode and closing it
         * again writes nothing. Rounding the state instead would turn every
         * visit to this field into a real edit.
         */
        value={roundToCent(value)}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// DiffCell — renders a single numeric cell with old/new strikethrough overlay
// ─────────────────────────────────────────────────────────────────────────────

const USD_CELL = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

function DiffCell({
  lineItemId,
  field,
  currentDisplay,
  prefix,
  pendingCtx,
}: {
  lineItemId: number;
  field: string;
  currentDisplay: React.ReactNode;
  prefix?: string;
  pendingCtx?: PendingCtx;
}) {
  const key = `${lineItemId}.${field}`;
  const change = pendingCtx?.updatedFields.get(key);
  if (!change) return <>{currentDisplay}</>;
  const fmtV = (v: number) =>
    field === "qty" ? String(v) : USD_CELL.format(v);
  return (
    <span className="flex items-center gap-1">
      <span className="line-through text-muted-foreground text-[10px]">
        {prefix}
        {fmtV(change.old)}
      </span>
      <span className="text-amber-700 font-semibold">
        {prefix}
        {fmtV(change.new)}
      </span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// AuditLogPanel — right-column panel showing the full change history
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Splits an entry into what changed and the two values, without printing
 * either twice.
 *
 * Entries arrive with the before-and-after in `old_value`/`new_value` AND
 * spelled out at the end of their sentence, because the sentence has to
 * stand alone wherever it is read (the stale-save warning, a future export).
 * Here they are shown as a struck-through old value beside the new one, so
 * the tail is removed — but only when it matches the stored values exactly,
 * which means an entry worded any other way simply keeps its sentence whole.
 *
 * Both values must be present. An added or removed line has only one, and
 * rendering "— → Flood lamp" beside "Added costing line" says nothing.
 */
function splitAuditChange(entry: AuditEntry): {
  text: string;
  from: string | null;
  to: string | null;
} {
  const { oldValue, newValue, description } = entry;
  if (oldValue == null || newValue == null) {
    return { text: description, from: null, to: null };
  }
  const tail = `${oldValue} → ${newValue}`;
  const text = description.endsWith(tail)
    ? description.slice(0, -tail.length).replace(/[\s:]+$/, "")
    : description;
  return { text: text || description, from: oldValue, to: newValue };
}

function AuditLogPanel({
  quoteId,
  onClose,
}: {
  quoteId: number;
  onClose: () => void;
}) {
  const { data: caps } = useCapabilities();
  /**
   * There is nothing to press.
   *
   * The app-wide default keeps every query "fresh" for five minutes, which
   * is simply wrong for a history somebody is actively adding to: the panel
   * served a cached list until a full page reload, which is what made the
   * log look like it had stopped recording. Three things together mean it is
   * always current — `staleTime: 0` with `refetchOnMount: "always"` re-reads
   * whenever the panel opens (it unmounts on close), every write path
   * invalidates the `AUDIT_LOG_KEY` prefix so an open panel updates the
   * moment a save lands, and a window refocus re-reads for a change made in
   * another tab.
   */
  const { data: entries, isLoading } = useQuery({
    queryKey: auditLogKey(quoteId),
    queryFn: () => getAuditLog({ data: quoteId }),
    enabled: caps?.databaseEnabled === true,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const logs = entries ?? [];

  // Group by changeSetId for display
  const grouped: { changeSetId: string; entries: AuditEntry[] }[] = [];
  for (const e of logs) {
    const last = grouped[grouped.length - 1];
    if (last?.changeSetId === e.changeSetId) {
      last.entries.push(e);
    } else {
      grouped.push({ changeSetId: e.changeSetId, entries: [e] });
    }
  }

  return (
    <div
      className="rounded-xl border bg-card shadow-sm flex flex-col print:hidden h-full"
      style={{ minHeight: "400px" }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b shrink-0">
        <IconClipboardList className="size-4 text-primary shrink-0" />
        <p className="text-sm font-bold flex-1">Audit Log</p>
        <span className="text-xs text-muted-foreground">
          {logs.length} entr{logs.length !== 1 ? "ies" : "y"}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="size-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted transition-colors"
        >
          <IconX className="size-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {!isLoading && logs.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center gap-2 py-12">
            <IconClipboardList className="size-8 text-muted-foreground/40" />
            <p className="text-sm font-medium">No changes recorded yet</p>
            <p className="text-xs text-muted-foreground">
              Changes from Lumen AI proposals and manual edits will appear here.
            </p>
          </div>
        )}
        {grouped.map((group) => {
          const first = group.entries[0];
          const ts = new Date(first.createdAt).toLocaleString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
          });
          const isLumen = first.source === "lumen";
          /**
           * The app acting on its own — reconciling a legacy costing sheet
           * against this quote, or restoring a line that removed. Labelled
           * separately because the alternative is "Manual edit", which tells
           * the reader a colleague did it when nobody did.
           */
          const isSystem = first.source === "system";
          const isCreation = group.entries.some(
            (e) => e.opType === "create_project",
          );
          /**
           * Who and when, once per group rather than once per row: every
           * entry in a change-set is the same person at the same moment, and
           * repeating the name down twelve rows pushes the values that
           * actually differ off the right-hand edge.
           */
          const who = first.userName?.trim() || null;
          /**
           * The group's own sentence, when it wrote one.
           *
           * A change-set may open with a headline — "Project created —
           * IL-0007 / Q-00007", "Restored 1 equipment line from 3 Sep" —
           * that says something the field-by-field rows cannot. It is
           * identified by having no field rather than by position, and it is
           * printed in the heading instead of as a bullet, so it is never
           * shown twice.
           */
          const headline =
            group.entries.find(
              (e) =>
                e.field == null &&
                (e.opType === "sheet_write" || e.opType === "create_project"),
            ) ?? null;
          const details = group.entries.filter((e) => e !== headline);
          return (
            <div
              key={group.changeSetId}
              className="rounded-lg border bg-muted/20 overflow-hidden"
            >
              {/* Change set header */}
              <div className="flex items-start gap-2 px-3 py-2 border-b bg-muted/40">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold shrink-0",
                    isLumen
                      ? "bg-primary/10 text-primary"
                      : isCreation
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                        : "bg-muted text-muted-foreground border",
                  )}
                >
                  {isLumen ? (
                    <IconBolt className="size-2.5" />
                  ) : isCreation ? (
                    <IconSparkles className="size-2.5" />
                  ) : isSystem ? (
                    <IconTool className="size-2.5" />
                  ) : (
                    <IconEdit className="size-2.5" />
                  )}
                  {isLumen
                    ? "Lumen AI"
                    : isCreation
                      ? "Created"
                      : isSystem
                        ? "Automatic"
                        : first.source === "form"
                          ? "Project form"
                          : "Quote edit"}
                </span>
                <span className="text-[11px] text-muted-foreground flex-1 min-w-0">
                  {first.instruction
                    ? `"${first.instruction}"`
                    : headline
                      ? headline.description
                      : `${details.length} change${
                          details.length === 1 ? "" : "s"
                        }`}
                </span>
                <span className="text-[10px] text-muted-foreground shrink-0 text-right">
                  {ts}
                  {who && (
                    <>
                      <br />
                      {who}
                    </>
                  )}
                </span>
              </div>
              {/* Individual ops */}
              <div className="divide-y divide-muted/50">
                {details.map((e) => {
                  const change = splitAuditChange(e);
                  return (
                    <div
                      key={e.id}
                      className="px-3 py-1.5 flex items-start gap-2"
                    >
                      <span
                        className={cn(
                          "mt-1 size-1.5 rounded-full shrink-0",
                          e.opType === "add_line" ||
                            e.opType === "add_column" ||
                            e.opType === "create_project"
                            ? "bg-emerald-500"
                            : e.opType === "remove_line" ||
                                e.opType === "remove_column"
                              ? "bg-red-500"
                              : "bg-amber-500",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-foreground leading-snug break-words">
                          {change.text}
                        </p>
                        {change.from !== null && change.to !== null && (
                          <p className="mt-0.5 text-[11px] leading-snug break-words">
                            <span className="text-muted-foreground line-through">
                              {change.from}
                            </span>
                            <span className="text-muted-foreground mx-1">
                              →
                            </span>
                            <span className="font-semibold text-foreground">
                              {change.to}
                            </span>
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ActionBar
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The outcome's icon, so the button is never identified by colour alone.
 *
 * Tinted from the status palette — won is good, lost is critical, a
 * customer who went quiet is a warning — and always beside the word.
 */
function OutcomeGlyph({ outcome }: { outcome: QuoteOutcome }) {
  if (outcome === "won")
    return <IconCircleCheck className="size-3.5 text-status-good" />;
  if (outcome === "lost")
    return <IconCircleX className="size-3.5 text-status-critical" />;
  return <IconClockQuestion className="size-3.5 text-status-warning" />;
}

function ActionBar({
  project,
  quote,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onDownloadSummary,
  onCustomizeSummary,
  summaryChanges,
  onDownloadPdf,
  onDownloadCostingCsv,
  onEditIntake,
  onDuplicate,
  onHistory,
  onAuditLog,
  onSendQuote,
  sending,
  onRecordOutcome,
  pendingCount,
}: {
  project: Project;
  quote: Quote;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: () => Promise<void>;
  onDownloadSummary: () => void;
  onCustomizeSummary: () => void;
  /** Short note of how this proposal differs from the standard one, or null. */
  summaryChanges: string | null;
  onDownloadPdf: () => void;
  onDownloadCostingCsv: () => void;
  onEditIntake: () => void;
  onDuplicate: () => void;
  onHistory: () => void;
  onAuditLog: () => void;
  onSendQuote: () => Promise<void>;
  sending: boolean;
  /** Opens the "what happened to this quote" dialog. */
  onRecordOutcome: () => void;
  pendingCount: number;
}) {
  const { editing, saving, editedProject, setEditedProject } = useEdit();
  const navigate = useNavigate();
  const qc = useQueryClient();
  /**
   * Who is signed in, and what they may do.
   *
   * Was `useGetUser()` — a tRPC call to the platform's `/users/me`. For
   * somebody signed in with this app's own password there is no platform
   * token, so that call answered `UNAUTHORIZED` and the global handler in
   * `src/router.tsx` used to throw the whole app to the sign-in screen. The
   * viewer comes from this app's session instead.
   */
  const { data: viewer } = useViewer();

  const [flagOpen, setFlagOpen] = useState(false);
  const [flagNote, setFlagNote] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["quote-page", project.id] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["approvals"] });
    // Every action behind this helper writes a history entry, so the open
    // panel must re-read. Prefix key — see `AUDIT_LOG_KEY`.
    qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
  };

  const flagMut = useMutation({
    mutationFn: (note: string) => {
      const flaggedBy = viewer?.name ?? quote.estimatorName ?? "Estimator";
      return flagQuoteForApproval({
        data: { quoteId: quote.id, flaggedBy, note: note || null },
      });
    },
    onSuccess: () => {
      invalidate();
      setFlagOpen(false);
      setFlagNote("");
      toast.success("Flagged for approval.", {
        description: "An approval request is now pending review.",
      });
    },
    onError: () => toast.error("Failed to flag quote."),
  });

  const saveLaterMut = useMutation({
    mutationFn: () =>
      updateQuote({ data: { id: quote.id, data: { status: "draft" } } }),
    onSuccess: () => {
      invalidate();
      toast.success("Saved as draft.");
    },
    onError: () => toast.error("Failed to save."),
  });

  const reopenMut = useMutation({
    mutationFn: () =>
      updateQuote({ data: { id: quote.id, data: { status: "draft" } } }),
    onSuccess: () => {
      invalidate();
      toast.success("Quote unlocked for editing.", {
        description: "Approval request cancelled. Quote is now in draft.",
      });
    },
    onError: () => toast.error("Failed to unlock quote."),
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteProject({ data: project.id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["files"] });
      qc.invalidateQueries({ queryKey: ["project-files"] });
      qc.invalidateQueries({ queryKey: ["analysis-jobs"] });
      toast.success("Project deleted", {
        description: `"${project.name}" has been permanently removed.`,
      });
      void navigate({ to: "/" });
    },
    // Show the real reason: a generic "please try again" hid a foreign-key
    // failure on any project whose documents had been analysed.
    onError: (err) =>
      toast.error("Couldn't delete this project", {
        description: err instanceof Error ? err.message : "Please try again.",
      }),
  });

  const statusCfg = STATUS_BAR[quote.status] ?? STATUS_BAR.draft;

  return (
    <div className="sticky top-0 z-20 bg-card border-b print:hidden px-3 sm:px-6 py-2.5">
      <div className="flex items-center gap-3 min-w-0">
        {/* ── Left: back + identity ─────────────────────────────────────────── */}
        <UITooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => navigate({ to: "/" })}
                className="shrink-0 size-8 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted transition-colors"
                aria-label="Back"
              />
            }
          >
            <IconArrowLeft className="size-4" />
          </TooltipTrigger>
          <TooltipContent>Back to projects</TooltipContent>
        </UITooltip>

        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="min-w-0">
            {/* In edit mode the project's name is editable right where it is
                read — a copy arrives named after its original, and renaming it
                shouldn't mean reopening the intake form. */}
            {editing ? (
              <Input
                className="h-7 w-full max-w-xs text-sm font-semibold"
                aria-label="Project name"
                placeholder="Project name"
                value={editedProject.name}
                onChange={(e) => setEditedProject("name", e.target.value)}
              />
            ) : (
              <p className="text-sm font-semibold truncate leading-tight">
                {project.name}
              </p>
            )}
            <p className="text-[11px] text-muted-foreground font-mono leading-tight">
              {quote.quoteNumber}
            </p>
          </div>
          <span
            className={`shrink-0 hidden sm:inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusCfg.className}`}
          >
            {statusCfg.label}
          </span>
        </div>

        {/* ── Right: actions ────────────────────────────────────────────────── */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Edit mode controls */}
          {editing ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={onCancelEdit}
                disabled={saving}
                className="h-8 px-3 text-xs"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={onSaveEdit}
                disabled={saving}
                className="h-8 px-3 gap-1.5 text-xs"
              >
                <IconDeviceFloppy className="size-3.5" />
                {saving ? "Saving…" : "Save"}
              </Button>
            </>
          ) : (
            <>
              {/* Download dropdown */}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-3 gap-1.5 text-xs"
                    />
                  }
                >
                  <IconPrinter className="size-3.5" />
                  Download
                  <IconChevronDown className="size-3 text-muted-foreground" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem
                    onClick={onDownloadPdf}
                    className="gap-2 text-xs"
                  >
                    <IconPrinter className="size-3.5 text-muted-foreground" />
                    Full quote PDF
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onDownloadSummary}
                    className="gap-2 text-xs"
                  >
                    <IconFileDescription className="size-3.5 text-muted-foreground" />
                    Summary (1 page)
                    {summaryChanges && (
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        {summaryChanges}
                      </span>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onCustomizeSummary}
                    className="gap-2 text-xs"
                  >
                    <IconAdjustments className="size-3.5 text-muted-foreground" />
                    Customize summary…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={onDownloadCostingCsv}
                    className="gap-2 text-xs"
                  >
                    <IconTable className="size-3.5 text-muted-foreground" />
                    Job costing CSV
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Send / status-sensitive primary CTA. */}
              {quote.status !== "sent" && (
                <Button
                  size="sm"
                  onClick={() => void onSendQuote()}
                  disabled={sending}
                  className="h-8 px-3 gap-1.5 text-xs"
                >
                  <IconSend className="size-3.5" />
                  {sending ? "Sending…" : "Send"}
                </Button>
              )}

              {/*
                Record outcome — where Send used to be, once Send has been
                pressed. Gated on `sentAt` rather than on `status === "sent"`:
                the two are set together today, but `sentAt` is the fact the
                outcome is about, and an outcome on a quote nobody sent is
                meaningless (the server refuses it too).

                Beside Send on purpose. This is the page somebody is on when
                they hear the news, and one click from where they already are
                is the only thing that makes recording an outcome a habit —
                three columns on their own do not.
              */}
              {quote.sentAt && (
                <Button
                  size="sm"
                  variant={quote.outcome ? "outline" : "default"}
                  onClick={onRecordOutcome}
                  title={
                    quote.outcome
                      ? "Change what was recorded, or reopen this quote"
                      : "Record whether the customer accepted, declined or went quiet"
                  }
                  className="h-8 px-3 gap-1.5 text-xs"
                >
                  {quote.outcome ? (
                    <>
                      <OutcomeGlyph outcome={quote.outcome} />
                      {OUTCOME_LABEL[quote.outcome]}
                    </>
                  ) : (
                    <>
                      <IconClockQuestion className="size-3.5" />
                      Record outcome
                    </>
                  )}
                </Button>
              )}

              {/* Back to the New Project form this quote was built from.
               * Shown for EVERY status, including "sent": a sent quote used to
               * have no route back to its own form at all, which is the whole
               * complaint this button exists to fix. The form itself warns
               * before rebuilding a quote the customer has already seen.
               * Plain `title` rather than a Tooltip: this app's Base UI
               * TooltipTrigger renders its own <button>, so wrapping another
               * Button in it nests two buttons (see routes/AGENTS.md #33). */}
              <Button
                size="sm"
                variant="outline"
                onClick={onEditIntake}
                title="Go back to the New Project form and rebuild this quote"
                className="h-8 px-3 gap-1.5 text-xs"
              >
                <IconTable className="size-3.5" />
                Edit Form
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  navigate({
                    to: "/takeoff/$projectId",
                    params: { projectId: String(project.id) },
                    search: { run: undefined, setup: undefined },
                  })
                }
                title="Read drawing PDFs into a reviewable estimate"
                className="h-8 px-3 gap-1.5 text-xs"
              >
                <IconRulerMeasure className="size-3.5" />
                Drawing history
              </Button>

              {quote.status !== "sent" && (
                <LibraryUpdateButton
                  projectId={project.id}
                  className="h-8 px-3 gap-1.5 text-xs"
                />
              )}

              {/* Edit button */}
              {quote.status !== "sent" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onStartEdit}
                  className="h-8 px-3 gap-1.5 text-xs"
                >
                  <IconEdit className="size-3.5" />
                  Edit
                </Button>
              )}

              {/* More actions (⋯) */}
              <DropdownMenu>
                <UITooltip>
                  <TooltipTrigger
                    render={
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 w-8 p-0 text-muted-foreground"
                            aria-label="More actions"
                          />
                        }
                      />
                    }
                  >
                    <IconDotsVertical className="size-4" />
                  </TooltipTrigger>
                  <TooltipContent>More actions</TooltipContent>
                </UITooltip>
                <DropdownMenuContent align="end" className="w-52">
                  {/* Same action as the toolbar button — repeated here because
                   * this menu is where people look for "what else can I do
                   * with this quote". */}
                  <DropdownMenuItem
                    onClick={onEditIntake}
                    className="gap-2 text-xs"
                  >
                    <IconTable className="size-3.5 text-muted-foreground" />
                    Edit project form
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      navigate({
                        to: "/takeoff/$projectId",
                        params: { projectId: String(project.id) },
                        search: { run: undefined, setup: undefined },
                      })
                    }
                    className="gap-2 text-xs"
                  >
                    <IconRulerMeasure className="size-3.5 text-muted-foreground" />
                    Drawing history
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      navigate({
                        to: "/lumen/$projectId",
                        params: { projectId: String(project.id) },
                      })
                    }
                    className="gap-2 text-xs"
                  >
                    <IconBolt className="size-3.5 text-muted-foreground" />
                    Open in Lumen AI
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onHistory}
                    className="gap-2 text-xs"
                  >
                    <IconHistory className="size-3.5 text-muted-foreground" />
                    Version history
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onAuditLog}
                    className="gap-2 text-xs"
                  >
                    <IconClipboardList className="size-3.5 text-muted-foreground" />
                    Audit log
                    {pendingCount > 0 && (
                      <span className="ml-auto text-[10px] rounded-full bg-amber-500 text-white px-1.5 py-0.5 font-bold">
                        {pendingCount}
                      </span>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={onDuplicate}
                    className="gap-2 text-xs"
                  >
                    <IconCopy className="size-3.5 text-muted-foreground" />
                    Copy project
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {quote.status === "draft" && (
                    <DropdownMenuItem
                      onClick={() => saveLaterMut.mutate()}
                      className="gap-2 text-xs"
                      disabled={saveLaterMut.isPending}
                    >
                      <IconBookmark className="size-3.5 text-muted-foreground" />
                      Save for later
                    </DropdownMenuItem>
                  )}
                  {quote.status === "draft" && (
                    <DropdownMenuItem
                      onClick={() => setFlagOpen(true)}
                      className="gap-2 text-xs text-amber-700 focus:text-amber-700"
                    >
                      <IconFlag className="size-3.5" />
                      Flag for approval
                    </DropdownMenuItem>
                  )}
                  {/* Unlocking a flagged quote cancels the approval request. */}
                  {quote.status === "flagged" && (
                    <DropdownMenuItem
                      onClick={() => reopenMut.mutate()}
                      disabled={reopenMut.isPending}
                      className="gap-2 text-xs"
                    >
                      <IconEdit className="size-3.5 text-muted-foreground" />
                      {reopenMut.isPending
                        ? "Unlocking…"
                        : "Unlock for editing"}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setDeleteOpen(true)}
                    className="gap-2 text-xs text-destructive focus:text-destructive"
                  >
                    <IconTrash className="size-3.5" />
                    Delete project
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>

      {/* Delete project confirm dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete project?</DialogTitle>
            <DialogDescription>
              This will permanently delete <strong>{project.name}</strong> and
              all associated quotes, line items, and files. This cannot be
              undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={deleteMut.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteMut.mutate()}
              disabled={deleteMut.isPending}
              className="gap-1.5"
            >
              <IconTrash className="size-3.5" />
              {deleteMut.isPending ? "Deleting…" : "Yes, delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Flag for approval dialog */}
      <Dialog open={flagOpen} onOpenChange={setFlagOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Flag for approval</DialogTitle>
            <DialogDescription>
              Add an optional note for the reviewer, then submit for owner
              review.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="flag-note">Note (optional)</Label>
            <Textarea
              id="flag-note"
              rows={3}
              placeholder="Anything the reviewer should know…"
              value={flagNote}
              onChange={(e) => setFlagNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFlagOpen(false)}>
              Cancel
            </Button>
            <Button
              className="gap-1.5 text-amber-700 border-amber-200 bg-amber-50 hover:bg-amber-100"
              variant="outline"
              onClick={() => flagMut.mutate(flagNote)}
              disabled={flagMut.isPending}
            >
              <IconFlag className="size-4" />
              {flagMut.isPending ? "Flagging…" : "Submit for review"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// DocHeader
// ─────────────────────────────────────────────────────────────────────────────

function DocHeader({
  project,
  quote,
  settings,
  headerAssets,
}: {
  project: Project;
  quote: Quote;
  settings: QuotePageData["settings"];
  /** Brand images the page has already loaded, by role. */
  headerAssets?: Record<string, HeaderAsset | null>;
}) {
  const {
    editing,
    editedQuote,
    setEditedQuote,
    editedProject,
    editedHeaderFields,
    headerCustomized,
    setEditedHeaderFields,
    resetHeaderToWorkspace,
  } = useEdit();
  const [headerDialogOpen, setHeaderDialogOpen] = useState(false);

  /**
   * The header is a list of lines in three declared slots now
   * (`@/lib/documentHeader`) — this quote's own if it has one, else the
   * workspace default. In edit mode it is the draft list, so the document
   * previews the change as it is made.
   */
  const saved = effectiveHeaderDocument(
    settings.headerFields,
    quote.headerFields,
  );
  const fields = editing ? editedHeaderFields : saved.fields;
  const headerContext: HeaderContext = {
    estimatorEmail: editing ? editedQuote.estimatorEmail : quote.estimatorEmail,
    estimatorName: editing ? editedQuote.estimatorName : quote.estimatorName,
    quoteNumber: quote.quoteNumber,
    customer: editing ? editedProject.customer : project.customer,
  };

  return (
    <div className="flex flex-col gap-2">
      {/* In edit mode the lines themselves are editable, in the same editor
          Settings uses — but against THIS quote. Above the header rather than
          inside it, so no slot has to make room for a button. */}
      {editing && (
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 gap-1.5 text-xs"
            onClick={() => setHeaderDialogOpen(true)}
          >
            <IconPencil className="size-3.5" />
            Edit header lines
          </Button>
          <span className="text-[11px] text-muted-foreground">
            {headerCustomized
              ? "Customized for this quote"
              : "Using workspace default"}
          </span>
        </div>
      )}

      <QuoteHeaderDialog
        open={headerDialogOpen}
        onOpenChange={setHeaderDialogOpen}
        fields={editedHeaderFields}
        onChange={setEditedHeaderFields}
        context={headerContext}
        customized={headerCustomized}
        onUseWorkspaceDefault={resetHeaderToWorkspace}
      />

      {/* The header itself: slots and blocks, painted by the shared switch in
          `@/components/quote/document-header`. This file no longer decides
          what goes where — only what the meta column says. */}
      <DocumentHeader
        fields={fields}
        layout={saved.layout}
        context={headerContext}
        assets={headerAssets}
        meta={
          <div className="text-right space-y-1">
            <p className="text-2xl font-bold tracking-tight text-foreground">
              QUOTE
            </p>
            <p className="text-xs text-muted-foreground">
              #{" "}
              <span className="font-mono font-medium text-foreground">
                {quote.quoteNumber}
              </span>
            </p>
            <p className="text-xs text-muted-foreground">
              Date: {fmtDate(quote.createdAt)}
            </p>
            <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
              <span>Valid until:</span>
              {editing ? (
                <Input
                  type="date"
                  className="h-6 w-36 text-xs px-1"
                  value={editedQuote.validUntil}
                  onChange={(e) => setEditedQuote("validUntil", e.target.value)}
                />
              ) : (
                <span>{fmtDate(quote.validUntil)}</span>
              )}
            </div>
            <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
              <span>Estimator:</span>
              {editing ? (
                <Input
                  className="h-6 w-32 text-xs px-1"
                  value={editedQuote.estimatorName}
                  onChange={(e) =>
                    setEditedQuote("estimatorName", e.target.value)
                  }
                />
              ) : (
                <span>{quote.estimatorName ?? "—"}</span>
              )}
            </div>
            {/* The email prints in the letterhead on the left, so it is edited
            here where the rest of the header is edited. */}
            {editing && (
              <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
                <span>Estimator email:</span>
                <Input
                  type="email"
                  className="h-6 w-48 text-xs px-1"
                  placeholder="you@company.com"
                  value={editedQuote.estimatorEmail}
                  onChange={(e) =>
                    setEditedQuote("estimatorEmail", e.target.value)
                  }
                />
              </div>
            )}
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                project.model === "turnkey"
                  ? "bg-blue-50 text-blue-700 border-blue-200"
                  : "bg-muted text-muted-foreground border-border"
              }`}
            >
              {project.model === "turnkey" ? (
                <IconPackage className="size-3" />
              ) : (
                <IconTool className="size-3" />
              )}
              {project.model === "turnkey" ? "Turnkey" : "Labor-only"}
            </span>
          </div>
        }
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ProjectInfoSection
// ─────────────────────────────────────────────────────────────────────────────

function ProjectInfoSection({ project }: { project: Project }) {
  const { editing, editedProject, setEditedProject } = useEdit();

  const ep = editedProject;
  const p = project;

  return (
    <DocSection title="Project Information">
      <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm">
        <div className="flex items-start gap-2">
          <IconBuilding className="size-3.5 text-muted-foreground mt-1 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
              Customer
            </p>
            <EditText
              value={editing ? ep.customer : (p.customer ?? "")}
              onChange={(v) => setEditedProject("customer", v)}
              className="font-medium text-sm"
            />
          </div>
        </div>
        <div className="flex items-start gap-2">
          <IconUser className="size-3.5 text-muted-foreground mt-1 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
              Contact
            </p>
            <EditText
              value={editing ? ep.contactPerson : (p.contactPerson ?? "")}
              onChange={(v) => setEditedProject("contactPerson", v)}
              className="font-medium text-sm"
              placeholder="Contact person"
            />
          </div>
        </div>
        <div className="flex items-start gap-2">
          <IconMail className="size-3.5 text-muted-foreground mt-1 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
              Email
            </p>
            <EditText
              value={editing ? ep.contactEmail : (p.contactEmail ?? "")}
              onChange={(v) => setEditedProject("contactEmail", v)}
              className="font-medium text-sm"
              placeholder="contact@example.com"
            />
          </div>
        </div>
        <div className="flex items-start gap-2">
          <IconMapPin className="size-3.5 text-muted-foreground mt-1 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
              Site
            </p>
            {editing ? (
              <div className="space-y-1">
                <Input
                  className="h-7 text-xs px-2"
                  value={ep.address}
                  placeholder="Street address"
                  onChange={(e) => setEditedProject("address", e.target.value)}
                />
                <div className="flex gap-1">
                  <Input
                    className="h-7 text-xs px-2 flex-1"
                    value={ep.city}
                    placeholder="City"
                    onChange={(e) => setEditedProject("city", e.target.value)}
                  />
                  <Input
                    className="h-7 text-xs px-2 w-12"
                    value={ep.state}
                    placeholder="IL"
                    onChange={(e) => setEditedProject("state", e.target.value)}
                  />
                </div>
              </div>
            ) : (
              <p className="font-medium">
                {p.address}, {p.city}, {p.state}
              </p>
            )}
          </div>
        </div>
        <div>
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
            Building type
          </p>
          <EditText
            value={editing ? ep.buildingType : (p.buildingType ?? "")}
            onChange={(v) => setEditedProject("buildingType", v)}
            className="font-medium text-sm"
            placeholder="Office, Retail…"
          />
        </div>
        <div>
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
            Utility
          </p>
          <EditText
            value={editing ? ep.utilityCompany : (p.utilityCompany ?? "")}
            onChange={(v) => setEditedProject("utilityCompany", v)}
            className="font-medium text-sm"
            placeholder="ComEd"
          />
        </div>
        <div className="col-span-2">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
            Scope
          </p>
          <EditText
            value={editing ? ep.scope : (p.scope ?? "")}
            onChange={(v) => setEditedProject("scope", v)}
            className="font-medium text-sm"
            placeholder="Interior LED Retrofit…"
          />
        </div>
      </div>
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ScopeSection
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The Scope of Work narrative.
 *
 * A quote whose `scopeText` has been written by hand (or by the AI content
 * generator) always wins; otherwise this falls back to the standard wording
 * derived from the project. Every renderer — the on-screen document, the
 * one-page summary and both PDFs — goes through here so they cannot disagree.
 */
function ScopeSection({
  project,
  summary,
  activeItems,
  scopeText,
  presentation,
  jurisdictionClause,
}: {
  project: Project;
  summary: ReturnType<typeof computeQuote>;
  activeItems: LineItem[];
  /** Saved narrative (`quotes.scopeText`); blank falls back to the standard wording. */
  scopeText: string | null;
  presentation: ProposalPresentation;
  /** The workspace's compliance sentence, for text generated here. */
  jurisdictionClause: string;
}) {
  const { editing, editedQuote, setEditedQuote } = useEdit();
  const fixtureQty = activeItems
    .filter((li) => countsAsFixture(li))
    .reduce((s, li) => s + Number(li.qty ?? 0), 0);
  const loadReduction = loadReductionStat(summary);
  const { stats } = buildSummaryScope({
    presentation,
    narrative: "",
    fixtureCount: INT.format(fixtureQty),
    loadReduction: loadReduction.value,
    loadReductionNote: loadReduction.note,
    projectModel: project.model,
  });

  return (
    <DocSection title="Scope of Work">
      {editing ? (
        <Textarea
          className="text-sm leading-relaxed min-h-[100px] resize-y"
          value={editedQuote.scopeText}
          onChange={(e) => setEditedQuote("scopeText", e.target.value)}
          placeholder="Describe the scope of work…"
        />
      ) : (
        <DocText
          text={resolveScopeText(project, scopeText, jurisdictionClause)}
        />
      )}
      {/* Built from the shared model so the on-screen document, the full PDF
          and the summary all hide the same figures — the whole point of
          "remove it from this quote". */}
      {stats.length > 0 && (
        <div
          className="grid gap-4 text-sm"
          style={{
            gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))`,
          }}
        >
          {stats.map((stat) => (
            <div key={stat.key} className="rounded-lg bg-muted/50 px-4 py-3">
              <p className="flex items-center gap-1 text-[10px] text-muted-foreground uppercase tracking-wide mb-1">
                {stat.label}
                {STAT_HELP[stat.key] && (
                  <InfoHint text={STAT_HELP[stat.key]} label={stat.label} />
                )}
              </p>
              <p className="font-bold text-lg">{stat.value}</p>
              {stat.note && (
                <p className="mt-0.5 text-[10px] text-amber-700 leading-tight">
                  {stat.note}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </DocSection>
  );
}

/** Explanations keyed by row, so a renamed row keeps the right one. */
const STAT_HELP: Record<string, string | undefined> = {
  showFixtureCount: QUOTE_HELP.fixtureCount,
  showLoadReduction: QUOTE_HELP.loadReduction,
  showProjectModel: QUOTE_HELP.projectModel,
};

// ─────────────────────────────────────────────────────────────────────────────
// FixtureSection — with remove buttons in edit mode (Feature 2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Rollup of the custom columns captured at intake (New Project form) for
 * internal use — e.g. incentive/recycling/location formulas. One line per
 * fixture row that has at least one non-empty value, right below the main
 * fixture table. Intentionally omitted from the client-facing Summary PDF.
 *
 * **Shown while editing as well as in the document.** It used to be
 * `!editing`, which is the mirror image of the material-column defect: the
 * two views showed different information, so a value could be on the page
 * in one and absent in the other with nothing saying so. These columns are
 * genuinely not editable here — the sheet's layout belongs to the intake
 * form — so the editing view says that in words rather than by vanishing.
 */
function CustomColumnsFootnote({
  items,
  sheetColumns,
  colSpan,
  editing = false,
}: {
  items: (LineItem | VirtualLineItem)[];
  /** The WHOLE sheet layout, so the formula chips read like the sheet's. */
  sheetColumns: SheetColumn[];
  colSpan: number;
  /** Adds the note explaining why these cannot be changed from here. */
  editing?: boolean;
}) {
  const customColumns = additionalColumns(sheetColumns);
  const references = formulaReferences(sheetColumns);
  const rows = items
    .map((li) => {
      const fields = parseCustomFields(li.customFields);
      const parts = customColumns
        .map((col) => {
          const raw = fields[col.key];
          if (raw === undefined || raw === null || raw === "") return null;
          return `${col.label}: ${formatCellValue(raw, col, fmtCurrency)}`;
        })
        .filter((p): p is string => !!p);
      return parts.length > 0
        ? { id: li.id, description: li.description, parts }
        : null;
    })
    .filter(
      (r): r is { id: number; description: string; parts: string[] } => !!r,
    );

  if (rows.length === 0) return null;

  return (
    <tr className="border-t bg-muted/10">
      <td colSpan={colSpan} className="py-2 px-3">
        <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-1">
          Additional Columns (internal)
          {editing && (
            <span className="ml-2 font-normal normal-case tracking-normal text-muted-foreground/80">
              — not editable here; change them on the project form
            </span>
          )}
        </p>
        <div className="space-y-0.5">
          {rows.map((r) => (
            <p key={r.id} className="text-[11px] text-muted-foreground">
              <span className="font-medium text-foreground">
                {r.description}:
              </span>{" "}
              {r.parts.join(" · ")}
            </p>
          ))}
        </div>
        {/* What each of these columns actually is, in the same editor the
         * sheet uses — read-only here, because this page shows the quote and
         * the sheet's layout belongs to the intake form. It means the formula
         * behind a column can be checked without reopening that form.
         * Never printed. */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1 print:hidden">
          {customColumns.map((col) => (
            <Popover key={col.key}>
              <PopoverTrigger
                aria-label={`How ${col.label || "this column"} is worked out`}
                className="rounded-md border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
              >
                {col.label || col.key}
                {col.type === "formula" && (
                  <IconFunction className="ml-1 inline size-3 text-primary" />
                )}
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80">
                <ColumnEditor
                  column={col}
                  references={references}
                  onChange={() => {}}
                  readOnly
                />
              </PopoverContent>
            </Popover>
          ))}
        </div>
      </td>
    </tr>
  );
}

/**
 * Read-only rollup of the per-line internal notes captured at intake (New
 * Project form, note icon on each costing row). Same treatment as
 * `CustomColumnsFootnote`: view-mode only, and intentionally omitted from the
 * client-facing Summary PDF — these are internal remarks, not quote content.
 */
function LineNotesFootnote({
  items,
  colSpan,
}: {
  items: (LineItem | VirtualLineItem)[];
  colSpan: number;
}) {
  const rows = items
    .map((li) => {
      const note = li.notes?.trim();
      return note ? { id: li.id, description: li.description, note } : null;
    })
    .filter((r): r is { id: number; description: string; note: string } => !!r);

  if (rows.length === 0) return null;

  return (
    <tr className="border-t bg-muted/10">
      <td colSpan={colSpan} className="py-2 px-3">
        <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-1">
          Line Notes (internal)
        </p>
        <div className="space-y-0.5">
          {rows.map((r) => (
            <p
              key={r.id}
              className="text-[11px] text-muted-foreground whitespace-pre-wrap"
            >
              <span className="font-medium text-foreground">
                {r.description}:
              </span>{" "}
              {r.note}
            </p>
          ))}
        </div>
      </td>
    </tr>
  );
}

function FixtureSection({
  isTurnkey,
  summary,
  activeItems,
  pendingCtx,
  proposedItems,
  proposedSummary,
  sheetColumns = [],
}: {
  isTurnkey: boolean;
  summary: ReturnType<typeof computeQuote>;
  activeItems: LineItem[];
  pendingCtx?: PendingCtx;
  proposedItems?: VirtualLineItem[];
  proposedSummary?: ReturnType<typeof computeQuote>;
  /** Extra columns defined at intake (New Project form) — shown read-only, internal use only. */
  sheetColumns?: SheetColumn[];
}) {
  const {
    editing,
    editedItems,
    updateItemNumeric,
    updateItemText,
    removeItem,
  } = useEdit();
  // Cells a Lumen draft hasn't been given yet: the stored 0 is NOT a value.
  const unknownCells = useContext(UnknownCellsContext);
  const hasPending =
    !editing && (pendingCtx?.hasPending ?? false) && !!proposedItems;
  const displayItems: (LineItem | VirtualLineItem)[] = editing
    ? editedItems
    : hasPending
      ? (proposedItems ?? activeItems)
      : activeItems;
  const activeSummary =
    hasPending && proposedSummary ? proposedSummary : summary;
  /**
   * Which material columns this view draws — from the shared rule, not from
   * a boolean decided here.
   *
   * It used to be `isTurnkey && editing`, so the sell column existed ONLY
   * while editing: the read-only document, which is the one a person checks
   * before sending, printed material at COST beside a Line Total charging
   * cost × markup, and the row was short by the markup. The old comment
   * here acknowledged that and leaned on the Line Total's hover to explain
   * it — a hover is not available on paper and is not a reconciliation.
   *
   * Read-only now matches the PDF exactly: one Material/ea column at sell,
   * with the same footnote. Editing still shows both, where cost is what
   * you type and sell is what it becomes.
   */
  const view: FixtureTableView = editing
    ? "editing"
    : hasPending
      ? "reviewing"
      : "read-only";
  const moneyColumns = fixtureMoneyColumns(view, isTurnkey);
  const showMaterialCost = moneyColumns.includes("materialCostPer");
  const showMaterialSell = moneyColumns.includes("materialSellPer");
  /**
   * Each row with ITS OWN calc, paired before filtering.
   *
   * These two lists used to be plain filters, and the tables then looked the
   * calc up by the filtered position (`lineCalcs[i]`, `lineCalcs[fxCount+i]`)
   * — correct only while every fixture happens to precede every equipment
   * line. One equipment row in the middle and the next fixture picked up the
   * equipment's calc, failed the `kind` guard and printed $0.00.
   */
  const pairedItems = withLineCalcs(displayItems, activeSummary.lineCalcs);
  const fixtureRows = pairedItems.filter((r) => r.item.kind === "fixture");
  const equipmentRows = pairedItems.filter((r) => r.item.kind === "equipment");
  const fixtureItems = fixtureRows.map((r) => r.item);
  const equipmentItems = equipmentRows.map((r) => r.item);

  return (
    <DocSection title="Fixture Schedule &amp; Cost Breakdown">
      {/* Fixture rows */}
      {fixtureItems.length === 0 ? (
        <p className="text-sm text-muted-foreground">No fixture rows.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="text-left py-2 px-3 font-semibold text-muted-foreground">
                  Existing Fixture
                </th>
                <th className="text-left py-2 px-3 font-semibold text-muted-foreground">
                  LED Retrofit
                </th>
                <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                  Qty
                </th>
                {/* Column order follows the formula the Line Total tooltip
                    states: Labor + Material sell + Recycling + Misc. */}
                <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                  Labor/ea
                </th>
                {showMaterialCost && (
                  <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      Material cost/ea
                      <InfoHint
                        text={materialCostHelp(fixtureRows)}
                        label="Material cost/ea"
                      />
                    </span>
                  </th>
                )}
                {showMaterialSell && (
                  <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      {/* "Material/ea" when it is the only material column,
                          which is what the PDF calls it. "sell" earns its
                          place only beside a cost column. */}
                      {showMaterialCost ? "Material sell/ea" : "Material/ea"}
                      <InfoHint
                        text={materialSellHelp(fixtureRows)}
                        label={
                          showMaterialCost ? "Material sell/ea" : "Material/ea"
                        }
                      />
                    </span>
                  </th>
                )}
                <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                  Recycling/ea
                </th>
                <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                  Misc/ea
                </th>
                <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                  Line Total
                </th>
                {editing && (
                  <th className="print:hidden w-9 sticky right-0 bg-muted/40" />
                )}
              </tr>
            </thead>
            <tbody>
              {fixtureRows.map(({ item: li, calc: rowCalc }) => {
                const calc = rowCalc?.kind === "fixture" ? rowCalc : null;
                const lineTotal = calc?.lineTotal ?? 0;
                const vli = li as VirtualLineItem;
                const pendingStatus = vli._pendingStatus;
                const rowCls = cn(
                  "border-b last:border-0",
                  pendingStatus === "removed"
                    ? "bg-red-50 opacity-60"
                    : pendingStatus === "added"
                      ? "bg-emerald-50"
                      : pendingStatus === "modified"
                        ? "bg-amber-50/50"
                        : "hover:bg-muted/20",
                );
                return (
                  <tr key={li.id} className={rowCls}>
                    <td className="py-2 px-3">
                      {editing ? (
                        <Input
                          className="h-6 text-xs px-1 w-48"
                          value={li.description}
                          onChange={(e) =>
                            updateItemText(li.id, "description", e.target.value)
                          }
                        />
                      ) : (
                        <span
                          className={cn(
                            pendingStatus === "removed" && "line-through",
                          )}
                        >
                          {li.description}
                          {pendingStatus === "added" && (
                            <span className="ml-1.5 text-[9px] font-bold uppercase tracking-wide text-emerald-700 bg-emerald-100 px-1 py-0.5 rounded">
                              new
                            </span>
                          )}
                          {pendingStatus === "removed" && (
                            <span className="ml-1.5 text-[9px] font-bold uppercase tracking-wide text-red-700 bg-red-100 px-1 py-0.5 rounded">
                              removing
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-muted-foreground">
                      {editing ? (
                        <Input
                          className="h-6 text-xs px-1 w-44"
                          value={li.ledRetrofit ?? ""}
                          placeholder="LED retrofit spec"
                          onChange={(e) =>
                            updateItemText(li.id, "ledRetrofit", e.target.value)
                          }
                        />
                      ) : (
                        (li.ledRetrofit ?? "—")
                      )}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {editing ? (
                        <Input
                          type="number"
                          min="0"
                          className="h-6 w-16 text-xs px-1 text-right"
                          value={li.qty}
                          onChange={(e) =>
                            updateItemNumeric(
                              li.id,
                              "qty",
                              Number(e.target.value),
                            )
                          }
                        />
                      ) : unknownCells.has(`${li.sheetRowId}:qty`) ? (
                        <NotProvided />
                      ) : (
                        <DiffCell
                          lineItemId={li.id}
                          field="qty"
                          currentDisplay={li.qty}
                          pendingCtx={hasPending ? pendingCtx : undefined}
                        />
                      )}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {editing ? (
                        <EditableNumber
                          value={Number(li.laborCostPer ?? 0)}
                          onChange={(v) =>
                            updateItemNumeric(li.id, "laborCostPer", v)
                          }
                          prefix="$"
                        />
                      ) : unknownCells.has(`${li.sheetRowId}:laborCostPer`) ? (
                        <NotProvided />
                      ) : (
                        <DiffCell
                          lineItemId={li.id}
                          field="laborCostPer"
                          currentDisplay={`$${Number(li.laborCostPer ?? 0).toFixed(2)}`}
                          prefix="$"
                          pendingCtx={hasPending ? pendingCtx : undefined}
                        />
                      )}
                    </td>
                    {showMaterialCost && (
                      <td className="py-2 px-3 text-right tabular-nums">
                        {editing ? (
                          <EditableNumber
                            value={Number(li.materialCostPer ?? 0)}
                            onChange={(v) =>
                              updateItemNumeric(li.id, "materialCostPer", v)
                            }
                            prefix="$"
                          />
                        ) : // Reviewing a staged proposal: this is the cell
                        // that strikes the old cost through and shows the
                        // proposed one.
                        unknownCells.has(`${li.sheetRowId}:materialCostPer`) ? (
                          <NotProvided />
                        ) : (
                          <DiffCell
                            lineItemId={li.id}
                            field="materialCostPer"
                            currentDisplay={`$${Number(li.materialCostPer ?? 0).toFixed(2)}`}
                            prefix="$"
                            pendingCtx={hasPending ? pendingCtx : undefined}
                          />
                        )}
                      </td>
                    )}
                    {/* Always derived: cost × the sheet's markup. Editing it
                        here would have to back-solve one of the two. In
                        read-only this is the ONLY material column, because
                        it is the figure the Line Total beside it charges. */}
                    {showMaterialSell && (
                      <td
                        className={cn(
                          "py-2 px-3 text-right tabular-nums",
                          showMaterialCost && "text-muted-foreground",
                        )}
                      >
                        {calc ? fmtCurrency(calc.materialSellPer) : "—"}
                      </td>
                    )}
                    <td className="py-2 px-3 text-right tabular-nums">
                      {editing ? (
                        <EditableNumber
                          value={Number(li.recyclingCostPer ?? 0)}
                          onChange={(v) =>
                            updateItemNumeric(li.id, "recyclingCostPer", v)
                          }
                          prefix="$"
                        />
                      ) : (
                        <DiffCell
                          lineItemId={li.id}
                          field="recyclingCostPer"
                          currentDisplay={`$${Number(li.recyclingCostPer ?? 0).toFixed(2)}`}
                          prefix="$"
                          pendingCtx={hasPending ? pendingCtx : undefined}
                        />
                      )}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">
                      {editing ? (
                        <EditableNumber
                          value={Number(li.miscCostPer ?? 0)}
                          onChange={(v) =>
                            updateItemNumeric(li.id, "miscCostPer", v)
                          }
                          prefix="$"
                        />
                      ) : (
                        <DiffCell
                          lineItemId={li.id}
                          field="miscCostPer"
                          currentDisplay={`$${Number(li.miscCostPer ?? 0).toFixed(2)}`}
                          prefix="$"
                          pendingCtx={hasPending ? pendingCtx : undefined}
                        />
                      )}
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums font-medium">
                      <span className="inline-flex items-center gap-1">
                        {calc?.hasOverride && (
                          <span
                            title="Priced by a formula on the costing sheet"
                            className="text-amber-600 font-bold"
                          >
                            *
                          </span>
                        )}
                        {fmtCurrency(lineTotal)}
                        {[...unknownCells].some((k) =>
                          k.startsWith(`${li.sheetRowId}:`),
                        ) && (
                          <span className="text-[10px] font-normal text-muted-foreground">
                            provisional
                          </span>
                        )}
                        {calc && (
                          <InfoHint
                            text={lineTotalBreakdown(calc, Number(li.qty ?? 0))}
                            label="Line Total"
                          />
                        )}
                      </span>
                    </td>
                    {editing && (
                      <td className="py-2 px-1 print:hidden sticky right-0 bg-card">
                        <button
                          type="button"
                          onClick={() => removeItem(li.id)}
                          title="Remove this row"
                          className="flex items-center justify-center size-6 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                        >
                          <IconCircleMinus className="size-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
              {sheetColumns.length > 0 && (
                <CustomColumnsFootnote
                  items={fixtureItems}
                  sheetColumns={sheetColumns}
                  colSpan={isTurnkey ? 9 : 7}
                  editing={editing}
                />
              )}
              {!editing && (
                <LineNotesFootnote
                  items={fixtureItems}
                  colSpan={isTurnkey ? 9 : 7}
                />
              )}
            </tbody>
          </table>
          {/* The same sentence the PDF prints under the same table, from the
              same builder — so the two cannot come to describe different
              columns, which is how the screen ended up explaining itself in
              a hover while the PDF explained itself in print. */}
          <p className="mt-2 text-[10px] leading-snug text-muted-foreground">
            {fixtureTableFootnote({
              view,
              isTurnkey,
              hasOverrides: fixtureRows.some(
                (r) => r.calc?.kind === "fixture" && r.calc.hasOverride,
              ),
              anyRounds: fixtureRows.some(
                ({ item, calc }) =>
                  calc?.kind === "fixture" &&
                  roundingShows(calc, Number(item.qty ?? 0)),
              ),
            })}
          </p>
        </div>
      )}

      {/* Equipment rows */}
      {equipmentItems.length > 0 && (
        <>
          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground mt-2">
            Equipment &amp; Special Items
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="text-left py-2 px-3 font-semibold text-muted-foreground">
                    Description
                  </th>
                  <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                    Qty
                  </th>
                  <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                    Unit Price
                  </th>
                  <th className="text-right py-2 px-3 font-semibold text-muted-foreground">
                    Line Total
                  </th>
                  {editing && (
                    <th className="print:hidden w-9 sticky right-0 bg-muted/40" />
                  )}
                </tr>
              </thead>
              <tbody>
                {equipmentRows.map(({ item: li, calc: rowCalc }) => {
                  const lineTotal =
                    rowCalc?.kind === "equipment" ? rowCalc.lineTotal : 0;
                  let breakdown: { label: string; amount: number }[] | null =
                    null;
                  try {
                    const raw = li.equipmentBreakdown
                      ? JSON.parse(li.equipmentBreakdown)
                      : null;
                    breakdown =
                      Array.isArray(raw) && raw.length > 0 ? raw : null;
                  } catch {
                    breakdown = null;
                  }
                  return (
                    <Fragment key={li.id}>
                      <tr className="border-b last:border-0 hover:bg-muted/20">
                        <td className="py-2 px-3">
                          {editing ? (
                            <Input
                              className="h-6 text-xs px-1 w-48"
                              value={li.description}
                              onChange={(e) =>
                                updateItemText(
                                  li.id,
                                  "description",
                                  e.target.value,
                                )
                              }
                            />
                          ) : (
                            li.description
                          )}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {editing ? (
                            <Input
                              type="number"
                              min="0"
                              className="h-6 w-16 text-xs px-1 text-right"
                              value={li.qty}
                              onChange={(e) =>
                                updateItemNumeric(
                                  li.id,
                                  "qty",
                                  Number(e.target.value),
                                )
                              }
                            />
                          ) : (
                            `${li.qty}${li.unit ? ` ${li.unit}` : ""}`
                          )}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums">
                          {!editing && li.unitPrice === null ? (
                            <Badge variant="outline">Price unresolved</Badge>
                          ) : breakdown ? (
                            editing ? (
                              // Mirror EditableNumber's edit-mode layout exactly
                              // (same flex row, $ prefix, and h-7/w-24/px-2 box)
                              // so this derived, non-editable value lines up
                              // with every other row's real input box instead
                              // of sitting flush-right as plain text.
                              <div
                                className="flex items-center justify-end gap-0.5"
                                title="Computed from the itemized breakdown below"
                              >
                                <span className="text-xs text-muted-foreground">
                                  $
                                </span>
                                <span className="h-7 w-24 inline-flex items-center px-2 text-xs tabular-nums rounded-md border border-transparent bg-muted/50 text-muted-foreground">
                                  {Number(li.unitPrice ?? 0).toFixed(2)}
                                </span>
                              </div>
                            ) : (
                              <span title="Computed from the itemized breakdown below">
                                {fmtCurrency(Number(li.unitPrice ?? 0))}
                              </span>
                            )
                          ) : (
                            <EditableNumber
                              value={Number(li.unitPrice ?? 0)}
                              onChange={(v) =>
                                updateItemNumeric(li.id, "unitPrice", v)
                              }
                              prefix="$"
                            />
                          )}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums font-medium">
                          {li.unitPrice === null ? "—" : fmtCurrency(lineTotal)}
                        </td>
                        {editing && (
                          <td className="py-2 px-1 print:hidden sticky right-0 bg-card">
                            <button
                              type="button"
                              onClick={() => removeItem(li.id)}
                              title="Remove this row"
                              className="flex items-center justify-center size-6 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            >
                              <IconCircleMinus className="size-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                      {breakdown && (
                        <tr className="border-b last:border-0 bg-muted/10">
                          <td colSpan={editing ? 5 : 4} className="py-1.5 px-3">
                            <div className="flex flex-wrap gap-x-4 gap-y-1 pl-2 border-l-2 border-border">
                              {breakdown.map((b, bi) => (
                                <span
                                  key={`${li.id}-${b.label}`}
                                  className="flex items-center gap-1 text-[11px] text-muted-foreground"
                                >
                                  {b.label}:
                                  {editing ? (
                                    <Input
                                      type="number"
                                      step="0.01"
                                      className="h-5 w-16 text-[11px] px-1"
                                      value={b.amount}
                                      onChange={(e) => {
                                        const newBreakdown = breakdown!.map(
                                          (item, j) =>
                                            j === bi
                                              ? {
                                                  ...item,
                                                  amount: Number(
                                                    e.target.value,
                                                  ),
                                                }
                                              : item,
                                        );
                                        const newTotal = newBreakdown.reduce(
                                          (s, item) =>
                                            s + (Number(item.amount) || 0),
                                          0,
                                        );
                                        updateItemText(
                                          li.id,
                                          "equipmentBreakdown",
                                          JSON.stringify(newBreakdown),
                                        );
                                        updateItemNumeric(
                                          li.id,
                                          "unitPrice",
                                          Math.round(newTotal * 100) / 100,
                                        );
                                      }}
                                    />
                                  ) : (
                                    <span className="font-medium text-foreground">
                                      {fmtCurrency(b.amount)}
                                    </span>
                                  )}
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TotalsSection
// ─────────────────────────────────────────────────────────────────────────────

/** The plain-English explanation for a money row, by its key. */
const TOTALS_HELP: Record<string, string> = {
  showMaterials: QUOTE_HELP.materials,
  showLabor: QUOTE_HELP.labor,
  showEquipmentRecycling: QUOTE_HELP.equipmentAndRecycling,
  showSubtotal: QUOTE_HELP.subtotal,
  showIncentive: QUOTE_HELP.incentive,
  showPerFixtureIncentive: QUOTE_HELP.perFixtureIncentive,
  showBonus: QUOTE_HELP.bonus,
  preTaxNet: QUOTE_HELP.preTaxNet,
  salesTax: FIELD_HELP.salesTaxPct,
  net: QUOTE_HELP.net,
  showDeposit: QUOTE_HELP.deposit,
};

function TotalsSection({
  isTurnkey,
  summary,
  settings,
  rates,
  proposedSummary,
  presentation,
}: {
  presentation: ProposalPresentation;
  isTurnkey: boolean;
  summary: ReturnType<typeof computeQuote>;
  settings: QuotePageData["settings"];
  /** Which rates are this project's own, so the basis line can say so. */
  rates: RateSource;
  proposedSummary?: ReturnType<typeof computeQuote>;
}) {
  const { editing, editedProject, setEditedProject } = useEdit();
  const hasDelta = !!(proposedSummary && proposedSummary !== summary);
  const shown = proposedSummary ?? summary;
  /**
   * Every row, its wording, its visibility AND its caption come from the
   * shared model — the same call the Proposal Summary and both PDFs make.
   *
   * This section used to hand-write all of that, which is how it ended up
   * printing "5.6 kW reduced × $0.86/W" over a figure that also contained
   * $4,480.00 of per-fixture rebates, and "10% of incentive" under a number
   * the bonus is not 10% of. A renderer decides how a row looks; it must
   * never decide what a row says.
   */
  const finance = buildSummaryFinance({
    presentation,
    isTurnkey,
    summary: shown,
    incentivePerWatt: Number(settings.incentivePerWatt),
    madeInIllinoisBonusPct: Number(settings.madeInIllinoisBonusPct),
    depositPct: Number(settings.depositPct),
    rates,
    formatCurrency: fmtCurrency,
    formatCredit: fmtCredit,
  });

  return (
    <DocSection title="Totals">
      {hasDelta && (
        <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-700 font-medium print:hidden">
          <IconSparkles className="size-3.5 shrink-0" />
          Totals show the <strong>proposed</strong> values. Accept the changes
          to make them permanent.
        </div>
      )}
      {/*
        Sales tax — the one pricing INPUT in this block, and only while the
        document is being edited.

        It sits above the rows rather than inside them because it is not a
        row: the rows below are what the quote says, and this is the rate
        they are calculated from. Blank removes the tax, and the figures
        under it move as it is typed.
      */}
      {editing && (
        <div className="flex items-center justify-end gap-2 print:hidden">
          <label
            htmlFor="quote-sales-tax"
            className="text-[11px] uppercase tracking-wide text-muted-foreground"
          >
            {summary.taxMode === "item" ? "Default sales tax %" : "Sales tax %"}
          </label>
          <InfoHint text={FIELD_HELP.salesTaxPct} label="Sales tax %" />
          <Input
            id="quote-sales-tax"
            type="number"
            min="0"
            max="100"
            step="0.001"
            inputMode="decimal"
            placeholder="None"
            className="h-7 w-24 text-xs px-2 tabular-nums"
            value={editedProject.salesTaxPct}
            onChange={(e) => setEditedProject("salesTaxPct", e.target.value)}
          />
          {salesTaxPctError(editedProject.salesTaxPct) && (
            <span className="text-[11px] text-destructive">
              {salesTaxPctError(editedProject.salesTaxPct)}
            </span>
          )}
        </div>
      )}
      <div className="space-y-1.5 w-full max-w-lg ml-auto text-sm">
        {finance.rows.map((row) => {
          const help = TOTALS_HELP[row.key];
          const isNet = row.kind === "net";
          return (
            <Fragment key={row.key}>
              {row.ruleAbove && <Separator />}
              <div
                className={cn(
                  "flex justify-between gap-8",
                  row.kind === "subtotal" && "font-medium",
                  row.kind === "credit" && "text-emerald-700",
                  (row.kind === "line" || row.kind === "deposit") &&
                    "text-muted-foreground",
                  isNet && "font-bold text-base",
                  isNet && hasDelta && "text-amber-700",
                )}
              >
                <div className={cn(isNet && "shrink-0")}>
                  <span className="flex items-center gap-1">
                    {row.label}
                    {help && <InfoHint text={help} label={row.label} />}
                  </span>
                  {/* The caption is the row's own, built beside its value
                      in `buildSummaryFinance`. Nothing is composed here. */}
                  {row.note && (
                    <p
                      className={cn(
                        "text-[10px] mt-0.5",
                        row.kind === "credit"
                          ? "text-emerald-600/70"
                          : "text-muted-foreground",
                      )}
                    >
                      {row.note}
                      {row.caveat && (
                        <span className="text-amber-700"> · {row.caveat}</span>
                      )}
                    </p>
                  )}
                </div>
                <span className="tabular-nums shrink-0">
                  {isNet &&
                    hasDelta &&
                    proposedSummary &&
                    Math.abs(proposedSummary.net - summary.net) > 0.01 && (
                      <span className="line-through text-muted-foreground font-normal text-sm mr-2">
                        {fmtCurrency(summary.net)}
                      </span>
                    )}
                  {row.value}
                </span>
              </div>
            </Fragment>
          );
        })}
      </div>
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// EnergySavingsSection (turnkey only)
// ─────────────────────────────────────────────────────────────────────────────

/** Styling and help for each energy card, keyed by the shared model's key. */
const ENERGY_CARD_STYLE: Record<
  EnergyStatKey,
  { help: string; accent: string; valueColor: string; icon: string }
> = {
  loadReduced: {
    help: QUOTE_HELP.connectedLoadReduced,
    accent: "bg-amber-500/10 border-amber-500/30",
    valueColor: "text-amber-500",
    icon: "⚡",
  },
  energySaved: {
    help: QUOTE_HELP.energySavedPerYear,
    accent: "bg-sky-500/10 border-sky-500/30",
    valueColor: "text-sky-500",
    icon: "🔋",
  },
  billSavings: {
    help: QUOTE_HELP.billSavingsPerYear,
    accent: "bg-emerald-500/10 border-emerald-500/30",
    valueColor: "text-emerald-500",
    icon: "💰",
  },
  payback: {
    help: QUOTE_HELP.simplePayback,
    accent: "bg-violet-500/10 border-violet-500/30",
    valueColor: "text-violet-500",
    icon: "📅",
  },
};

function EnergySavingsSection({
  summary,
  settings,
  rates,
  presentation,
  isTurnkey,
}: {
  summary: ReturnType<typeof computeQuote>;
  settings: CalcSettings;
  /** Which of the three rates are this project's own. */
  rates: RateSource;
  presentation: ProposalPresentation;
  isTurnkey: boolean;
}) {
  const chartData = [
    { name: "Before", kW: summary.totalWattsBefore / 1000 },
    { name: "After (LED)", kW: summary.totalWattsAfter / 1000 },
  ];
  // The axis scale, so its gridlines are labelled at the precision the span
  // needs — the same decision the PDF's axis makes, from the same helper.
  const chartMaxKw = Math.max(...chartData.map((d) => d.kW), 0);
  /**
   * How much of the fixture schedule these four figures are actually derived
   * from. Every one of them comes out of the same wattage, so the caveat
   * belongs on all four, not just the kW card.
   */
  const coverage = wattageCoverage(summary);
  /**
   * Figure and caption together, from the shared model — the PDF builds the
   * same four cards from the same call, so "at 4,160 hrs/yr" can't be the
   * wording on one and something else on the other.
   */
  const statCards = buildEnergyStats({
    summary,
    energyRatePerKwh: Number(settings.energyRatePerKwh),
    annualOperatingHours: Number(settings.annualOperatingHours),
    rates,
    formatCurrency: fmtCurrency,
  }).map((stat) => ({ ...stat, ...ENERGY_CARD_STYLE[stat.key] }));
  /**
   * The footnote's figures are the Totals section's own incentive rows, so
   * the two cannot state the credit differently. It used to say the whole
   * incentive was earned "at $0.86/W reduced", which was only ever true of
   * part of it.
   */
  const incentiveLines = describeIncentiveRows(
    buildSummaryFinance({
      presentation,
      isTurnkey,
      summary,
      incentivePerWatt: Number(settings.incentivePerWatt),
      madeInIllinoisBonusPct: Number(settings.madeInIllinoisBonusPct),
      depositPct: Number(settings.depositPct),
      rates,
      formatCurrency: fmtCurrency,
      formatCredit: fmtCredit,
    }).rows,
    fmtCurrency,
  );

  return (
    <DocSection title="Energy Savings &amp; Incentives">
      {/* Dark banner wrapper */}
      <div className="rounded-xl bg-[hsl(220,20%,12%)] border border-[hsl(220,15%,22%)] p-4 flex flex-col gap-4">
        {/* Top row: chart + stat cards */}
        <div className="flex flex-col sm:flex-row gap-4 items-stretch min-h-[9rem]">
          {/* Bar chart */}
          <div
            className="w-full sm:w-64 shrink-0 self-stretch flex flex-col"
            style={{ minHeight: "9rem" }}
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} barCategoryGap="35%">
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 10, fill: "#94a3b8" }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "#94a3b8" }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) => formatKwAxis(v, chartMaxKw)}
                  width={62}
                  tickCount={5}
                />
                <Tooltip
                  formatter={(v: number) => [formatKwValue(v)]}
                  contentStyle={{
                    fontSize: 11,
                    background: "#1e2533",
                    border: "1px solid #334155",
                    borderRadius: 6,
                    color: "#e2e8f0",
                  }}
                  cursor={{ fill: "rgba(255,255,255,0.04)" }}
                />
                <Bar dataKey="kW" radius={[4, 4, 0, 0]}>
                  <Cell fill="#64748b" />
                  <Cell fill="#f59e0b" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          {/* Stat cards grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1 auto-rows-fr">
            {statCards.map((card) => (
              <div
                key={card.key}
                className={cn(
                  "rounded-lg border px-3 py-3 flex flex-col justify-start gap-1",
                  card.accent,
                )}
              >
                <p className="flex items-start gap-1 text-[9px] font-bold uppercase tracking-wider text-slate-400 leading-tight min-h-[2em]">
                  {card.label}
                  <InfoHint
                    text={card.help}
                    label={card.label}
                    className="text-slate-400 hover:text-white"
                  />
                </p>
                <p
                  className={cn(
                    "text-xl font-extrabold leading-tight mt-1",
                    card.valueColor,
                  )}
                >
                  {card.value}
                </p>
                <p className="text-[10px] text-slate-500 leading-tight mt-0.5">
                  {card.note}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* How complete the wattage behind all four figures is. Shown before
            the incentive note because it qualifies that too. */}
        {coverage.note && (
          <div className="rounded-lg bg-amber-900/30 border border-amber-700/40 px-3 py-2 text-xs text-amber-100/90 leading-relaxed">
            <span className="font-bold text-amber-300">
              Based on part of the schedule:
            </span>{" "}
            {coverage.note}.{" "}
            {coverage.noneKnown
              ? "No before/after wattage has been entered, so no saving can be estimated yet."
              : "The figures above count only the lines that have before/after wattage — add the rest to see the full saving."}
          </div>
        )}

        {/* Incentive footnote — one line per credit, each stating the sum it
            is made of, taken straight off the Totals rows. */}
        {incentiveLines.length > 0 && (
          <div className="rounded-lg bg-emerald-900/30 border border-emerald-700/40 px-3 py-2 text-xs text-slate-300 leading-relaxed space-y-0.5">
            {incentiveLines.map((line) => (
              <p key={line.label}>
                <span className="font-bold text-white">{line.label}</span>:{" "}
                {line.note} ={" "}
                <span className="font-bold text-emerald-400">{line.value}</span>
              </p>
            ))}
            <p className="text-slate-400">
              Estimates only — final incentive subject to ComEd program
              verification.
            </p>
          </div>
        )}
      </div>
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// EnergySavingsPlaceholder — shown instead of the chart when this scope has
// fixture rows but nets to no reduction.
//
// Two very different situations end up here and the placeholder now tells
// them apart, because the difference decides what anyone should DO about it:
// a relamp with a rated wattage that genuinely doesn't change is finished
// work, while a schedule nobody has entered wattage for is an unfinished
// estimate that will produce a real saving once it is filled in.
// ─────────────────────────────────────────────────────────────────────────────

function EnergySavingsPlaceholder({ summary }: { summary: QuoteSummary }) {
  const coverage = wattageCoverage(summary);
  return (
    <DocSection title="Energy Savings &amp; Incentives">
      <div className="rounded-xl border border-dashed bg-muted/30 px-4 py-5 flex items-start gap-3">
        <IconInfoCircle className="size-4 text-muted-foreground shrink-0 mt-0.5" />
        <p className="text-sm text-muted-foreground leading-relaxed">
          {coverage.note ? (
            <>
              <span className="font-medium text-foreground">
                No wattage recorded for these fixtures.
              </span>{" "}
              There is {coverage.note}, so no load reduction, energy saving or
              per-watt incentive can be estimated. Add the before and after
              wattage on the project form and these figures will appear.
            </>
          ) : (
            <>
              <span className="font-medium text-foreground">
                Not applicable for this scope.
              </span>{" "}
              The fixtures in this quote draw the same wattage after the work as
              before it (for example, a lamp or ballast replacement with no
              rated wattage change), so there is no energy saving to show.
            </>
          )}
        </p>
      </div>
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TermsSection
// ─────────────────────────────────────────────────────────────────────────────

function TermsSection({ termsText }: { termsText: string | null | undefined }) {
  const { editing, editedTerms, setEditedTerms } = useEdit();
  const savedTerms = resolveTermsText(termsText);
  return (
    <DocSection title="Terms &amp; Conditions">
      {editing ? (
        <Textarea
          className="text-xs leading-relaxed min-h-[160px] resize-y"
          value={editedTerms}
          onChange={(e) => setEditedTerms(e.target.value)}
        />
      ) : (
        <ol className="text-sm text-muted-foreground space-y-2 leading-relaxed list-none">
          {savedTerms
            .split(/\n+(?=\d+\.\s)/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((item, i) => {
              const match = item.match(/^(\d+)\.\s+(.*)/s);
              const num = match?.[1] ?? String(i + 1);
              const text = match?.[2]?.trim() ?? item;
              return (
                <li key={num} className="flex gap-2.5">
                  <span className="shrink-0 font-semibold text-foreground/60 w-4 text-right">
                    {num}.
                  </span>
                  {/* Same block renderer as the scope: a clause can hold
                      its own bulleted list or typed line breaks. */}
                  <DocText text={text} className="min-w-0 flex-1" markdown />
                </li>
              );
            })}
        </ol>
      )}
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// resolveNotesText — quote.notes may be stored as JSON, a Postgres array
// literal, or a plain string; this normalizes it to a single markdown-ready
// string (paragraphs separated by blank lines) for display or editing.
// ─────────────────────────────────────────────────────────────────────────────

function resolveNotesText(
  raw: string | null | undefined,
  emptyFallback = "",
): string {
  if (!raw) return emptyFallback;
  // Try standard JSON first
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.join("\n\n");
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed === "object" && typeof parsed.text === "string")
      return parsed.text;
  } catch {
    /* not JSON */
  }
  // PostgreSQL array literal: {"item1","item2",...}
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const inner = raw.slice(1, -1);
      // Split on `","` boundaries, strip surrounding quotes
      const items =
        inner
          .match(/"(?:[^"\\]|\\.)*"|[^,]+/g)
          ?.map((s) => s.replace(/^"|"$/g, "").replace(/\\"/g, '"')) ?? [];
      if (items.length > 0) return items.join("\n\n");
    } catch {
      /* fall through */
    }
  }
  return raw;
}

// ─────────────────────────────────────────────────────────────────────────────
// InternalNotesSection
// ─────────────────────────────────────────────────────────────────────────────

function InternalNotesSection({
  isTurnkey,
  quote,
  summary,
  project,
}: {
  isTurnkey: boolean;
  quote: Quote;
  summary: ReturnType<typeof computeQuote>;
  project: Project;
}) {
  const {
    editing,
    editedQuote,
    setEditedQuote,
    editedProject,
    setEditedProject,
  } = useEdit();
  /**
   * The realised MARKUP on materials, and the markup this project is
   * supposed to hit. Both are percentages of cost — `project.marginTargetPct`
   * keeps its historical column name but has always been compared against a
   * markup (see `@/lib/pricing`).
   */
  const markupPctVal = summary.markupPct ?? 0;
  const targetPct =
    project.marginTargetPct != null ? Number(project.marginTargetPct) : null;
  const belowTarget = targetPct != null && markupPctVal < targetPct;

  return (
    <DocSection title="Internal Notes">
      <div className="space-y-3">
        {isTurnkey && (
          <div
            className={`flex items-center gap-4 rounded-lg px-4 py-3 text-sm ${belowTarget ? "bg-red-50 border border-red-200" : "bg-muted/40"}`}
          >
            <div>
              <p className="flex items-center gap-1 text-[10px] text-muted-foreground uppercase tracking-wide">
                Material margin
                <InfoHint
                  text={QUOTE_HELP.materialMargin}
                  label="Material margin"
                />
              </p>
              <p className={`font-bold ${belowTarget ? "text-red-700" : ""}`}>
                {fmtCurrency(summary.margin)}
              </p>
            </div>
            <Separator orientation="vertical" className="h-8" />
            <div>
              <p className="flex items-center gap-1 text-[10px] text-muted-foreground uppercase tracking-wide">
                Material markup %
                <InfoHint
                  text={QUOTE_HELP.markupPct}
                  label="Material markup %"
                />
              </p>
              <p className={`font-bold ${belowTarget ? "text-red-700" : ""}`}>
                {summary.markupPct != null
                  ? `${(summary.markupPct * 100).toFixed(1)}%`
                  : "—"}
              </p>
            </div>
            {targetPct != null && (
              <>
                <Separator orientation="vertical" className="h-8" />
                <div>
                  <p className="flex items-center gap-1 text-[10px] text-muted-foreground uppercase tracking-wide">
                    Markup target
                    <InfoHint
                      text={QUOTE_HELP.markupTarget}
                      label="Markup target"
                    />
                  </p>
                  <p
                    className={`font-bold ${belowTarget ? "text-red-700" : "text-emerald-700"}`}
                  >
                    {(targetPct * 100).toFixed(1)}%
                    {belowTarget ? " ⚠ Below target" : " ✓"}
                  </p>
                </div>
              </>
            )}
            {editing && (
              <>
                <Separator orientation="vertical" className="h-8" />
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wide mb-1">
                    Set markup target %
                  </p>
                  <div className="flex items-center gap-1">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      className="h-7 w-20 text-xs px-2 tabular-nums"
                      value={
                        editedProject.marginTargetPct ??
                        (project.marginTargetPct != null
                          ? String(Number(project.marginTargetPct) * 100)
                          : "")
                      }
                      placeholder="e.g. 20"
                      onChange={(e) =>
                        setEditedProject("marginTargetPct", e.target.value)
                      }
                    />
                    <span className="text-xs text-muted-foreground">%</span>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
        {editing ? (
          <Textarea
            className="text-sm min-h-[80px]"
            placeholder="Internal notes visible only to the estimating team…"
            value={editedQuote.notes}
            onChange={(e) => setEditedQuote("notes", e.target.value)}
          />
        ) : (
          <DocText
            text={resolveNotesText(quote.notes, "No internal notes.")}
            markdown
          />
        )}
      </div>
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SignatureBlock
// ─────────────────────────────────────────────────────────────────────────────

function SignatureBlock() {
  return (
    <DocSection title="Authorization">
      <div className="grid grid-cols-2 gap-8 text-sm">
        {["Authorized by (Candela Systems)", "Accepted by (Customer)"].map(
          (label) => (
            <div key={label} className="space-y-6">
              <p className="text-xs text-muted-foreground">{label}</p>
              <div className="border-b border-dashed pb-1" />
              <div className="text-xs text-muted-foreground space-y-1">
                <p>Name: ____________________________</p>
                <p>Title: ____________________________</p>
                <p>Date: ____________________________</p>
              </div>
            </div>
          ),
        )}
      </div>
    </DocSection>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SummaryDoc — one-page cover sheet for "Download Summary" (Feature 3)
// Renders standalone, outside EditContext — always shows saved DB values.
// ─────────────────────────────────────────────────────────────────────────────

function SummaryDoc({
  project,
  quote,
  summary,
  settings,
  lineItems,
  isTurnkey,
  presentation = DEFAULT_PRESENTATION,
  headerAssets,
}: {
  project: Project;
  quote: Quote;
  summary: ReturnType<typeof computeQuote>;
  settings: QuotePageData["settings"];
  lineItems: LineItem[];
  isTurnkey: boolean;
  /** Which rows print, what they're called, and any one-off rows. */
  presentation?: ProposalPresentation;
  /** Brand images the page has already loaded, by role. */
  headerAssets?: Record<string, HeaderAsset | null>;
}) {
  const options = presentation.options;
  // The quote's own header if it has one, else the workspace default —
  // fields and slot layout together.
  const headerDoc = effectiveHeaderDocument(
    settings.headerFields,
    quote.headerFields,
  );
  const fixtureQty = lineItems
    .filter((li) => countsAsFixture(li))
    .reduce((s, li) => s + Number(li.qty ?? 0), 0);

  // Every row below comes from the shared model in `@/lib/summaryRows`, which
  // the summary PDF also builds from — that is the only thing keeping the two
  // renderers in step. Don't add a row or a rule here.
  const info = buildSummaryInfo({
    presentation,
    customer: project.customer,
    contactPerson: project.contactPerson,
    contactEmail: project.contactEmail,
    siteAddress: formatSiteAddress(project),
    buildingType: project.buildingType,
    utilityCompany: project.utilityCompany,
    scope: project.scope,
  });
  const summaryLoadReduction = loadReductionStat(summary);
  const scopeBlock = buildSummaryScope({
    presentation,
    narrative: resolveScopeText(
      project,
      quote.scopeText,
      settings.scopeJurisdictionClause,
    ),
    fixtureCount: INT.format(fixtureQty),
    loadReduction: summaryLoadReduction.value,
    loadReductionNote: summaryLoadReduction.note,
    projectModel: project.model,
  });
  const finance = buildSummaryFinance({
    presentation,
    isTurnkey,
    summary,
    incentivePerWatt: Number(settings.incentivePerWatt),
    madeInIllinoisBonusPct: Number(settings.madeInIllinoisBonusPct),
    depositPct: Number(settings.depositPct),
    // The summary is rendered standalone, so it resolves the same rate
    // provenance the quote page does rather than being handed it.
    rates: rateSource(project),
    formatCurrency: fmtCurrency,
    formatCredit: fmtCredit,
  });

  return (
    <div className="space-y-8 bg-white p-0">
      {/* Header — the same slots, blocks and resolved lines as the quote
          document and both PDFs: this quote's own header if it has one, else
          the workspace default. */}
      <DocumentHeader
        fields={headerDoc.fields}
        layout={headerDoc.layout}
        context={{
          estimatorEmail: quote.estimatorEmail,
          estimatorName: quote.estimatorName,
          quoteNumber: quote.quoteNumber,
          customer: project.customer,
        }}
        assets={headerAssets}
        meta={
          <div className="text-right space-y-1">
            <p className="text-2xl font-bold tracking-tight">
              PROPOSAL SUMMARY
            </p>
            <p className="text-xs text-muted-foreground">
              #{" "}
              <span className="font-mono font-medium">{quote.quoteNumber}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              Date: {fmtDate(quote.createdAt)}
            </p>
            <p className="text-xs text-muted-foreground">
              Valid until: {fmtDate(quote.validUntil)}
            </p>
            {/* The Turnkey / Labor-only badge is the project model, so it has
              to answer to the same switch as the "Project model" figure —
              otherwise hiding that figure still announced the model here. */}
            {options.showProjectModel && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  isTurnkey
                    ? "bg-blue-50 text-blue-700 border-blue-200"
                    : "bg-muted text-muted-foreground border-border"
                }`}
              >
                {isTurnkey ? (
                  <IconPackage className="size-3" />
                ) : (
                  <IconTool className="size-3" />
                )}
                {isTurnkey ? "Turnkey" : "Labor-only"}
              </span>
            )}
          </div>
        }
      />

      <Separator />

      {/* Project Information */}
      {options.showProjectInfo && (
        <section className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <h2 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
              {info.heading}
            </h2>
            <div className="flex-1 h-px bg-border" />
          </div>
          <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm">
            {info.fields.map((field) => (
              <div key={field.key}>
                <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
                  {field.label}
                </p>
                <p className="font-medium">{field.value}</p>
              </div>
            ))}
            {info.scope && (
              <div className="col-span-2">
                <p className="text-[10px] text-muted-foreground uppercase tracking-wide">
                  {info.scope.label}
                </p>
                <p className="font-medium">{info.scope.value}</p>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Scope of Work */}
      {(scopeBlock.narrative || scopeBlock.stats.length > 0) && (
        <section className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <h2 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
              {scopeBlock.heading}
            </h2>
            <div className="flex-1 h-px bg-border" />
          </div>
          {scopeBlock.narrative && <DocText text={scopeBlock.narrative} />}
          {scopeBlock.stats.length > 0 && (
            <div
              className="grid gap-4 text-sm"
              style={{
                gridTemplateColumns: `repeat(${scopeBlock.stats.length}, minmax(0, 1fr))`,
              }}
            >
              {scopeBlock.stats.map((card) => (
                <div
                  key={card.key}
                  className="rounded-lg bg-muted/50 px-4 py-3"
                >
                  <p className="text-[10px] text-muted-foreground uppercase tracking-wide mb-1">
                    {card.label}
                  </p>
                  <p className="font-bold text-lg">{card.value}</p>
                  {card.note && (
                    <p className="mt-0.5 text-[10px] text-muted-foreground leading-tight">
                      {card.note}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Compact Pricing Summary */}
      <section className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">
            {finance.heading}
          </h2>
          <div className="flex-1 h-px bg-border" />
        </div>
        <div className="rounded-lg border p-5 space-y-2 max-w-lg ml-auto text-sm">
          {finance.rows.map((row) => (
            <div
              key={row.key}
              className={cn(
                "flex justify-between gap-4",
                row.ruleAbove && "border-t pt-2",
                row.kind === "subtotal" && "font-medium",
                row.kind === "net" && "font-bold text-base",
                row.kind === "credit" && "text-emerald-700",
                (row.kind === "line" || row.kind === "deposit") &&
                  "text-muted-foreground",
              )}
            >
              <span>
                {row.label}
                {/* The caption comes off the row, never out of this
                    renderer — see `SummaryFinanceRow.note`. */}
                {row.note && (
                  <span className="block text-[10px] font-normal opacity-70">
                    {row.note}
                    {row.caveat && (
                      <span className="text-amber-700"> · {row.caveat}</span>
                    )}
                  </span>
                )}
              </span>
              <span
                className={cn(
                  "shrink-0",
                  row.kind !== "custom" && "tabular-nums",
                )}
              >
                {row.value}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// VersionHistoryPanel
// ─────────────────────────────────────────────────────────────────────────────

function VersionHistoryPanel({
  quoteId,
  onClose,
}: {
  quoteId: number;
  onClose: () => void;
}) {
  const { data: caps } = useCapabilities();
  const { data: snapshots, isLoading } = useQuery({
    queryKey: ["quote-snapshots", quoteId],
    queryFn: () => listQuoteSnapshots({ data: quoteId }),
    enabled: caps?.databaseEnabled === true,
  });
  const [compareIdx, setCompareIdx] = useState<number | null>(null);

  const fmt = (v: string | number | null | undefined) => {
    const n = Number(v ?? 0);
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(n);
  };

  const snaps = snapshots ?? [];
  const compareSnap = compareIdx != null ? snaps[compareIdx] : null;

  return (
    <div
      className="rounded-xl border bg-card shadow-sm flex flex-col print:hidden h-full"
      style={{ minHeight: "400px" }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b shrink-0">
        <IconHistory className="size-4 text-primary shrink-0" />
        <p className="text-sm font-bold flex-1">Version History</p>
        <span className="text-xs text-muted-foreground">
          {snaps.length} revision{snaps.length !== 1 ? "s" : ""}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="size-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted transition-colors"
        >
          <IconX className="size-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-2">
        {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
        {!isLoading && snaps.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center gap-2 py-12">
            <IconHistory className="size-8 text-muted-foreground/40" />
            <p className="text-sm font-medium">No versions yet</p>
            <p className="text-xs text-muted-foreground">
              Save the quote in edit mode to create your first snapshot.
            </p>
          </div>
        )}
        {snaps.map((snap, i) => {
          const isCompare = compareIdx === i;
          const delta =
            compareSnap && i === 0 && snaps.length > 1
              ? Number(snap.net) - Number(compareSnap.net)
              : null;
          return (
            <div
              key={snap.id}
              className={`rounded-lg border p-3 space-y-2 ${i === 0 ? "border-primary/30 bg-primary/5" : "bg-muted/30"}`}
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold">
                    {snap.label ?? `v${snap.version}`}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {new Date(snap.createdAt).toLocaleString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
                {i > 0 && (
                  <button
                    type="button"
                    onClick={() => setCompareIdx(isCompare ? null : i)}
                    className={`text-[10px] px-2 py-1 rounded border transition-colors ${isCompare ? "bg-primary text-primary-foreground border-primary" : "text-muted-foreground border-border hover:bg-muted"}`}
                  >
                    {isCompare ? "Hide compare" : "Compare to latest"}
                  </button>
                )}
                {i === 0 && (
                  <span className="text-[10px] text-primary font-medium bg-primary/10 px-2 py-0.5 rounded-full">
                    Latest
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                {[
                  ["Net", snap.net],
                  ["Labor", snap.laborTotal],
                  ["Materials", snap.materialTotal],
                  ["Deposit", snap.deposit],
                ].map(([label, val]) => (
                  <div key={label as string} className="flex justify-between">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="tabular-nums font-medium">{fmt(val)}</span>
                  </div>
                ))}
              </div>
              {delta != null && (
                <p
                  className={`text-xs font-semibold ${delta >= 0 ? "text-emerald-700" : "text-red-600"}`}
                >
                  {delta >= 0 ? "+" : ""}
                  {fmt(delta)} vs{" "}
                  {compareSnap?.label ?? `v${compareSnap?.version}`}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// QuotePage — owns all state, provides EditContext
// ─────────────────────────────────────────────────────────────────────────────

function QuotePage() {
  const { projectId } = Route.useParams();
  const pidNum = Number(projectId);
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const qc = useQueryClient();
  const { data: viewer } = useViewer();
  // Was missing entirely: the page's own handlers (Duplicate quote, and now
  // Edit intake) call `navigate`, but only the ActionBar had one in scope, so
  // duplicating a quote threw a ReferenceError that its catch turned into a
  // generic "Failed to duplicate quote." toast.
  const navigate = useNavigate();

  const { data, isLoading: dataLoading } = useQuery({
    queryKey: ["quote-page", pidNum],
    queryFn: () => getQuotePageData({ data: pidNum }),
    enabled: caps?.databaseEnabled === true && !Number.isNaN(pidNum),
    staleTime: 2 * 60 * 1000,
  });

  // Load pending proposals (staging layer)
  // Lumen-created drafts: saved issues, readiness and unknown cells.
  const { data: draftState } = useDraftState(
    pidNum,
    caps?.databaseEnabled === true,
  );
  const unknownCells = useMemo(
    () => lineItemUnknownCells(draftState),
    [draftState],
  );
  // Any change to the quote (manual edit, approval, Lumen) can resolve issues.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the quote data changes
  useEffect(() => {
    if (data) void qc.invalidateQueries({ queryKey: draftStateKey(pidNum) });
  }, [data]);

  const { data: pendingBatches = [] } = useQuery({
    queryKey: ["pending-changes", data?.quote?.id],
    queryFn: () => getPendingChanges({ data: data!.quote.id }),
    enabled: caps?.databaseEnabled === true && !!data?.quote?.id,
    staleTime: 0, // always fresh
  });

  /**
   * How many individual changes are waiting, not how many requests produced
   * them.
   *
   * One request can stage four changes, and each is approved on its own, so
   * the count the estimator is shown is the number of decisions left — see
   * `flattenPendingChanges`.
   */
  const pendingChangeCount = useMemo(
    () => pendingBatches.reduce((sum, b) => sum + b.ops.length, 0),
    [pendingBatches],
  );

  // ── Proposed state (pending ops applied on top of saved items) ───────────
  const { items: proposedItems, ctx: pendingCtx } = useMemo<{
    items: VirtualLineItem[];
    ctx: PendingCtx;
  }>(
    () =>
      data
        ? applyOpsToItems(data.lineItems, pendingBatches)
        : {
            items: [],
            ctx: {
              updatedFields: new Map<string, { old: number; new: number }>(),
              addedTempIds: new Set<string>(),
              removedIds: new Set<number>(),
              hasPending: false,
            },
          },
    [data, pendingBatches],
  );

  const proposedSummary = useMemo(
    () =>
      data && pendingCtx.hasPending
        ? computeQuote(
            itemsForCompute(proposedItems),
            effectivePricingSettings(data.settings, data.project),
            data.project.model,
          )
        : undefined,
    [data, proposedItems, pendingCtx.hasPending],
  );

  // Quote analysis — runs on the proposed state so accepted changes are reflected
  const quoteAnalysis = useMemo((): QuoteAnalysis => {
    if (!data) {
      return { suggestions: [], isHealthy: true, category: "turnkey-interior" };
    }
    const analysisItems = pendingCtx.hasPending
      ? itemsForCompute(proposedItems)
      : data.lineItems;
    const analysisSummary = proposedSummary ?? data.summary;
    return analyzeQuote(
      data.project,
      data.quote,
      analysisItems,
      analysisSummary,
      // Resolved too: the analyser reads the incentive rate to judge whether
      // a quote is leaving money on the table, and judging it against the
      // workspace default when the project has its own would be wrong.
      effectivePricingSettings(data.settings, data.project),
    );
  }, [data, proposedItems, proposedSummary, pendingCtx.hasPending]);

  // ── Edit state ────────────────────────────────────────────────────────────
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editedItems, setEditedItems] = useState<LineItem[]>([]);
  const [removedItemIds, setRemovedItemIds] = useState<number[]>([]);
  const [editedProject, setEditedProjectState] = useState<EditedProject>({
    name: "",
    customer: "",
    contactPerson: "",
    contactEmail: "",
    address: "",
    city: "",
    state: "",
    buildingType: "",
    utilityCompany: "",
    scope: "",
    marginTargetPct: "",
    salesTaxPct: "",
  });
  const [editedQuote, setEditedQuoteState] = useState<EditedQuote>({
    estimatorName: "",
    estimatorEmail: "",
    validUntil: "",
    notes: "",
    scopeText: "",
  });
  const [editedTerms, setEditedTerms] = useState(DEFAULT_TERMS);
  /**
   * The document header being edited on this quote, and whether the quote is
   * carrying its own copy at all. Null in the DB means "follow the workspace
   * default", which is where every quote starts; see `@/lib/documentHeader`.
   */
  const [editedHeaderFields, setEditedHeaderFieldsState] = useState<
    HeaderField[]
  >([]);
  /** The slot binding this quote is printing with — carried, not edited here. */
  const [editedHeaderLayout, setEditedHeaderLayout] = useState<HeaderLayout>(
    defaultHeaderLayout(),
  );
  const [headerCustomized, setHeaderCustomized] = useState(false);

  // ── Chat / history / audit state ──────────────────────────────────────────
  const search = Route.useSearch();
  const [chatOpen, setChatOpen] = useState(search.lumen === "1");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [auditLogOpen, setAuditLogOpen] = useState(false);
  const [acceptingProposals, _setAcceptingProposals] = useState(false);
  const [emailSending, setEmailSending] = useState(false);
  /** In flight, so a second click can't create a second copy. */
  const [cloning, setCloning] = useState(false);
  const [pdfGenerating, setPdfGenerating] = useState<"full" | "summary" | null>(
    null,
  );

  // ── One-page summary customization ────────────────────────────────────────
  // Which rows the client-facing summary prints, what they are called, and any
  // one-off rows this proposal adds. Stored on the quote so each proposal keeps
  // its own choices; see `@/lib/summaryOptions`.
  const [summaryCustomizerOpen, setSummaryCustomizerOpen] = useState(false);
  const [savingSummaryOptions, setSavingSummaryOptions] = useState(false);
  const proposalPresentation = useMemo(
    () => parseProposalPresentation(data?.quote.summaryOptions),
    [data?.quote.summaryOptions],
  );

  // ── Brand images in the header ────────────────────────────────────────────
  /**
   * The header's images, fetched ONCE per page load and shared by the two
   * on-screen documents and both PDF builders.
   *
   * jsPDF needs the bytes inline, so this returns base64 rather than a URL —
   * and fetching it here rather than inside `generatePdf` is the difference
   * between one request per page and one per download. `staleTime: Infinity`
   * because artwork only changes when someone uploads new artwork, which
   * invalidates this key itself.
   */
  const headerAssets = useQueries({
    queries: BRANDING_ROLES.map((entry) => ({
      queryKey: ["branding-asset", entry.role] as const,
      queryFn: () => getBrandingAssetBytes({ data: entry.role }),
      enabled: caps?.databaseEnabled === true,
      staleTime: Number.POSITIVE_INFINITY,
    })),
    /**
     * `combine` rather than a `useMemo`: it gives one stable object for as
     * long as the results don't change, which matters because the PDF builder
     * takes this as a dependency — a new object every render would rebuild
     * that callback on every keystroke.
     */
    combine: (results) => {
      const map: Record<string, HeaderAsset | null> = {};
      BRANDING_ROLES.forEach((entry, index) => {
        const result = results[index]?.data;
        map[entry.role] = result?.available
          ? {
              role: result.role,
              dataUrl: result.dataUrl,
              width: result.width,
              height: result.height,
              mimeType: result.mimeType,
              filename: result.filename,
            }
          : null;
      });
      return map;
    },
  });

  // ── Edit lifecycle ────────────────────────────────────────────────────────
  const startEdit = useCallback(() => {
    if (!data) return;
    setRemovedItemIds([]);
    setEditedItems(data.lineItems.map((li) => ({ ...li })));
    setEditedProjectState({
      name: data.project.name ?? "",
      customer: data.project.customer ?? "",
      contactPerson: data.project.contactPerson ?? "",
      contactEmail: data.project.contactEmail ?? "",
      address: data.project.address ?? "",
      city: data.project.city ?? "",
      state: data.project.state ?? "IL",
      buildingType: data.project.buildingType ?? "",
      utilityCompany: data.project.utilityCompany ?? "",
      scope: data.project.scope ?? "",
      marginTargetPct:
        data.project.marginTargetPct != null
          ? String(Number(data.project.marginTargetPct) * 100)
          : "",
      // Already a percentage in the column, so nothing is scaled here —
      // unlike the markup target directly above, which is a decimal.
      salesTaxPct:
        data.project.salesTaxPct != null
          ? String(Number(data.project.salesTaxPct))
          : "",
    });
    setEditedQuoteState({
      estimatorName: data.quote.estimatorName ?? "",
      estimatorEmail: data.quote.estimatorEmail ?? "",
      validUntil: data.quote.validUntil ?? "",
      notes: resolveNotesText(data.quote.notes, ""),
      // Seed with what the document currently reads, so editing starts from
      // the visible text rather than an empty box.
      scopeText: resolveScopeText(
        data.project,
        data.quote.scopeText,
        data.settings.scopeJurisdictionClause,
      ),
    });
    setEditedTerms(resolveTermsText(data.quote.termsText));
    // Start from what this quote currently prints — its own header if it has
    // one, otherwise the workspace default, so editing begins from the
    // visible block rather than an empty list.
    const startingHeader = effectiveHeaderDocument(
      data.settings.headerFields,
      data.quote.headerFields,
    );
    setEditedHeaderFieldsState(startingHeader.fields);
    /**
     * The slot binding travels with the draft even though it is edited in
     * Settings, not here: saving an override writes the whole header, so
     * dropping it would silently un-centre a logo the moment somebody edited
     * one line on one quote.
     */
    setEditedHeaderLayout(startingHeader.layout);
    setHeaderCustomized(hasHeaderOverride(data.quote.headerFields));
    setEditing(true);
  }, [data]);

  const cancelEdit = () => {
    setEditing(false);
    setRemovedItemIds([]);
  };

  const saveEdit = useCallback(async () => {
    if (!data) return;
    setSaving(true);
    try {
      /**
       * 1 + 2. Every line-item change, as operations on the costing sheet.
       *
       * This used to UPDATE `line_items` directly and then DELETE the removed
       * ones, which is why an edit made here was invisible to the New Project
       * form and was silently reverted by the next form save. The sheet owns
       * pricing now: the edit is described as sheet operations, the sheet is
       * saved, and the line items are re-projected from it — so the form
       * reopens showing exactly what was typed here.
       */
      const lineOps = sheetOpsForEdits({
        original: data.lineItems,
        edited: editedItems,
        removedIds: removedItemIds,
        laborRate: Number(data.project.internalLaborRate) || 0,
      });

      /**
       * The project details the SHEET owns, as sheet operations too.
       *
       * Name, customer, address, city and state are all `SHEET_FIELDS`, and
       * `projectColumnsFromSheet` rewrites their columns from the snapshot on
       * every single sheet write. Writing them straight to `projects` — which
       * is what this used to do — meant a rename or an address fix here was
       * undone the moment any line changed or any Lumen change was approved,
       * and the form went on showing (and re-saving) the old values.
       *
       * They go in the SAME call as the line ops, so one save is one sheet
       * revision. Only fields that differ are sent, so a save that changed
       * nothing still writes nothing.
       */
      const nextName = editedProject.name.trim() || data.project.name;
      const sheetFieldEdits: [SheetField, string, string][] = [
        ["projectName", nextName, data.project.name ?? ""],
        ["customer", editedProject.customer, data.project.customer ?? ""],
        ["address", editedProject.address, data.project.address ?? ""],
        ["city", editedProject.city, data.project.city ?? ""],
        ["state", editedProject.state, data.project.state ?? ""],
      ];
      const fieldOps: SheetOp[] = sheetFieldEdits
        .filter(([, next, current]) => next !== current)
        .map(([field, next]) => ({
          type: "set_sheet_field" as const,
          field,
          value: next,
        }));

      /**
       * The sales-tax rate, as a sheet op like the five above — but carried
       * as `number | null` rather than a string, because BLANK and "0" are
       * two different instructions here and `""` is how the string path
       * spells "unchanged". Null is what clears a saved rate; it is only
       * sent when the value actually differs, so a save that never touched
       * the field writes nothing.
       */
      const nextTax = normalizeSalesTaxPct(editedProject.salesTaxPct);
      const currentTax = normalizeSalesTaxPct(data.project.salesTaxPct);
      if (nextTax !== currentTax) {
        fieldOps.push({
          type: "set_sheet_field" as const,
          field: "salesTaxPct",
          value: nextTax,
        });
      }

      const ops = [...lineOps, ...fieldOps];
      if (ops.length > 0) {
        await applySheetOpsFromClient({
          data: {
            projectId: data.project.id,
            ops,
            description: describeQuoteEdit(
              lineOps.length,
              removedItemIds.length,
              fieldOps.length,
            ),
          },
        });
      }

      /**
       * 3. Persist the quote's own fields.
       *
       * Totals are deliberately NOT written here any more. The sheet write
       * above recomputed them from the rows it actually projected, and the
       * client's own `computeQuote` over the edit buffer can differ by a
       * rounding step — labour goes to the sheet as minutes and comes back as
       * dollars. Two writers for one number is how they drift, so the server
       * keeps it.
       */
      await updateQuote({
        data: {
          id: data.quote.id,
          data: {
            estimatorName: editedQuote.estimatorName || null,
            estimatorEmail: editedQuote.estimatorEmail.trim() || null,
            validUntil: editedQuote.validUntil || null,
            notes: editedQuote.notes || null,
            /**
             * Null while the clauses still match the standard wording, for
             * the same reason as `scopeText` below.
             *
             * The edit buffer is SEEDED with `resolveTermsText`, i.e. with
             * the standard text, so saving it verbatim used to turn a quote
             * that tracked the boilerplate into one with a frozen copy of
             * it — and wrote "Terms & conditions: — → 1. This quote is valid
             * for 90 days…" into the history of every save, for a change
             * nobody made.
             */
            termsText:
              editedTerms.trim() && editedTerms.trim() !== DEFAULT_TERMS
                ? editedTerms.trim()
                : null,
            /**
             * This quote's own header lines, or null to keep following the
             * workspace default — a quote that never had its header touched
             * must keep tracking Settings.
             */
            headerFields: headerCustomized
              ? serializeHeaderFields(editedHeaderFields, editedHeaderLayout)
              : null,
            /**
             * The Scope of Work narrative the person actually edited. If it
             * still matches the generated wording verbatim, store null so the
             * quote keeps tracking the standard text instead of freezing a
             * copy of it.
             */
            scopeText:
              editedQuote.scopeText.trim() &&
              editedQuote.scopeText.trim() !==
                buildScopeText(
                  data.project,
                  data.settings.scopeJurisdictionClause,
                )
                ? editedQuote.scopeText.trim()
                : null,
          },
        },
      });

      // 4. Persist the project fields the sheet genuinely does NOT own.
      //
      //    These six have no representation on the costing sheet, so nothing
      //    rewrites them and a direct write is safe. Everything else the form
      //    above collects — name, customer, address, city, state — IS on the
      //    sheet and went out as `set_sheet_field` ops in step 1.
      //    `fixtureCount` is left out for the same reason as the totals: the
      //    sheet write derives it from the rows it projected.
      await updateProject({
        data: {
          id: data.project.id,
          data: {
            contactPerson: editedProject.contactPerson || null,
            contactEmail: editedProject.contactEmail || null,
            buildingType: editedProject.buildingType || null,
            utilityCompany: editedProject.utilityCompany || null,
            scope: editedProject.scope || null,
            marginTargetPct: editedProject.marginTargetPct
              ? String(Number(editedProject.marginTargetPct) / 100)
              : null,
          },
        },
      });

      // Save a version snapshot
      await saveQuoteSnapshot({ data: data.quote.id });

      /**
       * The history is written by the sheet write above, not here.
       *
       * This used to diff the line items in the browser and post the result,
       * which covered five numeric fields and nothing else — a changed
       * description, misc cost, wattage, note, custom cell, budget or project
       * field was recorded nowhere. The server now derives every entry by
       * comparing the sheet it read against the sheet it wrote, so the detail
       * is complete and cannot be chosen by the client.
       */
      await qc.invalidateQueries({ queryKey: ["quote-page", pidNum] });
      await qc.invalidateQueries({
        queryKey: ["quote-snapshots", data.quote.id],
      });
      await qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
      await qc.invalidateQueries({ queryKey: ["dashboard"] });

      /**
       * Qty 0 is allowed, and the line does NOT vanish — it stays on the
       * project form and simply stops being priced, because the projection
       * skips a zero-quantity row. Saying so matters: a row disappearing from
       * the quote with no explanation reads as data loss.
       */
      const parked = editedItems.filter(willLeaveQuote);
      if (parked.length > 0) {
        toast.info(
          parked.length === 1
            ? `"${parked[0].description}" is set to 0 and has left the quote. It's still on the project form.`
            : `${parked.length} lines are set to 0 and have left the quote. They're still on the project form.`,
          { duration: 8000 },
        );
      }

      toast.success("Quote saved.");
      setEditing(false);
      setRemovedItemIds([]);
    } catch (err) {
      /**
       * Show the real reason. A labour edit with no labour rate set, or a line
       * not yet linked to the sheet, are both fixable by the person reading
       * this — "Please try again" is advice that never works and makes them
       * retry a save that cannot succeed.
       */
      const message =
        err instanceof QuoteEditError
          ? err.message
          : err instanceof Error && err.message
            ? err.message
            : "Failed to save. Please try again.";
      toast.error(message, { duration: 12000 });
    } finally {
      setSaving(false);
    }
  }, [
    data,
    editedItems,
    editedProject,
    editedQuote,
    // The header list is state like any other edited field: without it here,
    // Save would write whatever the list was when this callback was created.
    editedHeaderFields,
    editedHeaderLayout,
    headerCustomized,
    removedItemIds,
    pidNum,
    qc,
    editedTerms,
  ]);

  // ── Updaters ──────────────────────────────────────────────────────────────
  const updateItemNumeric = useCallback(
    (id: number, field: keyof LineItem, val: number) => {
      setEditedItems((prev) =>
        prev.map((li) => (li.id === id ? { ...li, [field]: val } : li)),
      );
    },
    [],
  );

  const updateItemText = useCallback(
    (id: number, field: keyof LineItem, val: string) => {
      setEditedItems((prev) =>
        prev.map((li) => (li.id === id ? { ...li, [field]: val } : li)),
      );
    },
    [],
  );

  const removeItem = useCallback((id: number) => {
    setEditedItems((prev) => prev.filter((li) => li.id !== id));
    setRemovedItemIds((prev) => [...prev, id]);
  }, []);

  const setEditedProject = useCallback((f: keyof EditedProject, v: string) => {
    setEditedProjectState((prev) => ({ ...prev, [f]: v }));
  }, []);

  const setEditedQuote = useCallback((f: keyof EditedQuote, v: string) => {
    setEditedQuoteState((prev) => ({ ...prev, [f]: v }));
  }, []);

  /**
   * Touching a line is what makes this quote's own header: up to that point it
   * is still showing — and tracking — the workspace default.
   */
  const setEditedHeaderFields = useCallback((fields: HeaderField[]) => {
    setEditedHeaderFieldsState(fields);
    setHeaderCustomized(true);
  }, []);

  /** Back to the workspace default; the override is dropped when saved. */
  const resetHeaderToWorkspace = useCallback(() => {
    if (!data) return;
    const workspace = effectiveHeaderDocument(data.settings.headerFields);
    setEditedHeaderFieldsState(workspace.fields);
    setEditedHeaderLayout(workspace.layout);
    setHeaderCustomized(false);
  }, [data]);

  // ── Programmatic PDF builder — no canvas, no DOM rendering, works everywhere ──
  // Generates clean text-based PDFs from the quote data already in memory.
  // This bypasses html2canvas entirely (which fails on oklch colors and
  // sandboxed iframes) and produces crisp, reliable output in < 1 second.

  const buildQuotePdf = useCallback(
    async (
      kind: "full" | "summary",
      /**
       * Row visibility for the 1-page summary. Defaults to what is saved on the
       * quote; the customizer passes its unsaved draft so "Download summary"
       * from inside the dialog matches the preview on screen.
       *
       * Ignored for `kind === "full"` — the internal quote always shows
       * everything.
       */
      optionsOverride?: ProposalPresentation,
    ): Promise<{ pdf: unknown; filename: string } | null> => {
      if (!data) return null;

      /**
       * The PDF library is a lazy chunk.
       *
       * On a deployed app a chunk request can fail outright — a stale cached
       * index pointing at a hash that no longer exists after a redeploy, a
       * proxy hiccup, an offline moment. That throws here and, before the
       * error was surfaced, looked exactly like "PDF generation failed" with
       * no cause. One retry covers the transient case; anything else gets a
       * message that names the real problem.
       */
      const loadJsPdf = async () => {
        try {
          return await import("jspdf");
        } catch (first) {
          console.warn("[buildQuotePdf] jspdf failed to load; retrying", first);
          try {
            return await import("jspdf");
          } catch {
            throw new Error(
              "The PDF library couldn't be loaded. This usually clears after a page refresh — if it doesn't, the app may have been updated since this tab was opened.",
            );
          }
        }
      };
      const { jsPDF } = await loadJsPdf();

      const { project, quote } = data;
      /**
       * The rates this quote is actually priced at: the workspace defaults
       * with this project's own energy rate, operating hours and incentive
       * applied where it has them. Resolved once, right here, so every
       * figure the PDF prints and every total it computes come from the same
       * place — the alternative is a PDF that disagrees with the screen.
       */
      const settings = effectivePricingSettings(data.settings, project);
      const rates = rateSource(project);
      const isTurnkey = project.model === "turnkey";
      const activeItems = data.lineItems;
      const hasFixtureRows = activeItems.some((li) => li.kind === "fixture");
      /**
       * Both documents obey the quote's own choices now.
       *
       * They used to diverge — the full PDF forced `DEFAULT_PRESENTATION` so
       * it always showed everything — but "remove load reduction from this
       * quote" has to mean the whole quote, not just the cover sheet. A quote
       * that has never been customised has every flag on, so nothing changes
       * for existing work. The job costing CSV still carries every figure;
       * that is the internal record.
       */
      const presentation = optionsOverride ?? proposalPresentation;
      const opts = presentation.options;
      const quoteNum = quote.quoteNumber;
      const companySlug = slugify(settings.companyName || "quote") || "quote";
      const outputFilename = `${companySlug}-${kind === "summary" ? "summary" : "quote"}-${quoteNum}.pdf`;

      const USD = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
      });
      const fmt = (n: number | string | null | undefined) =>
        USD.format(Number(n ?? 0));
      const fmtDate = (d: string | Date | null | undefined) => {
        if (!d) return "—";
        return new Date(d).toLocaleDateString("en-US", {
          month: "long",
          day: "numeric",
          year: "numeric",
        });
      };

      const pdf = new jsPDF({
        unit: "mm",
        format: "a4",
        orientation: "portrait",
      });
      const W = 210; // A4 width mm
      const M = 14; // margin
      const col = W - M * 2; // usable column width
      let y = M;

      // ── helpers ──────────────────────────────────────────────────────────────
      const newPageIfNeeded = (needed = 8) => {
        if (y + needed > 280) {
          pdf.addPage();
          y = M;
        }
      };

      const sectionHeader = (label: string) => {
        newPageIfNeeded(12);
        y += 4;
        pdf.setFontSize(7.5);
        pdf.setFont("helvetica", "bold");
        pdf.setTextColor(120, 120, 110);
        pdf.text(label.toUpperCase(), M, y);
        pdf.setDrawColor(220, 220, 215);
        pdf.line(
          M + pdf.getTextWidth(label.toUpperCase()) + 2,
          y - 0.5,
          M + col,
          y - 0.5,
        );
        y += 5;
        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(28, 28, 20);
      };

      // Fits a string into maxWidth (mm) at the pdf's *current* font/size,
      // truncating with an ellipsis if needed. Unlike splitTextToSize()[0],
      // this guarantees the rendered width never exceeds maxWidth even for
      // long unbroken tokens (e.g. part numbers/SKUs with no spaces), which
      // previously could overflow into the next table column.
      /**
       * jsPDF's text helpers call String methods on whatever they're handed and
       * throw on anything that isn't a string — a number out of a custom
       * column, a Date, a value that arrived from JSON as the wrong type. One
       * such value used to abort the entire document with a generic "PDF
       * generation failed". Everything going into `text`/`splitTextToSize`
       * passes through here first.
       */
      const asText = (value: unknown): string => {
        if (value == null) return "";
        if (typeof value === "string") return value;
        if (typeof value === "number")
          return Number.isFinite(value) ? String(value) : "";
        if (typeof value === "boolean" || typeof value === "bigint")
          return String(value);
        if (value instanceof Date)
          return Number.isNaN(value.getTime()) ? "" : value.toISOString();
        try {
          return String(value);
        } catch {
          return "";
        }
      };

      /** Wraps text to a width, never throwing on a non-string. */
      const wrapText = (value: unknown, maxWidth: number): string[] => {
        const text = asText(value);
        if (!text) return [];
        const lines = pdf.splitTextToSize(text, maxWidth) as unknown;
        return Array.isArray(lines) ? lines.map(asText) : [asText(lines)];
      };

      const fitText = (text: unknown, maxWidth: number) => {
        const value = asText(text);
        if (!value) return "";
        if (pdf.getTextWidth(value) <= maxWidth) return value;
        let end = value.length;
        while (
          end > 0 &&
          pdf.getTextWidth(`${value.slice(0, end)}…`) > maxWidth
        ) {
          end -= 1;
        }
        return end > 0 ? `${value.slice(0, end).trimEnd()}…` : "…";
      };

      /**
       * Draws a free-text box (Scope of Work, Terms) block by block.
       *
       * The whole string used to go through one wrap-and-draw call, which
       * threw away the line breaks the estimator typed — a bulleted scope
       * printed as a run-on paragraph. Blocks come from `@/lib/scopeText`,
       * the same helper the on-screen document uses.
       */
      const drawTextBlocks = (
        value: unknown,
        opts: { lineHeight?: number; indent?: number } = {},
      ) => {
        const lineHeight = opts.lineHeight ?? 4;
        const ops = layoutTextBlocks(asText(value), {
          wrap: wrapText,
          width: col,
          indent: opts.indent ?? 4,
        });
        for (const op of ops) {
          if (op.kind === "gap") {
            // A typed blank line is a small gap, not a full empty row.
            y += op.height;
            continue;
          }
          // Every line goes through the page check, so a long list splits
          // across pages cleanly instead of running off the bottom.
          newPageIfNeeded(lineHeight + 1);
          if (op.bullet) pdf.text("•", M, y);
          pdf.text(op.text, M + op.indent, y);
          y += lineHeight;
        }
      };

      const row2col = (left: string, right: string, lw = col * 0.45) => {
        newPageIfNeeded(6);
        pdf.setFontSize(8.5);
        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(28, 28, 20);
        pdf.text(asText(left), M, y);
        pdf.text(asText(right), M + lw, y);
        y += 5;
      };

      // ── Page 1: Header ────────────────────────────────────────────────────────
      /**
       * The header, as slots and blocks — the same layout the two on-screen
       * documents read, resolved by the same function. No field name and no
       * "where does the logo go" rule appears here: this code walks whatever
       * `resolveHeaderLayout` hands back and draws one block kind at a time,
       * which is the PDF's copy of the switch in
       * `@/components/quote/document-header`.
       */
      const headerTop = y;
      const headerDoc = effectiveHeaderDocument(
        settings.headerFields,
        quote.headerFields,
      );
      const resolvedHeader = resolveHeaderLayout(
        headerDoc.layout,
        headerDoc.fields,
        {
          estimatorEmail: quote.estimatorEmail,
          estimatorName: quote.estimatorName,
          quoteNumber: quote.quoteNumber,
          customer: project.customer,
        },
        {
          // An image that isn't configured, or that failed to load, is not a
          // block at all — so the slot collapses and nothing leaves a hole.
          hasAsset: (role) => Boolean(headerAssets[role]),
        },
      );
      const leadKey = leadBlockKey(resolvedHeader);

      /** Where each slot's text starts, and how jsPDF should align it. */
      const slotAnchor: Record<
        HeaderSlotName,
        { x: number; align: "left" | "center" | "right" }
      > = {
        left: { x: M, align: "left" },
        center: { x: M + col / 2, align: "center" },
        right: { x: W - M, align: "right" },
      };

      /** Draws a run of header lines; returns the y it finished at. */
      const drawHeaderLines = (
        lines: { text: string }[],
        anchor: { x: number; align: "left" | "center" | "right" },
        startY: number,
        lead: boolean,
      ) => {
        let cursor = startY;
        lines.forEach((line, index) => {
          // Only the opening block's first line is the company name; a caption
          // under a centred logo is an ordinary run of lines.
          if (lead && index === 0) {
            pdf.setFontSize(14);
            pdf.setFont("helvetica", "bold");
            pdf.setTextColor(28, 28, 20);
            pdf.text(asText(line.text), anchor.x, cursor, {
              align: anchor.align,
            });
            cursor += 5;
            return;
          }
          pdf.setFontSize(8);
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(80, 80, 72);
          pdf.text(asText(line.text), anchor.x, cursor, {
            align: anchor.align,
          });
          cursor += 4;
        });
        return cursor;
      };

      /**
       * Draws the brand image, fitted into its box.
       *
       * Three things must never happen here: a stretched logo (so the real
       * pixel size decides the shape), a crash (so every failure is caught),
       * and a lost download because artwork was missing (so a failure just
       * skips the block). jsPDF cannot rasterise vector artwork at all, which
       * is why an SVG is drawn on screen and skipped here.
       */
      const drawHeaderAsset = (
        role: string,
        anchor: { x: number; align: "left" | "center" | "right" },
        startY: number,
      ) => {
        const asset = headerAssets[role];
        if (!asset) return startY;
        const format = pdfImageFormat(asset.mimeType);
        if (!format) {
          console.warn(
            `[pdf] skipping "${asset.filename}": ${
              isSvgAsset(asset.mimeType)
                ? "jsPDF can't draw SVG artwork, so the logo is left off this PDF."
                : `unsupported image type ${asset.mimeType}.`
            }`,
          );
          return startY;
        }
        const size = fitWithin(PDF_HEADER_ASSET_BOX, {
          width: asset.width,
          height: asset.height,
        });
        // The anchor is a text anchor, so turn it into the image's left edge.
        const x =
          anchor.align === "left"
            ? anchor.x
            : anchor.align === "center"
              ? anchor.x - size.width / 2
              : anchor.x - size.width;
        try {
          pdf.addImage(
            asset.dataUrl,
            format,
            x,
            startY,
            size.width,
            size.height,
          );
          return startY + size.height + 2;
        } catch (err) {
          console.warn(
            `[pdf] could not draw "${asset.filename}": ${err instanceof Error ? err.message : String(err)}`,
          );
          return startY;
        }
      };

      /** The meta column — the one block whose content the renderer owns. */
      const drawHeaderMeta = (
        anchor: { x: number; align: "left" | "center" | "right" },
        startY: number,
      ) => {
        let cursor = startY;
        pdf.setFontSize(kind === "summary" ? 16 : 20);
        pdf.setFont("helvetica", "bold");
        pdf.setTextColor(180, 100, 0); // primary amber
        pdf.text(
          kind === "summary" ? "PROPOSAL SUMMARY" : "QUOTE",
          anchor.x,
          cursor,
          { align: anchor.align },
        );
        cursor += 5;
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(8);
        pdf.setTextColor(80, 80, 72);
        pdf.text(`# ${quoteNum}`, anchor.x, cursor, { align: anchor.align });
        cursor += 4.5;
        pdf.text(`Date: ${fmtDate(quote.createdAt)}`, anchor.x, cursor, {
          align: anchor.align,
        });
        cursor += 4.5;
        pdf.text(
          `Valid until: ${fmtDate(quote.validUntil)}`,
          anchor.x,
          cursor,
          {
            align: anchor.align,
          },
        );
        // Estimator is internal detail — the client one-pager doesn't carry it,
        // and the on-screen preview never showed it.
        if (kind === "full") {
          cursor += 4.5;
          pdf.text(
            `Estimator: ${quote.estimatorName || "—"}`,
            anchor.x,
            cursor,
            { align: anchor.align },
          );
        }
        return cursor;
      };

      // One pass per slot, each starting at the top of the header.
      const slotBottoms: number[] = [headerTop];
      for (const slot of HEADER_SLOTS) {
        const anchor = slotAnchor[slot];
        let cursor = headerTop;
        for (const block of resolvedHeader[slot]) {
          if (block.kind === "lines") {
            cursor = drawHeaderLines(
              block.lines,
              anchor,
              cursor,
              block.key === leadKey,
            );
            continue;
          }
          if (block.kind === "asset") {
            cursor = drawHeaderAsset(block.role, anchor, cursor);
            continue;
          }
          cursor = drawHeaderMeta(anchor, cursor);
        }
        slotBottoms.push(cursor);
      }

      // The divider follows whichever slot ran longest — a centred logo is
      // usually the tallest thing up here, and nothing may collide with it.
      y = Math.max(...slotBottoms) + 2;

      // Divider
      pdf.setDrawColor(220, 220, 215);
      pdf.line(M, y, M + col, y);
      y += 5;

      // ── Project Information ───────────────────────────────────────────────────
      // Every row, label and rule below comes from `@/lib/summaryRows`, the
      // same builder the on-screen summary uses. Don't reintroduce a row here.
      const summary = computeQuote(activeItems, settings, project.model);
      const info = buildSummaryInfo({
        presentation,
        customer: project.customer,
        contactPerson: project.contactPerson,
        contactEmail: project.contactEmail,
        siteAddress: formatSiteAddress(project),
        buildingType: project.buildingType,
        utilityCompany: project.utilityCompany,
        scope: project.scope,
      });
      if (opts.showProjectInfo) {
        sectionHeader(info.heading);
        for (const field of info.fields) row2col(field.label, field.value);
      }
      if (opts.showProjectInfo && info.scope) {
        newPageIfNeeded(8);
        pdf.setFontSize(8.5);
        pdf.setFont("helvetica", "bold");
        pdf.text(`${info.scope.label}:`, M, y);
        pdf.setFont("helvetica", "normal");
        const scopeLines = wrapText(info.scope.value, col - 18);
        pdf.text(scopeLines, M + 18, y);
        y += scopeLines.length * 4.5 + 2;
      }

      // ── Scope of Work ─────────────────────────────────────────────────────────
      const fixtureQty = activeItems
        .filter((li) => countsAsFixture(li))
        .reduce((s, li) => s + Number(li.qty ?? 0), 0);
      const pdfLoadReduction = loadReductionStat(summary);
      const scopeBlock = buildSummaryScope({
        presentation,
        narrative: resolveScopeText(
          project,
          quote.scopeText,
          data.settings.scopeJurisdictionClause,
        ),
        fixtureCount: INT.format(fixtureQty),
        loadReduction: pdfLoadReduction.value,
        loadReductionNote: pdfLoadReduction.note,
        projectModel: project.model,
      });
      const scopeStats = scopeBlock.stats;

      if (scopeBlock.narrative || scopeStats.length > 0) {
        sectionHeader(scopeBlock.heading);
        if (scopeBlock.narrative) {
          pdf.setFontSize(8.5);
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(80, 80, 72);
          drawTextBlocks(scopeBlock.narrative, { lineHeight: 4 });
          y += 3;
          pdf.setTextColor(28, 28, 20);
        }
        if (scopeStats.length > 0) {
          // Share the row evenly between whichever stats survived the toggles,
          // so hiding one doesn't leave a gap in the middle of the page.
          const statW = col / scopeStats.length;
          const statLabel = (
            label: string,
            value: string,
            note: string | undefined,
            x: number,
          ) => {
            pdf.setFontSize(7);
            pdf.setFont("helvetica", "normal");
            pdf.setTextColor(120, 120, 110);
            pdf.text(label.toUpperCase(), x, y);
            pdf.setFontSize(10);
            pdf.setFont("helvetica", "bold");
            pdf.setTextColor(28, 28, 20);
            pdf.text(value, x, y + 5);
            // The caveat under a wattage-derived figure. Printed here as well
            // as on screen, so the downloaded document can't be the confident
            // one — that is the copy the customer keeps.
            if (note) {
              pdf.setFontSize(6);
              pdf.setFont("helvetica", "normal");
              pdf.setTextColor(150, 110, 40);
              for (const [ni, line] of wrapText(note, statW - 3).entries()) {
                pdf.text(line, x, y + 9 + ni * 2.6);
              }
              pdf.setTextColor(28, 28, 20);
            }
          };
          const hasStatNote = scopeStats.some((s) => s.note);
          newPageIfNeeded(hasStatNote ? 17 : 12);
          scopeStats.forEach((stat, i) => {
            statLabel(stat.label, stat.value, stat.note, M + statW * i);
          });
          y += hasStatNote ? 13 : 8;
        }
      }

      // ── Fixture Schedule ──────────────────────────────────────────────────────
      // Paired with their calcs BEFORE filtering — `lineCalcs` is parallel to
      // the items array, so indexing it by a filtered position is only right
      // while every fixture happens to precede every equipment line.
      const pairedLines = withLineCalcs(activeItems, summary.lineCalcs);
      const fixtureRows = pairedLines.filter((r) => r.item.kind === "fixture");
      const fixtures = fixtureRows.map((r) => r.item);
      const fixtureCalcs = fixtureRows.map((r) =>
        r.calc?.kind === "fixture" ? r.calc : undefined,
      );
      if (kind === "full" && fixtures.length > 0) {
        sectionHeader("Fixture Schedule & Cost Breakdown");

        /**
         * Right edges for the numeric columns, laid out from the right.
         *
         * Every component the price is made of is printed, so a row's own
         * numbers add up on paper the way they do on screen: labor +
         * material sell + recycling + misc, times qty. Material is the SELL
         * price, not the cost — the cost column is the one that doesn't
         * belong in the sum, and it is the one dropped for width (all eight
         * columns measure 142mm of the 182mm printable width; these six
         * measure 99mm and leave the descriptions the space they have now).
         */
        const W_QTY = 10,
          W_LABOR = 16,
          W_MATERIAL = 21,
          W_RECYCLING = 19,
          W_MISC = 16,
          W_TOTAL = 17;
        const xTotal = M + col;
        const xMisc = xTotal - W_TOTAL;
        const xRecycling = xMisc - W_MISC;
        const xMaterial = xRecycling - W_RECYCLING;
        const xLabor = isTurnkey ? xMaterial - W_MATERIAL : xMaterial;
        const xQty = xLabor - W_LABOR;
        // Whatever is left goes to the two text columns.
        const textW = xQty - W_QTY - M;
        const c0 = M;
        const c1 = M + Math.round(textW * 0.56);
        const descW = c1 - c0 - 3;
        const retrofitW = M + textW - c1 - 3;

        // Table header
        pdf.setFillColor(242, 242, 239);
        pdf.rect(M, y - 2, col, 7, "F");
        pdf.setFontSize(7.5);
        pdf.setFont("helvetica", "bold");
        pdf.setTextColor(100, 100, 90);
        pdf.text("Existing Fixture", c0, y + 2.5);
        pdf.text("LED Retrofit", c1, y + 2.5);
        pdf.text("Qty", xQty, y + 2.5, { align: "right" });
        pdf.text("Labor/ea", xLabor, y + 2.5, { align: "right" });
        if (isTurnkey)
          pdf.text("Material/ea", xMaterial, y + 2.5, { align: "right" });
        pdf.text("Recycling/ea", xRecycling, y + 2.5, { align: "right" });
        pdf.text("Misc/ea", xMisc, y + 2.5, { align: "right" });
        pdf.text("Line Total", xTotal, y + 2.5, { align: "right" });
        y += 7;

        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(28, 28, 20);

        fixtures.forEach((li, i) => {
          newPageIfNeeded(6);
          if (i % 2 === 0) {
            pdf.setFillColor(250, 250, 248);
            pdf.rect(M, y - 2, col, 5.5, "F");
          }
          pdf.setFontSize(7.5);
          const desc = fitText(li.description, descW);
          const retrofit = fitText(li.ledRetrofit || "—", retrofitW);
          /**
           * The row's own computed values.
           *
           * This used to re-add labor + material COST + recycling here and
           * call the result the line total — no markup, no misc, and no
           * respect for a sheet-supplied price, so the PDF could print a
           * different total from the screen for the very same line.
           */
          const calc = fixtureCalcs[i];
          pdf.text(desc, c0, y + 1.5);
          pdf.text(retrofit, c1, y + 1.5);
          pdf.text(String(li.qty), xQty, y + 1.5, { align: "right" });
          pdf.text(fmt(calc?.laborCostPer ?? 0), xLabor, y + 1.5, {
            align: "right",
          });
          if (isTurnkey)
            pdf.text(fmt(calc?.materialSellPer ?? 0), xMaterial, y + 1.5, {
              align: "right",
            });
          pdf.text(fmt(calc?.recyclingCostPer ?? 0), xRecycling, y + 1.5, {
            align: "right",
          });
          pdf.text(fmt(calc?.miscCostPer ?? 0), xMisc, y + 1.5, {
            align: "right",
          });
          // A starred row is priced by a sheet formula, so its components
          // deliberately do not add up to its total — the footnote says so.
          pdf.text(
            `${calc?.hasOverride ? "* " : ""}${fmt(calc?.lineTotal ?? 0)}`,
            xTotal,
            y + 1.5,
            { align: "right" },
          );
          y += 5.5;
        });
        y += 2;

        // What the columns mean, so the arithmetic can be followed on paper.
        newPageIfNeeded(8);
        pdf.setFontSize(6.5);
        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(120, 120, 110);
        const hasOverrides = fixtureCalcs.some((c) => c?.hasOverride);
        // Same rounding caveat as the on-screen breakdown, decided by the
        // same function — a second copy of the rule here would be exactly
        // the duplication this change exists to remove.
        const anyRounds = fixtureRows.some(
          ({ item, calc }) =>
            calc?.kind === "fixture" &&
            roundingShows(calc, Number(item.qty ?? 0)),
        );
        // Same builder as the on-screen table — see `fixtureTableFootnote`.
        const footnote = fixtureTableFootnote({
          view: "pdf",
          isTurnkey,
          hasOverrides,
          anyRounds,
        });
        for (const line of wrapText(footnote, col)) {
          pdf.text(line, M, y + 1.5);
          y += 3.2;
        }
        y += 1;
        pdf.setTextColor(28, 28, 20);

        // Extra columns captured at intake (e.g. incentive/recycling/location
        // formulas) — internal detail only, never printed on the Summary PDF.
        const customCols = additionalColumns(
          parseSheetColumns(quote.customColumns),
        );
        if (customCols.length > 0) {
          const footnoteLines = fixtures
            .map((li) => {
              const fields = parseCustomFields(li.customFields);
              const parts = customCols
                .map((c) => {
                  const raw = fields[c.key];
                  if (!raw) return null;
                  return `${c.label}: ${formatCellValue(raw, c, fmtCurrency)}`;
                })
                .filter((p): p is string => !!p);
              return parts.length > 0
                ? `${li.description}: ${parts.join(" · ")}`
                : null;
            })
            .filter((l): l is string => !!l);
          if (footnoteLines.length > 0) {
            newPageIfNeeded(6);
            pdf.setFontSize(7);
            pdf.setFont("helvetica", "bold");
            pdf.setTextColor(120, 120, 110);
            pdf.text("ADDITIONAL COLUMNS (INTERNAL)", M, y + 2);
            y += 4.5;
            pdf.setFont("helvetica", "normal");
            pdf.setTextColor(90, 90, 82);
            footnoteLines.forEach((line) => {
              newPageIfNeeded(5);
              pdf.text(fitText(line, col), M, y + 1.5);
              y += 4;
            });
            y += 1;
          }
        }

        // Per-line internal notes captured at intake (note icon on each costing
        // row) — internal detail only, never printed on the Summary PDF.
        const noteLines = fixtures
          .map((li) => {
            const note = li.notes?.trim();
            return note ? `${li.description}: ${note}` : null;
          })
          .filter((l): l is string => !!l);
        if (noteLines.length > 0) {
          newPageIfNeeded(6);
          pdf.setFontSize(7);
          pdf.setFont("helvetica", "bold");
          pdf.setTextColor(120, 120, 110);
          pdf.text("LINE NOTES (INTERNAL)", M, y + 2);
          y += 4.5;
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(90, 90, 82);
          noteLines.forEach((line) => {
            // Notes are free-form and can be long — wrap instead of truncating.
            const wrapped = wrapText(line, col);
            wrapped.forEach((w) => {
              newPageIfNeeded(5);
              pdf.text(w, M, y + 1.5);
              y += 4;
            });
          });
          y += 1;
        }
      }

      // ── Equipment & Special Items ────────────────────────────────────────────
      const equipmentPairs = pairedLines.filter(
        (r) => r.item.kind === "equipment",
      );
      const equipmentLines = equipmentPairs.map((r) => r.item);
      if (kind === "full" && equipmentLines.length > 0) {
        sectionHeader("Equipment & Special Items");

        // Table header
        pdf.setFillColor(242, 242, 239);
        pdf.rect(M, y - 2, col, 7, "F");
        pdf.setFontSize(7.5);
        pdf.setFont("helvetica", "bold");
        pdf.setTextColor(100, 100, 90);
        const ec0 = M,
          ec1 = M + col - 76,
          ec2 = M + col - 40,
          ec3 = M + col;
        pdf.text("Description", ec0, y + 2.5);
        pdf.text("Qty", ec1, y + 2.5, { align: "right" });
        pdf.text("Unit Price", ec2, y + 2.5, { align: "right" });
        pdf.text("Line Total", ec3, y + 2.5, { align: "right" });
        y += 7;

        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(28, 28, 20);

        equipmentLines.forEach((li, i) => {
          newPageIfNeeded(8);
          pdf.setFontSize(7.5);
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(28, 28, 20);
          const eqCalc = equipmentPairs[i]?.calc;
          const lineTotal = eqCalc?.kind === "equipment" ? eqCalc.lineTotal : 0;
          const desc = fitText(li.description, col - 84);
          pdf.text(desc, ec0, y + 1.5);
          pdf.text(String(li.qty), ec1, y + 1.5, { align: "right" });
          pdf.text(fmt(li.unitPrice), ec2, y + 1.5, { align: "right" });
          pdf.text(fmt(lineTotal), ec3, y + 1.5, { align: "right" });
          y += 5.5;

          // Itemized cost breakdown (e.g. lift rental: week/delivery/pickup/fuel/etc.)
          let breakdown: { label: string; amount: number }[] | null = null;
          try {
            const raw = li.equipmentBreakdown
              ? JSON.parse(li.equipmentBreakdown)
              : null;
            breakdown = Array.isArray(raw) && raw.length > 0 ? raw : null;
          } catch {
            breakdown = null;
          }
          if (breakdown) {
            newPageIfNeeded(6);
            pdf.setFontSize(6.5);
            pdf.setTextColor(120, 120, 110);
            const parts = breakdown
              .map((b) => `${b.label}: ${fmt(b.amount)}`)
              .join("   ·   ");
            const lines = wrapText(parts, col - 8);
            pdf.text(lines, ec0 + 3, y + 1);
            y += lines.length * 3.2 + 1;
            pdf.setFontSize(7.5);
            pdf.setTextColor(28, 28, 20);
          }

          if (i < equipmentLines.length - 1) {
            pdf.setDrawColor(232, 232, 227);
            pdf.line(M, y - 1, M + col, y - 1);
          }
        });
        y += 2;
      }

      // ── Totals ────────────────────────────────────────────────────────────────
      const finance = buildSummaryFinance({
        presentation,
        isTurnkey,
        summary,
        incentivePerWatt: Number(settings.incentivePerWatt),
        madeInIllinoisBonusPct: Number(settings.madeInIllinoisBonusPct),
        depositPct: Number(settings.depositPct),
        rates,
        formatCurrency: fmt,
        // jsPDF can't colour half a line, so a credit reads as (parentheses).
        formatCredit: (n) => `(${fmt(n)})`,
      });
      // The internal document keeps its familiar "Totals" heading; the client
      // one-pager uses whatever the proposal calls that section.
      sectionHeader(kind === "summary" ? finance.heading : "Totals");
      const totalsX = M + col * 0.52;
      const totalsW = col * 0.48;

      const totalRow = (
        label: string,
        value: string,
        bold = false,
        color?: [number, number, number],
      ) => {
        newPageIfNeeded(6);
        pdf.setFontSize(9);
        pdf.setFont("helvetica", bold ? "bold" : "normal");
        if (color) pdf.setTextColor(...color);
        else pdf.setTextColor(28, 28, 20);
        pdf.text(fitText(label, totalsW * 0.62), totalsX, y);
        pdf.text(asText(value), totalsX + totalsW, y, { align: "right" });
        y += 5.5;
      };

      /**
       * The caption under a money row — printed here for the same reason the
       * missing-wattage caveat is: the downloaded copy is the one the
       * customer keeps, so it cannot be the one that states a figure without
       * showing the sum behind it.
       */
      const totalCaption = (caption: string, caveat?: string) => {
        const text = caveat ? `${caption} · ${caveat}` : caption;
        pdf.setFontSize(6.5);
        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(120, 120, 110);
        for (const line of wrapText(text, totalsW)) {
          newPageIfNeeded(4);
          pdf.text(line, totalsX, y);
          y += 3;
        }
        y += 0.8;
        pdf.setTextColor(28, 28, 20);
      };

      for (const row of finance.rows) {
        if (row.ruleAbove) {
          y += 1;
          pdf.setDrawColor(200, 200, 194);
          pdf.line(totalsX, y, totalsX + totalsW, y);
          y += 2.5;
        }
        totalRow(
          row.label,
          row.value,
          row.kind === "subtotal" || row.kind === "net",
          row.kind === "credit" ? [40, 120, 60] : undefined,
        );
        if (row.note) totalCaption(row.note, row.caveat);
      }

      // ── Energy Savings & Incentives (full only) ───────────────────────────────
      if (
        kind === "full" &&
        opts.showEnergySavings &&
        !isEstimateQuote(summary) &&
        summary.wattsReduced > 0
      ) {
        newPageIfNeeded(80);
        sectionHeader("Energy Savings & Incentives");

        const bannerX = M;
        const bannerW = col;
        const bannerH = 58;
        const chartAreaW = 52; // left: bar chart
        const statsAreaX = bannerX + chartAreaW + 3;
        const statsAreaW = bannerW - chartAreaW - 3;

        // Outer dark banner
        pdf.setFillColor(18, 22, 32);
        pdf.roundedRect(bannerX, y, bannerW, bannerH, 3, 3, "F");

        // ── Bar chart (left) ────────────────────────────────────────────────────
        const chartPad = 3;
        const chartX = bannerX + chartPad;
        const chartY = y + chartPad + 2;
        const chartH = bannerH - chartPad * 2 - 8; // leave room for x labels
        const chartInnerW = chartAreaW - chartPad * 2;

        const kWBefore = summary.totalWattsBefore / 1000;
        const kWAfter = summary.totalWattsAfter / 1000;
        const maxKw = Math.max(kWBefore, kWAfter) * 1.15 || 1;

        // Y-axis grid lines + labels
        const yTicks = 4;
        pdf.setFontSize(5);
        pdf.setFont("helvetica", "normal");
        for (let t = 0; t <= yTicks; t++) {
          const val = (maxKw / yTicks) * t;
          const lineY = chartY + chartH - (val / maxKw) * chartH;
          pdf.setDrawColor(40, 50, 65);
          pdf.setLineWidth(0.2);
          pdf.line(chartX + 12, lineY, chartX + chartInnerW, lineY);
          pdf.setTextColor(100, 116, 139);
          pdf.text(formatKwAxis(val, maxKw), chartX + 11, lineY + 1, {
            align: "right",
          });
        }

        // Bars — 2 bars side by side
        const barSlotW = (chartInnerW - 12) / 2;
        const barW = barSlotW * 0.55;
        const barOffset = (barSlotW - barW) / 2;

        const drawBar = (
          slotIdx: number,
          value: number,
          fillR: number,
          fillG: number,
          fillB: number,
          label: string,
          subLabel: string,
        ) => {
          const bx = chartX + 12 + slotIdx * barSlotW + barOffset;
          const bh = (value / maxKw) * chartH;
          const bby = chartY + chartH - bh;
          pdf.setFillColor(fillR, fillG, fillB);
          pdf.roundedRect(bx, bby, barW, bh, 1, 1, "F");
          // value label above bar
          pdf.setFontSize(5);
          pdf.setFont("helvetica", "bold");
          pdf.setTextColor(220, 220, 220);
          // The bar's own figure, formatted like every other kW on both
          // documents — the unit is on the axis, so only the number here.
          pdf.text(
            formatKwValue(value).replace(" kW", ""),
            bx + barW / 2,
            bby - 1.5,
            { align: "center" },
          );
          // x-axis label
          pdf.setFontSize(5);
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(148, 163, 184);
          pdf.text(label, bx + barW / 2, chartY + chartH + 4, {
            align: "center",
          });
          pdf.setFontSize(4.5);
          pdf.setTextColor(80, 96, 115);
          pdf.text(subLabel, bx + barW / 2, chartY + chartH + 7.5, {
            align: "center",
          });
        };

        drawBar(0, kWBefore, 82, 97, 120, "Before", "");
        drawBar(1, kWAfter, 245, 158, 11, "After", "(LED)");

        // ── 4 stat cards (right) ────────────────────────────────────────────────
        const statColors: [number, number, number][] = [
          [245, 158, 11],
          [14, 165, 233],
          [16, 185, 129],
          [139, 92, 246],
        ];
        // Figures AND captions from the shared model, so this PDF states the
        // same four sums the screen does. The label wraps onto two lines here
        // only because the card is 20mm wide.
        const pdfCoverage = wattageCoverage(summary);
        const energyStats = buildEnergyStats({
          summary,
          energyRatePerKwh: Number(settings.energyRatePerKwh),
          annualOperatingHours: Number(settings.annualOperatingHours),
          rates,
          formatCurrency: fmt,
        });
        const statLabels = energyStats.map((s) =>
          s.key === "loadReduced"
            ? "CONNECTED LOAD\nREDUCED"
            : s.label.toUpperCase(),
        );
        const statValues = energyStats.map((s) => s.value);
        const statSubs = energyStats.map((s) =>
          // Which part of the schedule the figure describes takes precedence
          // over how it was worked out, when it isn't all of it.
          s.key === "loadReduced" && pdfCoverage.note
            ? pdfCoverage.note
            : s.note,
        );

        const cardGap = 2;
        const cardW = (statsAreaW - cardGap * 3) / 4;
        const cardH = bannerH - 6;
        const cardY = y + 3;
        const bgDark = [18, 22, 32] as [number, number, number];

        for (let s = 0; s < 4; s++) {
          const cx = statsAreaX + s * (cardW + cardGap);
          const [r, g, b] = statColors[s];

          // Blended tinted fill
          const fill: [number, number, number] = [
            Math.round(bgDark[0] + (r - bgDark[0]) * 0.18),
            Math.round(bgDark[1] + (g - bgDark[1]) * 0.18),
            Math.round(bgDark[2] + (b - bgDark[2]) * 0.18),
          ];
          const border: [number, number, number] = [
            Math.round(bgDark[0] + (r - bgDark[0]) * 0.5),
            Math.round(bgDark[1] + (g - bgDark[1]) * 0.5),
            Math.round(bgDark[2] + (b - bgDark[2]) * 0.5),
          ];
          pdf.setFillColor(...fill);
          pdf.roundedRect(cx, cardY, cardW, cardH, 1.5, 1.5, "F");
          pdf.setDrawColor(...border);
          pdf.setLineWidth(0.3);
          pdf.roundedRect(cx, cardY, cardW, cardH, 1.5, 1.5, "S");

          // Label (may wrap to 2 lines)
          pdf.setFontSize(5);
          pdf.setFont("helvetica", "bold");
          pdf.setTextColor(148, 163, 184);
          const labelLines = statLabels[s].split("\n");
          labelLines.forEach((line, li) => {
            pdf.text(line, cx + cardW / 2, cardY + 5 + li * 3.8, {
              align: "center",
            });
          });

          // Value
          const valueY = cardY + 5 + labelLines.length * 3.8 + 2;
          pdf.setFontSize(9.5);
          pdf.setFont("helvetica", "bold");
          pdf.setTextColor(r, g, b);
          pdf.text(statValues[s], cx + cardW / 2, valueY, { align: "center" });

          // Sub
          pdf.setFontSize(5);
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(90, 110, 130);
          pdf.text(statSubs[s], cx + cardW / 2, valueY + 5, {
            align: "center",
          });
        }

        y += bannerH + 4;

        // Incentive footnote banner, built from the Totals rows printed
        // above — each stating the sum it is made of. This used to claim the
        // whole credit was earned "at $0.86/W reduced", which was only ever
        // true of the watt-based part of it.
        const pdfIncentiveLines = describeIncentiveRows(finance.rows, fmt);
        if (pdfIncentiveLines.length > 0) {
          const noteText = [
            ...pdfIncentiveLines.map(
              (l) => `${l.label}: ${l.note} = ${l.value}.`,
            ),
            pdfCoverage.note
              ? `Worked out from part of the schedule only — ${pdfCoverage.note}.`
              : "",
            "Estimates only — subject to ComEd verification.",
          ]
            .filter(Boolean)
            .join(" ");
          const noteLines = wrapText(noteText, bannerW - 8);
          // Three credits and a caveat no longer fit the fixed two-line box.
          const noteH = Math.max(14, noteLines.length * 4 + 6);
          newPageIfNeeded(noteH + 4);
          pdf.setFillColor(24, 50, 42);
          pdf.roundedRect(bannerX, y, bannerW, noteH, 2, 2, "F");
          pdf.setDrawColor(30, 100, 70);
          pdf.setLineWidth(0.3);
          pdf.roundedRect(bannerX, y, bannerW, noteH, 2, 2, "S");

          pdf.setFontSize(6.5);
          pdf.setFont("helvetica", "normal");
          pdf.setTextColor(180, 220, 200);
          noteLines.forEach((line: string, li: number) => {
            pdf.text(line, bannerX + 4, y + 5 + li * 4);
          });
          y += noteH + 4;
        }
      } else if (
        kind === "full" &&
        opts.showEnergySavings &&
        !isEstimateQuote(summary) &&
        hasFixtureRows
      ) {
        // Nothing to chart. Mirrors `EnergySavingsPlaceholder` on screen,
        // including the distinction between "the wattage genuinely doesn't
        // change" and "nobody has entered the wattage yet" — the second is an
        // unfinished estimate, not a finished one with no saving.
        const placeholderCoverage = wattageCoverage(summary);
        newPageIfNeeded(28);
        sectionHeader("Energy Savings & Incentives");
        const noteH = 20;
        pdf.setFillColor(246, 246, 240);
        pdf.setDrawColor(210, 210, 200);
        pdf.setLineWidth(0.3);
        pdf.roundedRect(M, y, col, noteH, 2, 2, "FD");
        pdf.setFontSize(7.5);
        pdf.setFont("helvetica", "bold");
        pdf.setTextColor(60, 60, 54);
        pdf.text(
          placeholderCoverage.note
            ? "No wattage recorded for these fixtures."
            : "Not applicable for this scope.",
          M + 4,
          y + 6,
        );
        pdf.setFont("helvetica", "normal");
        pdf.setTextColor(100, 100, 92);
        const placeholderText = placeholderCoverage.note
          ? `There is ${placeholderCoverage.note}, so no load reduction, energy saving or per-watt incentive can be estimated. Add the before and after wattage on the project form and these figures will appear.`
          : "The fixtures in this quote draw the same wattage after the work as before it (for example, a lamp or ballast replacement with no rated wattage change), so there is no energy saving to show.";
        const placeholderLines = wrapText(placeholderText, col - 8);
        placeholderLines.forEach((line: string, li: number) => {
          pdf.text(line, M + 4, y + 10 + li * 3.6);
        });
        y += noteH + 4;
      }

      // ── Terms (full only) ─────────────────────────────────────────────────────
      if (kind === "full") {
        newPageIfNeeded(20);
        sectionHeader("Terms & Conditions");
        pdf.setFontSize(7.5);
        pdf.setTextColor(90, 90, 82);
        // jsPDF's pdf.text() has no markdown support — strip any stray
        // "**bold**" markers the AI may have added so the PDF never shows
        // literal asterisks (degrades to plain text rather than raw markup).
        const termsText = resolveTermsText(quote.termsText).replace(
          /\*\*(.*?)\*\*/g,
          "$1",
        );
        // Block by block, so a bulleted or line-broken clause list prints as
        // one — same renderer as the Scope of Work above.
        drawTextBlocks(termsText, { lineHeight: 4.5 });
      }

      // ── Footer on every page ──────────────────────────────────────────────────
      const pageCount =
        (pdf as unknown as { internal: { pages: unknown[] } }).internal.pages
          .length - 1;
      for (let i = 1; i <= pageCount; i++) {
        pdf.setPage(i);
        pdf.setFontSize(7);
        pdf.setTextColor(160, 160, 150);
        pdf.text(
          `${settings.companyName || "Candela Systems"} · ${quoteNum}`,
          M,
          293,
        );
        pdf.text(`Page ${i} of ${pageCount}`, W - M, 293, { align: "right" });
      }

      return { pdf, filename: outputFilename };
    },
    // `headerAssets` holds the brand images this page loaded once; without it
    // here a download could draw the logo that was configured when this
    // builder was created rather than the one on screen.
    [data, proposalPresentation, headerAssets],
  );

  const generatePdf = useCallback(
    async (
      _elementId: string,
      _filename: string,
      kind: "full" | "summary",
      optionsOverride?: ProposalPresentation,
    ) => {
      if (pdfGenerating) return;

      const loadingToastId = toast.loading(
        kind === "summary"
          ? "Preparing summary PDF…"
          : "Preparing full quote PDF…",
        { description: "Building document…" },
      );
      setPdfGenerating(kind);
      await waitFrames(2);

      try {
        const result = await buildQuotePdf(kind, optionsOverride);
        if (!result) throw new Error("No data");
        // @ts-expect-error
        result.pdf.save(result.filename);
        toast.success("PDF downloaded", {
          id: loadingToastId,
          description: `${result.filename} saved.`,
        });
      } catch (err) {
        console.error("[generatePdf]", err);
        /**
         * Show the real reason.
         *
         * This used to say "Please try again", which threw the only useful
         * information away — a PDF that fails on one specific quote is
         * un-diagnosable from a generic message, for the user AND for anyone
         * trying to fix it afterwards. Same blind spot as the silent upload
         * failures in `@/server/storageHealth`.
         */
        const detail =
          err instanceof Error ? err.message : String(err ?? "Unknown error");
        toast.error("PDF generation failed", {
          id: loadingToastId,
          description: detail,
          duration: 20000,
        });
      } finally {
        setPdfGenerating(null);
      }
    },
    [pdfGenerating, buildQuotePdf],
  );

  // ── Download the job costing sheet as CSV ────────────────────────────────
  /**
   * The saved job-costing lines, in the same column order as the intake form's
   * grid, so an exported quote and an exported form line up cell for cell.
   * Equipment lines (budgets and extra items) follow the fixtures, then the
   * quote totals.
   */
  const downloadCostingCsv = useCallback(() => {
    if (!data) return;
    const { project, quote, lineItems: items, summary } = data;
    const customCols = additionalColumns(
      parseSheetColumns(quote.customColumns),
    );
    const isLaborOnly = project.model === "labor";

    const header: string[] = [
      "#",
      "Kind",
      "Existing Fixture Type",
      "Proposed Retrofit Solution",
      "Qty",
      "Labor Min/fixture",
      "Labor $/fixture",
    ];
    /**
     * Cost, the markup, AND the sell price — plus recycling, which was
     * missing altogether.
     *
     * The export is a working file, so it carries the workings; but it still
     * has to add up, because adding the columns up in Excel is what it is
     * for. It did not: the row printed cost and markup and then neither the
     * sell price the Unit Price charges nor the recycling in it, so anyone
     * reconciling a line was short by both. `surfacesAgree.test.ts` holds
     * every surface, this one included, to its own Line Total.
     */
    if (!isLaborOnly) header.push("Material Cost", "Markup %", "Material Sell");
    header.push("Recycling/fixture", "Misc/fixture", "Incentive/fixture");
    for (const col of customCols) header.push(col.label || col.key);
    header.push("Unit Price", "Line Total (before tax)");
    const itemTaxMode = summary.taxMode === "item";
    if (itemTaxMode) header.push("Sales tax", "Tax amount");
    header.push("Line Notes");

    const n = (v: unknown) => {
      const parsed = Number(v);
      return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
    };

    const body = items.map((li, i) => {
      // `lineCalcs` is a parallel array — same order and indices as `items`.
      const calc = summary.lineCalcs?.[i];
      const fields = parseCustomFields(li.customFields);
      const cells: (string | number)[] = [
        i + 1,
        li.kind === "fixture" ? "Fixture" : "Equipment / other",
        li.description ?? "",
        li.ledRetrofit ?? "",
        n(li.qty),
        li.laborMinutesPerFixture ?? "",
        n(li.laborCostPer),
      ];
      if (!isLaborOnly)
        cells.push(
          n(li.materialCostPer),
          // Stored as a decimal (0.25); the form shows it as 25.
          li.materialMarkupPct != null
            ? n(Number(li.materialMarkupPct) * 100)
            : "",
          // Off the line's own calc, so it is the figure the Unit Price
          // beside it actually contains — not cost × the workspace markup,
          // which would be wrong for a line carrying its own.
          calc?.kind === "fixture" ? n(calc.materialSellPer) : "",
        );
      cells.push(
        n(li.recyclingCostPer),
        n(li.miscCostPer),
        n(li.incentivePerFixture),
      );
      for (const col of customCols) cells.push(fields[col.key] ?? "");
      const unitPrice =
        calc && calc.kind === "fixture"
          ? calc.pricePerFixture
          : n(li.unitPrice);
      cells.push(
        n(unitPrice),
        n(calc?.lineTotal ?? unitPrice * Number(li.qty ?? 0)),
      );
      if (itemTaxMode) {
        if (calc?.kind === "fixture") {
          cells.push(
            taxChoiceLabel(li.taxChoice, li.taxRatePct, project.salesTaxPct),
            n(calc.tax),
          );
        } else {
          // Project-level charge: taxed in one bucket at the default rate.
          cells.push("Project charges (default)", "");
        }
      }
      cells.push(li.notes ?? "");
      return cells;
    });

    const totals: (string | number)[][] = [
      [],
      ["Materials", n(summary.materials)],
      ["Labor", n(summary.labor)],
      ["Recycling", n(summary.recycling)],
      ["Equipment & other", n(summary.equipment)],
      ["Subtotal", n(summary.subtotal)],
      /**
       * The tax rows only exist when there is tax, exactly as on the quote
       * and in both PDFs — a "Sales tax, 0" row in a spreadsheet is a column
       * somebody will later sum into a total that already contains it.
       */
      ...(summary.taxMode === "item" && summary.itemTax
        ? ([
            ["Incentives and bonus", n(-(summary.incentive + summary.bonus))],
            ["Investment before tax", n(summary.preTaxNet)],
            ...summary.itemTax.byRate
              .filter((g) => g.tax > 0)
              .map((g) => [`Sales tax at ${formatTaxPct(g.pct)}`, n(g.tax)]),
            ["Sales tax", n(summary.salesTax)],
          ] as (string | number)[][])
        : summary.salesTax > 0
          ? ([
              ["Investment before tax", n(summary.preTaxNet)],
              [`Sales tax (${summary.salesTaxPct}%)`, n(summary.salesTax)],
            ] as (string | number)[][])
          : []),
      [
        summary.salesTax > 0 ? "Total investment including tax" : "Net total",
        n(summary.net),
      ],
    ];

    downloadCsv(
      `${slugify(quote.quoteNumber, project.name, "job-costing")}.csv`,
      toCsv([header, ...body, ...totals]),
    );
    toast.success("Job costing sheet downloaded", {
      description: `${items.length} line${items.length === 1 ? "" : "s"} exported.`,
    });
  }, [data]);

  // ── Download summary (one-page PDF) ──────────────────────────────────────
  const downloadSummary = useCallback(
    (optionsOverride?: ProposalPresentation) => {
      void generatePdf(
        "quote-summary-doc",
        "proposal-summary",
        "summary",
        optionsOverride,
      );
    },
    [generatePdf],
  );

  // Saves the customizer's choices onto this quote.
  const saveSummaryOptions = useCallback(
    async (next: ProposalPresentation) => {
      if (!data) return;
      setSavingSummaryOptions(true);
      try {
        await updateQuote({
          data: {
            id: data.quote.id,
            data: { summaryOptions: serializeProposalPresentation(next) },
          },
        });
        await qc.invalidateQueries({ queryKey: ["quote-page", pidNum] });
        await qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
        const changes = describePresentation(next);
        toast.success("Summary saved", {
          description: changes
            ? `One-page summary: ${changes}.`
            : "The one-page summary shows every row, unchanged.",
        });
        setSummaryCustomizerOpen(false);
      } catch (err) {
        toast.error("Couldn't save the summary settings", {
          description: err instanceof Error ? err.message : "Please try again.",
        });
      } finally {
        setSavingSummaryOptions(false);
      }
    },
    [data, qc, pidNum],
  );

  // ── Record what the customer did ──────────────────────────────────────────
  //
  // Three columns on `quotes` and an audit row. It never touches pricing,
  // line items or the sheet — see `quoteOutcomeService` for why that matters
  // (routing it through the sheet writer would bump the revision guard and
  // make the estimator's next form save fail as "changed by somebody else").
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const [savingOutcome, setSavingOutcome] = useState(false);

  const handleRecordOutcome = useCallback(
    async (next: { outcome: QuoteOutcome | null; reason: string | null }) => {
      if (!data || savingOutcome) return;
      setSavingOutcome(true);
      try {
        await recordQuoteOutcome({
          data: {
            quoteId: data.quote.id,
            outcome: next.outcome,
            reason: next.reason,
          },
        });
        setOutcomeOpen(false);
        toast.success(
          next.outcome
            ? `Recorded as ${OUTCOME_LABEL[next.outcome]}`
            : "Outcome cleared",
          {
            description: next.outcome
              ? "The Manager View's win rate and won value will pick this up."
              : "This quote is back to awaiting a decision.",
          },
        );
        await qc.invalidateQueries({ queryKey: ["quote-page", pidNum] });
        await qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
        // The Manager View reads outcomes; its 5-minute staleTime would
        // otherwise leave the tile showing the old figure for the rest of
        // the session. Prefix match, so every date range is invalidated.
        await qc.invalidateQueries({ queryKey: ["manager-report"] });
      } catch (err) {
        // The real reason, not "please try again" — the likeliest failure
        // here is the server refusing an outcome on an unsent quote, and
        // retrying that never helps.
        toast.error("Couldn't record that outcome", {
          description: err instanceof Error ? err.message : "Please try again.",
          duration: 8000,
        });
      } finally {
        setSavingOutcome(false);
      }
    },
    [data, savingOutcome, qc, pidNum],
  );

  // ── Send quote via email ──────────────────────────────────────────────────
  const handleSendQuote = useCallback(async () => {
    if (emailSending) return;
    // Hint only — the server enforces the same rule on every send path.
    if (draftState?.exists && !draftState.readiness.ready) {
      toast.error("This draft still needs details before it can be sent.", {
        description: draftState.readiness.blocking
          .slice(0, 3)
          .map((i) => i.message)
          .join(" · "),
      });
      setChatOpen(true);
      setHistoryOpen(false);
      setAuditLogOpen(false);
      return;
    }
    setEmailSending(true);

    const loadingToastId = toast.loading("Sending quote…", {
      description: "Generating PDF and sending email",
    });
    setPdfGenerating("full");
    await waitFrames(3);

    try {
      // First update status to sent
      await updateQuote({
        data: {
          id: data!.quote.id,
          data: { status: "sent", sentAt: new Date() },
        },
      });

      // Generate PDF as base64 using programmatic builder
      const pdfResult = await buildQuotePdf("full");
      if (pdfResult) {
        // @ts-expect-error
        const pdfBlob: Blob = pdfResult.pdf.output("blob");
        const base64 = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () =>
            resolve((reader.result as string).split(",")[1]);
          reader.readAsDataURL(pdfBlob);
        });

        const result = await sendQuoteEmail({
          data: { projectId: pidNum, pdfBase64: base64 },
        });
        if (result.ok) {
          toast.success("Quote sent", {
            id: loadingToastId,
            description: result.message,
          });
        } else {
          toast.warning("Quote marked sent", {
            id: loadingToastId,
            description: result.message,
          });
        }
      } else {
        toast.success("Quote marked as sent.", { id: loadingToastId });
      }
      await qc.invalidateQueries({ queryKey: ["quote-page", pidNum] });
      await qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
      await qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (err) {
      console.error("[sendQuote]", err);
      toast.error("Failed to send quote.", { id: loadingToastId });
    } finally {
      setEmailSending(false);
      setPdfGenerating(null);
    }
  }, [emailSending, data, pidNum, qc, buildQuotePdf, draftState]);

  // ── Loading / empty states ────────────────────────────────────────────────
  if (capsLoading || dataLoading) {
    return (
      <div className="max-w-4xl space-y-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (!caps?.databaseEnabled)
    return (
      <p className="text-sm text-muted-foreground">Database not configured.</p>
    );
  if (!data)
    return <p className="text-sm text-muted-foreground">Quote not found.</p>;

  const { project, quote } = data;
  /**
   * Same resolution as the PDF above, for the same reason — with ONE
   * difference while Edit mode is open.
   *
   * The sales-tax rate is being typed, so the totals have to be priced at
   * what is in the box rather than at what is in the column: otherwise the
   * figure the estimator is editing and the figure under it disagree until
   * they save. A blank box is `null`, i.e. no tax, not "fall back to the
   * saved rate" — clearing the field has to visibly remove the tax.
   */
  const pricingProject = editing
    ? {
        ...project,
        salesTaxPct: editedProject.salesTaxPct.trim()
          ? editedProject.salesTaxPct.trim()
          : null,
      }
    : project;
  const settings = effectivePricingSettings(data.settings, pricingProject);
  const rates = rateSource(project);
  const activeItems = editing ? editedItems : data.lineItems;
  const summary = computeQuote(activeItems, settings, project.model);
  const isTurnkey = project.model === "turnkey";

  const ctxValue: EditContextValue = {
    editing,
    saving,
    editedItems,
    updateItemNumeric,
    updateItemText,
    removeItem,
    editedProject,
    setEditedProject,
    editedQuote,
    setEditedQuote,
    editedHeaderFields,
    headerCustomized,
    setEditedHeaderFields,
    resetHeaderToWorkspace,
    editedTerms,
    setEditedTerms,
  };

  return (
    <EditContext.Provider value={ctxValue}>
      <div
        className={cn(
          "-mx-3 -mt-3 sm:-mx-6 sm:-mt-6 print:mx-0 print:mt-0",
          (chatOpen || historyOpen || auditLogOpen) && LUMEN_RAIL_OFFSET,
        )}
      >
        {/* Action bar — sticky, full bleed, never printed */}
        <ActionBar
          project={project}
          quote={quote}
          onStartEdit={startEdit}
          onCancelEdit={cancelEdit}
          onSaveEdit={saveEdit}
          onDownloadSummary={() => downloadSummary()}
          onCustomizeSummary={() => setSummaryCustomizerOpen(true)}
          summaryChanges={describePresentation(proposalPresentation)}
          onDownloadPdf={() =>
            void generatePdf("quote-full-doc", "full-quote", "full")
          }
          onDownloadCostingCsv={downloadCostingCsv}
          onEditIntake={() =>
            navigate({ to: "/new-quote", search: { project: pidNum } })
          }
          onDuplicate={async () => {
            if (cloning) return;
            setCloning(true);
            try {
              const copy = await cloneProject({
                data: { sourceProjectId: pidNum, mode: "copy" },
              });
              await qc.invalidateQueries({ queryKey: ["dashboard"] });
              toast.success("Project copied", {
                // Says what came across, because the structure is the reason
                // for copying in the first place.
                description: `${copy.referenceCode} — ${copy.lineItemCount} line item${
                  copy.lineItemCount === 1 ? "" : "s"
                }${
                  copy.customColumnCount > 0
                    ? ` and ${copy.customColumnCount} custom column${
                        copy.customColumnCount === 1 ? "" : "s"
                      }`
                    : ""
                }. Opening it now.`,
              });
              navigate({
                to: "/quote/$projectId",
                params: { projectId: String(copy.projectId) },
              });
            } catch (err) {
              toast.error("Couldn't copy this project", {
                description:
                  err instanceof Error ? err.message : "Please try again.",
              });
            } finally {
              setCloning(false);
            }
          }}
          onHistory={() => {
            setHistoryOpen((v) => !v);
            setChatOpen(false);
            setAuditLogOpen(false);
          }}
          onAuditLog={() => {
            setAuditLogOpen((v) => !v);
            setChatOpen(false);
            setHistoryOpen(false);
          }}
          onSendQuote={handleSendQuote}
          sending={emailSending}
          onRecordOutcome={() => setOutcomeOpen(true)}
          pendingCount={pendingChangeCount}
        />

        {/* Scrollable content */}
        <div className="px-3 pt-3 pb-10 sm:px-6 sm:pt-6 print:p-0 overflow-x-hidden">
          <div
            className={cn(
              chatOpen || historyOpen || auditLogOpen
                ? "min-w-0 w-full"
                : "max-w-4xl",
            )}
          >
            {/* Quote document column */}
            <div className={cn("w-full min-w-0 print-doc-container")}>
              {draftState?.exists && (
                <DraftNeedsDetails
                  showIssues={false}
                  controller={{
                    canEdit: quote.status === "draft",
                    answer: async (issue, value) => {
                      await answerDraftIssue({
                        data: { projectId: pidNum, issueId: issue.id, value },
                      });
                      void qc.invalidateQueries({
                        queryKey: draftStateKey(pidNum),
                      });
                      void qc.invalidateQueries({
                        queryKey: ["quote-page", pidNum],
                      });
                    },
                  }}
                  state={draftState}
                  onAskLumen={() => {
                    setChatOpen(true);
                    setHistoryOpen(false);
                    setAuditLogOpen(false);
                  }}
                />
              )}
              {/* ── Summary-only doc (print:block only in summary-print-mode) ── */}
              <div
                id="quote-summary-doc"
                className="summary-doc-only print-doc-card"
              >
                <SummaryDoc
                  project={project}
                  quote={quote}
                  summary={summary}
                  settings={settings}
                  lineItems={data.lineItems}
                  isTurnkey={isTurnkey}
                  presentation={proposalPresentation}
                  headerAssets={headerAssets}
                />
              </div>

              {/*
                The staged-changes banner used to sit here, above the
                document. It now lives inside Lumen, pinned above the
                composer — see `PendingChangesReview`. The document keeps its
                proposed-value highlights and its "Totals show the proposed
                values" note; only the approval controls moved, and only so
                they stay reachable from the bottom of a long quote.
              */}

              {/* ── Full quote document ─────────────────────────────────────── */}
              <div
                id="quote-full-doc"
                className="full-doc-only bg-card border rounded-xl p-8 space-y-8 shadow-sm print:shadow-none print:border-0 print:p-0 print-doc-card print:bg-white"
              >
                {draftState?.exists && !draftState.readiness.ready && (
                  <ProvisionalStamp />
                )}
                <DocHeader
                  project={project}
                  quote={quote}
                  settings={settings}
                  headerAssets={headerAssets}
                />
                <Separator />
                <ProjectInfoSection project={project} />
                <ScopeSection
                  project={project}
                  summary={editing ? summary : (proposedSummary ?? summary)}
                  activeItems={activeItems}
                  scopeText={quote.scopeText}
                  presentation={proposalPresentation}
                  jurisdictionClause={data.settings.scopeJurisdictionClause}
                />
                <UnknownCellsContext.Provider value={unknownCells}>
                  <FixtureSection
                    isTurnkey={isTurnkey}
                    summary={summary}
                    activeItems={activeItems}
                    pendingCtx={pendingCtx}
                    proposedItems={proposedItems}
                    proposedSummary={proposedSummary}
                    sheetColumns={parseSheetColumns(quote.customColumns)}
                  />
                </UnknownCellsContext.Provider>
                {draftState?.exists && !draftState.readiness.priceComplete && (
                  <p className="rounded-md border border-destructive/30 px-3 py-2 text-xs text-destructive">
                    Provisional totals — not a complete price. Still needed:{" "}
                    {draftState.readiness.priceBlockers
                      .slice(0, 4)
                      .map((i) => i.label)
                      .join("; ")}
                    {draftState.readiness.priceBlockers.length > 4
                      ? `; and ${draftState.readiness.priceBlockers.length - 4} more`
                      : ""}
                    .
                  </p>
                )}
                <TotalsSection
                  isTurnkey={isTurnkey}
                  summary={summary}
                  settings={settings}
                  rates={rates}
                  proposedSummary={!editing ? proposedSummary : undefined}
                  presentation={proposalPresentation}
                />
                {/* Switched off for this quote? Then neither the section nor
                    its "not applicable" placeholder belongs here. */}
                {proposalPresentation.options.showEnergySavings &&
                  !isEstimateQuote(summary) &&
                  (summary.wattsReduced > 0 ? (
                    <EnergySavingsSection
                      summary={summary}
                      settings={settings}
                      rates={rates}
                      presentation={proposalPresentation}
                      isTurnkey={isTurnkey}
                    />
                  ) : (
                    activeItems.some((li) => li.kind === "fixture") && (
                      <EnergySavingsPlaceholder summary={summary} />
                    )
                  ))}
                <TermsSection termsText={quote.termsText} />
                <InternalNotesSection
                  isTurnkey={isTurnkey}
                  quote={quote}
                  summary={summary}
                  project={project}
                />
                <SignatureBlock />
              </div>

              {/* ── Attached documents ───────────────────────────────────────
                  Deliberately OUTSIDE #quote-full-doc: these are internal
                  reference files, so they must never land in the generated
                  client PDFs or a printed quote. */}
              <ProjectDocumentsCard projectId={pidNum} />
            </div>

            {/* Lumen chat / version history / audit log — the shared rail */}
            {(chatOpen || historyOpen || auditLogOpen) && (
              /*
               * The rail, and below `lg` a full-height overlay.
               *
               * It used to be `hidden lg:flex`, which was tolerable while the
               * panel only held a conversation. Now that the approval
               * controls are in here, a narrow screen with that rule would
               * have had no way to accept or discard anything at all — so
               * under `lg` the same panel covers the document instead of
               * being dropped. It is still a sibling of the document, still
               * `print:hidden`, and the spacer above still only reserves
               * width at `lg` and up.
               */
              <LumenRail>
                {chatOpen && (
                  <LumenChatPanel
                    composerAccessory={
                      <Button
                        variant="outline"
                        size="sm"
                        className="self-start"
                        onClick={() =>
                          document
                            .getElementById("project-documents")
                            ?.scrollIntoView({
                              block: "start",
                              behavior: "smooth",
                            })
                        }
                      >
                        <IconRulerMeasure className="size-4" />
                        Read project drawings
                      </Button>
                    }
                    review={
                      /*
                       * Hidden while the document is in Edit mode, exactly as
                       * the old banner was: an approval recomputes the sheet
                       * underneath a half-finished hand edit. The changes stay
                       * staged — leaving Edit mode brings them back.
                       */
                      !editing && pendingBatches.length > 0 ? (
                        <PendingChangesReview
                          batches={pendingBatches}
                          quoteId={quote.id}
                          userName={viewer?.name ?? null}
                          onAccepted={() => {
                            qc.invalidateQueries({
                              queryKey: ["quote-page", pidNum],
                            });
                            qc.invalidateQueries({
                              queryKey: ["pending-changes", quote.id],
                            });
                            qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
                          }}
                          onDiscarded={() => {
                            qc.invalidateQueries({
                              queryKey: ["pending-changes", quote.id],
                            });
                          }}
                          accepting={acceptingProposals}
                        />
                      ) : null
                    }
                    adapter={{
                      ...buildProposalAdapter({
                        projectId: pidNum,
                        quoteId: quote.id,
                        quoteNumber: quote.quoteNumber,
                        pendingBatches,
                        userName: viewer?.name ?? null,
                        canEdit: true,
                        insights: insightsFromAnalysis(
                          quoteAnalysis,
                          async (staged) => {
                            await savePendingBatch({
                              data: {
                                quoteId: quote.id,
                                instruction: staged.instruction,
                                summary: staged.summary,
                                ops: staged.ops,
                                createdBy: viewer?.name ?? null,
                              },
                            });
                            qc.invalidateQueries({
                              queryKey: ["pending-changes", quote.id],
                            });
                            toast.success(
                              "Change staged — review the pending changes in this chat.",
                            );
                          },
                        ),
                        onStaged: () =>
                          qc.invalidateQueries({
                            queryKey: ["pending-changes", quote.id],
                          }),
                      }),
                      starters: buildStarters(quoteAnalysis),
                      intercept: draftState?.exists
                        ? async (text: string) => {
                            const r = await answerDraftQuestion({
                              data: { projectId: pidNum, text },
                            });
                            if (!r.handled) return null;
                            qc.invalidateQueries({
                              queryKey: ["quote-page", pidNum],
                            });
                            qc.invalidateQueries({
                              queryKey: draftStateKey(pidNum),
                            });
                            qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
                            return r.text;
                          }
                        : undefined,
                    }}
                    title={project.name}
                    onClose={() => setChatOpen(false)}
                  />
                )}
                {historyOpen && (
                  <VersionHistoryPanel
                    quoteId={quote.id}
                    onClose={() => setHistoryOpen(false)}
                  />
                )}
                {auditLogOpen && (
                  <AuditLogPanel
                    quoteId={quote.id}
                    onClose={() => setAuditLogOpen(false)}
                  />
                )}
              </LumenRail>
            )}
          </div>
        </div>
        {/* end px-6 scrollable content */}
      </div>

      {/* Floating "Ask Lumen AI" button — fixed bottom-right, hidden when panel open or printing */}
      {!chatOpen && !historyOpen && !auditLogOpen && (
        <LumenLauncher
          onClick={() => {
            setChatOpen(true);
            setHistoryOpen(false);
            setAuditLogOpen(false);
          }}
          count={pendingChangeCount}
          label={
            pendingChangeCount > 0
              ? `Ask Lumen AI — ${pendingChangeCount} change${pendingChangeCount !== 1 ? "s" : ""} pending review`
              : "Ask Lumen AI"
          }
          tooltip={
            pendingChangeCount > 0
              ? `${pendingChangeCount} change${pendingChangeCount !== 1 ? "s" : ""} waiting for review`
              : "Ask Lumen AI"
          }
        />
      )}

      {/* ── Customize the one-page summary ─────────────────────────────────
          The preview is the real `SummaryDoc`, passed in as a render prop so
          what is shown here is literally what gets printed. */}
      <SummaryCustomizerDialog
        open={summaryCustomizerOpen}
        onOpenChange={setSummaryCustomizerOpen}
        savedPresentation={proposalPresentation}
        onSave={saveSummaryOptions}
        onDownload={(next) => downloadSummary(next)}
        saving={savingSummaryOptions}
        downloading={pdfGenerating === "summary"}
        isTurnkey={isTurnkey}
        renderPreview={(next) => (
          <SummaryDoc
            project={project}
            quote={quote}
            summary={summary}
            settings={settings}
            lineItems={data.lineItems}
            isTurnkey={isTurnkey}
            presentation={next}
            headerAssets={headerAssets}
          />
        )}
      />

      {/* ── What the customer did ────────────────────────────────────────── */}
      <RecordOutcomeDialog
        open={outcomeOpen}
        onOpenChange={setOutcomeOpen}
        quoteNumber={quote.quoteNumber}
        current={{
          outcome: (quote.outcome as QuoteOutcome | null) ?? null,
          reason: quote.outcomeReason ?? null,
        }}
        saving={savingOutcome}
        onSave={(next) => void handleRecordOutcome(next)}
      />

      {/* ── PDF generation overlay ── painted before html2pdf blocks the thread ── */}
      {pdfGenerating && (
        <div
          className="fixed inset-0 z-[2000] flex items-center justify-center bg-background/75 backdrop-blur-sm print:hidden"
          style={{ animation: "page-enter 0.15s ease-out both" }}
        >
          <div className="flex flex-col items-center gap-5 rounded-2xl border bg-card px-12 py-10 shadow-2xl max-w-xs w-full mx-4">
            {/* Animated icon */}
            <div className="relative flex items-center justify-center">
              <div
                className="absolute size-16 rounded-full bg-primary/10 animate-ping"
                style={{ animationDuration: "1.5s" }}
              />
              <div className="relative flex size-14 items-center justify-center rounded-full bg-primary/10">
                <IconLoader2 className="size-7 text-primary animate-spin" />
              </div>
            </div>

            {/* Text */}
            <div className="text-center space-y-1.5">
              <p className="text-base font-semibold text-foreground">
                {pdfGenerating === "summary"
                  ? "Building summary PDF"
                  : emailSending
                    ? "Sending quote"
                    : "Building full PDF"}
              </p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {emailSending
                  ? "Rendering PDF and sending to contact email…"
                  : "Rendering the document at full resolution — usually 5–15 seconds"}
              </p>
            </div>

            {/* Animated progress bar */}
            <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full rounded-full bg-primary"
                style={{
                  width: "100%",
                  backgroundImage:
                    "linear-gradient(90deg, transparent 0%, hsl(var(--primary)) 40%, hsl(var(--primary)/0.6) 60%, transparent 100%)",
                  backgroundSize: "200% 100%",
                  animation: "shimmer 1.4s ease-in-out infinite",
                }}
              />
            </div>

            <p className="text-[11px] text-muted-foreground">
              Please wait — do not close this tab
            </p>
          </div>
        </div>
      )}
    </EditContext.Provider>
  );
}
