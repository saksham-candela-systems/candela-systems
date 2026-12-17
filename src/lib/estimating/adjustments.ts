/**
 * Configurable labor and job adjustments (historical estimating assumptions,
 * never drawing measurements). Versioned profile + per-project overrides.
 *
 * Percentage allowances are computed from a FROZEN baseline: the hours of the
 * extracted lines after the small-quantity minimum, before any generated
 * adjustment row. Generated rows never enter any rule's base, so rules cannot
 * inflate each other and a rebuild gives the same result (idempotent, stable
 * ids `adj:<rule>:<building>`). Baselines are per building, BASE scope only;
 * alternates keep their own line hours and receive no allowance rows.
 */
import type { EstimateLine } from "../takeoff/est/workbook";

export const ADJUSTMENT_PROFILE = "lumen-historical-adjustments@1";

export type RuleId =
  | "small_qty_min"
  | "temp_power"
  | "testing"
  | "grounding"
  | "supports"
  | "firestop"
  | "misc_demo"
  | "renovation"
  | "supervision"
  | "tools"
  | "waste"
  | "contingency"
  | "escalation"
  | "lift";

export type RuleState = "enabled" | "disabled" | "replaced";

export type RuleConfig = {
  id: RuleId;
  state: RuleState;
  /** Fraction (0.03 = 3%). */
  pct: number | null;
  /** Minimum hours for percentage-with-minimum rules. */
  minHours: number | null;
  /** small_qty_min: max quantity and minimum hours per item. */
  maxQty?: number | null;
  /** lift: months and $/month. */
  months?: number | null;
  monthly?: number | null;
  /** Why replaced/overridden, or the evidence supporting renovation. */
  reason?: string | null;
  by?: string | null;
  at?: string | null;
};

type RuleDef = {
  id: RuleId;
  label: string;
  kind: "line_minimum" | "hours" | "cost" | "rate";
  basis: string;
  defaults: Omit<RuleConfig, "id" | "state">;
  source: string;
};

const SRC =
  "Historical Lumen estimating assumption — not a drawing measurement";

export const RULES: RuleDef[] = [
  {
    id: "small_qty_min",
    label: "Small quantity minimum",
    kind: "line_minimum",
    basis:
      "EA lines with qty ≤ max qty and positive unit hours below the minimum get the minimum hours per item",
    defaults: { pct: null, minHours: 1, maxQty: 2 },
    source: SRC,
  },
  {
    id: "temp_power",
    label: "Temporary power/lighting (install + removal)",
    kind: "hours",
    basis: "max(pct × baseline field hours, minimum) per building",
    defaults: { pct: 0.03, minHours: 35 },
    source: SRC,
  },
  {
    id: "testing",
    label: "Testing",
    kind: "hours",
    basis: "max(pct × electrical baseline hours, minimum)",
    defaults: { pct: 0.004, minHours: 6 },
    source: SRC,
  },
  {
    id: "grounding",
    label: "Grounding",
    kind: "hours",
    basis: "max(pct × electrical baseline hours, minimum)",
    defaults: { pct: 0.002, minHours: 2 },
    source: SRC,
  },
  {
    id: "supports",
    label: "Supports/hangers",
    kind: "hours",
    basis: "max(pct × baseline field hours, minimum)",
    defaults: { pct: 0.025, minHours: 8 },
    source: SRC,
  },
  {
    id: "firestop",
    label: "Firestopping",
    kind: "hours",
    basis: "max(pct × baseline field hours, minimum)",
    defaults: { pct: 0.0035, minHours: 4 },
    source: SRC,
  },
  {
    id: "misc_demo",
    label: "Miscellaneous demolition",
    kind: "hours",
    basis: "max(pct × demolition hours, minimum) — only when demolition exists",
    defaults: { pct: 0.05, minHours: 8 },
    source: SRC,
  },
  {
    id: "renovation",
    label: "Renovation productivity",
    kind: "hours",
    basis: "pct × baseline field hours — needs existing/occupied evidence",
    defaults: { pct: 0.1, minHours: null },
    source: SRC,
  },
  {
    id: "supervision",
    label: "Nonworking supervision (not PM fee)",
    kind: "hours",
    basis: "pct × baseline field hours",
    defaults: { pct: 0, minHours: null },
    source: SRC,
  },
  {
    id: "tools",
    label: "Small tools/consumables",
    kind: "cost",
    basis: "pct × labor cost",
    defaults: { pct: 0.03, minHours: null },
    source: SRC,
  },
  {
    id: "waste",
    label: "Material waste (aggregate)",
    kind: "cost",
    basis:
      "pct × installation material of lines without line waste; excludes package supply",
    defaults: { pct: 0.05, minHours: null },
    source: SRC,
  },
  {
    id: "contingency",
    label: "Contingency",
    kind: "rate",
    basis: "pct × direct cost before contingency",
    defaults: { pct: 0.05, minHours: null },
    source: SRC,
  },
  {
    id: "escalation",
    label: "Escalation",
    kind: "cost",
    basis: "pct × priced material + labor (fixed-price quotes excluded)",
    defaults: { pct: 0, minHours: null },
    source: SRC,
  },
  {
    id: "lift",
    label: "Lift rental",
    kind: "cost",
    basis: "months × $/month",
    defaults: { pct: null, minHours: null, months: 0, monthly: 3200 },
    source: SRC,
  },
];

export const RULE_BY_ID = Object.fromEntries(
  RULES.map((r) => [r.id, r]),
) as Record<RuleId, RuleDef>;

/** All rules disabled until an estimator activates them for the project. */
export function defaultRules(): RuleConfig[] {
  return RULES.map((r) => ({ id: r.id, state: "disabled", ...r.defaults }));
}

const NON_ELECTRICAL = /^(FIRE ALARM|SECURITY|AUDIO|LOW VOLTAGE|THEATRE)/;
const isGenerated = (l: EstimateLine) => !!l.generated;

export type RuleReport = {
  id: RuleId;
  label: string;
  state: RuleState;
  basis: string;
  source: string;
  building: string | null;
  baseline: number | null;
  addedHours: number | null;
  addedCost: number | null;
  note: string;
  warnings: string[];
};

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const lineHours = (l: EstimateLine) =>
  l.qty === null || l.hoursPerUnit === null
    ? null
    : l.qty * (1 + (l.waste ?? 0)) * l.hoursPerUnit;

export type AdjustmentOutput = {
  lines: EstimateLine[];
  costAdjustments: { key: string; label: string; amount: number | null }[];
  contingencyRate: number | null;
  report: RuleReport[];
};

/**
 * Applies the enabled rules. Input lines are never mutated; the source
 * productivity rate is kept in `baseHoursPerUnit` so turning a rule off or
 * changing quantity restores the original.
 */
export function applyAdjustments(
  input: EstimateLine[],
  rules: RuleConfig[],
  wage: number | null,
): AdjustmentOutput {
  const cfg = new Map(rules.map((r) => [r.id, r]));
  const on = (id: RuleId) => cfg.get(id)?.state === "enabled";
  const report: RuleReport[] = [];
  // Earlier adjustment rows are rebuilt from scratch (idempotent); other
  // generated rows (assembly allowances) are kept but never enter a base.
  const kept = input.filter(
    (l) => l.generated && l.generated.kind !== "adjustment",
  );
  const src = input.filter((l) => !isGenerated(l));

  // 1. small quantity minimum (per line = building/system/scope/product)
  const sq = cfg.get("small_qty_min");
  const maxQty = sq?.maxQty ?? 2;
  const minH = sq?.minHours ?? 1;
  let sqAdded = 0;
  let sqCount = 0;
  const lines = src.map((l) => {
    const baseH = l.baseHoursPerUnit ?? l.hoursPerUnit;
    const restored: EstimateLine = { ...l, hoursPerUnit: baseH };
    delete restored.baseHoursPerUnit;
    if (
      !on("small_qty_min") ||
      l.unit !== "EA" ||
      l.qty === null ||
      l.qty <= 0 ||
      l.qty > maxQty ||
      baseH === null ||
      baseH <= 0 ||
      baseH >= minH ||
      l.laborOverride ||
      l.responsibility !== "included"
    )
      return restored;
    sqAdded += l.qty * (minH - baseH);
    sqCount++;
    return {
      ...restored,
      baseHoursPerUnit: baseH,
      hoursPerUnit: minH,
      source: `${l.source} · small-qty minimum: ${baseH} h/EA → ${minH} h/EA (${ADJUSTMENT_PROFILE})`,
    };
  });
  report.push({
    id: "small_qty_min",
    label: RULE_BY_ID.small_qty_min.label,
    state: sq?.state ?? "disabled",
    basis: `qty ≤ ${maxQty}, unit hours < ${minH} h → ${minH} h/EA`,
    source: SRC,
    building: null,
    baseline: null,
    addedHours: on("small_qty_min") ? r4(sqAdded) : 0,
    addedCost: null,
    note: on("small_qty_min")
      ? `${sqCount} line(s) raised`
      : "disabled — normal unit labor used",
    warnings: [],
  });

  // 2. frozen baselines per building (BASE, included, known hours)
  const buildings = [...new Set(lines.map((l) => l.building))];
  const generated: EstimateLine[] = [];
  const base = (b: string, pick: (l: EstimateLine) => boolean) => {
    let h = 0;
    for (const l of lines)
      if (
        !isGenerated(l) &&
        l.building === b &&
        l.scope === "BASE" &&
        l.responsibility === "included" &&
        pick(l)
      )
        h += lineHours(l) ?? 0;
    return r4(h);
  };
  const hasSection = (re: RegExp) => lines.some((l) => re.test(l.section));
  const hourRules: [RuleId, (l: EstimateLine) => boolean, string][] = [
    ["temp_power", () => true, "TEMPORARY POWER ALLOWANCES"],
    ["testing", (l) => !NON_ELECTRICAL.test(l.section), "MISCELLANEOUS"],
    ["grounding", (l) => !NON_ELECTRICAL.test(l.section), "GROUNDING"],
    ["supports", () => true, "MISCELLANEOUS"],
    ["firestop", () => true, "MISCELLANEOUS"],
    [
      "misc_demo",
      (l) => /^DEMOLITION/.test(l.section),
      "DEMOLITION, RELOCATION & RE-INSTALLATION",
    ],
    ["renovation", () => true, "MISCELLANEOUS"],
    ["supervision", () => true, "MISCELLANEOUS"],
  ];
  const overlap: Partial<Record<RuleId, RegExp>> = {
    temp_power: /^TEMPORARY POWER/,
    grounding: /^GROUNDING/,
  };
  for (const [id, pick, section] of hourRules) {
    const c = cfg.get(id);
    const def = RULE_BY_ID[id];
    const warnings: string[] = [];
    if (overlap[id] && hasSection(overlap[id] as RegExp))
      warnings.push(
        `Detailed ${def.label.toLowerCase()} lines already exist — replace the allowance (record why) or exclude the detailed lines to avoid double charging.`,
      );
    if (id === "renovation" && on(id) && !c?.reason)
      warnings.push("Renovation factor enabled without recorded evidence.");
    for (const b of buildings) {
      const bl = base(b, pick);
      let add: number | null = null;
      let note =
        c?.state === "replaced"
          ? `replaced: ${c.reason ?? "no reason"}`
          : "disabled";
      if (on(id)) {
        if (id === "misc_demo" && bl === 0)
          note = "no demolition hours — not applied";
        else if (c?.pct === null || c?.pct === undefined)
          note = "percentage not set";
        else {
          const pctH = bl * c.pct;
          add = r4(c.minHours ? Math.max(pctH, c.minHours) : pctH);
          note = `max(${+(c.pct * 100).toFixed(4)}% × ${bl} h${c.minHours ? `, ${c.minHours} h` : ""}) = ${add} h`;
          if (add > 0)
            generated.push({
              id: `adj:${id}:${b}`,
              generated: {
                kind: "adjustment",
                rule: id,
                profile: ADJUSTMENT_PROFILE,
              },
              building: b,
              scope: "BASE",
              section,
              dwg: "",
              detail: `Allowance — ${note}`,
              csi: "",
              description: `${def.label} allowance (assumed, not measured)`,
              qty: 1,
              unit: "LS",
              waste: 0,
              materialRate: 0,
              hoursPerUnit: add,
              responsibility: "included",
              status: "allowance",
              source: `rule ${id} · ${ADJUSTMENT_PROFILE} · ${def.source}${c.reason ? ` · ${c.reason}` : ""}`,
            });
        }
      }
      report.push({
        id,
        label: def.label,
        state: c?.state ?? "disabled",
        basis: def.basis,
        source: def.source,
        building: b,
        baseline: bl,
        addedHours: add,
        addedCost: null,
        note,
        warnings,
      });
    }
  }

  // 3. cost adjustments (priced portion bases)
  const costAdjustments: AdjustmentOutput["costAdjustments"] = [];
  const allHours = [...lines, ...kept, ...generated]
    .filter((l) => l.scope === "BASE" && l.responsibility === "included")
    .reduce((a, l) => a + (lineHours(l) ?? 0), 0);
  const laborCost = wage === null ? null : allHours * wage;
  const material = lines
    .filter((l) => l.scope === "BASE" && l.responsibility === "included")
    .reduce(
      (a, l) =>
        a +
        (l.qty !== null && l.materialRate !== null
          ? l.qty * (1 + (l.waste ?? 0)) * l.materialRate
          : 0),
      0,
    );
  const wasteBase = lines
    .filter(
      (l) =>
        l.scope === "BASE" &&
        l.responsibility === "included" &&
        !l.awaitingQuote &&
        !(l.waste && l.waste > 0) &&
        !/^DEMOLITION/.test(l.section),
    )
    .reduce(
      (a, l) =>
        a +
        (l.qty !== null && l.materialRate !== null
          ? l.qty * l.materialRate
          : 0),
      0,
    );
  const cost = (
    id: RuleId,
    base: number | null,
    baseLabel: string,
    amount: (c: RuleConfig) => number | null,
  ) => {
    const c = cfg.get(id);
    const def = RULE_BY_ID[id];
    const warnings: string[] = [];
    let amt: number | null = null;
    let note = "disabled";
    if (on(id) && c) {
      amt = amount(c);
      note =
        amt === null
          ? `${baseLabel} unknown — blocks the complete total`
          : `${baseLabel} ${base === null ? "" : `$${r4(base)}`} → $${r4(amt)}`;
      costAdjustments.push({
        key: id,
        label: def.label,
        amount: amt === null ? null : r4(amt),
      });
    }
    if (id === "waste" && on(id) && lines.some((l) => l.waste && l.waste > 0))
      warnings.push(
        "Lines with their own waste % are excluded from the aggregate waste base.",
      );
    report.push({
      id,
      label: def.label,
      state: c?.state ?? "disabled",
      basis: def.basis,
      source: def.source,
      building: null,
      baseline: base,
      addedHours: null,
      addedCost: amt,
      note,
      warnings,
    });
  };
  cost("tools", laborCost, "labor cost", (c) =>
    laborCost === null || c.pct === null ? null : laborCost * c.pct,
  );
  cost("waste", wasteBase, "installation material", (c) =>
    c.pct === null ? null : wasteBase * c.pct,
  );
  cost(
    "escalation",
    laborCost === null ? null : material + laborCost,
    "material + labor",
    (c) =>
      laborCost === null || c.pct === null
        ? null
        : (material + laborCost) * c.pct,
  );
  {
    const c = cfg.get("lift");
    const high = lines.some((l) =>
      /\b(1[5-9]|[2-9]\d)\s*('|FT|FEET)\s*(AFF|A\.F\.F\.|ABOVE)/i.test(
        `${l.detail} ${l.description}`,
      ),
    );
    cost("lift", null, "months × $/month", (x) =>
      x.months === null ||
      x.months === undefined ||
      x.monthly === null ||
      x.monthly === undefined
        ? null
        : x.months * x.monthly,
    );
    if (high && !(on("lift") && (c?.months ?? 0) > 0))
      report[report.length - 1].warnings.push(
        "Work above 14 ft is shown in the drawings but no lift/access plan is set.",
      );
  }
  const cc = cfg.get("contingency");
  report.push({
    id: "contingency",
    label: RULE_BY_ID.contingency.label,
    state: cc?.state ?? "disabled",
    basis: RULE_BY_ID.contingency.basis,
    source: SRC,
    building: null,
    baseline: null,
    addedHours: null,
    addedCost: null,
    note: on("contingency")
      ? `${+((cc?.pct ?? 0) * 100).toFixed(4)}% (amount in the policy trace)`
      : "disabled",
    warnings: [],
  });
  return {
    lines: [...lines, ...kept, ...generated],
    costAdjustments,
    contingencyRate: on("contingency") ? (cc?.pct ?? null) : null,
    report,
  };
}

/** Server validation of rule overrides. */
export function validateRules(v: unknown): RuleConfig[] {
  const arr = Array.isArray(v) ? v : [];
  const byId = new Map<string, Partial<RuleConfig>>(
    arr
      .filter((x) => x && typeof x === "object")
      .map((x) => [String((x as RuleConfig).id), x]),
  );
  for (const k of byId.keys())
    if (!(k in RULE_BY_ID)) throw new Error(`Unknown adjustment rule "${k}".`);
  const n = (
    x: unknown,
    d: number | null | undefined,
    label: string,
    max: number,
  ) => {
    if (x === null) return null;
    if (x === undefined) return d ?? null;
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > max)
      throw new Error(`${label} must be between 0 and ${max}.`);
    return x;
  };
  return RULES.map((def) => {
    const x = byId.get(def.id) ?? {};
    const state: RuleState =
      x.state === "enabled" || x.state === "replaced" ? x.state : "disabled";
    if (
      state === "replaced" &&
      !(typeof x.reason === "string" && x.reason.trim())
    )
      throw new Error(`${def.label}: give a reason for the replacement.`);
    return {
      id: def.id,
      state,
      pct: n(x.pct, def.defaults.pct, `${def.label} %`, 1),
      minHours: n(
        x.minHours,
        def.defaults.minHours,
        `${def.label} minimum hours`,
        10_000,
      ),
      maxQty: n(x.maxQty, def.defaults.maxQty, "Max quantity", 1000),
      months: n(x.months, def.defaults.months, "Lift months", 120),
      monthly: n(x.monthly, def.defaults.monthly, "Lift $/month", 1_000_000),
      reason: typeof x.reason === "string" ? x.reason.slice(0, 500) : null,
      by: typeof x.by === "string" ? x.by : null,
      at: typeof x.at === "string" ? x.at : null,
    };
  });
}
