/**
 * Server-only: preview/apply of the historical supplier list. Creates
 * company supplier records and per-package preferences only — sends no
 * email and creates no quotes. "Candela Systems Corporation" is stored as
 * import provenance only (branding is untouched).
 */
import type { SupplierPlan } from "@/lib/company/suppliers";
import { ensureSourceImport, type ImportActor } from "./ensure";
import { loadSource } from "./sources";

const WS = "default";

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

export async function planSuppliers(): Promise<{
  plan: SupplierPlan;
  alreadyImported: boolean;
  company: string;
  emptyPackages: string[];
}> {
  const { parseSuppliers, planSupplierImport } = await import(
    "@/lib/company/suppliers"
  );
  const src = await loadSource("suppliers");
  const parsed = parseSuppliers(src.raw);
  const { db, S, and, eq } = await deps();
  const sups = await db
    .select({
      id: S.vendorSuppliers.id,
      name: S.vendorSuppliers.name,
      normalizedName: S.vendorSuppliers.normalizedName,
      origin: S.vendorSuppliers.origin,
      externalId: S.vendorSuppliers.externalId,
    })
    .from(S.vendorSuppliers)
    .where(eq(S.vendorSuppliers.workspaceKey, WS));
  const prefs = await db
    .select()
    .from(S.vendorSupplierPreferences)
    .where(eq(S.vendorSupplierPreferences.workspaceKey, WS));
  const [imp] = await db
    .select({ id: S.companySourceImports.id })
    .from(S.companySourceImports)
    .where(
      and(
        eq(S.companySourceImports.kind, "suppliers"),
        eq(S.companySourceImports.sha256, src.sha),
      ),
    );
  return {
    plan: planSupplierImport(parsed, sups, prefs),
    alreadyImported: !!imp,
    company: parsed.company,
    emptyPackages: parsed.emptyPackages,
  };
}

/**
 * Applies the plan. Once this exact source has been imported, a rerun is a
 * no-op (so a preference a user removed is not resurrected) unless `force`
 * (tests / explicit re-apply), which still never overwrites user data.
 */
export async function applySuppliers(
  actor: ImportActor,
  opts: { force?: boolean } = {},
) {
  const first = await planSuppliers();
  if (first.alreadyImported && !opts.force)
    return { status: "already_imported" as const, ...summary(first.plan) };
  const { plan } = first;
  const { db, S, eq, and, sql } = await deps();
  const ids = new Map<string, number>();
  for (const s of plan.suppliers) {
    if (s.action === "create") {
      const [row] = await db
        .insert(S.vendorSuppliers)
        .values({
          workspaceKey: WS,
          name: s.name,
          normalizedName: s.normalizedName,
          packageTypes: JSON.stringify(s.packageTypes),
          contacts: JSON.stringify(s.contact ? [{ name: s.contact }] : []),
          email: s.email,
          phone: s.phone,
          origin: "seed",
          externalId: s.externalId,
          sourceRaw: s.sourceRaw,
          createdByKey: actor.key,
        })
        .onConflictDoNothing()
        .returning({ id: S.vendorSuppliers.id });
      if (row) ids.set(s.normalizedName, row.id);
      else {
        // Created concurrently: link instead.
        const [e] = await db
          .select({ id: S.vendorSuppliers.id })
          .from(S.vendorSuppliers)
          .where(
            and(
              eq(S.vendorSuppliers.workspaceKey, WS),
              eq(S.vendorSuppliers.normalizedName, s.normalizedName),
            ),
          );
        ids.set(s.normalizedName, e.id);
      }
    } else if (s.existingId !== null) {
      ids.set(s.normalizedName, s.existingId);
      if (s.action === "link")
        // Only empty provenance fields are filled; user data is untouched.
        await db
          .update(S.vendorSuppliers)
          .set({
            externalId: sql`COALESCE(${S.vendorSuppliers.externalId}, ${s.externalId})`,
            sourceRaw: sql`COALESCE(${S.vendorSuppliers.sourceRaw}, ${s.sourceRaw})`,
          })
          .where(eq(S.vendorSuppliers.id, s.existingId));
    }
  }
  for (const p of plan.preferences) {
    const sid = ids.get(p.normalizedName);
    if (sid === undefined) continue;
    if (p.action === "create")
      await db
        .insert(S.vendorSupplierPreferences)
        .values({
          workspaceKey: WS,
          supplierId: sid,
          packageType: p.packageType,
          rank: p.rank,
          note: p.note,
          origin: "seed",
          externalId: p.externalId,
          sourceRaw: p.sourceRaw,
        })
        .onConflictDoNothing();
    else if (p.action === "update" && p.existingId !== null)
      await db
        .update(S.vendorSupplierPreferences)
        .set({
          rank: p.rank,
          note: p.note,
          revision: sql`${S.vendorSupplierPreferences.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(S.vendorSupplierPreferences.id, p.existingId),
            eq(S.vendorSupplierPreferences.userEdited, false),
          ),
        );
  }
  const result = {
    company: first.company,
    provenanceOnly: true,
    ...summary(plan),
  };
  await ensureSourceImport("suppliers", actor, result);
  return { status: "applied" as const, ...summary(plan) };
}

function summary(plan: SupplierPlan) {
  return {
    created: plan.counts.created,
    linked: plan.counts.linked,
    unchanged: plan.counts.unchanged,
    conflicts: plan.conflicts,
    preferences: plan.counts.preferences,
  };
}
