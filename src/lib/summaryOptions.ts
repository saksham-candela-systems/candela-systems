/**
 * src/lib/summaryOptions.ts
 *
 * Which rows appear on the one-page client-facing Proposal Summary.
 *
 * Why this exists: the summary is rendered twice — on screen (`SummaryDoc` in
 * `quote.$projectId.tsx`) and into the downloaded PDF (`buildQuotePdf("summary")`,
 * a programmatic jsPDF builder). Those are two completely separate renderers, so
 * the ONLY way they can be guaranteed to agree is for both to read the same
 * flags from here. Never hardcode a visibility rule in either renderer.
 *
 * Customer preferences genuinely vary — some want every cost line broken out,
 * others want a single number and nothing else — so this is per quote
 * (`quotes.summary_options`), not a global setting.
 *
 * Stored as JSON text. Parsing is deliberately forgiving: an unknown/absent/
 * malformed value falls back to the default (everything shown), so a quote saved
 * before this feature existed reads exactly as it always did.
 */

export type SummaryOptionKey =
  // Project Information block
  | "showProjectInfo"
  | "showContact"
  | "showEmail"
  | "showSite"
  | "showBuildingType"
  | "showUtility"
  | "showScopeField"
  // Scope of Work block
  | "showScopeOfWork"
  | "showFixtureCount"
  | "showLoadReduction"
  | "showProjectModel"
  /**
   * The Energy Savings & Incentives block — chart, kWh/yr, bill savings,
   * payback. Only ever appeared on the full quote document, never the
   * one-page summary, so it has its own switch: hiding the "Load reduction"
   * figure shouldn't silently take a whole section with it.
   */
  | "showEnergySavings"
  // Investment Summary block
  | "showMaterials"
  | "showLabor"
  | "showEquipmentRecycling"
  /**
   * Misc $/fixture from the costing grid. Inside every line's price and
   * therefore inside the subtotal, but it had no row — so the cost lines
   * above the subtotal did not add up to it.
   */
  | "showMisc"
  /**
   * The difference a rewritten pricing formula on the intake sheet makes.
   * Same reason: it is in the subtotal, so it needs somewhere to be seen.
   */
  | "showSheetAdjustment"
  | "showSubtotal"
  | "showIncentive"
  /**
   * The per-fixture rebates from the costing grid, which used to be folded
   * into the incentive row above and left out of its caption. Its own flag,
   * because it is earned a different way — and defaulting to shown, so the
   * split appears on every quote until somebody deliberately collapses it.
   */
  | "showManualIncentive"
  | "showBonus"
  | "showDeposit";

export type SummaryOptions = Record<SummaryOptionKey, boolean>;

/**
 * Everything visible. This is what every existing quote gets, so adding this
 * feature changes no current proposal until someone deliberately hides a row.
 *
 * Note there is no flag for the Net / Total row: a proposal without a price is
 * not a proposal, so that row is always printed.
 */
export const DEFAULT_SUMMARY_OPTIONS: SummaryOptions = {
  showProjectInfo: true,
  showContact: true,
  showEmail: true,
  showSite: true,
  showBuildingType: true,
  showUtility: true,
  showScopeField: true,
  showScopeOfWork: true,
  showFixtureCount: true,
  showLoadReduction: true,
  showProjectModel: true,
  showEnergySavings: true,
  showMaterials: true,
  showLabor: true,
  showEquipmentRecycling: true,
  showMisc: true,
  showSheetAdjustment: true,
  showSubtotal: true,
  showIncentive: true,
  showManualIncentive: true,
  showBonus: true,
  showDeposit: true,
};

/** Grouping + copy for the customizer UI, so the labels can't drift from the flags. */
export type SummaryOptionGroup = {
  title: string;
  hint: string;
  items: { key: SummaryOptionKey; label: string; hint?: string }[];
};

export const SUMMARY_OPTION_GROUPS: SummaryOptionGroup[] = [
  {
    title: "Investment summary",
    hint: "The price breakdown. The final total is always shown.",
    items: [
      {
        key: "showMisc",
        label: "Misc / Fixture",
        hint: "Per-fixture extras from the costing grid. Only appears when there are any.",
      },
      {
        key: "showSheetAdjustment",
        label: "Sheet-formula pricing adjustment",
        hint: "The difference a rewritten pricing formula on the intake sheet makes.",
      },
      { key: "showSubtotal", label: "Subtotal" },
      {
        key: "showIncentive",
        label: "ComEd Incentive",
        hint: "The watt-based utility rebate. Only appears when there is one to show.",
      },
      {
        key: "showManualIncentive",
        label: "Per-fixture Incentive",
        hint: "Rebates entered per fixture on the costing grid. Hide to collapse the incentive split.",
      },
      { key: "showBonus", label: "Made-in-IL Bonus" },
      {
        key: "showDeposit",
        label: "Deposit",
        hint: "Hide for projects that don't take a deposit.",
      },
    ],
  },
  {
    title: "Scope of work",
    hint: "The written scope and the three headline figures under it.",
    items: [
      { key: "showScopeOfWork", label: "Scope description" },
      { key: "showFixtureCount", label: "Fixture count" },
      {
        key: "showLoadReduction",
        label: "Load reduction",
        hint: "Hide when the job isn't being sold on energy savings.",
      },
      { key: "showProjectModel", label: "Project model" },
      {
        key: "showEnergySavings",
        label: "Energy Savings & Incentives",
        hint: "The chart and payback figures. Full quote only — never on the one-page summary.",
      },
    ],
  },
  {
    title: "Project information",
    hint: "Customer name always appears.",
    items: [
      { key: "showProjectInfo", label: "Whole section" },
      { key: "showContact", label: "Contact person" },
      { key: "showEmail", label: "Email" },
      { key: "showSite", label: "Site address" },
      { key: "showBuildingType", label: "Building type" },
      { key: "showUtility", label: "Utility" },
      { key: "showScopeField", label: "Scope line" },
    ],
  },
];

/**
 * Named starting points. "Total only" is the case from the client meeting:
 * a simple job where the customer just wants one number.
 */
export const SUMMARY_PRESETS: {
  id: string;
  label: string;
  description: string;
  options: SummaryOptions;
}[] = [
  {
    id: "full",
    label: "Full breakdown",
    description: "Every cost line and figure — the standard proposal.",
    options: { ...DEFAULT_SUMMARY_OPTIONS },
  },
  {
    id: "price-only",
    label: "Price only",
    description: "Costs collapse into one total. Scope and site details stay.",
    options: {
      ...DEFAULT_SUMMARY_OPTIONS,
      showEnergySavings: false,
      showMaterials: false,
      showLabor: false,
      showEquipmentRecycling: false,
      showMisc: false,
      showSheetAdjustment: false,
      showSubtotal: false,
      showIncentive: false,
      showManualIncentive: false,
      showBonus: false,
      showDeposit: false,
    },
  },
  {
    id: "total-only",
    label: "Total only",
    description: "Just the customer, the scope description and the total.",
    options: {
      showProjectInfo: true,
      showContact: true,
      showEmail: false,
      showSite: true,
      showBuildingType: false,
      showUtility: false,
      showScopeField: false,
      showScopeOfWork: true,
      showFixtureCount: false,
      showLoadReduction: false,
      showProjectModel: false,
      showEnergySavings: false,
      showMaterials: false,
      showLabor: false,
      showEquipmentRecycling: false,
      showMisc: false,
      showSheetAdjustment: false,
      showSubtotal: false,
      showIncentive: false,
      showManualIncentive: false,
      showBonus: false,
      showDeposit: false,
    },
  },
];

/**
 * Reads the stored JSON back into a full options object.
 *
 * Anything missing or non-boolean takes the default, so a row added to this
 * file in a later release automatically shows up on quotes saved before it
 * existed (rather than being silently hidden, which is the dangerous direction
 * for a document a customer reads).
 */
export function parseSummaryOptions(
  raw: string | null | undefined,
): SummaryOptions {
  const result: SummaryOptions = { ...DEFAULT_SUMMARY_OPTIONS };
  if (!raw) return result;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return result;
  const outer = parsed as Record<string, unknown>;
  // Rows became renameable in version 2, which nests the flags under
  // `options`. Older quotes stored them at the top level.
  const record = (
    outer.options && typeof outer.options === "object" ? outer.options : outer
  ) as Record<string, unknown>;
  for (const key of Object.keys(result) as SummaryOptionKey[]) {
    if (typeof record[key] === "boolean") result[key] = record[key] as boolean;
  }
  return result;
}

export function serializeSummaryOptions(options: SummaryOptions): string {
  return JSON.stringify(options);
}

export function isDefaultSummaryOptions(options: SummaryOptions): boolean {
  return (Object.keys(DEFAULT_SUMMARY_OPTIONS) as SummaryOptionKey[]).every(
    (key) => options[key] === DEFAULT_SUMMARY_OPTIONS[key],
  );
}

/** How many rows are currently hidden — drives the "3 hidden" badge in the UI. */
export function countHiddenSummaryOptions(options: SummaryOptions): number {
  return (Object.keys(DEFAULT_SUMMARY_OPTIONS) as SummaryOptionKey[]).filter(
    (key) => !options[key],
  ).length;
}

/**
 * What to call the final figure.
 *
 * With a breakdown above it, "Net Project Investment" is the meaningful label
 * (it is net of incentives). With every breakdown row hidden there is nothing to
 * be "net" of on the page, and the customer asked for one number — so it reads
 * as a plain "Total". Both renderers call this so the wording can't diverge.
 */
export function summaryNetLabel(visibleBreakdownRows: number): string {
  return visibleBreakdownRows === 0 ? "Total" : "Net Project Investment";
}

export function matchingPresetId(options: SummaryOptions): string | null {
  const found = SUMMARY_PRESETS.find((preset) =>
    (Object.keys(DEFAULT_SUMMARY_OPTIONS) as SummaryOptionKey[]).every(
      (key) => preset.options[key] === options[key],
    ),
  );
  return found?.id ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Renaming rows, and adding one-off rows
//
// Hiding a row was never the whole request: "remove or change, frankly —
// there might be something unique in this one we just want to hard key".
// So alongside the on/off flags a quote can carry its own wording for any
// labelled row, plus extra rows that exist on this proposal only.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Every row on the summary that has a label someone might want to reword.
 *
 * Each visibility flag names exactly one labelled row, so the option keys do
 * double duty here. The three extras have no flag of their own: the customer
 * name and the final total are always printed, and the section heading isn't
 * a row at all.
 */
export type SummaryLabelKey =
  | SummaryOptionKey
  | "customer"
  | "net"
  | "investmentSection";

export const DEFAULT_SUMMARY_LABELS: Record<SummaryLabelKey, string> = {
  // Project Information
  showProjectInfo: "Project Information",
  customer: "Customer",
  showContact: "Contact",
  showEmail: "Email",
  showSite: "Site",
  showBuildingType: "Building type",
  showUtility: "Utility",
  showScopeField: "Scope",
  // Scope of Work
  showScopeOfWork: "Scope of Work",
  showFixtureCount: "Fixture count",
  showLoadReduction: "Load reduction",
  showProjectModel: "Project model",
  showEnergySavings: "Energy Savings & Incentives",
  // Investment Summary
  investmentSection: "Investment Summary",
  showMaterials: "Materials",
  showLabor: "Labor",
  showEquipmentRecycling: "Equipment & Recycling",
  showMisc: "Misc / Fixture",
  showSheetAdjustment: "Sheet-formula pricing adjustment",
  showSubtotal: "Subtotal",
  showIncentive: "ComEd Incentive",
  showManualIncentive: "Per-fixture Incentive",
  showBonus: "Made-in-IL Bonus",
  net: "Net Project Investment",
  showDeposit: "Deposit",
};

/**
 * A row that exists on this proposal only — a permit fee, a note about what is
 * included, a payment term.
 *
 * `value` is free text on purpose. These rows are printed exactly as typed and
 * deliberately do **not** change any total: the price comes from the job
 * costing sheet, and a summary whose figures disagreed with the detailed quote
 * and the stored grand total would be worse than no feature at all.
 */
export type SummaryCustomRow = {
  id: string;
  label: string;
  value: string;
  /** Printed with the cost breakdown, or below the final total. */
  position: "before_total" | "after_total";
};

/** Everything that decides how one quote's summary reads. */
export type ProposalPresentation = {
  options: SummaryOptions;
  /** Only the rows that have been reworded appear here. */
  labels: Partial<Record<SummaryLabelKey, string>>;
  customRows: SummaryCustomRow[];
};

export const DEFAULT_PRESENTATION: ProposalPresentation = {
  options: { ...DEFAULT_SUMMARY_OPTIONS },
  labels: {},
  customRows: [],
};

/** Current shape of the stored JSON. Version 1 was the bare flags object. */
const PRESENTATION_VERSION = 2;

const LABEL_KEYS = Object.keys(DEFAULT_SUMMARY_LABELS) as SummaryLabelKey[];

export function isSummaryLabelKey(v: unknown): v is SummaryLabelKey {
  return typeof v === "string" && LABEL_KEYS.includes(v as SummaryLabelKey);
}

export function isSummaryOptionKey(v: unknown): v is SummaryOptionKey {
  return (
    typeof v === "string" &&
    Object.hasOwn(DEFAULT_SUMMARY_OPTIONS, v as SummaryOptionKey)
  );
}

/** Caps kept deliberately generous — they exist to stop a runaway write, not to ration. */
const MAX_LABEL_LENGTH = 80;
const MAX_CUSTOM_VALUE_LENGTH = 120;
export const MAX_CUSTOM_ROWS = 12;

function cleanLabel(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * Reads the stored JSON back into the full presentation.
 *
 * Understands both shapes: the bare `{showX: true}` object written before rows
 * could be renamed, and the current envelope. Anything unrecognised falls back
 * to the default (visible, standard wording), which is the safe direction for
 * a document a customer reads.
 */
export function parseProposalPresentation(
  raw: string | null | undefined,
): ProposalPresentation {
  const result: ProposalPresentation = {
    options: { ...DEFAULT_SUMMARY_OPTIONS },
    labels: {},
    customRows: [],
  };
  if (!raw) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return result;
  const record = parsed as Record<string, unknown>;

  // Version 1 stored the flags at the top level; version 2 nests them.
  const flagSource = (
    record.options && typeof record.options === "object"
      ? record.options
      : record
  ) as Record<string, unknown>;
  for (const key of Object.keys(result.options) as SummaryOptionKey[]) {
    if (typeof flagSource[key] === "boolean")
      result.options[key] = flagSource[key] as boolean;
  }

  if (record.labels && typeof record.labels === "object") {
    for (const [key, value] of Object.entries(
      record.labels as Record<string, unknown>,
    )) {
      if (!isSummaryLabelKey(key)) continue;
      const label = cleanLabel(value, MAX_LABEL_LENGTH);
      // A rename back to the standard wording is stored as no rename at all.
      if (label && label !== DEFAULT_SUMMARY_LABELS[key])
        result.labels[key] = label;
    }
  }

  if (Array.isArray(record.customRows)) {
    for (const entry of record.customRows.slice(0, MAX_CUSTOM_ROWS)) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      const label = cleanLabel(row.label, MAX_LABEL_LENGTH);
      if (!label) continue;
      result.customRows.push({
        id:
          typeof row.id === "string" && row.id.trim()
            ? row.id.trim().slice(0, 64)
            : `row-${result.customRows.length + 1}`,
        label,
        value: cleanLabel(row.value, MAX_CUSTOM_VALUE_LENGTH) ?? "",
        position:
          row.position === "after_total" ? "after_total" : "before_total",
      });
    }
  }

  return result;
}

export function serializeProposalPresentation(
  presentation: ProposalPresentation,
): string {
  return JSON.stringify({
    version: PRESENTATION_VERSION,
    options: presentation.options,
    labels: presentation.labels,
    customRows: presentation.customRows,
  });
}

/** The wording for one row — the quote's own, or the standard. */
export function summaryLabel(
  presentation: ProposalPresentation,
  key: SummaryLabelKey,
  fallback?: string,
): string {
  const override = presentation.labels[key]?.trim();
  return override || fallback || DEFAULT_SUMMARY_LABELS[key];
}

export function isDefaultPresentation(p: ProposalPresentation): boolean {
  return (
    isDefaultSummaryOptions(p.options) &&
    Object.keys(p.labels).length === 0 &&
    p.customRows.length === 0
  );
}

/**
 * A short plain-English note of how this proposal differs from the standard
 * one — shown beside the Download menu item so a customised quote is obvious
 * without opening the dialog.
 */
export function describePresentation(p: ProposalPresentation): string | null {
  const hidden = countHiddenSummaryOptions(p.options);
  const renamed = Object.keys(p.labels).length;
  const added = p.customRows.length;
  const parts: string[] = [];
  if (hidden) parts.push(`${hidden} hidden`);
  if (renamed) parts.push(`${renamed} renamed`);
  if (added) parts.push(`${added} added`);
  return parts.length ? parts.join(" · ") : null;
}

export function newCustomRowId(): string {
  return `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
