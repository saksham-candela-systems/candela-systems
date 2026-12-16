/**
 * src/lib/itemTax.ts
 *
 * Item-level sales tax — the ONE calculation used by the costing preview,
 * the saved quote (`computeQuote`), CSV and PDF exports, and Lumen.
 *
 * Agreed rules (item mode only — legacy "project" mode is untouched):
 *  - A fixture row's taxable amount is its MATERIAL SELLING amount:
 *    material cost × (1 + markup) × qty. Labor, misc and recycling are not
 *    taxed; internal cost is never taxed.
 *  - Each row's rate comes from its choice: project default, a custom rate,
 *    or no tax (explicit 0%).
 *  - Project-level charges (budgets, additional items, other equipment lines)
 *    are summed, floored at $0 (credits reduce, never below zero) and taxed
 *    once at the project default rate.
 *  - Tax is calculated BEFORE incentives and the bonus; those come off after.
 *  - Rounding: each row's tax and the project-charges tax are rounded half-up
 *    to the cent; total tax is the SUM of those rounded amounts, so displayed
 *    figures always add up exactly.
 *
 * Rates are PERCENTAGES (8.25 = 8.25%). Pure, dependency-free.
 */

import { roundToCent } from "./round";

export type TaxMode = "project" | "item";
export type TaxChoice = "default" | "custom" | "none";

export const MAX_ITEM_TAX_PCT = 100;

/** A row's stored tax choice. Absent/unknown = inherit the project default. */
export function normalizeTaxChoice(v: unknown): TaxChoice {
  return v === "custom" || v === "none" ? v : "default";
}

/** Read a stored/typed tax mode. Anything but "item" is the legacy mode. */
export function normalizeTaxMode(v: unknown): TaxMode {
  return v === "item" ? "item" : "project";
}

/**
 * Validate a rate a person typed (custom row rate or the project default).
 * Returns the number, or an error message. Explicit 0 is valid. Blank is
 * NOT a valid custom rate — it must never quietly become "no tax".
 */
export function parseTaxRatePct(
  value: unknown,
): { ok: true; value: number } | { ok: false; error: string } {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return { ok: false, error: "Enter a tax rate, e.g. 5 or 8.25." };
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return { ok: false, error: "Tax rate must be a number." };
  }
  const raw =
    typeof value === "string" ? value.trim().replace(/%$/, "") : value;
  if (typeof raw === "string" && !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw.trim())) {
    return { ok: false, error: "Tax rate must be a number, e.g. 8.25." };
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    return { ok: false, error: "Tax rate must be a number, e.g. 8.25." };
  }
  if (n < 0) return { ok: false, error: "A tax rate can't be negative." };
  if (n > MAX_ITEM_TAX_PCT) {
    return {
      ok: false,
      error: `A tax rate can't be more than ${MAX_ITEM_TAX_PCT}%.`,
    };
  }
  return { ok: true, value: n };
}

/** The project default as a number (blank/invalid → 0, i.e. no tax). */
export function defaultTaxPct(v: string | number | null | undefined): number {
  if (v == null || v === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_ITEM_TAX_PCT) return 0;
  return n;
}

/**
 * The rate a row is actually taxed at. An invalid custom rate returns null —
 * callers must surface it, never treat it as 0 or as the default.
 */
export function effectiveRowTaxPct(
  choice: unknown,
  customPct: string | number | null | undefined,
  projectDefaultPct: string | number | null | undefined,
): number | null {
  const c = normalizeTaxChoice(choice);
  if (c === "none") return 0;
  if (c === "default") return defaultTaxPct(projectDefaultPct);
  const parsed = parseTaxRatePct(customPct);
  return parsed.ok ? parsed.value : null;
}

/** Validation message for a row's tax setting, or null when it is fine. */
export function rowTaxError(
  choice: unknown,
  customPct: string | number | null | undefined,
): string | null {
  if (normalizeTaxChoice(choice) !== "custom") return null;
  const parsed = parseTaxRatePct(customPct);
  return parsed.ok ? null : parsed.error;
}

export type ItemTaxLineInput = {
  /** Material selling amount for the whole row (sell/unit × qty), pre-tax. */
  taxable: number;
  choice?: unknown;
  customPct?: string | number | null;
};

export type ItemTaxLine = {
  choice: TaxChoice;
  /** Effective rate, percentage. Invalid custom rates count as 0 here and are flagged. */
  pct: number;
  invalid: boolean;
  taxable: number;
  /** Rounded to the cent. */
  tax: number;
};

export type ItemTaxResult = {
  lines: ItemTaxLine[];
  /** Project-level charges (net of credits, floored at 0). */
  otherChargesTaxable: number;
  otherChargesPct: number;
  otherChargesTax: number;
  /** Σ rounded line taxes + rounded other-charges tax. */
  totalTax: number;
  /** Tax grouped by rate, highest rate first; only rates with tax or taxable > 0. */
  byRate: { pct: number; taxable: number; tax: number }[];
  /** True when more than one non-zero rate is in use. */
  mixedRates: boolean;
  invalidCount: number;
};

export function computeItemTax(
  lines: ItemTaxLineInput[],
  otherCharges: number,
  projectDefaultPct: string | number | null | undefined,
): ItemTaxResult {
  const def = defaultTaxPct(projectDefaultPct);
  const byRate = new Map<number, { taxable: number; tax: number }>();
  const add = (pct: number, taxable: number, tax: number) => {
    if (taxable <= 0 && tax === 0) return;
    const g = byRate.get(pct) ?? { taxable: 0, tax: 0 };
    g.taxable += taxable;
    g.tax = roundToCent(g.tax + tax);
    byRate.set(pct, g);
  };
  let invalidCount = 0;
  let totalTax = 0;
  const out: ItemTaxLine[] = lines.map((l) => {
    const choice = normalizeTaxChoice(l.choice);
    const eff = effectiveRowTaxPct(choice, l.customPct, projectDefaultPct);
    const invalid = eff == null;
    if (invalid) invalidCount += 1;
    const pct = eff ?? 0;
    const taxable = Number.isFinite(l.taxable) ? Math.max(0, l.taxable) : 0;
    const tax = roundToCent(taxable * (pct / 100));
    totalTax = roundToCent(totalTax + tax);
    add(pct, taxable, tax);
    return { choice, pct, invalid, taxable, tax };
  });
  const otherChargesTaxable = Math.max(
    0,
    Number.isFinite(otherCharges) ? otherCharges : 0,
  );
  const otherChargesTax = roundToCent(otherChargesTaxable * (def / 100));
  totalTax = roundToCent(totalTax + otherChargesTax);
  add(def, otherChargesTaxable, otherChargesTax);
  const groups = [...byRate.entries()]
    .map(([pct, g]) => ({ pct, taxable: g.taxable, tax: g.tax }))
    .sort((a, b) => b.pct - a.pct);
  return {
    lines: out,
    otherChargesTaxable,
    otherChargesPct: def,
    otherChargesTax,
    totalTax,
    byRate: groups,
    mixedRates: groups.filter((g) => g.pct > 0 && g.tax > 0).length > 1,
    invalidCount,
  };
}

/** "8.25%" — trims trailing zeros. */
export function formatTaxPct(pct: number): string {
  return `${Number(pct.toFixed(4))}%`;
}

/** Label for a row's choice as shown in the grid / exports. */
export function taxChoiceLabel(
  choice: unknown,
  customPct: string | number | null | undefined,
  projectDefaultPct: string | number | null | undefined,
): string {
  const c = normalizeTaxChoice(choice);
  if (c === "none") return "No tax";
  if (c === "default")
    return `Default (${formatTaxPct(defaultTaxPct(projectDefaultPct))})`;
  const p = parseTaxRatePct(customPct);
  return p.ok ? `Custom ${formatTaxPct(p.value)}` : "Custom (invalid)";
}
