/**
 * Company knowledge (historical Lumen learnings, immutable) and the
 * append-only current Candela practice versions mapped to them. Free text
 * here never changes a calculation.
 */
import { createServerFn } from "@tanstack/react-start";
import type { PracticeStatus } from "@/lib/company/practices";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

const STATUSES: PracticeStatus[] = [
  "implemented",
  "partial",
  "not_implemented",
  "background",
];

export const getCompanyKnowledge = createServerFn({ method: "GET" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view company knowledge");
    const {
      ensureKnowledge,
      ensureDefaults,
      latestDefaults,
      AUTOMATIC_IMPORT,
    } = await import("@/server/company/ensure");
    const actor = AUTOMATIC_IMPORT;
    const imp = await ensureKnowledge(actor);
    await ensureDefaults(actor);
    const { effectiveFor } = await import("@/lib/company/settingsMap");
    const { db, S, eq, asc, inArray } = await deps();
    const items = await db
      .select()
      .from(S.companyKnowledgeItems)
      .where(eq(S.companyKnowledgeItems.importId, imp.importId))
      .orderBy(asc(S.companyKnowledgeItems.position));
    const practices = items.length
      ? await db
          .select()
          .from(S.companyPractices)
          .where(
            inArray(
              S.companyPractices.knowledgeExternalId,
              items.map((i) => i.externalId),
            ),
          )
          .orderBy(asc(S.companyPractices.version))
      : [];
    const defaults = await latestDefaults();
    const values = defaults ? JSON.parse(defaults.values) : null;
    const [source] = await db
      .select({
        id: S.companySourceImports.id,
        sha256: S.companySourceImports.sha256,
        sourceName: S.companySourceImports.sourceName,
        createdAt: S.companySourceImports.createdAt,
        raw: S.companySourceImports.raw,
      })
      .from(S.companySourceImports)
      .where(eq(S.companySourceImports.id, imp.importId));
    const parsedTop = JSON.parse(source.raw) as {
      _note?: string;
      calls: string[];
    };
    const sections: { id: string; title: string; intro: string }[] = [];
    for (const i of items)
      if (!sections.some((s) => s.id === i.sectionId))
        sections.push({
          id: i.sectionId,
          title: i.sectionTitle,
          intro: i.sectionIntro,
        });
    return {
      source: {
        sha256: source.sha256,
        sourceName: source.sourceName,
        importedAt: source.createdAt.toISOString(),
        note: parsedTop._note ?? "",
        calls: parsedTop.calls,
      },
      defaultsVersion: defaults?.version ?? null,
      sections,
      items: items.map((i) => {
        const keys = JSON.parse(i.settingsKeys) as string[];
        return {
          externalId: i.externalId,
          sectionId: i.sectionId,
          title: i.title,
          learned: i.learned,
          quote: i.quote,
          source: i.source,
          callDate: i.callDate,
          timecode: i.timecode,
          lumenStatus: i.lumenStatus,
          lumenUsed: i.lumenUsed,
          lumenWhere: i.lumenWhere,
          settingsKeys: keys,
          effective: effectiveFor(keys, values),
          versions: practices
            .filter((p) => p.knowledgeExternalId === i.externalId)
            .map((p) => ({
              ...p,
              createdAt: p.createdAt.toISOString(),
            })),
        };
      }),
    };
  },
);

export type PracticeInput = {
  requestId: string;
  knowledgeExternalId: string;
  baseVersion: number;
  status: PracticeStatus;
  verificationScope: string;
  location: string;
  explanation: string;
  linkPath: string | null;
  effectiveDate: string;
  owner: string | null;
  reviewer: string | null;
  reason: string;
};

const text = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, max) : null;
};

export function validatePractice(x: PracticeInput) {
  if (!STATUSES.includes(x.status)) throw new Error("Choose a status.");
  const reason = text(x.reason, 2000);
  if (!reason) throw new Error("A reason for the change is required.");
  const verificationScope = text(x.verificationScope, 1000);
  const location = text(x.location, 2000);
  const explanation = text(x.explanation, 4000);
  if (!verificationScope || !location || !explanation)
    throw new Error("Verification, location and explanation are required.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.effectiveDate ?? ""))
    throw new Error("Effective date must be YYYY-MM-DD.");
  const linkPath = text(x.linkPath, 200);
  if (linkPath && !/^\/[A-Za-z0-9/_#.-]*$/.test(linkPath))
    throw new Error("Link must be an app path starting with /.");
  return {
    status: x.status,
    verificationScope,
    location,
    explanation,
    linkPath,
    effectiveDate: x.effectiveDate,
    owner: text(x.owner, 120),
    reviewer: text(x.reviewer, 120),
    reason,
  };
}

/** Appends a new practice version (the historical record is never edited). */
export const addPracticeVersion = createServerFn({ method: "POST" })
  .inputValidator((input: PracticeInput) => input)
  .handler(async ({ data }) => {
    const { sessionActor, validRequestId } = await import("@/server/cellEdits");
    const actor = await sessionActor("change company practices");
    const requestId = validRequestId(data.requestId);
    const v = validatePractice(data);
    const { db, S, eq, max } = await deps();
    const [dup] = await db
      .select()
      .from(S.companyPractices)
      .where(eq(S.companyPractices.requestId, requestId));
    if (dup) return { status: "duplicate" as const, version: dup.version };
    const [k] = await db
      .select({ id: S.companyKnowledgeItems.id })
      .from(S.companyKnowledgeItems)
      .where(eq(S.companyKnowledgeItems.externalId, data.knowledgeExternalId))
      .limit(1);
    if (!k) throw new Error("That knowledge record does not exist.");
    const [{ m }] = await db
      .select({ m: max(S.companyPractices.version) })
      .from(S.companyPractices)
      .where(
        eq(S.companyPractices.knowledgeExternalId, data.knowledgeExternalId),
      );
    const current = m ?? 0;
    if (current !== data.baseVersion)
      throw new Error(
        `This practice was changed (now version ${current}) after you opened it. Nothing was saved — reload and try again.`,
      );
    try {
      const [row] = await db
        .insert(S.companyPractices)
        .values({
          knowledgeExternalId: data.knowledgeExternalId,
          version: current + 1,
          ...v,
          requestId,
          actorKey: actor.id,
          actorName: actor.name,
        })
        .returning();
      return { status: "saved" as const, version: row.version };
    } catch (e) {
      if (/company_practices_ver_idx|duplicate key/.test(String(e)))
        throw new Error(
          "Someone else saved a new version at the same moment. Nothing was saved — reload and try again.",
        );
      throw e;
    }
  });
