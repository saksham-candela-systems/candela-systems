/**
 * src/services/db/priceHistoryService.ts
 *
 * What has this company actually charged for a given fixture before?
 *
 * Shashi, first thing on the call: "give me like this light, two by four, T8
 * non-dimming — what was the last price?" The data was already there — every
 * historical fixture line, the same rows the sheet's autocomplete aggregates
 * in `fixtureSuggestionService` — but nothing could ask it a question.
 *
 * READ ONLY. This module performs exactly one kind of database operation: a
 * select. It has no insert, no update and no delete, and a test asserts that
 * by reading this file, because it is reachable from an AI lookup and the only
 * safe amount of write access for that path is none.
 *
 * A plain async function rather than a `createServerFn`: its only caller is
 * the `price_history` lookup, which already runs on the server inside the
 * proposer. Wrapping it in a server function would add a client-reachable
 * endpoint nothing needs.
 */

import type { EvidenceItem } from "@/lib/fixtureLibrary";

/** One historical line, as it will be quoted back to the estimator. */
export type PriceHistoryLine = {
  lineItemId: number;
  projectId: number | null;
  quoteId: number | null;
  projectName: string | null;
  quoteNumber: string | null;
  /** ISO date of the line, so an answer can say WHEN. */
  usedAt: string | null;
  description: string;
  ledRetrofit: string | null;
  qty: number;
  materialCostPer: number | null;
  laborMinutesPerFixture: number | null;
  wattsBefore: number | null;
  wattsAfter: number | null;
};

export type PriceHistoryStats = {
  lineCount: number;
  projectCount: number;
  /** Material cost per fixture across the matches. Null when none carried one. */
  medianMaterialCost: number | null;
  minMaterialCost: number | null;
  maxMaterialCost: number | null;
  /** The most recent match, which is what "the last price" means. */
  lastMaterialCost: number | null;
  lastProjectName: string | null;
  lastUsedAt: string | null;
};

export type PriceHistoryAnswer = {
  query: string;
  stats: PriceHistoryStats;
  lines: PriceHistoryLine[];
  /**
   * The same shape the sheet's suggestions cite (see `@/lib/fixtureLibrary`),
   * so a chat answer and an autocomplete row describe their evidence
   * identically — one fact, one wording, wherever it appears.
   */
  evidence: EvidenceItem[];
};

function median(values: number[]): number | null {
  const usable = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (usable.length === 0) return null;
  const mid = Math.floor(usable.length / 2);
  return usable.length % 2 === 1
    ? usable[mid]
    : Math.round(((usable[mid - 1] + usable[mid]) / 2) * 100) / 100;
}

/** Comparison form — the same normalising rule the sheet's matching uses. */
export function normalizeForSearch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Does this line answer the question?
 *
 * EVERY word of the query must appear somewhere in the line's description or
 * its retrofit. "2x4 t8 non dimming" therefore matches "2x4 3-Lamp T8
 * Fluorescent Troffer → LED Retrofit Kit, non-dimming" regardless of word
 * order and punctuation, while a literal substring would have missed it — and
 * a price lookup that silently finds nothing is worse than one that says so.
 */
export function matchesQuery(
  query: string,
  line: { description: string; ledRetrofit: string | null },
): boolean {
  const terms = normalizeForSearch(query).split(" ").filter(Boolean);
  if (terms.length === 0) return false;
  const haystack = `${normalizeForSearch(line.description)} ${normalizeForSearch(
    line.ledRetrofit ?? "",
  )}`;
  return terms.every((term) => haystack.includes(term));
}

const MONEY = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

/**
 * Turns matched lines into the figures and the citations.
 *
 * Pure and exported so the arithmetic is tested without a database. "The last
 * price" is the most recent DATED line, not the highest or the average: it is
 * the question that was asked.
 */
export function summarizePriceHistory(
  query: string,
  lines: PriceHistoryLine[],
): PriceHistoryAnswer {
  const dated = [...lines].sort((a, b) => {
    if (!a.usedAt) return 1;
    if (!b.usedAt) return -1;
    return a.usedAt < b.usedAt ? 1 : -1;
  });
  const costs = lines
    .map((l) => l.materialCostPer)
    .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  const projectIds = new Set(
    lines.map((l) => l.projectId).filter((id): id is number => id != null),
  );
  const mostRecent = dated.find((l) => l.materialCostPer != null) ?? dated[0];

  const stats: PriceHistoryStats = {
    lineCount: lines.length,
    projectCount: projectIds.size,
    medianMaterialCost: median(costs),
    minMaterialCost: costs.length ? Math.min(...costs) : null,
    maxMaterialCost: costs.length ? Math.max(...costs) : null,
    lastMaterialCost: mostRecent?.materialCostPer ?? null,
    lastProjectName: mostRecent?.projectName ?? null,
    lastUsedAt: mostRecent?.usedAt ?? null,
  };

  const evidence: EvidenceItem[] = [];
  if (mostRecent?.projectName?.trim()) {
    evidence.push({
      label: "from",
      detail: mostRecent.projectName.trim(),
      ...(mostRecent.projectId != null
        ? { projectId: mostRecent.projectId }
        : {}),
      ...(mostRecent.quoteId != null ? { quoteId: mostRecent.quoteId } : {}),
      ...(mostRecent.usedAt ? { occurredAt: mostRecent.usedAt } : {}),
    });
  }
  if (projectIds.size > 0) {
    evidence.push({
      label: "used in",
      detail: `${projectIds.size} project${projectIds.size === 1 ? "" : "s"}`,
    });
  }
  if (
    stats.minMaterialCost != null &&
    stats.maxMaterialCost != null &&
    stats.maxMaterialCost > stats.minMaterialCost
  ) {
    evidence.push({
      label: "",
      detail: `${MONEY.format(stats.minMaterialCost)}–${MONEY.format(
        stats.maxMaterialCost,
      )} across ${
        projectIds.size > 1
          ? `${projectIds.size} projects`
          : `${costs.length} line${costs.length === 1 ? "" : "s"}`
      }`,
    });
  }

  return { query, stats, lines: dated, evidence };
}

/**
 * Every historical fixture line matching a description, newest first.
 *
 * One select, grouped and matched in memory for the same reason
 * `fixtureSuggestionService` does it: the matching rule has to agree exactly
 * with the sheet's, and it lives in TypeScript rather than in SQL.
 *
 * @param limit How many lines to quote back. The caller is an AI answer, so
 *   this is a token budget as much as a page size.
 */
export async function queryPriceHistory(
  description: string,
  options: { limit?: number; excludeQuoteId?: number } = {},
): Promise<PriceHistoryAnswer> {
  const limit = Math.min(Math.max(options.limit ?? 12, 1), 50);
  const query = String(description ?? "").trim();
  if (!query) return summarizePriceHistory(query, []);

  const { getDb } = await import("@/server/dbHandle");
  const { lineItems, projects, quotes } = await import("@/server/db/schema");
  const { and, eq, ne } = await import("drizzle-orm");
  const db = await getDb();

  const rows = await db
    .select({
      lineItemId: lineItems.id,
      description: lineItems.description,
      ledRetrofit: lineItems.ledRetrofit,
      qty: lineItems.qty,
      materialCostPer: lineItems.materialCostPer,
      laborMinutesPerFixture: lineItems.laborMinutesPerFixture,
      wattsBefore: lineItems.wattsBefore,
      wattsAfter: lineItems.wattsAfter,
      usedAt: lineItems.createdAt,
      quoteId: quotes.id,
      quoteNumber: quotes.quoteNumber,
      projectId: projects.id,
      projectName: projects.name,
    })
    .from(lineItems)
    // LEFT joins: a line whose project was deleted still records what was
    // charged; it just cannot be cited by name, and the caller says so.
    .leftJoin(quotes, eq(quotes.id, lineItems.quoteId))
    .leftJoin(projects, eq(projects.id, quotes.projectId))
    .where(
      options.excludeQuoteId != null
        ? and(
            eq(lineItems.kind, "fixture"),
            ne(lineItems.quoteId, options.excludeQuoteId),
          )
        : eq(lineItems.kind, "fixture"),
    );

  const matched: PriceHistoryLine[] = rows
    .filter((row) =>
      matchesQuery(query, {
        description: row.description ?? "",
        ledRetrofit: row.ledRetrofit,
      }),
    )
    .map((row) => ({
      lineItemId: row.lineItemId,
      projectId: row.projectId ?? null,
      quoteId: row.quoteId ?? null,
      projectName: row.projectName ?? null,
      quoteNumber: row.quoteNumber ?? null,
      usedAt:
        row.usedAt instanceof Date
          ? row.usedAt.toISOString()
          : row.usedAt
            ? String(row.usedAt)
            : null,
      description: row.description ?? "",
      ledRetrofit: row.ledRetrofit ?? null,
      qty: row.qty ?? 0,
      materialCostPer:
        row.materialCostPer != null ? Number(row.materialCostPer) : null,
      // A numeric column arrives as a string; the answer quotes it as a
      // number of minutes, so coerce at the boundary rather than letting
      // "62.40" reach the model.
      laborMinutesPerFixture:
        row.laborMinutesPerFixture != null
          ? Number(row.laborMinutesPerFixture)
          : null,
      wattsBefore: row.wattsBefore ?? null,
      wattsAfter: row.wattsAfter ?? null,
    }));

  const answer = summarizePriceHistory(query, matched);
  return { ...answer, lines: answer.lines.slice(0, limit) };
}
