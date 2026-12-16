/**
 * src/lib/fixtureLibrary.ts
 *
 * The starter library of lighting retrofits, and the rules for turning it plus
 * the company's own quoting history into cell suggestions.
 *
 * Why a built-in list exists at all: suggestions learned from past quotes are
 * worth far more than any generic list, but they are empty on the first day and
 * for the first few jobs — exactly when someone is building a quote from
 * scratch with nothing to paste and no photo to scan. The library covers that
 * gap and then quietly gets out of the way as real history accumulates.
 *
 * The figures here are deliberately conservative round numbers: a starting
 * point to be corrected, not a price book. Every one lands in an editable cell.
 */

// ---------------------------------------------------------------------------
// Where a suggested value comes from
//
// Todd asked twice, on the same call: "I'm not quite sure where it's coming
// from… eventually I'm hoping a note comes up and says, hey, I pulled this
// from the ASA project." A suggested price with no traceable origin is a
// price nobody trusts enough to send, so a suggestion now carries its own
// justification rather than just a value and a count.
// ---------------------------------------------------------------------------

// A TYPE-only import: `sheetColumns` knows nothing about suggestions, so this
// cannot become a cycle, and nothing of it survives the build.
import type { SheetColumnRole } from "@/lib/sheetColumns";

export type SuggestionSourceId = "history" | "library";

/**
 * One fact supporting a suggested value.
 *
 * `projectId`/`quoteId` are what turn "we've quoted this before" into
 * something checkable: the estimator can open the actual job and read the
 * line. Both optional, because a source may have evidence that isn't a
 * project (a price list, a scanned document, a model's answer).
 */
export type EvidenceItem = {
  /** Short lead-in, e.g. "Last quoted". */
  label: string;
  /** The fact itself, e.g. "Rogers Park Warehouse". */
  detail: string;
  projectId?: number;
  quoteId?: number;
  /** ISO timestamp, when the fact has a date. */
  occurredAt?: string;
};

/**
 * Any suggested value, with the reason it is being suggested.
 *
 * Generic because the sheet will suggest more than fixtures: the shape is the
 * contract between "something proposes a value" and "the UI explains it".
 */
export type SuggestedValue<T> = {
  value: T;
  source: SuggestionSourceId;
  /** 0–1 where a producer can express one. Absent means "no opinion". */
  confidence?: number;
  /** Ordered, most useful first. Empty is allowed and renders as the bare source label. */
  evidence: EvidenceItem[];
};

// ---------------------------------------------------------------------------
// What a suggestion can fill
//
// "Would it fill everything out to the right of it? … how that works if the
// columns aren't all there." Both halves of that question are answered by the
// same decision: a suggestion carries values ADDRESSED BY COLUMN, not by
// position, and the sheet fills the ones it happens to have. A sheet missing
// a column simply has nowhere to put that value, and a sheet with a column
// history has never seen gets nothing for it — neither is an error, and
// neither shifts anything sideways.
// ---------------------------------------------------------------------------

/** The prefix addressing a user-added column by its label rather than a role. */
export const CUSTOM_SUGGESTION_PREFIX = "custom:";

/**
 * How one value is addressed: a sheet ROLE (`materialCost`, `wattsBefore`, …)
 * for a column that feeds the quote, or `custom:<normalised label>` for one
 * the user added.
 *
 * A role rather than a column key, because keys are per-sheet and a
 * suggestion has to apply to every sheet. A normalised LABEL rather than a
 * key for the same reason: two projects that both added a "Zone" column gave
 * it two unrelated keys, and the label is the only thing they share.
 */
export type SheetFieldKey =
  | SheetColumnRole
  | `${typeof CUSTOM_SUGGESTION_PREFIX}${string}`;

/**
 * Comparison form for a column label: trimmed, lower-cased, runs of
 * whitespace collapsed.
 *
 * Deliberately gentler than `normalizeFixtureName`, which strips punctuation
 * — "Zone / Area" and "Zone Area" are two different columns to the person who
 * named them, and quietly merging them would pour one column's values into
 * the other.
 */
export function normalizeColumnLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, " ");
}

/** The key a user-added column's values are gathered and matched under. */
export function customFieldKey(label: string): SheetFieldKey {
  return `${CUSTOM_SUGGESTION_PREFIX}${normalizeColumnLabel(label)}`;
}

/**
 * What a fixture suggestion can fill in, per column.
 *
 * **Partial is the point.** An absent key means "history has nothing to say
 * about this column" and the cell is left exactly as it was — never written
 * as 0, which would be a measurement nobody took, and never guessed at from a
 * neighbouring column.
 */
export type FixtureValues = Partial<Record<SheetFieldKey, number | string>>;

/** One of a suggestion's values as text; "" when it carries none. */
export function valueText(value: FixtureValues, key: SheetFieldKey): string {
  const raw = value[key];
  return raw == null ? "" : String(raw);
}

/** One of a suggestion's values as a number; null when it carries none. */
export function valueNumber(
  value: FixtureValues,
  key: SheetFieldKey,
): number | null {
  const raw = value[key];
  if (raw == null || raw === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The distribution behind one suggested number.
 *
 * The median alone is enough to FILL a cell, which is all a suggestion ever
 * had to do. Telling an estimator that the figure they just typed is wrong
 * needs the spread as well: "$10 against a median of $150" is an accusation,
 * "$10 where every one of 7 past projects sat between $120 and $165" is
 * evidence. So the aggregation keeps what it was already computing over
 * instead of discarding it.
 *
 * **Median absolute deviation, not standard deviation.** With three to eight
 * samples a single bad historical row moves a mean and widens a standard
 * deviation enough to swallow the next typo — which is exactly the case this
 * is for. The MAD is unmoved by one outlier, so the band stays tight enough
 * to catch the second one.
 */
export type FieldStats = {
  median: number;
  /** Median absolute deviation. 0 when every observation is identical. */
  mad: number;
  /** Observations. */
  count: number;
  /** Distinct projects they came from — one job is an anecdote. */
  projectCount: number;
  low: number;
  high: number;
};

export type FixtureSuggestion = SuggestedValue<FixtureValues> & {
  /**
   * How many past lines this was learned from. Always 0 for the library.
   *
   * Kept alongside the evidence rather than inside it because this is a
   * RANKING signal — "more-used before less-used" — not an explanation.
   */
  timesUsed: number;
  /**
   * Per-field distribution, for the checks in `@/lib/outlierChecks`. Absent
   * on the built-in library, which has no observations behind it — and a
   * check with no evidence must say nothing rather than guess.
   */
  stats?: Partial<Record<SheetFieldKey, FieldStats>>;
};

/**
 * What each source is called and how its evidence reads.
 *
 * A registry so the next source — a supplier price list, a scanned quote, a
 * model's suggestion — is one entry plus a producer, with no change to any
 * component: the renderer asks the registry how to introduce whatever it was
 * handed.
 */
export type SuggestionSource = {
  id: SuggestionSourceId;
  /** Shown on the suggestion, e.g. "Your past quotes". */
  label: string;
  /** Name of the Tabler icon the renderer should use. */
  icon: "history" | "sparkles";
  /**
   * How prominent it should look. `own` is the company's own data and is the
   * trustworthy case; `generic` is a starting point to be corrected.
   */
  tone: "own" | "generic";
  /** Said when a suggestion of this kind has no evidence to show. */
  fallbackNote: string;
};

export const SUGGESTION_SOURCES: Record<SuggestionSourceId, SuggestionSource> =
  {
    history: {
      id: "history",
      label: "Your past quotes",
      icon: "history",
      tone: "own",
      fallbackNote: "From a job you have quoted before",
    },
    library: {
      id: "library",
      label: "Starter library",
      icon: "sparkles",
      tone: "generic",
      fallbackNote: "Typical figures — not your pricing",
    },
  };

export function suggestionSource(id: SuggestionSourceId): SuggestionSource {
  // An unknown id can only mean stored data from a newer version; treat it as
  // a generic suggestion rather than crashing the sheet.
  return SUGGESTION_SOURCES[id] ?? SUGGESTION_SOURCES.library;
}

/**
 * Where a suggestion came from, in a few words — "ASA Tower (Mar 2026)".
 *
 * Said when cells have just been filled, because that is the moment the
 * question is actually asked: several numbers appeared at once and the
 * estimator has to decide whether to trust them. The full evidence line is
 * still on the suggestion itself; this is the short form of the same fact, so
 * it names the same project and never invents one — a suggestion with nothing
 * to point at answers with its source instead.
 */
export function suggestionOrigin(s: SuggestedValue<unknown>): string {
  const named =
    s.evidence.find((e) => e.projectId != null && e.detail.trim()) ??
    s.evidence.find((e) => e.detail.trim());
  if (!named) return suggestionSource(s.source).label.toLowerCase();

  const when = named.occurredAt ? new Date(named.occurredAt) : null;
  if (!when || Number.isNaN(when.getTime())) return named.detail.trim();
  return `${named.detail.trim()} (${when.toLocaleDateString(undefined, {
    month: "short",
    year: "numeric",
  })})`;
}

/**
 * A row of the built-in library, before it becomes a suggestion.
 *
 * Spelled out rather than `FixtureValues` so the table below is checked: a
 * typo'd role in a hand-written list of thirty entries would otherwise be a
 * value that silently fills nothing.
 */
type LibraryEntry = {
  /** The existing fixture, as it would be written on an audit. */
  description: string;
  /** The retrofit normally proposed for it. */
  ledRetrofit: string;
  /** Typical install time for one fixture, in minutes. */
  laborMinutes: number;
  /** Typical material cost for one fixture, in dollars, before markup. */
  materialCost: number;
  /** Existing / proposed wattage, where it is well established. */
  wattsBefore: number;
  wattsAfter: number;
};

/**
 * Common commercial retrofits, grouped roughly by where they turn up. Kept
 * broad rather than exhaustive: the point is that the first few characters of
 * whatever someone types matches something sensible.
 */
const LIBRARY: LibraryEntry[] = [
  // ── Troffers and recessed office lighting ──────────────────────────────
  {
    description: "2x4 3-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W 4000K",
    laborMinutes: 30,
    materialCost: 48,
    wattsBefore: 96,
    wattsAfter: 40,
  },
  {
    description: "2x4 4-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 50W 4000K",
    laborMinutes: 30,
    materialCost: 52,
    wattsBefore: 128,
    wattsAfter: 50,
  },
  {
    description: "2x2 2-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Flat Panel 2x2, 30W",
    laborMinutes: 25,
    materialCost: 42,
    wattsBefore: 64,
    wattsAfter: 30,
  },
  {
    description: "1x4 2-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 25W",
    laborMinutes: 25,
    materialCost: 38,
    wattsBefore: 64,
    wattsAfter: 25,
  },
  {
    description: "2x4 Fluorescent Wraparound",
    ledRetrofit: "LED Wraparound, 40W",
    laborMinutes: 30,
    materialCost: 55,
    wattsBefore: 96,
    wattsAfter: 40,
  },

  // ── Downlights / cans ──────────────────────────────────────────────────
  {
    description: "6in Recessed Can, BR30 Incandescent",
    ledRetrofit: "LED Downlight Retrofit Module, 12W",
    laborMinutes: 15,
    materialCost: 22,
    wattsBefore: 65,
    wattsAfter: 12,
  },
  {
    description: "6in Recessed Can, 26W CFL",
    ledRetrofit: "LED Downlight Retrofit Module, 12W",
    laborMinutes: 15,
    materialCost: 22,
    wattsBefore: 26,
    wattsAfter: 12,
  },
  {
    description: "4in Recessed Can, MR16 Halogen",
    ledRetrofit: "LED MR16 Lamp, 7W",
    laborMinutes: 10,
    materialCost: 14,
    wattsBefore: 50,
    wattsAfter: 7,
  },
  {
    description: "PAR38 Track Head, Halogen",
    ledRetrofit: "LED PAR38 Lamp, 15W",
    laborMinutes: 10,
    materialCost: 18,
    wattsBefore: 90,
    wattsAfter: 15,
  },

  // ── Linear strips and tubes ────────────────────────────────────────────
  {
    description: "8ft 2-Lamp T8 Strip",
    ledRetrofit: "LED Strip Retrofit, 60W",
    laborMinutes: 35,
    materialCost: 68,
    wattsBefore: 118,
    wattsAfter: 60,
  },
  {
    description: "4ft 2-Lamp T8 Strip",
    ledRetrofit: "LED Strip Retrofit, 30W",
    laborMinutes: 25,
    materialCost: 40,
    wattsBefore: 59,
    wattsAfter: 30,
  },
  {
    description: "4ft T12 Fluorescent, Magnetic Ballast",
    ledRetrofit: "LED T8 Lamp + Ballast Bypass",
    laborMinutes: 20,
    materialCost: 26,
    wattsBefore: 80,
    wattsAfter: 32,
  },
  {
    description: "4ft T8 Fluorescent, Electronic Ballast",
    ledRetrofit: "LED T8 Lamp, Type A",
    laborMinutes: 8,
    materialCost: 12,
    wattsBefore: 59,
    wattsAfter: 30,
  },
  {
    description: "Fluorescent Cove Light",
    ledRetrofit: "LED Tape Light Retrofit",
    laborMinutes: 40,
    materialCost: 55,
    wattsBefore: 60,
    wattsAfter: 24,
  },
  {
    description: "Under-Cabinet Fluorescent",
    ledRetrofit: "LED Under-Cabinet Bar, 14W",
    laborMinutes: 20,
    materialCost: 32,
    wattsBefore: 40,
    wattsAfter: 14,
  },

  // ── High bay / warehouse ───────────────────────────────────────────────
  {
    description: "400W Metal Halide High Bay",
    ledRetrofit: "LED High Bay, 150W 5000K",
    laborMinutes: 45,
    materialCost: 210,
    wattsBefore: 458,
    wattsAfter: 150,
  },
  {
    description: "1000W Metal Halide High Bay",
    ledRetrofit: "LED High Bay, 300W 5000K",
    laborMinutes: 60,
    materialCost: 380,
    wattsBefore: 1080,
    wattsAfter: 300,
  },
  {
    description: "6-Lamp T5HO High Bay",
    ledRetrofit: "LED High Bay, 165W",
    laborMinutes: 45,
    materialCost: 195,
    wattsBefore: 351,
    wattsAfter: 165,
  },
  {
    description: "8ft Vapor Tight Fluorescent",
    ledRetrofit: "LED Vapor Tight, 55W",
    laborMinutes: 40,
    materialCost: 120,
    wattsBefore: 118,
    wattsAfter: 55,
  },

  // ── Exterior ───────────────────────────────────────────────────────────
  {
    description: "175W Metal Halide Wall Pack",
    ledRetrofit: "LED Wall Pack, 40W",
    laborMinutes: 40,
    materialCost: 95,
    wattsBefore: 208,
    wattsAfter: 40,
  },
  {
    description: "400W Metal Halide Wall Pack",
    ledRetrofit: "LED Wall Pack, 80W",
    laborMinutes: 45,
    materialCost: 145,
    wattsBefore: 458,
    wattsAfter: 80,
  },
  {
    description: "400W HPS Shoebox Pole Fixture",
    ledRetrofit: "LED Area Light, 150W",
    laborMinutes: 90,
    materialCost: 320,
    wattsBefore: 465,
    wattsAfter: 150,
  },
  {
    description: "1000W HPS Shoebox Pole Fixture",
    ledRetrofit: "LED Area Light, 300W",
    laborMinutes: 105,
    materialCost: 480,
    wattsBefore: 1100,
    wattsAfter: 300,
  },
  {
    description: "150W Metal Halide Flood Light",
    ledRetrofit: "LED Flood Light, 50W",
    laborMinutes: 45,
    materialCost: 110,
    wattsBefore: 188,
    wattsAfter: 50,
  },
  {
    description: "70W HPS Canopy Light",
    ledRetrofit: "LED Canopy Light, 25W",
    laborMinutes: 35,
    materialCost: 85,
    wattsBefore: 88,
    wattsAfter: 25,
  },

  // ── Signage, stairwells and specialities ───────────────────────────────
  {
    description: "Incandescent Exit Sign",
    ledRetrofit: "LED Exit Sign, 3W",
    laborMinutes: 20,
    materialCost: 45,
    wattsBefore: 40,
    wattsAfter: 3,
  },
  {
    description: "Stairwell Fluorescent Fixture",
    ledRetrofit: "LED Stairwell Fixture with Sensor, 20W",
    laborMinutes: 35,
    materialCost: 95,
    wattsBefore: 64,
    wattsAfter: 20,
  },
  {
    description: "Decorative Chandelier, Candelabra Lamps",
    ledRetrofit: "LED Candelabra Lamps, 4W",
    laborMinutes: 30,
    materialCost: 8,
    wattsBefore: 40,
    wattsAfter: 4,
  },
  {
    description: "2-Lamp Fluorescent Emergency Fixture",
    ledRetrofit: "LED Emergency Fixture with Battery",
    laborMinutes: 45,
    materialCost: 135,
    wattsBefore: 64,
    wattsAfter: 20,
  },
  {
    description: "Refrigerated Case Fluorescent",
    ledRetrofit: "LED Cooler Light, 18W",
    laborMinutes: 30,
    materialCost: 75,
    wattsBefore: 59,
    wattsAfter: 18,
  },
];

/**
 * The built-in library as suggestions.
 *
 * No evidence items: the source label IS the explanation, and inventing
 * evidence for a generic default would be exactly the false confidence this
 * change exists to remove.
 */
export function librarySuggestions(): FixtureSuggestion[] {
  return LIBRARY.map((entry) => ({
    value: { ...entry },
    source: "library",
    evidence: [],
    timesUsed: 0,
  }));
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Comparison form: lower-case, punctuation removed, runs of space collapsed. */
export function normalizeFixtureName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Splits a query into the words a match must contain. "2x4 3 lamp" becomes
 * ["2x4", "3", "lamp"], so word order doesn't matter — someone typing
 * "troffer 2x4" still finds "2x4 3-Lamp Fluorescent Troffer".
 */
function queryTerms(query: string): string[] {
  return normalizeFixtureName(query).split(" ").filter(Boolean);
}

/** Which field a query is matched against. */
export type SuggestionField = "description" | "ledRetrofit";

/**
 * Ranks suggestions for what has been typed so far.
 *
 * `field` matters: the fixture column is matched against the existing fixture's
 * name, while the retrofit column is matched against the proposed solution.
 * Matching both against the description would mean typing "LED wall pack" in
 * the retrofit column found nothing, because no *existing* fixture is an LED.
 *
 * Ordering, in priority order:
 *  1. anything the company has quoted before, ahead of the built-in library —
 *     their own wording and their own numbers are always the better answer;
 *  2. a match at the start of the name ahead of one in the middle;
 *  3. more-used before less-used;
 *  4. shorter names first, so the plain entry beats an elaborate variant.
 *
 * An empty query returns the most-used entries rather than nothing, so clicking
 * into an empty cell still shows something useful to pick from.
 */
export function rankFixtureSuggestions(
  suggestions: FixtureSuggestion[],
  query: string,
  options: { limit?: number; field?: SuggestionField } = {},
): FixtureSuggestion[] {
  const { limit = 8, field = "description" } = options;
  const terms = queryTerms(query);

  const scored = suggestions
    .map((s) => {
      const name = normalizeFixtureName(valueText(s.value, field));
      if (!name) return null;
      if (terms.length > 0 && !terms.every((t) => name.includes(t))) {
        return null;
      }
      const startsWith = terms.length > 0 && name.startsWith(terms[0]);
      return { s, startsWith, name };
    })
    .filter(
      (x): x is { s: FixtureSuggestion; startsWith: boolean; name: string } =>
        Boolean(x),
    );

  // Matching on the retrofit collapses many fixtures onto the same solution
  // (several things become "LED T8 Lamp"), so only offer each answer once.
  const deduped =
    field === "ledRetrofit"
      ? [...new Map(scored.map((x) => [x.name, x])).values()]
      : scored;

  deduped.sort((a, b) => {
    if (a.s.source !== b.s.source) return a.s.source === "history" ? -1 : 1;
    if (a.startsWith !== b.startsWith) return a.startsWith ? -1 : 1;
    if (a.s.timesUsed !== b.s.timesUsed) return b.s.timesUsed - a.s.timesUsed;
    return a.name.length - b.name.length;
  });

  return deduped.slice(0, limit).map((x) => x.s);
}

/**
 * Merges what the company has quoted with the built-in library.
 *
 * A fixture the company has quoted **replaces** the library entry for the same
 * fixture entirely — their wording, their minutes, their cost. The library is
 * only ever a fallback for something they haven't priced yet.
 */
export function mergeSuggestions(
  history: FixtureSuggestion[],
): FixtureSuggestion[] {
  const seen = new Set(
    history.map((h) => normalizeFixtureName(valueText(h.value, "description"))),
  );
  return [
    ...history,
    ...librarySuggestions().filter(
      (l) => !seen.has(normalizeFixtureName(valueText(l.value, "description"))),
    ),
  ];
}
