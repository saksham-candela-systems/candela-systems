/**
 * src/lib/__tests__/salesTax.test.ts
 *
 * The optional sales tax, from the rate somebody types to the rows a proposal
 * prints.
 *
 * Three things are being protected here, and only the first is arithmetic:
 *
 * 1. A quote with NO rate produces exactly the figures it produced before
 *    this feature existed — same `net`, same deposit, same row set, no
 *    rounding step introduced on the way past.
 * 2. The tax is calculated ONCE, on the investment after incentives, and the
 *    total it produces is not taxable again. Re-pricing a quote is the normal
 *    case (every save recomputes), so a compounding bug would be invisible
 *    until the third save.
 * 3. `10.5` means 10.5% and not 1050% — the one mistake that makes the number
 *    look like a bug rather than reading like one.
 */

import { describe, expect, it } from "vitest";
import {
  type CalcLineItem,
  type CalcSettings,
  computeQuote,
  effectivePricingSettings,
  MAX_SALES_TAX_PCT,
  normalizeSalesTaxPct,
  salesTaxBreakdown,
  salesTaxPctError,
} from "@/lib/pricing";
import { buildSummaryFinance } from "@/lib/summaryRows";
import {
  DEFAULT_SUMMARY_OPTIONS,
  type ProposalPresentation,
} from "@/lib/summaryOptions";

const SETTINGS: CalcSettings = {
  materialMarkupPct: "0.1500",
  depositPct: "0.3000",
  incentivePerWatt: "0.8000",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
};

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * A single equipment line, which is the cleanest way to set a subtotal to an
 * exact figure: no markup, no wattage, no incentive.
 */
const job = (amount: number): CalcLineItem[] => [
  { kind: "equipment", qty: 1, unitPrice: amount },
];

// ---------------------------------------------------------------------------
// The rate itself
// ---------------------------------------------------------------------------

describe("normalizeSalesTaxPct", () => {
  it("reads a blank, a null and an undefined as no tax", () => {
    expect(normalizeSalesTaxPct("")).toBeNull();
    expect(normalizeSalesTaxPct(null)).toBeNull();
    expect(normalizeSalesTaxPct(undefined)).toBeNull();
  });

  it("reads 0 as no tax", () => {
    expect(normalizeSalesTaxPct(0)).toBeNull();
    expect(normalizeSalesTaxPct("0")).toBeNull();
  });

  it("keeps a decimal rate as the percentage it is", () => {
    expect(normalizeSalesTaxPct("10.5")).toBe(10.5);
    expect(normalizeSalesTaxPct(8.25)).toBe(8.25);
  });

  it("refuses a negative, a non-number and a non-finite value", () => {
    expect(normalizeSalesTaxPct(-1)).toBeNull();
    expect(normalizeSalesTaxPct("abc")).toBeNull();
    expect(normalizeSalesTaxPct(Number.POSITIVE_INFINITY)).toBeNull();
    expect(normalizeSalesTaxPct(Number.NaN)).toBeNull();
  });

  it("allows 100 and refuses anything above it", () => {
    expect(normalizeSalesTaxPct(MAX_SALES_TAX_PCT)).toBe(100);
    expect(normalizeSalesTaxPct(100.01)).toBeNull();
  });
});

describe("salesTaxPctError", () => {
  it("says nothing about a blank — that is a deliberate 'no tax'", () => {
    expect(salesTaxPctError("")).toBeNull();
    expect(salesTaxPctError(null)).toBeNull();
  });

  it("says nothing about a valid rate, including 0 and 100", () => {
    expect(salesTaxPctError("0")).toBeNull();
    expect(salesTaxPctError("10.5")).toBeNull();
    expect(salesTaxPctError("100")).toBeNull();
  });

  it("explains a negative, a junk and an out-of-range value", () => {
    expect(salesTaxPctError("-5")).toMatch(/negative/i);
    expect(salesTaxPctError("abc")).toMatch(/number/i);
    expect(salesTaxPctError("101")).toMatch(/100/);
  });
});

// ---------------------------------------------------------------------------
// The arithmetic
// ---------------------------------------------------------------------------

describe("salesTaxBreakdown", () => {
  it("is the customer's example: $10,000.00 at 10.5% is $1,050.00 and $11,050.00", () => {
    const t = salesTaxBreakdown(10_000, 10.5);
    expect(t.pct).toBe(10.5);
    expect(t.tax).toBe(1050);
    expect(t.total).toBe(11_050);
  });

  it("treats 10.5 as 10.5%, not 1050%", () => {
    expect(salesTaxBreakdown(100, 10.5).tax).toBe(10.5);
  });

  it("returns the amount untouched — and unrounded — when there is no rate", () => {
    const odd = 1234.5678;
    for (const rate of ["", null, undefined, 0, "abc", -1]) {
      const t = salesTaxBreakdown(odd, rate as never);
      expect(t.tax).toBe(0);
      expect(t.pct).toBe(0);
      expect(t.total).toBe(odd);
    }
  });

  it("rounds the tax to the cent, on the decimal value", () => {
    // 7.25% of 1,234.56 is 89.5056 → 89.51 (and 89.50 if the binary value
    // were rounded instead).
    expect(salesTaxBreakdown(1234.56, 7.25).tax).toBe(89.51);
  });

  it("never charges tax on a negative investment", () => {
    const t = salesTaxBreakdown(-500, 10);
    expect(t.tax).toBe(0);
    // The figure itself still carries through — the quote still says what it
    // says, it is only the tax that is zero.
    expect(t.total).toBe(-500);
  });
});

// ---------------------------------------------------------------------------
// Through the engine
// ---------------------------------------------------------------------------

describe("computeQuote with sales tax", () => {
  it("leaves every figure alone when there is no rate", () => {
    const without = computeQuote(job(10_000), SETTINGS);
    const blank = computeQuote(job(10_000), {
      ...SETTINGS,
      salesTaxPct: "",
    });
    const zero = computeQuote(job(10_000), { ...SETTINGS, salesTaxPct: 0 });

    for (const s of [without, blank, zero]) {
      expect(s.salesTax).toBe(0);
      expect(s.salesTaxPct).toBe(0);
      expect(s.net).toBe(s.preTaxNet);
      expect(s.net).toBe(10_000);
      expect(s.deposit).toBe(3000);
    }
  });

  it("taxes the investment AFTER incentives and the bonus", () => {
    const items: CalcLineItem[] = [
      {
        kind: "fixture",
        qty: 100,
        laborCostPer: 100,
        materialCostPer: 0,
        wattsBefore: 100,
        wattsAfter: 50,
        // $5/fixture of per-fixture rebate, on top of the watt-based one.
        incentivePerFixture: 5,
      },
    ];
    const s = computeQuote(items, { ...SETTINGS, salesTaxPct: 10 });

    // Incentives and bonus come off first…
    expect(cents(s.preTaxNet)).toBe(cents(s.subtotal - s.incentive - s.bonus));
    // …and the tax is 10% of what is left, never of the subtotal.
    expect(s.salesTax).toBe(cents(s.preTaxNet * 0.1));
    expect(s.salesTax).not.toBe(cents(s.subtotal * 0.1));
    expect(s.net).toBe(cents(s.preTaxNet + s.salesTax));
  });

  it("takes the deposit from the tax-inclusive total, at the unchanged rate", () => {
    const s = computeQuote(job(10_000), { ...SETTINGS, salesTaxPct: 10.5 });
    expect(s.net).toBe(11_050);
    expect(cents(s.deposit)).toBe(cents(11_050 * 0.3));
  });

  it("does not compound when the same quote is priced again and again", () => {
    // Every save recomputes from the line items, so the only way tax could
    // compound is if `net` were ever fed back in as a subtotal. Pricing the
    // same job three times must give the same answer three times.
    const once = computeQuote(job(10_000), { ...SETTINGS, salesTaxPct: 10.5 });
    const twice = computeQuote(job(10_000), { ...SETTINGS, salesTaxPct: 10.5 });
    const thrice = computeQuote(job(10_000), {
      ...SETTINGS,
      salesTaxPct: 10.5,
    });
    expect(twice.net).toBe(once.net);
    expect(thrice.net).toBe(once.net);
    expect(once.net).toBe(11_050);
  });

  it("recalculates when the quote's own amounts change, without double counting", () => {
    const small = computeQuote(job(1000), { ...SETTINGS, salesTaxPct: 10 });
    const big = computeQuote(job(2000), { ...SETTINGS, salesTaxPct: 10 });
    expect(small.salesTax).toBe(100);
    expect(big.salesTax).toBe(200);
    expect(big.net).toBe(2200);
  });

  it("pays back against the tax-inclusive investment", () => {
    const items: CalcLineItem[] = [
      {
        kind: "fixture",
        qty: 1,
        laborCostPer: 10_000,
        materialCostPer: 0,
        wattsBefore: 1000,
        wattsAfter: 0,
      },
    ];
    const s = computeQuote(items, { ...SETTINGS, salesTaxPct: 10 });
    expect(s.simplePaybackYears).toBeCloseTo(s.net / s.billSavingsPerYear, 10);
  });

  it("refuses a rate the form would have refused", () => {
    for (const bad of [-5, 101, "abc", Number.NaN]) {
      const s = computeQuote(job(10_000), {
        ...SETTINGS,
        salesTaxPct: bad as never,
      });
      expect(s.salesTax).toBe(0);
      expect(s.net).toBe(10_000);
    }
  });
});

// ---------------------------------------------------------------------------
// Resolution from the project column
// ---------------------------------------------------------------------------

describe("effectivePricingSettings and sales tax", () => {
  it("takes the project's rate", () => {
    const resolved = effectivePricingSettings(SETTINGS, {
      salesTaxPct: "10.5000",
    });
    expect(computeQuote(job(10_000), resolved).net).toBe(11_050);
  });

  it("means no tax when the project has none — there is no workspace rate", () => {
    const resolved = effectivePricingSettings(SETTINGS, { salesTaxPct: null });
    expect(computeQuote(job(10_000), resolved).net).toBe(10_000);
  });

  it("leaves a project with no overrides at all exactly as it was", () => {
    const resolved = effectivePricingSettings(SETTINGS, {
      energyRatePerKwh: null,
      annualOperatingHours: null,
      incentivePerWatt: null,
      salesTaxPct: null,
    });
    expect(computeQuote(job(10_000), resolved)).toEqual(
      computeQuote(job(10_000), SETTINGS),
    );
  });
});

// ---------------------------------------------------------------------------
// What the proposal prints
// ---------------------------------------------------------------------------

const presentation: ProposalPresentation = {
  options: { ...DEFAULT_SUMMARY_OPTIONS },
  labels: {},
  customRows: [],
};

const financeRows = (salesTaxPct: string | number | null) => {
  const summary = computeQuote(job(10_000), { ...SETTINGS, salesTaxPct });
  return buildSummaryFinance({
    presentation,
    isTurnkey: true,
    summary,
    incentivePerWatt: 0.8,
    madeInIllinoisBonusPct: 0.1,
    depositPct: 0.3,
    formatCurrency: (n) => `$${n.toFixed(2)}`,
    formatCredit: (n) => `($${n.toFixed(2)})`,
  }).rows;
};

describe("the sales tax rows", () => {
  it("do not exist at all when there is no rate", () => {
    const keys = financeRows(null).map((r) => r.key);
    expect(keys).not.toContain("salesTax");
    expect(keys).not.toContain("preTaxNet");
  });

  it("print the before-tax investment, the tax and the inclusive total", () => {
    const rows = financeRows(10.5);
    const row = (key: string) => rows.find((r) => r.key === key);

    expect(row("preTaxNet")?.label).toBe("Investment before tax");
    expect(row("preTaxNet")?.value).toBe("$10000.00");

    expect(row("salesTax")?.label).toBe("Sales tax (10.5%)");
    expect(row("salesTax")?.value).toBe("$1050.00");

    expect(row("net")?.label).toBe("Total investment including tax");
    expect(row("net")?.value).toBe("$11050.00");
  });

  it("put the tax between the pre-tax figure and the total, in that order", () => {
    const keys = financeRows(10.5).map((r) => r.key);
    expect(keys.indexOf("preTaxNet")).toBeLessThan(keys.indexOf("salesTax"));
    expect(keys.indexOf("salesTax")).toBeLessThan(keys.indexOf("net"));
  });

  it("caption the tax with the sum it came from", () => {
    const note = financeRows(10.5).find((r) => r.key === "salesTax")?.note;
    expect(note).toBe("10.5% of $10,000.00");
  });

  it("state the deposit as a percentage of the tax-inclusive total", () => {
    const rows = financeRows(10.5);
    const deposit = rows.find((r) => r.key === "showDeposit");
    expect(deposit?.note).toBe("30% of Total investment including tax");
    expect(deposit?.amount).toBeCloseTo(11_050 * 0.3, 6);
  });

  it("keep the rows adding up — before tax, plus tax, equals the total", () => {
    const rows = financeRows(8.25);
    const amount = (key: string) =>
      rows.find((r) => r.key === key)?.amount ?? 0;
    expect(cents(amount("preTaxNet") + amount("salesTax"))).toBe(
      cents(amount("net")),
    );
  });
});
