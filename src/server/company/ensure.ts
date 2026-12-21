/**
 * Server-only, idempotent, non-destructive imports of the historical
 * company knowledge and company defaults. Safe to call on every page load:
 * unique indexes (kind+sha, import+externalId, practice version/requestId,
 * defaults version/requestId) make concurrent or repeated runs no-ops.
 */
import { loadSource, type SourceKind } from "./sources";

export type ImportActor = { key: string | null; name: string | null };

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

/** Returns the import row for this exact source (inserting it once). */
export async function ensureSourceImport(
  kind: SourceKind,
  actor: ImportActor,
  result: unknown = {},
) {
  const src = await loadSource(kind);
  const { db, S, and, eq } = await deps();
  const [ins] = await db
    .insert(S.companySourceImports)
    .values({
      kind,
      sourceName: src.sourceName,
      sha256: src.sha,
      byteLength: src.byteLength,
      raw: src.raw,
      result: JSON.stringify(result),
      actorKey: actor.key,
      actorName: actor.name,
    })
    .onConflictDoNothing()
    .returning();
  if (ins) return { row: ins, created: true, src };
  const [row] = await db
    .select()
    .from(S.companySourceImports)
    .where(
      and(
        eq(S.companySourceImports.kind, kind),
        eq(S.companySourceImports.sha256, src.sha),
      ),
    );
  return { row, created: false, src };
}

export async function ensureKnowledge(actor: ImportActor) {
  const { parseLearnings } = await import("@/lib/company/learnings");
  const { INITIAL_PRACTICES, INITIAL_PRACTICE_DATE, INITIAL_PRACTICE_REASON } =
    await import("@/lib/company/practices");
  const { row, created, src } = await ensureSourceImport("learnings", actor);
  const parsed = parseLearnings(src.raw);
  const { db, S, eq, inArray } = await deps();
  const items = await db
    .insert(S.companyKnowledgeItems)
    .values(
      parsed.items.map((it) => ({
        importId: row.id,
        externalId: it.id,
        position: it.position,
        sectionId: it.section.id,
        sectionTitle: it.section.title,
        sectionIntro: it.section.intro,
        title: it.title,
        learned: it.learned,
        quote: it.quote,
        source: it.source,
        callDate: it.callDate,
        timecode: it.timecode,
        settingsKeys: JSON.stringify(it.settings),
        lumenWhere: it.where,
        lumenStatus: it.status,
        lumenUsed: it.used,
        raw: it.raw,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: S.companyKnowledgeItems.id });
  const ids = parsed.items.map((i) => i.id);
  const have = await db
    .select({ k: S.companyPractices.knowledgeExternalId })
    .from(S.companyPractices)
    .where(inArray(S.companyPractices.knowledgeExternalId, ids));
  const haveSet = new Set(have.map((h) => h.k));
  const missing = ids.filter((id) => !haveSet.has(id) && INITIAL_PRACTICES[id]);
  let practices = 0;
  if (missing.length) {
    const res = await db
      .insert(S.companyPractices)
      .values(
        missing.map((id) => ({
          knowledgeExternalId: id,
          version: 1,
          ...INITIAL_PRACTICES[id],
          effectiveDate: INITIAL_PRACTICE_DATE,
          owner: null,
          reviewer: null,
          reason: INITIAL_PRACTICE_REASON,
          requestId: `seed-practice-${id}-v1`,
          actorKey: actor.key,
          actorName: actor.name,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: S.companyPractices.id });
    practices = res.length;
  }
  if (created)
    await db
      .update(S.companySourceImports)
      .set({
        result: JSON.stringify({
          items: parsed.items.length,
          sections: parsed.sections.length,
          calls: parsed.calls.length,
        }),
      })
      .where(eq(S.companySourceImports.id, row.id));
  return {
    importId: row.id,
    importCreated: created,
    itemsInserted: items.length,
    practicesSeeded: practices,
  };
}

export async function latestDefaults() {
  const { db, S, eq, desc } = await deps();
  const [v] = await db
    .select()
    .from(S.companyDefaultVersions)
    .where(eq(S.companyDefaultVersions.workspaceKey, "default"))
    .orderBy(desc(S.companyDefaultVersions.version))
    .limit(1);
  return v ?? null;
}

export async function ensureDefaults(actor: ImportActor) {
  const { valuesFromLegacyDefaults } = await import(
    "@/lib/company/settingsMap"
  );
  const { row, src } = await ensureSourceImport("defaults", actor);
  const { values, unmapped } = valuesFromLegacyDefaults(src.raw);
  const { db, S, eq } = await deps();
  if (row.result === "{}")
    await db
      .update(S.companySourceImports)
      .set({
        result: JSON.stringify({
          mapped: Object.keys(values).length,
          unmapped,
        }),
      })
      .where(eq(S.companySourceImports.id, row.id));
  if (await latestDefaults()) return { versionCreated: false };
  const res = await db
    .insert(S.companyDefaultVersions)
    .values({
      workspaceKey: "default",
      version: 1,
      values: JSON.stringify(values),
      source: `${src.sourceName} sha256:${src.sha} (import #${row.id}, preset candela)`,
      reason:
        "Initial company defaults imported from the historical Lumen defaults file.",
      requestId: "seed-company-defaults-v1",
      actorKey: actor.key,
      actorName: actor.name,
    })
    .onConflictDoNothing()
    .returning({ id: S.companyDefaultVersions.id });
  return { versionCreated: res.length > 0 };
}

/**
 * Automatic first-load imports are not a person's action, so they carry no
 * actor (shown as "automatic import"); explicit imports use the session.
 */
export const AUTOMATIC_IMPORT: ImportActor = { key: null, name: null };
