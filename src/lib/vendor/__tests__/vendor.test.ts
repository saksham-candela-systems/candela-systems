import { describe, expect, it } from "vitest";
import { defaultEstimating } from "../../estimating/config";
import { policyFromPreset } from "../../estimating/policy";
import { prepareEstimateLines } from "../../estimating/prepare";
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
import { buildRfqSheets, sanitizeText } from "../rfq";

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
  ...o,
});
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
      expect(xml.toLowerCase()).not.toContain(bad.toLowerCase());
    expect(xml).not.toMatch(/<f>/);
    expect(xml).not.toMatch(/comments/);
    expect(sanitizeText("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
  });
});
