/**
 * src/lib/outlierChecks.ts
 *
 * "Material $10.00 — every other 2x4 T8 retrofit in the business is between
 * $120 and $165. Check this figure."
 *
 * ---------------------------------------------------------------------------
 * Computed in code, not asked of a model
 * ---------------------------------------------------------------------------
 *
 * Lumen presents these; it does not find them. A warning about somebody's
 * pricing has to be right every time, identical every time it runs, and able
 * to show its working — none of which a model can promise. So the detection
 * is deterministic and pure, and the chat's part is to put the finding into
 * the estimator's language and offer to apply it through the ordinary staged
 * -change path.
 *
 * ---------------------------------------------------------------------------
 * The thing that decides whether this feature survives
 * ---------------------------------------------------------------------------
 *
 * Crying wolf. A warning that turns out to be wrong teaches people to ignore
 * the next one, and the next one is the real one. Every rule below is biased
 * hard towards silence:
 *
 *  - nothing is said below `MIN_OBSERVATIONS` comparable lines from
 *    `MIN_PROJECTS` separate jobs;
 *  - the band is deliberately generous, so ordinary price movement never
 *    trips it;
 *  - an empty cell is never flagged — that is the existing missing-data
 *    check, with its own wording;
 *  - a dismissal is remembered against the value that was dismissed.
 *
 * Pure and dependency-light, so every rule is testable without a database or
 * a browser.
 */

import type { FieldStats, FixtureSuggestion } from "@/lib/fixtureLibrary";
import { normalizeFixtureName } from "@/lib/fixtureLibrary";
import type { DraftGridRow } from "@/services/db/draftService";

// ---------------------------------------------------------------------------
// Thresholds, all in one place so the feature can be tuned without a hunt
// ---------------------------------------------------------------------------

/** Comparable lines required before history may be used to flag anything. */
export const MIN_OBSERVATIONS = 3;

/** …from at least this many distinct jobs. One project is an anecdote. */
export const MIN_PROJECTS = 2;

/**
 * How many MADs from the median before a value is "out of band".
 *
 * Six is a lot — for a normal distribution the MAD is about ⅔ of a standard
 * deviation, so this is roughly four of those. That is the point: the error
 * being caught is a factor of ten, not a tight-but-unusual price, and a band
 * that catches a 20% variation would flag half the sheet on a real workspace.
 */
export const BAND_MADS = 6;

/**
 * The floor on the band's width, as a fraction of the median.
 *
 * A fixture quoted at exactly the same price every time has a MAD of zero,
 * and without this ANY difference at all would be out of band — including
 * the perfectly ordinary case of a supplier putting its prices up 5%.
 */
export const BAND_MIN_FRACTION = 0.35;

/** How close a value must be to median ÷ 10 (etc.) to be called a slip. */
export const SLIP_TOLERANCE = 0.12;

/** Fields these checks apply to, in the order a sheet reads. */
export const CHECKED_FIELDS = [
  "materialCost",
  "laborMinutes",
  "unitPrice",
] as const;

export type CheckedField = (typeof CHECKED_FIELDS)[number];

export const FIELD_LABEL: Record<CheckedField, string> = {
  materialCost: "Material cost",
  laborMinutes: "Labour minutes",
  unitPrice: "Unit price",
};

/** Whether a field is money, which decides how every number in it reads. */
const IS_MONEY: Record<CheckedField, boolean> = {
  materialCost: true,
  laborMinutes: false,
  unitPrice: true,
};

// ---------------------------------------------------------------------------
// What a finding is
// ---------------------------------------------------------------------------

export type OutlierKind =
  | "out-of-band"
  | "decimal-slip"
  | "line-total"
  | "within-sheet"
  | "impossible-wattage";

export type OutlierFinding = {
  /** Stable across recomputations, so a dismissal can name it. */
  id: string;
  kind: OutlierKind;
  rowId: string;
  field: CheckedField | "wattsAfter";
  /** What the cell says now. */
  entered: number;
  /** What the evidence suggests instead, when there is one to offer. */
  suggested: number | null;
  /** One line, in the estimator's language, with the numbers in it. */
  message: string;
  /**
   * Roughly how much money the sheet is wrong by if the finding is right.
   * Used only to order findings — the biggest mistake first.
   */
  moneyAtStake: number;
  /** The project to open to check the claim. */
  evidenceProjectId: number | null;
  evidenceProjectName: string | null;
};

// ---------------------------------------------------------------------------
// Dismissals
// ---------------------------------------------------------------------------

/**
 * A dismissal is remembered against the VALUE that was dismissed.
 *
 * "I know, that really is $10" has to stick, or the warning is nagging. But
 * it must stick to that answer and not to the cell: change the figure again
 * and the question is a new one. Encoding the value into the key is what
 * gets both, with no extra bookkeeping and nothing to clean up.
 */
export function dismissalKey(
  field: OutlierFinding["field"],
  value: number,
): string {
  return `${field}:${value}`;
}

export function isDismissed(row: DraftGridRow, f: OutlierFinding): boolean {
  return (row.dismissedChecks ?? []).includes(dismissalKey(f.field, f.entered));
}

// ---------------------------------------------------------------------------
// The band
// ---------------------------------------------------------------------------

/** The range a value is expected to fall in, or null when we must stay quiet. */
export function bandFor(stats: FieldStats | undefined): {
  low: number;
  high: number;
} | null {
  if (!stats) return null;
  if (stats.count < MIN_OBSERVATIONS) return null;
  if (stats.projectCount < MIN_PROJECTS) return null;
  if (!(stats.median > 0)) return null;

  const spread = Math.max(
    stats.mad * BAND_MADS,
    stats.median * BAND_MIN_FRACTION,
  );
  return {
    low: Math.max(0, stats.median - spread),
    high: stats.median + spread,
  };
}

// ---------------------------------------------------------------------------
// Formatting the evidence
// ---------------------------------------------------------------------------

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const USD0 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

function show(field: CheckedField, value: number): string {
  if (!IS_MONEY[field]) {
    return `${Math.round(value * 10) / 10} min`;
  }
  return USD.format(value);
}

function showRounded(field: CheckedField, value: number): string {
  if (!IS_MONEY[field]) return `${Math.round(value)} min`;
  return USD0.format(value);
}

function jobs(stats: FieldStats): string {
  return `${stats.projectCount} project${stats.projectCount === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

export type SheetRowValues = {
  row: DraftGridRow;
  qty: number;
  /** The value in each checked field, or null where the cell is empty. */
  values: Partial<Record<CheckedField, number | null>>;
};

export type HistoryLookup = (row: DraftGridRow) => FixtureSuggestion | null;

/**
 * Every finding on one sheet, strongest first.
 *
 * `history` is a lookup rather than a list so the caller owns the matching —
 * it must be the SAME normalised key the suggestion engine matches on, or
 * like is not being compared with like.
 */
export function findOutliers(
  rows: SheetRowValues[],
  history: HistoryLookup,
): OutlierFinding[] {
  const out: OutlierFinding[] = [];

  for (const entry of rows) {
    out.push(...impossibleWattage(entry));

    const suggestion = history(entry.row);
    const stats = suggestion?.stats;
    if (!stats) continue;

    for (const field of CHECKED_FIELDS) {
      const entered = entry.values[field];
      // An empty cell is the missing-data check's business, not this one.
      if (entered == null || !Number.isFinite(entered) || entered === 0) {
        continue;
      }
      const fieldStats = stats[field];
      const band = bandFor(fieldStats);
      if (!band || !fieldStats) continue;
      if (entered >= band.low && entered <= band.high) continue;

      out.push(
        describe(entry, field, entered, fieldStats, band, suggestion ?? null),
      );
    }
  }

  out.push(...withinSheet(rows));

  // Biggest mistake first — twenty warnings is the same as none, so what
  // gets shown has to be what matters.
  return out.sort((a, b) => b.moneyAtStake - a.moneyAtStake);
}

/**
 * The most specific true thing that can be said about one out-of-band value.
 *
 * Order matters: "this looks like $150.00 entered as $15.00" is believable
 * in a way that "this is outside the usual range" is not, and naming the
 * mistake somebody actually made is what makes them look.
 */
function describe(
  entry: SheetRowValues,
  field: CheckedField,
  entered: number,
  stats: FieldStats,
  band: { low: number; high: number },
  suggestion: FixtureSuggestion | null,
): OutlierFinding {
  const { row, qty } = entry;
  const label = FIELD_LABEL[field];
  const evidence = firstEvidence(suggestion);
  const base: Omit<OutlierFinding, "kind" | "message"> = {
    id: `outlier:${row.id}:${field}`,
    rowId: row.id,
    field,
    entered,
    suggested: stats.median,
    moneyAtStake: moneyAtStake(field, entered, stats.median, qty),
    evidenceProjectId: evidence.projectId,
    evidenceProjectName: evidence.projectName,
  };
  const range = `${showRounded(field, band.low)}–${showRounded(field, band.high)}`;
  const context = `median ${show(field, stats.median)}, ${jobs(stats)}`;

  // 1. The line total typed into a per-fixture cell. The most expensive
  //    version of this mistake, and the hardest to see: the number looks
  //    entirely plausible on its own.
  if (qty > 1 && near(entered, stats.median * qty, SLIP_TOLERANCE)) {
    return {
      ...base,
      kind: "line-total",
      message: `${label} ${show(field, entered)} is almost exactly ${show(field, stats.median)} × ${qty} — you may have entered the line total rather than the price per fixture. Past jobs put this at ${show(field, stats.median)} each (${jobs(stats)}).`,
    };
  }

  // 2. A decimal point in the wrong place.
  for (const factor of [100, 10]) {
    if (near(entered, stats.median / factor, SLIP_TOLERANCE)) {
      return {
        ...base,
        kind: "decimal-slip",
        message: `${label} ${show(field, entered)} looks like ${show(field, stats.median)} entered ${factor}× low. Every comparable line in the business is ${range} (${context}).`,
      };
    }
    if (near(entered, stats.median * factor, SLIP_TOLERANCE)) {
      return {
        ...base,
        kind: "decimal-slip",
        message: `${label} ${show(field, entered)} looks like ${show(field, stats.median)} entered ${factor}× high. Every comparable line in the business is ${range} (${context}).`,
      };
    }
  }

  // 3. Out of band, with no more specific story to tell.
  return {
    ...base,
    kind: "out-of-band",
    message: `${label} ${show(field, entered)} — every comparable line in the business is ${range} (${context}). Check this figure.`,
  };
}

/**
 * The same fixture priced two ways on one sheet.
 *
 * Needs no history at all, so it works on a brand-new workspace — and a
 * sheet that disagrees with itself is a stronger signal than one that
 * disagrees with last year, because nothing has changed in between. A line
 * carrying a note is left alone: that is where the reason would be written.
 */
function withinSheet(rows: SheetRowValues[]): OutlierFinding[] {
  const groups = new Map<string, SheetRowValues[]>();
  for (const entry of rows) {
    const key = `${normalizeFixtureName(entry.row.description ?? "")}|${normalizeFixtureName(entry.row.ledRetrofit ?? "")}`;
    if (!key.replace("|", "")) continue;
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }

  const out: OutlierFinding[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const field of CHECKED_FIELDS) {
      const priced = group.filter(
        (e) => e.values[field] != null && e.values[field] !== 0,
      );
      if (priced.length < 2) continue;
      const values = priced.map((e) => Number(e.values[field]));
      const low = Math.min(...values);
      const high = Math.max(...values);
      if (near(low, high, 0.001)) continue;

      // The cheaper one is the one being asked about — it is the one that
      // would lose money if it is the mistake.
      const odd = priced.find((e) => Number(e.values[field]) === low);
      if (!odd || odd.row.notes?.trim()) continue;

      out.push({
        id: `within-sheet:${odd.row.id}:${field}`,
        kind: "within-sheet",
        rowId: odd.row.id,
        field,
        entered: low,
        suggested: high,
        message: `${FIELD_LABEL[field]} on "${odd.row.description}" is ${show(field, low)}, but the same fixture is ${show(field, high)} on another line of this sheet. If that is deliberate, a note on the line will explain it.`,
        moneyAtStake: moneyAtStake(field, low, high, odd.qty),
        evidenceProjectId: null,
        evidenceProjectName: null,
      });
    }
  }
  return out;
}

/**
 * A retrofit that draws at least as much as what it replaces.
 *
 * Physically impossible for an LED retrofit, and in practice it means the
 * two wattages were typed the wrong way round. No history needed, so this
 * one works on the first project a workspace ever prices — and it matters,
 * because these two numbers drive the load reduction, the energy saving and
 * the whole watt-based incentive.
 */
function impossibleWattage(entry: SheetRowValues): OutlierFinding[] {
  const before = entry.row.wattsBefore;
  const after = entry.row.wattsAfter;
  if (before == null || after == null) return [];
  if (!(after >= before)) return [];
  // Both zero is "measured as nothing on both sides", which is odd but not
  // a contradiction, and a delamp legitimately has an after of 0.
  if (before === 0 && after === 0) return [];

  return [
    {
      id: `wattage:${entry.row.id}`,
      kind: "impossible-wattage",
      rowId: entry.row.id,
      field: "wattsAfter",
      entered: after,
      suggested: before,
      message:
        after === before
          ? `"${entry.row.description}" draws ${after} W before and after, so this line earns no load reduction and no incentive. Check the two wattages.`
          : `"${entry.row.description}" is ${before} W before and ${after} W after — the LED cannot draw more than what it replaces. The two look swapped.`,
      moneyAtStake: 0,
      evidenceProjectId: null,
      evidenceProjectName: null,
    },
  ];
}

// ---------------------------------------------------------------------------

function near(a: number, b: number, tolerance: number): boolean {
  if (!(b > 0)) return false;
  return Math.abs(a - b) / b <= tolerance;
}

/** What the sheet is wrong by, if the finding is right. Ordering only. */
function moneyAtStake(
  field: CheckedField,
  entered: number,
  suggested: number,
  qty: number,
): number {
  const perFixture =
    field === "laborMinutes"
      ? // Minutes are not money; priced at a nominal rate purely so the
        // three fields can be ranked against each other at all.
        (Math.abs(entered - suggested) / 60) * 100
      : Math.abs(entered - suggested);
  return perFixture * Math.max(1, qty);
}

function firstEvidence(suggestion: FixtureSuggestion | null): {
  projectId: number | null;
  projectName: string | null;
} {
  for (const item of suggestion?.evidence ?? []) {
    if (item.projectId != null) {
      // The evidence line reads "Last quoted · <project name>", so the
      // detail IS the name — there is no separate field and inventing one
      // would mean a second place for the wording to live.
      return { projectId: item.projectId, projectName: item.detail || null };
    }
  }
  return { projectId: null, projectName: null };
}
