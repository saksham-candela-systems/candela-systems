import { describe, expect, it } from "vitest";
import {
  applyAdjustments,
  defaultRules,
  type RuleConfig,
} from "../adjustments";
import {
  defaultAssemblies,
  generateAssemblies,
  validateAssemblies,
} from "../assemblies";
import { defaultEstimating, validateEstimating } from "../config";
import { dec, mul, round, toNum } from "../decimal";
import { computePolicy, policyFromPreset, validatePolicy } from "../policy";
import { prepareEstimateLines } from "../prepare";
import {
  type EstimateLine,
  type EstimateSettings,
  summarizeEstimate,
  writeEstimateWorkbook,
} from "../../takeoff/est/workbook";

const v = (value: number | null, source = "test") => ({ value, source });
const settings = (): EstimateSettings => ({
  projectName: "Synthetic",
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
  buildings: [
    {
      code: "AMS",
      tab: "Electrical - AMS",
      materialTab: "Material List - AMS",
      name: "AMS",
      address: "x",
      area: v(1000),
    },
    {
      code: "CRES",
      tab: "Electrical - CRES",
      materialTab: "Material List - CRES",
      name: "CRES",
      address: "y",
      area: v(1000),
    },
  ],
  alternates: [],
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
const saved = (
  policy: unknown,
  rules?: RuleConfig[],
  assemblies?: unknown,
) => ({
  estimating: {
    ...defaultEstimating(),
    policy,
    ...(rules ? { rules } : {}),
    ...(assemblies ? { assemblies } : {}),
  },
});
const noRates = () => null;
const confirmed = (
  id: "candela" | "shaker",
  required: boolean | null = true,
) => {
  const p = policyFromPreset(id);
  p.wage = {
    ...p.wage,
    value: 100,
    confirmed: true,
    source: "project override $100/h",
  };
  p.bond.required = required;
  return p;
};
const bidRow = (sum: ReturnType<typeof summarizeEstimate>, l: string) =>
  sum.rows.find((r) => r.label.startsWith(l))?.value;

describe("A. pricing policy arithmetic (decimal trace = workbook)", () => {
  it("Candela: M=1000, H=10, $100/h → OH 284.80, P 400, PM 100, bond 101.6452, total 2886.45", () => {
    const p = confirmed("candela");
    const t = computePolicy(p, {
      material: 1000,
      hours: 10,
      costAdjustments: [],
      contingencyRate: null,
      additional: [],
    });
    const a = (k: string) => t.steps.find((s) => s.key === k)?.amount;
    expect([
      a("L"),
      a("D"),
      a("OH"),
      a("P"),
      a("PM"),
      a("GL"),
      a("PRE"),
      a("B"),
    ]).toEqual([1000, 2000, 284.8, 400, 100, 0, 2784.8, 101.6452]);
    expect(t.total).toBe(2886.45);
    const prep = prepareEstimateLines([line()], settings(), saved(p), noRates);
    expect(prep.trace?.total).toBe(2886.45);
    const sum = summarizeEstimate(prep.lines, prep.st);
    expect(sum.baseBid).toBe(2886.45);
    expect(bidRow(sum, "OVERHEAD")).toBeCloseTo(284.8, 6);
    expect(bidRow(sum, "BOND")).toBeCloseTo(101.6452, 6);
    const wb = writeEstimateWorkbook(prep.lines, prep.st);
    const cells = wb.sheets[0].rows
      .flat()
      .filter((c) => c?.t === "f")
      .map((c) => (c as { f: string }).f);
    expect(cells.some((f) => /ROUND\(/.test(f))).toBe(true);
  });
  it("Shaker PM on direct → 2990.10; bond not required → zero bond", () => {
    const sh = prepareEstimateLines(
      [line()],
      settings(),
      saved(confirmed("shaker")),
      noRates,
    );
    expect(sh.trace?.total).toBe(2990.1);
    expect(summarizeEstimate(sh.lines, sh.st).baseBid).toBe(2990.1);
    const nb = prepareEstimateLines(
      [line()],
      settings(),
      saved(confirmed("candela", false)),
      noRates,
    );
    expect(nb.trace?.steps.find((s) => s.key === "B")?.amount).toBe(0);
    expect(summarizeEstimate(nb.lines, nb.st).baseBid).toBe(2784.8);
  });
  it("percent stored once as a fraction; decimal-safe", () => {
    expect(toNum(mul(dec(1000), dec(0.2848)))).toBe(284.8);
    expect(toNum(round(dec(2886.4452), 2))).toBe(2886.45);
    expect(() =>
      validatePolicy({
        ...confirmed("candela"),
        overhead: { rate: 28.48, base: "labor" },
      }),
    ).toThrow(/500%/);
  });
});

describe("F. unconfirmed wage / undecided bond / missing rates", () => {
  it("a preset wage is never used until confirmed; known portion stays visible", () => {
    const p = policyFromPreset("candela");
    p.bond.required = true;
    const prep = prepareEstimateLines(
      [line(), line({ id: "l2@AMS", materialRate: null })],
      settings(),
      saved(p),
      noRates,
    );
    expect(prep.st.laborRate.value).toBeNull();
    expect(prep.trace?.total).toBeNull();
    expect(prep.trace?.missing).toContain("project wage not confirmed");
    const sum = summarizeEstimate(prep.lines, prep.st);
    expect(sum.baseBid).toBeNull();
    expect(sum.complete).toBe(false);
  });
  it("explicit zero material is preserved (not missing)", () => {
    const prep = prepareEstimateLines(
      [line({ materialRate: 0 })],
      settings(),
      saved(confirmed("candela")),
      noRates,
    );
    expect(prep.trace?.total).not.toBeNull();
  });
  it("undecided bond blocks the total", () => {
    const prep = prepareEstimateLines(
      [line()],
      settings(),
      saved(confirmed("candela", null)),
      noRates,
    );
    expect(prep.trace?.missing).toContain("bond requirement not decided");
    expect(summarizeEstimate(prep.lines, prep.st).baseBid).toBeNull();
  });
  it("G. no policy = legacy recap semantics unchanged", () => {
    const st = { ...settings(), laborRate: v(100) };
    const prep = prepareEstimateLines([line()], st, {}, noRates);
    expect(prep.trace).toBeNull();
    const sum = summarizeEstimate(prep.lines, prep.st);
    // legacy: OH 20% & profit 20% on direct, bond on total
    expect(sum.baseBid).toBeCloseTo(2000 * 1.4 * 1.0365, 6);
  });
});

const rules = (on: Partial<Record<string, Partial<RuleConfig>>>) =>
  defaultRules().map((r) =>
    on[r.id] ? { ...r, state: "enabled" as const, ...on[r.id] } : r,
  );

describe("B. small quantity minimum", () => {
  it("qty2 @0.25 → 2 h; qty3 stays 0.75 h; override and zero-hour untouched; idempotent", () => {
    const ls = [
      line({ id: "a", qty: 2, hoursPerUnit: 0.25 }),
      line({ id: "b", qty: 3, hoursPerUnit: 0.25 }),
      line({ id: "c", qty: 1, hoursPerUnit: 0.25, laborOverride: true }),
      line({ id: "d", qty: 1, hoursPerUnit: 0 }),
    ];
    const r = rules({ small_qty_min: {} });
    const out = applyAdjustments(ls, r, 100);
    const h = (id: string) => {
      const l = out.lines.find((x) => x.id === id) as EstimateLine;
      return (l.qty ?? 0) * (l.hoursPerUnit ?? 0);
    };
    expect([h("a"), h("b"), h("c"), h("d")]).toEqual([2, 0.75, 0.25, 0]);
    const again = applyAdjustments(
      applyAdjustments(out.lines, r, 100).lines,
      r,
      100,
    );
    expect(again.lines.find((x) => x.id === "a")?.hoursPerUnit).toBe(1);
    expect(again.lines.find((x) => x.id === "a")?.baseHoursPerUnit).toBe(0.25);
    // quantity change → normal labor; rule off → source rate restored
    const q3 = applyAdjustments(
      again.lines.map((l) => (l.id === "a" ? { ...l, qty: 3 } : l)),
      r,
      100,
    );
    expect(q3.lines.find((x) => x.id === "a")?.hoursPerUnit).toBe(0.25);
    const off = applyAdjustments(again.lines, defaultRules(), 100);
    expect(off.lines.find((x) => x.id === "a")?.hoursPerUnit).toBe(0.25);
  });
});

describe("C/D. percentage allowances from a frozen baseline", () => {
  const thousand = [
    line({ id: "big", qty: 100, hoursPerUnit: 10, materialRate: 50 }),
  ];
  it("1000 h → 35 h temporary power; rebuilt 3× the same; replacement removes it", () => {
    const r = rules({ temp_power: {} });
    let ls = thousand;
    for (let i = 0; i < 3; i++) ls = applyAdjustments(ls, r, 100).lines;
    const temp = ls.filter((l) => l.generated?.rule === "temp_power");
    expect(temp).toHaveLength(1);
    expect(temp[0].hoursPerUnit).toBe(35);
    expect(temp[0].id).toBe("adj:temp_power:AMS");
    const rep = defaultRules().map((x) =>
      x.id === "temp_power"
        ? {
            ...x,
            state: "replaced" as const,
            reason: "detailed temporary work priced",
          }
        : x,
    );
    const replaced = applyAdjustments(ls, rep, 100);
    expect(replaced.lines.some((l) => l.generated?.rule === "temp_power")).toBe(
      false,
    );
    expect(replaced.report.find((x) => x.id === "temp_power")?.note).toMatch(
      /replaced/,
    );
  });
  it("dependent rules use the same baseline (no recursion); buildings/alternates separate", () => {
    const ls = [
      ...thousand,
      line({ id: "cres", building: "CRES", qty: 10, hoursPerUnit: 10 }),
      line({ id: "alt", scope: "ALT-1", qty: 100, hoursPerUnit: 10 }),
    ];
    const out = applyAdjustments(
      ls,
      rules({
        temp_power: {},
        supports: {},
        renovation: { reason: "occupied school" },
      }),
      100,
    );
    const g = (rule: string, b: string) =>
      out.lines.find((l) => l.id === `adj:${rule}:${b}`)?.hoursPerUnit;
    expect(g("supports", "AMS")).toBe(25); // 2.5% of 1000, not of 1000+35
    expect(g("renovation", "AMS")).toBe(100);
    expect(g("temp_power", "CRES")).toBe(35);
    expect(out.lines.some((l) => l.scope === "ALT-1" && l.generated)).toBe(
      false,
    );
  });
  it("waste excludes package supply and lines with their own waste; disabling restores cost", () => {
    const ls = [
      line({ id: "m1", qty: 10, materialRate: 100 }),
      line({
        id: "pkg",
        qty: 10,
        materialRate: 100,
        awaitingQuote: { package: "lighting", budgetPerUnit: 1 },
      }),
      line({ id: "w", qty: 10, materialRate: 100, waste: 0.1 }),
    ];
    const on = applyAdjustments(ls, rules({ waste: {}, tools: {} }), 100);
    expect(on.costAdjustments.find((c) => c.key === "waste")?.amount).toBe(50);
    expect(on.costAdjustments.find((c) => c.key === "tools")?.amount).toBe(
      0.03 * 100 * 10 * (10 + 10 + 11),
    );
    expect(applyAdjustments(ls, defaultRules(), 100).costAdjustments).toEqual(
      [],
    );
  });
});

describe("E. assemblies", () => {
  const lookup = (k: string) =>
    ({
      "conduit_emt@0.75": {
        material: 1.13,
        laborHours: 0.05,
        ref: "lumen:conduit_emt@0.75",
      },
      "wire_cu@12": {
        material: 0.3,
        laborHours: 0.009,
        ref: "lumen:wire_cu@12",
      },
      cat6_cable: { material: 0.4, laborHours: 0.012, ref: "lumen:cat6_cable" },
    })[k] ?? null;
  const fixtures = line({
    id: "f@AMS",
    qty: 10,
    section: "LIGHTING FIXTURES",
    category: "lighting_fixture",
    description: "Furnish & Install Type A",
  });
  const data = line({
    id: "d@AMS",
    qty: 10,
    section: "LOW VOLTAGE SYSTEM",
    category: "communications",
    description: "Furnish & Install Data outlet",
  });
  it("disabled until selected", () => {
    expect(
      generateAssemblies([fixtures], defaultAssemblies(), lookup).lines,
    ).toEqual([]);
  });
  it("10 points → 200 FT raceway, 600 conductor-FT; 10 data → 2400 FT; labelled allowance", () => {
    const cfg = {
      ...defaultAssemblies(),
      enabled: true,
      active: ["lighting_branch", "data"] as const,
    };
    const out = generateAssemblies(
      [fixtures, data],
      { ...cfg, active: [...cfg.active] },
      lookup,
    );
    const q = (id: string) => out.lines.find((l) => l.id?.startsWith(id))?.qty;
    expect(q("asm:lighting_branch.raceway")).toBe(200);
    expect(q("asm:lighting_branch.conductor")).toBe(600);
    expect(q("asm:data.cable")).toBe(2400);
    expect(
      out.lines.every(
        (l) =>
          /allowance/i.test(l.description) && /not measured/.test(l.detail),
      ),
    ).toBe(true);
    expect(out.report[0].constituents[0].stockPieces).toBe(20);
  });
  it("measured coverage suppresses only its matching points/building", () => {
    const cres = { ...fixtures, id: "f@CRES", building: "CRES" };
    const cfg = {
      ...defaultAssemblies(),
      enabled: true,
      active: ["lighting_branch" as const],
      coverage: [
        {
          assembly: "lighting_branch" as const,
          building: "AMS",
          scope: "BASE",
          points: 4,
          reason: "measured run R1",
        },
      ],
    };
    const out = generateAssemblies([fixtures, cres], cfg, lookup);
    expect(
      out.lines.find((l) => l.id === "asm:lighting_branch.raceway:AMS:BASE")
        ?.qty,
    ).toBe(120);
    expect(
      out.lines.find((l) => l.id === "asm:lighting_branch.raceway:CRES:BASE")
        ?.qty,
    ).toBe(200);
  });
  it("missing spec/rate stays unresolved; no 75-FT default unless selected", () => {
    const eq = line({
      id: "e",
      category: "equipment_connection",
      description: "Furnish & Install connection",
    });
    const cfg = {
      ...defaultAssemblies(),
      enabled: true,
      active: ["equipment_connection" as const],
    };
    const out = generateAssemblies([eq], cfg, lookup);
    expect(out.lines[0].materialRate).toBeNull();
    expect(out.lines[0].status).toBe("NO RATE");
    expect(out.lines.some((l) => l.qty === 75)).toBe(false);
    const f = generateAssemblies(
      [eq],
      { ...cfg, feeders: [{ id: "f1", building: "AMS", label: "MDP to P1" }] },
      lookup,
    );
    expect(f.lines.find((l) => l.id === "asm:feeder:f1:raceway")?.qty).toBe(75);
    expect(f.lines.find((l) => l.id === "asm:feeder:f1:phase")?.qty).toBe(225);
    expect(
      f.lines.find((l) => l.id === "asm:feeder:f1:raceway")?.detail,
    ).toMatch(/PRELIMINARY ALLOWANCE/);
  });
  it("feeder L100 sets2 phases3 N1 G1 → 600/200/200/200 FT; normal + generator to one ATS stay separate", async () => {
    const { feederQuantities } = await import("@/lib/estimating/assemblies");
    expect(
      feederQuantities({
        id: "x",
        building: "AMS",
        label: "x",
        measuredFt: 100,
        evidence: "E-601 scaled 1/8in",
        sets: 2,
        phases: 3,
        neutrals: 1,
        grounds: 1,
      }),
    ).toEqual({
      lengthFt: 100,
      measured: true,
      phaseFt: 600,
      neutralFt: 200,
      groundFt: 200,
      racewayFt: 200,
    });
    // Without evidence a typed length is NOT treated as measured.
    expect(
      feederQuantities({
        id: "y",
        building: "AMS",
        label: "y",
        measuredFt: 100,
      }).measured,
    ).toBe(false);
    const v = validateAssemblies({
      feeders: [
        {
          id: "ats-n",
          building: "AMS",
          label: "Normal to ATS-1",
          source: "normal",
        },
        {
          id: "ats-g",
          building: "AMS",
          label: "Gen to ATS-1",
          source: "generator",
        },
      ],
    });
    const g = generateAssemblies([], { ...v, enabled: true }, () => null);
    expect(g.lines.filter((l) => l.id?.endsWith(":raceway"))).toHaveLength(2);
    expect(() =>
      validateAssemblies({
        feeders: [{ id: "f", building: "AMS", label: "f", measuredFt: 50 }],
      }),
    ).toThrow(/evidence/);
  });
  it("validation refuses unknown rules and replacement without reason", () => {
    expect(() => validateEstimating({ rules: [{ id: "bogus" }] })).toThrow(
      /Unknown/,
    );
    expect(() =>
      validateEstimating({ rules: [{ id: "temp_power", state: "replaced" }] }),
    ).toThrow(/reason/);
  });
});
