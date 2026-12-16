/** Load the shared rate catalogue as a token index for row matching. */
import { buildCatalogueIndex } from "@/lib/takeoff/catalogueRates";

let cache: {
  at: number;
  index: ReturnType<typeof buildCatalogueIndex>;
} | null = null;
const TTL_MS = 5 * 60_000;

/** Cached for a few minutes: the catalogue is read-only reference data. */
export async function loadCatalogueIndex() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.index;
  const index = await readCatalogueIndex();
  cache = { at: Date.now(), index };
  return index;
}

async function readCatalogueIndex() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const d = await getDb();
  const rows = await d
    .select({
      id: S.rateCatalogue.id,
      itemCode: S.rateCatalogue.itemCode,
      section: S.rateCatalogue.section,
      description: S.rateCatalogue.description,
      unit: S.rateCatalogue.unit,
      materialRate: S.rateCatalogue.materialRate,
      laborHours: S.rateCatalogue.laborHours,
      editionYear: S.rateCatalogue.editionYear,
      rateType: S.rateCatalogue.rateType,
      pageRef: S.rateCatalogue.pageRef,
      sourceCode: S.rateSources.code,
      sourceTitle: S.rateSources.title,
    })
    .from(S.rateCatalogue)
    .innerJoin(S.rateSources, eq(S.rateSources.id, S.rateCatalogue.sourceId));
  // Same description + unit from several editions: keep only the latest.
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const key = `${r.description.replace(/\s+/g, "").toLowerCase()}|${(r.unit ?? "").toUpperCase()}`;
    const prev = latest.get(key);
    if (
      !prev ||
      (r.editionYear ?? 0) > (prev.editionYear ?? 0) ||
      ((r.editionYear ?? 0) === (prev.editionYear ?? 0) && r.id > prev.id)
    )
      latest.set(key, r);
  }
  return buildCatalogueIndex(
    [...latest.values()].map((r) => ({ ...r, rateType: r.rateType ?? null })),
  );
}
