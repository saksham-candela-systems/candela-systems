/**
 * src/services/db/fixtureSuggestionService.ts
 *
 * What to suggest in the fixture cells of the Job Costing sheet, and why.
 *
 * Learned from every fixture line the company has ever quoted, merged with the
 * built-in starter library so the sheet is useful before there is any history
 * at all. Their own lines always win: same fixture, their wording and their
 * numbers replace the library's.
 *
 * Every history suggestion carries the projects behind it. That is the whole
 * point: "I'm not quite sure where it's coming from… eventually I'm hoping a
 * note comes up and says, hey, I pulled this from the ASA project." The
 * median is still the number that gets inserted — only the explanation is new.
 *
 * What a suggestion CAN say is now every column history has an answer for:
 * the fixture and its retrofit, the install time and the material cost, the
 * before/after wattage, the recycling, misc and markup a job like this
 * usually carries, and any column the company added itself, matched by what
 * they called it. A column nothing has ever been typed into produces no key
 * at all, so accepting a suggestion can never fill a cell with a made-up
 * zero. Calculated columns are never learned: their value belongs to the
 * formula of the sheet it was written on.
 *
 * Cost discipline: this is read once per page and then matched client-side on
 * every keystroke, so the evidence is gathered in the SAME single query and
 * the SAME single pass as the medians. No per-suggestion lookup exists, and
 * none should be added.
 */

import { createServerFn } from "@tanstack/react-start";
import {
  customFieldKey,
  mergeSuggestions,
  normalizeColumnLabel,
  normalizeFixtureName,
  type EvidenceItem,
  type FieldStats,
  type FixtureSuggestion,
  type FixtureValues,
  type SheetFieldKey,
} from "@/lib/fixtureLibrary";
import { parseSheetColumns } from "@/lib/sheetColumns";
import { LOSS_REASON_LABEL } from "@/lib/managerReport";

/**
 * The reason label that disqualifies a quote from teaching us a price.
 *
 * Read from the registry rather than typed as "Price", so renaming the
 * reason in one place does not silently stop this filter matching.
 */
const PRICE_LOSS_LABEL = LOSS_REASON_LABEL.price;

/** The middle value, which a single freak price can't drag around the way a mean can. */
function median(values: number[]): number {
  const usable = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (usable.length === 0) return 0;
  const mid = Math.floor(usable.length / 2);
  return usable.length % 2 === 1
    ? usable[mid]
    : (usable[mid - 1] + usable[mid]) / 2;
}

/** The value used most often, falling back to the first seen. */
function mode(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) {
    const key = v.trim();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function num(v: unknown): number {
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : 0;
}

// ---------------------------------------------------------------------------
// Which columns are learned, and how
// ---------------------------------------------------------------------------

/**
 * Roles whose value is a whole number. Everything else numeric is money or a
 * percentage and keeps two places.
 *
 * Suggesting "27.5 minutes" from a median of 25 and 30 would be a precision
 * nobody typed; suggesting "$48.00" from $47.99 and $48.01 is the real answer.
 */
const WHOLE_NUMBER_KEYS = new Set<SheetFieldKey>([
  "laborMinutes",
  "wattsBefore",
  "wattsAfter",
]);

/** A number on its way into a suggestion, rounded the way its column reads. */
function roundFor(key: SheetFieldKey, value: number): number {
  return WHOLE_NUMBER_KEYS.has(key)
    ? Math.round(value)
    : Math.round(value * 100) / 100;
}

function push<T>(into: Map<SheetFieldKey, T[]>, key: SheetFieldKey, value: T) {
  const list = into.get(key);
  if (list) list.push(value);
  else into.set(key, [value]);
}

/**
 * What one quote's user-added columns are called, and whether they hold
 * numbers — keyed by the per-sheet column key their values are stored under.
 *
 * Two columns are deliberately left out:
 *  - anything with a `role`, because those already have a database field of
 *    their own and are aggregated from it;
 *  - anything CALCULATED. A formula column's stored value is the result of an
 *    expression that belongs to the sheet it was written on, so learning it
 *    would mean filling a cell that the sheet is about to recompute from a
 *    different formula — the number would flicker and then disappear. Worse,
 *    `writeCell` refuses a calculated column outright, so it could only ever
 *    be a value nobody asked for that nothing accepts.
 */
function inputColumnsOf(
  customColumnsJson: string | null,
): Map<string, { key: SheetFieldKey; numeric: boolean }> {
  const map = new Map<string, { key: SheetFieldKey; numeric: boolean }>();
  for (const col of parseSheetColumns(customColumnsJson)) {
    if (col.role || col.type === "formula") continue;
    // A column nobody named cannot be matched to a column on another sheet.
    if (!normalizeColumnLabel(col.label)) continue;
    map.set(col.key, {
      key: customFieldKey(col.label),
      numeric: col.type === "number",
    });
  }
  return map;
}

/** A line's stored custom values — never throws on a malformed record. */
function parseCustomFields(json: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(json || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/** One past line, as the evidence builder needs it. */
export type HistoryOccurrence = {
  projectId: number | null;
  quoteId: number | null;
  projectName: string | null;
  /** ISO string, or null when the line has no usable date. */
  usedAt: string | null;
  /** The material cost on that line, if any. */
  materialCost: number | null;
};

const MONEY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

/**
 * Turns the past lines behind one suggestion into the facts a person needs.
 *
 * Exported and pure so it can be tested without a database — the SQL above it
 * is only responsible for handing over the occurrences.
 *
 * Three facts, in the order they answer the question "can I trust this?":
 *  1. where it was last used (the project, and when) — the thing Todd asked
 *     for by name, and the one that can be opened and checked;
 *  2. how many projects it is drawn from — one job is an anecdote;
 *  3. the spread behind the median, when the extremes actually differ — a
 *     median of $48 means something different across $44–$52 than across
 *     $20–$300, and hiding that would be the dishonest kind of confidence.
 *
 * Anything unresolvable is simply omitted rather than guessed at: a
 * suggestion with no evidence still works and reads as its plain source
 * label, which is exactly today's behaviour.
 */
export function buildHistoryEvidence(
  occurrences: HistoryOccurrence[],
): EvidenceItem[] {
  const evidence: EvidenceItem[] = [];

  const dated = occurrences
    .filter((o) => o.usedAt)
    .sort((a, b) => (a.usedAt! < b.usedAt! ? 1 : -1));
  const named = dated.find((o) => o.projectName?.trim());
  const projectIds = new Set(
    occurrences
      .map((o) => o.projectId)
      .filter((id): id is number => id != null),
  );

  if (named) {
    evidence.push({
      label: "from",
      detail: named.projectName!.trim(),
      ...(named.projectId != null ? { projectId: named.projectId } : {}),
      ...(named.quoteId != null ? { quoteId: named.quoteId } : {}),
      ...(named.usedAt ? { occurredAt: named.usedAt } : {}),
    });
  }

  if (projectIds.size > 0) {
    evidence.push({
      label: "used in",
      detail: `${projectIds.size} project${projectIds.size === 1 ? "" : "s"}`,
    });
  }

  const priced = occurrences.filter(
    (o) =>
      o.materialCost != null &&
      Number.isFinite(o.materialCost) &&
      o.materialCost > 0,
  );
  const costs = priced.map((o) => o.materialCost as number);
  if (costs.length > 1) {
    const low = Math.min(...costs);
    const high = Math.max(...costs);
    // Identical values are not a range, and printing "$48–$48" would look
    // like a bug.
    if (high > low) {
      /**
       * Counted in PROJECTS when the prices come from more than one, because
       * that is what makes a spread meaningful — the same fixture priced
       * differently on different jobs. When they all come from one job,
       * "across 1 project" says nothing, so the lines behind it are counted
       * instead.
       */
      const pricedProjects = new Set(
        priced.map((o) => o.projectId).filter((id): id is number => id != null),
      ).size;
      const basis =
        pricedProjects > 1
          ? `${pricedProjects} projects`
          : `${costs.length} line${costs.length === 1 ? "" : "s"}`;
      evidence.push({
        // No label: the range says what it is, and the spec's own wording is
        // the bare "$X–$Y across N projects".
        label: "",
        detail: `${MONEY.format(low)}–${MONEY.format(high)} across ${basis}`,
      });
    }
  }

  return evidence;
}

/**
 * How much weight to put on a suggestion, 0–1.
 *
 * Deliberately crude: the number of distinct projects it is drawn from,
 * saturating at five. It exists so the shape carries a confidence at all —
 * a producer with something better to say can say it without the UI changing.
 */
/**
 * The distribution behind one field's observations.
 *
 * The median absolute deviation rather than a standard deviation, for the
 * reason set out on `FieldStats`: with a handful of samples one bad
 * historical row must not be able to widen the band enough to hide the next
 * typo.
 */
export function fieldStats(
  numbers: number[],
  projectIds: (number | null)[],
): FieldStats {
  const med = median(numbers);
  const mad = median(numbers.map((n) => Math.abs(n - med)));
  return {
    median: med,
    mad,
    count: numbers.length,
    projectCount: new Set(projectIds.filter((id): id is number => id != null))
      .size,
    low: Math.min(...numbers),
    high: Math.max(...numbers),
  };
}

export function historyConfidence(projectCount: number): number {
  return Math.min(1, Math.max(0, projectCount / 5));
}

/**
 * One past fixture line, as the aggregator needs it.
 *
 * Loosely typed on purpose: the numeric columns arrive from the driver as
 * strings, and stating that here is what keeps `num()` honest at the boundary
 * instead of letting a string/number comparison quietly lose a value.
 */
export type HistoryLine = {
  description: string | null;
  ledRetrofit: string | null;
  laborMinutes: string | number | null;
  laborCostPer: string | number | null;
  materialCostPer: string | number | null;
  recyclingCostPer: string | number | null;
  miscCostPer: string | number | null;
  materialMarkupPct: string | number | null;
  wattsBefore: number | null;
  wattsAfter: number | null;
  /** The line's values for its quote's user-added columns, as stored JSON. */
  customFields: string | null;
  /** That quote's column list, which says what each of those keys was called. */
  customColumns: string | null;
  usedAt: Date | string | null;
  quoteId: number | null;
  projectId: number | null;
  projectName: string | null;
};

/**
 * Every fixture the company has quoted, as suggestions.
 *
 * Exported and pure so the aggregation rules — which columns are learned,
 * what counts as a value, how a user-added column is matched across two
 * sheets that named it the same thing — can be tested without a database.
 * The SQL below is only responsible for handing over the lines.
 *
 * Grouped in memory rather than in SQL because the grouping key is a
 * normalised description (case- and punctuation-insensitive) that Postgres
 * would need a matching expression index to do well, and because the same
 * normalising rule has to agree exactly with the client's matching.
 */
export function buildHistorySuggestions(
  rows: HistoryLine[],
  options: { laborRate?: number } = {},
): FixtureSuggestion[] {
  // Older lines recorded labor as dollars rather than minutes; convert with
  // the org's own rate so those still contribute a usable time.
  const laborRate = num(options.laborRate);

  type Group = {
    descriptions: string[];
    /** Every number this fixture has been quoted with, per column. */
    numbers: Map<SheetFieldKey, number[]>;
    /**
     * The project each of those numbers came from, in step with it.
     *
     * Kept per FIELD rather than per group: a fixture quoted on seven jobs
     * may only carry a labour time on two of them, and a warning that says
     * "7 projects" on the strength of two is the kind of false confidence
     * that gets the whole feature switched off.
     */
    numberProjects: Map<SheetFieldKey, (number | null)[]>;
    /** Every piece of text it has been quoted with, per column. */
    texts: Map<SheetFieldKey, string[]>;
    /** Where each of those values came from. */
    occurrences: HistoryOccurrence[];
  };
  const groups = new Map<string, Group>();

  /**
   * One quote's column list, parsed once however many lines it has. The
   * whole point of this function reading in a single pass is lost if a
   * 700-line quote parses the same JSON 700 times.
   */
  const columnsByQuote = new Map<
    number,
    Map<string, { key: SheetFieldKey; numeric: boolean }>
  >();

  for (const row of rows) {
    const description = row.description?.trim();
    if (!description) continue;
    const key = normalizeFixtureName(description);
    if (!key) continue;

    let group = groups.get(key);
    if (!group) {
      group = {
        descriptions: [],
        numbers: new Map(),
        numberProjects: new Map(),
        texts: new Map(),
        occurrences: [],
      };
      groups.set(key, group);
    }

    /**
     * Records a number and the project it came from together, so the two
     * lists stay in step. Every numeric observation below goes through it.
     */
    const g = group;
    const pushNumber = (key: SheetFieldKey, value: number) => {
      push(g.numbers, key, value);
      push(g.numberProjects, key, row.projectId ?? null);
    };

    group.descriptions.push(description);
    if (row.ledRetrofit?.trim()) {
      push(group.texts, "ledRetrofit", row.ledRetrofit.trim());
    }

    // `laborMinutes` is a numeric column, so it arrives as a string.
    // `num()` on the way in, or the comparison below silently compares a
    // string to a number and every suggestion loses its install time.
    const minutes =
      row.laborMinutes != null
        ? num(row.laborMinutes)
        : laborRate > 0
          ? Math.round((num(row.laborCostPer) / laborRate) * 60)
          : 0;
    if (minutes > 0) pushNumber("laborMinutes", minutes);

    const material = num(row.materialCostPer);
    if (material > 0) pushNumber("materialCost", material);

    /**
     * Costs are learned only where one was actually charged.
     *
     * The projection writes "0.00" into these columns for every line that
     * has no recycling or misc charge, so a zero is overwhelmingly "nobody
     * typed anything" rather than "this fixture is free to dispose of".
     * Learning those zeros would make the median 0 on any fixture quoted
     * more often without them than with — a suggestion that fills a cell
     * with a confident nothing.
     */
    const recycling = num(row.recyclingCostPer);
    if (recycling > 0) pushNumber("recyclingCost", recycling);

    const misc = num(row.miscCostPer);
    if (misc > 0) pushNumber("miscCost", misc);

    // Stored as a decimal on the line (0.25), typed as a percentage on the
    // sheet (25) — suggested in the sheet's own units, since that is the
    // cell it has to land in.
    const markup = num(row.materialMarkupPct) * 100;
    if (markup > 0) pushNumber("markupPct", markup);

    // `!= null`, not truthiness: a typed 0 is a real wattage (a fixture
    // being removed, or one that draws nothing afterwards) and belongs in
    // the median exactly as much as a 96 does.
    if (row.wattsBefore != null) {
      pushNumber("wattsBefore", row.wattsBefore);
    }
    if (row.wattsAfter != null) {
      pushNumber("wattsAfter", row.wattsAfter);
    }

    /**
     * The user's own columns, matched by what they called them.
     *
     * A column key is meaningless across sheets — two projects that both
     * added a "Zone" column gave it two unrelated keys — so the value is
     * gathered under the column's normalised LABEL, which is the only thing
     * the two sheets share.
     */
    if (row.quoteId != null) {
      let defs = columnsByQuote.get(row.quoteId);
      if (!defs) {
        defs = inputColumnsOf(row.customColumns);
        columnsByQuote.set(row.quoteId, defs);
      }
      if (defs.size > 0) {
        for (const [columnKey, raw] of Object.entries(
          parseCustomFields(row.customFields),
        )) {
          const def = defs.get(columnKey);
          if (!def) continue;
          const text = String(raw ?? "").trim();
          if (!text) continue;
          if (def.numeric) {
            const parsed = Number(text);
            if (Number.isFinite(parsed)) pushNumber(def.key, parsed);
          } else {
            push(group.texts, def.key, text);
          }
        }
      }
    }

    // Gathered in the same pass as the numbers above — this runs behind
    // every keystroke in the sheet, so there is no second query anywhere.
    group.occurrences.push({
      projectId: row.projectId ?? null,
      quoteId: row.quoteId ?? null,
      projectName: row.projectName ?? null,
      usedAt:
        row.usedAt instanceof Date
          ? row.usedAt.toISOString()
          : row.usedAt
            ? String(row.usedAt)
            : null,
      materialCost: material > 0 ? material : null,
    });
  }

  const history: FixtureSuggestion[] = [...groups.values()].map((g) => {
    const projectCount = new Set(
      g.occurrences
        .map((o) => o.projectId)
        .filter((id): id is number => id != null),
    ).size;
    /**
     * Only the columns history actually had something to say about.
     *
     * A key that isn't here means the accepting sheet leaves that cell
     * alone — which is the whole difference between "we don't know" and a
     * confident 0 written into a price.
     */
    const value: FixtureValues = {
      // The spelling used most often, so one typo'd line doesn't become
      // the name.
      description: mode(g.descriptions) || g.descriptions[0],
    };
    for (const [key, texts] of g.texts) {
      const best = mode(texts);
      if (best) value[key] = best;
    }
    const stats: Partial<Record<SheetFieldKey, FieldStats>> = {};
    for (const [key, numbers] of g.numbers) {
      if (numbers.length === 0) continue;
      value[key] = roundFor(key, median(numbers));
      stats[key] = fieldStats(numbers, g.numberProjects.get(key) ?? []);
    }

    return {
      value,
      source: "history",
      confidence: historyConfidence(projectCount),
      evidence: buildHistoryEvidence(g.occurrences),
      timesUsed: g.descriptions.length,
      stats,
    };
  });

  return mergeSuggestions(history);
}

/**
 * Every fixture worth suggesting, history first.
 *
 * Read-only and cheap enough to fetch once per page: one query, one pass.
 * The aggregation itself is `buildHistorySuggestions`, which is pure — this
 * is only the read.
 */
export const listFixtureSuggestions = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { excludeProjectId?: number | null } | undefined) => input ?? {},
  )
  .handler(async ({ data }): Promise<FixtureSuggestion[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { lineItems, pricingSettings, projects, quotes } = await import(
      "@/server/db/schema"
    );
    const { and, eq, ne, or, isNull, not, like } = await import("drizzle-orm");
    const db = await getDb();

    const [rows, settings] = await Promise.all([
      /**
       * One query, two left joins, so the project a line came from — and the
       * column list of the quote it was on — travel with it. LEFT, not inner:
       * a line whose quote or project has since been deleted must still teach
       * us its price, it just can't name a job or a custom column, and the
       * aggregator omits what it can't resolve.
       */
      db
        .select({
          description: lineItems.description,
          ledRetrofit: lineItems.ledRetrofit,
          laborMinutes: lineItems.laborMinutesPerFixture,
          laborCostPer: lineItems.laborCostPer,
          materialCostPer: lineItems.materialCostPer,
          recyclingCostPer: lineItems.recyclingCostPer,
          miscCostPer: lineItems.miscCostPer,
          materialMarkupPct: lineItems.materialMarkupPct,
          wattsBefore: lineItems.wattsBefore,
          wattsAfter: lineItems.wattsAfter,
          // The line's own values for that quote's user-added columns, plus
          // the column list that says what each key was called.
          customFields: lineItems.customFields,
          customColumns: quotes.customColumns,
          usedAt: lineItems.createdAt,
          quoteId: quotes.id,
          projectId: projects.id,
          projectName: projects.name,
        })
        .from(lineItems)
        .leftJoin(quotes, eq(quotes.id, lineItems.quoteId))
        .leftJoin(projects, eq(projects.id, quotes.projectId))
        .where(
          and(
            eq(lineItems.kind, "fixture"),
            /**
             * A project is never part of its own comparison set.
             *
             * Suggesting a figure from the job you are pricing is circular;
             * telling you that figure is an outlier because it differs from
             * itself is worse. `projects.id` is null for an orphaned line,
             * which must still teach us its price, hence the `isNull`.
             */
            data.excludeProjectId
              ? or(isNull(projects.id), ne(projects.id, data.excludeProjectId))
              : undefined,
            /**
             * Quotes lost ON PRICE are excluded.
             *
             * Those are precisely the jobs whose prices were wrong — the
             * customer said so — so letting them set the band would teach
             * the checks to defend the mistake. A quote lost for timing or
             * to a competitor's schedule says nothing about its pricing and
             * stays in. `outcome_reason` is composed as "<Label> — <note>"
             * by `composeLossReason`, so the label is a prefix match.
             */
            or(
              isNull(quotes.outcome),
              ne(quotes.outcome, "lost"),
              isNull(quotes.outcomeReason),
              not(like(quotes.outcomeReason, `${PRICE_LOSS_LABEL}%`)),
            ),
          ),
        ),
      db.select().from(pricingSettings).limit(1),
    ]);

    return buildHistorySuggestions(rows, {
      laborRate: num(settings[0]?.laborBilledRate),
    });
  });
