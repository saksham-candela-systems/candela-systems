/**
 * Server-only: loads a project's vendor packages + ACCEPTED quotes as the
 * typed VendorInput the prepared-estimate pipeline consumes. Competing,
 * received, declined and superseded quotes never enter pricing.
 * Plain module — dynamic-import from server-function handlers only.
 */
import "@tanstack/react-start/server-only";
import type {
  AcceptedQuote,
  PackageBudget,
  QuoteNormalization,
  Resolution,
  ScopeFingerprint,
  VendorInput,
  VendorPackageInput,
} from "@/lib/vendor/apply";
import type { SmallFaConfig } from "@/lib/vendor/budgets";
import { isPackageType, type Responsibility } from "@/lib/vendor/packages";

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

const PARTIES = ["candela", "vendor", "owner", "others"];
/** Package responsibility; anything unparseable is unknown (null party). */
export function parseResponsibility(
  raw: string | null | undefined,
): Responsibility | null {
  const r = parseJson<Record<string, unknown> | null>(raw, null);
  if (!r || typeof r !== "object") return null;
  const party = (v: unknown) =>
    typeof v === "string" && PARTIES.includes(v)
      ? (v as Responsibility["furnish"])
      : null;
  return {
    furnish: party(r.furnish),
    install: party(r.install),
    connect: party(r.connect),
    program: party(r.program),
  };
}

export async function loadVendorInput(
  projectId: number,
): Promise<VendorInput | null> {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();
  const pkgs = await db
    .select()
    .from(S.vendorPackages)
    .where(eq(S.vendorPackages.projectId, projectId));
  if (!pkgs.length) return null;
  const quotes = await db
    .select()
    .from(S.vendorQuotes)
    .where(
      and(
        eq(S.vendorQuotes.projectId, projectId),
        eq(S.vendorQuotes.status, "accepted"),
      ),
    );
  const [ps] = await db
    .select()
    .from(S.vendorProjectSettings)
    .where(eq(S.vendorProjectSettings.projectId, projectId));
  return {
    asOf: new Date().toISOString().slice(0, 10),
    packages: pkgs
      .filter((p) => isPackageType(p.packageType))
      .map((p) => ({
        id: p.id,
        type: p.packageType as never,
        label: p.label,
        csi: p.csi,
        lineIds: parseJson<string[]>(p.lineIds, []),
        notRequired: p.lifecycle === "not_required",
        budget: parseJson<PackageBudget | null>(p.budget, null),
        budgetException: parseJson(p.budgetException, null),
        smallFa: parseJson<SmallFaConfig | null>(p.smallFa, null),
        resolutions: parseJson<Resolution[]>(p.resolutions, []),
        responsibility: parseResponsibility(p.responsibility),
        disposition: parseJson<VendorPackageInput["disposition"]>(
          p.disposition,
          null,
        ),
      })),
    accepted: quotes.map(
      (q): AcceptedQuote => ({
        quoteId: q.id,
        revisionNo: q.revisionNo,
        quoteGroup: q.quoteGroup,
        packageId: q.packageId,
        supplier: q.supplierName,
        quoteNumber: q.quoteNumber,
        validUntil: q.validUntil,
        amount: q.amount ?? 0,
        currency: q.currency,
        firm: q.firm,
        normalization: parseJson<QuoteNormalization>(q.normalization, {
          components: [],
          taxStatus: "unknown",
        }),
        coverage: parseJson(q.coverage, []),
        allocations: parseJson(q.allocations, []),
        subcontractTreatment:
          (q.subcontractTreatment as AcceptedQuote["subcontractTreatment"]) ??
          null,
        evidence: parseJson(q.evidence, []),
        fingerprints: parseJson<ScopeFingerprint[] | null>(
          q.scopeFingerprints,
          null,
        ),
      }),
    ),
    legacySubcontracts:
      (ps?.legacySubcontracts as VendorInput["legacySubcontracts"]) ?? null,
    alternateSharedCosts:
      (ps?.alternateSharedCosts as VendorInput["alternateSharedCosts"]) ?? null,
  };
}
