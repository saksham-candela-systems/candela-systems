/**
 * One versioned pricing policy per estimate (shared by the server result,
 * the estimating panel and the Excel recap formulas).
 *
 * Percentages are FRACTIONS (28.48% = 0.2848). Every rate names its base
 * explicitly; no item includes itself in its own base. null = not set /
 * unconfirmed and blocks the complete total; 0 is a real zero.
 *
 * The named presets reproduce supplied HISTORICAL Lumen/reference
 * configurations. They are not verified current wages or prices: a preset
 * wage is used only after the estimator confirms it for this job, and bond
 * applies only after the estimator says whether a bond is required.
 */
import { add, type Dec, dec, mul, nDec, nNum, round, toNum } from "./decimal";

export const POLICY_CALC_VERSION = "policy-calc@1";

export type Base = "material" | "labor" | "direct" | "direct_plus_overhead";

export const BASE_LABEL: Record<Base, string> = {
  material: "direct material",
  labor: "labor cost",
  direct: "direct cost (material + labor)",
  direct_plus_overhead: "direct cost + overhead (running subtotal)",
};

export type PolicyRate = {
  rate: number | null;
  base: Base;
  /** What the estimator typed ("28.48"), in percent units; display only. */
  raw?: string | null;
  note?: string | null;
};

export type PresetId = "candela" | "shaker" | "newburgh" | "ardsley";

export type PricingPolicy = {
  presetId: PresetId | "custom";
  presetVersion: number;
  wage: {
    value: number | null;
    raw?: string | null;
    /** Only a confirmed wage is used in the calculation. */
    confirmed: boolean;
    source: string;
    confirmedBy?: string | null;
    confirmedAt?: string | null;
  };
  materialTax: PolicyRate;
  laborTax: PolicyRate;
  overhead: PolicyRate;
  profit: PolicyRate;
  pm: PolicyRate;
  gl: PolicyRate;
  bond: {
    rate: number | null;
    /** null = not decided yet (blocks); false = confirmed not required (0). */
    required: boolean | null;
    decidedBy?: string | null;
    decidedAt?: string | null;
  };
  /** Ardsley reference comparison only; never drawing scope. */
  referenceAllowance?: {
    enabled: boolean;
    amount: number | null;
    /** Each treatment must be chosen explicitly before it is used. */
    taxRate: number | null;
    markedUp: boolean | null;
    bonded: boolean | null;
    source: string;
  } | null;
  provenance: string;
};

type Preset = {
  id: PresetId;
  version: number;
  label: string;
  provenance: string;
  policy: Omit<PricingPolicy, "presetId" | "presetVersion" | "provenance">;
};

const r = (rate: number | null, base: Base, note?: string): PolicyRate => ({
  rate,
  base,
  note: note ?? null,
});
const wage = (v: number) => ({
  value: v,
  confirmed: false,
  source: `historical preset wage $${v}/h — confirm it applies to this job`,
});

export const PRESETS: Record<PresetId, Preset> = {
  candela: {
    id: "candela",
    version: 1,
    label: "Candela policy (historical)",
    provenance:
      "Historical Lumen/Candela reference configuration; not a verified current wage or rate.",
    policy: {
      wage: wage(111.63),
      materialTax: r(
        0,
        "material",
        "no tax in the historical configuration — confirm",
      ),
      laborTax: r(
        0,
        "labor",
        "no tax in the historical configuration — confirm",
      ),
      overhead: r(0.2848, "labor"),
      profit: r(0.2, "direct"),
      pm: r(0.1, "labor"),
      gl: r(0, "labor", "0% — included in overhead"),
      bond: { rate: 0.0365, required: null },
    },
  },
  shaker: {
    id: "shaker",
    version: 1,
    label: "North Colonie/Shaker comparison (historical)",
    provenance: "Historical North Colonie/Shaker comparison configuration.",
    policy: {
      wage: wage(111.63),
      materialTax: r(
        0,
        "material",
        "no tax in the historical configuration — confirm",
      ),
      laborTax: r(
        0,
        "labor",
        "no tax in the historical configuration — confirm",
      ),
      overhead: r(0.2848, "labor"),
      profit: r(0.2, "direct"),
      pm: r(0.1, "direct"),
      gl: r(0, "labor"),
      bond: { rate: 0.0365, required: null },
    },
  },
  newburgh: {
    id: "newburgh",
    version: 1,
    label: "Newburgh/NFA outside-estimator comparison (historical)",
    provenance: "Historical Newburgh/NFA outside-estimator configuration.",
    policy: {
      wage: wage(200),
      materialTax: r(
        0,
        "material",
        "no tax in the historical configuration — confirm",
      ),
      laborTax: r(
        0,
        "labor",
        "no tax in the historical configuration — confirm",
      ),
      overhead: r(0.1, "labor"),
      profit: r(0.1, "direct"),
      pm: r(0.1, "direct"),
      gl: r(0.05, "labor"),
      bond: { rate: 0.0365, required: null },
    },
  },
  ardsley: {
    id: "ardsley",
    version: 1,
    label: "NY10502/Ardsley reference comparison (historical)",
    provenance:
      "Historical Ardsley reference configuration. Taxes, additional costs and applicability are unconfirmed until set.",
    policy: {
      wage: wage(162),
      materialTax: r(null, "material", "not stated in the reference — set it"),
      laborTax: r(null, "labor", "not stated in the reference — set it"),
      overhead: r(0.2, "direct"),
      profit: r(0.2, "direct"),
      pm: r(0, "labor", "no separately specified PM fee"),
      gl: r(0, "labor", "no separately specified GL fee"),
      bond: { rate: 0.0365, required: null },
      referenceAllowance: {
        enabled: false,
        amount: 125_000,
        taxRate: null,
        markedUp: null,
        bonded: null,
        source:
          "Historical Ardsley $125,000 reference-comparison allowance — not drawing scope",
      },
    },
  },
};

export function policyFromPreset(id: PresetId): PricingPolicy {
  const p = PRESETS[id];
  return {
    presetId: id,
    presetVersion: p.version,
    provenance: p.provenance,
    ...structuredClone(p.policy),
  };
}

// ─── calculation ─────────────────────────────────────────────────────────

export type PolicyInputs = {
  /** Included installation + supply/direct material (priced portion). */
  material: number | null;
  /** Adjusted labor hours (includes generated labor-adjustment rows). */
  hours: number | null;
  /** Cost adjustments: tools/consumables, waste, lift, escalation… */
  costAdjustments: { key: string; label: string; amount: number | null }[];
  /** Contingency rate (fraction) on direct cost before contingency. */
  contingencyRate: number | null;
  /** Additional costs added before bond (allowances, mobilization…). */
  additional: { key: string; label: string; amount: number | null }[];
};

export type TraceStep = {
  key: string;
  label: string;
  formula: string;
  rate: number | null;
  base: string | null;
  amount: number | null;
};

export type PolicyResult = {
  version: typeof POLICY_CALC_VERSION;
  steps: TraceStep[];
  total: number | null;
  missing: string[];
};

const pct = (x: number | null) =>
  x === null ? "blank" : `${+(x * 100).toFixed(6)}%`;

/**
 * Dependency-ordered trace. Each amount is exact (8 dp); only TOTAL is
 * rounded to cents (half away from zero). Unknowns propagate as null.
 */
export function computePolicy(p: PricingPolicy, i: PolicyInputs): PolicyResult {
  const missing: string[] = [];
  const steps: TraceStep[] = [];
  const need = (v: number | null, what: string) => {
    if (v === null) missing.push(what);
    return nDec(v);
  };
  const push = (s: Omit<TraceStep, "amount">, amount: Dec | null) => {
    steps.push({ ...s, amount: nNum(amount) });
    return amount;
  };
  const W = p.wage.confirmed ? p.wage.value : null;
  if (!p.wage.confirmed) missing.push("project wage not confirmed");
  else if (W === null) missing.push("project wage");
  const M = push(
    {
      key: "M",
      label: "Direct material (M)",
      formula: "included installation material + supply",
      rate: null,
      base: null,
    },
    need(i.material, "material (unpriced lines)"),
  );
  const H = push(
    {
      key: "H",
      label: "Adjusted labor hours (H)",
      formula: "included hours incl. enabled labor adjustments",
      rate: null,
      base: null,
    },
    need(i.hours, "labor hours (unpriced lines)"),
  );
  const L = push(
    {
      key: "L",
      label: "Labor (L)",
      formula: "H × confirmed wage",
      rate: W,
      base: "H",
    },
    H === null || W === null ? null : mul(H, dec(W)),
  );
  const MT = push(
    {
      key: "MT",
      label: "Material tax",
      formula: `M × ${pct(p.materialTax.rate)}`,
      rate: p.materialTax.rate,
      base: "M",
    },
    M === null ? null : mulN(M, need(p.materialTax.rate, "material tax rate")),
  );
  const LT = push(
    {
      key: "LT",
      label: "Labor tax",
      formula: `L × ${pct(p.laborTax.rate)}`,
      rate: p.laborTax.rate,
      base: "L",
    },
    L === null ? null : mulN(L, need(p.laborTax.rate, "labor tax rate")),
  );
  let CA: Dec | null = 0n;
  for (const c of i.costAdjustments) {
    const a = push(
      {
        key: `CA:${c.key}`,
        label: c.label,
        formula: "cost adjustment (see rule trace)",
        rate: null,
        base: null,
      },
      need(c.amount, c.label),
    );
    CA = CA === null || a === null ? null : CA + a;
  }
  const D0 = sumN([M, MT, L, LT, CA]);
  const C = push(
    {
      key: "C",
      label: "Contingency",
      formula: `(M + taxes + L + cost adjustments) × ${pct(i.contingencyRate)}`,
      rate: i.contingencyRate,
      base: "direct before contingency",
    },
    i.contingencyRate === null ? 0n : mulN(D0, dec(i.contingencyRate)),
  );
  const D = push(
    {
      key: "D",
      label: "Direct cost (D)",
      formula:
        "M + material tax + L + labor tax + cost adjustments + contingency",
      rate: null,
      base: null,
    },
    sumN([D0, C]),
  );
  const baseOf = (b: Base, OH: Dec | null): Dec | null =>
    b === "material"
      ? M
      : b === "labor"
        ? L
        : b === "direct"
          ? D
          : sumN([D, OH]);
  const rateStep = (
    key: string,
    label: string,
    pr: PolicyRate,
    OH: Dec | null,
  ) =>
    push(
      {
        key,
        label,
        formula: `${BASE_LABEL[pr.base]} × ${pct(pr.rate)}`,
        rate: pr.rate,
        base: BASE_LABEL[pr.base],
      },
      mulN(baseOf(pr.base, OH), need(pr.rate, `${label} rate`)),
    );
  if (p.overhead.base === "direct_plus_overhead")
    throw new Error("Overhead cannot be calculated on itself.");
  const OH = rateStep("OH", "Overhead", p.overhead, null);
  const P = rateStep("P", "Profit", p.profit, OH);
  const PM = rateStep("PM", "PM fee", p.pm, OH);
  const GL = rateStep("GL", "GL / workers' comp", p.gl, OH);
  let ADD: Dec | null = 0n;
  for (const a of i.additional) {
    const v = push(
      {
        key: `ADD:${a.key}`,
        label: a.label,
        formula: "additional cost (added before bond, not marked up)",
        rate: null,
        base: null,
      },
      need(a.amount, a.label),
    );
    ADD = ADD === null || v === null ? null : ADD + v;
  }
  const PRE = push(
    {
      key: "PRE",
      label: "Subtotal before bond",
      formula: "D + OH + P + PM + GL + additional costs",
      rate: null,
      base: null,
    },
    sumN([D, OH, P, PM, GL, ADD]),
  );
  let bondRate: number | null;
  if (p.bond.required === null) {
    missing.push("bond requirement not decided");
    bondRate = null;
  } else bondRate = p.bond.required ? p.bond.rate : 0;
  const B = push(
    {
      key: "B",
      label:
        p.bond.required === false ? "Bond (confirmed not required)" : "Bond",
      formula: `subtotal before bond × ${pct(bondRate)}`,
      rate: bondRate,
      base: "subtotal before bond",
    },
    mulN(PRE, need(bondRate, "bond rate")),
  );
  const T = sumN([PRE, B]);
  const total = T === null ? null : toNum(round(T, 2));
  steps.push({
    key: "TOTAL",
    label: "TOTAL (rounded to cents)",
    formula: "ROUND(subtotal before bond + bond, 2)",
    rate: null,
    base: null,
    amount: missing.length ? null : total,
  });
  return {
    version: POLICY_CALC_VERSION,
    steps,
    total: missing.length ? null : total,
    missing: [...new Set(missing)],
  };
}

function mulN(a: Dec | null, b: Dec | null) {
  return a === null || b === null ? null : mul(a, b);
}
function sumN(xs: (Dec | null)[]) {
  return xs.some((x) => x === null) ? null : add(...(xs as Dec[]));
}

// ─── validation / adaptation ─────────────────────────────────────────────

const BASES: Base[] = ["material", "labor", "direct", "direct_plus_overhead"];
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function rate(v: unknown, fallback: PolicyRate, label: string): PolicyRate {
  const x = (v ?? {}) as Partial<PolicyRate>;
  const value = x.rate === null ? null : (num(x.rate) ?? fallback.rate);
  if (value !== null && (value < 0 || value > 5))
    throw new Error(
      `${label} must be between 0% and 500% (enter 28.48 for 28.48%).`,
    );
  const base = BASES.includes(x.base as Base)
    ? (x.base as Base)
    : fallback.base;
  return {
    rate: value,
    base,
    raw: typeof x.raw === "string" ? x.raw.slice(0, 200) : null,
    note:
      typeof x.note === "string"
        ? x.note.slice(0, 300)
        : (fallback.note ?? null),
  };
}

/** Server-side validation of a saved policy (unknown shapes are refused). */
export function validatePolicy(v: unknown): PricingPolicy {
  if (!v || typeof v !== "object") throw new Error("Choose a pricing policy.");
  const x = v as Partial<PricingPolicy>;
  const pid = x.presetId;
  if (pid !== "custom" && !(pid && pid in PRESETS))
    throw new Error("Unknown pricing preset.");
  const base =
    pid === "custom" ? policyFromPreset("candela") : policyFromPreset(pid);
  const w = (x.wage ?? {}) as Partial<PricingPolicy["wage"]>;
  const wageVal = w.value === null ? null : (num(w.value) ?? base.wage.value);
  if (wageVal !== null && (wageVal < 0 || wageVal > 10_000))
    throw new Error("Wage must be between $0 and $10,000 per hour.");
  const out: PricingPolicy = {
    presetId: pid as PricingPolicy["presetId"],
    presetVersion: num(x.presetVersion) ?? base.presetVersion,
    provenance: base.provenance,
    wage: {
      value: wageVal,
      raw: typeof w.raw === "string" ? w.raw.slice(0, 200) : null,
      confirmed: w.confirmed === true && wageVal !== null,
      source:
        typeof w.source === "string"
          ? w.source.slice(0, 300)
          : base.wage.source,
      confirmedBy: typeof w.confirmedBy === "string" ? w.confirmedBy : null,
      confirmedAt: typeof w.confirmedAt === "string" ? w.confirmedAt : null,
    },
    materialTax: rate(x.materialTax, base.materialTax, "Material tax"),
    laborTax: rate(x.laborTax, base.laborTax, "Labor tax"),
    overhead: rate(x.overhead, base.overhead, "Overhead"),
    profit: rate(x.profit, base.profit, "Profit"),
    pm: rate(x.pm, base.pm, "PM fee"),
    gl: rate(x.gl, base.gl, "GL/WC"),
    bond: {
      rate:
        x.bond?.rate === null ? null : (num(x.bond?.rate) ?? base.bond.rate),
      required:
        x.bond?.required === true || x.bond?.required === false
          ? x.bond.required
          : null,
      decidedBy:
        typeof x.bond?.decidedBy === "string" ? x.bond.decidedBy : null,
      decidedAt:
        typeof x.bond?.decidedAt === "string" ? x.bond.decidedAt : null,
    },
    referenceAllowance: null,
  };
  if (out.overhead.base === "direct_plus_overhead")
    throw new Error(
      "Overhead cannot be calculated on a subtotal that includes itself.",
    );
  if (out.bond.rate !== null && (out.bond.rate < 0 || out.bond.rate > 1))
    throw new Error("Bond must be between 0% and 100%.");
  const ra = x.referenceAllowance;
  if (ra && pid === "ardsley") {
    const bool = (b: unknown) => (b === true || b === false ? b : null);
    out.referenceAllowance = {
      enabled: ra.enabled === true,
      amount: ra.amount === null ? null : (num(ra.amount) ?? 125_000),
      taxRate: ra.taxRate === null ? null : num(ra.taxRate),
      markedUp: bool(ra.markedUp),
      bonded: bool(ra.bonded),
      source: base.referenceAllowance?.source ?? "reference comparison",
    };
  } else if (ra?.enabled)
    throw new Error(
      "The $125,000 reference allowance belongs only to the Ardsley reference comparison.",
    );
  return out;
}
