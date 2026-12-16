/**
 * src/services/ai/capabilities/lineMatching.ts
 *
 * Turning what the model SAID it was editing into a row that actually exists.
 *
 * Moved here (from `lumenProposer`) unchanged, because every line-targeted
 * capability needs it and the registry must not import the proposer that
 * imports the registry. `lumenProposer` re-exports these so existing callers
 * and their tests are untouched.
 */

export type FixtureLineRef = {
  id: number;
  description: string;
  ledRetrofit: string | null;
};

export function toFiniteNumber(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Jaccard-style token overlap, 0..1 — used to fuzzy-match a hallucinated/missing id by description */
export function tokenOverlapScore(a: string, b: string): number {
  const ta = new Set(normalizeText(a).split(" ").filter(Boolean));
  const tb = new Set(normalizeText(b).split(" ").filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.max(ta.size, tb.size);
}

export function findBestMatchingItem(
  description: string,
  items: FixtureLineRef[],
): { id: number; score: number } | null {
  if (!description.trim()) return null;
  let best: { id: number; score: number } | null = null;
  for (const item of items) {
    const score = Math.max(
      tokenOverlapScore(description, item.description),
      item.ledRetrofit ? tokenOverlapScore(description, item.ledRetrofit) : 0,
    );
    if (!best || score > best.score) best = { id: item.id, score };
  }
  return best;
}

/**
 * Resolves the real line item id for an op:
 *   1. Use the model's id if it actually exists on this quote.
 *   2. Otherwise fuzzy-match lineDescription against current fixture/equipment
 *      descriptions (handles hallucinated/stale ids).
 *   3. Otherwise the op is dropped (with a warning) rather than silently
 *      no-op'd against a nonexistent row.
 */
export function resolveLineItemId(
  idFromModel: number | null,
  lineDescription: string,
  items: FixtureLineRef[],
  warnings: string[],
): number | null {
  if (idFromModel != null && items.some((l) => l.id === idFromModel)) {
    return idFromModel;
  }
  const best = findBestMatchingItem(lineDescription, items);
  if (best && best.score >= 0.34) return best.id;
  warnings.push(
    `couldn't find "${lineDescription || idFromModel || "that item"}" on this quote — skipped`,
  );
  return null;
}
