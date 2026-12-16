/**
 * src/lib/managerReport.ts
 *
 * Every decision the Manager View makes, with no React, no database and no
 * server imports — so all of it can be tested without a browser.
 *
 * The route renders. It does not decide. If a page ever has to answer "is
 * this expiring or already expired", "which of these three spellings is the
 * person's name", "is nine days over the boundary" or "does this quote count
 * as a wattage gap", the answer is here and it is the only copy.
 *
 * ## Why identity is the hard part
 *
 * There is no user table. A project's owner shows up as
 * `quotes.estimatorName`, `quotes.estimatorEmail`, `projects.createdBy` and
 * `quoteAuditLog.userName` — four free-text strings typed by whoever happened
 * to be filling the form. `estimatorKey` collapses them into one key so a
 * manager can see a per-person total at all, and `resolveEstimatorNames`
 * then reports how many different spellings went into each one, because a
 * normalisation that hides bad data is worse than the bad data: somebody
 * eventually reconciles these against a payroll list.
 */

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/**
 * Cents, always.
 *
 * Two figures on this page are added up from the same stored amounts by two
 * different routes — an estimator's open value and the open-pipeline tile,
 * a status row and the status total — and the page claims they agree. Summing
 * IEEE doubles in two different orders does not guarantee that; rounding both
 * to cents at every boundary does.
 */
export function roundMoney(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

/**
 * Money on screen, everywhere on this page.
 *
 * Whole dollars, because a pipeline figure is not a price — nobody reconciles
 * $1,482,391.44 of open work to the cent, and the extra two digits cost a
 * table column's worth of width on every row. Exact cents stay on the quote,
 * which is the document somebody actually signs.
 *
 * One formatter rather than an `Intl.NumberFormat` per component: a tile and
 * the bar beside it rounding differently is the kind of thing a manager
 * notices and cannot un-notice.
 */
const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function formatUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return USD.format(value);
}

const USD_COMPACT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

/** "$1.5M" — for an axis, where a full figure would not fit. Never in a table. */
export function formatUsdCompact(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value === 0) return "$0";
  return USD_COMPACT.format(value);
}

/** "12 days" / "1 day" / "—". Ages are read aloud, so they get their unit. */
export function formatDays(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value === 0) return "today";
  return `${value} day${value === 1 ? "" : "s"}`;
}

/** "3 Mar 2026" — unambiguous, and short enough for a table cell. */
export function formatDate(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "—";
  return date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** "2 hours ago" — for the last-activity column and the "as of" line. */
export function formatAgo(
  value: Date | string | null | undefined,
  asOf: Date | string = new Date(),
): string {
  const date = toDate(value);
  const now = toDate(asOf);
  if (!date || !now) return "—";
  const seconds = Math.max(
    0,
    Math.round((now.getTime() - date.getTime()) / 1000),
  );
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return formatDate(date);
}

/** A `numeric` column arrives as a string. Blank, null and junk all read as 0. */
export function money(value: string | number | null | undefined): number {
  if (value == null || value === "") return 0;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

// ---------------------------------------------------------------------------
// Estimator identity
// ---------------------------------------------------------------------------

/** The key for work nobody's name is on. Never hidden, never dropped. */
export const UNASSIGNED_KEY = "unassigned";

/** How "Unassigned" reads on screen. */
export const UNASSIGNED_LABEL = "Unassigned";

/**
 * The fallback order, declared once.
 *
 * Email first because it is the only one of the four that is unique by
 * construction — two Mikes share a name, not a mailbox. Then the typed name,
 * then whoever created the project, then the literal key.
 *
 * Exported so the service's SQL and this function can be read side by side
 * and seen to agree; `managerReport.test.ts` pins the order itself.
 */
export const ESTIMATOR_FALLBACK_ORDER = [
  "estimatorEmail",
  "estimatorName",
  "createdBy",
] as const;

export type EstimatorSource = (typeof ESTIMATOR_FALLBACK_ORDER)[number];

/** The three free-text fields an owner can be hiding in. */
export type EstimatorIdentity = {
  estimatorEmail?: string | null;
  estimatorName?: string | null;
  createdBy?: string | null;
};

function normalise(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed === "" ? null : trimmed;
}

/**
 * One stable key per person, from whatever the forms happened to capture.
 *
 * Lower-cased and trimmed, so "Shubham ", "shubham" and "SHUBHAM" are one
 * person rather than three rows that each look too small to matter.
 *
 * **Never returns null.** A project with nothing on it keys to
 * `"unassigned"`, which is a number a manager needs — "who owns these
 * eleven jobs?" is the question, and dropping them answers it wrongly.
 */
export function estimatorKey(
  quote: EstimatorIdentity | null | undefined,
  project?: EstimatorIdentity | null,
): string {
  const source: EstimatorIdentity = {
    estimatorEmail: quote?.estimatorEmail ?? project?.estimatorEmail ?? null,
    estimatorName: quote?.estimatorName ?? project?.estimatorName ?? null,
    createdBy: project?.createdBy ?? quote?.createdBy ?? null,
  };
  for (const field of ESTIMATOR_FALLBACK_ORDER) {
    const value = normalise(source[field]);
    if (value) return value;
  }
  return UNASSIGNED_KEY;
}

/** Which field the key came from — used only to explain a merge. */
export function estimatorKeySource(
  quote: EstimatorIdentity | null | undefined,
  project?: EstimatorIdentity | null,
): EstimatorSource | "unassigned" {
  const source: EstimatorIdentity = {
    estimatorEmail: quote?.estimatorEmail ?? project?.estimatorEmail ?? null,
    estimatorName: quote?.estimatorName ?? project?.estimatorName ?? null,
    createdBy: project?.createdBy ?? quote?.createdBy ?? null,
  };
  for (const field of ESTIMATOR_FALLBACK_ORDER) {
    if (normalise(source[field])) return field;
  }
  return "unassigned";
}

/**
 * The best-cased human name seen for a key, and every spelling that produced
 * it.
 *
 * "Best-cased" is deliberately a ranking and not a title-caser: the point is
 * to show a name somebody actually typed, not one this function invented.
 * A name with some upper case beats an all-lower-case one ("shubham" vs
 * "Shubham"), an all-caps one loses to mixed case ("SHUBHAM" is a shout, not
 * a spelling), a name beats an email address, and ties break on whichever was
 * seen most often — the house spelling.
 */
export type EstimatorNaming = {
  key: string;
  displayName: string;
  /** Every distinct raw spelling seen for this key, most frequent first. */
  spellings: string[];
};

type NameSighting = { key: string; name?: string | null; weight?: number };

function caseScore(name: string): number {
  const hasLower = /[a-z]/.test(name);
  const hasUpper = /[A-Z]/.test(name);
  if (hasUpper && hasLower) return 3; // Mixed case — someone typed it properly
  if (hasLower) return 2; // all lower
  if (hasUpper) return 1; // ALL CAPS
  return 0; // no letters at all
}

function looksLikeEmail(name: string): boolean {
  return name.includes("@");
}

/**
 * Fold every name sighting into one display name per key.
 *
 * `spellings.length > 1` is what the page turns into "3 spellings merged".
 * That note is not decoration: it is the only signal anybody gets that the
 * data behind a row is untidy, and it is deliberately shown rather than
 * quietly cleaned.
 */
export function resolveEstimatorNames(
  sightings: NameSighting[],
): Map<string, EstimatorNaming> {
  const counts = new Map<string, Map<string, number>>();
  for (const sighting of sightings) {
    const raw = typeof sighting.name === "string" ? sighting.name.trim() : "";
    if (!raw) continue;
    const perKey = counts.get(sighting.key) ?? new Map<string, number>();
    perKey.set(raw, (perKey.get(raw) ?? 0) + (sighting.weight ?? 1));
    counts.set(sighting.key, perKey);
  }

  const out = new Map<string, EstimatorNaming>();
  for (const sighting of sightings) {
    if (out.has(sighting.key)) continue;
    const perKey = counts.get(sighting.key);
    if (!perKey || perKey.size === 0) {
      out.set(sighting.key, {
        key: sighting.key,
        displayName:
          sighting.key === UNASSIGNED_KEY ? UNASSIGNED_LABEL : sighting.key,
        spellings: [],
      });
      continue;
    }
    const ranked = [...perKey.entries()].sort((a, b) => {
      const byEmail =
        Number(looksLikeEmail(a[0])) - Number(looksLikeEmail(b[0]));
      if (byEmail !== 0) return byEmail; // a real name beats an address
      const byCase = caseScore(b[0]) - caseScore(a[0]);
      if (byCase !== 0) return byCase;
      if (b[1] !== a[1]) return b[1] - a[1]; // the house spelling
      return a[0].localeCompare(b[0]); // stable
    });
    out.set(sighting.key, {
      key: sighting.key,
      displayName:
        sighting.key === UNASSIGNED_KEY ? UNASSIGNED_LABEL : ranked[0][0],
      spellings: [...perKey.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name]) => name),
    });
  }
  return out;
}

/** "3 spellings merged", or null when the data is tidy. */
export function mergeNote(naming: EstimatorNaming): string | null {
  return naming.spellings.length > 1
    ? `${naming.spellings.length} spellings merged`
    : null;
}

// ---------------------------------------------------------------------------
// Medians
// ---------------------------------------------------------------------------

/**
 * The middle value, or null for an empty set.
 *
 * Medians and not means throughout this page, and it is not a style choice:
 * two quotes that sat in a drawer for nine months drag a mean days-to-sent
 * far enough to make a healthy team look broken, and the manager acts on the
 * wrong thing. The median says what a typical job did.
 *
 * Even counts average the two middles — the conventional definition, and the
 * one that makes a two-element set read sensibly.
 */
export function median(values: number[]): number | null {
  const usable = values.filter((v) => Number.isFinite(v));
  if (usable.length === 0) return null;
  const sorted = [...usable].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ---------------------------------------------------------------------------
// Dates and ageing
// ---------------------------------------------------------------------------

const MS_PER_DAY = 86_400_000;

/** Parse anything the DB or the URL hands us. Junk reads as null, never NaN. */
export function toDate(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || value.trim() === "") return null;
  // A bare "YYYY-MM-DD" is parsed as UTC midnight by the Date constructor,
  // which is what we want: a validity date has no time of day, and treating
  // it as local midnight would move it a day in either direction depending on
  // where the browser is.
  const parsed = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value,
  );
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Whole days from `from` to `to`, truncated.
 *
 * Truncated rather than rounded so "9 days" means nine full days have passed,
 * which is what the ageing buckets below are stated in and what somebody
 * counting on their fingers would say.
 */
export function daysBetween(
  from: Date | string | null | undefined,
  to: Date | string | null | undefined,
): number | null {
  const a = toDate(from);
  const b = toDate(to);
  if (!a || !b) return null;
  return Math.floor((b.getTime() - a.getTime()) / MS_PER_DAY);
}

/** Whole days since `value`, as of `asOf`. Negative for a future date. */
export function daysSince(
  value: Date | string | null | undefined,
  asOf: Date | string,
): number | null {
  return daysBetween(value, asOf);
}

/**
 * Midnight UTC on the day a timestamp falls in.
 *
 * Needed wherever a timestamp is compared against a `date` column. A validity
 * date has no time of day: comparing "valid until the 10th" against 12:00 on
 * the 10th makes it half a day overdue, so the quote reads as expired for
 * most of the day it is still valid. Both sides have to be dates.
 */
export function startOfUtcDay(value: Date | string): Date {
  const date = toDate(value) ?? new Date(0);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/**
 * How long something has been sitting, in the four bands a manager acts on.
 *
 * The boundaries are inclusive at the bottom of each band — 7 days is
 * "a week", not "fresh"; 30 days is "a month", not "weeks" — because the
 * question being asked is "has it been a week yet", and answering "no" on
 * day seven is the kind of off-by-one that makes somebody stop trusting
 * the page.
 */
export const AGEING_BUCKETS = [
  { id: "fresh", label: "Under a week", minDays: 0 },
  { id: "week", label: "1–4 weeks", minDays: 7 },
  { id: "month", label: "1–3 months", minDays: 30 },
  { id: "stale", label: "Over 3 months", minDays: 90 },
] as const;

export type AgeingBucketId = (typeof AGEING_BUCKETS)[number]["id"];

/** Which band a given age falls in. Negative ages read as fresh. */
export function ageingBucket(days: number | null | undefined): AgeingBucketId {
  if (days == null || !Number.isFinite(days)) return "fresh";
  let current: AgeingBucketId = "fresh";
  for (const bucket of AGEING_BUCKETS) {
    if (days >= bucket.minDays) current = bucket.id;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

/** How far ahead "expiring soon" looks. */
export const EXPIRY_HORIZON_DAYS = 14;

export type ExpiryState =
  /** Past its validity date and still not sent. The money is already gone. */
  | "expired"
  /** Inside the horizon and still not sent. This is the one to act on. */
  | "expiring"
  /** Valid for a while yet. */
  | "ok"
  /** Already sent, so its validity is the customer's problem, not the desk's. */
  | "sent"
  /** No validity date recorded — nothing to be late for. */
  | "none";

/**
 * Expiring and expired are counted separately, and that distinction is the
 * whole point of the tile.
 *
 * "Expiring in 14 days" is a list of calls to make this week. "Expired" is a
 * list of quotes that have to be re-priced before they can be sent at all.
 * Rolled into one number they cancel each other out: a tile reading 9 tells a
 * manager to chase, when six of them are already past saving.
 *
 * A sent quote is neither. Its validity date is a term of an offer that has
 * left the building.
 */
export function classifyExpiry(
  validUntil: Date | string | null | undefined,
  asOf: Date | string,
  status: string | null | undefined,
): ExpiryState {
  if (status === "sent") return "sent";
  // Whole days, both sides. "Valid until the 10th" is valid all day on the
  // 10th — comparing the date against the current instant would call it
  // expired from one minute past midnight, which is a day of pipeline
  // written off every time somebody opens the page in the afternoon.
  const days = daysBetween(startOfUtcDay(asOf), validUntil);
  if (days == null) return "none";
  if (days < 0) return "expired";
  return days <= EXPIRY_HORIZON_DAYS ? "expiring" : "ok";
}

// ---------------------------------------------------------------------------
// Outcome — what the customer did
// ---------------------------------------------------------------------------

/**
 * Three answers, and the absence of one.
 *
 * `null` (not in this union) means nobody has recorded anything yet. It is
 * NOT `"no_decision"`: that is a real answer meaning somebody checked and
 * the customer went quiet, which is the most common thing that happens to a
 * quote. Conflating the two would make "how many are we still waiting on"
 * unanswerable, and that number is the one that keeps the rest honest.
 */
export type QuoteOutcome = "won" | "lost" | "no_decision";

export const OUTCOME_ORDER: QuoteOutcome[] = ["won", "lost", "no_decision"];

export const OUTCOME_LABEL: Record<QuoteOutcome, string> = {
  won: "Won",
  lost: "Lost",
  no_decision: "No decision",
};

/** How an outcome reads in a sentence: "marked won", "marked no decision". */
export const OUTCOME_VERB: Record<QuoteOutcome, string> = {
  won: "won",
  lost: "lost",
  no_decision: "gone quiet",
};

/**
 * The five reasons we are reasonably confident about, plus a bucket.
 *
 * Offered as buttons in the Lost dialog and used to group the loss-reason
 * chart. The list is deliberately short and deliberately provisional — the
 * proposal to Todd says so in as many words: a long list written by us is a
 * guess at somebody else's vocabulary, and people pick the nearest option
 * rather than typing the truth. Read what accumulates in "Other" over a
 * quarter and promote whatever keeps appearing.
 *
 * `other` is never offered as a button. It is where free text lands.
 */
export const LOSS_REASONS = [
  { id: "price", label: "Price" },
  { id: "timing", label: "Timing" },
  { id: "competitor", label: "Lost to a competitor" },
  { id: "cancelled", label: "Project cancelled" },
  { id: "no_response", label: "No response" },
] as const;

export type LossReasonId = (typeof LOSS_REASONS)[number]["id"] | "other";

export const OTHER_LOSS_REASON = "other" as const;

export const LOSS_REASON_LABEL: Record<string, string> = {
  ...Object.fromEntries(LOSS_REASONS.map((r) => [r.id, r.label])),
  other: "Other / free text",
};

/**
 * The separator between a chosen reason and whatever was typed alongside it.
 *
 * `outcome_reason` is one free-text column, so the chosen label has to be
 * recoverable from the text or the chart cannot group anything. The
 * convention is `"<Label>"` or `"<Label> — <note>"`, written by the dialog
 * and read back by `normaliseLossReason`. Stated in one place, and tested,
 * because a convention nobody can find is a convention that rots.
 */
export const LOSS_REASON_SEPARATOR = " — ";

/** Build the stored string from the dialog's two inputs. */
export function composeLossReason(
  reasonId: string | null,
  note: string,
): string | null {
  const trimmed = note.trim();
  const known = LOSS_REASONS.find((r) => r.id === reasonId);
  if (!known) return trimmed || null;
  return trimmed
    ? `${known.label}${LOSS_REASON_SEPARATOR}${trimmed}`
    : known.label;
}

/**
 * Which bucket a stored reason belongs in.
 *
 * Matches the leading segment against the known labels, case- and
 * whitespace-insensitively, so "price" typed by hand groups with the button.
 * Everything else is `"other"` — and the raw text is kept by the caller, so
 * "Other" is a pile to read rather than a pile to ignore.
 */
export function normaliseLossReason(
  reason: string | null | undefined,
): LossReasonId {
  if (!reason) return OTHER_LOSS_REASON;
  const head = reason.split(LOSS_REASON_SEPARATOR)[0].trim().toLowerCase();
  if (!head) return OTHER_LOSS_REASON;
  const match = LOSS_REASONS.find((r) => r.label.toLowerCase() === head);
  return match ? match.id : OTHER_LOSS_REASON;
}

/**
 * Won ÷ (won + lost), or **null** when nothing has been decided.
 *
 * Null and not 0. A workspace that has decided nothing has not lost
 * everything, and "0%" on a tile is a statement about performance that the
 * data does not support — it is the difference between "we win none of them"
 * and "nobody has told us yet". Every caller has to handle the null, which
 * is the point.
 *
 * `no_decision` is excluded from both halves. A customer who went quiet did
 * not choose a competitor, and folding those into losses would make the rate
 * a measure of how diligently outcomes get recorded.
 */
export function winRate(won: number, lost: number): number | null {
  const decided = won + lost;
  if (decided <= 0) return null;
  return won / decided;
}

/** "62%" — or "—" when nothing has been decided. */
export function formatRate(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return "—";
  return `${Math.round(rate * 100)}%`;
}

/**
 * How long a sent quote may sit with no outcome before the page nags.
 *
 * Thirty days because that is roughly when an estimator stops remembering
 * what happened, and every figure built on outcomes is only as good as the
 * habit of recording them. Without the nudge the data rots quietly and the
 * win rate above it becomes a confident lie computed over whichever third of
 * quotes somebody got round to marking.
 */
export const UNDECIDED_STALE_DAYS = 30;

/** A sent quote, no outcome, and long enough ago to have been forgotten. */
export function isStaleUndecided(
  sentAt: Date | string | null | undefined,
  outcome: string | null | undefined,
  asOf: Date | string,
): boolean {
  if (!sentAt || outcome) return false;
  const days = daysSince(sentAt, asOf);
  return days != null && days > UNDECIDED_STALE_DAYS;
}

// ---------------------------------------------------------------------------
// Project status — fixed order, categorical colour
// ---------------------------------------------------------------------------

export type ProjectStatus =
  | "new"
  | "draft"
  | "flagged"
  | "in_progress"
  | "sent";

/**
 * The workflow, in the order work moves through it.
 *
 * Fixed, and NOT sorted by value: a bar chart whose bars reorder when the
 * data changes cannot be compared against the same chart last week, and a
 * manager looking at this twice a week is doing exactly that comparison.
 */
export const PROJECT_STATUS_ORDER: ProjectStatus[] = [
  "new",
  "draft",
  "flagged",
  "in_progress",
  "sent",
];

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  new: "New",
  draft: "Draft",
  flagged: "Awaiting approval",
  in_progress: "In progress",
  sent: "Sent",
};

/** Everything that is not `sent` is still on somebody's desk. */
export function isOpenStatus(status: string): boolean {
  return status !== "sent";
}

export type AuditSource = "manual" | "form" | "lumen" | "system";

/** Fixed, so a week with no Lumen activity still leaves Lumen's slot empty. */
export const AUDIT_SOURCE_ORDER: AuditSource[] = [
  "form",
  "manual",
  "lumen",
  "system",
];

export const AUDIT_SOURCE_LABEL: Record<AuditSource, string> = {
  form: "Costing form",
  manual: "Quote edit",
  lumen: "Lumen",
  system: "Automatic",
};

/**
 * A CSS variable from the categorical ramp, chosen by the entity's own
 * identity rather than by where it happens to sit in the data.
 *
 * This is the rule the whole page depends on: filter an estimator out and
 * everybody else keeps their colour, because the colour was never a function
 * of rank. Anything not in the fixed order (a user's own estimator name)
 * hashes to a stable slot, so it is the same colour on every load and on
 * every chart.
 */
const CATEGORICAL_SLOTS = 6;

export function categoricalVar(index: number): string {
  return `var(--cat-${(((index % CATEGORICAL_SLOTS) + CATEGORICAL_SLOTS) % CATEGORICAL_SLOTS) + 1})`;
}

/** Stable, order-independent slot for a free-text identity. */
export function categoricalVarFor(id: string, fixedOrder?: string[]): string {
  if (fixedOrder) {
    const at = fixedOrder.indexOf(id);
    if (at >= 0) return categoricalVar(at);
  }
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return categoricalVar(hash);
}

// ---------------------------------------------------------------------------
// Rolling up projects
// ---------------------------------------------------------------------------

/**
 * One project, flattened to the handful of facts every section needs.
 *
 * Money is the STORED quote total. `recomputeTotals` refreshes it on every
 * sheet write, so it is current — and it is the only way to add up a hundred
 * quotes without re-pricing all hundred, which is what the dashboard does and
 * what this page deliberately does not.
 */
export type ManagerProjectRow = {
  projectId: number;
  quoteId: number | null;
  referenceCode: string;
  name: string;
  status: ProjectStatus;
  grandTotal: number;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  validUntil: string | null;
  /** What the customer did. Null means nobody has recorded anything. */
  outcome: QuoteOutcome | null;
  outcomeReason: string | null;
  decidedAt: string | null;
  estimatorKey: string;
  estimatorDisplayName: string | null;
  /** Latest `quoteAuditLog.createdAt` for this project's quote. */
  lastActivityAt: string | null;
};

export type StatusRollup = {
  status: ProjectStatus;
  label: string;
  count: number;
  value: number;
};

export type StatusRollupResult = {
  byStatus: StatusRollup[];
  totalCount: number;
  totalValue: number;
};

/**
 * Count and value per status, plus the overall totals — from one pass, so the
 * two can never disagree.
 *
 * `managerReport.test.ts` asserts the rows sum to the total. That test looks
 * trivial and is not: the obvious implementation computes the total from a
 * separate query with its own `where`, and the day somebody adds a status to
 * the enum without adding it to `PROJECT_STATUS_ORDER`, the chart quietly
 * stops adding up to the tile above it.
 */
export function rollUpByStatus(rows: ManagerProjectRow[]): StatusRollupResult {
  const counts = new Map<ProjectStatus, { count: number; value: number }>();
  for (const status of PROJECT_STATUS_ORDER) {
    counts.set(status, { count: 0, value: 0 });
  }
  let totalCount = 0;
  let totalValue = 0;
  for (const row of rows) {
    // An unknown status must still be counted somewhere, or the page would
    // silently under-report. It lands in its own bucket below.
    const bucket = counts.get(row.status) ?? { count: 0, value: 0 };
    bucket.count += 1;
    bucket.value += row.grandTotal;
    counts.set(row.status, bucket);
    totalCount += 1;
    totalValue += row.grandTotal;
  }
  const byStatus: StatusRollup[] = [...counts.entries()]
    .sort((a, b) => {
      const ai = PROJECT_STATUS_ORDER.indexOf(a[0]);
      const bi = PROJECT_STATUS_ORDER.indexOf(b[0]);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    })
    .map(([status, v]) => ({
      status,
      label: PROJECT_STATUS_LABEL[status] ?? status,
      count: v.count,
      value: roundMoney(v.value),
    }));
  return {
    byStatus,
    totalCount,
    totalValue: roundMoney(totalValue),
  };
}

export type EstimatorRow = {
  key: string;
  displayName: string;
  /**
   * Set only when another row shares this row's display name.
   *
   * Two people really can be called Mike, and `estimatorKey` keeps them
   * apart on their email — which is correct and, on screen, produced two
   * rows both reading "Mike" with no way to tell which was which. The key
   * is what distinguishes them, so where it is needed it is shown, and
   * where it is not it stays out of the way.
   *
   * It also catches the subtler case: one person whose quotes sometimes
   * carry their email and sometimes only their name is TWO keys and two
   * rows. That is a data problem worth seeing, not one to paper over by
   * merging on the display name.
   */
  keyHint: string | null;
  /** Length > 1 drives the "N spellings merged" note. */
  spellings: string[];
  openProjects: number;
  openValue: number;
  flagged: number;
  sentInRange: number;
  sentValue: number;
  /**
   * Outcomes across this estimator's projects **in the table's population**
   * — projects created in the selected range — not "decided in range".
   *
   * Deliberately the same population as every other column in this table.
   * A row whose seven columns describe one set of projects and whose next
   * three describe a different one is a row nobody can add up, and the
   * whole point of this table is that it adds up. The Win rate tile uses
   * "decided in range" because a rate is about decisions; a per-person
   * scoreboard is about the person's work. Both say which, on screen.
   */
  won: number;
  lost: number;
  /** Sent, and nobody has recorded what happened. */
  undecided: number;
  /** Σ grandTotal of the projects marked won. */
  wonValue: number;
  /** Days since the least-recently-touched open project was last updated. */
  oldestUntouchedDays: number | null;
  lastActivityAt: string | null;
};

/**
 * One row per estimator key, default-sorted by open value.
 *
 * Folded here rather than grouped in SQL because the key is a coalesce over
 * three free-text columns with a literal fallback, and expressing that twice
 * — once as a function and once as an expression — is how the table and the
 * tile above it start disagreeing about who owns what. The input is one
 * compact row per project with no line items and no pricing, so this costs a
 * pass over tens of rows, not a re-price of every quote.
 */
export function buildEstimatorRows(
  rows: ManagerProjectRow[],
  asOf: Date | string,
): EstimatorRow[] {
  const naming = resolveEstimatorNames(
    rows.map((r) => ({ key: r.estimatorKey, name: r.estimatorDisplayName })),
  );

  const acc = new Map<string, EstimatorRow>();
  for (const row of rows) {
    const existing = acc.get(row.estimatorKey);
    const named = naming.get(row.estimatorKey);
    const current: EstimatorRow = existing ?? {
      key: row.estimatorKey,
      displayName:
        named?.displayName ??
        (row.estimatorKey === UNASSIGNED_KEY
          ? UNASSIGNED_LABEL
          : row.estimatorKey),
      spellings: named?.spellings ?? [],
      keyHint: null,
      openProjects: 0,
      openValue: 0,
      flagged: 0,
      sentInRange: 0,
      sentValue: 0,
      won: 0,
      lost: 0,
      undecided: 0,
      wonValue: 0,
      oldestUntouchedDays: null,
      lastActivityAt: null,
    };

    if (isOpenStatus(row.status)) {
      current.openProjects += 1;
      current.openValue += row.grandTotal;
      const idle = daysSince(row.updatedAt, asOf);
      if (
        idle != null &&
        (current.oldestUntouchedDays == null ||
          idle > current.oldestUntouchedDays)
      ) {
        current.oldestUntouchedDays = idle;
      }
    }
    if (row.status === "flagged") current.flagged += 1;
    if (row.sentAt) {
      current.sentInRange += 1;
      current.sentValue += row.grandTotal;
      // Only a SENT quote can be undecided. An unsent draft is not waiting
      // on a customer, it is waiting on us, and counting it here would make
      // the column a measure of how much work is in progress.
      if (!row.outcome) current.undecided += 1;
    }
    if (row.outcome === "won") {
      current.won += 1;
      current.wonValue += row.grandTotal;
    } else if (row.outcome === "lost") {
      current.lost += 1;
    }
    if (
      row.lastActivityAt &&
      (current.lastActivityAt == null ||
        row.lastActivityAt > current.lastActivityAt)
    ) {
      current.lastActivityAt = row.lastActivityAt;
    }

    acc.set(row.estimatorKey, current);
  }

  // Which display names are carried by more than one key — see `keyHint`.
  const nameCounts = new Map<string, number>();
  for (const row of acc.values()) {
    nameCounts.set(row.displayName, (nameCounts.get(row.displayName) ?? 0) + 1);
  }

  return [...acc.values()]
    .map((row) => ({
      ...row,
      keyHint:
        (nameCounts.get(row.displayName) ?? 0) > 1 && row.key !== UNASSIGNED_KEY
          ? row.key
          : null,
      openValue: roundMoney(row.openValue),
      sentValue: roundMoney(row.sentValue),
      wonValue: roundMoney(row.wonValue),
    }))
    .sort(
      (a, b) =>
        b.openValue - a.openValue ||
        b.openProjects - a.openProjects ||
        a.displayName.localeCompare(b.displayName),
    );
}

// ---------------------------------------------------------------------------
// Quality — the one rule the count must obey
// ---------------------------------------------------------------------------

/**
 * Does this quote belong in the "missing wattage" count?
 *
 * The count means one thing and one thing only: the quote has at least one
 * fixture line with no before/after wattage, so its incentive is priced at
 * zero on that line. Nothing else — not the job model, not a zero material
 * cost, not an absent incentive rate — may put a quote in it.
 *
 * That constraint is the reason this is a named function rather than a `> 0`
 * written at the call site. A labor-only quote already earns no watt-based
 * incentive (`computeQuote` zeroes it), which makes it tempting to sweep
 * labor-only jobs in here as "incentive priced at zero" — and then the count
 * means two different things and the manager chasing it finds nothing wrong
 * with half the list. `managerReport.test.ts` pins it.
 */
export function countsWattageGap(
  summary: Pick<
    {
      linesMissingWattage: number;
      fixtureLineCount: number;
      model: "turnkey" | "labor";
    },
    "linesMissingWattage" | "fixtureLineCount" | "model"
  >,
): boolean {
  return summary.linesMissingWattage > 0;
}

/**
 * Is this quote written below the markup its project asks for?
 *
 * `markupPct` is a markup on cost and so is `marginTargetPct`, despite the
 * column's name — see the note on that column in the schema. Comparing them
 * is therefore like for like. A quote with no target, or no material to mark
 * up, is not below anything.
 */
export function belowMarkupTarget(
  markupPct: number | null | undefined,
  targetPct: string | number | null | undefined,
): boolean {
  if (markupPct == null || !Number.isFinite(markupPct)) return false;
  if (targetPct == null || targetPct === "") return false;
  const target = Number(targetPct);
  if (!Number.isFinite(target) || target <= 0) return false;
  return markupPct < target;
}

// ---------------------------------------------------------------------------
// Weeks and months
// ---------------------------------------------------------------------------

/** The Monday of the week a date falls in, as `YYYY-MM-DD` (UTC). */
export function weekStart(value: Date | string): string {
  const date = toDate(value) ?? new Date(0);
  const utc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  // getUTCDay: 0 = Sunday. Weeks start Monday, because a change-set count
  // split across a weekend reads as two quiet weeks rather than one.
  const shift = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - shift);
  return utc.toISOString().slice(0, 10);
}

/** `YYYY-MM` for a date. */
export function monthKey(value: Date | string): string {
  const date = toDate(value);
  return date ? date.toISOString().slice(0, 7) : "";
}

/** "Mar 2026" from a `YYYY-MM` key. */
export function monthLabel(key: string): string {
  const date = toDate(`${key}-01`);
  if (!date) return key;
  return date.toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Every week between two dates, so a quiet week is a gap in the bar chart
 * rather than a week that silently never happened.
 */
export function weeksBetween(from: Date | string, to: Date | string): string[] {
  const start = toDate(weekStart(from));
  const end = toDate(to);
  if (!start || !end) return [];
  const out: string[] = [];
  const cursor = new Date(start);
  // 260 weeks is five years. A range longer than that is a mis-typed filter,
  // and rendering 4,000 bars helps nobody.
  while (cursor.getTime() <= end.getTime() && out.length < 260) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return out;
}

// ---------------------------------------------------------------------------
// First-run
// ---------------------------------------------------------------------------

/**
 * Below this many projects in range, the time-series sections are suppressed.
 *
 * A workspace with three projects drawing a median-days-to-sent line produces
 * one point on an axis of nothing, which reads as a broken chart rather than
 * as a young workspace. The tables still render — three rows of real data are
 * useful — and the page says why the charts are not there.
 */
export const MIN_PROJECTS_FOR_TRENDS = 5;

export function showsTrends(projectsInRange: number): boolean {
  return projectsInRange >= MIN_PROJECTS_FOR_TRENDS;
}

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/**
 * Whether the Manager View may be opened.
 *
 * One workspace switch, `pricing_settings.manager_view_enabled`, and nothing
 * else — because this build has no roles, so "admin only" is not a decision
 * anyone here can express. Off means off for every member of the workspace,
 * including whoever turned it off, until it is turned back on in Settings.
 *
 * Pure on purpose: the caller supplies the settings row, so the same function
 * answers for the sidebar, the route guard and the server. All three must ask
 * it — a hidden link is not access control, and anyone who has ever been on
 * the page still has the URL.
 *
 * WHEN ROLES COME BACK: they belong here, beside the workspace switch, as
 * `canSeeManagerView(settings, viewer)` — so there is still exactly one
 * function to change and every enforcement point inherits it at once.
 */
export function canSeeManagerView(
  settings: { managerViewEnabled?: boolean | null } | null | undefined,
): boolean {
  // Absent settings (first load, a failed fetch) must not flash the link on
  // and then off. Default to hidden until the workspace has answered.
  return settings?.managerViewEnabled === true;
}

// ---------------------------------------------------------------------------
// The payload
// ---------------------------------------------------------------------------

export type ManagerTile = {
  count: number;
  value: number;
};

export type QualityFindingId =
  | "missing-wattage"
  | "below-markup"
  | "duplicate-material"
  | "credit-as-charge"
  | "sheet-adjustment"
  | "reconciled";

export type QualityFinding = {
  id: QualityFindingId;
  label: string;
  /** What the number counts, in one sentence. Every section states this. */
  description: string;
  count: number;
  /** Value at stake — the stored grand total of the quotes involved. */
  value: number;
  tone: "warning" | "serious" | "critical" | "good";
  /** The projects to hand the list, so the drill-through count matches. */
  projectIds: number[];
};

/**
 * What each check is called and what it counts, declared once.
 *
 * The server builds the findings, the section renders them and the projects
 * list names the one it was sent by — three places that would otherwise each
 * carry their own wording, and drift the first time one was reworded. Order
 * is severity, so the two that are almost always real money come first.
 */
export const QUALITY_FINDINGS: {
  id: QualityFindingId;
  label: string;
  description: string;
  tone: QualityFinding["tone"];
}[] = [
  {
    id: "credit-as-charge",
    label: "Credit charged as a cost",
    description:
      "Quotes carrying a job-wide line named like a rebate, incentive or credit that is ADDING to the customer's total.",
    tone: "critical",
  },
  {
    id: "duplicate-material",
    label: "Material possibly billed twice",
    description:
      "Quotes with a job-wide charge that restates material already priced per fixture in the costing grid.",
    tone: "critical",
  },
  {
    id: "missing-wattage",
    label: "Missing wattage",
    description:
      "Quotes with at least one fixture line that has no before/after wattage. Those lines price the incentive at zero.",
    tone: "serious",
  },
  {
    id: "below-markup",
    label: "Below markup target",
    description:
      "Quotes whose realised material markup is under the target set on the project.",
    tone: "warning",
  },
  {
    id: "sheet-adjustment",
    label: "Priced by a sheet formula",
    description:
      "Quotes with a line priced by a rewritten formula on the costing sheet rather than the standard calculation.",
    tone: "warning",
  },
  {
    id: "reconciled",
    label: "Sheet rebuilt from the quote",
    description:
      "Projects whose costing sheet was reconciled to match a quote that had been edited directly.",
    tone: "warning",
  },
];

/**
 * What the projects list calls the thing it was sent by.
 *
 * Every quality finding, plus the tiles that also drill through. One map,
 * because the banner on `/` reads from it and its wording has to match the
 * card that was clicked — a banner reading "no-outcome" after clicking a
 * tile headed "No outcome recorded" is the kind of seam that makes somebody
 * doubt the filter did what they asked.
 */
export const QUALITY_FINDING_LABEL: Record<string, string> = {
  ...Object.fromEntries(QUALITY_FINDINGS.map((f) => [f.id, f.label])),
  "no-outcome": "Sent with no outcome recorded",
};

export type ManagerReport = {
  /** When the server built this, for the "as of" line. */
  generatedAt: string;
  range: { from: string; to: string };
  filters: { estimator: string | null; status: ProjectStatus | null };
  projectsInRange: number;
  showTrends: boolean;

  tiles: {
    openPipeline: ManagerTile;
    sentInRange: ManagerTile;
    /** Σ grandTotal of quotes marked won, decided inside the range. */
    wonValue: ManagerTile;
    winRate: {
      /** won ÷ (won + lost). **Null when nothing has been decided.** */
      rate: number | null;
      won: number;
      lost: number;
      /** Recorded as "the customer went quiet" — excluded from the rate. */
      noDecision: number;
      /** won + lost, the denominator. */
      decided: number;
      /** Sent, with nothing recorded at all. Not part of the rate. */
      awaitingDecision: number;
    };
    awaitingApproval: { count: number; oldestDays: number | null };
    expiring: {
      count: number;
      value: number;
      expiredCount: number;
      expiredValue: number;
    };
    /**
     * Sent more than `UNDECIDED_STALE_DAYS` ago with no outcome recorded.
     *
     * The nag that keeps every other outcome figure honest — see
     * `isStaleUndecided`. Carries the project ids so the tile can hand the
     * projects list exactly the rows it counted.
     */
    staleUndecided: {
      count: number;
      value: number;
      oldestDays: number | null;
      projectIds: number[];
    };
  };

  estimators: EstimatorRow[];

  pipeline: StatusRollupResult;

  flow: {
    daysToSentByMonth: {
      month: string;
      label: string;
      medianDays: number;
      sample: number;
    }[];
    /**
     * Median days from `sentAt` to `decidedAt`, over quotes decided in
     * range — how long a customer sits on a price.
     *
     * A single number, so it is a card rather than a second line on the
     * created-to-sent chart. Not laziness: that chart buckets by the month
     * a quote was SENT, and a decision belongs to the month it arrived, so
     * two lines on one axis would be two different bucketings drawn as if
     * they were comparable.
     */
    sentToDecision: {
      medianDays: number | null;
      sample: number;
    };
    approvals: {
      medianTurnaroundDays: number | null;
      resolvedSample: number;
      pending: number;
      oldestPendingDays: number | null;
    };
    staleDrafts: {
      count: number;
      medianAgeDays: number | null;
      oldestAgeDays: number | null;
    };
  };

  quality: QualityFinding[];
  /** How many projects the quality pass actually read. */
  qualityScanned: number;

  /**
   * Why we lose, biggest first — over quotes marked lost in range.
   *
   * The question the outcome field exists to answer, so it is ordered by
   * count rather than by the declared vocabulary: the top bar is the thing
   * to go and fix. `sample` verbatim strings are carried for the "Other"
   * bucket, because a pile of free text nobody can read is a pile nobody
   * reads — and reading it is how the list gets better.
   */
  lossReasons: LossReasonRow[];

  /** One row per week in range, every source present even at zero. */
  activity: ActivityWeek[];
};

export type LossReasonRow = {
  id: LossReasonId;
  label: string;
  count: number;
  /** Σ grandTotal of the quotes lost for this reason. */
  value: number;
  /** Up to a handful of the actual strings, for the "Other" bucket. */
  sample: string[];
};

/**
 * Group lost quotes by reason, biggest first.
 *
 * Pure, so the grouping convention (`"<Label> — <note>"`) is tested rather
 * than trusted. "Other" always sorts last however big it is: it is not a
 * reason, it is the absence of one, and putting it at the top because it is
 * common would bury the reasons somebody can act on.
 */
export function buildLossReasons(
  lost: { reason: string | null; value: number }[],
): LossReasonRow[] {
  const acc = new Map<LossReasonId, LossReasonRow>();
  for (const row of lost) {
    const id = normaliseLossReason(row.reason);
    const existing = acc.get(id) ?? {
      id,
      label: LOSS_REASON_LABEL[id] ?? id,
      count: 0,
      value: 0,
      sample: [],
    };
    existing.count += 1;
    existing.value += row.value;
    const text = row.reason?.trim();
    if (id === OTHER_LOSS_REASON && text && existing.sample.length < 5) {
      existing.sample.push(text);
    }
    acc.set(id, existing);
  }
  return [...acc.values()]
    .map((r) => ({ ...r, value: roundMoney(r.value) }))
    .sort((a, b) => {
      const aOther = a.id === OTHER_LOSS_REASON ? 1 : 0;
      const bOther = b.id === OTHER_LOSS_REASON ? 1 : 0;
      if (aOther !== bOther) return aOther - bOther;
      return b.count - a.count || b.value - a.value;
    });
}

export type ActivityWeek = {
  weekStart: string;
  /** "16 Mar" — the axis label. */
  label: string;
  total: number;
} & Record<AuditSource, number>;

/**
 * Fill in the quiet weeks.
 *
 * A histogram built only from weeks that have rows draws a continuous run of
 * activity across a fortnight when nobody touched anything, because the empty
 * week simply is not there to leave a gap. Every week between the range ends
 * gets a row, and every source gets a zero.
 */
export function buildActivityWeeks(
  counts: { weekStart: string; source: string; changeSets: number }[],
  from: Date | string,
  to: Date | string,
): ActivityWeek[] {
  const bySource = new Map<string, Map<string, number>>();
  for (const row of counts) {
    const week = bySource.get(row.weekStart) ?? new Map<string, number>();
    week.set(row.source, (week.get(row.source) ?? 0) + row.changeSets);
    bySource.set(row.weekStart, week);
  }
  return weeksBetween(from, to).map((week) => {
    const found = bySource.get(week);
    const row = {
      weekStart: week,
      label: weekLabel(week),
      total: 0,
    } as ActivityWeek;
    for (const source of AUDIT_SOURCE_ORDER) {
      const n = found?.get(source) ?? 0;
      row[source] = n;
      row.total += n;
    }
    return row;
  });
}

/** "16 Mar" — short, because a week axis holds a lot of them. */
export function weekLabel(week: string): string {
  const date = toDate(week);
  if (!date) return week;
  return date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
