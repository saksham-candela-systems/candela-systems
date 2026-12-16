/**
 * Takeoff estimate arithmetic — the ONE implementation the review workspace
 * and the Excel export both use (the export writes formulas that compute the
 * same numbers; `takeoffWorkbook.test.ts` pins the agreement).
 *
 *   material total   = qty × material $/unit
 *   labour hours     = qty × labour hours/unit
 *   labour cost      = labour hours × hourly labour rate
 *
 * Labour here is in HOURS (the template's UNIT LAB. column). The costing
 * sheet stores MINUTES; the only conversion point is `hoursToSheetMinutes`.
 *
 * Unknown (null) inputs make the dependent result unknown. Subtotals are the
 * PRICED portion and always travel with the count of what is missing.
 */
import type { Discipline } from "./types";

export type EstimateRowInput = {
  id: string;
  tab: Discipline;
  qty: number | null;
  materialRate: number | null;
  laborHours: number | null;
  reviewStatus: string;
  rateStatus: string;
};

/**
 * Hourly labour rate: one number for the whole run (legacy), or one per
 * discipline (Electrical $81, FA / Communications $77.67 in the reference
 * workbook). Rates are never mixed into installation hours.
 */
export type LaborRates =
  | number
  | null
  | Partial<Record<Discipline, number | null>>;

export function rateFor(rates: LaborRates, tab: Discipline): number | null {
  if (rates === null || typeof rates === "number") return rates;
  return rates[tab] ?? null;
}

export type EstimateRowResult = {
  id: string;
  materialTotal: number | null;
  laborHoursTotal: number | null;
  laborCost: number | null;
};

export type AdjustmentBasis =
  | "material"
  | "labor_cost"
  | "direct"
  | "running_subtotal"
  | "unknown";

export type TakeoffAdjustment = {
  id: string;
  label: string;
  /** Fraction, e.g. 0.1 for 10%. null = rate not known. */
  pct: number | null;
  basis: AdjustmentBasis;
  /** Where the adjustment came from, e.g. "Template: Electrical!L52 =L51*0.1". */
  source: string;
};

export type TabTotals = {
  tab: Discipline;
  rows: number;
  pricedMaterial: number;
  pricedLaborHours: number;
  missingQty: number;
  missingMaterialRate: number;
  missingLaborHours: number;
  placeholders: number;
};

export type EstimateTotals = {
  tabs: TabTotals[];
  material: number;
  laborHours: number;
  /** null when the labour rate is unknown. */
  laborCost: number | null;
  direct: number | null;
  adjustments: {
    id: string;
    label: string;
    basis: AdjustmentBasis;
    pct: number | null;
    amount: number | null;
  }[];
  /** Sum of everything that could be priced. Never presented as complete unless `complete`. */
  pricedTotal: number | null;
  complete: boolean;
  incompleteReasons: string[];
};

/** Rows that take part in the estimate. */
export function isActiveRow(r: { reviewStatus: string }): boolean {
  return r.reviewStatus !== "rejected" && r.reviewStatus !== "merged";
}

export function rowResult(
  r: EstimateRowInput,
  rates: LaborRates,
): EstimateRowResult {
  const laborRate = rateFor(rates, r.tab);
  const materialTotal =
    r.qty === null || r.materialRate === null ? null : r.qty * r.materialRate;
  const laborHoursTotal =
    r.qty === null || r.laborHours === null ? null : r.qty * r.laborHours;
  const laborCost =
    laborHoursTotal === null || laborRate === null
      ? null
      : laborHoursTotal * laborRate;
  return { id: r.id, materialTotal, laborHoursTotal, laborCost };
}

export function computeTakeoffEstimate(
  rows: EstimateRowInput[],
  laborRate: LaborRates,
  adjustments: TakeoffAdjustment[],
  opts: { processingComplete: boolean } = { processingComplete: true },
): EstimateTotals {
  const tabs = new Map<Discipline, TabTotals>();
  let material = 0;
  let laborHours = 0;
  for (const r of rows) {
    if (!isActiveRow(r)) continue;
    const t =
      tabs.get(r.tab) ??
      ({
        tab: r.tab,
        rows: 0,
        pricedMaterial: 0,
        pricedLaborHours: 0,
        missingQty: 0,
        missingMaterialRate: 0,
        missingLaborHours: 0,
        placeholders: 0,
      } satisfies TabTotals);
    tabs.set(r.tab, t);
    t.rows++;
    const res = rowResult(r, laborRate);
    if (r.qty === null) t.missingQty++;
    if (r.materialRate === null) t.missingMaterialRate++;
    if (r.laborHours === null) t.missingLaborHours++;
    if (r.rateStatus === "placeholder") t.placeholders++;
    if (res.materialTotal !== null) t.pricedMaterial += res.materialTotal;
    if (res.laborHoursTotal !== null) t.pricedLaborHours += res.laborHoursTotal;
  }
  for (const t of tabs.values()) {
    material += t.pricedMaterial;
    laborHours += t.pricedLaborHours;
  }
  // Each scope's hours × that scope's rate; unknown if any needed rate is missing.
  const missingRate = [...tabs.values()].some(
    (t) => t.rows > 0 && rateFor(laborRate, t.tab) === null,
  );
  const laborCost = missingRate
    ? null
    : [...tabs.values()].reduce(
        (sum, t) => sum + t.pricedLaborHours * (rateFor(laborRate, t.tab) ?? 0),
        0,
      );
  const direct = laborCost === null ? null : material + laborCost;

  let running = direct;
  const adj = adjustments.map((a) => {
    let base: number | null = null;
    if (a.basis === "material") base = material;
    else if (a.basis === "labor_cost") base = laborCost;
    else if (a.basis === "direct") base = direct;
    else if (a.basis === "running_subtotal") base = running;
    const amount = base === null || a.pct === null ? null : base * a.pct;
    if (amount !== null && running !== null) running += amount;
    return { id: a.id, label: a.label, basis: a.basis, pct: a.pct, amount };
  });

  const reasons: string[] = [];
  const sum = (k: keyof TabTotals) =>
    [...tabs.values()].reduce((s, t) => s + (t[k] as number), 0);
  if (!opts.processingComplete)
    reasons.push("Some drawing sheets were not fully read");
  if (sum("missingQty"))
    reasons.push(`${sum("missingQty")} row(s) have no quantity`);
  if (sum("missingMaterialRate"))
    reasons.push(`${sum("missingMaterialRate")} row(s) have no material rate`);
  if (sum("missingLaborHours"))
    reasons.push(`${sum("missingLaborHours")} row(s) have no labour hours`);
  if (sum("placeholders"))
    reasons.push(`${sum("placeholders")} quotation placeholder(s) not priced`);
  if (missingRate) reasons.push("Labour rate not set");
  const unknownAdj = adj.filter((a) => a.amount === null);
  if (unknownAdj.length)
    reasons.push(
      `${unknownAdj.length} markup(s) with unknown basis or rate not applied`,
    );

  return {
    tabs: [...tabs.values()],
    material,
    laborHours,
    laborCost,
    direct,
    adjustments: adj,
    pricedTotal: running,
    complete: reasons.length === 0,
    incompleteReasons: reasons,
  };
}

/** The costing sheet prices labour from minutes per unit. */
export function hoursToSheetMinutes(hours: number): number {
  return Math.round(hours * 60 * 10_000) / 10_000;
}

export function sheetMinutesToHours(minutes: number): number {
  return minutes / 60;
}

export function money(n: number | null): string {
  if (n === null) return "Unknown";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
