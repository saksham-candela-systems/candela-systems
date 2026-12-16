/**
 * src/lib/pricing.ts
 *
 * Pure, dependency-free pricing engine for Candela Systems quotes.
 * No React, no DB, no server imports — safe to call from both the
 * server (recalc on save) and the browser (live quote editor).
 *
 * All percentage fields coming from the DB are stored as decimals:
 *   materialMarkupPct = 0.15  →  15 %
 *   depositPct        = 0.30  →  30 %
 *   madeInIllinoisBonusPct = 0.10 → 10 %
 *
 * Dollar / rate fields are plain numbers:
 *   incentivePerWatt  = 0.80  →  $0.80 / watt reduced
 *   energyRatePerKwh  = 0.123 →  $0.123 / kWh
 *
 * ONE exception, and it is deliberate:
 *   salesTaxPct       = 10.5  →  10.5 %
 * It is a PERCENTAGE, because it is the number the estimator types into the
 * form and the number the proposal prints. It is labelled as such at every
 * boundary that carries it.
 */

import {
  applyMarkups,
  type EstimateMarkup,
  parseMarkups,
} from "@/lib/estimate/model";
import {
  computeItemTax,
  type ItemTaxResult,
  normalizeTaxMode,
  type TaxMode,
} from "./itemTax";
import { roundToCent } from "./round";

// ---------------------------------------------------------------------------
// Input types
// Numeric columns from Drizzle return `string | null`; integers return
// `number | null`. We accept both so callers don't need to coerce first.
// ---------------------------------------------------------------------------

export type CalcLineItem = {
  kind: "fixture" | "equipment";
  qty: string | number; // integer column, but edit-buffer state can hold either

  // ── fixture-only ────────────────────────────────────────────────────────
  /** Existing fixture description (for reference only — not used in math). */
  description?: string | null;
  laborCostPer?: string | number | null;
  materialCostPer?: string | number | null;
  recyclingCostPer?: string | number | null;
  /**
   * Per-fixture wattage, or `null`/absent when nobody has measured it.
   *
   * A `wattsAfter` of 0 is a REAL value — a fixture being removed or delamped
   * — and earns the full reduction. A null earns nothing, exactly as it always
   * has, but is now counted (see `linesMissingWattage`) so the quote can say
   * the figure is incomplete instead of printing a confident 0.0 kW.
   */
  wattsBefore?: number | null;
  wattsAfter?: number | null;
  /** Misc $ per fixture (job-cost intake grid). Defaults to 0 when omitted. */
  miscCostPer?: string | number | null;
  /**
   * Per-line markup override, decimal (0.25 = 25%). When set, overrides the
   * global `settings.materialMarkupPct` for this line's material sell price.
   */
  materialMarkupPct?: string | number | null;
  /** Manual $ incentive credited per fixture (job-cost intake grid). Added on top of the watt-based incentive. */
  incentivePerFixture?: string | number | null;
  /**
   * Price per fixture as calculated by the intake sheet, used INSTEAD of
   * labor + material sell + recycling + misc.
   *
   * Only set when the user rewrote one of the sheet's pricing formulas (Unit
   * Price, Material Sell, Labor $ or Subtotal), so the quote shows the same
   * money the form promised. Null/absent for every ordinary line, which keeps
   * the standard arithmetic in charge — including for anything edited by hand
   * on the quote page afterwards, which clears this field.
   */
  unitPriceOverride?: string | number | null;

  /**
   * Item-level sales tax choice (read only when `settings.taxMode` is
   * "item"). Absent/null = inherit the project default.
   */
  taxChoice?: string | null;
  /** Custom rate, PERCENTAGE. Only used when taxChoice = "custom". */
  taxRatePct?: string | number | null;

  // ── equipment-only ──────────────────────────────────────────────────────
  unitPrice?: string | number | null;

  /**
   * Estimate-layout tab. Set on every line written by the Estimate grid:
   * such a line prices as qty × $/unit material + qty × unit hours × labour
   * rate (`laborCostPer` already holds hours × rate). No per-line markup,
   * recycling, misc, incentive or override applies — markups are explicit
   * per-tab lines (`settings.estimateMarkups`). Null on a line written by the
   * retired retrofit layout, which keeps its stored arithmetic until edited.
   */
  tab?: string | null;
};

export type CalcSettings = {
  /** Stored as decimal: 0.15 = 15 % */
  materialMarkupPct: string | number;
  /** Stored as decimal: 0.30 = 30 % */
  depositPct: string | number;
  /** $/watt reduced (e.g. 0.80) */
  incentivePerWatt: string | number;
  /** $/kWh (e.g. 0.123) */
  energyRatePerKwh: string | number;
  /**
   * hrs/yr (e.g. 4160).
   *
   * `string | number` like every other rate: a per-project override comes out
   * of an integer column, and something downstream calls `.toLocaleString()`
   * on this value. Narrowing it to `number` only worked while there was
   * exactly one source.
   */
  annualOperatingHours: string | number;
  /** Stored as decimal: 0.10 = 10 % */
  madeInIllinoisBonusPct: string | number;
  /**
   * Optional sales tax, as a PERCENTAGE — `10.5` is 10.5%.
   *
   * The one percentage in here that is NOT a decimal fraction, and said so at
   * every boundary that carries it (`projects.sales_tax_pct`, the form field,
   * `salesTaxBreakdown` below). It is the number the estimator types and the
   * number the proposal prints, and converting it to a fraction at the edges
   * is how a rate ends up divided by a hundred twice.
   *
   * Absent, null or blank means **no sales tax**, which is what every quote
   * had before this existed — so an omitted value reproduces the old totals
   * exactly, down to the lack of a rounding step.
   */
  salesTaxPct?: string | number | null;
  /**
   * "project" (legacy, default): one rate on the investment after
   * incentives. "item": per-row rates on material selling amounts, project
   * charges at `salesTaxPct`, before incentives. See `@/lib/itemTax`.
   */
  taxMode?: TaxMode | string | null;
  /** The project's Estimate markup lines (per tab, explicit basis). */
  estimateMarkups?: EstimateMarkup[];
};

// ---------------------------------------------------------------------------
// Which rates a quote is actually priced at
// ---------------------------------------------------------------------------

/**
 * A project's own energy and incentive rates, where it has any.
 *
 * Null on each field means "use the workspace default", which is what every
 * project had before these existed — so a null everywhere reproduces today's
 * behaviour exactly.
 */
export type ProjectRateOverrides = {
  energyRatePerKwh?: string | number | null;
  annualOperatingHours?: string | number | null;
  incentivePerWatt?: string | number | null;
  /**
   * This job's sales tax rate, as a percentage. Null = no sales tax.
   *
   * Unlike the three above there is no workspace default to fall back to: tax
   * is a property of where the job is, not of the company, and there is no
   * `pricing_settings.sales_tax_pct` to inherit. Absent therefore means zero
   * rather than "use the default".
   */
  salesTaxPct?: string | number | null;
  /** The project's tax calculation mode. Absent = legacy "project". */
  taxMode?: string | null;
  /** JSON `EstimateMarkup[]` (projects.estimate_markups). */
  estimateMarkups?: string | null;
};

/** Which of the three rates this quote is using its own value for. */
export type RateSource = {
  energyRatePerKwh: "project" | "workspace";
  annualOperatingHours: "project" | "workspace";
  incentivePerWatt: "project" | "workspace";
  /** True when the project overrides at least one of them. */
  anyOverridden: boolean;
};

/** A value that is present and usable as a rate. Blank and junk read as absent. */
function overridden(v: string | number | null | undefined): boolean {
  if (v == null || v === "") return false;
  return Number.isFinite(Number(v));
}

/**
 * THE rates a quote is priced at — the workspace defaults, with this
 * project's own values applied wherever it has one.
 *
 * **Every** `computeQuote` call goes through this.** That is not a style
 * preference: the same quote is priced by twelve different call sites (the
 * quote page three times, both PDFs, the stored-totals paths, the dashboard,
 * snapshots, Lumen), and a resolver applied to some of them would mean the
 * dashboard and the quote page showing different money for one job.
 * `pricingResolver.test.ts` fails if a module calls `computeQuote` without
 * importing this.
 *
 * A project with no overrides returns the settings unchanged, so nothing
 * about an existing quote moves.
 */
export function effectivePricingSettings<T extends CalcSettings>(
  settings: T,
  project?: ProjectRateOverrides | null,
): T {
  if (!project) return settings;
  // Generic and spread, so a caller that passes the whole `pricing_settings`
  // row keeps its company fields — and `analyzeQuote`, whose settings type is
  // a different shape entirely, keeps its labour rates.
  return {
    ...settings,
    ...(overridden(project.energyRatePerKwh)
      ? { energyRatePerKwh: project.energyRatePerKwh as string | number }
      : {}),
    ...(overridden(project.annualOperatingHours)
      ? {
          annualOperatingHours: project.annualOperatingHours as string | number,
        }
      : {}),
    ...(overridden(project.incentivePerWatt)
      ? { incentivePerWatt: project.incentivePerWatt as string | number }
      : {}),
    /**
     * Sales tax is only ever the project's. There is no workspace rate to
     * keep when the project has none — a project with a null column is a
     * project with no sales tax — but the key is still only written when the
     * column holds a usable number, so a caller that passed a rate in the
     * settings object (a preview, a test) keeps it.
     */
    ...(overridden(project.salesTaxPct)
      ? { salesTaxPct: project.salesTaxPct as string | number }
      : {}),
    ...(project.taxMode != null
      ? { taxMode: normalizeTaxMode(project.taxMode) }
      : {}),
    ...(project.estimateMarkups
      ? { estimateMarkups: parseMarkups(project.estimateMarkups) }
      : {}),
  } as T;
}

// ---------------------------------------------------------------------------
// Sales tax
// ---------------------------------------------------------------------------

/** The widest rate that is a rate rather than a typo. */
export const MAX_SALES_TAX_PCT = 100;

/**
 * A sales-tax rate as a number, or null when there isn't one.
 *
 * Blank, null, `0`, negative, non-finite and anything over 100 all come back
 * as null — "no sales tax" — so a junk value can never silently multiply a
 * total. The same function runs in the form, in the save handler and on the
 * server, which is what stops the three disagreeing about whether `"abc"`
 * means zero or means stop.
 */
export function normalizeSalesTaxPct(
  value: string | number | null | undefined,
): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n <= 0) return null;
  if (n > MAX_SALES_TAX_PCT) return null;
  return n;
}

/**
 * Why a typed rate is not acceptable, or null when it is.
 *
 * Separate from `normalizeSalesTaxPct` because the two questions are
 * different: that one asks "what rate is this?", this one asks "should the
 * person be told something?". `"abc"` is no tax AND a mistake worth saying;
 * blank is no tax and nothing to say.
 */
export function salesTaxPctError(
  value: string | number | null | undefined,
): string | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return "Enter a number, or leave blank for no tax.";
  if (n < 0) return "A sales tax rate can't be negative.";
  if (n > MAX_SALES_TAX_PCT)
    return `A sales tax rate can't be more than ${MAX_SALES_TAX_PCT}%.`;
  return null;
}

export type SalesTaxBreakdown = {
  /** The rate actually applied, as a percentage. 0 when there is no tax. */
  pct: number;
  /** What the tax is charged ON — never negative. */
  taxable: number;
  /** The tax itself, to the cent. */
  tax: number;
  /** taxable + tax, to the cent. Equals the input when there is no tax. */
  total: number;
};

/**
 * Sales tax on an amount, calculated in ONE place.
 *
 * Called exactly once per quote, by `computeQuote`, on the investment AFTER
 * incentives and bonuses. Nothing else may apply it: taxing a figure that is
 * already tax-inclusive is the failure mode this exists to make impossible,
 * and it is invisible until a saved quote is saved a second time.
 *
 * A negative taxable amount (every cost covered by incentives) is taxed at
 * zero rather than producing a credit — there is no such thing as negative
 * sales tax — but the total still carries the negative figure through, so the
 * quote still says what it said.
 */
export function salesTaxBreakdown(
  preTaxAmount: number,
  pct: string | number | null | undefined,
): SalesTaxBreakdown {
  const rate = normalizeSalesTaxPct(pct);
  if (rate == null) {
    // No rounding: a quote with no sales tax must produce the exact figure it
    // produced before this feature existed.
    return { pct: 0, taxable: preTaxAmount, tax: 0, total: preTaxAmount };
  }
  const tax = roundToCent(Math.max(0, preTaxAmount) * (rate / 100));
  return {
    pct: rate,
    taxable: preTaxAmount,
    tax,
    total: roundToCent(preTaxAmount + tax),
  };
}

/**
 * Where each rate came from, so the quote can say "(this project)".
 *
 * Only an override is ever marked. Printing "(workspace default)" on a quote
 * that has no overrides would change how every existing quote and PDF reads,
 * for no information the reader didn't already assume.
 */
export function rateSource(project?: ProjectRateOverrides | null): RateSource {
  const energyRatePerKwh = overridden(project?.energyRatePerKwh)
    ? "project"
    : "workspace";
  const annualOperatingHours = overridden(project?.annualOperatingHours)
    ? "project"
    : "workspace";
  const incentivePerWatt = overridden(project?.incentivePerWatt)
    ? "project"
    : "workspace";
  return {
    energyRatePerKwh,
    annualOperatingHours,
    incentivePerWatt,
    anyOverridden:
      energyRatePerKwh === "project" ||
      annualOperatingHours === "project" ||
      incentivePerWatt === "project",
  };
}

/**
 * "$0.110/kWh · 4,380 h/yr (this project)" — the line the energy block prints.
 *
 * One builder, because the quote document, the Proposal Summary and both PDFs
 * all print it and had better agree. The suffix appears only when one of the
 * two figures in it is this project's own.
 */
export function describeEnergyBasis(
  settings: CalcSettings,
  project?: ProjectRateOverrides | null,
): string {
  const effective = effectivePricingSettings(settings, project);
  const source = rateSource(project);
  const rate = Number(effective.energyRatePerKwh);
  const hours = Number(effective.annualOperatingHours);
  const own =
    source.energyRatePerKwh === "project" ||
    source.annualOperatingHours === "project";
  return `$${rate.toFixed(3)}/kWh · ${hours.toLocaleString()} h/yr${
    own ? " (this project)" : ""
  }`;
}

/** "$0.80/W reduced (this project)" — the incentive rate and where it came from. */
export function describeIncentiveBasis(
  settings: CalcSettings,
  project?: ProjectRateOverrides | null,
): string {
  const effective = effectivePricingSettings(settings, project);
  const source = rateSource(project);
  return `$${Number(effective.incentivePerWatt).toFixed(2)}/W reduced${
    source.incentivePerWatt === "project" ? " (this project)" : ""
  }`;
}

// ---------------------------------------------------------------------------
// Per-line computed values returned alongside the summary
// ---------------------------------------------------------------------------

/**
 * Everything a fixture row is priced from, so no renderer has to recompute
 * — or, worse, print a subset of the terms beside the total of all of them.
 *
 * Every field here is already a local in the per-line pass; exposing them is
 * not extra calculation. It exists because a quote that printed
 * "$60.00 + $80.00 + $2.00" beside $159.00 was silently leaving out the
 * markup on the material and the misc charge, and a reader checking the
 * arithmetic could only conclude the quote was broken.
 */
export type FixtureCalc = {
  kind: "fixture";
  /** What this line's material costs, before markup. Zero on labor-only. */
  materialCostPer: number;
  /** The markup actually applied here: the line's own, else the global one. */
  lineMarkupFactor: number;
  /** materialCostPer × lineMarkupFactor */
  materialSellPer: number;
  laborCostPer: number;
  recyclingCostPer: number;
  miscCostPer: number;
  /** laborCostPer + materialSellPer + recyclingCostPer + miscCostPer */
  standardPricePerFixture: number;
  /** True when the intake sheet supplied its own price for this line. */
  hasOverride: boolean;
  /**
   * `standardPricePerFixture` — OR `unitPriceOverride` alone, which replaces
   * the whole sum when `hasOverride`.
   */
  pricePerFixture: number;
  /** pricePerFixture × qty */
  lineTotal: number;
  /** Item-level mode only: rate applied (percentage) and tax to the cent. 0 otherwise. */
  taxPct: number;
  tax: number;
};

export type EquipmentCalc = {
  kind: "equipment";
  /** unitPrice × qty */
  lineTotal: number;
};

export type LineCalc = FixtureCalc | EquipmentCalc;

/**
 * Each item paired with its own computed values.
 *
 * `lineCalcs` is parallel to the items array — same order, same indices — and
 * a renderer that filters the items first must NOT then index it by the
 * filtered position. Both tables on the quote did exactly that
 * (`lineCalcs[i]` for fixtures, `lineCalcs[fixtureCount + i]` for equipment),
 * which is correct only while every fixture happens to come before every
 * equipment line. With one equipment row between two fixtures, the second
 * fixture picked up the equipment's calc, failed the `kind` guard, and
 * printed its line total as $0.00.
 *
 * Pair first, filter second, and the question cannot be got wrong.
 */
export function withLineCalcs<T>(
  items: T[],
  lineCalcs: LineCalc[],
): { item: T; calc: LineCalc | undefined }[] {
  return items.map((item, i) => ({ item, calc: lineCalcs[i] }));
}

// ---------------------------------------------------------------------------
// Full quote summary returned by computeQuote()
// ---------------------------------------------------------------------------

export type QuoteSummary = {
  // ── Estimate layout ────────────────────────────────────────────────────
  /** Lines priced by the Estimate layout (material + hours × rate). */
  estimateLineCount: number;
  /** Σ per-tab markup lines, included in `subtotal`. */
  estimateMarkupTotal: number;
  estimateMarkupLines: (EstimateMarkup & { amount: number | null })[];

  // ── Markup ─────────────────────────────────────────────────────────────
  markupFactor: number; // e.g. 1.15

  // ── Per-line computed values (parallel array, same indices as input) ───
  lineCalcs: LineCalc[];

  // ── Cost breakdown ─────────────────────────────────────────────────────
  /** Sum of (materialCostPer × markupFactor × qty) across fixture rows. */
  materials: number;
  /** Sum of (materialCostPer × qty) — raw cost, no markup. */
  materialCost: number;
  /** Sum of (laborCostPer × qty) across fixture rows. */
  labor: number;
  /** Sum of (recyclingCostPer × qty) across fixture rows. */
  recycling: number;
  /** Sum of (miscCostPer × qty) across fixture rows. */
  misc: number;
  /**
   * Sum of the difference between a sheet-supplied price per fixture and the
   * standard one, × qty. Zero unless someone rewrote a pricing formula on the
   * intake sheet.
   */
  unitPriceAdjustment: number;
  /** Sum of equipment line totals. */
  equipment: number;
  /** recycling + equipment. */
  equipmentAndRecycling: number;
  /** materials + labor + misc + unitPriceAdjustment + equipmentAndRecycling */
  subtotal: number;

  // ── Wattage ────────────────────────────────────────────────────────────
  totalWattsBefore: number;
  totalWattsAfter: number;
  /** max(0, totalWattsBefore - totalWattsAfter) */
  wattsReduced: number;
  /** How many fixture lines this quote has at all. */
  fixtureLineCount: number;
  /**
   * Fixture lines with no before OR no after wattage.
   *
   * These contribute 0 to `wattsReduced` — as they always did — so no total
   * moves because of this field. What it buys is honesty: a load reduction
   * derived from half the lines can now be labelled as such, instead of a
   * quote stating "0.0 kW" with the same confidence as a measured figure.
   */
  linesMissingWattage: number;
  /** True when NO fixture line has usable wattage, so there is nothing to show. */
  allWattageMissing: boolean;

  // ── Incentives ──────────────────────────────────────────────────────────
  /**
   * wattsReduced × incentivePerWatt. Zero on a labor-only job.
   *
   * Reported separately because the two incentives are earned different ways
   * and only this one carries the Made-in-Illinois bonus. Collapsed into one
   * figure, any caption above it could describe at most half of it — which is
   * exactly what the quote used to do.
   */
  wattIncentive: number;
  /**
   * Σ(incentivePerFixture × qty) across fixture rows. Applies on every model
   * — a utility rebate per fixture is still earned on a labor-only job.
   */
  manualIncentive: number;
  /**
   * Each distinct per-fixture rate and the fixtures at it, biggest first.
   *
   * Here so the row's caption can state the products it is actually made of
   * ("$44.80 × 100 fixtures") rather than an average that only looks right.
   */
  manualIncentiveRates: { rate: number; qty: number }[];
  /** wattIncentive + manualIncentive. */
  incentive: number;
  /** wattIncentive × madeInIllinoisBonusPct. */
  bonus: number;

  // ── Net investment ─────────────────────────────────────────────────────
  /**
   * subtotal − incentive − bonus. The investment BEFORE any sales tax.
   *
   * This is what `net` used to be and still is on every quote with no sales
   * tax rate. It is kept as its own field because the two are genuinely
   * different figures the moment there is tax: the proposal prints this as
   * "Investment before tax", and it is the base the tax is calculated on.
   */
  preTaxNet: number;
  /**
   * The sales tax rate applied, as a percentage. 0 when there is none. In
   * item mode this is the project DEFAULT rate — never print it as "the" rate
   * when `itemTax.mixedRates`.
   */
  salesTaxPct: number;
  /** Which tax calculation produced `salesTax`. */
  taxMode: TaxMode;
  /** Item-level detail (per line, project charges, by-rate). Null in legacy mode. */
  itemTax: ItemTaxResult | null;
  /** roundToCent(max(0, preTaxNet) × salesTaxPct ÷ 100). 0 when there is no rate. */
  salesTax: number;
  /**
   * preTaxNet + salesTax — THE total investment, tax included.
   *
   * Every existing consumer of `net` (the stored `grand_total`, the
   * dashboard's pipeline, the manager report, the deposit, simple payback,
   * Lumen's context) wants the figure the customer actually pays, so the
   * name stayed on that figure rather than moving to the pre-tax one. With
   * no tax rate this is `preTaxNet` exactly — same number, not a rounded
   * copy of it.
   */
  net: number;
  /**
   * net × depositPct — calculated from the TAX-INCLUSIVE total.
   *
   * The deposit is a share of the invoice, and the invoice includes the tax.
   * The percentage itself is untouched.
   */
  deposit: number;

  // ── Energy savings (turnkey only) ──────────────────────────────────────
  /** (wattsReduced / 1000) × annualOperatingHours */
  kwhPerYear: number;
  /** kwhPerYear × energyRatePerKwh */
  billSavingsPerYear: number;
  /** net / billSavingsPerYear  (null if savings = 0) */
  simplePaybackYears: number | null;

  // ── Material markup ────────────────────────────────────────────────────
  /**
   * materials − materialCost: the dollars kept on materials.
   *
   * Unambiguous — margin and markup are the same number of dollars. Only
   * the percentage below depends on what it is divided by.
   */
  margin: number;
  /**
   * margin / materialCost — MARKUP on cost, not margin on the sale price.
   * Null when materialCost is 0.
   *
   * This was called `marginPct` and printed as "MARGIN %", which is a
   * different figure: on $9,200 of material sold at $8,000 cost, the markup
   * is 15.0% and the margin is 13.0%. The maths was never wrong — it is the
   * same quantity as `settings.materialMarkupPct`, it is what
   * `project.marginTargetPct` is compared against, and it is what
   * `quoteAnalyzer` tells people to change to close the gap — so the name
   * and the label moved to match it rather than the other way round.
   *
   * Margin on the sale price, if it is ever wanted, is
   * `margin / materials`, i.e. `markupPct / (1 + markupPct)`.
   */
  markupPct: number | null;

  // ── Model echo ─────────────────────────────────────────────────────────
  model: "turnkey" | "labor";
};

// ---------------------------------------------------------------------------
// How much of the wattage story this quote can actually tell
// ---------------------------------------------------------------------------

export type WattageCoverage = {
  /** Fixture lines with no usable before/after pair. */
  missing: number;
  /** Fixture lines in total. */
  total: number;
  /**
   * One plain sentence fragment to print beside any wattage-derived figure, or
   * null when every line has its wattage and there is nothing to qualify.
   */
  note: string | null;
  /**
   * True when not one fixture line has wattage. The figure itself should read
   * "—": a 0.0 kW reduction claims a measurement that was never taken, and it
   * is the one number on the quote nobody can tell apart from a real result.
   */
  noneKnown: boolean;
};

/**
 * Describes the gaps behind the load reduction, the energy saving and the
 * per-watt incentive, for whichever renderer is about to print one of them.
 *
 * Lives here, beside the arithmetic it qualifies, so the quote document, the
 * Proposal Summary and both PDFs say exactly the same thing — the same reason
 * the summary's rows are built in one place.
 */
export function wattageCoverage(
  summary: Pick<
    QuoteSummary,
    "fixtureLineCount" | "linesMissingWattage" | "allWattageMissing"
  >,
): WattageCoverage {
  const missing = summary.linesMissingWattage;
  const total = summary.fixtureLineCount;
  return {
    missing,
    total,
    note:
      missing > 0
        ? `wattage missing on ${missing} of ${total} line${total === 1 ? "" : "s"}`
        : null,
    noneKnown: summary.allWattageMissing,
  };
}

/**
 * A wattage-derived figure with its caveat attached — "18.4 kW · wattage
 * missing on 12 of 40 lines", or "—" plus the same note when nothing is known.
 */
export function withWattageCoverage(
  value: string,
  coverage: WattageCoverage,
): string {
  const shown = coverage.noneKnown ? "—" : value;
  return coverage.note ? `${shown} · ${coverage.note}` : shown;
}

// ---------------------------------------------------------------------------
// Helper: coerce string | number | null → number
// ---------------------------------------------------------------------------

function n(v: string | number | null | undefined): number {
  if (v == null) return 0;
  const x = typeof v === "number" ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
}

// ---------------------------------------------------------------------------
// Main computation
// ---------------------------------------------------------------------------

/**
 * @param items     Line items from the DB (or from state in the live editor)
 * @param settings  Pricing settings row from the DB
 * @param model     "turnkey" (default) or "labor"
 */
export function computeQuote(
  items: CalcLineItem[],
  settings: CalcSettings,
  model: "turnkey" | "labor" = "turnkey",
): QuoteSummary {
  const markupFactor = 1 + n(settings.materialMarkupPct);
  const isLabor = model === "labor";

  // ── Per-line pass ───────────────────────────────────────────────────────
  let materials = 0;
  let materialCost = 0;
  let labor = 0;
  let recycling = 0;
  let misc = 0;
  let unitPriceAdjustment = 0;
  let equipment = 0;
  let totalWattsBefore = 0;
  let totalWattsAfter = 0;
  let manualIncentive = 0;
  /** rate → fixtures at that rate, so the caption can state real products. */
  const manualIncentiveRates = new Map<number, number>();
  let fixtureLineCount = 0;
  let linesMissingWattage = 0;

  const estimateByTab = new Map<
    string,
    { mat: number; hrs: number; labor: number; total: number }
  >();
  const lineCalcs: LineCalc[] = items.map((item) => {
    const qty = n(item.qty);

    if (item.tab) {
      // Estimate line: material + hours × rate, nothing else.
      const rawMat = isLabor ? 0 : n(item.materialCostPer);
      const laborPer = n(item.laborCostPer);
      const pricePerFixture = rawMat + laborPer;
      const lineTotal = pricePerFixture * qty;
      materials += rawMat * qty;
      materialCost += rawMat * qty;
      labor += laborPer * qty;
      const tab = item.tab;
      const acc = estimateByTab.get(tab) ?? {
        mat: 0,
        hrs: 0,
        labor: 0,
        total: 0,
      };
      acc.mat += rawMat * qty;
      acc.labor += laborPer * qty;
      acc.total += lineTotal;
      estimateByTab.set(tab, acc);
      return {
        kind: "fixture",
        taxPct: 0,
        tax: 0,
        materialCostPer: rawMat,
        lineMarkupFactor: 1,
        materialSellPer: rawMat,
        laborCostPer: laborPer,
        recyclingCostPer: 0,
        miscCostPer: 0,
        standardPricePerFixture: pricePerFixture,
        hasOverride: false,
        pricePerFixture,
        lineTotal,
      };
    }
    if (item.kind === "fixture") {
      const rawMat = isLabor ? 0 : n(item.materialCostPer);
      const lineMarkupFactor =
        item.materialMarkupPct != null && item.materialMarkupPct !== ""
          ? 1 + n(item.materialMarkupPct)
          : markupFactor;
      const materialSellPer = rawMat * lineMarkupFactor;
      const laborPer = n(item.laborCostPer);
      const recyclingPer = n(item.recyclingCostPer);
      const miscPer = n(item.miscCostPer);
      const standardPricePerFixture =
        laborPer + materialSellPer + recyclingPer + miscPer;
      // A sheet-supplied price wins, so a customised pricing formula on the
      // intake form produces the same total here as it showed there.
      const hasOverride =
        item.unitPriceOverride != null && item.unitPriceOverride !== "";
      const pricePerFixture = hasOverride
        ? n(item.unitPriceOverride)
        : standardPricePerFixture;
      const lineTotal = pricePerFixture * qty;

      materials += materialSellPer * qty;
      materialCost += rawMat * qty;
      labor += laborPer * qty;
      recycling += recyclingPer * qty;
      misc += miscPer * qty;
      unitPriceAdjustment += (pricePerFixture - standardPricePerFixture) * qty;
      const incentivePer = n(item.incentivePerFixture);
      manualIncentive += incentivePer * qty;
      // Only a line that actually earns one counts towards the caption: a
      // blank rebate column would otherwise report "$0.00 × 900 fixtures".
      if (incentivePer !== 0 && qty !== 0) {
        manualIncentiveRates.set(
          incentivePer,
          (manualIncentiveRates.get(incentivePer) ?? 0) + qty,
        );
      }
      // Unchanged arithmetic: a missing wattage still contributes nothing, so
      // every total on an existing quote comes out exactly as it did before.
      totalWattsBefore += (item.wattsBefore ?? 0) * qty;
      totalWattsAfter += (item.wattsAfter ?? 0) * qty;

      fixtureLineCount += 1;
      // Either end missing makes the line unusable: a before with no after
      // says nothing about the reduction, and vice versa. `== null` on
      // purpose — 0 is a measured value, not a gap.
      if (item.wattsBefore == null || item.wattsAfter == null) {
        linesMissingWattage += 1;
      }

      return {
        kind: "fixture",
        taxPct: 0,
        tax: 0,
        materialCostPer: rawMat,
        lineMarkupFactor,
        materialSellPer,
        laborCostPer: laborPer,
        recyclingCostPer: recyclingPer,
        miscCostPer: miscPer,
        standardPricePerFixture,
        hasOverride,
        pricePerFixture,
        lineTotal,
      };
    } else {
      // equipment
      const lineTotal = n(item.unitPrice) * qty;
      equipment += lineTotal;
      return { kind: "equipment", lineTotal };
    }
  });

  const equipmentAndRecycling = recycling + equipment;
  /**
   * Every dollar a line item charges.
   *
   * `misc` and `unitPriceAdjustment` used to be missing here even though both
   * are inside `pricePerFixture`, so a quote's line totals did not add up to
   * its own subtotal and any Misc/fixture entered on the intake form silently
   * vanished from the amount charged. This is now exactly
   * Σ(fixture line totals) + equipment.
   */
  // Estimate markups: per tab, on that tab's subtotal, explicit basis.
  let estimateMarkupTotal = 0;
  const estimateMarkupLines: (EstimateMarkup & { amount: number | null })[] =
    [];
  for (const [tab, money] of estimateByTab) {
    const m = applyMarkups(
      money,
      (settings.estimateMarkups ?? []).filter((x) => x.tab === tab),
    );
    estimateMarkupTotal += m.total;
    for (const l of m.lines) estimateMarkupLines.push(l);
  }
  const subtotal =
    materials +
    labor +
    misc +
    unitPriceAdjustment +
    equipmentAndRecycling +
    estimateMarkupTotal;
  const wattsReduced = Math.max(0, totalWattsBefore - totalWattsAfter);

  // ── Incentives (watt-based zeroed for labor-only; manual per-fixture incentives always apply) ──
  const wattIncentive = isLabor
    ? 0
    : wattsReduced * n(settings.incentivePerWatt);
  const incentive = wattIncentive + manualIncentive;
  const bonus = isLabor
    ? 0
    : wattIncentive * n(settings.madeInIllinoisBonusPct);
  /**
   * ── Sales tax ─────────────────────────────────────────────────────────
   *
   * Applied to the investment AFTER incentives and bonuses, which is the
   * amount actually invoiced, and calculated exactly ONCE — here. Nothing
   * downstream may add tax to `net`: it is already in it.
   */
  const preTaxNet = subtotal - incentive - bonus;
  const taxMode = normalizeTaxMode(settings.taxMode);
  let tax = salesTaxBreakdown(preTaxNet, settings.salesTaxPct);
  let itemTax: ItemTaxResult | null = null;
  if (taxMode === "item") {
    /**
     * Item mode: tax each fixture row's MATERIAL selling amount at its own
     * rate, project-level charges at the default, all BEFORE incentives.
     * The legacy whole-investment tax above is discarded — never both.
     */
    const fixtureIdx: number[] = [];
    const inputs = items.flatMap((item, i) => {
      const lc = lineCalcs[i];
      if (lc.kind !== "fixture") return [];
      fixtureIdx.push(i);
      return [
        {
          taxable: lc.materialSellPer * n(item.qty),
          choice: item.taxChoice,
          customPct: item.taxRatePct,
        },
      ];
    });
    itemTax = computeItemTax(inputs, equipment, settings.salesTaxPct);
    itemTax.lines.forEach((l, k) => {
      const lc = lineCalcs[fixtureIdx[k]];
      if (lc.kind === "fixture") {
        lc.taxPct = l.pct;
        lc.tax = l.tax;
      }
    });
    tax = {
      pct: itemTax.otherChargesPct,
      taxable: preTaxNet,
      tax: itemTax.totalTax,
      total: roundToCent(preTaxNet + itemTax.totalTax),
    };
  }
  const net = tax.total;
  const deposit = net * n(settings.depositPct);

  // ── Energy savings ──────────────────────────────────────────────────────
  // `n()`, not a bare `?? 0`: a per-project override arrives from an integer
  // column as a string, and string * number only happens to work.
  const kwhPerYear = (wattsReduced / 1000) * n(settings.annualOperatingHours);
  const billSavingsPerYear = kwhPerYear * n(settings.energyRatePerKwh);
  /**
   * Against `net`, i.e. the TAX-INCLUSIVE investment — the cheque the
   * customer writes is what has to be paid back, and sales tax is part of it.
   * Identical to the old figure on any quote with no tax rate.
   */
  const simplePaybackYears =
    billSavingsPerYear > 0 ? net / billSavingsPerYear : null;

  // ── Margin ──────────────────────────────────────────────────────────────
  const margin = materials - materialCost;
  // Divided by COST: this is the realised markup — the same quantity the
  // markup setting configures — not margin on the sale price.
  const markupPct = materialCost > 0 ? margin / materialCost : null;

  return {
    estimateLineCount: [...estimateByTab.values()].length
      ? items.filter((i) => i.kind === "fixture" && i.tab).length
      : 0,
    estimateMarkupTotal,
    estimateMarkupLines,
    markupFactor,
    lineCalcs,
    materials,
    materialCost,
    labor,
    recycling,
    misc,
    unitPriceAdjustment,
    equipment,
    equipmentAndRecycling,
    subtotal,
    totalWattsBefore,
    totalWattsAfter,
    wattsReduced,
    fixtureLineCount,
    linesMissingWattage,
    allWattageMissing:
      fixtureLineCount > 0 && linesMissingWattage === fixtureLineCount,
    wattIncentive,
    manualIncentive,
    manualIncentiveRates: [...manualIncentiveRates.entries()]
      .map(([rate, qty]) => ({ rate, qty }))
      .sort((a, b) => b.rate * b.qty - a.rate * a.qty),
    incentive,
    bonus,
    preTaxNet,
    salesTaxPct: tax.pct,
    salesTax: tax.tax,
    taxMode,
    itemTax,
    net,
    deposit,
    kwhPerYear,
    billSavingsPerYear,
    simplePaybackYears,
    margin,
    markupPct,
    model,
  };
}

/**
 * True when the quote is priced by the Estimate layout (material + hours ×
 * rate + markups). Retrofit-only figures — watts, kWh savings, incentives —
 * do not apply and are hidden rather than shown as zeros.
 */
export function isEstimateQuote(
  summary: Partial<Pick<QuoteSummary, "estimateLineCount">>,
): boolean {
  return (summary.estimateLineCount ?? 0) > 0;
}
