/**
 * src/lib/lineBreakdown.ts
 *
 * The sum behind one fixture row's Line Total, and what the Material sell
 * column is.
 *
 * Pure and out of the route file for the same reason as `@/lib/summaryRows`:
 * this is the text that tells an estimator the row adds up, so it has to be
 * checkable without a browser. Every number comes off the row's own
 * `FixtureCalc` — nothing here recomputes anything, which is the whole
 * point. The fixture table used to print Labor, Material COST and Recycling
 * beside a total that also contained the markup on the material and the misc
 * charge, so "$60.00 + $80.00 + $2.00 = $159.00" was what a reader was asked
 * to believe.
 */

import type { LineCalc } from "./pricing";

/**
 * Everything one fixture's price is made of.
 *
 * Structural rather than `FixtureCalc` so the COSTING SHEET can use the same
 * breakdown as the quote. `FixtureCalc` satisfies it as-is, so the quote's
 * call sites are unchanged; the sheet builds one from `standardRoleValues`.
 * Two surfaces explaining one number must not each write their own
 * explanation — the incentive caption already taught that lesson.
 */
export type UnitPriceParts = {
  laborCostPer: number;
  materialCostPer: number;
  /** The markup actually applied to this line. */
  lineMarkupFactor: number;
  materialSellPer: number;
  recyclingCostPer: number;
  miscCostPer: number;
  /** What one fixture is priced at, however that price was arrived at. */
  pricePerFixture: number;
  /** Labor + material sell + recycling + misc. */
  standardPricePerFixture: number;
  /** The intake sheet supplied this line's price outright. */
  hasOverride: boolean;
  lineTotal: number;
  /**
   * The expression behind the price, when a rewritten formula on the costing
   * sheet produced it.
   *
   * The sheet's Unit Price column is editable arithmetic, which is NOT the
   * same thing as `unitPriceOverride`: the terms are all still real, they
   * are simply not being added the standard way. Printing the standard sum
   * beside a figure that formula did not produce would be the original bug
   * in a new place, so it is stated instead.
   */
  formulaExpression?: string;
};

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const INT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const money = (n: number) => USD.format(n);
const toCent = (n: number) => Math.round(n * 100) / 100;

/**
 * True when adding the figures AS PRINTED does not reproduce the line total.
 *
 * A per-unit figure is shown to the cent while the total is calculated from
 * the unrounded one: a 15% markup on $138.52 is $159.298, printed $159.30,
 * and over 13 fixtures that is three cents. Small — but "these don't add up"
 * is exactly the complaint this module exists to answer, so it is stated
 * rather than left to be discovered with a calculator.
 */
export function roundingShows(calc: UnitPriceParts, qty: number): boolean {
  if (calc.hasOverride) return false;
  const rounded =
    toCent(calc.laborCostPer) +
    toCent(calc.materialSellPer) +
    toCent(calc.recyclingCostPer) +
    toCent(calc.miscCostPer);
  return Math.abs(rounded * qty - calc.lineTotal) >= 0.005;
}

export const ROUNDING_NOTE =
  "The figures above are rounded to the cent for display; the line total is calculated from the unrounded material sell price, so adding the rounded ones can differ by a few cents.";

/** The breakdown printed under a row's Line Total. */
export function lineTotalBreakdown(calc: UnitPriceParts, qty: number): string {
  if (calc.hasOverride) {
    return (
      `Priced by a formula on the costing sheet: ${money(calc.pricePerFixture)} per fixture ` +
      `(standard calculation: ${money(calc.standardPricePerFixture)}).\n\n` +
      `× ${INT.format(qty)} = ${money(calc.lineTotal)}`
    );
  }
  if (
    calc.formulaExpression &&
    Math.abs(calc.pricePerFixture - calc.standardPricePerFixture) >= 0.005
  ) {
    return (
      `Priced by this column's own formula:\n  ${calc.formulaExpression}\n\n` +
      `${money(calc.pricePerFixture)} per fixture ` +
      `(standard calculation: ${money(calc.standardPricePerFixture)})\n\n` +
      `× ${INT.format(qty)} = ${money(calc.lineTotal)}`
    );
  }
  return [
    `Labor          ${money(calc.laborCostPer)}`,
    calc.materialSellPer !== 0 || calc.materialCostPer !== 0
      ? `Material sell  ${money(calc.materialSellPer)}   (${money(
          calc.materialCostPer,
        )} × ${calc.lineMarkupFactor.toFixed(2)})`
      : null,
    `Recycling      ${money(calc.recyclingCostPer)}`,
    `Misc           ${money(calc.miscCostPer)}`,
    "",
    `Price/fixture  ${money(calc.pricePerFixture)}   × ${INT.format(qty)} = ${money(
      calc.lineTotal,
    )}`,
    roundingShows(calc, qty) ? `\n${ROUNDING_NOTE}` : null,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
}

/** The distinct markup factors in play on a quote, lowest first. */
function markupFactors(rows: { calc: LineCalc | undefined }[]): number[] {
  return [
    ...new Set(
      rows
        .map((r) =>
          r.calc?.kind === "fixture" ? r.calc.lineMarkupFactor : null,
        )
        .filter((f): f is number => f != null),
    ),
  ].sort((a, b) => a - b);
}

/** What the Material sell column is, and at what markup(s) on this quote. */
export function materialSellHelp(
  rows: { calc: LineCalc | undefined }[],
): string {
  const factors = markupFactors(rows);
  const at =
    factors.length === 0
      ? ""
      : factors.length === 1
        ? ` Material cost × ${factors[0].toFixed(2)} on this quote.`
        : ` Markups on this quote run from ×${factors[0].toFixed(2)} to ×${factors[
            factors.length - 1
          ].toFixed(2)}, set per line.`;
  return `What the material is sold for: its cost times the markup.${at} This is the figure inside the Line Total, and the one that adds up to Materials on the totals below.`;
}

/**
 * What the Material cost column is — and, crucially, that it is NOT the
 * figure inside the Line Total.
 *
 * With the sell column hidden, adding the printed figures across a row comes
 * up short by the markup. That is exactly the "$60.00 + $80.00 + $2.00 =
 * $159.00" complaint this module exists to answer, so the shortfall is
 * stated here rather than left to be found with a calculator.
 */
export function materialCostHelp(
  rows: { calc: LineCalc | undefined }[],
): string {
  const factors = markupFactors(rows);
  const at =
    factors.length === 0
      ? " the markup"
      : factors.length === 1
        ? ` × ${factors[0].toFixed(2)} on this quote`
        : ` × the line's own markup, which on this quote runs from ${factors[0].toFixed(
            2,
          )} to ${factors[factors.length - 1].toFixed(2)}`;
  return `What the material costs us, before markup. The Line Total charges it at this cost${at}, so adding the figures across this row comes up short by the markup — hover the Line Total for the full workings.`;
}

// ---------------------------------------------------------------------------
// Which money columns a view draws, and the footnote that goes under them
// ---------------------------------------------------------------------------

/**
 * The ways the fixture schedule is rendered.
 *
 * Named rather than inferred from a pair of booleans, because the invariant
 * below is stated per view: the columns a view draws must add up to the Line
 * Total it draws beside them.
 *
 * `"csv"` is the job-costing export. It is a working file rather than a
 * document, so it carries cost AND markup AND sell — but it still has to
 * reconcile, because the whole point of exporting to a spreadsheet is to add
 * the columns up. It did not: it printed cost and markup and then neither
 * the sell price nor the recycling charge, so a row was short by both.
 *
 * `"reviewing"` is read-only with a Lumen proposal staged against it. It
 * shows both material columns like `"editing"` does — the cost cell is where
 * a staged change is struck through and its replacement shown, so dropping
 * the column would hide the very thing the reviewer is being asked to
 * approve. The row still reconciles, against sell.
 */
export type FixtureTableView =
  | "read-only"
  | "reviewing"
  | "editing"
  | "pdf"
  | "csv";

/**
 * The per-fixture money columns a view puts on the page, in order.
 *
 * ---------------------------------------------------------------------------
 * The rule
 * ---------------------------------------------------------------------------
 *
 * **A rendered row must add up to its own Line Total.** The quote prices a
 * fixture at labour + material SELL + recycling + misc, so any view that
 * shows a material figure has to show the sell price, or the row it prints
 * is short by the markup and a reader checking it with a calculator is
 * right and the document is wrong.
 *
 * That is exactly what the read-only quote did: `isTurnkey && editing` meant
 * the sell column appeared only while editing, so the document somebody
 * checks before sending printed cost beside a total charging sell. The PDF
 * had already solved it — one Material/ea column at sell, with a footnote
 * saying so — and the screen now matches it.
 *
 * Editing is the one view that shows both, and legitimately: cost is what
 * you type and sell is what it becomes, so the pair is live feedback rather
 * than a breakdown. It still reconciles, against sell.
 */
export function fixtureMoneyColumns(
  view: FixtureTableView,
  isTurnkey: boolean,
): (
  | "laborCostPer"
  | "materialCostPer"
  | "materialSellPer"
  | "recyclingCostPer"
  | "miscCostPer"
)[] {
  const material: ("materialCostPer" | "materialSellPer")[] = !isTurnkey
    ? []
    : view === "editing" || view === "reviewing" || view === "csv"
      ? ["materialCostPer", "materialSellPer"]
      : ["materialSellPer"];
  return ["laborCostPer", ...material, "recyclingCostPer", "miscCostPer"];
}

/**
 * The columns whose printed values must sum to the Line Total.
 *
 * The same list, minus the cost column — editing shows cost AND sell, and
 * only one of them is inside the total. Anything reconciling a rendered row
 * asks for this rather than deciding for itself which of the two counts.
 */
export function fixtureReconcilingColumns(
  view: FixtureTableView,
  isTurnkey: boolean,
): ("laborCostPer" | "materialSellPer" | "recyclingCostPer" | "miscCostPer")[] {
  return fixtureMoneyColumns(view, isTurnkey).filter(
    (c) => c !== "materialCostPer",
  ) as (
    | "laborCostPer"
    | "materialSellPer"
    | "recyclingCostPer"
    | "miscCostPer"
  )[];
}

/**
 * The sentence under the fixture schedule, for whichever view is drawing it.
 *
 * One builder for the screen and the PDF. It was assembled inline in the PDF
 * and nowhere on screen, which is how the two came to describe different
 * tables — and the screen's explanation ended up in a hover, which is not
 * available on paper and is not a reconciliation.
 */
export function fixtureTableFootnote(input: {
  view: FixtureTableView;
  isTurnkey: boolean;
  /** Any row priced by a rewritten sheet formula. */
  hasOverrides: boolean;
  /** Any row where the rounded components miss the total. */
  anyRounds: boolean;
}): string {
  const { view, isTurnkey, hasOverrides, anyRounds } = input;
  const showsBoth = isTurnkey && (view === "editing" || view === "reviewing");
  return [
    isTurnkey
      ? showsBoth
        ? "Material cost is the entered figure; material sell is cost × markup and is the one inside the line total."
        : "Material is shown at sell price (cost × markup)."
      : null,
    `Labor${isTurnkey ? " + material" : ""} + recycling + misc = price per fixture, × qty = line total.`,
    hasOverrides
      ? "* Priced by a formula on the costing sheet, so this row's components do not add to its total."
      : null,
    anyRounds
      ? "Per-fixture figures are rounded to the cent for display; line totals are calculated from unrounded values."
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}
