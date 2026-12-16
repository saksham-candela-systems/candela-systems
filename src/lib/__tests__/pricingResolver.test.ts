/**
 * src/lib/__tests__/pricingResolver.test.ts
 *
 * One resolver, applied everywhere.
 *
 * A project can now carry its own energy rate, operating hours and incentive
 * rate. The same quote is priced by a dozen different call sites — the quote
 * page three times, both PDFs, the stored-totals paths, the dashboard,
 * snapshots, Lumen — and a resolver applied to only some of them is worse
 * than none at all: the dashboard would show one number and the quote page
 * another for the same job, with nothing on screen to explain why.
 *
 * So there are two halves here. Behavioural tests for what the resolver does,
 * and a source scan that fails if any module prices a quote without it.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CalcSettings,
  computeQuote,
  describeEnergyBasis,
  describeIncentiveBasis,
  effectivePricingSettings,
  rateSource,
} from "@/lib/pricing";

const WORKSPACE: CalcSettings = {
  materialMarkupPct: 0.15,
  depositPct: 0.3,
  incentivePerWatt: 0.8,
  energyRatePerKwh: 0.123,
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: 0.1,
};

// ---------------------------------------------------------------------------
// What the resolver does
// ---------------------------------------------------------------------------

describe("effectivePricingSettings", () => {
  it("returns the workspace settings untouched when there is no project", () => {
    expect(effectivePricingSettings(WORKSPACE, null)).toEqual(WORKSPACE);
    expect(effectivePricingSettings(WORKSPACE, undefined)).toEqual(WORKSPACE);
  });

  it("changes nothing for a project with no overrides", () => {
    // Every project that existed before this feature. If this is ever not
    // true, every stored total in the workspace has quietly moved.
    expect(
      effectivePricingSettings(WORKSPACE, {
        energyRatePerKwh: null,
        annualOperatingHours: null,
        incentivePerWatt: null,
      }),
    ).toEqual(WORKSPACE);
  });

  it("applies each override independently", () => {
    const resolved = effectivePricingSettings(WORKSPACE, {
      energyRatePerKwh: "0.110",
      annualOperatingHours: null,
      incentivePerWatt: null,
    });
    expect(Number(resolved.energyRatePerKwh)).toBe(0.11);
    // The two it says nothing about stay exactly as the workspace has them.
    expect(resolved.annualOperatingHours).toBe(4160);
    expect(resolved.incentivePerWatt).toBe(0.8);
  });

  it("takes a numeric column's string without complaint", () => {
    const resolved = effectivePricingSettings(WORKSPACE, {
      energyRatePerKwh: "0.11000",
      annualOperatingHours: 4380,
      incentivePerWatt: "1.0000",
    });
    expect(Number(resolved.energyRatePerKwh)).toBe(0.11);
    expect(Number(resolved.annualOperatingHours)).toBe(4380);
    expect(Number(resolved.incentivePerWatt)).toBe(1);
  });

  it("ignores a blank or unreadable override rather than pricing at zero", () => {
    const resolved = effectivePricingSettings(WORKSPACE, {
      energyRatePerKwh: "",
      annualOperatingHours: Number.NaN,
      incentivePerWatt: "not a rate",
    });
    expect(resolved).toEqual(WORKSPACE);
  });

  it("honours an explicit zero, which is a real answer", () => {
    // A site with no rebate programme earns $0.00/W. That is different from
    // "nobody has set a rate", and the two must not collapse together.
    const resolved = effectivePricingSettings(WORKSPACE, {
      incentivePerWatt: 0,
    });
    expect(Number(resolved.incentivePerWatt)).toBe(0);
  });

  it("keeps fields the caller's settings carry beyond CalcSettings", () => {
    // The quote page passes the whole `pricing_settings` row (company name,
    // header fields...), and `analyzeQuote` passes a different shape again.
    const row = { ...WORKSPACE, companyName: "Candela", laborBilledRate: 92 };
    const resolved = effectivePricingSettings(row, {
      energyRatePerKwh: 0.11,
    });
    expect(resolved.companyName).toBe("Candela");
    expect(resolved.laborBilledRate).toBe(92);
  });
});

describe("the overrides actually move the money", () => {
  const items = [
    {
      kind: "fixture" as const,
      qty: 100,
      laborCostPer: "10",
      materialCostPer: "20",
      recyclingCostPer: "0",
      wattsBefore: 100,
      wattsAfter: 40,
    },
  ];

  it("a different energy rate changes the bill saving and the payback", () => {
    const base = computeQuote(items, WORKSPACE);
    const own = computeQuote(
      items,
      effectivePricingSettings(WORKSPACE, { energyRatePerKwh: 0.11 }),
    );
    expect(own.kwhPerYear).toBe(base.kwhPerYear); // hours unchanged
    expect(own.billSavingsPerYear).toBeCloseTo(base.kwhPerYear * 0.11, 6);
    expect(own.billSavingsPerYear).not.toBeCloseTo(base.billSavingsPerYear, 6);
    expect(own.simplePaybackYears).not.toBe(base.simplePaybackYears);
  });

  it("different operating hours change the kWh and the saving", () => {
    const own = computeQuote(
      items,
      effectivePricingSettings(WORKSPACE, { annualOperatingHours: 4380 }),
    );
    // 6,000 W reduced ÷ 1000 × 4,380 h.
    expect(own.kwhPerYear).toBeCloseTo(6 * 4380, 6);
  });

  it("a different incentive rate changes the credit and the bonus", () => {
    const base = computeQuote(items, WORKSPACE);
    const own = computeQuote(
      items,
      effectivePricingSettings(WORKSPACE, { incentivePerWatt: 1 }),
    );
    expect(own.incentive).toBeCloseTo(6000 * 1, 6);
    expect(own.incentive).toBeGreaterThan(base.incentive);
    // The Made-in-IL bonus is a percentage OF the watt incentive, so it
    // follows the project's rate too.
    expect(own.bonus).toBeCloseTo(6000 * 1 * 0.1, 6);
  });

  it("the totals are identical when the project overrides nothing", () => {
    const base = computeQuote(items, WORKSPACE);
    const resolved = computeQuote(
      items,
      effectivePricingSettings(WORKSPACE, {
        energyRatePerKwh: null,
        annualOperatingHours: null,
        incentivePerWatt: null,
      }),
    );
    expect(resolved).toEqual(base);
  });
});

describe("rateSource and the basis lines", () => {
  it("reports nothing overridden for a plain project", () => {
    const source = rateSource({ energyRatePerKwh: null });
    expect(source.anyOverridden).toBe(false);
    expect(source.energyRatePerKwh).toBe("workspace");
  });

  it("names only the rates the project actually owns", () => {
    const source = rateSource({ energyRatePerKwh: 0.11 });
    expect(source.energyRatePerKwh).toBe("project");
    expect(source.incentivePerWatt).toBe("workspace");
    expect(source.anyOverridden).toBe(true);
  });

  it("does not mark a quote that uses the workspace default", () => {
    // Every existing quote and PDF must read exactly as it does today.
    expect(describeEnergyBasis(WORKSPACE, null)).toBe(
      "$0.123/kWh · 4,160 h/yr",
    );
    expect(describeIncentiveBasis(WORKSPACE, null)).toBe("$0.80/W reduced");
  });

  it("marks an override, in the customer's wording", () => {
    expect(
      describeEnergyBasis(WORKSPACE, {
        energyRatePerKwh: 0.11,
        annualOperatingHours: 4380,
      }),
    ).toBe("$0.110/kWh · 4,380 h/yr (this project)");
    expect(describeIncentiveBasis(WORKSPACE, { incentivePerWatt: 1 })).toBe(
      "$1.00/W reduced (this project)",
    );
  });

  it("marks the energy line when only one of its two figures is the project's", () => {
    expect(describeEnergyBasis(WORKSPACE, { annualOperatingHours: 4380 })).toBe(
      "$0.123/kWh · 4,380 h/yr (this project)",
    );
  });
});

// ---------------------------------------------------------------------------
// Nobody prices a quote without the resolver
// ---------------------------------------------------------------------------

const SRC = join(process.cwd(), "src");

/**
 * Modules allowed to price without resolving, and why.
 *
 * Every entry is a place where there is no project to resolve against. If a
 * module here ever gains one, it belongs on the other side of this line.
 */
const ALLOWED = new Set([
  /** The engine itself, and the resolver's own home. */
  "lib/pricing.ts",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("every module that prices a quote resolves the project's rates", () => {
  const files = walk(SRC);

  it("finds a source tree to scan", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("no module calls computeQuote without importing the resolver", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (ALLOWED.has(rel)) continue;
      const source = stripComments(readFileSync(file, "utf8"));
      if (!/\bcomputeQuote\s*\(/.test(source)) continue;
      if (!/\beffectivePricingSettings\b/.test(source)) offenders.push(rel);
    }
    expect(
      offenders,
      offenders.length === 0
        ? ""
        : `These modules price a quote without resolving the project's own rates:\n  ${offenders.join(
            "\n  ",
          )}\n\nWrap the settings in effectivePricingSettings(settings, project). ` +
            "Without it this screen shows a different total from every other one.",
    ).toEqual([]);
  });

  it("no module calls analyzeQuote without importing the resolver", () => {
    // `analyzeQuote` does not call `computeQuote` — it takes its own settings
    // shape and reads the incentive rate from it — so the scan above would
    // miss it entirely. It judges whether a quote leaves money on the table,
    // which is wrong if it judges against the workspace rate while the quote
    // is priced at the project's.
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (rel === "lib/quoteAnalyzer.ts") continue;
      const source = stripComments(readFileSync(file, "utf8"));
      if (!/\banalyzeQuote\s*\(/.test(source)) continue;
      if (!/\beffectivePricingSettings\b/.test(source)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("the scan is not vacuous", () => {
    // The failure mode of a source scan is matching nothing and passing
    // forever, so prove both halves fire.
    const pricing = files.filter((f) =>
      /\bcomputeQuote\s*\(/.test(stripComments(readFileSync(f, "utf8"))),
    );
    expect(pricing.length).toBeGreaterThanOrEqual(8);
    expect(/\bcomputeQuote\s*\(/.test("computeQuote(items, s)")).toBe(true);
    expect(/\bcomputeQuote\s*\(/.test("type X = typeof computeQuote")).toBe(
      false,
    );
  });

  it("every allowed module still exists", () => {
    const known = new Set(
      files.map((f) => relative(SRC, f).split("\\").join("/")),
    );
    const missing = [...ALLOWED].filter((rel) => !known.has(rel));
    expect(missing).toEqual([]);
  });
});
