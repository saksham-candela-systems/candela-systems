/**
 * src/lib/quickQuote.ts
 *
 * Quick Quote, step 1: a plain-language request becomes a reviewable intake.
 *
 * Pure and shared by server and client. The AI only PROPOSES values; this
 * module decides what survives:
 *   - `aiExtractionSchema` is the strict shape the model must return.
 *   - `groundExtraction` drops anything not traceable to the user's own words
 *     (no invented products, prices, customers) and reads cost units from the
 *     text itself, so "$45/hour" can never become "$45 per fixture".
 *   - `mergeIntake` applies a clarification/correction without losing what
 *     was already known.
 *   - `missingInfo` explains what is still needed before a proposal.
 */

import { z } from "zod";
import {
  annotateTableUnits,
  parseCollapsedRows,
  parseSourceRows,
  projectRates,
  ROW_FIELD_LABEL,
  type RowField,
  type SourceRow,
  type SourceRows,
  sharedFieldUnits,
} from "@/lib/quickQuoteTables";

export const QUICK_QUOTE_EXAMPLE =
  "Create a proposal for 100 Product X fixtures, material cost $120 per fixture, and installation labor $45 per fixture.";

export type CostUnit = "per_fixture" | "per_hour" | "total" | "unknown";
/**
 * user = taken from the request or typed in review; previous_quote = taken
 * from a source quote the user previewed and applied; default = an existing
 * workspace default the user was shown; missing = not supplied.
 */
export type FieldSource =
  | "user"
  | "previous_quote"
  | "default"
  | "missing"
  /** Read from a photo/scan the user uploaded and then chose to apply. */
  | "upload";

/** The uploaded document a value was read from — shown beside the value. */
export type UploadOrigin = {
  attachmentId: string;
  filename: string;
  /** `<attachmentId>:<row key>` — lets a re-applied reading update its own rows. */
  key?: string;
};

/** Where a previous-quote value came from: shown beside the value. */
export type QuoteOrigin = {
  quoteId: number;
  quoteNumber: string;
  /** ISO date the source quote was sent (or created, when never sent). */
  date: string;
  dateLabel: "sent" | "created";
  /** The source line the value was read from. */
  lineDescription?: string;
};

export const COST_UNIT_LABEL: Record<CostUnit, string> = {
  per_fixture: "per fixture",
  per_hour: "per hour",
  total: "total",
  unknown: "unit unclear",
};

export type TextField = {
  value: string | null;
  source: FieldSource;
  /** Typed in review: a later re-read only replaces it when the latest clarification says so. */
  edited?: boolean;
  upload?: UploadOrigin;
};
export type Cost = {
  amount: number | null;
  unit: CostUnit | null;
  source: FieldSource;
  /** Set when `source` is "previous_quote": the historical price's quote and date. */
  origin?: QuoteOrigin;
  /** Typed in review — see `TextField.edited`. */
  edited?: boolean;
  upload?: UploadOrigin;
  /**
   * The charge as the user named it ("Misc. materials/recycling"). Kept on
   * line misc/recycling charges so a combined charge stays explained.
   */
  label?: string;
};

/**
 * A number that is either known or unknown. `null` is "not supplied" and is
 * never treated as 0 — an explicit 0 (e.g. a delamped fixture's 0 W) is a
 * real value and survives every step.
 */
export type NumField = {
  value: number | null;
  source: FieldSource;
  edited?: boolean;
  upload?: UploadOrigin;
};

/**
 * Project and customer details, keyed by the costing sheet's own field
 * names (`DraftPayload`). `siteName` and `scopeSummary` are the exceptions:
 * the sheet has no site field (it is kept in the proposal notes) and the
 * sheet's `scope` is the one-line Project Information scope, distinct from
 * the turnkey/labor-only material mode.
 */
export const PROJECT_DETAIL_KEYS = [
  "siteName",
  "address",
  "buildingUnit",
  "city",
  "state",
  "postalCode",
  "country",
  "contactPerson",
  "contactEmail",
  "buildingType",
  "utilityCompany",
  "scopeSummary",
  "estimatorName",
  "estimatorEmail",
] as const;
export type ProjectDetailKey = (typeof PROJECT_DETAIL_KEYS)[number];
export type ProjectDetails = Partial<Record<ProjectDetailKey, TextField>>;

export const PROJECT_DETAIL_LABEL: Record<ProjectDetailKey, string> = {
  siteName: "Site / building name",
  address: "Street address",
  buildingUnit: "Building / unit",
  city: "City",
  state: "State",
  postalCode: "ZIP / postal code",
  country: "Country",
  contactPerson: "Customer contact",
  contactEmail: "Customer contact email",
  buildingType: "Building type",
  utilityCompany: "Utility company",
  scopeSummary: "Short project scope",
  estimatorName: "Estimator name",
  estimatorEmail: "Estimator email",
};

/** The costing sheet's four project budgets (`BudgetKey` in sheetModel). */
export const QQ_BUDGET_KEYS = [
  "equipment",
  "dumpster",
  "sample",
  "misc",
] as const;
export type QQBudgetKey = (typeof QQ_BUDGET_KEYS)[number];
export type BudgetField = {
  amount: number | null;
  notes: string;
  source: FieldSource;
  edited?: boolean;
};
export const QQ_BUDGET_LABEL: Record<QQBudgetKey, string> = {
  equipment: "Equipment budget",
  dumpster: "Dumpster budget",
  sample: "Sample budget",
  misc: "Project miscellaneous budget",
};

/** Project-level rates; keys match `DraftPayload`. */
export const RATE_KEYS = [
  "internalLaborRate",
  "incentiveAmount",
  "incentivePerWatt",
  "energyRatePerKwh",
  "annualOperatingHours",
] as const;
export type RateKey = (typeof RATE_KEYS)[number];
export const RATE_LABEL: Record<RateKey, string> = {
  internalLaborRate: "Internal labor rate ($/hr)",
  incentiveAmount: "Project incentive amount ($)",
  incentivePerWatt: "Incentive rate ($/W)",
  energyRatePerKwh: "Electricity rate ($/kWh)",
  annualOperatingHours: "Annual operating hours",
};

/** Per-line optional charges stored on the fixture row. */
export const LINE_CHARGE_KEYS = ["misc", "recycling", "incentive"] as const;
export type LineChargeKey = (typeof LINE_CHARGE_KEYS)[number];
export const LINE_CHARGE_LABEL: Record<LineChargeKey, string> = {
  misc: "Miscellaneous",
  recycling: "Recycling / disposal",
  incentive: "Incentive",
};

/**
 * A named charge that is NOT a fixture line: recycling, disposal, lift
 * rental, permits, miscellaneous materials. It never becomes a replacement
 * product, never adds to the fixture count, and has no labor of its own.
 *
 *   per_fixture — `amount` × the quantity of the lines it applies to
 *   lump_sum    — `amount` once
 */
export type AdditionalCostBasis = "per_fixture" | "lump_sum";
export type AdditionalCost = {
  id: string;
  description: string;
  amount: number | null;
  /** null = the text didn't say; asked, never guessed. */
  basis: AdditionalCostBasis | null;
  /**
   * Which fixture lines a per-fixture charge covers. "all" = every line;
   * line ids = only those; null = not stated (fine with one line, asked when
   * there are several).
   */
  appliesTo: "all" | string[] | null;
  source: FieldSource;
  edited?: boolean;
  upload?: UploadOrigin;
};

export const ADDITIONAL_COST_BASIS_LABEL: Record<AdditionalCostBasis, string> =
  {
    per_fixture: "per fixture",
    lump_sum: "lump sum",
  };

/** A photo or scan stored for this draft (private storage, owner-scoped key). */
export type QuickQuoteAttachment = {
  id: string;
  s3Key: string;
  filename: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  status: "uploaded" | "processing" | "read" | "failed";
  error?: string | null;
  /** The last reading, kept so it can be reviewed again after reopening. */
  result?: import("@/lib/quickQuoteUpload").UploadReading | null;
  /** Set once its reading has been applied to the intake. */
  appliedAt?: string | null;
};
export type QuickQuoteLine = {
  id: string;
  /** The replacement product being supplied/installed (e.g. "Product A"). */
  product: string | null;
  /**
   * The existing fixture being replaced (e.g. "2x4 3-lamp T8 troffer").
   * Optional so drafts saved before it existed still load; maps to the
   * costing sheet's Description, while `product` maps to LED Retrofit.
   */
  existingFixture?: string | null;
  quantity: number | null;
  material: Cost;
  labor: Cost;
  /**
   * Labor hours, needed only when labor is an hourly rate. `per_fixture` =
   * hours per fixture; `total` = hours for the whole line. Optional so drafts
   * saved before this existed still load.
   */
  laborHours?: LaborHours;
  /** Provenance of product and quantity when not simply typed by the user. */
  productSource?: FieldSource;
  quantitySource?: FieldSource;
  /** The source-quote line this line is based on, if any. */
  basedOn?: QuoteOrigin;
  /** Quantity typed in review — see `TextField.edited`. */
  quantityEdited?: boolean;
  /** The uploaded document this line was read from, if any. */
  upload?: UploadOrigin;
  /**
   * Optional costing-sheet fields (all optional so older drafts load):
   * misc → miscCost, recycling → recyclingCost, incentive →
   * incentivePerFixture. Each may be per fixture or a line total.
   */
  misc?: Cost;
  recycling?: Cost;
  incentive?: Cost;
  /** Existing / proposed watts per fixture. Unknown stays null, never 0. */
  wattsBefore?: NumField;
  wattsAfter?: NumField;
  /** Material markup override for this line only, percent. */
  markupPct?: NumField;
  /** Line notes → the sheet row's notes. */
  notes?: string | null;
  /**
   * Where each value was read: the source row ("table row 3") and the column
   * heading or phrase it came from. Optional so older drafts load.
   */
  evidence?: Partial<Record<RowField, FieldEvidence>>;
  /** Transient: the existing line id an extraction says it updates. */
  ref?: string | null;
  /** Transient: fields a correction deliberately cleared. */
  clearFields?: string[];
};
export type FieldEvidence = {
  ref: string;
  heading: string;
  raw: string;
  /** The possible values when the source text can be read more than one way. */
  candidates?: number[];
  /** The user confirmed in the table review that this was never supplied. */
  missing?: boolean;
};

export type LaborHours = {
  /** Duration in `unit` (hours when unset — older drafts). */
  value: number | null;
  basis: "per_fixture" | "total" | null;
  unit?: "hours" | "minutes";
};

/** Labor duration in hours, or null. */
export function laborHoursValue(h: LaborHours | undefined): number | null {
  if (!h || h.value === null || h.value === undefined) return null;
  return h.unit === "minutes" ? h.value / 60 : h.value;
}
/**
 * Financial choices confirmed before a proposal is generated. Markup starts
 * as the disclosed workspace default (`source: "default"`) and is never
 * applied without being shown; sales tax is off unless entered.
 */
export type QuickQuotePricing = {
  /** Material markup, percent. 0 is a real value ("zero markup"), not missing. */
  markupPct: number | null;
  markupSource: FieldSource;
  /** Percent. null = none entered; 0 with `taxSource: "user"` = "no tax". */
  salesTaxPct: number | null;
  taxSource?: FieldSource;
  /** Labor is always priced as entered; 0 records the user's "zero labor markup". */
  laborMarkupPct?: number | null;
  /** Miscellaneous charges are added at cost; 0 records the user's "no markup" on them. */
  miscMarkupPct?: number | null;
  /** "none" = the user said no incentives / no additional costs. */
  incentives?: "none" | null;
  additionalCosts?: "none" | null;
  /** Typed in review; a re-read keeps them unless the latest clarification mentions markup/tax. */
  markupEdited?: boolean;
  taxEdited?: boolean;
  /** Project rates (labor rate, incentives, energy). Optional for older drafts. */
  rates?: Partial<Record<RateKey, NumField>>;
  /** null/undefined = not stated; derived from supplied incentives at build time. */
  incentivesEnabled?: boolean | null;
  incentiveProgramName?: TextField;
};
export type QuickQuoteQuestion = {
  id: string;
  field: string;
  question: string;
  /**
   * True when a complete price can't be given until this is settled (an
   * unsupported pricing instruction, a conflicting markup). Unset = an
   * informational question that never blocks pricing.
   */
  affectsPrice?: boolean;
};

export type QuickQuoteIntake = {
  customer: TextField;
  projectName: TextField;
  location: TextField;
  scope: {
    value: "turnkey" | "labor_only" | null;
    source: FieldSource;
    origin?: QuoteOrigin;
  };
  lines: QuickQuoteLine[];
  /** Named charges kept apart from fixture lines. Optional: older drafts have none. */
  additionalCosts?: AdditionalCost[];
  /** Descriptions (normalised) the user removed, so a re-read doesn't bring them back. */
  dismissedAdditionalCosts?: string[];
  /** "one_page" when the request asked for a one-page proposal. */
  proposalFormat?: "one_page" | null;
  /** Project and customer details beyond customer/name/location. */
  project?: ProjectDetails;
  /** The costing sheet's equipment/dumpster/sample/misc budgets. */
  budgets?: Partial<Record<QQBudgetKey, BudgetField>>;
  /** General notes for the proposal, in the user's words. */
  generalNotes?: string[];
  /** Transient: project-level fields a correction deliberately cleared. */
  clearFields?: string[];
  requirements: string[];
  exclusions: string[];
  questions: QuickQuoteQuestion[];
  pricing?: QuickQuotePricing;
  /**
   * A prior quote the user referenced. Held for source selection (preview,
   * choose, confirm historical prices); nothing is copied from it here, and
   * generation waits until it is resolved or removed.
   */
  sourceQuote?: SourceQuoteState | null;
  /** Things the user should know about how the request was read. */
  notices?: string[];
};

/**
 * pending_selection — a prior quote was mentioned (e.g. via Lumen) and the
 * user has not yet chosen one or continued from scratch; generation waits.
 * applied — the user previewed, selected and applied this source.
 */
export type SourceQuoteState =
  | { status: "pending_selection"; ref: string }
  | {
      status: "applied";
      ref: string | null;
      quoteId: number;
      projectId: number;
      quoteNumber: string;
      projectName: string;
      date: string;
      dateLabel: "sent" | "created";
      pricesConfirmed: boolean;
    };

export type DisclosedDefault = {
  label: string;
  value: string;
  /** Set when the user may choose to apply this default to missing labor costs. */
  laborRatePerHour?: number;
  /** Workspace material markup, percent (15 = 15%). */
  markupPct?: number;
};

export type QuickQuotePayload = {
  version: 1;
  request: string;
  clarifications: string[];
  intake: QuickQuoteIntake;
  defaults: DisclosedDefault[];
  /** Where the request came from. */
  origin?: "dashboard" | "lumen";
  /** The user's own earlier Lumen statements carried over, with their message ids. */
  context?: { text: string; messageId: number }[];
  /** Set by a Lumen handoff until the first extraction has run. */
  pendingExtraction?: boolean;
  /** Photos/scans uploaded to this draft. */
  attachments?: QuickQuoteAttachment[];
  /**
   * The fixture table as the user reviewed and confirmed it — the source of
   * the draft's lines (never re-read by the AI).
   */
  reviewedTable?: import("@/lib/fixtureTable").FixtureReview;
};

// ---------------------------------------------------------------------------
// Strict AI output schema
// ---------------------------------------------------------------------------

/**
 * Array limits of the AI output contract. The schema below and the prompt in
 * `quickQuoteExtract.ts` both read these, so the two can't drift apart.
 */
export const QQ_AI_LIMITS = {
  lines: 50,
  lineClear: 20,
  additionalCosts: 20,
  notes: 30,
  clear: 30,
  requirements: 30,
  exclusions: 30,
  questions: 10,
} as const;

const costSchema = z
  .object({
    amount: z.number().nonnegative().nullable(),
    unit: z.enum(["per_fixture", "per_hour", "total", "unknown"]).nullable(),
  })
  .strict();

export const aiExtractionSchema = z
  .object({
    customer: z.string().nullable(),
    projectName: z.string().nullable(),
    location: z.string().nullable(),
    scope: z.enum(["turnkey", "labor_only"]).nullable(),
    lines: z
      .array(
        z
          .object({
            ref: z.string().nullable().optional(),
            product: z.string().nullable(),
            existingFixture: z.string().nullable().optional(),
            quantity: z.number().int().nonnegative().nullable(),
            material: costSchema,
            labor: costSchema,
            laborHours: z
              .object({
                value: z.number().positive().nullable(),
                basis: z.enum(["per_fixture", "total"]).nullable(),
                unit: z.enum(["hours", "minutes"]).nullable().optional(),
              })
              .strict()
              .nullable()
              .optional(),
            misc: costSchema.nullable().optional(),
            recycling: costSchema.nullable().optional(),
            incentive: costSchema.nullable().optional(),
            wattsBefore: z.number().nonnegative().nullable().optional(),
            wattsAfter: z.number().nonnegative().nullable().optional(),
            markupPct: z.number().nonnegative().nullable().optional(),
            notes: z.string().nullable().optional(),
            clear: z.array(z.string()).max(QQ_AI_LIMITS.lineClear).optional(),
          })
          .strict(),
      )
      .max(QQ_AI_LIMITS.lines),
    additionalCosts: z
      .array(
        z
          .object({
            description: z.string().nullable(),
            amount: z.number().nonnegative().nullable(),
            basis: z.enum(["per_fixture", "lump_sum", "unknown"]).nullable(),
            appliesTo: z
              .union([z.literal("all"), z.array(z.number().int().min(0))])
              .nullable()
              .optional(),
          })
          .strict(),
      )
      .max(QQ_AI_LIMITS.additionalCosts)
      .optional(),
    project: z
      .object(
        Object.fromEntries(
          PROJECT_DETAIL_KEYS.map((k) => [k, z.string().nullable().optional()]),
        ) as Record<
          ProjectDetailKey,
          z.ZodOptional<z.ZodNullable<z.ZodString>>
        >,
      )
      .strict()
      .nullable()
      .optional(),
    pricing: z
      .object({
        markupPct: z.number().nonnegative().nullable().optional(),
        salesTaxPct: z.number().nonnegative().nullable().optional(),
        internalLaborRate: z.number().nonnegative().nullable().optional(),
        incentivesEnabled: z.boolean().nullable().optional(),
        incentiveProgramName: z.string().nullable().optional(),
        incentiveAmount: z.number().nonnegative().nullable().optional(),
        incentivePerWatt: z.number().nonnegative().nullable().optional(),
        energyRatePerKwh: z.number().nonnegative().nullable().optional(),
        annualOperatingHours: z.number().nonnegative().nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    budgets: z
      .object(
        Object.fromEntries(
          QQ_BUDGET_KEYS.map((k) => [
            k,
            z
              .object({
                amount: z.number().nonnegative().nullable(),
                notes: z.string().nullable().optional(),
              })
              .strict()
              .nullable()
              .optional(),
          ]),
        ) as Record<
          QQBudgetKey,
          z.ZodOptional<
            z.ZodNullable<
              z.ZodObject<{
                amount: z.ZodNullable<z.ZodNumber>;
                notes: z.ZodOptional<z.ZodNullable<z.ZodString>>;
              }>
            >
          >
        >,
      )
      .strict()
      .nullable()
      .optional(),
    proposalFormat: z.enum(["one_page", "standard"]).nullable().optional(),
    notes: z.array(z.string()).max(QQ_AI_LIMITS.notes).optional(),
    clear: z.array(z.string()).max(QQ_AI_LIMITS.clear).optional(),
    requirements: z.array(z.string()).max(QQ_AI_LIMITS.requirements),
    exclusions: z.array(z.string()).max(QQ_AI_LIMITS.exclusions),
    questions: z
      .array(z.object({ field: z.string(), question: z.string() }).strict())
      .max(QQ_AI_LIMITS.questions),
  })
  .strict();

export type AiExtraction = z.infer<typeof aiExtractionSchema>;

// ---------------------------------------------------------------------------
// Grounding
// ---------------------------------------------------------------------------

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function appearsIn(source: string, value: string | null): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!v) return null;
  return norm(source).includes(norm(v)) ? v : null;
}

function numberPattern(amount: number): RegExp {
  const fixed = amount.toFixed(2).replace(/\.00$/, "");
  const withCommas = Number(fixed).toLocaleString("en-US", {
    maximumFractionDigits: 2,
  });
  const alts = Array.from(new Set([fixed, withCommas, amount.toString()])).map(
    (a) => a.replace(/[.,]/g, (c) => `\\${c}`),
  );
  return new RegExp(
    `(?<![\\d.,])(?:${alts.join("|")})(?:\\.0+)?(?![\\d])`,
    "g",
  );
}

function amountInText(text: string, amount: number | null): boolean {
  if (amount === null) return false;
  return numberPattern(amount).test(text);
}

/**
 * Words that mark a charge as an additional cost rather than a fixture's
 * material or labor ("misc. materials/recycling is $5 per fixture").
 */
export const EXTRA_COST_WORDS =
  /\b(misc\.?|miscellaneous|recycl\w*|dispos\w*|dumpster|haul\w*|lifts?|rentals?|permits?|freight|shipping|delivery|fees?|surcharges?|consumables?|scissor|boom|allowances?|contingenc\w*)\b/i;
const FIELD_WORDS = {
  material: /\bmaterials?\b|\bproducts?\b|\bequipment\b/i,
  labor: /\blabou?r\b|\binstall\w*/i,
} as const;
/** Clause boundaries: commas, semicolons, pipes, "and"/"plus", and sentence ends. */
// Case-sensitive on purpose: a sentence ends at "." followed by a capital,
// so the "." in "misc. materials" doesn't split the clause.
const CLAUSE_SPLIT =
  /[,;\n|]|[.!?](?=\s+[A-Z0-9]|\s*$)|\b[Aa]nd\b|\b[Pp]lus\b|\b[Ww]ith\b/;

export type UnitField = "material" | "labor" | "extra";

type AmountOccurrence = {
  index: number;
  length: number;
  /** Text of the same clause, before the amount (lower case). */
  before: string;
  /** The same, as written. */
  rawBefore: string;
  /** Text of the same clause, after the amount. */
  after: string;
  unit: CostUnit | null;
  /** The clause names an additional cost (recycling, permits, …). */
  extra: boolean;
};

function unitIn(after: string, before: string): CostUnit | null {
  const hour = /(\/\s*(hr|hour)|per\s+(hr|hour)|an\s+hour|hourly|\bhr\b)/;
  const fixture =
    /(\/\s*(fixture|unit|ea|each)|per\s+(fixture|unit|light|lamp|piece|item|each)|\beach\b|\bea\b|apiece|a\s+fixture)/;
  const total = /(\btotal\b|lump\s*sum|\bflat\b|\boverall\b|one[\s-]time)/;
  // What follows the amount wins; otherwise the unit written before it in the
  // same clause ("material cost per fixture is $30").
  if (hour.test(after)) return "per_hour";
  if (fixture.test(after)) return "per_fixture";
  if (total.test(after)) return "total";
  if (hour.test(before)) return "per_hour";
  if (fixture.test(before)) return "per_fixture";
  if (/(\btotal\b|lump\s*sum|\bflat\b)/.test(before)) return "total";
  return null;
}

/**
 * A unit shared by a coordinated list of amounts that states it once, at the
 * end: "Use $30 material cost, $50 base labor, and $5 misc per fixture" →
 * all three are per fixture. Applies only when every item is one dollar
 * amount and no item before the last states a unit of its own — so "$300
 * material total, $50 labor per fixture" keeps each item's own unit. Scoped
 * to the list's sentence; never crosses into other sentences.
 */
function sharedListUnit(text: string, index: number): CostUnit | null {
  // The sentence holding the amount.
  const bounds = /[.!?](?=\s+[A-Z0-9]|\s*$)|[;\n]/g;
  let start = 0;
  let end = text.length;
  for (let m = bounds.exec(text); m; m = bounds.exec(text)) {
    if (m.index < index) start = m.index + 1;
    else {
      end = m.index;
      break;
    }
  }
  const sentence = text.slice(start, end);
  const at = index - start;
  // Items: comma-, "and"- or "plus"-separated pieces.
  const pieces: { from: number; text: string }[] = [];
  const sep = /,\s*(?:and\s+|plus\s+)?|\s+(?:and|plus)\s+/gi;
  let from = 0;
  for (let m = sep.exec(sentence); m; m = sep.exec(sentence)) {
    pieces.push({ from, text: sentence.slice(from, m.index) });
    from = m.index + m[0].length;
  }
  pieces.push({ from, text: sentence.slice(from) });
  const money = /\$\s*\d[\d,]*(?:\.\d+)?/g;
  const k = pieces.findIndex(
    (p) => at >= p.from && at < p.from + p.text.length,
  );
  if (k < 0) return null;
  const isItem = (p: { text: string }) =>
    (p.text.match(money) ?? []).length === 1;
  if (!isItem(pieces[k])) return null;
  // The run of consecutive single-amount items around this one.
  let a = k;
  while (a > 0 && isItem(pieces[a - 1])) a--;
  let b = k;
  while (b < pieces.length - 1 && isItem(pieces[b + 1])) b++;
  if (b - a < 1) return null;
  const ownUnit = (p: { text: string }) => {
    const t = p.text.toLowerCase();
    const i = t.search(/\$\s*\d/);
    const after = t.slice(i).replace(/^\$\s*[\d,]*(?:\.\d+)?/, "");
    return unitIn(after, t.slice(0, i));
  };
  for (let j = a; j < b; j++) if (ownUnit(pieces[j]) !== null) return null;
  return ownUnit(pieces[b]);
}

function amountOccurrences(text: string, amount: number): AmountOccurrence[] {
  const re = numberPattern(amount);
  const out: AmountOccurrence[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length;
    const headParts = text
      .slice(Math.max(0, m.index - 140), m.index)
      .split(CLAUSE_SPLIT);
    const rawBefore = headParts[headParts.length - 1] ?? "";
    const before = rawBefore.toLowerCase();
    const after = (text.slice(end, end + 60).split(CLAUSE_SPLIT)[0] ?? "")
      .toLowerCase()
      .trim();
    out.push({
      index: m.index,
      length: m[0].length,
      before,
      rawBefore,
      after,
      unit: unitIn(after, before) ?? sharedListUnit(text, m.index),
      extra: EXTRA_COST_WORDS.test(before) || EXTRA_COST_WORDS.test(after),
    });
  }
  return out;
}

/** The occurrences that can belong to `field` — never an additional cost's for a line field. */
function occurrencesFor(
  text: string,
  amount: number,
  field?: UnitField,
): AmountOccurrence[] {
  const all = amountOccurrences(text, amount);
  if (!field) return all;
  if (field === "extra") return all.filter((o) => o.extra);
  const own = all.filter((o) => !o.extra);
  const named = own.filter((o) => FIELD_WORDS[field].test(o.before));
  // Prefer a clause that names the field: equal amounts in different fields
  // ("material $50 per fixture, labor $50 per hour") keep their own units.
  const withUnit = named.filter((o) => o.unit !== null);
  return withUnit.length > 0 ? named : own;
}

/**
 * The cost unit written next to `amount` in `text`, or "unknown" when the text
 * states none. Reads only what the user wrote — never the model's guess.
 *
 * Units are read after the amount ("$30 per fixture") and, failing that,
 * before it in the same clause ("material cost per fixture is $30"). With a
 * `field`, only clauses that can belong to that field count, so an
 * additional cost's "$5 per fixture" can't lend its unit to a material cost.
 */
export function detectUnit(
  text: string,
  amount: number,
  field?: UnitField,
): CostUnit {
  const units = new Set<CostUnit>();
  for (const o of occurrencesFor(text, amount, field)) {
    if (o.unit) units.add(o.unit);
  }
  return units.size === 1 ? [...units][0] : "unknown";
}

/** True when `amount` appears in a clause that can belong to `field`. */
export function amountInFieldText(
  text: string,
  amount: number | null,
  field: UnitField,
): boolean {
  if (amount === null) return false;
  return occurrencesFor(text, amount, field).length > 0;
}

export { annotateTableUnits } from "@/lib/quickQuoteTables";

/** Miscellaneous charge words — a combined "misc./recycling" charge counts as misc. */
export const MISC_WORDS =
  /\b(misc\b\.?|miscellaneous|consumables?|sundr\w*|incidentals?)/i;
export const RECYCLE_WORDS = /\b(recycl\w*|dispos\w*|haul\w*)/i;
const INCENTIVE_WORDS = /\b(incentives?|rebates?)\b/i;
const WATT_WORDS = /(^\s*w\b|\bwatts?\b|\bwattage\b|\bw\b)/i;

/**
 * True when `value` is written in a clause that names the field
 * (`words` tested on the text around that occurrence). This grounds a number
 * against the statement it belongs to, not every place it appears.
 */
export function numberInClause(
  text: string,
  value: number | null | undefined,
  words: RegExp,
  also?: RegExp,
): boolean {
  if (value === null || value === undefined) return false;
  return amountOccurrences(text, value).some((o) => {
    const clause = `${o.before} ${o.after}`;
    return words.test(clause) && (!also || also.test(clause));
  });
}

/** Units the clarification states for one field ("labor is per fixture"). */
function unitsSaidFor(clarification: string, words: RegExp): Set<CostUnit> {
  const sentences = clarification.split(/[\n;]|[.!?](?=\s|$)/);
  const own = sentences.filter((s) => words.test(s));
  if (own.length > 0) return unitWordsIn(own.join(" "));
  const anyField = new RegExp(
    `${FIELD_WORDS.material.source}|${FIELD_WORDS.labor.source}|${MISC_WORDS.source}|${RECYCLE_WORDS.source}|${INCENTIVE_WORDS.source}`,
    "i",
  );
  return sentences.some((s) => anyField.test(s))
    ? new Set()
    : unitWordsIn(clarification);
}

/**
 * A per-line misc / recycling / incentive charge, grounded in a clause that
 * names that charge. A combined "misc. materials/recycling" clause grounds
 * misc only, so one charge is never stored twice.
 */
function groundLineCharge(
  source: string,
  c: { amount: number | null; unit: CostUnit | null } | null | undefined,
  clarification: string,
  key: LineChargeKey,
): Cost | undefined {
  if (!c || c.amount === null) return undefined;
  const occ = amountOccurrences(source, c.amount).filter((o) => {
    const clause = `${o.before} ${o.after}`;
    if (key === "misc") return MISC_WORDS.test(clause);
    if (key === "recycling")
      return RECYCLE_WORDS.test(clause) && !MISC_WORDS.test(clause);
    return INCENTIVE_WORDS.test(clause);
  });
  if (occ.length === 0) return undefined;
  const units = new Set(occ.map((o) => o.unit).filter(Boolean) as CostUnit[]);
  let unit: CostUnit = units.size === 1 ? [...units][0] : "unknown";
  if (unit === "unknown" && c.unit && c.unit !== "unknown") {
    const words =
      key === "misc"
        ? MISC_WORDS
        : key === "recycling"
          ? RECYCLE_WORDS
          : INCENTIVE_WORDS;
    const said = unitsSaidFor(clarification, words);
    if (said.size === 1 && said.has(c.unit)) unit = c.unit;
  }
  const label = key === "incentive" ? undefined : chargeLabel(occ[0].rawBefore);
  return {
    amount: c.amount,
    unit,
    source: "user",
    ...(label ? { label } : {}),
  };
}

/**
 * Splits a location as written into its parts — never inventing any.
 * "Harold Washington Library in Chicago" → site + city;
 * "123 Main St, Springfield, IL 62701" → address, city, state, ZIP.
 */
export function splitLocation(
  loc: string | null,
): Partial<
  Record<"siteName" | "address" | "city" | "state" | "postalCode", string>
> {
  const t = (loc ?? "").trim().replace(/[.]$/, "");
  if (!t) return {};
  const out: Partial<
    Record<"siteName" | "address" | "city" | "state" | "postalCode", string>
  > = {};
  const place = (s: string) => {
    if (/^\d+\s+\S/.test(s)) out.address = s;
    else out.siteName = s;
  };
  const tail = /^([A-Z]{2})(?:\s+(\d{5}(?:-\d{4})?))?$/;
  const inForm =
    /^(.+?)\s+in\s+([A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*)*)(?:,\s*([A-Z]{2})(?:\s+(\d{5}(?:-\d{4})?))?)?$/.exec(
      t,
    );
  if (inForm) {
    place(inForm[1].trim());
    out.city = inForm[2].trim();
    if (inForm[3]) out.state = inForm[3];
    if (inForm[4]) out.postalCode = inForm[4];
    return out;
  }
  const parts = t.split(/\s*,\s*/).filter(Boolean);
  if (parts.length >= 2) {
    const last = tail.exec(parts[parts.length - 1]);
    if (last) {
      out.state = last[1];
      if (last[2]) out.postalCode = last[2];
      parts.pop();
      if (parts.length >= 1) out.city = parts.pop() as string;
      if (parts.length >= 1) place(parts.join(", "));
      return out;
    }
    out.city = parts.pop() as string;
    place(parts.join(", "));
    return out;
  }
  if (/^\d+\s+\S/.test(t)) out.address = t;
  return out;
}

const CLEAR_WORDS =
  /\b(remove|clear|delete|drop|no longer|unknown|blank|take out|get rid|don'?t include|do not include|not applicable|n\/a)\b/i;
const NOT_ONE_PAGE =
  /\b(not\s+(?:a\s+)?(?:one|single|1)[\s-]?page|full[\s-]length|multi[\s-]?page|standard\s+(?:proposal|format))\b/i;

/** The latest statement about format wins. */
function proposalFormatIn(source: string): "one_page" | "standard" | null {
  let out: "one_page" | "standard" | null = null;
  for (const line of source.split("\n")) {
    if (NOT_ONE_PAGE.test(line)) out = "standard";
    else if (ONE_PAGE.test(line)) out = "one_page";
  }
  return out;
}

/** Charges with an existing costing-sheet home — budgets for lump sums. */
const BUDGET_WORDS: [QQBudgetKey, RegExp][] = [
  ["dumpster", /\bdumpsters?\b/i],
  ["sample", /\bsamples?\b/i],
  ["equipment", /\b(equipment|lifts?|scissor|boom|rentals?)\b/i],
  ["misc", /\b(misc\b\.?|miscellaneous)/i],
];

/**
 * Drops an additional cost that is already held in its own field — a line's
 * misc/recycling at the same amount, or the matching budget — so the same
 * charge is never counted twice.
 */
export function dropPlacedCharges(intake: QuickQuoteIntake): QuickQuoteIntake {
  if (!intake.additionalCosts?.length) return intake;
  const keep = intake.additionalCosts.filter((c) => {
    if (c.amount === null) return true;
    // A lump sum matches a line TOTAL; a per-fixture charge a per-fixture one.
    const unitOk = (u: CostUnit | null | undefined) =>
      c.basis === "lump_sum"
        ? u === "total"
        : c.basis === "per_fixture"
          ? u !== "total"
          : true;
    const lineHit = intake.lines.some((l) =>
      (["misc", "recycling"] as const).some(
        (k) =>
          l[k]?.amount === c.amount &&
          unitOk(l[k]?.unit) &&
          (k === "misc"
            ? MISC_WORDS.test(c.description)
            : RECYCLE_WORDS.test(c.description) &&
              !MISC_WORDS.test(c.description)),
      ),
    );
    const budgetHit =
      c.basis !== "per_fixture" &&
      BUDGET_WORDS.some(
        ([k, re]) =>
          intake.budgets?.[k]?.amount === c.amount && re.test(c.description),
      );
    return !lineHit && !budgetHit;
  });
  if (keep.length === intake.additionalCosts.length) return intake;
  const out = { ...intake, additionalCosts: keep };
  if (keep.length === 0) delete (out as Partial<typeof out>).additionalCosts;
  return out;
}

/**
 * Moves charges that already have a costing-sheet field into it, so they
 * are never counted twice and never become a product:
 *   per fixture misc (incl. "misc./recycling") → the lines' misc
 *   per fixture recycling/disposal            → the lines' recycling
 *   lump-sum equipment/dumpster/sample/misc   → the matching project budget
 * Everything else stays an additional cost (→ `additionalItems`). A charge
 * whose lines are unclear, or that would overwrite a different value, stays
 * where it is so nothing is lost or merged silently.
 */
export function routeCharges(intake: QuickQuoteIntake): QuickQuoteIntake {
  const costs = intake.additionalCosts ?? [];
  if (costs.length === 0) return intake;
  const lines = intake.lines.map((l) => ({ ...l }));
  const budgets = { ...(intake.budgets ?? {}) };
  const keep: AdditionalCost[] = [];
  for (const c of costs) {
    if (c.amount === null || c.basis === null || !c.description.trim()) {
      keep.push(c);
      continue;
    }
    if (c.basis === "per_fixture") {
      const key: LineChargeKey | null = MISC_WORDS.test(c.description)
        ? "misc"
        : RECYCLE_WORDS.test(c.description)
          ? "recycling"
          : null;
      const covered = key ? appliesToLines(c, lines) : null;
      if (!key || !covered) {
        keep.push(c);
        continue;
      }
      const conflict = covered.some((l) => {
        const cur = l[key];
        return (
          !!cur &&
          cur.amount !== null &&
          (cur.amount !== c.amount ||
            (cur.unit !== "per_fixture" && cur.unit !== "unknown"))
        );
      });
      const clearedByUser = covered.some(
        (l) => l[key]?.edited && l[key]?.amount === null,
      );
      if (clearedByUser) continue; // the user removed it in review
      if (conflict) {
        keep.push(c);
        continue;
      }
      for (const l of covered) {
        const idx = lines.findIndex((x) => x.id === l.id);
        lines[idx] = {
          ...lines[idx],
          [key]: {
            amount: c.amount,
            unit: "per_fixture",
            source: c.source,
            label: lines[idx][key]?.label ?? c.description,
            ...(c.edited ? { edited: true } : {}),
            ...(c.upload ? { upload: c.upload } : {}),
          },
        };
      }
      continue;
    }
    const bk = BUDGET_WORDS.find(([, re]) => re.test(c.description))?.[0];
    const cur = bk ? budgets[bk] : undefined;
    if (!bk || (cur && cur.amount !== null && cur.amount !== c.amount)) {
      keep.push(c);
      continue;
    }
    budgets[bk] = {
      amount: c.amount,
      notes: cur?.notes || c.description,
      source: c.source,
      ...(c.edited ? { edited: true } : {}),
    };
  }
  const out: QuickQuoteIntake = { ...intake, lines, budgets };
  if (keep.length > 0) out.additionalCosts = keep;
  else delete out.additionalCosts;
  if (Object.keys(budgets).length === 0) delete out.budgets;
  return out;
}

let idCounter = 0;
export function newId(prefix = "q"): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}_${Math.random().toString(36).slice(2, 7)}`;
}

const text = (value: string | null): TextField => ({
  value,
  source: value ? "user" : "missing",
});

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "one page proposal", "one-page quote", "single page", "1 page". */
export const ONE_PAGE = /\b(one|single|1)[\s-]?page\b/i;

/**
 * A project name only when the user actually named the project — "project
 * name is X", "project: X", "project “X”", a heading, or a clarification that
 * supplies it. A building or customer that merely appears in the request is
 * not a project name; it stays missing until supplied or a clearly labelled
 * suggestion is accepted.
 */
export function labelledProjectName(
  source: string,
  value: string | null,
  clarification = "",
): string | null {
  const v = appearsIn(source, value);
  if (!v) return null;
  const e = escapeRe(v.trim());
  const labelled = new RegExp(
    `\\b(?:project|job)(?:\\s+(?:name|title))?\\s*(?:is|:|=|-|—|–|called|named|titled)?\\s*["“'‘]?${e}`,
    "i",
  );
  const heading = new RegExp(`^\\s*#{1,6}\\s*${e}`, "im");
  if (labelled.test(source) || heading.test(source)) return v;
  if (clarification && norm(clarification).includes(norm(v))) return v;
  return null;
}

/** A clearly-labelled suggestion, offered — never applied — when no project name was given. */
export function suggestProjectName(intake: QuickQuoteIntake): string | null {
  if (intake.projectName.value) return null;
  const site = intake.location.value?.split(/\s+in\s+|,/i)[0]?.trim() || null;
  const what = intake.lines.some((l) =>
    /\bled\b|retrofit/i.test(`${l.product ?? ""} ${l.existingFixture ?? ""}`),
  )
    ? "LED lighting retrofit"
    : "lighting project";
  const parts = [intake.customer.value, site].filter(Boolean);
  return parts.length ? `${parts.join(" – ")} ${what}` : null;
}

/**
 * The label written before an amount in its clause — "misc.
 * materials/recycling is $5" → "Misc. materials/recycling". Used when the
 * model didn't name a charge the text plainly states.
 */
function chargeLabel(before: string): string | null {
  const t = before
    .replace(/\$\s*$/, "")
    .replace(
      /\s*(?:is|are|of|at|=|:|costs?|will be|would be|runs?|totals?|comes to)\s*$/i,
      "",
    )
    .replace(/\s*(?:is|are|of|at|=|:)\s*$/i, "")
    .replace(/^\s*(?:the|a|an|plus|also|then)\s+/i, "")
    .trim();
  if (!t || t.length > 80) return null;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Additional costs the text supports. The model's reading is used for the
 * name and line association where it is grounded; the amount and its basis
 * are read from the text itself. A charge the text states but the model
 * missed is still found, so it can never silently fold into a fixture line.
 */
function groundAdditionalCosts(
  source: string,
  ai: AiExtraction,
  perReading: QuickQuoteLine[],
  lines: QuickQuoteLine[],
  clarification: string,
): AdditionalCost[] {
  const out: AdditionalCost[] = [];
  const lower = source.toLowerCase();
  const basisFor = (
    amount: number,
    said: string | null,
  ): AdditionalCostBasis | null => {
    const u = detectUnit(annotateTableUnits(source), amount, "extra");
    if (u === "per_fixture") return "per_fixture";
    if (u === "total") return "lump_sum";
    // Unambiguous project-level context: a freight, permit, allowance or
    // contingency figure stated on its own (not inside a fixture row, with
    // no per-fixture wording anywhere it appears) is charged once.
    const occ = occurrencesFor(source, amount, "extra");
    if (
      occ.length > 0 &&
      occ.every((o) => {
        const clause = `${o.before} ${o.after}`;
        const lineStart = source.lastIndexOf("\n", o.index) + 1;
        const lineEnd = source.indexOf("\n", o.index);
        const line = source.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
        return (
          PROJECT_LEVEL_WORDS.test(clause) &&
          !/\b(per|each|ea)\b|\/\s*(fixture|unit)/i.test(clause) &&
          !/replaced\s+(?:with|by)/i.test(line) &&
          (line.match(/\|/g) ?? []).length < 3 &&
          !line.includes("\t")
        );
      })
    )
      return "lump_sum";
    // Only a clarification that states exactly that basis may confirm the model.
    if (said === "per_fixture" && unitWordsIn(clarification).has("per_fixture"))
      return "per_fixture";
    if (said === "lump_sum" && unitWordsIn(clarification).has("total"))
      return "lump_sum";
    return null;
  };
  const allStated =
    /\b(all|every|each of the)\s+(?:the\s+)?(fixtures?|lines?|lights?|units?)\b/i;

  const appliesFor = (
    raw: "all" | number[] | null | undefined,
    clause: string,
  ): "all" | string[] | null => {
    if (raw === "all" && allStated.test(source)) return "all";
    if (Array.isArray(raw)) {
      const ids = raw
        .map((i) => perReading[i])
        .filter((l): l is QuickQuoteLine => !!l && lines.includes(l))
        .filter((l) => {
          const n = (l.product ?? l.existingFixture ?? "").toLowerCase();
          return (
            n !== "" && (clause.includes(n) || norm(clarification).includes(n))
          );
        })
        .map((l) => l.id);
      if (ids.length > 0) return ids;
    }
    return null;
  };

  for (const c of ai.additionalCosts ?? []) {
    // A $0 charge ("Contingency: $0") charges nothing and needs no line.
    if (c.amount === null || c.amount === 0) continue;
    const occ = occurrencesFor(source, c.amount, "extra");
    const description =
      appearsIn(source, c.description) ??
      (occ[0] ? chargeLabel(occ[0].before) : null);
    // The amount must be stated for a charge, or next to the named charge.
    if (occ.length === 0 && !(description && amountInText(source, c.amount)))
      continue;
    if (!description) continue;
    const clause = occ[0] ? `${occ[0].before} ${occ[0].after}` : lower;
    out.push({
      id: newId("cost"),
      description,
      amount: c.amount,
      basis: basisFor(c.amount, c.basis === "unknown" ? null : c.basis),
      appliesTo: appliesFor(c.appliesTo, clause),
      source: "user",
    });
  }

  // Charges the text states that the model didn't return.
  const money = /\$\s*(\d[\d,]*(?:\.\d+)?)/g;
  for (let m = money.exec(source); m; m = money.exec(source)) {
    const amount = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount === 0) continue;
    if (out.some((c) => c.amount === amount)) continue;
    const occ = occurrencesFor(source, amount, "extra").find(
      (o) => Math.abs(o.index - (m?.index ?? 0)) <= 2,
    );
    if (!occ) continue;
    const description = chargeLabel(
      source
        .slice(Math.max(0, m.index - 140), m.index)
        .split(CLAUSE_SPLIT)
        .pop() ?? "",
    );
    if (!description || !EXTRA_COST_WORDS.test(`${description} ${occ.after}`))
      continue;
    out.push({
      id: newId("cost"),
      description,
      amount,
      basis: basisFor(amount, null),
      appliesTo: null,
      source: "user",
    });
  }
  return out;
}

/** Charges that are project-level by nature when stated on their own. */
const PROJECT_LEVEL_WORDS =
  /\b(freight|shipping|permits?|allowances?|contingenc\w*|mobili[sz]ation)\b/i;

/** Unit classes a clarification mentions anywhere ("it's hourly"). */
function unitWordsIn(t: string): Set<CostUnit> {
  const l = t.toLowerCase();
  const s = new Set<CostUnit>();
  if (/(per\s+(hr|hour)|\/\s*(hr|hour)|hourly|an\s+hour)/.test(l))
    s.add("per_hour");
  if (
    /(per\s+(fixture|unit|light|each)|\/\s*(fixture|ea|each)|\beach\b|apiece)/.test(
      l,
    )
  )
    s.add("per_fixture");
  if (/(\btotal\b|lump\s*sum|\bflat\b)/.test(l)) s.add("total");
  return s;
}

function groundCost(
  source: string,
  c: { amount: number | null; unit: CostUnit | null },
  clarification: string,
  field: "material" | "labor",
): Cost {
  // The amount must appear somewhere that can be this field — an amount the
  // text only ever gives for recycling, a permit or a lift is not a material
  // or labor cost, whatever the model filed it under.
  if (c.amount === null || !amountInFieldText(source, c.amount, field)) {
    return { amount: null, unit: null, source: "missing" };
  }
  let unit = detectUnit(annotateTableUnits(source), c.amount, field);
  if (unit === "unknown" && c.unit && c.unit !== "unknown") {
    // Accept the model's unit only when a clarification states exactly that
    // unit for this field ("labor is per fixture" can't set material's unit).
    const said = unitsSaidFor(clarification, FIELD_WORDS[field]);
    if (said.size === 1 && said.has(c.unit)) unit = c.unit;
  }
  return { amount: c.amount, unit, source: "user" };
}

type AiLine = AiExtraction["lines"][number];

/** A line's optional sheet fields, each grounded in its own statement. */
function lineExtras(
  source: string,
  l: AiLine,
  clarification: string,
): Partial<QuickQuoteLine> {
  const out: Partial<QuickQuoteLine> = {};
  for (const k of LINE_CHARGE_KEYS) {
    const c = groundLineCharge(source, l[k], clarification, k);
    if (c) out[k] = c;
  }
  const num = (v: number | null | undefined, words: RegExp, also?: RegExp) =>
    v !== null && v !== undefined && numberInClause(source, v, words, also)
      ? ({ value: v, source: "user" } as NumField)
      : undefined;
  const wb = num(l.wattsBefore, WATT_WORDS);
  const wa = num(l.wattsAfter, WATT_WORDS);
  if (wb) out.wattsBefore = wb;
  if (wa) out.wattsAfter = wa;
  const mk = num(l.markupPct, /\b(markup|margin)\b/i);
  if (mk) out.markupPct = mk;
  const notes = appearsIn(source, l.notes ?? null);
  if (notes) out.notes = notes;
  if (l.ref) out.ref = l.ref;
  if (l.clear?.length && CLEAR_WORDS.test(clarification))
    out.clearFields = l.clear;
  return out;
}

const RATE_WORDS: Record<RateKey, [RegExp, RegExp?]> = {
  internalLaborRate: [
    /\b(labou?r|crew|billing|internal|shop)\s+rate\b|\bburdened\b/i,
  ],
  incentiveAmount: [INCENTIVE_WORDS],
  incentivePerWatt: [
    INCENTIVE_WORDS,
    /(\bper\s+watt|\/\s*w\b|\bper\s+w\b|\/\s*watt)/i,
  ],
  energyRatePerKwh: [/\b(kwh|electric\w*|energy|power|utility)\b/i],
  annualOperatingHours: [
    /\b(hours?|hrs?)\b/i,
    /\b(operat\w*|run\w*|annual\w*|year|yr|burn)\b/i,
  ],
};

/** Pricing values the model read, kept only where the text states them. */
function groundAiPricing(
  source: string,
  ai: AiExtraction,
): QuickQuotePricing | undefined {
  const p = ai.pricing;
  if (!p) return undefined;
  const out: QuickQuotePricing = {
    markupPct: null,
    markupSource: "missing",
    salesTaxPct: null,
  };
  let any = false;
  if (numberInClause(source, p.markupPct, /\b(markup|margin)\b/i)) {
    out.markupPct = p.markupPct as number;
    out.markupSource = "user";
    any = true;
  }
  if (numberInClause(source, p.salesTaxPct, /\btax\b/i)) {
    out.salesTaxPct = p.salesTaxPct as number;
    out.taxSource = "user";
    any = true;
  }
  const rates: Partial<Record<RateKey, NumField>> = {};
  for (const k of RATE_KEYS) {
    const [w, also] = RATE_WORDS[k];
    if (numberInClause(source, p[k], w, also))
      rates[k] = { value: p[k] as number, source: "user" };
  }
  // A per-watt rate is not also a flat project incentive.
  if (
    rates.incentiveAmount &&
    rates.incentivePerWatt?.value === rates.incentiveAmount.value
  )
    delete rates.incentiveAmount;
  if (Object.keys(rates).length > 0) {
    out.rates = rates;
    any = true;
  }
  const program = appearsIn(source, p.incentiveProgramName ?? null);
  if (program) {
    out.incentiveProgramName = { value: program, source: "user" };
    any = true;
  }
  if (p.incentivesEnabled === true && INCENTIVE_WORDS.test(source)) {
    out.incentivesEnabled = true;
    any = true;
  }
  return any ? out : undefined;
}

// ---------------------------------------------------------------------------
// Row-level validation against structured source rows
// ---------------------------------------------------------------------------

/** Description key: case, "×"/"x", punctuation and plurals don't matter. */
function descKey(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/[×✕]/g, "x")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w))
    .join(" ");
}

function descScore(a: string | null | undefined, b: string | null | undefined) {
  const x = descKey(a);
  const y = descKey(b);
  if (!x || !y) return 0;
  if (x === y) return 2;
  return ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `) ? 1 : 0;
}

/** Rounding tolerance for labor minutes × rate vs labor per fixture: one cent. */
export const LABOR_CHECK_TOLERANCE = 0.01;

const fmtMoney = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Words that show an answer is about this row field. */
const ROW_FIELD_WORDS: Record<RowField, RegExp> = {
  existingFixture: /\bexisting\b/i,
  product: /\b(replacement|product)\b/i,
  quantity: /\b(qty|quantity|count|fixtures?)\b/i,
  material: /\bmaterials?\b/i,
  labor: /\blabou?r\b(?!\s*min)/i,
  laborMinutes: /\b(minutes?|mins?)\b/i,
  laborHours: /\b(hours?|hrs?)\b/i,
  misc: /\b(misc\w*|miscellaneous)\b/i,
  recycling: /\brecycl\w*/i,
  wattsBefore:
    /\b(old|existing)\b.*\b(w|watts?)\b|\b(w|watts?)\b.*\b(old|existing)\b/i,
  wattsAfter:
    /\b(new|proposed)\b.*\b(w|watts?)\b|\b(w|watts?)\b.*\b(new|proposed)\b/i,
};

/** Applies a value the user's clarification states for one row field. */
function applyCorrection(line: QuickQuoteLine, f: RowField, v: number) {
  const ev = line.evidence?.[f];
  if (ev)
    line.evidence = {
      ...line.evidence,
      [f]: { ...ev, raw: `${v} (your correction)` },
    };
  switch (f) {
    case "quantity":
      if (Number.isInteger(v)) line.quantity = v;
      return;
    case "material":
    case "labor":
      line[f] = { ...line[f], amount: v };
      return;
    case "misc":
    case "recycling":
      if (line[f]) line[f] = { ...(line[f] as Cost), amount: v };
      return;
    case "wattsBefore":
    case "wattsAfter":
      line[f] = { value: v, source: "user" };
      return;
    case "laborMinutes":
      line.laborHours = {
        ...(line.laborHours ?? { basis: null }),
        value: v,
        unit: "minutes",
      };
      return;
    default:
      return;
  }
}

/**
 * THE rule for labor given as time: a stated installation time (minutes or
 * hours, per fixture or for the line) with no labor dollars, plus a stated
 * hourly rate, is labor charged at that rate for that time. Labor dollars
 * already given are never replaced (they're counted once, and checked
 * against the time elsewhere). Without a rate the labor stays missing — the
 * time is kept and the rate is asked for.
 */
export function laborFromTime(
  labor: Cost,
  time: LaborHours | undefined,
  rate: number | null | undefined,
): Cost {
  if (
    labor.amount !== null ||
    time?.value === null ||
    time?.value === undefined ||
    !time.basis ||
    rate === null ||
    rate === undefined ||
    !(rate > 0)
  )
    return labor;
  return { amount: rate, unit: "per_hour", source: "user" };
}

/** `laborFromTime` for every line, with the project's stated labor rate. */
export function withLaborFromTime(
  lines: QuickQuoteLine[],
  rate: number | null | undefined,
): QuickQuoteLine[] {
  return lines.map((l) => {
    const labor = laborFromTime(l.labor, l.laborHours, rate);
    return labor === l.labor ? l : { ...l, labor };
  });
}

export type RowReconciliation = {
  lines: QuickQuoteLine[];
  /** For each model line, the reconciled line it was matched to (or null). */
  byAiIndex: (QuickQuoteLine | null)[];
  notices: string[];
  questions: QuickQuoteQuestion[];
};

/**
 * Builds the fixture lines from the structured source rows — in the user's
 * order, one per row — and checks the model's reading against them field by
 * field. A value is accepted only as the content of its own row and column
 * (or phrase), so a quantity can't be borrowed from a wattage, a repeated
 * number keeps its own meaning, and a material cost never inherits another
 * field's unit. Omitted, duplicated, reordered or misassigned model rows are
 * corrected from the source (a bounded, deterministic correction) and every
 * correction is reported; anything the source itself leaves unreadable is
 * left unresolved and asked about.
 */
export function reconcileRows(
  source: string,
  src: SourceRows,
  aiLines: AiExtraction["lines"],
  laborRate: number | null,
  clarification = "",
): RowReconciliation {
  /**
   * A clarification that names this row and states the model's value
   * ("Product C is 11 fixtures") is a correction: the user's latest word wins
   * over the original row.
   */
  // Statements outside the rows themselves (a clarification, or a later
  // "Product C is 11 fixtures" line) can correct a row they name.
  const outside = [
    clarification,
    ...source
      .split(/\r?\n/)
      .filter(
        (line) =>
          !/\|.*\||\t/.test(line) &&
          !src.rows.some((r) => line.replace(/[*_`]+/g, "").includes(r.text)),
      ),
  ].join("\n");
  const correctedBy = (row: SourceRow, value: number): boolean => {
    const names = [row.cells.product?.value, row.cells.existingFixture?.value]
      .map((v) => descKey(v as string | undefined))
      .filter(Boolean);
    return outside
      .split(/[\n;]|[.!?](?=\s|$)/)
      .some(
        (sentence) =>
          names.some((n) => ` ${descKey(sentence)} `.includes(` ${n} `)) &&
          amountInText(sentence, value),
      );
  };

  const shared = sharedFieldUnits(source, src);
  // In a paragraph list, a unit written on some items ("$48 labor per
  // fixture") applies to the list when no item states a different one.
  const listUnit: Partial<Record<"material" | "labor" | "misc", CostUnit>> = {};
  if (src.kind === "paragraph") {
    for (const f of ["material", "labor", "misc"] as const) {
      const units = new Set(
        src.rows.map((r) => r.cells[f]?.unit).filter((u): u is CostUnit => !!u),
      );
      if (units.size === 1) listUnit[f] = [...units][0];
    }
  }
  const recyclingIncluded =
    /\bmisc\w*\.?(?:\s*\/\s*fixture)?[^.\n;]{0,80}\binclud\w*[^.\n;]{0,60}\brecycl/i.test(
      source.replace(/[*_`]+/g, ""),
    );
  const what = src.kind === "table" ? "table" : "list";

  // Match each source row to the model line that describes it.
  const used = new Set<number>();
  const matchOf: (number | null)[] = src.rows.map((row, k) => {
    let best = -1;
    let bestScore = 0;
    aiLines.forEach((l, j) => {
      if (used.has(j)) return;
      const ex = descScore(
        l.existingFixture,
        row.cells.existingFixture?.value as string,
      );
      const pr = descScore(l.product, row.cells.product?.value as string);
      if (row.cells.existingFixture && l.existingFixture && ex === 0) return;
      if (row.cells.product && l.product && pr === 0 && ex < 2) return;
      // Prefer the same position on a tie.
      const score = ex + pr + (j === k ? 0.1 : 0);
      if (score > bestScore) {
        best = j;
        bestScore = score;
      }
    });
    if (best >= 0 && bestScore >= 1) {
      used.add(best);
      return best;
    }
    return null;
  });

  const corrections: string[] = [];
  const questions: QuickQuoteQuestion[] = [];
  const missingRows: string[] = [];
  const lines: QuickQuoteLine[] = [];
  const byAiIndex: (QuickQuoteLine | null)[] = aiLines.map(() => null);

  src.rows.forEach((row, i) => {
    const c = row.cells;
    const name =
      (c.existingFixture?.value as string | undefined) ??
      (c.product?.value as string | undefined) ??
      row.ref;
    const evidence: Partial<Record<RowField, FieldEvidence>> = {};
    for (const [f, cell] of Object.entries(c) as [
      RowField,
      NonNullable<SourceRow["cells"][RowField]>,
    ][]) {
      evidence[f] = {
        ref: row.ref,
        heading: cell.heading,
        raw: cell.raw,
        ...(cell.candidates ? { candidates: cell.candidates } : {}),
      };
    }
    // Fields a run-together row leaves open: asked once for the row.
    const ambiguous: { f: RowField; text: string }[] = [];
    const numOf = (f: RowField): number | null => {
      const cell = c[f];
      if (!cell) return null;
      if (typeof cell.value === "number") return cell.value;
      if (cell.candidates) {
        // The user's answer naming this row settles it when it states
        // exactly one of the possible readings.
        const named = [
          row.cells.product?.value,
          row.cells.existingFixture?.value,
        ]
          .map((v) => descKey(v as string | undefined))
          .filter(Boolean);
        // The answer must name the field, and numbers inside the row's own
        // names ("2×4 3-Lamp") never count as the answer.
        const said = new Set<number>();
        const names = [
          row.cells.product?.value,
          row.cells.existingFixture?.value,
        ]
          .filter((v): v is string => typeof v === "string" && v.length > 0)
          .sort((a, b) => b.length - a.length);
        for (const sentence of clarification.split(/[\n;]|[.!?](?=\s|$)/)) {
          if (!named.some((n) => ` ${descKey(sentence)} `.includes(` ${n} `)))
            continue;
          if (!ROW_FIELD_WORDS[f].test(sentence)) continue;
          let rest = sentence;
          for (const n of names) rest = rest.split(n).join(" ");
          for (const v of cell.candidates)
            if (amountInText(rest, v)) said.add(v);
        }
        if (said.size === 1) {
          const v = [...said][0];
          evidence[f] = {
            ...(evidence[f] as FieldEvidence),
            raw: `${cell.raw} → ${v} (your answer)`,
          };
          return v;
        }
        const money =
          f === "material" ||
          f === "labor" ||
          f === "misc" ||
          f === "recycling";
        const opts = cell.candidates.map((v) =>
          money ? fmtMoney(v) : String(v),
        );
        ambiguous.push({
          f,
          text: `${ROW_FIELD_LABEL[f]} ${opts.length ? opts.join(" or ") : "(unclear)"}`,
        });
        return null;
      }
      questions.push({
        id: newId("qn"),
        field: `lines.${i}.${f === "laborMinutes" ? "laborHours" : f}`,
        question: `${row.ref} (${name}): the ${ROW_FIELD_LABEL[f]} “${cell.raw}” isn't a number I can use. What is it?`,
      });
      return null;
    };
    const unitOf = (f: "material" | "labor" | "misc" | "recycling"): CostUnit =>
      c[f]?.unit ??
      (f === "recycling" ? null : (listUnit[f] ?? shared[f])) ??
      "unknown";
    const cost = (f: "material" | "labor"): Cost => {
      const v = numOf(f);
      return v === null
        ? { amount: null, unit: null, source: "missing" }
        : { amount: v, unit: unitOf(f), source: "user" };
    };
    const material = cost("material");
    let labor = cost("labor");
    const minutes = numOf("laborMinutes");
    const hours = numOf("laborHours");
    const time = minutes ?? hours;
    let laborHours: LaborHours = { value: null, basis: null };
    if (time !== null) {
      // A per-row time sits beside per-fixture amounts: it is per fixture
      // when the row's labor is; otherwise its basis stays open.
      const basis =
        labor.unit === "per_fixture"
          ? "per_fixture"
          : labor.unit === "total"
            ? "total"
            : labor.amount === null && laborRate !== null
              ? "per_fixture"
              : null;
      laborHours = {
        value: time,
        basis,
        unit: minutes !== null ? "minutes" : "hours",
      };
      labor = laborFromTime(labor, laborHours, laborRate);
    }
    // Labor minutes and labor per fixture describe the same charge: check
    // them against the stated rate, count labor once, never overwrite.
    if (
      laborRate !== null &&
      time !== null &&
      labor.unit === "per_fixture" &&
      labor.amount !== null
    ) {
      const h = minutes !== null ? minutes / 60 : (hours as number);
      const expected = Math.round(h * laborRate * 100) / 100;
      if (Math.abs(expected - labor.amount) > LABOR_CHECK_TOLERANCE) {
        questions.push({
          id: newId("qn"),
          field: `lines.${i}.laborCheck`,
          question: `${row.ref} (${name}): ${time} ${minutes !== null ? "minutes" : "hours"} at ${fmtMoney(laborRate)}/hr is ${fmtMoney(expected)}, but the labor per fixture is ${fmtMoney(labor.amount)}. Which is right? The draft uses ${fmtMoney(labor.amount)} until you confirm.`,
        });
      }
    }
    const miscV = numOf("misc");
    const recV = numOf("recycling");
    const wb = numOf("wattsBefore");
    const wa = numOf("wattsAfter");
    const qty = numOf("quantity");
    const qtyOk = qty !== null && Number.isInteger(qty) ? qty : null;
    if (qty !== null && qtyOk === null)
      questions.push({
        id: newId("qn"),
        field: `lines.${i}.quantity`,
        question: `${row.ref} (${name}): quantity “${c.quantity?.raw}” isn't a whole number. How many fixtures?`,
      });
    const line: QuickQuoteLine = {
      id: newId("line"),
      existingFixture: (c.existingFixture?.value as string | undefined) ?? null,
      product: (c.product?.value as string | undefined) ?? null,
      quantity: qtyOk,
      material,
      labor,
      laborHours,
      evidence,
    };
    if (miscV !== null)
      line.misc = {
        amount: miscV,
        unit: unitOf("misc"),
        source: "user",
        label: recyclingIncluded
          ? "Miscellaneous (incl. small materials and recycling)"
          : "Miscellaneous",
      };
    if (recV !== null)
      line.recycling = {
        amount: recV,
        unit: unitOf("recycling"),
        source: "user",
      };
    else if (recyclingIncluded && miscV !== null)
      // Recycling is inside the misc amount: the separate charge is zero.
      line.recycling = {
        amount: 0,
        unit: "per_fixture",
        source: "user",
        label: "Separate recycling charge (included in miscellaneous)",
      };
    if (wb !== null) line.wattsBefore = { value: wb, source: "user" };
    if (wa !== null) line.wattsAfter = { value: wa, source: "user" };
    if (row.unresolved)
      questions.push({
        id: newId("qn"),
        field: `lines.${i}.material`,
        question: `${row.ref} (${name}): ${row.unresolved}${row.text ? ` (“${row.text.length > 120 ? `${row.text.slice(0, 117)}…` : row.text}”)` : ""}. What are its quantity, costs and other values?`,
      });
    else if (ambiguous.length)
      questions.push({
        id: newId("qn"),
        field: `lines.${i}.${ambiguous[0].f === "laborMinutes" ? "laborHours" : ambiguous[0].f}`,
        question: `${row.ref} (${name}): the columns ran together in “${row.text.length > 120 ? `${row.text.slice(0, 117)}…` : row.text}”, so these values can be read more than one way — ${ambiguous.map((a) => a.text).join("; ")}. Which are right?`,
      });

    // Compare with the model's reading of the same row.
    const j = matchOf[i];
    if (j === null) {
      missingRows.push(`${row.ref} (${name})`);
    } else {
      const ai = aiLines[j];
      byAiIndex[j] = line;
      if (ai.notes) {
        const n = appearsIn(source, ai.notes);
        if (n) line.notes = n;
      }
      if (
        ai.markupPct != null &&
        numberInClause(row.text, ai.markupPct, /\b(markup|margin)\b/i)
      )
        line.markupPct = { value: ai.markupPct, source: "user" };
      const aiMinutes =
        ai.laborHours?.value == null
          ? null
          : ai.laborHours.unit === "minutes"
            ? ai.laborHours.value
            : ai.laborHours.value * 60;
      const pairs: [RowField, number | null | undefined, number | null][] = [
        ["quantity", ai.quantity, qtyOk],
        ["material", ai.material.amount, material.amount],
        ["labor", ai.labor.amount, c.labor ? labor.amount : null],
        [
          "laborMinutes",
          aiMinutes,
          minutes ?? (hours !== null ? hours * 60 : null),
        ],
        ["misc", ai.misc?.amount, miscV],
        ["recycling", ai.recycling?.amount, recV],
        ["wattsBefore", ai.wattsBefore, wb],
        ["wattsAfter", ai.wattsAfter, wa],
      ];
      for (const [f, got, want] of pairs) {
        if (got == null || want === null || got === want) continue;
        if (correctedBy(row, got)) {
          applyCorrection(line, f, got);
          continue;
        }
        corrections.push(
          `${row.ref} ${ROW_FIELD_LABEL[f]}: read as ${got}, your ${what} says ${want}`,
        );
      }
    }
    lines.push(line);
  });

  const notices: string[] = [];
  const extras = aiLines
    .map((l, j) => ({ l, j }))
    .filter(({ j }) => !used.has(j))
    .map(({ l }) => l.existingFixture ?? l.product ?? "an unnamed row");
  const order = matchOf.filter((j): j is number => j !== null);
  const reordered = order.some((j, k) => k > 0 && j < order[k - 1]);
  if (corrections.length)
    notices.push(
      `Lumen's first reading of your ${what} didn't match it in ${corrections.length} place${corrections.length === 1 ? "" : "s"}; each value was re-read from its own row: ${corrections.slice(0, 8).join("; ")}${corrections.length > 8 ? "; …" : ""}.`,
    );
  // A correction pass may return only the rows it changes.
  if (missingRows.length && !clarification)
    notices.push(
      `${missingRows.length === 1 ? "One row was" : `${missingRows.length} rows were`} missing from Lumen's reading and ${missingRows.length === 1 ? "was" : "were"} added from your ${what}: ${missingRows.slice(0, 6).join(", ")}${missingRows.length > 6 ? ", …" : ""}.`,
    );
  if (extras.length)
    notices.push(
      `Lumen's reading had ${extras.length === 1 ? "a row" : `${extras.length} rows`} that ${extras.length === 1 ? "isn't" : "aren't"} in your ${what} (duplicates or extras), so ${extras.length === 1 ? "it was" : "they were"} left out: ${extras.slice(0, 6).join(", ")}.`,
    );
  if (reordered)
    notices.push(`The rows were put back in the order of your ${what}.`);
  return { lines, byAiIndex, notices, questions };
}

/**
 * Turn validated model output into an intake, keeping only what the user's
 * own words support. `source` is the request plus every clarification.
 */
export function groundExtraction(
  source: string,
  ai: AiExtraction,
  clarification = "",
): QuickQuoteIntake {
  // Fixture rows the request states in a structured way (a table, or a
  // semicolon-separated list): every row value is validated against its own
  // row and column, never against the request as a whole.
  // A run-together table is read with the same column model: the model's
  // names only locate the rows; every number comes from its own row's text.
  const sourceRows =
    parseSourceRows(source) ?? parseCollapsedRows(source, ai.lines);
  const statedRate =
    projectRates(source).internalLaborRate?.value ??
    (ai.pricing?.internalLaborRate != null &&
    numberInClause(
      source,
      ai.pricing.internalLaborRate,
      RATE_WORDS.internalLaborRate[0],
    )
      ? ai.pricing.internalLaborRate
      : null);
  const rec = sourceRows
    ? reconcileRows(source, sourceRows, ai.lines, statedRate, clarification)
    : null;

  const perReading: QuickQuoteLine[] = rec
    ? rec.byAiIndex.map((l) => l ?? emptyLine())
    : ai.lines.map((l) => {
        return {
          id: newId("line"),
          product: appearsIn(source, l.product),
          existingFixture: appearsIn(source, l.existingFixture ?? null),
          quantity:
            l.quantity !== null && amountInText(source, l.quantity)
              ? l.quantity
              : null,
          material: groundCost(source, l.material, clarification, "material"),
          labor: groundCost(source, l.labor, clarification, "labor"),
          laborHours: (() => {
            const h = l.laborHours;
            if (h?.value == null) return { value: null, basis: null };
            const minutes =
              h.unit === "minutes" ||
              numberInClause(source, h.value, /\b(minutes?|mins?)\b/i);
            const ok = numberInClause(
              source,
              h.value,
              minutes ? /\b(minutes?|mins?)\b/i : /\b(hours?|hrs?)\b/i,
            );
            return ok
              ? {
                  value: h.value,
                  basis: h.basis,
                  unit: minutes ? ("minutes" as const) : ("hours" as const),
                }
              : { value: null, basis: null };
          })(),
          ...lineExtras(source, l, clarification),
        };
      });
  // A "line" that is really a named charge (the model filed "misc.
  // materials/recycling" as a product) is not a fixture: it would add a
  // replacement product, inflate the fixture count and demand labor.
  const isChargeLine = (l: QuickQuoteLine) => {
    const name = `${l.product ?? ""} ${l.existingFixture ?? ""}`;
    return (
      EXTRA_COST_WORDS.test(name) &&
      !/\b(fixtures?|lamps?|drivers?|troffers?|led|retrofit|panels?|bays?)\b/i.test(
        name.replace(EXTRA_COST_WORDS, ""),
      )
    );
  };
  const lines: QuickQuoteLine[] = rec
    ? [...rec.lines]
    : perReading.filter(
        (l) =>
          !isChargeLine(l) &&
          (l.product !== null ||
            l.existingFixture !== null ||
            l.quantity !== null ||
            l.material.amount !== null ||
            l.labor.amount !== null),
      );

  // When the request names its lines, an unnamed "line" is a total or a
  // checklist figure ("Expected: 97 fixtures, $10,090"), not a product.
  const named = lines.filter(
    (l) => l.product !== null || l.existingFixture !== null,
  );
  // Rows read from the source are rows even when unnamed (a row of a
  // collapsed table that couldn't be located stays as an open position).
  if (!rec && named.length > 0) lines.splice(0, lines.length, ...named);

  const lower = source.toLowerCase();
  const scopeStated =
    ai.scope === "labor_only"
      ? /labou?r[\s-]*only|install(ation)?[\s-]*only|customer[\s-]*(supplied|provided)|owner[\s-]*(supplied|furnished)/.test(
          lower,
        )
      : ai.scope === "turnkey"
        ? /turn[\s-]*key|supply\s+and\s+install|furnish\s+and\s+install|material\s+and\s+labou?r/.test(
            lower,
          ) || lines.some((l) => l.material.amount !== null)
        : false;

  const intake: QuickQuoteIntake = {
    customer: text(appearsIn(source, ai.customer)),
    projectName: text(
      labelledProjectName(source, ai.projectName, clarification),
    ),
    location: text(appearsIn(source, ai.location)),
    scope: scopeStated
      ? { value: ai.scope, source: "user" }
      : { value: null, source: "missing" },
    lines,
    requirements: ai.requirements.map((r) => r.trim()).filter(Boolean),
    exclusions: ai.exclusions.map((r) => r.trim()).filter(Boolean),
    questions: (rec
      ? // Model questions about lines don't map onto re-read rows.
        ai.questions.filter((q) => !/^lines\./.test(q.field))
      : ai.questions
    )
      .filter((q) => q.question.trim())
      .map((q) => ({
        id: newId("qn"),
        field: q.field,
        question: q.question.trim(),
      })),
  };
  const costs = groundAdditionalCosts(
    source,
    ai,
    perReading,
    lines,
    clarification,
  );
  if (costs.length > 0) intake.additionalCosts = costs;
  const format = proposalFormatIn(source);
  if (format === "one_page") intake.proposalFormat = "one_page";
  else if (format === "standard") {
    intake.proposalFormat = null;
    intake.clearFields = ["proposalFormat"];
  }

  // Project details: the model's reading where the text says it, then the
  // parts of the location as written. Nothing else is filled in.
  const fromLoc = splitLocation(intake.location.value);
  const project: ProjectDetails = {};
  for (const k of PROJECT_DETAIL_KEYS) {
    const v =
      appearsIn(source, ai.project?.[k] ?? null) ??
      (k in fromLoc ? (fromLoc[k as keyof typeof fromLoc] ?? null) : null);
    if (v) project[k] = { value: v, source: "user" };
  }
  if (Object.keys(project).length > 0) intake.project = project;

  const pricing = groundAiPricing(source, ai);
  if (pricing) intake.pricing = pricing;

  const budgets: Partial<Record<QQBudgetKey, BudgetField>> = {};
  for (const [k, re] of BUDGET_WORDS) {
    const b = ai.budgets?.[k];
    if (!b || b.amount === null) continue;
    if (!numberInClause(source, b.amount, re)) continue;
    budgets[k] = {
      amount: b.amount,
      notes: appearsIn(source, b.notes ?? null) ?? "",
      source: "user",
    };
  }
  if (Object.keys(budgets).length > 0) intake.budgets = budgets;

  const notes = (ai.notes ?? [])
    .map((n) => appearsIn(source, n))
    .filter((n): n is string => !!n);
  if (notes.length > 0) intake.generalNotes = notes;

  if (ai.clear?.length && CLEAR_WORDS.test(clarification)) {
    intake.clearFields = [...(intake.clearFields ?? []), ...ai.clear];
  }

  // Charges with a costing-sheet home go there (misc/recycling per fixture
  // on the line, flat equipment/dumpster/sample/misc in the budgets).
  // The text scan finds every stated charge; one the model already placed in
  // its own field (a line's misc/recycling, a budget) is the same charge.
  const deduped = dropPlacedCharges(intake);
  if (deduped.additionalCosts) intake.additionalCosts = deduped.additionalCosts;
  else delete intake.additionalCosts;
  const routed = routeCharges(intake);
  intake.lines = routed.lines;
  if (routed.additionalCosts) intake.additionalCosts = routed.additionalCosts;
  else delete intake.additionalCosts;
  if (routed.budgets) intake.budgets = routed.budgets;
  // A model question about a line that didn't survive grounding (e.g. a
  // charge it filed as a line) has nothing to attach to.
  intake.questions = intake.questions.filter((q) => {
    const m = /^lines\.(\d+)\./.exec(q.field);
    return !m || Number(m[1]) < lines.length;
  });
  if (rec) {
    intake.questions.push(...rec.questions);
    if (rec.notices.length)
      intake.notices = [...(intake.notices ?? []), ...rec.notices];
  }
  if (sourceRows?.collapsed) {
    const c = sourceRows.collapsed;
    const openRows = sourceRows.rows.filter(
      (r) =>
        r.unresolved !== undefined ||
        Object.values(r.cells).some((cell) => cell?.candidates !== undefined),
    );
    const open = openRows.length;
    const names = openRows
      .slice(0, 4)
      .map(
        (r) =>
          (r.cells.product?.value as string | undefined) ??
          (r.cells.existingFixture?.value as string | undefined) ??
          r.ref,
      )
      .join(", ");
    if (!c.headerRead || sourceRows.rows.length === 0 || open > 0) {
      intake.questions.unshift({
        id: newId("qn"),
        field: "table",
        question: `Your pasted table lost its column separators (for example “${c.sample}”), so ${
          sourceRows.rows.length === 0 || !c.headerRead
            ? "its rows can't be read reliably"
            : `${open === 1 ? "one row" : `${open} rows`} (${names}${open > 4 ? ", …" : ""}) can't be read reliably — each is asked about below`
        }. Paste the table again with one row per line, with columns separated by tabs or “|”.`,
      });
    } else {
      intake.notices = [
        ...(intake.notices ?? []),
        `Your table was pasted with its columns run together (for example “${c.sample}”). Every value was read from its own row and column, and each could only be read one way — please check the amounts below.`,
      ];
    }
  }
  return withUnitQuestions(intake);
}

const money = (n: number) =>
  `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** Adds a focused question for every cost whose unit the text left unclear. */
export function withUnitQuestions(intake: QuickQuoteIntake): QuickQuoteIntake {
  const extra: QuickQuoteQuestion[] = [];
  intake.lines.forEach((l, i) => {
    const name = l.product ?? l.existingFixture ?? `line ${i + 1}`;
    for (const kind of ["material", "labor", ...LINE_CHARGE_KEYS] as const) {
      const c = l[kind];
      if (c && c.amount !== null && (c.unit === null || c.unit === "unknown")) {
        const field = `lines.${i}.${kind}`;
        const what =
          kind === "material" || kind === "labor"
            ? `${kind} cost`
            : (c.label ?? LINE_CHARGE_LABEL[kind].toLowerCase());
        if (!intake.questions.some((q) => q.field === field)) {
          extra.push({
            id: newId("qn"),
            field,
            question:
              kind === "material" || kind === "labor"
                ? `Is the ${what} of ${money(c.amount)} for ${name} per fixture, per hour, or a total?`
                : `Is the ${what} of ${money(c.amount)} for ${name} per fixture or a total for the line?`,
          });
        }
      }
    }
  });
  for (const c of intake.additionalCosts ?? []) {
    if (c.amount === null) continue;
    const ask = (field: string, question: string) => {
      if (!intake.questions.some((q) => q.field === field))
        extra.push({ id: newId("qn"), field, question });
    };
    if (c.basis === null) {
      ask(
        `additionalCosts.${c.id}.basis`,
        `Is “${c.description}” (${money(c.amount)}) charged per fixture or as one lump sum?`,
      );
    } else if (
      c.basis === "per_fixture" &&
      appliesToLines(c, intake.lines) === null
    ) {
      ask(
        `additionalCosts.${c.id}.appliesTo`,
        `Which fixture lines does “${c.description}” (${money(c.amount)} per fixture) apply to — all of them, or only some?`,
      );
    }
  }
  return { ...intake, questions: [...intake.questions, ...extra] };
}

/**
 * The lines a per-fixture charge covers, or null when that is unclear.
 * With one fixture line and nothing stated, it is that line.
 */
export function appliesToLines(
  c: AdditionalCost,
  lines: QuickQuoteLine[],
): QuickQuoteLine[] | null {
  if (c.appliesTo === "all") return lines;
  if (Array.isArray(c.appliesTo)) {
    const picked = lines.filter((l) =>
      (c.appliesTo as string[]).includes(l.id),
    );
    return picked.length > 0 ? picked : null;
  }
  return lines.length === 1 ? lines : null;
}

/** Drops questions whose answer is now on screen (a unit picked, a basis chosen). */
export function pruneResolvedQuestions(
  intake: QuickQuoteIntake,
): QuickQuoteIntake {
  const open = intake.questions.filter((q) => !resolved(intake, q.field));
  return open.length === intake.questions.length
    ? intake
    : { ...intake, questions: open };
}

// ---------------------------------------------------------------------------
// Merge (clarifications / corrections)
// ---------------------------------------------------------------------------

function mergeText(
  prev: TextField,
  next: TextField,
  latest: string,
): TextField {
  if (!next.value) return prev;
  // A value typed in review survives a re-read unless the latest message
  // actually supplies a new one.
  if (prev.edited && prev.value && !norm(latest).includes(norm(next.value)))
    return prev;
  return next;
}
function mergeCost(prev: Cost, next: Cost, latest = ""): Cost {
  if (next.amount === null) return prev;
  // A value typed (or cleared) in review is only replaced by a message that
  // states the new amount or unit.
  if (prev.edited) {
    const amountSaid = amountInText(latest, next.amount);
    const unitSaid =
      next.amount === prev.amount &&
      next.unit !== prev.unit &&
      next.unit !== null &&
      next.unit !== "unknown" &&
      unitWordsIn(latest).has(next.unit);
    if (!amountSaid && !unitSaid) return prev;
  }
  // A re-read (or a new amount — "make labor $60") that states no unit keeps
  // the unit already settled for this field: omitted values stay unchanged.
  if (
    (next.unit === null || next.unit === "unknown") &&
    prev.unit &&
    prev.unit !== "unknown"
  ) {
    return { ...next, unit: prev.unit };
  }
  return next;
}

/** Merge additional costs: by description, then by amount; reviewed edits kept. */
function mergeAdditionalCosts(
  prev: QuickQuoteIntake,
  next: QuickQuoteIntake,
  latest: string,
): AdditionalCost[] | undefined {
  const dismissed = new Set(prev.dismissedAdditionalCosts ?? []);
  const before = prev.additionalCosts ?? [];
  const incoming = (next.additionalCosts ?? []).filter(
    (c) => !dismissed.has(norm(c.description)),
  );
  if (before.length === 0 && incoming.length === 0) return undefined;
  const out = before.map((c) => ({ ...c }));
  for (const n of incoming) {
    const idx = out.findIndex(
      (p) =>
        norm(p.description) === norm(n.description) ||
        (p.amount !== null &&
          p.amount === n.amount &&
          (p.basis === null || n.basis === null || p.basis === n.basis)),
    );
    if (idx < 0) {
      out.push(n);
      continue;
    }
    const p = out[idx];
    const keep =
      p.edited && !(n.amount !== null && amountInText(latest, n.amount));
    out[idx] = {
      ...p,
      amount: keep ? p.amount : (n.amount ?? p.amount),
      basis: keep && p.basis ? p.basis : (n.basis ?? p.basis),
      appliesTo:
        keep && p.appliesTo ? p.appliesTo : (n.appliesTo ?? p.appliesTo),
    };
  }
  return out;
}

/**
 * Apply a re-extraction on top of what was already known. New values win
 * (that is what a correction is); anything the new pass did not mention is
 * kept. Values the user typed in review are kept unless `latest` (the newest
 * clarification) states a replacement. Lines match by product name, then by
 * position.
 */
export function mergeIntake(
  prev: QuickQuoteIntake,
  next: QuickQuoteIntake,
  latest = "",
): QuickQuoteIntake {
  const remaining = [...prev.lines];
  const merged: QuickQuoteLine[] = [];
  const sameCount = prev.lines.length === next.lines.length;
  next.lines.forEach((nl, i) => {
    const same = (a: string | null | undefined, b: string | null | undefined) =>
      !!a && !!b && norm(a) === norm(b);
    // 1. The stable id the extraction was given for an existing line.
    let idx = nl.ref ? remaining.findIndex((p) => p.id === nl.ref) : -1;
    // 2. The same product (and existing fixture, when both say).
    if (idx < 0 && nl.product)
      idx = remaining.findIndex(
        (p) =>
          same(p.product, nl.product) &&
          (!nl.existingFixture ||
            !p.existingFixture ||
            same(p.existingFixture, nl.existingFixture)),
      );
    if (idx < 0 && nl.existingFixture)
      idx = remaining.findIndex((p) =>
        same(p.existingFixture, nl.existingFixture),
      );
    // 3. Same position when the reading has the same number of lines — a
    //    rename ("make it Product B") updates its line, never adds one.
    if (
      idx < 0 &&
      remaining.length > 0 &&
      (sameCount || (!nl.product && !nl.existingFixture))
    ) {
      const pos = remaining.findIndex((p) => prev.lines.indexOf(p) === i);
      idx = pos >= 0 ? pos : remaining.length === 1 && sameCount ? 0 : -1;
    }
    if (idx < 0) {
      const { ref: _r, clearFields: _c, ...fresh } = nl;
      merged.push(fresh);
      return;
    }
    const [p] = remaining.splice(idx, 1);
    const line: QuickQuoteLine = {
      ...p,
      id: p.id,
      product: nl.product ?? p.product,
      // Re-reading the same name keeps its provenance (e.g. previous quote).
      productSource:
        nl.product && !same(p.product, nl.product) ? "user" : p.productSource,
      existingFixture: nl.existingFixture ?? p.existingFixture ?? null,
      ...(() => {
        const keepQty =
          p.quantityEdited &&
          p.quantity !== null &&
          nl.quantity !== null &&
          !amountInText(latest, nl.quantity);
        return keepQty || nl.quantity === null
          ? { quantity: p.quantity, quantitySource: p.quantitySource }
          : { quantity: nl.quantity, quantitySource: "user" as const };
      })(),
      material: mergeCost(p.material, nl.material, latest),
      labor: mergeCost(p.labor, nl.labor, latest),
      laborHours: nl.laborHours?.value != null ? nl.laborHours : p.laborHours,
    };
    for (const k of LINE_CHARGE_KEYS) {
      const v = mergeOptCost(p[k], nl[k], latest);
      if (v) line[k] = v;
    }
    for (const k of ["wattsBefore", "wattsAfter", "markupPct"] as const) {
      const v = mergeNum(p[k], nl[k], latest);
      if (v) line[k] = v;
    }
    if (nl.notes) line.notes = nl.notes;
    for (const f of nl.clearFields ?? []) clearLineField(line, f);
    merged.push(line);
  });
  // Prior lines keep their order (updated where matched, untouched where the
  // new pass did not mention them); genuinely new lines go at the end.
  const ordered = [
    ...prev.lines.map((p) => merged.find((m) => m.id === p.id) ?? p),
    ...merged.filter((m) => !prev.lines.some((p) => p.id === m.id)),
  ];

  const uniq = (a: string[]) =>
    Array.from(new Set(a.map((s) => s.trim()).filter(Boolean)));
  const additionalCosts = mergeAdditionalCosts(prev, next, latest);
  const project: ProjectDetails = { ...(prev.project ?? {}) };
  for (const k of PROJECT_DETAIL_KEYS) {
    const n = next.project?.[k];
    if (!n) continue;
    project[k] = project[k] ? mergeText(project[k] as TextField, n, latest) : n;
  }
  const budgets: Partial<Record<QQBudgetKey, BudgetField>> = {
    ...(prev.budgets ?? {}),
  };
  for (const k of QQ_BUDGET_KEYS) {
    const n = next.budgets?.[k];
    const p = budgets[k];
    if (!n || n.amount === null) continue;
    if (p?.edited && !amountInText(latest, n.amount)) continue;
    budgets[k] = { ...n, notes: n.notes || p?.notes || "" };
  }
  let result: QuickQuoteIntake = {
    customer: mergeText(prev.customer, next.customer, latest),
    projectName: mergeText(prev.projectName, next.projectName, latest),
    location: mergeText(prev.location, next.location, latest),
    scope: next.scope.value ? next.scope : prev.scope,
    lines: ordered,
    ...(additionalCosts ? { additionalCosts } : {}),
    ...(prev.dismissedAdditionalCosts
      ? { dismissedAdditionalCosts: prev.dismissedAdditionalCosts }
      : {}),
    proposalFormat: next.proposalFormat ?? prev.proposalFormat ?? null,
    ...(Object.keys(project).length ? { project } : {}),
    ...(Object.keys(budgets).length ? { budgets } : {}),
    ...(prev.generalNotes || next.generalNotes
      ? {
          generalNotes: uniq([
            ...(prev.generalNotes ?? []),
            ...(next.generalNotes ?? []),
          ]),
        }
      : {}),
    requirements: uniq([...prev.requirements, ...next.requirements]),
    exclusions: uniq([...prev.exclusions, ...next.exclusions]),
    questions: [],
    pricing: mergePricing(prev.pricing, next.pricing, latest),
    notices: next.notices ?? prev.notices,
    sourceQuote: prev.sourceQuote ?? next.sourceQuote ?? null,
  };
  for (const f of next.clearFields ?? []) result = clearIntakeField(result, f);
  // A charge whose lines are now known moves onto them (and a legacy
  // additional cost that duplicates a line charge is folded into it).
  result = routeCharges(dropPlacedCharges(result));
  // Re-ask only what is still unresolved after the merge.
  const stillOpen = next.questions.filter((q) => !resolved(result, q.field));
  return withUnitQuestions({ ...result, questions: stillOpen });
}

function mergeOptCost(
  prev: Cost | undefined,
  next: Cost | undefined,
  latest: string,
): Cost | undefined {
  if (!next) return prev;
  if (!prev) return next;
  const out = mergeCost(prev, next, latest);
  return out !== prev && !out.label && prev.label
    ? { ...out, label: prev.label }
    : out;
}

function mergeNum(
  prev: NumField | undefined,
  next: NumField | undefined,
  latest: string,
): NumField | undefined {
  if (!next || next.value === null) return prev;
  if (prev?.edited && !amountInText(latest, next.value)) return prev;
  return next;
}

const MISSING_COST: Cost = { amount: null, unit: null, source: "missing" };

/** A field a correction deliberately cleared ("remove the recycling"). */
function clearLineField(l: QuickQuoteLine, field: string) {
  const f = field.replace(/^lines\.\d+\./, "");
  if ((LINE_CHARGE_KEYS as readonly string[]).includes(f))
    l[f as LineChargeKey] = { ...MISSING_COST, edited: true };
  else if (f === "wattsBefore" || f === "wattsAfter" || f === "markupPct")
    l[f] = { value: null, source: "missing", edited: true };
  else if (f === "notes") l.notes = null;
  else if (f === "laborHours") l.laborHours = { value: null, basis: null };
}

function clearIntakeField(
  i: QuickQuoteIntake,
  field: string,
): QuickQuoteIntake {
  const [head, key] = field.split(".");
  if (field === "proposalFormat") return { ...i, proposalFormat: null };
  if (
    head === "project" &&
    key &&
    (PROJECT_DETAIL_KEYS as readonly string[]).includes(key)
  ) {
    return {
      ...i,
      project: {
        ...(i.project ?? {}),
        [key]: { value: null, source: "missing", edited: true },
      },
    };
  }
  if (
    head === "budgets" &&
    key &&
    (QQ_BUDGET_KEYS as readonly string[]).includes(key)
  ) {
    return {
      ...i,
      budgets: {
        ...(i.budgets ?? {}),
        [key]: { amount: null, notes: "", source: "missing", edited: true },
      },
    };
  }
  if (head === "pricing" && key && i.pricing) {
    if ((RATE_KEYS as readonly string[]).includes(key))
      return {
        ...i,
        pricing: {
          ...i.pricing,
          rates: {
            ...(i.pricing.rates ?? {}),
            [key]: { value: null, source: "missing", edited: true },
          },
        },
      };
    if (key === "salesTaxPct")
      return {
        ...i,
        pricing: { ...i.pricing, salesTaxPct: null, taxSource: "missing" },
      };
    if (key === "incentiveProgramName")
      return {
        ...i,
        pricing: {
          ...i.pricing,
          incentiveProgramName: { value: null, source: "missing" },
        },
      };
  }
  return i;
}

/**
 * Explicit choices in a new pass win field by field; nothing the new pass
 * didn't mention is lost. Zero is a value and survives (no `||`).
 */
export function mergePricing(
  prev: QuickQuotePricing | undefined,
  next: QuickQuotePricing | undefined,
  latest?: string,
): QuickQuotePricing | undefined {
  if (!next) return prev;
  if (!prev) return next;
  const out: QuickQuotePricing = { ...prev };
  // A markup/tax typed in review is only replaced by a message that talks
  // about markup/tax. `latest` undefined = no review context (plain merge).
  const keepMarkup =
    latest !== undefined && prev.markupEdited && !/markup/i.test(latest);
  const keepTax =
    latest !== undefined && prev.taxEdited && !/tax/i.test(latest);
  if (!keepMarkup && next.markupSource === "user" && next.markupPct !== null) {
    out.markupPct = next.markupPct;
    out.markupSource = "user";
    out.markupEdited = false;
  }
  if (!keepTax && next.taxSource === "user") {
    out.taxEdited = false;
    out.salesTaxPct = next.salesTaxPct;
    out.taxSource = "user";
  }
  if (next.laborMarkupPct !== undefined && next.laborMarkupPct !== null)
    out.laborMarkupPct = next.laborMarkupPct;
  if (next.miscMarkupPct !== undefined && next.miscMarkupPct !== null)
    out.miscMarkupPct = next.miscMarkupPct;
  if (next.incentives) out.incentives = next.incentives;
  if (next.additionalCosts) out.additionalCosts = next.additionalCosts;
  if (next.rates) {
    const rates = { ...(prev.rates ?? {}) };
    for (const k of RATE_KEYS) {
      const v = mergeNum(rates[k], next.rates[k], latest ?? "");
      if (v) rates[k] = v;
    }
    out.rates = rates;
  }
  if (next.incentivesEnabled != null)
    out.incentivesEnabled = next.incentivesEnabled;
  if (next.incentiveProgramName?.value)
    out.incentiveProgramName = next.incentiveProgramName;
  return out;
}

function resolved(intake: QuickQuoteIntake, field: string): boolean {
  const m = /^lines\.(\d+)\.(material|labor|misc|recycling|incentive)$/.exec(
    field,
  );
  if (m) {
    const line = intake.lines[Number(m[1])];
    const c = line?.[m[2] as "material" | "labor" | LineChargeKey];
    if (!line) return true;
    if (!c) return m[2] !== "material" && m[2] !== "labor";
    return c.amount !== null && c.unit !== null && c.unit !== "unknown";
  }
  const lf =
    /^lines\.(\d+)\.(quantity|product|existingFixture|wattsBefore|wattsAfter|laborHours)$/.exec(
      field,
    );
  if (lf) {
    const l = intake.lines[Number(lf[1])];
    if (!l) return true;
    switch (lf[2]) {
      case "quantity":
        return l.quantity !== null;
      case "product":
        return !!l.product;
      case "existingFixture":
        return !!l.existingFixture;
      case "laborHours":
        return laborHoursValue(l.laborHours) !== null;
      default:
        return (
          (l[lf[2] as "wattsBefore" | "wattsAfter"]?.value ?? null) !== null
        );
    }
  }
  const pf = /^project\.(\w+)$/.exec(field);
  if (pf) return !!intake.project?.[pf[1] as ProjectDetailKey]?.value;
  const pr = /^pricing\.(\w+)$/.exec(field);
  if (pr) {
    const p = intake.pricing;
    if (pr[1] === "markupPct") return p?.markupSource === "user";
    if (pr[1] === "salesTaxPct") return p?.taxSource === "user";
    return (p?.rates?.[pr[1] as RateKey]?.value ?? null) !== null;
  }
  const a = /^additionalCosts\.([^.]+)\.(basis|appliesTo)$/.exec(field);
  if (a) {
    const c = (intake.additionalCosts ?? []).find((x) => x.id === a[1]);
    if (!c) return true; // removed: nothing left to ask
    if (a[2] === "basis") return c.basis !== null;
    return (
      c.basis !== "per_fixture" || appliesToLines(c, intake.lines) !== null
    );
  }
  if (field === "customer" || field === "projectName" || field === "location") {
    return intake[field].value !== null;
  }
  if (field === "scope") return intake.scope.value !== null;
  return false;
}

// ---------------------------------------------------------------------------
// Completeness
// ---------------------------------------------------------------------------

export function emptyIntake(): QuickQuoteIntake {
  return {
    customer: { value: null, source: "missing" },
    projectName: { value: null, source: "missing" },
    location: { value: null, source: "missing" },
    scope: { value: null, source: "missing" },
    lines: [],
    requirements: [],
    exclusions: [],
    questions: [],
  };
}

export function emptyLine(): QuickQuoteLine {
  return {
    id: newId("line"),
    product: null,
    existingFixture: null,
    quantity: null,
    material: { amount: null, unit: null, source: "missing" },
    labor: { amount: null, unit: null, source: "missing" },
  };
}

/** Plain-language list of what must be filled before a proposal can be generated. */
export function missingInfo(intake: QuickQuoteIntake): string[] {
  const out: string[] = [];
  if (!intake.customer.value) out.push("Customer name");
  if (!intake.projectName.value) out.push("Project name");
  if (!intake.location.value) out.push("Project location");
  if (!intake.scope.value) out.push("Turnkey or labor-only");
  if (intake.lines.length === 0)
    out.push("At least one fixture or product line");
  intake.lines.forEach((l, i) => {
    const name = l.product ?? l.existingFixture ?? `Line ${i + 1}`;
    if (!l.product)
      out.push(
        `${l.existingFixture ? name : `Line ${i + 1}`}: replacement product`,
      );
    if (l.quantity === null) out.push(`${name}: quantity`);
    if (intake.scope.value !== "labor_only") {
      if (l.material.amount === null) out.push(`${name}: material cost`);
      else if (!l.material.unit || l.material.unit === "unknown")
        out.push(`${name}: material cost unit`);
    }
    if (l.labor.amount === null) out.push(`${name}: labor cost`);
    else if (!l.labor.unit || l.labor.unit === "unknown")
      out.push(`${name}: labor cost unit`);
  });
  (intake.additionalCosts ?? []).forEach((c, i) => {
    const name = c.description.trim() || `Additional cost ${i + 1}`;
    if (!c.description.trim()) out.push(`${name}: description`);
    if (c.amount === null) out.push(`${name}: amount`);
    if (c.basis === null) out.push(`${name}: per fixture or lump sum`);
    else if (
      c.basis === "per_fixture" &&
      intake.lines.length > 0 &&
      appliesToLines(c, intake.lines) === null
    )
      out.push(`${name}: which fixture lines it applies to`);
  });
  return out;
}

export function emptyAdditionalCost(): AdditionalCost {
  return {
    id: newId("cost"),
    description: "",
    amount: null,
    basis: null,
    appliesTo: null,
    source: "user",
    edited: true,
  };
}

export function draftTitle(intake: QuickQuoteIntake): string {
  return (
    intake.projectName.value ??
    (intake.customer.value ? `${intake.customer.value} quick quote` : null) ??
    (intake.lines[0]?.product
      ? `${intake.lines[0].product} quick quote`
      : null) ??
    "Untitled Quick Quote"
  );
}
