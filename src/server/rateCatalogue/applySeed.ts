/**
 * Server-only: upsert parsed rate-catalogue seed rows. Kept out of the
 * service module so no database code is reachable from the browser bundle.
 */
import "@tanstack/react-start/server-only";
import type { ImportReport } from "@/lib/rateCatalogue/importReport";
import type { ParsedSeed } from "@/lib/rateCatalogue/seedParse";

export type { ImportReport };

const BATCH = 500;

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

const CATALOGUE_FIELDS = [
  "sourceId",
  "section",
  "description",
  "unit",
  "originalUnit",
  "unitsInBasis",
  "materialRate",
  "laborHours",
  "laborDollars",
  "directRate",
  "editionYear",
  "rateType",
  "rateClass",
  "crewCode",
  "pageRef",
  "assumptions",
  "sourceAudit",
  "status",
] as const;

const SOURCE_FIELDS = [
  "title",
  "editionYear",
  "rateType",
  "fileName",
  "notes",
] as const;

function same(a: unknown, b: unknown): boolean {
  if ((a === null || a === undefined) && (b === null || b === undefined))
    return true;
  if (typeof a === "number" || typeof b === "number")
    return a !== null && b !== null && Number(a) === Number(b);
  return a === b;
}

function changed<T extends object>(
  fields: readonly (keyof T & string)[],
  existing: object,
  next: T,
): Partial<T> | null {
  const patch: Partial<T> = {};
  let any = false;
  const old = existing as Record<string, unknown>;
  for (const f of fields)
    if (!same(old[f], next[f])) {
      patch[f] = next[f];
      any = true;
    }
  return any ? patch : null;
}

/**
 * Upsert parsed seed rows by natural key (`code`, `item_code`), 500 at a time.
 * Only rows whose values differ are written, so a second run changes nothing.
 */
export async function applySeed(seed: ParsedSeed): Promise<ImportReport> {
  const { db, S, eq, inArray } = await deps();
  const skippedReasons = { ...seed.skipped };
  const bump = (r: string) => {
    skippedReasons[r] = (skippedReasons[r] ?? 0) + 1;
  };
  const report: ImportReport = {
    rowsRead: seed.rowsRead,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    skippedReasons,
    sources: { inserted: 0, updated: 0, unchanged: 0 },
    crosswalk: { inserted: 0, unchanged: 0, skipped: 0 },
  };

  // Sources.
  if (seed.sources.length) {
    const existing = await db
      .select()
      .from(S.rateSources)
      .where(
        inArray(
          S.rateSources.code,
          seed.sources.map((s) => s.code),
        ),
      );
    const byCode = new Map(existing.map((s) => [s.code, s]));
    const fresh = seed.sources.filter((s) => !byCode.has(s.code));
    if (fresh.length) {
      await db.insert(S.rateSources).values(fresh);
      report.sources.inserted = fresh.length;
    }
    for (const s of seed.sources) {
      const old = byCode.get(s.code);
      if (!old) continue;
      const patch = changed(SOURCE_FIELDS, old, s);
      if (!patch) {
        report.sources.unchanged++;
        continue;
      }
      await db
        .update(S.rateSources)
        .set(patch)
        .where(eq(S.rateSources.id, old.id));
      report.sources.updated++;
    }
  }
  const sourceRows = await db
    .select({ id: S.rateSources.id, code: S.rateSources.code })
    .from(S.rateSources);
  const sourceId = new Map(sourceRows.map((s) => [s.code, s.id]));

  // Catalogue, in batches of 500.
  for (let i = 0; i < seed.catalogue.length; i += BATCH) {
    const batch = seed.catalogue.slice(i, i + BATCH);
    const existing = await db
      .select()
      .from(S.rateCatalogue)
      .where(
        inArray(
          S.rateCatalogue.itemCode,
          batch.map((r) => r.itemCode),
        ),
      );
    const byCode = new Map(existing.map((r) => [r.itemCode, r]));
    const inserts: (typeof S.rateCatalogue.$inferInsert)[] = [];
    for (const r of batch) {
      const sid = sourceId.get(r.sourceCode);
      if (sid === undefined) {
        bump(`unknown source "${r.sourceCode}"`);
        report.skipped++;
        continue;
      }
      const { sourceCode: _code, ...rest } = r;
      const next = { ...rest, sourceId: sid };
      const old = byCode.get(r.itemCode);
      if (!old) {
        inserts.push(next);
        continue;
      }
      const patch = changed(CATALOGUE_FIELDS, old, next);
      if (!patch) {
        report.unchanged++;
        continue;
      }
      await db
        .update(S.rateCatalogue)
        .set(patch)
        .where(eq(S.rateCatalogue.id, old.id));
      report.updated++;
    }
    if (inserts.length) {
      await db.insert(S.rateCatalogue).values(inserts);
      report.inserted += inserts.length;
    }
  }
  report.skipped += Object.entries(seed.skipped).reduce((n, [, c]) => n + c, 0);

  // Crosswalk seed: insert once, keyed by its content.
  if (seed.crosswalk.length) {
    const codes = [...new Set(seed.crosswalk.map((c) => c.itemCode))];
    const items: { id: number; itemCode: string }[] = [];
    for (let i = 0; i < codes.length; i += BATCH) {
      items.push(
        ...(await db
          .select({
            id: S.rateCatalogue.id,
            itemCode: S.rateCatalogue.itemCode,
          })
          .from(S.rateCatalogue)
          .where(inArray(S.rateCatalogue.itemCode, codes.slice(i, i + BATCH)))),
      );
    }
    const itemId = new Map(items.map((r) => [r.itemCode, r.id]));
    const existing = await db.select().from(S.rateCrosswalk);
    const key = (c: {
      catalogueItemId: number;
      sampleDescription: string | null;
      takeoffRowId: string | null;
    }) =>
      `${c.catalogueItemId}|${c.sampleDescription ?? ""}|${c.takeoffRowId ?? ""}`;
    const seen = new Set(existing.map(key));
    const projects = await db.select({ id: S.projects.id }).from(S.projects);
    const projectIds = new Set(projects.map((p) => p.id));
    for (const c of seed.crosswalk) {
      const id = itemId.get(c.itemCode);
      if (id === undefined) {
        bump(`crosswalk: unknown catalogue item "${c.itemCode}"`);
        report.crosswalk.skipped++;
        continue;
      }
      const row = {
        projectId:
          c.projectId !== null && projectIds.has(c.projectId)
            ? c.projectId
            : null,
        takeoffRowId: c.takeoffRowId,
        sampleDescription: c.sampleDescription,
        catalogueItemId: id,
        matchClass: c.matchClass,
        note: c.note,
        reviewedBy: c.reviewedBy,
        reviewedAt: c.reviewedAt,
      };
      if (seen.has(key(row))) {
        report.crosswalk.unchanged++;
        continue;
      }
      seen.add(key(row));
      await db.insert(S.rateCrosswalk).values(row);
      report.crosswalk.inserted++;
    }
  }
  return report;
}
