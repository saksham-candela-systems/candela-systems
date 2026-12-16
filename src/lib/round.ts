/**
 * src/lib/round.ts
 *
 * Rounding money and power for display, without lying about the figure.
 *
 * ---------------------------------------------------------------------------
 * Why `toFixed` is not good enough
 * ---------------------------------------------------------------------------
 *
 * `toFixed` rounds the BINARY value, not the decimal one you can see. 4.85 is
 * stored as 4.84999999999999964…, so `(4850 / 1000).toFixed(1)` is `"4.8"` —
 * it rounds DOWN a number that a reader would round up. That shipped: a quote
 * printed "4.8 kW" and then computed its annual kWh from 4.85, so the
 * sentence beside the figure did not multiply out to the number under it.
 *
 * Both helpers here scale to an integer first and round that, which is what
 * makes them agree with the decimal a person sees rather than with its binary
 * approximation.
 *
 * ---------------------------------------------------------------------------
 * Rounding is for the edges
 * ---------------------------------------------------------------------------
 *
 * Nothing in here belongs in the middle of a calculation. Per-unit money is
 * deliberately stored finer than a cent (`UNIT_MONEY_DP` in `@/lib/sheetModel`)
 * precisely so that it is NOT rounded before being multiplied by a quantity.
 * These are for the last step: what gets printed, and what gets written to a
 * quote's stored totals.
 *
 * Pure, dependency-free.
 */

/**
 * Half-up to `dp` decimal places, on the decimal value rather than the binary
 * one.
 *
 * `Number.EPSILON` nudges a value that is a hair under its own decimal
 * representation — 4.8499999999999996 for 4.85 — back onto it before the
 * rounding, so .5 goes up. The nudge is relative to the magnitude, so it
 * stays a rounding correction rather than becoming a real addition on a large
 * figure.
 */
export function roundHalfUp(value: number, dp = 0): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** dp;
  const scaled = value * factor;
  const nudged = scaled + Math.sign(scaled) * Math.abs(scaled) * Number.EPSILON;
  return Math.round(nudged) / factor;
}

/** Money, to the cent. */
export function roundToCent(value: number): number {
  return roundHalfUp(value, 2);
}

/**
 * Watts as kilowatts, for printing.
 *
 * **Two decimals, not one.** A tenth of a kW is real money — at $0.24/kWh
 * over 5,160 hours a year it is about $124 — so a figure the customer is
 * asked to believe should not be rounded to a precision coarser than the one
 * the arithmetic beside it uses. One decimal was also what let "4.8 kW ×
 * 5,160 h" sit above a kWh figure computed from 4.85.
 *
 * Trailing zeroes are kept: "5.60 kW" beside "4.85 kW" reads as two figures
 * of the same kind, where "5.6" and "4.85" reads as two different precisions.
 */
export function formatKw(watts: number): string {
  return `${roundHalfUp(watts / 1000, 2).toFixed(2)} kW`;
}

/** The kW figure itself, at the precision `formatKw` prints it to. */
export function kwShown(watts: number): number {
  return roundHalfUp(watts / 1000, 2);
}

/**
 * A figure already expressed in kW, printed the way `formatKw` prints one.
 *
 * The energy chart plots kW rather than watts, and had been formatting it
 * three different ways on two documents that go out together: the screen's
 * tooltip `toFixed(1)`, its axis a bare `${v} kW`, and the PDF's axis
 * `toFixed(0)` — so one 4.85 kW reduction read "4.8 kW", "4.85 kW" and
 * "5 kW" depending on where you looked.
 */
export function formatKwValue(kw: number): string {
  return `${roundHalfUp(kw, 2).toFixed(2)} kW`;
}

/**
 * A gridline label, which is a scale rather than a figure.
 *
 * Axis ticks are evenly spaced fractions of the maximum, so two decimals on
 * every one of them is noise — but the PRECISION still has to be decided in
 * one place, or the two charts round their scales differently. It is chosen
 * from the span: a chart topping out at 13.8 kW labels whole numbers, one
 * topping out at 0.4 kW needs two.
 */
export function formatKwAxis(kw: number, axisMax: number): string {
  const dp = axisMax >= 10 ? 0 : axisMax >= 1 ? 1 : 2;
  const rounded = roundHalfUp(kw, dp);
  // Trailing zeroes dropped: a gridline is a scale, and "0 / 3 / 6 / 9 / 12"
  // reads as one where "0.0 / 3.0 / 6.0 / 9.0 / 12.0" reads as a precision
  // claim the chart is not making. A FIGURE keeps its zeroes — see
  // `formatKwValue`, where "5.60 kW" beside "4.85 kW" is the point.
  return `${rounded.toFixed(dp).replace(/\.?0+$/, "")} kW`;
}
