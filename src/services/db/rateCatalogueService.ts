/**
 * Shared rate catalogue — workspace-wide reference rates.
 *
 * Read by every signed-in workspace member (no ownerKey filtering). The
 * catalogue and its sources are read-only reference data, written only by
 * the one-time seed import. Catalogue rates are historical or sample
 * estimating inputs, not supplier quotations, and are already per ONE unit.
 */
import { createServerFn } from "@tanstack/react-start";

const MAX_UPLOAD_BYTES = 60 * 1024 * 1024;

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

export type { ImportReport } from "@/lib/rateCatalogue/importReport";

/**
 * One-time seeding: upload the workbook (sheets "Sources" + "Rate catalogue")
 * and/or the JSON exports (rate_sources, rate_catalogue, crosswalk_seed).
 */
export const importRateCatalogue = createServerFn({ method: "POST" })
  .inputValidator((input: FormData) => {
    if (!(input instanceof FormData)) throw new Error("Upload a file.");
    return input;
  })
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("import the rate catalogue");
    const P = await import("@/lib/rateCatalogue/seedParse");
    const files = data
      .getAll("files")
      .filter((f): f is File => typeof f !== "string");
    if (!files.length) throw new Error("Choose at least one file.");
    const seed = P.emptySeed();
    // Sources first, then catalogue, then crosswalk — order matters for FKs.
    const rank = (n: string) =>
      /crosswalk/i.test(n) ? 2 : /source/i.test(n) ? 0 : 1;
    for (const f of [...files].sort((a, b) => rank(a.name) - rank(b.name))) {
      if (f.size > MAX_UPLOAD_BYTES)
        throw new Error(`“${f.name}” is larger than 60 MB.`);
      const name = f.name.toLowerCase();
      if (name.endsWith(".xlsx") || name.endsWith(".xlsm"))
        await P.parseWorkbook(new Uint8Array(await f.arrayBuffer()), seed);
      else if (name.endsWith(".json"))
        P.parseJsonFile(name, await f.text(), seed);
      else throw new Error(`“${f.name}” is not an .xlsx or .json file.`);
    }
    P.dedupe(seed);
    const { applySeed } = await import("@/server/rateCatalogue/applySeed");
    return applySeed(seed);
  });

// ─── Browsing ──────────────────────────────────────────────────────────────

export type CatalogueQuery = {
  search?: string;
  sourceId?: number | null;
  section?: string | null;
  unit?: string | null;
  editionYear?: number | null;
  page?: number;
  pageSize?: number;
};

export const listRateCatalogue = createServerFn({ method: "GET" })
  .inputValidator((input: CatalogueQuery) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view the rate catalogue");
    const { db, S, and, eq, ilike, asc, count, sql } = await deps();
    const pageSize = Math.min(Math.max(data.pageSize ?? 50, 10), 200);
    const page = Math.max(data.page ?? 1, 1);
    const conds = [];
    const q = data.search?.trim();
    if (q) {
      const terms = q.split(/\s+/).filter(Boolean).slice(0, 8);
      for (const t of terms) {
        const like = `%${t.replace(/[%_\\]/g, "\\$&")}%`;
        conds.push(
          sql`(${ilike(S.rateCatalogue.description, like)} or ${ilike(S.rateCatalogue.itemCode, like)})`,
        );
      }
    }
    if (data.sourceId) conds.push(eq(S.rateCatalogue.sourceId, data.sourceId));
    if (data.section) conds.push(eq(S.rateCatalogue.section, data.section));
    if (data.unit) conds.push(eq(S.rateCatalogue.unit, data.unit));
    if (data.editionYear)
      conds.push(eq(S.rateCatalogue.editionYear, data.editionYear));
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ total }]] = await Promise.all([
      db
        .select({
          id: S.rateCatalogue.id,
          itemCode: S.rateCatalogue.itemCode,
          section: S.rateCatalogue.section,
          description: S.rateCatalogue.description,
          unit: S.rateCatalogue.unit,
          originalUnit: S.rateCatalogue.originalUnit,
          unitsInBasis: S.rateCatalogue.unitsInBasis,
          materialRate: S.rateCatalogue.materialRate,
          laborHours: S.rateCatalogue.laborHours,
          editionYear: S.rateCatalogue.editionYear,
          rateType: S.rateCatalogue.rateType,
          pageRef: S.rateCatalogue.pageRef,
          sourceCode: S.rateSources.code,
          sourceTitle: S.rateSources.title,
        })
        .from(S.rateCatalogue)
        .innerJoin(
          S.rateSources,
          eq(S.rateSources.id, S.rateCatalogue.sourceId),
        )
        .where(where)
        .orderBy(asc(S.rateCatalogue.itemCode))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ total: count() }).from(S.rateCatalogue).where(where),
    ]);
    return { rows, total: Number(total), page, pageSize };
  });

export const getRateCatalogueFilters = createServerFn({
  method: "GET",
}).handler(async () => {
  const { requireViewer } = await import("@/server/viewer");
  await requireViewer("view the rate catalogue");
  const { db, S, asc, count, isNotNull } = await deps();
  const [sources, sections, units, editions, [{ total }]] = await Promise.all([
    db.select().from(S.rateSources).orderBy(asc(S.rateSources.code)),
    db
      .selectDistinct({ v: S.rateCatalogue.section })
      .from(S.rateCatalogue)
      .where(isNotNull(S.rateCatalogue.section))
      .orderBy(asc(S.rateCatalogue.section)),
    db
      .selectDistinct({ v: S.rateCatalogue.unit })
      .from(S.rateCatalogue)
      .where(isNotNull(S.rateCatalogue.unit))
      .orderBy(asc(S.rateCatalogue.unit)),
    db
      .selectDistinct({ v: S.rateCatalogue.editionYear })
      .from(S.rateCatalogue)
      .where(isNotNull(S.rateCatalogue.editionYear))
      .orderBy(asc(S.rateCatalogue.editionYear)),
    db.select({ total: count() }).from(S.rateCatalogue),
  ]);
  return {
    sources,
    sections: sections.map((s) => s.v as string),
    units: units.map((s) => s.v as string),
    editions: editions.map((s) => s.v as number),
    total: Number(total),
  };
});
