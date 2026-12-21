/**
 * Typed vendor-quote cost allocations consumed by THE prepared-estimate
 * pipeline (pure). No parallel calculator: this only rewrites estimate
 * lines and returns typed policy inputs; the policy trace, the workbook and
 * snapshots then price them with the selected policy bases.
 *
 *  - Accepted SUPPLY-side components (net supply, freight, vendor tax,
 *    rental) become generated "VENDOR QUOTES" lines in the bucket
 *    (building × BASE/alternate) they are allocated to. They enter direct
 *    material (M) exactly once, so material tax/markups/bond follow the
 *    selected policy bases.
 *  - WORK components (installation, connections, programming, supporting
 *    work, subcontract) need an explicit subcontract treatment:
 *      material_base     → same as supply (marked up on direct bases)
 *      direct_adjustment → cost adjustment inside D (no material tax) — BASE
 *      after_markup      → additional cost before bond — BASE
 *  - Covered estimate lines lose only the covered components: supply
 *    budgets always; installation hours + installation material only when
 *    the vendor's accepted coverage includes installation/subcontract.
 *    Uncovered lines (e.g. Candela's AV connections) are untouched.
 *  - Budgets (profile / estimator / cost-book) are provisional generated
 *    lines; they keep the missing-quote blocker.
 */
import type { EstimateLine } from "../takeoff/est/workbook";
import type { Blocker } from "../takeoff/est/readiness";
import {
  DEFAULT_SMALL_FA,
  hasBattery,
  type LUMEN_LIGHTING_PROFILE_ID,
  lumenLightingBudget,
  type SmallFaConfig,
  smallFaEligibility,
  specialOrderReview,
} from "./budgets";
import {
  type Component,
  COMPONENT_LABEL,
  PACKAGE_DEFS,
  type PackageType,
  packageTypeOfLine,
  REMOVES_LABOR,
  type Responsibility,
  SUPPLY_SIDE,
  WORK_SIDE,
} from "./packages";

export const VENDOR_CALC_VERSION = "vendor-alloc@2";

export type TaxStatus =
  | "excluded"
  | "included_itemized"
  | "included_not_itemized"
  | "not_applicable"
  | "unknown";

export type QuoteNormalization = {
  /** Component amounts; must reconcile to the quote amount. */
  components: { component: Component; amount: number }[];
  taxStatus: TaxStatus;
  note?: string | null;
};

export type Allocation = { building: string; scope: string; amount: number };

/**
 * Identity of one covered estimate line, frozen when a quote is accepted.
 * A later difference (quantity, unit, product, building/scope, definition)
 * makes the acceptance stale until re-confirmed or revised.
 */
export type ScopeFingerprint = {
  lineId: string;
  building: string;
  scope: string;
  definitionKey: string | null;
  qty: number | null;
  unit: string;
  manufacturer: string | null;
  model: string | null;
  spec: string;
  /** Recorded for audit; not compared (identical lines in a re-run stay valid). */
  takeoffVersion: string | null;
};

const fpNorm = (s: string | null | undefined) =>
  (s ?? "").trim().replace(/\s+/g, " ").toUpperCase();

export function fingerprintLine(
  l: EstimateLine,
  takeoffVersion: string | null,
): ScopeFingerprint {
  return {
    lineId: l.id ?? "",
    building: l.building,
    scope: l.scope,
    definitionKey: l.definitionKey ?? null,
    qty: l.qty,
    unit: fpNorm(l.unit),
    manufacturer: l.manufacturer ? fpNorm(l.manufacturer) : null,
    model: l.model ? fpNorm(l.model) : null,
    spec: fpNorm(`${l.description} ${l.detail ?? ""}`),
    takeoffVersion,
  };
}

/** Human-readable differences between a frozen and a current fingerprint. */
export function fingerprintDiff(
  was: ScopeFingerprint,
  now: ScopeFingerprint,
): string[] {
  const out: string[] = [];
  const keys = [
    "building",
    "scope",
    "definitionKey",
    "qty",
    "unit",
    "manufacturer",
    "model",
    "spec",
  ] as const;
  for (const k of keys)
    if ((was[k] ?? null) !== (now[k] ?? null))
      out.push(`${k} ${String(was[k] ?? "—")} → ${String(now[k] ?? "—")}`);
  return out;
}

export type AcceptedQuote = {
  quoteId: number;
  revisionNo: number;
  quoteGroup: string;
  packageId: number;
  supplier: string;
  quoteNumber: string | null;
  validUntil: string | null;
  amount: number;
  currency: string;
  firm: boolean;
  normalization: QuoteNormalization;
  /** Covered estimate line ids with the components covered for each. */
  coverage: { lineId: string; components: Component[] }[];
  allocations: Allocation[];
  subcontractTreatment:
    | "material_base"
    | "direct_adjustment"
    | "after_markup"
    | null;
  evidence: { name: string; sha256: string | null; key: string | null }[];
  /** Covered-line fingerprints frozen at acceptance; null = never frozen. */
  fingerprints: ScopeFingerprint[] | null;
};

export type PackageBudget =
  | {
      kind: "estimator";
      allocations: Allocation[];
      source: string;
      date: string | null;
      calc: string | null;
    }
  | {
      kind: "profile";
      profileId: typeof LUMEN_LIGHTING_PROFILE_ID;
      source: string;
      date: string | null;
    }
  | { kind: "cost_book"; source: string; date: string | null };

export type Resolution = {
  issueId: string;
  decision: string;
  reason: string;
  by: string | null;
  at: string;
};

export type VendorPackageInput = {
  id: number;
  type: PackageType;
  label: string;
  csi: string;
  lineIds: string[];
  notRequired: boolean;
  budget: PackageBudget | null;
  budgetException: { reason: string; by: string | null; at: string } | null;
  smallFa: SmallFaConfig | null;
  resolutions: Resolution[];
  /** Furnish / install / connect / program (null party = unknown). */
  responsibility: Responsibility | null;
  /** Reviewed not-required disposition (reason is mandatory). */
  disposition: { reason: string; by: string | null; at: string } | null;
};

export type VendorInput = {
  asOf: string;
  packages: VendorPackageInput[];
  accepted: AcceptedQuote[];
  /** Saved legacy flat "Sub-contracts / quotations" decision. */
  legacySubcontracts: "unrelated_keep" | "replaced_by_quotes" | null;
  alternateSharedCosts: "excluded_confirmed" | null;
};

export type VendorIssueCategory =
  | "missing_quote"
  | "expired_quote"
  | "normalization"
  | "tax_ambiguous"
  | "allocation"
  | "double_count"
  | "custom_fixture"
  | "missing_model"
  | "fa_small_scope"
  | "responsibility"
  | "legacy_overlap"
  | "alternate_shared_costs"
  | "unknown_quantity"
  | "budget_only"
  | "partial_coverage"
  | "stale_coverage"
  | "empty_package";

/**
 * Only these issues may be cleared by a recorded acknowledgement. Financial
 * issues (allocation, normalization, tax, double count, stale scope,
 * responsibility, missing/partial supply…) are fixed by repairing the data
 * — a saved "resolution" never removes an accepted cost from the bid.
 */
export const ACKNOWLEDGEABLE: ReadonlySet<VendorIssueCategory> = new Set([
  "expired_quote",
  "custom_fixture",
  "missing_model",
  "fa_small_scope",
]);

export type VendorIssue = {
  id: string;
  category: VendorIssueCategory;
  severity: "blocker" | "warning";
  packageId: number | null;
  quoteId: number | null;
  building: string | null;
  scope: string | null;
  lineIds: string[];
  message: string;
  evidence: string | null;
  /** Known $ impact, or null = unknown (never shown as $0). */
  impact: number | null;
  sourceVersion: string;
  /** false = cannot be acknowledged away; fix the data. */
  acknowledgeable: boolean;
  resolution: Resolution | null;
};

export type QuoteCostRow = {
  quoteId: number;
  revisionNo: number;
  packageId: number;
  building: string;
  scope: string;
  component: Component;
  amount: number;
  base:
    | "material (M)"
    | "direct cost adjustment"
    | "additional before bond"
    | "provisional budget (M)";
  explanation: string;
};

export type VendorReport = {
  version: typeof VENDOR_CALC_VERSION;
  rows: QuoteCostRow[];
  issues: VendorIssue[];
  unallocated: { quoteId: number; amount: number }[];
  packages: {
    id: number;
    label: string;
    basis:
      | "accepted"
      | "budget"
      | "budget_exception"
      | "unknown"
      | "not_required"
      | "in_house_small_fa"
      | "furnished_by_others"
      | "in_house_supply";
    accepted: number | null;
    budget: number | null;
    coveredLines: number;
    uncoveredLines: number;
    smallFa: { eligible: boolean; reasons: string[] } | null;
    /** Same readiness as the prepared estimate: no open blocker. */
    ready: boolean;
    openBlockers: number;
  }[];
  /**
   * Per accepted quote: accepted = allocated (priced into buckets) +
   * provisional (known but not priced; always paired with an open,
   * non-acknowledgeable blocker).
   */
  reconciliation: {
    quoteId: number;
    accepted: number;
    allocated: number;
    provisional: number;
  }[];
  /** True only when no accepted money is missing and nothing blocks. */
  complete: boolean;
  acceptedRefs: {
    quoteId: number;
    revisionNo: number;
    quoteGroup: string;
    amount: number;
    supplier: string;
    evidence: AcceptedQuote["evidence"];
    /** Stale/unallocated/unpriced: the amount is shown, but provisional. */
    provisional: boolean;
  }[];
};

export type VendorApplied = {
  lines: EstimateLine[];
  costAdjustments: { key: string; label: string; amount: number | null }[];
  additional: { key: string; label: string; amount: number | null }[];
  blockers: Blocker[];
  report: VendorReport;
  /** Legacy subcontracts amount override (decision recorded), else null. */
  legacySubcontractsOverride: { value: number; source: string } | null;
};

const cents = (n: number) => Math.round(n * 100);
const key = (b: string, s: string) => `${b}|${s}`;

function hashId(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `vi_${(h >>> 0).toString(36)}`;
}

/** Validate a normalization against an amount (pure; shared by server). */
export function normalizationProblems(
  amount: number | null,
  n: QuoteNormalization,
): string[] {
  const p: string[] = [];
  if (amount === null) p.push("quote amount unknown");
  if (!n.components.length) p.push("no component breakdown recorded");
  const sum = n.components.reduce((a, c) => a + c.amount, 0);
  if (amount !== null && n.components.length && cents(sum) !== cents(amount))
    p.push(
      `components $${sum.toFixed(2)} do not reconcile to quote $${amount.toFixed(2)}`,
    );
  const hasTax = n.components.some((c) => c.component === "tax");
  if (n.taxStatus === "unknown")
    p.push("tax treatment not decided (included / excluded)");
  if (n.taxStatus === "included_not_itemized")
    p.push(
      "tax is included but not itemized — record the vendor's tax amount; a net/tax split is never estimated",
    );
  if (n.taxStatus === "included_itemized" && !hasTax)
    p.push("tax marked included but no tax component recorded");
  if (n.taxStatus !== "included_itemized" && hasTax)
    p.push("a tax component is recorded but tax is not marked included");
  return p;
}

export function applyVendor(
  input: EstimateLine[],
  v: VendorInput,
  ctx: {
    materialTaxRate: number | null;
    legacySubcontracts: number | null;
    alternates: string[];
    hasJobCostAdjustments: boolean;
  },
): VendorApplied {
  const issues: VendorIssue[] = [];
  const rows: QuoteCostRow[] = [];
  const unallocated: VendorReport["unallocated"] = [];
  const costAdjustments: VendorApplied["costAdjustments"] = [];
  const additional: VendorApplied["additional"] = [];
  const byId = new Map(input.map((l) => [l.id ?? "", l]));
  const pkgById = new Map(v.packages.map((p) => [p.id, p]));
  const issue = (
    o: Omit<
      VendorIssue,
      "id" | "sourceVersion" | "resolution" | "lineIds" | "acknowledgeable"
    > & {
      lineIds?: string[];
    },
  ) => {
    const id = hashId(
      [o.category, o.packageId, o.quoteId, o.building, o.scope, o.message].join(
        "|",
      ),
    );
    const pkg = o.packageId === null ? null : pkgById.get(o.packageId);
    const acknowledgeable = ACKNOWLEDGEABLE.has(o.category);
    const resolution = acknowledgeable
      ? (pkg?.resolutions.find((r) => r.issueId === id) ?? null)
      : null;
    if (issues.some((x) => x.id === id)) return;
    issues.push({
      ...o,
      lineIds: o.lineIds ?? [],
      id,
      sourceVersion: VENDOR_CALC_VERSION,
      acknowledgeable,
      resolution,
    });
  };

  // Per line: components covered by an accepted quote (first wins; overlaps
  // are reported, never summed).
  const covered = new Map<string, Map<Component, number>>();
  const acceptedOk: AcceptedQuote[] = [];
  const staleQuotes = new Set<number>();
  const pricedByQuote = new Map<number, number>();
  const addPriced = (id: number, amt: number) =>
    pricedByQuote.set(id, (pricedByQuote.get(id) ?? 0) + amt);
  for (const q of v.accepted) {
    const pkg = pkgById.get(q.packageId);
    if (!pkg) continue;
    const probs = normalizationProblems(q.amount, q.normalization);
    let ok = true;
    for (const p of probs) {
      issue({
        category: /tax/.test(p) ? "tax_ambiguous" : "normalization",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: q.quoteId,
        building: null,
        scope: null,
        message: `${pkg.label}: ${q.supplier} quote ${q.quoteNumber ?? `#${q.quoteId}`} — ${p}`,
        evidence: q.evidence[0]?.name ?? null,
        impact: null,
      });
      ok = false;
    }
    if (q.validUntil && q.validUntil < v.asOf)
      issue({
        category: "expired_quote",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: q.quoteId,
        building: null,
        scope: null,
        message: `${pkg.label}: accepted ${q.supplier} quote expired ${q.validUntil} — confirm validity or re-quote`,
        evidence: q.quoteNumber,
        impact: null,
      });
    const work = q.normalization.components.filter((c) =>
      WORK_SIDE.has(c.component),
    );
    if (work.length && q.subcontractTreatment === null) {
      issue({
        category: "normalization",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: q.quoteId,
        building: null,
        scope: null,
        message: `${pkg.label}: ${q.supplier} quote includes vendor work (${work.map((w) => COMPONENT_LABEL[w.component]).join(", ")}) — choose its subcontract policy treatment`,
        evidence: null,
        impact: null,
      });
      ok = false;
    }
    for (const c of q.coverage) {
      const m = covered.get(c.lineId) ?? new Map<Component, number>();
      for (const comp of c.components) {
        const prior = m.get(comp);
        if (prior !== undefined && prior !== q.quoteId) {
          issue({
            category: "double_count",
            severity: "blocker",
            packageId: pkg.id,
            quoteId: q.quoteId,
            building: byId.get(c.lineId)?.building ?? null,
            scope: byId.get(c.lineId)?.scope ?? null,
            lineIds: [c.lineId],
            message: `${pkg.label}: ${COMPONENT_LABEL[comp]} on line ${c.lineId} is covered by two accepted quotes (#${prior}, #${q.quoteId}) — counted once (first)`,
            evidence: null,
            impact: null,
          });
          continue;
        }
        m.set(comp, q.quoteId);
      }
      covered.set(c.lineId, m);
      if (!byId.has(c.lineId)) staleQuotes.add(q.quoteId);
      if (!byId.has(c.lineId))
        issue({
          category: "stale_coverage",
          severity: "blocker",
          packageId: pkg.id,
          quoteId: q.quoteId,
          building: null,
          scope: null,
          lineIds: [c.lineId],
          message: `${pkg.label}: accepted coverage references line ${c.lineId}, which is no longer in the reviewed scope — re-review coverage`,
          evidence: null,
          impact: null,
        });
    }
    // Frozen scope fingerprints vs the current reviewed lines.
    const stale: string[] = [];
    if (q.fingerprints === null) {
      if (q.coverage.length)
        stale.push("covered scope was not frozen when accepted");
    } else
      for (const c of q.coverage) {
        const cur = byId.get(c.lineId);
        if (!cur) continue; // removed line: reported above
        const was = q.fingerprints.find((f) => f.lineId === c.lineId);
        if (!was) {
          stale.push(`line ${c.lineId} was not part of the accepted scope`);
          continue;
        }
        const d = fingerprintDiff(
          was,
          fingerprintLine(cur, was.takeoffVersion),
        );
        if (d.length) stale.push(`line ${c.lineId}: ${d.join(", ")}`);
      }
    if (stale.length) {
      staleQuotes.add(q.quoteId);
      issue({
        category: "stale_coverage",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: q.quoteId,
        building: null,
        scope: null,
        lineIds: q.coverage.map((c) => c.lineId),
        message: `${pkg.label}: scope changed since ${q.supplier} quote ${q.quoteNumber ?? `#${q.quoteId}`} was accepted (${stale.join("; ")}) — re-confirm the scope with a reason or record a quote revision; the accepted $${q.amount.toFixed(2)} is shown as PROVISIONAL`,
        evidence: null,
        impact: q.amount,
      });
    }
    if (ok) acceptedOk.push(q);
  }

  // Allocation → buckets.
  const qRows: EstimateLine[] = [];
  for (const q of acceptedOk) {
    const pkg = pkgById.get(q.packageId) as VendorPackageInput;
    const buckets = new Set(
      q.coverage
        .map((c) => byId.get(c.lineId))
        .filter((l): l is EstimateLine => !!l)
        .map((l) => key(l.building, l.scope)),
    );
    let allocs = q.allocations;
    if (!allocs.length && buckets.size === 1) {
      const [b, s] = [...buckets][0].split("|");
      allocs = [{ building: b, scope: s, amount: q.amount }];
    }
    const sum = allocs.reduce((a, x) => a + x.amount, 0);
    if (!allocs.length || cents(sum) !== cents(q.amount)) {
      const gap = q.amount - sum;
      unallocated.push({ quoteId: q.quoteId, amount: gap });
      issue({
        category: "allocation",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: q.quoteId,
        building: null,
        scope: null,
        message: allocs.length
          ? `${pkg.label}: ${q.supplier} allocations total $${sum.toFixed(2)} but the accepted quote is $${q.amount.toFixed(2)} — $${gap.toFixed(2)} unallocated (shown once, provisional); complete building/scope totals are blocked`
          : `${pkg.label}: ${q.supplier} quote covers ${buckets.size || "unknown"} building/scope buckets — allocate $${q.amount.toFixed(2)} explicitly (no equal shares)`,
        evidence: null,
        impact: gap,
      });
      // Allocated portions still price their buckets; the gap is excluded
      // from every bucket (never charged to each building).
    }
    for (const a of allocs) {
      if (
        buckets.size &&
        !buckets.has(key(a.building, a.scope)) &&
        a.amount !== 0
      )
        issue({
          category: "allocation",
          severity: "warning",
          packageId: pkg.id,
          quoteId: q.quoteId,
          building: a.building,
          scope: a.scope,
          message: `${pkg.label}: $${a.amount.toFixed(2)} allocated to ${a.building} ${a.scope}, where no covered line exists — confirm`,
          evidence: null,
          impact: a.amount,
        });
      if (a.scope !== "BASE" && !ctx.alternates.includes(a.scope))
        issue({
          category: "allocation",
          severity: "blocker",
          packageId: pkg.id,
          quoteId: q.quoteId,
          building: a.building,
          scope: a.scope,
          message: `${pkg.label}: allocation to unknown alternate ${a.scope}`,
          evidence: null,
          impact: a.amount,
        });
      // Split each bucket amount across components in the quote's own
      // recorded proportions (recorded in the trace).
      const total = q.normalization.components.reduce(
        (s, c) => s + c.amount,
        0,
      );
      for (const c of q.normalization.components) {
        if (c.amount === 0) continue;
        const amt = total === 0 ? 0 : (a.amount * c.amount) / total;
        const supply = SUPPLY_SIDE.has(c.component);
        const treat = supply ? "material_base" : q.subcontractTreatment;
        const label = `${pkg.label} — ${q.supplier} quote ${q.quoteNumber ?? `#${q.quoteId}`} rev ${q.revisionNo}: ${COMPONENT_LABEL[c.component]} (${a.building} ${a.scope})`;
        const explanation = `${COMPONENT_LABEL[c.component]} $${c.amount.toFixed(2)} of $${q.amount.toFixed(2)} × allocation $${a.amount.toFixed(2)}`;
        if (treat === "material_base") {
          qRows.push({
            id: `vq:${q.quoteId}:${c.component}@${a.building}:${a.scope}`,
            category: "vendor_quote",
            generated: {
              kind: "assembly",
              rule: `vendor-quote:${q.quoteId}`,
              profile: VENDOR_CALC_VERSION,
            },
            laborOverride: true,
            building: a.building,
            scope: a.scope,
            section: "VENDOR QUOTES (accepted)",
            dwg: q.quoteNumber ?? "",
            detail: c.component,
            csi: pkg.csi,
            description: label,
            qty: 1,
            unit: "LS",
            waste: 0,
            materialRate: amt,
            hoursPerUnit: 0,
            responsibility: "included",
            status: "priced",
            source: `accepted vendor quote #${q.quoteId} r${q.revisionNo}${q.firm ? " (firm — excluded from escalation)" : ""}`,
            rateRef: `quote:${q.quoteId}r${q.revisionNo}`,
          });
          rows.push({
            quoteId: q.quoteId,
            revisionNo: q.revisionNo,
            packageId: pkg.id,
            building: a.building,
            scope: a.scope,
            component: c.component,
            amount: amt,
            base: "material (M)",
            explanation: `${explanation} → direct material; policy tax/markups/bond apply on their configured bases`,
          });
          addPriced(q.quoteId, amt);
        } else {
          if (a.scope !== "BASE") {
            issue({
              category: "normalization",
              severity: "blocker",
              packageId: pkg.id,
              quoteId: q.quoteId,
              building: a.building,
              scope: a.scope,
              message: `${pkg.label}: ${q.subcontractTreatment} treatment is BASE-only — choose "material base" for alternate ${a.scope}`,
              evidence: null,
              impact: amt,
            });
            continue;
          }
          const item = {
            key: `vq${q.quoteId}:${c.component}:${a.building}`,
            label,
            amount: amt,
          };
          if (treat === "direct_adjustment") costAdjustments.push(item);
          else additional.push(item);
          addPriced(q.quoteId, amt);
          rows.push({
            quoteId: q.quoteId,
            revisionNo: q.revisionNo,
            packageId: pkg.id,
            building: a.building,
            scope: a.scope,
            component: c.component,
            amount: amt,
            base:
              treat === "direct_adjustment"
                ? "direct cost adjustment"
                : "additional before bond",
            explanation:
              treat === "direct_adjustment"
                ? `${explanation} → inside direct cost (no material tax); OH/profit/PM/GL apply where their base includes direct cost`
                : `${explanation} → after markups, before bond (explicitly configured subcontract treatment)`,
          });
        }
      }
      // Vendor-charged tax already paid, or material tax not applicable to
      // this quote: remove the policy material tax on the amount that
      // entered M (it still stays in M for markups/bond).
      const exemptStatus = q.normalization.taxStatus;
      if (
        (exemptStatus === "included_itemized" ||
          exemptStatus === "not_applicable") &&
        (ctx.materialTaxRate ?? 0) > 0
      ) {
        const tx = q.normalization.components
          .filter(
            (c) =>
              SUPPLY_SIDE.has(c.component) ||
              (exemptStatus === "not_applicable" &&
                q.subcontractTreatment === "material_base"),
          )
          .reduce((s, c) => s + c.amount, 0);
        const share = total === 0 ? 0 : (a.amount * tx) / total;
        if (a.scope !== "BASE")
          issue({
            category: "tax_ambiguous",
            severity: "blocker",
            packageId: pkg.id,
            quoteId: q.quoteId,
            building: a.building,
            scope: a.scope,
            message: `${pkg.label}: ${exemptStatus === "not_applicable" ? "tax-exempt (not applicable)" : "tax-inclusive"} quote in alternate ${a.scope} would be taxed by the policy material tax — alternates carry no tax credit; enter it as BASE or set material tax to 0`,
            evidence: null,
            impact: null,
          });
        else {
          const credit = -(share * (ctx.materialTaxRate as number));
          costAdjustments.push({
            key: `vq${q.quoteId}:taxcredit:${a.building}`,
            label:
              exemptStatus === "not_applicable"
                ? `Material tax not applicable to quote #${q.quoteId} — policy material tax not charged on $${share.toFixed(2)}`
                : `Vendor tax already included in quote #${q.quoteId} — policy material tax not charged again`,
            amount: credit,
          });
          rows.push({
            quoteId: q.quoteId,
            revisionNo: q.revisionNo,
            packageId: pkg.id,
            building: a.building,
            scope: a.scope,
            component: "tax",
            amount: credit,
            base: "direct cost adjustment",
            explanation:
              exemptStatus === "not_applicable"
                ? `−($${share.toFixed(2)} × policy material tax) — tax not applicable to this quote; amount stays in M for markups/bond`
                : `−(tax-inclusive supply $${share.toFixed(2)} × policy material tax) — the vendor already charged tax`,
          });
        }
      }
    }
  }

  // Rewrite covered lines; collect package-scope status.
  const out: EstimateLine[] = [];
  const lineQuote = new Map<string, number[]>();
  for (const l of input) {
    const cov = covered.get(l.id ?? "");
    if (
      !cov ||
      !acceptedOk.some((q) => [...cov.values()].includes(q.quoteId))
    ) {
      out.push(l);
      continue;
    }
    const comps = [...cov.keys()];
    lineQuote.set(l.id ?? "", [...new Set(cov.values())]);
    const removesLabor = comps.some((c) => REMOVES_LABOR.has(c));
    const coversSupply =
      comps.includes("supply") || comps.includes("subcontract");
    out.push({
      ...l,
      awaitingQuote: coversSupply ? null : l.awaitingQuote,
      ...(removesLabor
        ? {
            hoursPerUnit: 0,
            materialRate: 0,
            laborOverride: true,
            status: l.qty === null ? l.status : "priced",
          }
        : {}),
      source: `${l.source}; covered by accepted quote(s) #${[...new Set(cov.values())].join(", #")}: ${comps.map((c) => COMPONENT_LABEL[c]).join(", ")}${removesLabor ? " — Candela installation labor/material removed for this line only" : ""}`,
    });
  }

  // Packages: budgets, missing-quote, special-order, small FA.
  const budgetRows: EstimateLine[] = [];
  const pkgReport: VendorReport["packages"] = [];
  const outById = new Map(out.map((l) => [l.id ?? "", l]));
  // Small-FA: count unique FA devices across ALL fire-alarm packages (and
  // FA scope lines in no package) of the same system. Only a reviewed,
  // explicit system identity separates an independent system.
  const faSystem = (p: VendorPackageInput) =>
    p.smallFa?.systemId?.trim() && p.smallFa.systemReviewedBy
      ? `sys:${p.smallFa.systemId.trim()}`
      : "project";
  const faLines = new Map<string, Set<string>>();
  const inAnyPkg = new Set(v.packages.flatMap((p) => p.lineIds));
  for (const p of v.packages) {
    if (p.type !== "fire_alarm" || p.notRequired) continue;
    const set = faLines.get(faSystem(p)) ?? new Set<string>();
    for (const id of p.lineIds) if (outById.has(id)) set.add(id);
    faLines.set(faSystem(p), set);
  }
  for (const l of out)
    if (
      !inAnyPkg.has(l.id ?? "") &&
      !l.generated &&
      packageTypeOfLine(l) === "fire_alarm"
    ) {
      const set = faLines.get("project") ?? new Set<string>();
      set.add(l.id ?? "");
      faLines.set("project", set);
    }
  const faCount = (sys: string): number | null => {
    let n = 0;
    for (const id of faLines.get(sys) ?? []) {
      const q = outById.get(id)?.qty ?? null;
      if (q === null) return null;
      n += q;
    }
    return n;
  };
  for (const pkg of v.packages) {
    const lines = pkg.lineIds
      .map((id) => outById.get(id))
      .filter((l): l is EstimateLine => !!l);
    for (const id of pkg.lineIds)
      if (!outById.has(id))
        issue({
          category: "stale_coverage",
          severity: "warning",
          packageId: pkg.id,
          quoteId: null,
          building: null,
          scope: null,
          lineIds: [id],
          message: `${pkg.label}: package line ${id} is no longer in the reviewed scope (override/exclusion) — package scope needs review`,
          evidence: null,
          impact: null,
        });
    const accepted = acceptedOk.filter((q) => q.packageId === pkg.id);
    const supplyCovered = (l: EstimateLine) => {
      const c = covered.get(l.id ?? "");
      return !!c && (c.has("supply") || c.has("subcontract"));
    };
    const uncovered = lines.filter((l) => !supplyCovered(l));
    let budgetTotal: number | null = null;
    let smallFa: { eligible: boolean; reasons: string[] } | null = null;
    let basis: VendorReport["packages"][number]["basis"] = "unknown";
    if (pkg.notRequired) basis = "not_required";
    else if (accepted.length && !uncovered.length) basis = "accepted";

    // Reviewed disposition: not-required needs a reason; a required
    // package with no (current) covered lines is a typed issue.
    if (pkg.notRequired && !pkg.disposition?.reason?.trim())
      issue({
        category: "empty_package",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: null,
        building: null,
        scope: null,
        message: `${pkg.label}: marked not required without a reviewed reason — record the reason`,
        evidence: null,
        impact: null,
      });
    if (!pkg.notRequired && !lines.length)
      issue({
        category: "empty_package",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: null,
        building: null,
        scope: null,
        message: `${pkg.label}: required package has no covered estimate lines — add its scope lines, or mark it not required with a reason`,
        evidence: null,
        impact: null,
      });

    // Responsibility: who furnishes / installs / connects / programs.
    const resp = pkg.responsibility;
    const parties = ["furnish", "install", "connect", "program"] as const;
    const unknownResp = parties.filter((k) => !resp?.[k]);
    if (!pkg.notRequired && lines.length && unknownResp.length)
      issue({
        category: "responsibility",
        severity: "blocker",
        packageId: pkg.id,
        quoteId: null,
        building: null,
        scope: null,
        message: `${pkg.label}: ${unknownResp.join("/")} responsibility not confirmed — final pricing needs it`,
        evidence: null,
        impact: null,
      });
    if (resp && !pkg.notRequired)
      for (const q of v.accepted.filter((x) => x.packageId === pkg.id)) {
        const comps = new Set<Component>([
          ...q.normalization.components
            .filter((c) => c.amount !== 0)
            .map((c) => c.component),
          ...q.coverage.flatMap((c) => c.components),
        ]);
        const has = (...cs: Component[]) => cs.some((c) => comps.has(c));
        const conflicts: string[] = [];
        const check = (
          k: (typeof parties)[number],
          cs: Component[],
          label: string,
        ) => {
          const party = resp[k];
          if (!party) return;
          if (party === "vendor" && !has(...cs, "subcontract"))
            conflicts.push(
              `${label} is by the vendor but the quote has no ${label.toLowerCase()} component`,
            );
          if (party !== "vendor" && has(...cs))
            conflicts.push(`${label} is by ${party} but the quote includes it`);
        };
        check("furnish", ["supply"], "Supply");
        check("install", ["installation"], "Installation");
        check("connect", ["connections"], "Connections");
        check("program", ["programming"], "Programming");
        if (resp.furnish !== "vendor" && comps.has("subcontract"))
          conflicts.push(
            `a lump subcontract includes supply, but supply is by ${resp.furnish}`,
          );
        if (conflicts.length)
          issue({
            category: "responsibility",
            severity: "blocker",
            packageId: pkg.id,
            quoteId: q.quoteId,
            building: null,
            scope: null,
            message: `${pkg.label}: ${q.supplier} quote ${q.quoteNumber ?? `#${q.quoteId}`} conflicts with the package responsibility — ${conflicts.join("; ")}`,
            evidence: null,
            impact: q.amount,
          });
      }
    // Owner/others-furnished: no vendor purchase, no supply cost. Candela-
    // furnished: priced on the line itself (its own readiness applies).
    const furnish = resp?.furnish ?? null;
    const vendorSupply = furnish === "vendor" || furnish === null;
    if (!pkg.notRequired && !vendorSupply) {
      basis = furnish === "candela" ? "in_house_supply" : "furnished_by_others";
      if (furnish !== "candela")
        for (const l of lines) {
          const i = out.findIndex((x) => x.id === l.id);
          if (i >= 0) out[i] = { ...out[i], awaitingQuote: null };
        }
    }

    if (
      !pkg.notRequired &&
      vendorSupply &&
      pkg.type === "fire_alarm" &&
      pkg.smallFa?.enabled
    ) {
      const cfg = { ...DEFAULT_SMALL_FA, ...pkg.smallFa };
      const count = faCount(faSystem(pkg));
      smallFa = smallFaEligibility(cfg, count, accepted.length > 0);
      if (smallFa.eligible) {
        basis = "in_house_small_fa";
        for (const l of uncovered) {
          const i = out.findIndex((x) => x.id === l.id);
          out[i] = { ...out[i], awaitingQuote: null };
          budgetRows.push({
            ...l,
            id: `vsfa:${pkg.id}:${l.id}`,
            generated: {
              kind: "assembly",
              rule: "small-fa-in-house",
              profile: VENDOR_CALC_VERSION,
            },
            laborOverride: true,
            section: "VENDOR PACKAGE — IN-HOUSE SMALL FA SUPPLY",
            description: `${l.description} — in-house device supply (small-FA rule: ${count} device(s), reviewed)`,
            materialRate: cfg.supplyRatePerDevice,
            hoursPerUnit: 0,
            awaitingQuote: null,
            status: "priced",
            source: `small-FA rule reviewed${cfg.reviewedBy ? ` by ${cfg.reviewedBy}` : ""}`,
          });
        }
      } else
        issue({
          category: "fa_small_scope",
          severity: "warning",
          packageId: pkg.id,
          quoteId: null,
          building: null,
          scope: null,
          message: `${pkg.label}: not eligible for in-house small-FA pricing — ${smallFa.reasons.join("; ")}`,
          evidence: null,
          impact: null,
        });
    }

    if (
      !pkg.notRequired &&
      vendorSupply &&
      basis !== "in_house_small_fa" &&
      uncovered.length
    ) {
      // Provisional budget for the uncovered remainder.
      const b = pkg.budget;
      if (b?.kind === "estimator") {
        if (accepted.length)
          issue({
            category: "partial_coverage",
            severity: "blocker",
            packageId: pkg.id,
            quoteId: null,
            building: null,
            scope: null,
            lineIds: uncovered.map((l) => l.id ?? ""),
            message: `${pkg.label}: lump estimator budget cannot be split after partial quote coverage — enter a budget for the ${uncovered.length} uncovered line(s)`,
            evidence: null,
            impact: null,
          });
        else
          for (const a of b.allocations) {
            budgetTotal = (budgetTotal ?? 0) + a.amount;
            budgetRows.push(
              budgetLine(
                pkg,
                a.building,
                a.scope,
                a.amount,
                `estimator budget — ${b.source}${b.calc ? ` (${b.calc})` : ""}`,
              ),
            );
          }
      } else if (b) {
        for (const l of uncovered) {
          let per: number | null = null;
          let calc = "";
          if (b.kind === "profile") {
            const r = lumenLightingBudget({
              description: l.description,
              detail: l.detail,
              unit: l.unit,
              battery: hasBattery(`${l.description} ${l.detail}`),
            });
            per = r.perUnit;
            calc = r.calc;
          } else {
            per = l.awaitingQuote?.budgetPerUnit ?? null;
            calc = `cost-book package budget ${l.rateRef ?? ""}`;
          }
          if (per === null || l.qty === null) {
            issue({
              category: "unknown_quantity",
              severity: "blocker",
              packageId: pkg.id,
              quoteId: null,
              building: l.building,
              scope: l.scope,
              lineIds: [l.id ?? ""],
              message: `${pkg.label}: no provisional budget for "${l.description}" (${calc || "quantity unknown"}) — amount unknown, not $0`,
              evidence: l.dwg,
              impact: null,
            });
            continue;
          }
          const amt = per * l.qty * (1 + (l.waste ?? 0));
          budgetTotal = (budgetTotal ?? 0) + amt;
          budgetRows.push({
            ...budgetLine(
              pkg,
              l.building,
              l.scope,
              amt,
              `${b.kind === "profile" ? "historical Lumen lighting profile" : "cost-book budget"}: ${calc}`,
            ),
            id: `vb:${pkg.id}:${l.id}`,
            description: `${l.description} — provisional supply budget (${calc})`,
          });
        }
      }
      if (budgetTotal !== null || b)
        basis = pkg.budgetException ? "budget_exception" : "budget";
      const exc = pkg.budgetException;
      issue({
        category: accepted.length
          ? "partial_coverage"
          : b
            ? "budget_only"
            : "missing_quote",
        severity: exc && !accepted.length ? "warning" : "blocker",
        packageId: pkg.id,
        quoteId: null,
        building: null,
        scope: null,
        lineIds: uncovered.map((l) => l.id ?? ""),
        message: accepted.length
          ? `${pkg.label}: accepted quote(s) leave ${uncovered.length} required line(s) without accepted supply coverage`
          : exc
            ? `${pkg.label}: final BUDGET exception accepted by ${exc.by ?? "?"} (${exc.reason}) — labeled budget, not a vendor quote`
            : `${pkg.label}: no accepted vendor quote${b ? " — provisional budget shown separately" : " — supply amount unknown"}`,
        evidence: null,
        impact: null,
      });
    }

    // Special-order / model review for lighting supply not firmly quoted.
    if (pkg.type === "lighting" && vendorSupply && !pkg.notRequired)
      for (const l of lines) {
        if (supplyCovered(l)) continue;
        for (const r of specialOrderReview(l))
          issue({
            category:
              r.kind === "missing_model" ? "missing_model" : "custom_fixture",
            severity: r.kind === "missing_model" ? "warning" : "blocker",
            packageId: pkg.id,
            quoteId: null,
            building: l.building,
            scope: l.scope,
            lineIds: [l.id ?? ""],
            message: `${pkg.label}: "${l.description}" — ${r.reason}`,
            evidence: l.dwg,
            impact: null,
          });
      }

    pkgReport.push({
      id: pkg.id,
      label: pkg.label,
      basis,
      accepted: accepted.length
        ? accepted.reduce((a, q) => a + q.amount, 0)
        : null,
      budget: budgetTotal,
      coveredLines: lines.length - uncovered.length,
      uncoveredLines: uncovered.length,
      smallFa,
      ready: false,
      openBlockers: 0,
    });
  }

  // Package lines: the typed vendor issues above replace the generic
  // awaiting-quote line blocker (deduplicated, never hidden). Lines not in
  // any package keep the existing readiness blocker.
  const inPkg = new Set(
    v.packages
      .filter((p) => p.notRequired || p.responsibility?.furnish !== "candela")
      .flatMap((p) => p.lineIds),
  );
  for (let i = 0; i < out.length; i++)
    if (inPkg.has(out[i].id ?? "") && out[i].awaitingQuote)
      out[i] = { ...out[i], awaitingQuote: null };

  // Legacy flat subcontracts vs linked quotes.
  let legacyOverride: VendorApplied["legacySubcontractsOverride"] = null;
  if ((ctx.legacySubcontracts ?? 0) !== 0 && acceptedOk.length) {
    if (v.legacySubcontracts === "replaced_by_quotes")
      legacyOverride = {
        value: 0,
        source: `legacy $${ctx.legacySubcontracts} replaced by linked accepted quotes (recorded estimator decision; saved field unchanged)`,
      };
    else if (v.legacySubcontracts === null)
      issue({
        category: "legacy_overlap",
        severity: "blocker",
        packageId: null,
        quoteId: null,
        building: null,
        scope: null,
        message: `Legacy "Sub-contracts / quotations" $${ctx.legacySubcontracts} may duplicate accepted vendor quotes — decide: unrelated (keep) or replaced by linked quotes`,
        evidence: null,
        impact: ctx.legacySubcontracts,
      });
  }
  if (
    ctx.hasJobCostAdjustments &&
    v.alternateSharedCosts === null &&
    rows.some((r) => r.scope !== "BASE")
  )
    issue({
      category: "alternate_shared_costs",
      severity: "blocker",
      packageId: null,
      quoteId: null,
      building: null,
      scope: null,
      message:
        "Alternates carry accepted quote costs, but job-level cost adjustments (tools/consumables, escalation…) are priced on BASE only — confirm that alternates exclude them before stating alternate prices",
      evidence: null,
      impact: null,
    });

  // Reconciliation invariant: every accepted dollar is either priced into a
  // bucket or reported as provisional next to an open financial blocker.
  const reconciliation: VendorReport["reconciliation"] = v.accepted.map((q) => {
    const allocated = pricedByQuote.get(q.quoteId) ?? 0;
    return {
      quoteId: q.quoteId,
      accepted: q.amount,
      allocated,
      provisional: q.amount - allocated,
    };
  });
  const open = (i: VendorIssue) => i.severity === "blocker" && !i.resolution;
  for (const r of reconciliation) {
    const q = v.accepted.find((x) => x.quoteId === r.quoteId) as AcceptedQuote;
    if (
      cents(r.provisional) !== 0 &&
      !issues.some(
        (i) => open(i) && !i.acknowledgeable && i.quoteId === r.quoteId,
      )
    )
      issue({
        category: "allocation",
        severity: "blocker",
        packageId: pkgById.has(q.packageId) ? q.packageId : null,
        quoteId: q.quoteId,
        building: null,
        scope: null,
        message: `${q.supplier} accepted quote #${q.quoteId}: $${r.provisional.toFixed(2)} of $${q.amount.toFixed(2)} is not priced in any building/scope — complete totals are blocked`,
        evidence: null,
        impact: r.provisional,
      });
  }

  const blockers: Blocker[] = issues
    .filter((i) => i.severity === "blocker" && !i.resolution)
    .map((i) => ({
      kind: i.category === "responsibility" ? "responsibility" : "quote",
      building: i.building,
      message: `[${i.id}] ${i.message}`,
      source: i.quoteId
        ? `quote #${i.quoteId}`
        : i.packageId
          ? `package #${i.packageId}`
          : null,
    }));

  for (const r of pkgReport) {
    r.openBlockers = issues.filter(
      (i) => open(i) && i.packageId === r.id,
    ).length;
    r.ready =
      r.openBlockers === 0 && r.basis !== "unknown" && r.basis !== "budget";
  }
  const provisionalQuotes = new Set([
    ...staleQuotes,
    ...reconciliation
      .filter((r) => cents(r.provisional) !== 0)
      .map((r) => r.quoteId),
  ]);
  return {
    lines: [...out, ...qRows, ...budgetRows],
    costAdjustments,
    additional,
    blockers,
    legacySubcontractsOverride: legacyOverride,
    report: {
      version: VENDOR_CALC_VERSION,
      rows,
      issues,
      unallocated,
      packages: pkgReport,
      reconciliation,
      complete:
        !issues.some(open) &&
        reconciliation.every((r) => cents(r.provisional) === 0),
      acceptedRefs: acceptedOk.map((q) => ({
        quoteId: q.quoteId,
        revisionNo: q.revisionNo,
        quoteGroup: q.quoteGroup,
        amount: q.amount,
        supplier: q.supplier,
        evidence: q.evidence,
        provisional: provisionalQuotes.has(q.quoteId),
      })),
    },
  };
}

function budgetLine(
  pkg: VendorPackageInput,
  building: string,
  scope: string,
  amount: number,
  source: string,
): EstimateLine {
  return {
    id: `vb:${pkg.id}@${building}:${scope}`,
    category: "vendor_budget",
    generated: {
      kind: "assembly",
      rule: `vendor-budget:${pkg.id}`,
      profile: VENDOR_CALC_VERSION,
    },
    laborOverride: true,
    building,
    scope,
    section: "VENDOR PACKAGES — PROVISIONAL BUDGET (not a quote)",
    dwg: "",
    detail: "budget",
    csi: pkg.csi,
    description: `${pkg.label} — PROVISIONAL BUDGET`,
    qty: 1,
    unit: "LS",
    waste: 0,
    materialRate: amount,
    hoursPerUnit: 0,
    responsibility: "included",
    status: "priced",
    source,
    awaitingQuote: null,
  };
}

export const defaultCsiFor = (t: PackageType) => PACKAGE_DEFS[t].csi;
