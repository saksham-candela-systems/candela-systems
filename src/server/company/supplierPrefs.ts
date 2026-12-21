/**
 * Server-only: company per-package supplier preferences (rank order). A
 * company preference is a proposal only — the project's own supplier
 * selection always wins.
 */

export type CompanyPreference = {
  id: number;
  supplierId: number;
  supplierName: string;
  packageType: string;
  rank: number;
  note: string | null;
  origin: "user" | "seed";
  userEdited: boolean;
  revision: number;
  contactComplete: boolean;
  active: boolean;
};

export const contactComplete = (s: {
  email: string | null;
  phone: string | null;
  contacts: string;
}) => {
  let named = false;
  try {
    named = (JSON.parse(s.contacts) as { name?: string | null }[]).some(
      (c) => !!c?.name,
    );
  } catch {
    named = false;
  }
  return !!s.email && named;
};

export async function companyPreferencesFor(
  packageType?: string | null,
): Promise<CompanyPreference[]> {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const { and, asc, eq } = await import("drizzle-orm");
  const db = await getDb();
  const rows = await db
    .select({ p: S.vendorSupplierPreferences, s: S.vendorSuppliers })
    .from(S.vendorSupplierPreferences)
    .innerJoin(
      S.vendorSuppliers,
      eq(S.vendorSuppliers.id, S.vendorSupplierPreferences.supplierId),
    )
    .where(
      and(
        eq(S.vendorSupplierPreferences.workspaceKey, "default"),
        packageType
          ? eq(S.vendorSupplierPreferences.packageType, packageType)
          : undefined,
      ),
    )
    .orderBy(
      asc(S.vendorSupplierPreferences.packageType),
      asc(S.vendorSupplierPreferences.rank),
      asc(S.vendorSupplierPreferences.id),
    );
  return rows.map(({ p, s }) => ({
    id: p.id,
    supplierId: s.id,
    supplierName: s.name,
    packageType: p.packageType,
    rank: p.rank,
    note: p.note,
    origin: p.origin,
    userEdited: p.userEdited,
    revision: p.revision,
    contactComplete: contactComplete(s),
    active: s.active,
  }));
}
