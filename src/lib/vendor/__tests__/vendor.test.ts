import { describe, expect, it } from "vitest";
import { defaultEstimating } from "../../estimating/config";
import { policyFromPreset } from "../../estimating/policy";
import { prepareEstimateLines as prepareRaw } from "../../estimating/prepare";
import { writeXlsx } from "../../takeoff/xlsxWriter";
import {
  type EstimateLine,
  type EstimateSettings,
  summarizeEstimate,
  writeEstimateWorkbook,
} from "../../takeoff/est/workbook";
import { readBook } from "../../takeoff/__tests__/miniExcel";
import {
  type AcceptedQuote,
  fingerprintLine,
  normalizationProblems,
  type VendorInput,
  type VendorPackageInput,
} from "../apply";
import {
  lumenLightingBudget,
  ringDiameterFt,
  smallFaEligibility,
  specialOrderReview,
  DEFAULT_SMALL_FA,
} from "../budgets";
import {
  canTransition,
  packageLifecycle,
  packageTypeOfLine,
} from "../packages";
import { buildRfqSheets, sanitizeText, uniqueTabName } from "../rfq";
import { compareQuote, scopeDeclarable, type VendorItem } from "../compare";

const v = (value: number | null, source = "test") => ({ value, source });
const settings = (alts: string[] = []): EstimateSettings => ({
  projectName: "Synthetic Vendor School",
  addenda: "none",
  date: "2026-12-17",
  scopeLabel: "ELECTRICAL",
  laborRate: v(null),
  prevailingWage: v(null),
  materialTax: v(0),
  laborTax: v(0),
  overhead: v(0.2),
  profit: v(0.2),
  profitBase: "direct",
  bond: v(0.0365),
  allowance: v(0),
  mobilization: v(0),
  subcontracts: v(0),
  bidSecurity: v(0),
  supervisionPct: v(0),
  manLoad: v(4),
  buildings: ["AMS", "CRES"].map((code) => ({
    code,
    tab: `Electrical - ${code}`,
    materialTab: `Material List - ${code}`,
    name: code,
    address: "x",
    area: v(1000),
  })),
  alternates: alts.map((id) => ({ id, label: id, semantics: "add" })),
  blockers: [],
});
const line = (o: Partial<EstimateLine> = {}): EstimateLine => ({
  id: "l1@AMS",
  building: "AMS",
  scope: "BASE",
  section: "WIRING DEVICES",
  dwg: "AMS-E101",
  detail: "",
  csi: "262726",
  description: "Furnish & Install Duplex receptacle",
  qty: 1,
  unit: "EA",
  waste: 0,
  materialRate: 1000,
  hoursPerUnit: 10,
  responsibility: "included",
  status: "priced",
  source: "test",
  category: "wiring_device",
  ...o,
});
const fixture = (id: string, o: Partial<EstimateLine> = {}) =>
  line({
    id,
    section: "LIGHTING",
    description: "Type A 2x4 troffer",
    category: "lighting_fixture",
    materialRate: 0,
    hoursPerUnit: 0,
    qty: 10,
    manufacturer: "Fictional Lighting Co",
    model: "FL-24",
    awaitingQuote: { package: "lighting", budgetPerUnit: 70 },
    ...o,
  });
const policy = (opts: { bond?: boolean; tax?: number } = {}) => {
  const p = policyFromPreset("candela");
  p.wage = { ...p.wage, value: 100, confirmed: true, source: "test $100/h" };
  p.bond.required = opts.bond ?? true;
  if (opts.tax !== undefined) p.materialTax.rate = opts.tax;
  return p;
};
const saved = (p: unknown, rules?: unknown) => ({
  estimating: {
    ...defaultEstimating(),
    policy: p,
    ...(rules ? { rules } : {}),
  },
});
const noRates = () => null;
const pkg = (o: Partial<VendorPackageInput> = {}): VendorPackageInput => ({
  id: 1,
  type: "lighting",
  label: "Lighting fixture supply",
  csi: "265100",
  lineIds: [],
  notRequired: false,
  budget: null,
  budgetException: null,
  smallFa: null,
  resolutions: [],
  responsibility: {
    furnish: "vendor",
    install: "candela",
    connect: "candela",
    program: "candela",
  },
  disposition: null,
  ...o,
});
const quote = (o: Partial<AcceptedQuote> = {}): AcceptedQuote => ({
  quoteId: 11,
  revisionNo: 1,
  quoteGroup: "g11",
  packageId: 1,
  supplier: "Fictional Supply A (test)",
  quoteNumber: "Q-100",
  validUntil: "2027-03-01",
  amount: 10_000,
  currency: "USD",
  firm: true,
  normalization: {
    components: [{ component: "supply", amount: 10_000 }],
    taxStatus: "excluded",
  },
  coverage: [],
  allocations: [],
  subcontractTreatment: null,
  evidence: [],
  fingerprints: null,
  ...o,
});
/** Accept-time freeze: unfrozen fixture quotes get the current lines. */
const freeze = (lines: EstimateLine[], vi: VendorInput): VendorInput => ({
  ...vi,
  accepted: vi.accepted.map((q) =>
    q.fingerprints
      ? q
      : {
          ...q,
          fingerprints: q.coverage
            .map((c) => lines.find((l) => l.id === c.lineId))
            .filter((l): l is EstimateLine => !!l)
            .map((l) => fingerprintLine(l, "t1")),
        },
  ),
});
const prepareEstimateLines = (
  lines: EstimateLine[],
  st: EstimateSettings,
  sv: unknown,
  lk: typeof noRates,
  vi: VendorInput | null = null,
) => prepareRaw(lines, st, sv, lk, vi && freeze(lines, vi));
const vin = (o: Partial<VendorInput> = {}): VendorInput => ({
  asOf: "2026-12-17",
  packages: [],
  accepted: [],
  legacySubcontracts: null,
  alternateSharedCosts: null,
  ...o,
});
const step = (
  t: { steps: { key: string; amount: number | null }[] } | null,
  k: string,
) => t?.steps.find((s) => s.key === k)?.amount;

describe("B. accepted supply enters the policy material base (not a flat slot)", () => {
  it("M=1000 + $10,000 supply quote → 15,324.45 with profit on supply", () => {
    const base = prepareEstimateLines(
      [line()],
      settings(),
      saved(policy()),
      noRates,
    );
    expect(base.trace?.total).toBe(2886.45);
    const lines = [line(), fixture("fx@AMS", { qty: 1 })];
    const prep = prepareEstimateLines(
      lines,
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["fx@AMS"] })],
        accepted: [
          quote({ coverage: [{ lineId: "fx@AMS", components: ["supply"] }] }),
        ],
      }),
    );
    const t = prep.trace;
    expect(step(t, "M")).toBe(11_000);
    expect(step(t, "D")).toBe(12_000);
    expect(step(t, "OH")).toBe(284.8);
    expect(step(t, "P")).toBe(2400);
    expect(step(t, "PM")).toBe(100);
    expect(step(t, "PRE")).toBe(14_784.8);
    expect(step(t, "B")).toBe(539.6452);
    expect(t?.total).toBe(15_324.45);
    expect(t?.total).not.toBe(
      Math.round((2886.45 + 10_000 * 1.0365) * 100) / 100,
    );
    const sum = summarizeEstimate(prep.lines, prep.st);
    expect(sum.baseBid).toBe(15_324.45);
    // Excel file: cached BASE BID equals the trace.
    const wb = writeEstimateWorkbook(prep.lines, prep.st);
    const cached = wb.sheets[0].rows
      .flat()
      .filter((c) => c?.t === "f")
      .map((c) => (c as { cached?: unknown }).cached);
    expect(cached).toContain(15_324.45);
    expect(prep.vendor?.rows[0].base).toBe("material (M)");
    expect(sum.blockers.filter((b) => /Lighting/.test(b.message))).toEqual([]);
  });
});

describe("A. budget replaced by accepted supply quote", () => {
  it("$7,000 budget → $10,000 supply once, installation kept", () => {
    const fx = fixture("fx@AMS", { materialRate: 5, hoursPerUnit: 1 });
    const p = pkg({
      lineIds: ["fx@AMS"],
      budget: {
        kind: "estimator",
        allocations: [{ building: "AMS", scope: "BASE", amount: 7000 }],
        source: "historical",
        date: "2026-01-01",
        calc: "7000",
      },
    });
    const b = prepareEstimateLines(
      [fx],
      settings(),
      saved(policy()),
      noRates,
      vin({ packages: [p] }),
    );
    expect(step(b.trace, "M")).toBe(7000 + 50);
    expect(b.vendor?.packages[0].basis).toBe("budget");
    expect(
      b.vendor?.issues.some(
        (i) => i.category === "budget_only" && i.severity === "blocker",
      ),
    ).toBe(true);
    const a = prepareEstimateLines(
      [fx],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [p],
        accepted: [
          quote({ coverage: [{ lineId: "fx@AMS", components: ["supply"] }] }),
        ],
      }),
    );
    expect(step(a.trace, "M")).toBe(10_000 + 50); // install incidentals stay
    expect(step(a.trace, "H")).toBe(10); // Candela installation labor stays
    expect(a.lines.filter((l) => /BUDGET/.test(l.description))).toEqual([]);
    expect(a.vendor?.packages[0].basis).toBe("accepted");
  });
  it("unknown package amount is null (blocker), not a $0 package", () => {
    const r = prepareEstimateLines(
      [fixture("fx@AMS")],
      settings(),
      saved(policy()),
      noRates,
      vin({ packages: [pkg({ lineIds: ["fx@AMS"] })] }),
    );
    expect(r.vendor?.packages[0].basis).toBe("unknown");
    expect(r.vendor?.packages[0].budget).toBeNull();
    expect(summarizeEstimate(r.lines, r.st).baseBid).toBeNull();
  });
});

describe("C. competing / partial coverage", () => {
  it("partial accepted coverage leaves uncovered supply unresolved", () => {
    const r = prepareEstimateLines(
      [fixture("a@AMS"), fixture("b@AMS")],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["a@AMS", "b@AMS"] })],
        accepted: [
          quote({ coverage: [{ lineId: "a@AMS", components: ["supply"] }] }),
        ],
      }),
    );
    expect(
      r.vendor?.issues.find((i) => i.category === "partial_coverage")?.lineIds,
    ).toEqual(["b@AMS"]);
    expect(summarizeEstimate(r.lines, r.st).baseBid).toBeNull();
  });
  it("two accepted quotes on the same line/component never sum", () => {
    const r = prepareEstimateLines(
      [fixture("a@AMS")],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["a@AMS"] })],
        accepted: [
          quote({ coverage: [{ lineId: "a@AMS", components: ["supply"] }] }),
          quote({
            quoteId: 12,
            quoteGroup: "g12",
            amount: 9000,
            normalization: {
              components: [{ component: "supply", amount: 9000 }],
              taxStatus: "excluded",
            },
            coverage: [{ lineId: "a@AMS", components: ["supply"] }],
          }),
        ],
      }),
    );
    expect(r.vendor?.issues.some((i) => i.category === "double_count")).toBe(
      true,
    );
    expect(summarizeEstimate(r.lines, r.st).baseBid).toBeNull();
  });
  it("lifecycle transitions: RFQ prepared ≠ sent; received ≠ accepted", () => {
    expect(canTransition("rfq_prepared", "accepted")).toBe(false);
    expect(canTransition("received", "accepted")).toBe(false);
    expect(canTransition("under_review", "accepted")).toBe(true);
    expect(canTransition("accepted", "superseded")).toBe(true);
    expect(packageLifecycle(false, [], true)).toBe("rfq_prepared");
    expect(packageLifecycle(false, ["received", "declined"], true)).toBe(
      "received",
    );
  });
});

describe("D. multi-building / alternate allocation", () => {
  const lines = [
    line({ id: "w@AMS" }),
    fixture("f@AMS"),
    fixture("f@CRES", { building: "CRES" }),
    fixture("f@AMS-EC1", { scope: "EC-1" }),
  ];
  const cov = ["f@AMS", "f@CRES", "f@AMS-EC1"].map((lineId) => ({
    lineId,
    components: ["supply" as const],
  }));
  const run = (allocations: AcceptedQuote["allocations"]) =>
    prepareEstimateLines(
      lines,
      settings(["EC-1"]),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: cov.map((c) => c.lineId) })],
        accepted: [quote({ coverage: cov, allocations })],
      }),
    );
  it("6000/2000/2000 reconciles exactly once", () => {
    const r = run([
      { building: "AMS", scope: "BASE", amount: 6000 },
      { building: "CRES", scope: "BASE", amount: 2000 },
      { building: "AMS", scope: "EC-1", amount: 2000 },
    ]);
    const q = r.lines.filter((l) => l.section.startsWith("VENDOR QUOTES"));
    expect(q.map((l) => [l.building, l.scope, l.materialRate])).toEqual([
      ["AMS", "BASE", 6000],
      ["CRES", "BASE", 2000],
      ["AMS", "EC-1", 2000],
    ]);
    expect(q.reduce((a, l) => a + (l.materialRate ?? 0), 0)).toBe(10_000);
    // BASE trace includes only the BASE share (8,000), never the whole quote.
    expect(step(r.trace, "M")).toBe(1000 + 8000);
    expect(r.vendor?.unallocated).toEqual([]);
    const sum = summarizeEstimate(r.lines, r.st);
    expect(sum.baseBid).not.toBeNull();
    const recap = writeEstimateWorkbook(r.lines, r.st).sheets[0].rows;
    const altRow = recap.find(
      (row) => row[2]?.t === "s" && /PLUS EC-1/.test(String(row[2].v)),
    );
    const alt = altRow?.[4];
    // Alternate: 2000 material → D 2000 → profit 400 (OH/PM on labor = 0)
    // → bond on 2400; the whole quote is never in BASE and EC-1 both.
    expect(alt?.t === "f" ? alt.cached : null).toBeCloseTo(
      (sum.baseBid ?? 0) + 2400 * 1.0365,
      2,
    );
  });
  it("missing / mismatched allocation blocks complete totals", () => {
    const none = run([]);
    expect(
      none.vendor?.issues.some(
        (i) => i.category === "allocation" && i.severity === "blocker",
      ),
    ).toBe(true);
    expect(summarizeEstimate(none.lines, none.st).baseBid).toBeNull();
    const short = run([{ building: "AMS", scope: "BASE", amount: 6000 }]);
    expect(short.vendor?.unallocated).toEqual([{ quoteId: 11, amount: 4000 }]);
    expect(summarizeEstimate(short.lines, short.st).baseBid).toBeNull();
    expect(step(short.trace, "M")).toBe(7000);
  });
});

describe("E. responsibility, tax/freight, subcontract, legacy", () => {
  it("vendor-installed AV removes only covered installation; connections stay", () => {
    const av = line({
      id: "av@AMS",
      category: "av",
      description: "Projector",
      materialRate: 20,
      hoursPerUnit: 4,
      awaitingQuote: { package: "av", budgetPerUnit: null },
    });
    const conn = line({
      id: "jb@AMS",
      description: "AV junction box + conduit",
      materialRate: 30,
      hoursPerUnit: 2,
    });
    const r = prepareEstimateLines(
      [av, conn],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ type: "av", label: "AV", lineIds: ["av@AMS"] })],
        accepted: [
          quote({
            packageId: 1,
            amount: 5000,
            normalization: {
              components: [
                { component: "supply", amount: 3000 },
                { component: "installation", amount: 2000 },
              ],
              taxStatus: "excluded",
            },
            subcontractTreatment: "material_base",
            coverage: [
              { lineId: "av@AMS", components: ["supply", "installation"] },
            ],
          }),
        ],
      }),
    );
    expect(step(r.trace, "H")).toBe(2); // only the connection hours
    expect(step(r.trace, "M")).toBe(30 + 5000);
  });
  it("tax-inclusive itemized quote: vendor tax not charged twice", () => {
    const q = quote({
      amount: 10_800,
      normalization: {
        components: [
          { component: "supply", amount: 9800 },
          { component: "freight", amount: 200 },
          { component: "tax", amount: 800 },
        ],
        taxStatus: "included_itemized",
      },
      coverage: [{ lineId: "f@AMS", components: ["supply", "freight", "tax"] }],
    });
    const r = prepareEstimateLines(
      [fixture("f@AMS", { qty: 1 })],
      settings(),
      saved(policy({ tax: 0.08 })),
      noRates,
      vin({ packages: [pkg({ lineIds: ["f@AMS"] })], accepted: [q] }),
    );
    expect(step(r.trace, "M")).toBe(10_800);
    expect(step(r.trace, "MT")).toBeCloseTo(864, 6);
    const credit = r.trace?.steps.find((s) =>
      s.key.startsWith("CA:vq11:taxcredit"),
    );
    expect(credit?.amount).toBeCloseTo(-864, 6);
  });
  it("tax included but not itemized / unknown blocks (no estimated split)", () => {
    expect(
      normalizationProblems(1000, {
        components: [{ component: "supply", amount: 1000 }],
        taxStatus: "included_not_itemized",
      }).length,
    ).toBe(1);
    expect(
      normalizationProblems(1000, {
        components: [{ component: "supply", amount: 900 }],
        taxStatus: "excluded",
      })[0],
    ).toMatch(/reconcile/);
  });
  it("subcontract supply+install: no internal labor retained; needs treatment", () => {
    const fx = fixture("f@AMS", { qty: 1, hoursPerUnit: 3, materialRate: 10 });
    const q = quote({
      normalization: {
        components: [{ component: "subcontract", amount: 10_000 }],
        taxStatus: "not_applicable",
      },
      coverage: [{ lineId: "f@AMS", components: ["subcontract"] }],
    });
    const blocked = prepareEstimateLines(
      [fx],
      settings(),
      saved(policy()),
      noRates,
      vin({ packages: [pkg({ lineIds: ["f@AMS"] })], accepted: [q] }),
    );
    expect(
      blocked.vendor?.issues.some((i) =>
        /subcontract policy treatment/.test(i.message),
      ),
    ).toBe(true);
    const after = prepareEstimateLines(
      [fx],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["f@AMS"] })],
        accepted: [{ ...q, subcontractTreatment: "after_markup" }],
      }),
    );
    expect(step(after.trace, "H")).toBe(0);
    expect(step(after.trace, "M")).toBe(0);
    expect(
      after.trace?.steps.find((s) => s.key.startsWith("ADD:vq11"))?.amount,
    ).toBe(10_000);
  });
  it("legacy subcontracts: overlap blocks; unrelated kept; replaced zeroed in calc only", () => {
    const st = settings();
    st.subcontracts = v(2500, "legacy saved");
    const mk = (d: VendorInput["legacySubcontracts"]) =>
      prepareEstimateLines(
        [fixture("f@AMS", { qty: 1 })],
        { ...st },
        saved(policy()),
        noRates,
        vin({
          legacySubcontracts: d,
          packages: [pkg({ lineIds: ["f@AMS"] })],
          accepted: [
            quote({ coverage: [{ lineId: "f@AMS", components: ["supply"] }] }),
          ],
        }),
      );
    expect(
      mk(null).vendor?.issues.some((i) => i.category === "legacy_overlap"),
    ).toBe(true);
    expect(
      mk("unrelated_keep").trace?.steps.find(
        (s) => s.key === "ADD:subcontracts",
      )?.amount,
    ).toBe(2500);
    expect(
      mk("replaced_by_quotes").trace?.steps.find(
        (s) => s.key === "ADD:subcontracts",
      )?.amount,
    ).toBe(0);
    expect(st.subcontracts.value).toBe(2500);
  });
});

describe("F. special order, budgets, small FA, package types", () => {
  it("ring ≥3 FT needs review; long straight fixture does not share it", () => {
    expect(ringDiameterFt("Custom 4' diameter ring pendant")).toBe(4);
    expect(ringDiameterFt("8 FT linear pendant")).toBeNull();
    expect(
      specialOrderReview({
        description: '48" round ring pendant',
        manufacturer: "x",
        model: "y",
      })[0].kind,
    ).toBe("large_ring");
    expect(
      lumenLightingBudget({
        description: "Ring pendant 4 ft diameter",
        unit: "EA",
      }).perUnit,
    ).toBeNull();
    expect(
      lumenLightingBudget({
        description: "Suspended linear pendant 8 ft",
        unit: "EA",
      }).perUnit,
    ).toBe(650);
    expect(
      specialOrderReview({
        description: "Type X",
        manufacturer: null,
        model: null,
      })[0].kind,
    ).toBe("missing_model");
  });
  it("battery adder only on eligible fixtures, never exit/emergency units", () => {
    expect(
      lumenLightingBudget({
        description: "2x4 troffer",
        unit: "EA",
        battery: true,
      }).perUnit,
    ).toBe(500);
    expect(
      lumenLightingBudget({
        description: "Exit sign",
        unit: "EA",
        battery: true,
      }).perUnit,
    ).toBe(220);
  });
  it("small FA: unknown programming does not qualify; reviewed small scope does", () => {
    const base = {
      ...DEFAULT_SMALL_FA,
      enabled: true,
      newPanel: false,
      compatibilityConfirmed: true,
      supplyRatePerDevice: 150,
    };
    expect(
      smallFaEligibility({ ...base, programmingResolved: null }, 2, false)
        .eligible,
    ).toBe(false);
    expect(
      smallFaEligibility({ ...base, programmingResolved: true }, 2, false)
        .eligible,
    ).toBe(true);
    expect(
      smallFaEligibility({ ...base, programmingResolved: true }, 5, false)
        .eligible,
    ).toBe(false);
    expect(
      smallFaEligibility({ ...base, programmingResolved: true }, 2, true)
        .eligible,
    ).toBe(false);
    const fa = line({
      id: "sd@AMS",
      category: "fire_alarm",
      description: "Smoke detector",
      qty: 2,
      materialRate: 5,
      hoursPerUnit: 1,
      awaitingQuote: { package: "fire_alarm", budgetPerUnit: null },
    });
    const r = prepareEstimateLines(
      [fa],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [
          pkg({
            type: "fire_alarm",
            label: "Fire alarm",
            lineIds: ["sd@AMS"],
            smallFa: { ...base, programmingResolved: true },
          }),
        ],
      }),
    );
    expect(r.vendor?.packages[0].basis).toBe("in_house_small_fa");
    expect(step(r.trace, "M")).toBe(10 + 300);
  });
  it("generator is distinct from gear; theatrical rack is not a panel", () => {
    expect(packageTypeOfLine({ awaitingQuote: { package: "generator" } })).toBe(
      "generator",
    );
    expect(packageTypeOfLine({ awaitingQuote: { package: "gear" } })).toBe(
      "gear",
    );
    expect(packageTypeOfLine({ category: "theatrical" })).toBe("theatrical");
    expect(packageTypeOfLine({ category: "panelboard" })).toBe("gear");
  });
});

describe("H. RFQ workbook — reviewed scope, vendor-facing only", () => {
  const scope = [
    fixture("f@AMS", {
      qty: 12,
      materialRate: 99.5,
      hoursPerUnit: 1.25,
      description: '=HYPERLINK("x") Type A troffer',
    }),
    fixture("f@CRES", { building: "CRES", qty: 4 }),
    line({
      id: "gen@AMS",
      category: "generator",
      description: "Generator 150KW 480V",
      awaitingQuote: { package: "generator", budgetPerUnit: 99_999 },
    }),
    line({
      id: "pnl@AMS",
      category: "panelboard",
      description: "Panelboard 225A 208V",
      awaitingQuote: { package: "gear", budgetPerUnit: 4321 },
    }),
  ];
  const resp = {
    furnish: "vendor" as const,
    install: "candela" as const,
    connect: "candela" as const,
    program: null,
  };
  const pk = (
    id: number,
    type: "lighting" | "generator" | "gear",
    lineIds: string[],
  ) => ({
    id,
    type,
    label: type,
    csi: "x",
    csiTitle: null,
    lineIds,
    responsibility: resp,
    requirements: null,
    suppliers: [
      { name: "Fictional Supply A (test)", role: "preferred" as const },
      { name: "Fictional Supply B (test)", role: "alternate" as const },
    ],
  });
  it("quantities follow overrides/exclusions; no internal numbers anywhere", () => {
    const reviewed = scope
      .map((l) => (l.id === "f@CRES" ? { ...l, qty: 7 } : l))
      .filter((l) => l.id !== "pnl@AMS");
    const { sheets, rows } = buildRfqSheets({
      projectName: "Synthetic",
      addenda: "Add 1",
      version: 3,
      generatedAt: "2026-12-17T00:00:00Z",
      draft: true,
      draftReasons: ["scope unresolved"],
      packages: [
        pk(1, "lighting", ["f@AMS", "f@CRES"]),
        pk(2, "generator", ["gen@AMS"]),
        pk(3, "gear", ["pnl@AMS"]),
      ],
      scope: reviewed,
    });
    expect(rows.find((r) => r.lineId === "f@CRES")?.qty).toBe(7);
    expect(rows.some((r) => r.lineId === "pnl@AMS")).toBe(false);
    // generator and gear on separate tabs, two alternative supplier tabs each
    expect(
      sheets.map((s) => s.name).filter((n) => /generator|gear/i.test(n)).length,
    ).toBe(4);
    const bytes = writeXlsx(sheets, { title: "RFQ" });
    const { files } = readBook(bytes);
    const xml = Object.values(files).join("\n");
    // Cell values and shared/inline text only (layout attributes such as
    // row heights are not data).
    const cellText = (
      xml.match(/<t[^>]*>[^<]*<\/t>|<v>[^<]*<\/v>/g) ?? []
    ).join("\n");
    for (const bad of [
      "99.5",
      "1.25",
      "99999",
      "4321",
      "111.63",
      "0.2848",
      "wage",
      "markup",
      "contingency",
      "budget",
    ])
      expect(cellText.toLowerCase()).not.toContain(bad.toLowerCase());
    expect(xml).not.toMatch(/<f>/);
    expect(xml).not.toMatch(/comments/);
    expect(sanitizeText("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
  });
});

// ─── Part 4 defect fixes (A–I) ───────────────────────────────────────────

const openBlockers = (r: ReturnType<typeof prepareEstimateLines>) =>
  (r.vendor?.issues ?? []).filter(
    (i) => i.severity === "blocker" && !i.resolution,
  );
/** accepted = allocated + provisional, and provisional money always blocks. */
const assertReconciled = (r: ReturnType<typeof prepareEstimateLines>) => {
  const rep = r.vendor;
  expect(rep).not.toBeNull();
  for (const x of rep?.reconciliation ?? []) {
    expect(Math.round((x.allocated + x.provisional) * 100)).toBe(
      Math.round(x.accepted * 100),
    );
    const priced = (rep?.rows ?? [])
      .filter((row) => row.quoteId === x.quoteId && row.component !== "tax")
      .reduce((a, row) => a + row.amount, 0);
    expect(Math.round(priced * 100)).toBe(Math.round(x.allocated * 100));
    if (Math.round(x.provisional * 100) !== 0) {
      expect(rep?.complete).toBe(false);
      expect(
        openBlockers(r).some(
          (i) => i.quoteId === x.quoteId && !i.acknowledgeable,
        ),
      ).toBe(true);
    }
  }
};

describe("Fix A. generic Resolve never clears financial blockers", () => {
  const lines = [
    line(),
    fixture("f@AMS", { qty: 1 }),
    fixture("f@CRES", { building: "CRES", qty: 1 }),
  ];
  const cov = ["f@AMS", "f@CRES"].map((lineId) => ({
    lineId,
    components: ["supply" as const],
  }));
  const run = (resolutions: VendorPackageInput["resolutions"]) =>
    prepareEstimateLines(
      lines,
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["f@AMS", "f@CRES"], resolutions })],
        accepted: [quote({ coverage: cov, allocations: [] })],
      }),
    );
  it("resolving every issue of an unallocated $10,000 quote leaves the bid blocked (no $2,886.45 'complete' bid)", () => {
    const first = run([]);
    const ids = first.vendor?.issues.map((i) => i.id) ?? [];
    expect(ids.length).toBeGreaterThan(0);
    const r = run(
      ids.map((issueId) => ({
        issueId,
        decision: "accepted exception",
        reason: "looks fine",
        by: "x",
        at: "2026-12-17",
      })),
    );
    expect(
      r.vendor?.issues.find((i) => i.category === "allocation")
        ?.acknowledgeable,
    ).toBe(false);
    expect(openBlockers(r).some((i) => i.category === "allocation")).toBe(true);
    expect(summarizeEstimate(r.lines, r.st).baseBid).toBeNull();
    expect(r.vendor?.complete).toBe(false);
    expect(r.vendor?.reconciliation).toEqual([
      { quoteId: 11, accepted: 10_000, allocated: 0, provisional: 10_000 },
    ]);
    expect(r.vendor?.acceptedRefs[0].provisional).toBe(true);
    assertReconciled(r);
  });
  it("double-count / normalization / stale issues are not acknowledgeable either", () => {
    const r = prepareEstimateLines(
      [fixture("f@AMS", { qty: 1 })],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["f@AMS"] })],
        accepted: [
          quote({
            coverage: [{ lineId: "f@AMS", components: ["supply"] }],
            normalization: {
              components: [{ component: "supply", amount: 9000 }],
              taxStatus: "excluded",
            },
          }),
        ],
      }),
    );
    const n = r.vendor?.issues.find((i) => i.category === "normalization");
    expect(n?.acknowledgeable).toBe(false);
    assertReconciled(r);
  });
  it("invariant holds for the fully allocated control case and is complete", () => {
    const r = prepareEstimateLines(
      [line(), fixture("fx@AMS", { qty: 1 })],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["fx@AMS"] })],
        accepted: [
          quote({ coverage: [{ lineId: "fx@AMS", components: ["supply"] }] }),
        ],
      }),
    );
    expect(r.trace?.total).toBe(15_324.45);
    expect(r.vendor?.complete).toBe(true);
    expect(r.vendor?.packages[0].ready).toBe(true);
    assertReconciled(r);
  });
});

describe("Fix B. stale accepted scope (frozen fingerprints)", () => {
  const fx = fixture("fx@AMS", { qty: 1 });
  const accepted = quote({
    coverage: [{ lineId: "fx@AMS", components: ["supply"] }],
    fingerprints: [fingerprintLine(fx, "t1")],
  });
  const run = (lines: EstimateLine[], lineIds = ["fx@AMS"]) =>
    prepareRaw(
      [line(), ...lines],
      settings(),
      saved(policy()),
      noRates,
      vin({ packages: [pkg({ lineIds })], accepted: [accepted] }),
    );
  it("unchanged scope → not stale", () => {
    const r = run([fx]);
    expect(r.vendor?.issues.some((i) => i.category === "stale_coverage")).toBe(
      false,
    );
    expect(r.trace?.total).toBe(15_324.45);
  });
  it("qty 1 → 20 on the same line id raises a typed blocker; old amount stays visible as provisional", () => {
    const r = run([{ ...fx, qty: 20 }]);
    const st = r.vendor?.issues.find((i) => i.category === "stale_coverage");
    expect(st?.severity).toBe("blocker");
    expect(st?.acknowledgeable).toBe(false);
    expect(st?.message).toMatch(/qty 1 → 20/);
    expect(r.vendor?.acceptedRefs[0]).toMatchObject({
      amount: 10_000,
      provisional: true,
    });
    expect(step(r.trace, "M")).toBe(11_000);
    expect(summarizeEstimate(r.lines, r.st).baseBid).toBeNull();
  });
  it("model change, removed line and newly required uncovered line all block", () => {
    expect(
      run([{ ...fx, model: "FL-99" }]).vendor?.issues.some(
        (i) => i.category === "stale_coverage" && /model/.test(i.message),
      ),
    ).toBe(true);
    expect(
      run([], ["fx@AMS"]).vendor?.issues.some(
        (i) => i.category === "stale_coverage" && i.severity === "blocker",
      ),
    ).toBe(true);
    const added = run([fx, fixture("new@AMS")], ["fx@AMS", "new@AMS"]);
    expect(
      openBlockers(added).some((i) => i.category === "partial_coverage"),
    ).toBe(true);
  });
  it("never-frozen acceptance requires re-confirmation", () => {
    const r = prepareRaw(
      [fx],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["fx@AMS"] })],
        accepted: [{ ...accepted, fingerprints: null }],
      }),
    );
    expect(openBlockers(r).some((i) => i.category === "stale_coverage")).toBe(
      true,
    );
  });
});

describe("Fix C. package responsibility is part of the calculation", () => {
  it("owner-furnished supply needs no vendor purchase and adds no supply cost", () => {
    const r = prepareEstimateLines(
      [line(), fixture("fx@AMS", { qty: 1 })],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [
          pkg({
            lineIds: ["fx@AMS"],
            budget: { kind: "cost_book", source: "book", date: null },
            responsibility: {
              furnish: "owner",
              install: "candela",
              connect: "candela",
              program: "others",
            },
          }),
        ],
      }),
    );
    expect(r.vendor?.packages[0].basis).toBe("furnished_by_others");
    expect(
      r.vendor?.issues.some((i) =>
        ["missing_quote", "budget_only"].includes(i.category),
      ),
    ).toBe(false);
    expect(r.lines.some((l) => /BUDGET/.test(l.description))).toBe(false);
    expect(r.trace?.total).toBe(2886.45);
    expect(summarizeEstimate(r.lines, r.st).baseBid).toBe(2886.45);
  });
  it("owner-furnished package with a supply quote conflicts; unknown responsibility blocks", () => {
    const conflict = prepareEstimateLines(
      [fixture("fx@AMS", { qty: 1 })],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [
          pkg({
            lineIds: ["fx@AMS"],
            responsibility: {
              furnish: "owner",
              install: "candela",
              connect: "candela",
              program: "candela",
            },
          }),
        ],
        accepted: [
          quote({ coverage: [{ lineId: "fx@AMS", components: ["supply"] }] }),
        ],
      }),
    );
    expect(
      openBlockers(conflict).some(
        (i) => i.category === "responsibility" && i.quoteId === 11,
      ),
    ).toBe(true);
    const unknown = prepareEstimateLines(
      [fixture("fx@AMS", { qty: 1 })],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["fx@AMS"], responsibility: null })],
        accepted: [
          quote({ coverage: [{ lineId: "fx@AMS", components: ["supply"] }] }),
        ],
      }),
    );
    expect(
      openBlockers(unknown).some((i) => i.category === "responsibility"),
    ).toBe(true);
    expect(summarizeEstimate(unknown.lines, unknown.st).baseBid).toBeNull();
  });
  it("vendor-installed AV: only covered installation removed, Candela connections kept; connections in quote conflict", () => {
    const av = line({
      id: "av@AMS",
      category: "av",
      description: "Projector",
      materialRate: 20,
      hoursPerUnit: 4,
      awaitingQuote: { package: "av", budgetPerUnit: null },
    });
    const conn = line({
      id: "jb@AMS",
      description: "AV junction box + conduit",
      materialRate: 30,
      hoursPerUnit: 2,
    });
    const avPkg = pkg({
      type: "av",
      label: "AV",
      lineIds: ["av@AMS"],
      responsibility: {
        furnish: "vendor",
        install: "vendor",
        connect: "candela",
        program: "vendor",
      },
    });
    const q = (comps: AcceptedQuote["normalization"]["components"]) =>
      quote({
        amount: comps.reduce((a, c) => a + c.amount, 0),
        normalization: { components: comps, taxStatus: "excluded" },
        subcontractTreatment: "material_base",
        coverage: [
          { lineId: "av@AMS", components: comps.map((c) => c.component) },
        ],
      });
    const ok = prepareEstimateLines(
      [av, conn],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [avPkg],
        accepted: [
          q([
            { component: "supply", amount: 3000 },
            { component: "installation", amount: 1500 },
            { component: "programming", amount: 500 },
          ]),
        ],
      }),
    );
    expect(step(ok.trace, "H")).toBe(2);
    expect(step(ok.trace, "M")).toBe(30 + 5000);
    expect(openBlockers(ok).some((i) => i.category === "responsibility")).toBe(
      false,
    );
    const bad = prepareEstimateLines(
      [av, conn],
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [avPkg],
        accepted: [
          q([
            { component: "supply", amount: 3000 },
            { component: "installation", amount: 1500 },
            { component: "connections", amount: 500 },
          ]),
        ],
      }),
    );
    expect(
      openBlockers(bad).some(
        (i) => i.category === "responsibility" && /Connections/.test(i.message),
      ),
    ).toBe(true);
  });
});

describe("Fix D. small-FA rule counts devices across all packages", () => {
  const cfg = {
    ...DEFAULT_SMALL_FA,
    enabled: true,
    newPanel: false,
    compatibilityConfirmed: true,
    programmingResolved: true,
    supplyRatePerDevice: 150,
  };
  const fa = (i: number) =>
    line({
      id: `sd${i}@AMS`,
      category: "fire_alarm",
      description: "Smoke detector",
      qty: 1,
      materialRate: 5,
      hoursPerUnit: 1,
      awaitingQuote: { package: "fire_alarm", budgetPerUnit: null },
    });
  const run = (sys: (i: number) => Partial<typeof cfg>) =>
    prepareEstimateLines(
      [1, 2, 3, 4].map(fa),
      settings(),
      saved(policy()),
      noRates,
      vin({
        packages: [1, 2, 3, 4].map((i) =>
          pkg({
            id: i,
            type: "fire_alarm",
            label: `FA ${i}`,
            lineIds: [`sd${i}@AMS`],
            smallFa: { ...cfg, ...sys(i) },
          }),
        ),
      }),
    );
  it("four one-device packages do not each qualify", () => {
    const r = run(() => ({}));
    expect(r.vendor?.packages.map((p) => p.smallFa?.eligible)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(r.vendor?.packages[0].smallFa?.reasons.join()).toMatch(/4 devices/);
  });
  it("unreviewed system ids do not split; reviewed independent systems do", () => {
    expect(
      run((i) => ({ systemId: `S${i}` })).vendor?.packages.some(
        (p) => p.smallFa?.eligible,
      ),
    ).toBe(false);
    expect(
      run((i) => ({
        systemId: `S${i}`,
        systemReviewedBy: "PM",
      })).vendor?.packages.every((p) => p.smallFa?.eligible),
    ).toBe(true);
  });
});

describe("Fix E. quote tax status in the policy", () => {
  const effTax = (r: ReturnType<typeof prepareEstimateLines>) =>
    (step(r.trace, "MT") ?? 0) +
    (r.trace?.steps
      .filter((s) => /^CA:vq\d+:taxcredit/.test(s.key))
      .reduce((a, s) => a + (s.amount ?? 0), 0) ?? 0);
  const run = (
    components: AcceptedQuote["normalization"]["components"],
    taxStatus: AcceptedQuote["normalization"]["taxStatus"],
    o: Partial<AcceptedQuote> = {},
    alts: string[] = [],
  ) =>
    prepareEstimateLines(
      [line(), fixture("fx@AMS", { qty: 1 })],
      settings(alts),
      saved(policy({ tax: 0.08 })),
      noRates,
      vin({
        packages: [pkg({ lineIds: ["fx@AMS"] })],
        accepted: [
          quote({
            amount: components.reduce((a, c) => a + c.amount, 0),
            normalization: { components, taxStatus },
            coverage: [{ lineId: "fx@AMS", components: ["supply"] }],
            ...o,
          }),
        ],
      }),
    );
  it("not_applicable $10,000 supply: tax $80 (not $880); supply still in M and markups", () => {
    const r = run([{ component: "supply", amount: 10_000 }], "not_applicable");
    expect(step(r.trace, "M")).toBe(11_000);
    expect(effTax(r)).toBeCloseTo(80, 6);
    // D = M 11,000 + tax 80 + L 1,000; profit 20% of D (tax only on $1,000)
    expect(step(r.trace, "D")).toBe(12_080);
    expect(step(r.trace, "P")).toBe(2416);
    const excluded = run([{ component: "supply", amount: 10_000 }], "excluded");
    expect(effTax(excluded)).toBeCloseTo(880, 6);
  });
  it("freight and rental follow the quote's tax status; subcontract under material base too", () => {
    const r = run(
      [
        { component: "supply", amount: 8000 },
        { component: "freight", amount: 1500 },
        { component: "rental", amount: 500 },
      ],
      "not_applicable",
    );
    expect(effTax(r)).toBeCloseTo(80, 6);
    const sub = run(
      [{ component: "subcontract", amount: 10_000 }],
      "not_applicable",
      {
        subcontractTreatment: "material_base",
        coverage: [{ lineId: "fx@AMS", components: ["subcontract"] }],
      },
    );
    expect(effTax(sub)).toBeCloseTo(80, 6);
  });
  it("itemized included tax is not taxed again; unknown tax blocks; alternates cannot take a credit", () => {
    const it = run(
      [
        { component: "supply", amount: 10_000 },
        { component: "tax", amount: 800 },
      ],
      "included_itemized",
    );
    expect(effTax(it)).toBeCloseTo(80, 6);
    const unk = run([{ component: "supply", amount: 10_000 }], "unknown");
    expect(openBlockers(unk).some((i) => i.category === "tax_ambiguous")).toBe(
      true,
    );
    assertReconciled(unk);
    const alt = run(
      [{ component: "supply", amount: 10_000 }],
      "not_applicable",
      {
        allocations: [{ building: "AMS", scope: "EC-1", amount: 10_000 }],
      },
      ["EC-1"],
    );
    expect(openBlockers(alt).some((i) => i.category === "tax_ambiguous")).toBe(
      true,
    );
  });
});

describe("Fix F. vendor comparison grouping", () => {
  const scope = [
    fixture("F1@AMS", {
      qty: 10,
      model: "AMS-24",
      definitionKey: "AMS|lighting|F1|0",
    }),
    fixture("F1@CRES", {
      building: "CRES",
      qty: 20,
      model: "CRES-48",
      definitionKey: "CRES|lighting|F1|0",
    }),
  ];
  const item = (o: Partial<VendorItem>): VendorItem => ({
    item: "F1",
    description: "Type F1",
    qty: null,
    unit: "EA",
    manufacturer: null,
    model: null,
    building: null,
    ...o,
  });
  const cmp = (items: VendorItem[]) =>
    compareQuote({
      scope,
      lineIds: ["F1@AMS", "F1@CRES"],
      items,
      validUntil: null,
      asOf: "2026-12-17",
      amount: null,
      allocations: [],
    });
  it("same tag, different building/model with two correct vendor rows → no discrepancy", () => {
    expect(
      cmp([
        item({ building: "AMS", qty: 10, model: "AMS-24" }),
        item({ building: "CRES", qty: 20, model: "CRES-48" }),
      ]),
    ).toEqual([]);
  });
  it("multiple vendor rows per product are summed", () => {
    expect(
      cmp([
        item({ building: "AMS", qty: 4, model: "AMS-24" }),
        item({ building: "AMS", qty: 6, model: "AMS-24" }),
        item({ building: "CRES", qty: 20, model: "CRES-48" }),
      ]),
    ).toEqual([]);
  });
  it("an aggregate row across buildings must be mapped before scope is complete", () => {
    const d = cmp([item({ qty: 30 })]);
    expect(d.map((x) => x.kind)).toEqual(["unmapped"]);
    expect(scopeDeclarable(d)).toBe(false);
  });
});

describe("Fix G. empty packages", () => {
  it("required package without lines is a typed blocker; not-required needs a reviewed reason", () => {
    const r = (p: Partial<VendorPackageInput>) =>
      prepareEstimateLines(
        [line()],
        settings(),
        saved(policy()),
        noRates,
        vin({ packages: [pkg({ lineIds: [], ...p })] }),
      );
    expect(
      openBlockers(r({})).some((i) => i.category === "empty_package"),
    ).toBe(true);
    expect(
      openBlockers(r({ notRequired: true })).some(
        (i) => i.category === "empty_package",
      ),
    ).toBe(true);
    const ok = r({
      notRequired: true,
      disposition: { reason: "owner scope", by: "PM", at: "2026-12-17" },
    });
    expect(openBlockers(ok)).toEqual([]);
    expect(ok.vendor?.packages[0].basis).toBe("not_required");
  });
});

describe("Fix I. RFQ tab names", () => {
  it("similar long supplier names get unique ≤31-char Excel-safe tabs", () => {
    const { sheets } = buildRfqSheets({
      projectName: "S",
      addenda: "",
      version: 1,
      generatedAt: "2026-12-17T00:00:00Z",
      draft: false,
      draftReasons: [],
      scope: [fixture("f@AMS")],
      packages: [
        {
          id: 1,
          type: "lighting",
          label: "Lighting",
          csi: "265100",
          csiTitle: null,
          lineIds: ["f@AMS"],
          responsibility: {
            furnish: "vendor",
            install: "candela",
            connect: "candela",
            program: "candela",
          },
          requirements: null,
          suppliers: [
            {
              name: "Fictional Lighting Distributors: North [A]",
              role: "preferred",
            },
            {
              name: "Fictional Lighting Distributors: North [B]",
              role: "alternate",
            },
            {
              name: "fictional lighting distributors: north [c]",
              role: "alternate",
            },
          ],
        },
      ],
    });
    const names = sheets.map((s) => s.name);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(31);
      expect(n).not.toMatch(/[[\]:*?/\\]/);
    }
    expect(uniqueTabName("x".repeat(40), new Set(["x".repeat(31)]))).toBe(
      `${"x".repeat(27)} (2)`,
    );
  });
});
