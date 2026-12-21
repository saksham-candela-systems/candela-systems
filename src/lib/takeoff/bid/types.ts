/**
 * Multi-trade bid takeoff — result types. A null quantity means it could
 * not be determined; the reason is always in `notes`.
 */
import type { TradeKey } from "./trades";

export type ItemScope = "new" | "remove" | "relocate" | "reinstall" | "remain";

export type IndexRow = {
  sheet: string;
  /** Building from the sheet's own drawing-number cell. */
  building?: string | null;
  revisionReason?: string | null;
  title: string | null;
  discipline: string;
  trade: TradeKey | null;
  issue: string;
  fileName: string;
  page: number;
  status: "current" | "superseded" | "unresolved" | "unreadable";
  /** For superseded rows: the issue that replaced it. */
  supersededBy: string | null;
};

export type UnreadablePage = { fileName: string; page: number; reason: string };

export type BidLine = {
  id: string;
  trade: TradeKey;
  csi: string;
  csiTitle: string;
  /** True when the CSI section was found in the provided specs. */
  csiFromSpecs: boolean;
  scope: ItemScope;
  code: string | null;
  description: string;
  unit: "EA" | "LF" | "LS" | "SF" | "CY";
  /** Per drawing sheet; null = that sheet could not be counted. */
  perSheet: Record<string, number | null>;
  qty: number | null;
  /**
   * The quantity is a verified minimum: some regions/groups were unreadable
   * or an overlapping view needs review. Shown as "at least qty".
   */
  qtyAtLeast?: boolean;
  /** Typed rating from extraction (cost-distinct: never merged across). */
  rating?: {
    size: string | null;
    poles: number | null;
    amps: number | null;
    kva: number | null;
    voltage: string | null;
  } | null;
  /**
   * Who supplies the item. install_only = furnished by others (stated on
   * the drawings): installation labor is priced, supply is not.
   */
  supply?: "furnish_install" | "install_only";
  dwg: string;
  details: string;
  scheduleQty: number | null;
  scheduleSource: string | null;
  materialRate: number | null;
  laborHours: number | null;
  rateSource: string | null;
  notes: string[];
  /** Building the line belongs to; set when known at aggregation. */
  building?: string | null;
  /** Product identity (lighting fixtures); kept through pricing/export. */
  definition?: import("../lighting/types").DefinitionRef | null;
  /** Explicit system/equipment class from definition context, if any. */
  system?: string | null;
  /**
   * Item category from the line's own source (fixture schedule, legend
   * category, definition text, one-line gear). Pricing uses this — never
   * the mere presence of a definition or tag.
   */
  category?: import("../itemCategory").ItemCategory;
  /** Glossary item type from the reader; preferred over description matching. */
  itemType?: string | null;
  /** Price Book rate trace (set:key[+company@vN]) and match reasons. */
  costRef?: {
    ref: string | null;
    setCode: string;
    status: "matched" | "missing" | "ambiguous";
    reasons: string[];
  } | null;
  /**
   * View-level scope assigned before aggregation: "BASE", an alternate id
   * ("EC-1", "ALT-1") or "UNRESOLVED". The same type in BASE and EC-1 is two
   * lines.
   */
  viewScope?: string;
  /** Supply priced by a package with no accepted vendor quote yet. */
  awaitingQuote?: { package: string; budgetPerUnit: number | null } | null;
};

export type SpecSection = {
  number: string;
  title: string;
  fileName: string;
  page: number;
};

export type Alternate = {
  label: string;
  kind: "add" | "deduct" | "unknown";
  description: string;
  source: string;
};

export type VerifyCheck = {
  check: string;
  ok: boolean;
  detail: string;
};

export type BidHeader = {
  projectName: string | null;
  /** Only a project ID stated in the documents; never a default. */
  projectId?: string | null;
  client: string | null;
  bidDate: string | null;
  addendaReviewed: string | null;
  preparedDate: string;
  sources: Record<string, string>;
};

export type BidResult = {
  builtAt: string;
  header: BidHeader;
  prefixesFound: string[];
  index: IndexRow[];
  unreadable: UnreadablePage[];
  specSections: SpecSection[];
  lines: BidLine[];
  alternates: Alternate[];
  allowances: (Alternate & { amount: number | null })[];
  checks: VerifyCheck[];
  /** Plain-language open items for the estimator. */
  openItems: string[];
  mismatches: string[];
  /** Typed readiness blockers for the complete bid (coverage, systems…). */
  blockers?: import("../est/readiness").Blocker[];
  responsibilityConflicts?: import("../evidence/responsibility").ResponsibilityConflict[];
  /** Gear from one-lines / risers / schedules, merged across views. */
  equipment?: import("../evidence/equipment").Equipment[];
  /** Who furnishes/installs/connects/tests etc., with sources. */
  responsibilities?: import("../evidence/responsibility").Responsibility[];
  /** Systems found in the drawings vs systems an active reader counted. */
  systems?: import("../evidence/scope").SystemCoverage[];
  /** The explicitly selected Price Book that priced the lines, if any. */
  costBook?: { setCode: string; title: string; label: string } | null;
};
