/**
 * Pure planner for the historical supplier list (suppliers.json): decides
 * which company suppliers / per-package preferences to create, link or
 * leave alone. Never overwrites user contacts, email, phone or notes, and a
 * blank source value never erases a user value. Sends nothing.
 */
import type { PackageType } from "@/lib/vendor/packages";

export const SUPPLIER_SOURCE_COMPANY_FIELD = "company";

export const normalizeSupplierName = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export const supplierExternalId = (name: string) =>
  `lumen-supplier:${normalizeSupplierName(name).replace(/ /g, "-")}`;
export const preferenceExternalId = (pkg: string, name: string) =>
  `lumen-pref:${pkg}:${normalizeSupplierName(name).replace(/ /g, "-")}`;

type SourceEntry = {
  name: string;
  contact: string;
  email: string;
  phone: string;
  note: string;
};

export type SourceSupplier = {
  name: string;
  normalizedName: string;
  externalId: string;
  packageTypes: PackageType[];
  contact: string | null;
  email: string | null;
  phone: string | null;
  sourceRaw: string;
};
export type SourcePreference = {
  packageType: PackageType;
  rank: number;
  normalizedName: string;
  name: string;
  note: string;
  externalId: string;
  sourceRaw: string;
};

export type ParsedSuppliers = {
  company: string;
  note: string;
  suppliers: SourceSupplier[];
  preferences: SourcePreference[];
  emptyPackages: string[];
};

const blank = (s: string | undefined) => (s?.trim() ? s.trim() : null);

export function parseSuppliers(raw: string): ParsedSuppliers {
  const j = JSON.parse(raw) as {
    _note?: string;
    company: string;
    packages: Record<string, SourceEntry[]>;
  };
  const sup = new Map<string, SourceSupplier & { entries: unknown[] }>();
  const preferences: SourcePreference[] = [];
  const emptyPackages: string[] = [];
  for (const [pkg, list] of Object.entries(j.packages)) {
    if (!list.length) emptyPackages.push(pkg);
    list.forEach((e, i) => {
      const n = normalizeSupplierName(e.name);
      const s = sup.get(n) ?? {
        name: e.name.trim(),
        normalizedName: n,
        externalId: supplierExternalId(e.name),
        packageTypes: [],
        contact: null,
        email: null,
        phone: null,
        sourceRaw: "",
        entries: [],
      };
      s.packageTypes.push(pkg as PackageType);
      s.contact ??= blank(e.contact);
      s.email ??= blank(e.email);
      s.phone ??= blank(e.phone);
      s.entries.push({ package: pkg, ...e });
      sup.set(n, s);
      preferences.push({
        packageType: pkg as PackageType,
        rank: i + 1,
        normalizedName: n,
        name: e.name.trim(),
        note: e.note,
        externalId: preferenceExternalId(pkg, e.name),
        sourceRaw: JSON.stringify(e),
      });
    });
  }
  const suppliers = [...sup.values()].map(({ entries, ...s }) => ({
    ...s,
    sourceRaw: JSON.stringify({ company: j.company, entries }),
  }));
  return {
    company: j.company,
    note: j._note ?? "",
    suppliers,
    preferences,
    emptyPackages,
  };
}

export type ExistingSupplier = {
  id: number;
  name: string;
  normalizedName: string;
  origin: "user" | "seed";
  externalId: string | null;
};
export type ExistingPreference = {
  id: number;
  supplierId: number;
  packageType: string;
  rank: number;
  note: string | null;
  userEdited: boolean;
  externalId: string | null;
};

export type SupplierPlan = {
  suppliers: (SourceSupplier & {
    action: "create" | "link" | "unchanged" | "conflict";
    existingId: number | null;
    reason?: string;
  })[];
  preferences: (SourcePreference & {
    action: "create" | "update" | "unchanged" | "conflict";
    existingId: number | null;
    reason?: string;
  })[];
  counts: {
    created: number;
    linked: number;
    unchanged: number;
    conflicts: number;
    preferences: { created: number; updated: number; unchanged: number };
  };
  conflicts: string[];
};

export function planSupplierImport(
  src: ParsedSuppliers,
  existing: ExistingSupplier[],
  prefs: ExistingPreference[],
): SupplierPlan {
  const byName = new Map(existing.map((s) => [s.normalizedName, s]));
  const conflicts: string[] = [];
  const suppliers = src.suppliers.map((s) => {
    const e = byName.get(s.normalizedName);
    if (!e) return { ...s, action: "create" as const, existingId: null };
    if (e.externalId === s.externalId)
      return { ...s, action: "unchanged" as const, existingId: e.id };
    if (!e.externalId)
      return { ...s, action: "link" as const, existingId: e.id };
    const reason = `Supplier "${e.name}" already carries another source id (${e.externalId}); left as is.`;
    conflicts.push(reason);
    return { ...s, action: "conflict" as const, existingId: e.id, reason };
  });
  const idOf = new Map(
    suppliers.map((s) => [s.normalizedName, s.existingId] as const),
  );
  const preferences = src.preferences.map((p) => {
    const sid = idOf.get(p.normalizedName) ?? null;
    const e =
      sid === null
        ? undefined
        : prefs.find(
            (x) => x.supplierId === sid && x.packageType === p.packageType,
          );
    if (!e) return { ...p, action: "create" as const, existingId: null };
    const same = e.rank === p.rank && e.note === p.note;
    if (same) return { ...p, action: "unchanged" as const, existingId: e.id };
    if (e.userEdited) {
      const reason = `${p.packageType}: preference for "${p.name}" was edited by a user (rank ${e.rank}); kept instead of the source rank ${p.rank}.`;
      conflicts.push(reason);
      return { ...p, action: "conflict" as const, existingId: e.id, reason };
    }
    return { ...p, action: "update" as const, existingId: e.id };
  });
  const n = (a: string, xs: { action: string }[]) =>
    xs.filter((x) => x.action === a).length;
  return {
    suppliers,
    preferences,
    conflicts,
    counts: {
      created: n("create", suppliers),
      linked: n("link", suppliers),
      unchanged: n("unchanged", suppliers),
      conflicts: conflicts.length,
      preferences: {
        created: n("create", preferences),
        updated: n("update", preferences),
        unchanged: n("unchanged", preferences),
      },
    },
  };
}
