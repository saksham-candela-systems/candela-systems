/**
 * THE one estimate pipeline used by the screen summary, the estimating panel
 * trace, the Excel export and issued snapshots:
 *   bid → building-separated lines → assemblies (allowances) → labor/job
 *   adjustments → settings with the selected pricing policy.
 * The workbook's cached formula values are what the screen shows, so screen
 * and file cannot disagree; the decimal trace is checked against them.
 */
import type { BidResult } from "../takeoff/bid/types";
import {
  estimateLinesFromBid,
  estimateSettingsFromBid,
} from "../takeoff/est/fromBid";
import type { EstimateLine, EstimateSettings } from "../takeoff/est/workbook";
import { applyAdjustments, type RuleReport } from "./adjustments";
import {
  type AssemblyReport,
  generateAssemblies,
  type RateLookup,
} from "./assemblies";
import { adaptEstimating, type EstimatingConfig } from "./config";
import { computePolicy, type PolicyResult } from "./policy";
import {
  applyVendor,
  type VendorInput,
  type VendorReport,
} from "../vendor/apply";

export type PreparedEstimate = {
  lines: EstimateLine[];
  st: EstimateSettings;
  config: EstimatingConfig;
  rules: RuleReport[];
  assemblies: AssemblyReport[];
  trace: PolicyResult | null;
  /** Vendor quote/budget allocations applied (null = no vendor records). */
  vendor: VendorReport | null;
  /** The reviewed scope lines the RFQ and pricing both start from. */
  scopeLines: EstimateLine[];
};

export function prepareEstimateLines(
  baseLines: EstimateLine[],
  st0: EstimateSettings,
  savedSettings: unknown,
  lookup: RateLookup,
  vendorInput: VendorInput | null = null,
): PreparedEstimate {
  const config = adaptEstimating(
    (savedSettings as { estimating?: unknown } | null)?.estimating,
  );
  const st: EstimateSettings = { ...st0 };
  const p = config.policy;
  if (p) {
    st.laborRate = p.wage.confirmed
      ? {
          value: p.wage.value,
          source: `project wage confirmed${p.wage.confirmedBy ? ` by ${p.wage.confirmedBy}` : ""} (${p.wage.source})`,
        }
      : {
          value: null,
          source: `${p.wage.source}; not used until confirmed for this job`,
        };
  }
  const asm = generateAssemblies(baseLines, config.assemblies, lookup);
  const vend =
    vendorInput && (vendorInput.packages.length || vendorInput.accepted.length)
      ? applyVendor([...baseLines, ...asm.lines], vendorInput, {
          materialTaxRate: p ? p.materialTax.rate : st.materialTax.value,
          legacySubcontracts: st.subcontracts.value,
          alternates: st.alternates.map((a) => a.id),
          hasJobCostAdjustments: config.rules.some(
            (r) => r.state === "enabled",
          ),
        })
      : null;
  if (vend) {
    st.blockers = [...(st.blockers ?? []), ...vend.blockers];
    if (vend.legacySubcontractsOverride)
      st.subcontracts = vend.legacySubcontractsOverride;
    if (!p && (vend.costAdjustments.length || vend.additional.length))
      st.blockers.push({
        kind: "quote",
        building: null,
        message:
          "A subcontract quote treatment other than 'material base' needs a selected pricing policy — choose a policy or change the treatment",
        source: null,
      });
  }
  const adj = applyAdjustments(
    vend ? vend.lines : [...baseLines, ...asm.lines],
    config.rules,
    st.laborRate.value,
  );
  const lines = adj.lines;
  let trace: PolicyResult | null = null;
  if (p) {
    const ra = p.referenceAllowance;
    const additional = [
      {
        key: "bidSecurity",
        label: "Bid security",
        amount: st.bidSecurity.value,
      },
      { key: "allowance", label: "Allowances", amount: st.allowance.value },
      {
        key: "mobilization",
        label: "Mobilization / demobilization",
        amount: st.mobilization.value,
      },
      {
        key: "subcontracts",
        label: "Sub-contracts / quotations",
        amount: st.subcontracts.value,
      },
    ];
    additional.push(...(vend?.additional ?? []));
    const costAdjustments = [
      ...adj.costAdjustments,
      ...(vend?.costAdjustments ?? []),
    ];
    const refMissing: string[] = [];
    if (ra?.enabled) {
      if (
        ra.amount === null ||
        ra.taxRate === null ||
        ra.markedUp === null ||
        ra.bonded === null
      )
        refMissing.push(
          "reference allowance tax/markup/bond treatment not chosen",
        );
      else {
        const amt = ra.amount * (1 + ra.taxRate);
        if (!ra.bonded)
          refMissing.push(
            "an unbonded reference allowance is not supported — choose bonded",
          );
        else if (ra.markedUp)
          costAdjustments.push({
            key: "refAllowance",
            label: "Reference allowance (Ardsley comparison)",
            amount: amt,
          });
        else
          additional.push({
            key: "refAllowance",
            label: "Reference allowance (Ardsley comparison)",
            amount: amt,
          });
      }
    }
    st.policy = {
      policy: p,
      costAdjustments,
      contingencyRate: adj.contingencyRate,
      additional,
    };
    // Priced portion inputs for the trace (BASE, included).
    let mat = 0;
    let hrs = 0;
    let outstanding = 0;
    for (const l of lines) {
      if (l.scope !== "BASE") continue;
      const q = l.qty === null ? null : l.qty * (1 + (l.waste ?? 0));
      if (
        q === null ||
        l.hoursPerUnit === null ||
        (l.responsibility === "included" && l.materialRate === null)
      ) {
        outstanding++;
        continue;
      }
      if (l.responsibility === "included")
        mat += q * (l.materialRate as number);
      hrs += q * l.hoursPerUnit;
    }
    trace = computePolicy(p, {
      material: mat,
      hours: hrs,
      costAdjustments,
      contingencyRate: adj.contingencyRate,
      additional,
    });
    if (outstanding) {
      trace.missing.push(
        `${outstanding} BASE line(s) not fully priced — the trace shows the priced portion`,
      );
      trace.total = null;
      const t = trace.steps.find((s) => s.key === "TOTAL");
      if (t) t.amount = null;
    }
    if (refMissing.length) {
      trace.missing.push(...refMissing);
      trace.total = null;
    }
    st.policy.extraMissing = refMissing;
  }
  return {
    lines,
    st,
    config,
    rules: adj.report,
    assemblies: asm.report,
    trace,
    vendor: vend?.report ?? null,
    scopeLines: baseLines,
  };
}

export function prepareEstimate(
  bid: BidResult,
  savedSettings: unknown,
  lookup: RateLookup,
  vendorInput: VendorInput | null = null,
): PreparedEstimate {
  return prepareEstimateLines(
    estimateLinesFromBid(bid),
    estimateSettingsFromBid(bid, savedSettings, []),
    savedSettings,
    lookup,
    vendorInput,
  );
}
