/**
 * src/lib/summaryRows.ts
 *
 * The rows of the one-page client-facing Proposal Summary, in one place.
 *
 * Why this exists: the summary is rendered twice by two unrelated renderers —
 * `SummaryDoc` (React, on screen and in the customizer's live preview) and
 * `buildQuotePdf("summary")` (a programmatic jsPDF text builder). Both used to
 * hand-write their own row lists, and they had quietly drifted apart in eight
 * places: the PDF printed the project model twice, invented a "ComEd" utility
 * the screen never showed, carried an estimator line the screen didn't, and
 * was titled "QUOTE" rather than "PROPOSAL SUMMARY".
 *
 * Both renderers now build their rows here and only decide how to *paint*
 * them, so that class of mismatch cannot come back. Never put a row, a label
 * or a visibility rule in either renderer.
 *
 * THE SAME GOES FOR A ROW'S CAPTION (`note`). It is built here, in the same
 * function and from the same numbers as the `value` it sits under — never
 * assembled in a renderer. The incentive row printed
 * "5.6 kW reduced × $0.86/W" over $9,296.00 for exactly as long as those two
 * things were made in different modules: the row summed the watt-based and
 * per-fixture incentives, the caption described only the watt half, and
 * nothing could notice.
 */

import { MARKUP_BASIS_LABEL, TAB_LABEL } from "./estimate/model";
import {
  isEstimateQuote,
  type QuoteSummary,
  type RateSource,
  wattageCoverage,
} from "./pricing";
import { formatKw, kwShown, roundHalfUp } from "./round";
import {
  type ProposalPresentation,
  summaryLabel,
  summaryNetLabel,
} from "./summaryOptions";

// ─────────────────────────────────────────────────────────────────────────────
// Caption formatting
//
// Small and local on purpose: a caption states the numbers the figure beside
// it was calculated from, so these only exist to print those numbers, never
// to recompute them.
// ─────────────────────────────────────────────────────────────────────────────

const CAPTION_USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** "$4,816.00" */
function fmtMoney(v: number): string {
  return CAPTION_USD.format(v);
}

/** "5,600" — a whole count, grouped. */
function fmtWhole(v: number): string {
  return Math.round(v).toLocaleString("en-US");
}

/**
 * A rate with just enough decimals to be the number it actually is.
 *
 * `toFixed(2)` on a $0.865/W rate prints "$0.87", and the caption then states
 * a multiplication that does not produce the figure. Trailing zeros are still
 * padded to `min`, so the familiar "$0.80/W" is unchanged.
 */
function fmtRate(v: number, min = 2, max = 4): string {
  return v.toLocaleString("en-US", {
    minimumFractionDigits: min,
    maximumFractionDigits: max,
  });
}

/** A decimal fraction as a percentage: 0.3 → "30", 0.5833 → "58". */
function fmtPct(fraction: number, max = 0): string {
  return (fraction * 100).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: max,
  });
}

/** Only an override is ever marked — see `rateSource`. */
function projectMark(own: boolean | undefined): string {
  return own ? " (this project)" : "";
}

// ─────────────────────────────────────────────────────────────────────────────
// Project Information
// ─────────────────────────────────────────────────────────────────────────────

export type SummaryInfoField = {
  key: string;
  label: string;
  value: string;
};

export type SummaryInfoBlock = {
  heading: string;
  fields: SummaryInfoField[];
  /** The wider "Scope" line, printed under the two columns. Null when blank. */
  scope: SummaryInfoField | null;
};

export function buildSummaryInfo(input: {
  presentation: ProposalPresentation;
  customer: string | null;
  contactPerson: string | null;
  contactEmail: string | null;
  siteAddress: string;
  buildingType: string | null;
  utilityCompany: string | null;
  scope: string | null;
}): SummaryInfoBlock {
  const { presentation: p } = input;
  const dash = (v: string | null | undefined) => (v?.trim() ? v.trim() : "—");

  const fields: SummaryInfoField[] = [];
  const add = (key: Parameters<typeof summaryLabel>[1], value: string) =>
    fields.push({ key, label: summaryLabel(p, key), value });

  // The customer's own name is always printed — a proposal addressed to
  // nobody is not a proposal.
  add("customer", dash(input.customer));
  if (p.options.showContact) add("showContact", dash(input.contactPerson));
  if (p.options.showEmail) add("showEmail", dash(input.contactEmail));
  if (p.options.showSite) add("showSite", dash(input.siteAddress));
  if (p.options.showBuildingType)
    add("showBuildingType", dash(input.buildingType));
  // Never substitute a utility the project didn't name.
  if (p.options.showUtility) add("showUtility", dash(input.utilityCompany));

  const scopeValue = input.scope?.trim();
  return {
    heading: summaryLabel(p, "showProjectInfo"),
    fields,
    // A "Scope: —" line is noise on a document a customer reads, so a blank
    // scope prints nothing at all rather than an empty row.
    scope:
      p.options.showScopeField && scopeValue
        ? {
            key: "showScopeField",
            label: summaryLabel(p, "showScopeField"),
            value: scopeValue,
          }
        : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Scope of Work — narrative + the headline figures under it
// ─────────────────────────────────────────────────────────────────────────────

export type SummaryStat = {
  key: string;
  label: string;
  value: string;
  /**
   * A caveat printed beneath the figure — today only "wattage missing on 12 of
   * 40 lines". Part of the shared model rather than something each renderer
   * tacks on, for the same reason the rows are: a figure that is qualified on
   * screen and unqualified in the PDF is worse than one that is qualified
   * nowhere.
   */
  note?: string;
};

export type SummaryScopeBlock = {
  heading: string;
  /** Null when the scope description is switched off. */
  narrative: string | null;
  stats: SummaryStat[];
};

export function buildSummaryScope(input: {
  presentation: ProposalPresentation;
  narrative: string;
  fixtureCount: string;
  /** Already "—" when no line has wattage — see `withWattageCoverage`. */
  loadReduction: string;
  /** "wattage missing on 12 of 40 lines", or null when every line has it. */
  loadReductionNote?: string | null;
  projectModel: "turnkey" | "labor" | string;
}): SummaryScopeBlock {
  const { presentation: p } = input;
  const stats: SummaryStat[] = [];
  if (p.options.showFixtureCount)
    stats.push({
      key: "showFixtureCount",
      label: summaryLabel(p, "showFixtureCount"),
      value: input.fixtureCount,
    });
  if (p.options.showLoadReduction)
    stats.push({
      key: "showLoadReduction",
      label: summaryLabel(p, "showLoadReduction"),
      value: input.loadReduction,
      ...(input.loadReductionNote ? { note: input.loadReductionNote } : {}),
    });
  if (p.options.showProjectModel)
    stats.push({
      key: "showProjectModel",
      label: summaryLabel(p, "showProjectModel"),
      value: input.projectModel === "labor" ? "Labor-only" : "Turnkey",
    });

  return {
    heading: summaryLabel(p, "showScopeOfWork"),
    narrative: p.options.showScopeOfWork ? input.narrative : null,
    stats,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Investment Summary — the money
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How a row should read, not how it should look. Each renderer maps these to
 * its own styling (Tailwind classes on screen, font weight and rules in the
 * PDF) so the two can never disagree about *which* rows appear.
 */
export type SummaryFinanceRowKind =
  | "line" // a plain cost line
  | "credit" // an incentive or bonus, shown as a deduction
  | "subtotal" // bold, with a rule above it
  | "net" // the final figure
  | "deposit" // the payment note under the total
  | "custom"; // a one-off row this proposal adds

export type SummaryFinanceRow = {
  key: string;
  label: string;
  value: string;
  kind: SummaryFinanceRowKind;
  /** Draw a separating rule immediately above this row. */
  ruleAbove?: boolean;
  /** The figure itself, for a renderer that needs to reformat it. */
  amount?: number;
  /**
   * The caption printed under the label: the arithmetic behind THIS row's
   * `value`, stated in the numbers it was calculated from.
   *
   * Built beside the value in `buildSummaryFinance`. A renderer prints it and
   * never composes one of its own — see the header of this file.
   */
  note?: string;
  /** A caveat about the data behind the figure — today, missing wattage. */
  caveat?: string;
};

export type SummaryFinanceBlock = {
  heading: string;
  rows: SummaryFinanceRow[];
  /** How many cost lines survived the toggles — drives the final row's wording. */
  visibleBreakdownRows: number;
};

/**
 * The parts of a computed quote the money rows are built from.
 *
 * A `Pick` rather than the whole `QuoteSummary` so a test can state exactly
 * the figures a row set depends on — but every field here comes straight off
 * `computeQuote`, captions included.
 */
export type SummaryFinanceSummary = Pick<
  QuoteSummary,
  | "preTaxNet"
  | "salesTax"
  | "salesTaxPct"
  | "materials"
  | "labor"
  | "equipmentAndRecycling"
  | "subtotal"
  | "misc"
  | "unitPriceAdjustment"
  | "wattIncentive"
  | "manualIncentive"
  | "manualIncentiveRates"
  | "incentive"
  | "bonus"
  | "preTaxNet"
  | "salesTaxPct"
  | "salesTax"
  | "net"
  | "deposit"
  | "wattsReduced"
  | "fixtureLineCount"
  | "linesMissingWattage"
  | "allWattageMissing"
> &
  Partial<
    Pick<
      QuoteSummary,
      "taxMode" | "itemTax" | "estimateLineCount" | "estimateMarkupLines"
    >
  >;

/** How many distinct per-fixture rates are worth printing as products. */
const MAX_RATE_TERMS = 3;

/**
 * "$44.80 × 100 fixtures", or one product per rate when the grid has more
 * than one — an average would be a number the figure was never calculated
 * from. Past a handful of rates the caption would be longer than the row, so
 * it states the total and what it covers instead.
 */
function manualIncentiveNote(
  summary: Pick<
    SummaryFinanceSummary,
    "manualIncentive" | "manualIncentiveRates"
  >,
): string {
  const groups = summary.manualIncentiveRates;
  const fixtures = (qty: number) =>
    `${fmtWhole(qty)} ${qty === 1 ? "fixture" : "fixtures"}`;
  if (groups.length > 0 && groups.length <= MAX_RATE_TERMS) {
    return groups
      .map((g) => `${fmtMoney(g.rate)} × ${fixtures(g.qty)}`)
      .join(" + ");
  }
  const total = groups.reduce((sum, g) => sum + g.qty, 0);
  return `${fmtMoney(summary.manualIncentive)} across ${fixtures(total)}`;
}

export function buildSummaryFinance(input: {
  presentation: ProposalPresentation;
  isTurnkey: boolean;
  summary: SummaryFinanceSummary;
  /**
   * The rates this quote is actually priced at — i.e. after
   * `effectivePricingSettings`. The captions state these numbers, so the
   * workspace defaults would print a rate the figures weren't calculated
   * with.
   */
  incentivePerWatt: number;
  madeInIllinoisBonusPct: number;
  depositPct: number;
  /** Which rates are the project's own, so a caption can say "(this project)". */
  rates?: RateSource | null;
  formatCurrency: (n: number) => string;
  formatCredit: (n: number) => string;
}): SummaryFinanceBlock {
  const { presentation: p, summary, isTurnkey } = input;
  const rows: SummaryFinanceRow[] = [];
  const coverage = wattageCoverage(summary);

  // Materials are $0 by design on a labor-only job, so the row is suppressed
  // regardless of the flag. Each incentive row prints only when it has a
  // figure of its own — the Materials rule, applied to the split: a "$0.00"
  // row states arithmetic nobody needs to check.
  /**
   * Misc and the sheet-formula adjustment are both inside `subtotal` (see
   * its definition in `@/lib/pricing`) and neither had a row, so the cost
   * lines above the subtotal did not add up to it: Q-00012 printed
   * $9,200 + $6,000 + $36,400 over a subtotal of $52,100.
   *
   * Each appears only when it is non-zero — most quotes have neither, and
   * two permanent "$0.00" rows would be worse than the gap they close. The
   * adjustment can be negative, so the test is `!== 0`, not `> 0`.
   */
  const showMisc = p.options.showMisc && summary.misc !== 0;
  const showSheetAdjustment =
    p.options.showSheetAdjustment && summary.unitPriceAdjustment !== 0;

  const showUtilityIncentive =
    isTurnkey && p.options.showIncentive && summary.wattIncentive > 0;
  /**
   * Deliberately NOT gated on `isTurnkey`. `computeQuote` does not zero a
   * per-fixture rebate for a labor-only job — `incentive = wattIncentive +
   * manualIncentive` — so `net` deducts it, and a hidden row would leave the
   * summary not adding up.
   */
  const showManualIncentive =
    p.options.showManualIncentive && summary.manualIncentive > 0;
  const showBonus =
    showUtilityIncentive && p.options.showBonus && summary.bonus > 0;

  const estimate = isEstimateQuote(summary);
  const estimateMarkups = estimate
    ? (summary.estimateMarkupLines ?? []).filter((m) => m.amount !== null)
    : [];
  const visibleBreakdownRows =
    estimateMarkups.length +
    [
      showMisc,
      showSheetAdjustment,
      p.options.showSubtotal,
      showUtilityIncentive,
      showManualIncentive,
      showBonus,
    ].filter(Boolean).length;

  // Materials, Labor and Equipment & Recycling are no longer printed: the
  // totals block starts at the Subtotal (requested by the customer).
  if (showMisc)
    rows.push({
      key: "showMisc",
      label: summaryLabel(p, "showMisc"),
      value: input.formatCurrency(summary.misc),
      kind: "line",
      amount: summary.misc,
    });
  if (showSheetAdjustment)
    rows.push({
      key: "showSheetAdjustment",
      label: summaryLabel(p, "showSheetAdjustment"),
      value: input.formatCurrency(summary.unitPriceAdjustment),
      kind: "line",
      amount: summary.unitPriceAdjustment,
      note: "the difference a rewritten formula on the costing sheet makes",
    });
  // Estimate layout: per-tab markups sit inside the subtotal, each with its
  // basis stated, plus the reminder that labour is hours × rate.
  if (estimate) {
    for (const m of estimateMarkups) {
      if (m.amount === null) continue;
      rows.push({
        key: `estimateMarkup:${m.id}`,
        label: `${TAB_LABEL[m.tab] ?? m.tab} · ${m.label}`,
        value: input.formatCurrency(m.amount),
        kind: "line",
        amount: m.amount,
        note: `${fmtRate(m.pct ?? 0, 0, 4)}% ${MARKUP_BASIS_LABEL[m.basis]}`,
      });
    }
  }
  if (p.options.showSubtotal)
    rows.push({
      key: "showSubtotal",
      label: summaryLabel(p, "showSubtotal"),
      value: input.formatCurrency(summary.subtotal),
      kind: "subtotal",
      ruleAbove: true,
      amount: summary.subtotal,
      ...(estimate
        ? {
            note: "material + labour, where labour is hours × the project's labour rate, plus markups",
          }
        : {}),
    });
  // The utility rebate and the per-fixture rebates are two different sums,
  // earned two different ways, and only the first carries the bonus. Printed
  // as one row they could only ever have one caption, and that caption
  // described $4,816.00 while sitting over $9,296.00.
  const utilityLabel = summaryLabel(p, "showIncentive");
  if (showUtilityIncentive)
    rows.push({
      key: "showIncentive",
      label: utilityLabel,
      value: input.formatCredit(summary.wattIncentive),
      kind: "credit",
      amount: summary.wattIncentive,
      // In watts, not kW: "5.6 kW × $0.86/W" reads as $4.82 to anyone who
      // checks it, which is how the original was caught.
      note: `${fmtWhole(summary.wattsReduced)} W reduced × $${fmtRate(
        input.incentivePerWatt,
      )}/W${projectMark(input.rates?.incentivePerWatt === "project")}`,
      ...(coverage.note ? { caveat: coverage.note } : {}),
    });
  if (showManualIncentive)
    rows.push({
      key: "showManualIncentive",
      label: summaryLabel(p, "showManualIncentive"),
      value: input.formatCredit(summary.manualIncentive),
      kind: "credit",
      amount: summary.manualIncentive,
      note: manualIncentiveNote(summary),
    });
  if (showBonus)
    rows.push({
      key: "showBonus",
      label: summaryLabel(p, "showBonus"),
      value: input.formatCredit(summary.bonus),
      kind: "credit",
      amount: summary.bonus,
      // Names the row it is a percentage OF, as this quote prints that row —
      // so renaming the utility line can't leave the caption pointing at
      // something the reader can't find. And never at the total: the bonus
      // is a percentage of the watt-based part alone.
      note: `${fmtPct(input.madeInIllinoisBonusPct, 2)}% of the ${utilityLabel}`,
    });

  const before = p.customRows.filter((r) => r.position === "before_total");
  for (const row of before)
    rows.push({
      key: `custom:${row.id}`,
      label: row.label,
      value: row.value,
      kind: "custom",
    });

  /**
   * Sales tax, and only when there is some.
   *
   * No visibility flag, deliberately: a tax that has been charged is not a
   * presentation preference, and a proposal showing a total that is $1,050
   * larger than its own arithmetic with nothing to account for the difference
   * is not a proposal anybody can check. A quote with no rate prints exactly
   * the rows it printed before — one final figure, no "$0.00 tax" line.
   *
   * The pre-tax row is pushed as a `subtotal` rather than a second `net`:
   * `net` is the figure the customer pays, and two rows claiming to be the
   * total is how a reader ends up signing the wrong one.
   */
  const hasSalesTax = summary.salesTax > 0;
  if (hasSalesTax) {
    rows.push({
      key: "preTaxNet",
      label: "Investment before tax",
      value: input.formatCurrency(summary.preTaxNet),
      kind: "subtotal",
      amount: summary.preTaxNet,
      ruleAbove: visibleBreakdownRows + before.length > 0,
    });
    const item = summary.taxMode === "item" ? summary.itemTax : null;
    if (item) {
      /**
       * Item-level tax: never labelled as one project-wide percentage when
       * rows use different rates. The caption breaks the tax down by rate,
       * each on the taxable amount it was charged on.
       */
      const groups = item.byRate.filter((g) => g.tax > 0);
      const single = groups.length === 1 ? groups[0] : null;
      rows.push({
        key: "salesTax",
        label: single
          ? `Sales tax (${fmtRate(single.pct, 0, 4)}%)`
          : "Sales tax",
        value: input.formatCurrency(summary.salesTax),
        kind: "line",
        amount: summary.salesTax,
        note: `${groups
          .map(
            (g) =>
              `${fmtRate(g.pct, 0, 4)}% of ${fmtMoney(g.taxable)}${
                single ? "" : ` = ${fmtMoney(g.tax)}`
              }`,
          )
          .join("; ")} (taxable materials and charges, before incentives)`,
      });
    } else
      rows.push({
        key: "salesTax",
        // The rate is in the LABEL because that is what names the row; the
        // caption states the multiplication it came from, as every other
        // caption here does.
        label: `Sales tax (${fmtRate(summary.salesTaxPct, 0, 4)}%)`,
        value: input.formatCurrency(summary.salesTax),
        kind: "line",
        amount: summary.salesTax,
        note: `${fmtRate(summary.salesTaxPct, 0, 4)}% of ${fmtMoney(
          Math.max(0, summary.preTaxNet),
        )}`,
      });
  }

  // With every cost line hidden there is nothing left to be "net" of, so the
  // final figure reads as a plain "Total" — unless the quote renames it.
  //
  // With sales tax on it, the final figure is not "net" of anything the
  // reader can see either: it is the pre-tax investment plus the tax row
  // directly above it, and it says so.
  const netLabel = summaryLabel(
    p,
    "net",
    hasSalesTax
      ? "Total investment including tax"
      : summaryNetLabel(visibleBreakdownRows + before.length),
  );
  rows.push({
    key: "net",
    label: netLabel,
    value: input.formatCurrency(summary.net),
    kind: "net",
    amount: summary.net,
    ruleAbove: hasSalesTax || visibleBreakdownRows + before.length > 0,
  });

  if (p.options.showDeposit)
    rows.push({
      key: "showDeposit",
      // The percentage moved out of the label and into a caption built from
      // the deposit figure itself, so "(30%)" can no longer be a number typed
      // beside one worked out elsewhere. It also names the figure it is a
      // percentage of, which the bare "(30%)" never did.
      label: summaryLabel(p, "showDeposit"),
      value: input.formatCurrency(summary.deposit),
      kind: "deposit",
      amount: summary.deposit,
      note: `${fmtPct(input.depositPct, 2)}% of ${netLabel}`,
    });

  for (const row of p.customRows.filter((r) => r.position === "after_total"))
    rows.push({
      key: `custom:${row.id}`,
      label: row.label,
      value: row.value,
      kind: "custom",
    });

  return {
    heading: summaryLabel(p, "investmentSection"),
    rows,
    visibleBreakdownRows,
  };
}

/**
 * The incentive rows as one readable sentence, for the footnote under the
 * energy chart: "ComEd Incentive: 5,600 W reduced × $0.86/W = $4,816.00".
 *
 * Built from the rows themselves rather than re-derived, because the footnote
 * had its own copy of the same broken claim — "ComEd incentive applied at
 * $0.86/W reduced = $9,296.00" — and a second place to fix is a second place
 * to forget.
 */
export function describeIncentiveRows(
  rows: SummaryFinanceRow[],
  /**
   * How to print the amount here. Separate from the row's own `value`
   * because a credit reads as "($4,816.00)" in a column of figures and as a
   * negative number in the middle of a sentence.
   */
  formatAmount: (n: number) => string,
): { label: string; note: string; value: string }[] {
  return rows
    .filter((r) => r.kind === "credit" && r.note)
    .map((r) => ({
      label: r.label,
      note: r.note ?? "",
      value: formatAmount(r.amount ?? 0),
    }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Energy Savings & Incentives — the four stat cards
//
// Only ever appears on the full document and the full PDF, but for the same
// reason as everything else in this file: those are two unrelated renderers
// that each hand-wrote the four values AND the four captions under them, and
// they had already diverged (the PDF replaced the load-reduction caption
// with the wattage caveat, the screen printed both).
// ─────────────────────────────────────────────────────────────────────────────

export type EnergyStatKey =
  | "loadReduced"
  | "energySaved"
  | "billSavings"
  | "payback";

export type EnergyStat = {
  key: EnergyStatKey;
  label: string;
  /** The figure as printed — "—" when no line has wattage. */
  value: string;
  /**
   * The arithmetic behind that figure, in the numbers it came from. Built
   * here beside the value, for the same reason a finance row's `note` is.
   *
   * Simple payback is the one exception and says so: "net of incentives"
   * qualifies the figure rather than restating it.
   */
  note: string;
};

export type EnergyStatsSummary = Pick<
  QuoteSummary,
  | "wattsReduced"
  | "totalWattsBefore"
  | "kwhPerYear"
  | "billSavingsPerYear"
  | "simplePaybackYears"
  | "fixtureLineCount"
  | "linesMissingWattage"
  | "allWattageMissing"
>;

export function buildEnergyStats(input: {
  summary: EnergyStatsSummary;
  /** Already through `effectivePricingSettings`. */
  energyRatePerKwh: number;
  annualOperatingHours: number;
  rates?: RateSource | null;
  formatCurrency: (n: number) => string;
}): EnergyStat[] {
  const { summary, rates } = input;
  const coverage = wattageCoverage(summary);
  // All three of the first cards come out of the same wattage, so when none
  // of it is known they all read "—" rather than a measured-looking zero.
  const dash = (v: string) => (coverage.noneKnown ? "—" : v);

  /**
   * The chain is computed from the figures it PRINTS, not from the engine's
   * unrounded ones.
   *
   * Each of these three cards states the multiplication behind it, so a
   * reader with a calculator can follow kW → kWh → dollars. That only works
   * if each step consumes the number the step above actually showed. It used
   * to consume the unrounded value instead, and printed
   * "4.8 kW × 5,160 hrs/yr" above a kWh figure worked out from 4.85 —
   * arithmetic that does not come out, over a kW figure that was itself
   * `toFixed(1)` rounding 4.85 DOWN because 4.85 is 4.8499… in binary.
   *
   * The cost is that Bill Savings can differ from the engine's figure by a
   * few cents, which is noise on an estimate. The benefit is that every
   * sentence on the card is true. `summaryRows.test.ts` asserts it.
   */
  const kw = kwShown(summary.wattsReduced);
  const kwhPerYear = roundHalfUp(kw * input.annualOperatingHours);
  const billSavings = kwhPerYear * input.energyRatePerKwh;

  // The displayed percentage is rounded; nothing is calculated from it.
  const fraction =
    summary.totalWattsBefore > 0
      ? summary.wattsReduced / summary.totalWattsBefore
      : 0;

  return [
    {
      key: "loadReduced",
      label: "Connected Load Reduced",
      value: dash(formatKw(summary.wattsReduced)),
      note: `${fmtPct(fraction)}% lower connected load`,
    },
    {
      key: "energySaved",
      label: "Energy Saved / Yr",
      value: dash(`${fmtWhole(kwhPerYear)} kWh`),
      note: `${kw.toFixed(2)} kW × ${fmtWhole(input.annualOperatingHours)} hrs/yr${projectMark(
        rates?.annualOperatingHours === "project",
      )}`,
    },
    {
      key: "billSavings",
      label: "Bill Savings / Yr",
      value: dash(input.formatCurrency(billSavings)),
      note: `${fmtWhole(kwhPerYear)} kWh × $${fmtRate(
        input.energyRatePerKwh,
        3,
        5,
      )}/kWh${projectMark(rates?.energyRatePerKwh === "project")}`,
    },
    {
      key: "payback",
      label: "Simple Payback",
      value:
        summary.simplePaybackYears != null
          ? `${summary.simplePaybackYears.toFixed(1)} yrs`
          : "—",
      note: "net of incentives",
    },
  ];
}
