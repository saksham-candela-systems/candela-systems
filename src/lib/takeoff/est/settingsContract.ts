/**
 * One versioned settings contract for lighting/bid takeoffs: what the UI
 * saves, what the server validates, what the displayed estimate and the
 * export read. Percentages are FRACTIONS (25% = 0.25), converted from the
 * UI's whole percent exactly once, in `percentFromInput`. null = not set,
 * and is never read as zero; 0 is a real value.
 *
 * Every value carries its provenance. A stored app default is a PROPOSAL,
 * never "estimator confirmed"; settings saved before provenance existed
 * read as "legacy_unknown" and say so.
 */
import {
  DEFAULT_LIGHTING_SETTINGS,
  type LightingSettings,
} from "../lighting/types";

export const SETTINGS_VERSION = 2 as const;

export type SettingSource =
  | "proposed_default"
  | "imported_historical"
  | "document"
  | "estimator_confirmed"
  | "legacy_unknown";

export type SettingValue = {
  value: number | null;
  source: SettingSource;
  actor?: string | null;
  at?: string | null;
  note?: string | null;
};

/** Profit on direct cost, or on direct cost + overhead. Never swapped silently. */
export type ProfitPolicy = "direct" | "direct_plus_overhead";

export const SETTING_KEYS = [
  "laborRate",
  "overhead",
  "profit",
  "bond",
  "glWorkersComp",
  "pmFees",
  "materialTax",
  "laborTax",
  "allowance",
  "mobilization",
  "subcontracts",
  "bidSecurity",
  "supervisionPct",
  "manLoad",
  "prevailingWage",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export const PERCENT_KEYS: ReadonlySet<SettingKey> = new Set([
  "overhead",
  "profit",
  "bond",
  "glWorkersComp",
  "pmFees",
  "materialTax",
  "laborTax",
  "supervisionPct",
]);

export const SETTING_LABEL: Record<SettingKey, string> = {
  laborRate: "Labor rate ($/hour)",
  overhead: "Overhead",
  profit: "Profit",
  bond: "Bond",
  glWorkersComp: "GL & workers' comp",
  pmFees: "PM fees",
  materialTax: "Material tax",
  laborTax: "Labor tax",
  allowance: "Allowance ($)",
  mobilization: "Mobilization ($)",
  subcontracts: "Subcontracts ($)",
  bidSecurity: "Bid security ($)",
  supervisionPct: "Supervision",
  manLoad: "Man load",
  prevailingWage: "Prevailing wage ($/hour)",
};

export type SettingConflict = {
  key: string;
  values: { from: string; value: number | null }[];
  resolved: boolean;
  note: string;
};

export type TakeoffSettings = {
  version: typeof SETTINGS_VERSION;
  includeNewFixtures: boolean;
  profitBase: {
    value: ProfitPolicy;
    source: SettingSource;
    note?: string | null;
  };
  values: Record<SettingKey, SettingValue>;
  /** Per-building area etc.: `area_AMS`. */
  extra: Record<string, SettingValue>;
  /** Lighting unit rates (material $/unit, labor HOURS/unit). */
  rates: LightingSettings["rates"];
  ratesSource: SettingSource;
  conflicts: SettingConflict[];
  /**
   * Estimating policy / adjustments / assemblies (`EstimatingConfig`),
   * carried through verbatim; read via `adaptEstimating`. Absent on
   * estimates saved before pricing policies existed.
   */
  estimating?: import("../../estimating/config").EstimatingConfig;
};

const D = DEFAULT_LIGHTING_SETTINGS;
const DEFAULT_NUMBERS: Partial<Record<SettingKey, number>> = {
  laborRate: D.laborRatePerHour,
  overhead: D.overheadPct,
  profit: D.profitPct,
  bond: D.bondingPct,
  glWorkersComp: D.glWorkersCompPct,
  pmFees: D.pmFeesPct,
};

/** Fresh takeoff: app defaults stored as PROPOSALS, not confirmed values. */
export function defaultTakeoffSettings(): TakeoffSettings {
  const values = {} as Record<SettingKey, SettingValue>;
  for (const k of SETTING_KEYS) {
    const v = DEFAULT_NUMBERS[k];
    values[k] =
      v === undefined
        ? { value: null, source: "proposed_default" }
        : { value: v, source: "proposed_default" };
  }
  return {
    version: SETTINGS_VERSION,
    includeNewFixtures: D.includeNewFixtures,
    profitBase: { value: "direct_plus_overhead", source: "proposed_default" },
    values,
    extra: {},
    rates: structuredClone(D.rates),
    ratesSource: "proposed_default",
    conflicts: [],
  };
}

const LEGACY_FLAT: Partial<Record<SettingKey, keyof LightingSettings>> = {
  laborRate: "laborRatePerHour",
  overhead: "overheadPct",
  profit: "profitPct",
  bond: "bondingPct",
  glWorkersComp: "glWorkersCompPct",
  pmFees: "pmFeesPct",
};

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** Legacy `estimate.*` percents may be whole numbers (25) or fractions (0.25). */
function legacyPercent(v: number): { value: number; note: string | null } {
  return v > 1.5
    ? { value: v / 100, note: `converted from whole percent ${v}` }
    : { value: v, note: null };
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/**
 * Reads any stored settings JSON. Version 2 passes through validation.
 * Older shapes are adapted explicitly: flat UI fields and the separate
 * `estimate` object are both read; when both carry a different value the
 * key is left null and listed as an unresolved conflict.
 */
export function adaptSettings(raw: unknown): TakeoffSettings {
  const base = defaultTakeoffSettings();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  if (r.version === SETTINGS_VERSION) {
    const v2 = normalizeV2(r, base);
    if (r.estimating !== undefined)
      v2.estimating = r.estimating as TakeoffSettings["estimating"];
    return v2;
  }

  const est = (
    r.estimate && typeof r.estimate === "object" ? r.estimate : {}
  ) as Record<string, unknown>;
  const out = base;
  out.conflicts = [];
  for (const k of SETTING_KEYS) {
    const flatKey = LEGACY_FLAT[k];
    const flat = flatKey ? num(r[flatKey]) : null;
    const legacyEst = num(est[k]);
    const estV =
      legacyEst === null
        ? null
        : PERCENT_KEYS.has(k)
          ? legacyPercent(legacyEst)
          : { value: legacyEst, note: null };
    const def = DEFAULT_NUMBERS[k];
    if (flat !== null && estV !== null && !same(flat, estV.value)) {
      out.values[k] = {
        value: null,
        source: "legacy_unknown",
        note: "conflicting saved values — choose one",
      };
      out.conflicts.push({
        key: k,
        values: [
          { from: "settings form", value: flat },
          { from: "older estimate settings", value: estV.value },
        ],
        resolved: false,
        note: `${SETTING_LABEL[k]}: the settings form saved ${fmt(k, flat)} but older estimate settings hold ${fmt(k, estV.value)}. Neither was used — confirm the right value.`,
      });
      continue;
    }
    const v = flat ?? estV?.value ?? null;
    if (v === null) {
      out.values[k] = { value: null, source: "legacy_unknown" };
      continue;
    }
    const isDefault = def !== undefined && same(v, def) && flat !== null;
    out.values[k] = {
      value: v,
      source: isDefault ? "proposed_default" : "legacy_unknown",
      note: isDefault
        ? "equals the app default stored at creation — not confirmed"
        : ["saved before provenance was recorded — source unknown", estV?.note]
            .filter(Boolean)
            .join("; "),
    };
  }
  if (typeof r.includeNewFixtures === "boolean")
    out.includeNewFixtures = r.includeNewFixtures;
  if (r.profitBase === "total" || r.profitBase === "total_plus_overheads") {
    const v: ProfitPolicy =
      r.profitBase === "total" ? "direct" : "direct_plus_overhead";
    out.profitBase = {
      value: v,
      source: "legacy_unknown",
      note:
        v === "direct_plus_overhead"
          ? "saved as profit on total + overheads; earlier electrical exports applied profit on direct cost — confirm"
          : "saved as profit on total (direct cost)",
    };
    if (v === "direct_plus_overhead")
      out.conflicts.push({
        key: "profitBase",
        values: [],
        resolved: false,
        note: "Profit base: the saved setting is profit on direct cost + overhead, but exports before this version applied profit on direct cost. The saved setting is used; confirm it.",
      });
  }
  for (const [k, v] of Object.entries(est))
    if (k.startsWith("area_") && num(v) !== null)
      out.extra[k] = { value: num(v), source: "legacy_unknown" };
  if (r.rates && typeof r.rates === "object") {
    out.rates = mergeRates(r.rates as Record<string, unknown>);
    out.ratesSource = "legacy_unknown";
  }
  return out;
}

function fmt(k: SettingKey, v: number | null) {
  if (v === null) return "blank";
  return PERCENT_KEYS.has(k) ? `${+(v * 100).toFixed(4)}%` : String(v);
}

function mergeRates(r: Record<string, unknown>): LightingSettings["rates"] {
  const out = structuredClone(D.rates);
  for (const k of Object.keys(out) as (keyof typeof out)[]) {
    const x = r[k] as { material?: unknown; labor?: unknown } | undefined;
    if (!x) continue;
    const lab = num(x.labor);
    if (lab !== null) out[k].labor = lab;
    if (k !== "new") {
      const m = num(x.material);
      if (m !== null) (out[k] as { material: number }).material = m;
    }
  }
  return out;
}

const SOURCES: SettingSource[] = [
  "proposed_default",
  "imported_historical",
  "document",
  "estimator_confirmed",
  "legacy_unknown",
];

function normalizeV2(
  r: Record<string, unknown>,
  base: TakeoffSettings,
): TakeoffSettings {
  const vals = (r.values ?? {}) as Record<string, Partial<SettingValue>>;
  for (const k of SETTING_KEYS) {
    const v = vals[k];
    if (!v) continue;
    base.values[k] = {
      value: num(v.value),
      source: SOURCES.includes(v.source as SettingSource)
        ? (v.source as SettingSource)
        : "legacy_unknown",
      actor: typeof v.actor === "string" ? v.actor : null,
      at: typeof v.at === "string" ? v.at : null,
      note: typeof v.note === "string" ? v.note : null,
    };
  }
  const extra = (r.extra ?? {}) as Record<string, Partial<SettingValue>>;
  for (const [k, v] of Object.entries(extra))
    if (/^[a-z]+_[A-Z0-9-]+$/.test(k))
      base.extra[k] = {
        value: num(v?.value),
        source: SOURCES.includes(v?.source as SettingSource)
          ? (v?.source as SettingSource)
          : "legacy_unknown",
        actor: typeof v?.actor === "string" ? v.actor : null,
        at: typeof v?.at === "string" ? v.at : null,
      };
  const pb = r.profitBase as {
    value?: unknown;
    source?: unknown;
    note?: unknown;
  };
  if (pb && (pb.value === "direct" || pb.value === "direct_plus_overhead"))
    base.profitBase = {
      value: pb.value,
      source: SOURCES.includes(pb.source as SettingSource)
        ? (pb.source as SettingSource)
        : "legacy_unknown",
      note: typeof pb.note === "string" ? pb.note : null,
    };
  if (typeof r.includeNewFixtures === "boolean")
    base.includeNewFixtures = r.includeNewFixtures;
  if (r.rates && typeof r.rates === "object")
    base.rates = mergeRates(r.rates as Record<string, unknown>);
  if (SOURCES.includes(r.ratesSource as SettingSource))
    base.ratesSource = r.ratesSource as SettingSource;
  base.conflicts = Array.isArray(r.conflicts)
    ? (r.conflicts as SettingConflict[]).filter(
        (c) => c && typeof c.key === "string",
      )
    : [];
  return base;
}

/** UI whole percent → stored fraction. The ONLY place this conversion happens. */
export function percentFromInput(whole: number | null): number | null {
  return whole === null ? null : whole / 100;
}
export function percentToInput(fraction: number | null): number | null {
  return fraction === null ? null : +(fraction * 100).toFixed(6);
}

export type SettingsPatch = {
  includeNewFixtures?: boolean;
  profitBase?: ProfitPolicy;
  /** Values in STORED units (fractions for percent keys). */
  values?: Partial<Record<SettingKey, number | null>>;
  extra?: Record<string, number | null>;
  rates?: LightingSettings["rates"];
  /** Keys the estimator confirms as-is (no change in value). */
  confirm?: (SettingKey | "profitBase" | "rates")[];
  /** Conflicts the estimator resolved by saving a value. */
  resolveConflicts?: string[];
};

function checkValue(k: SettingKey | string, v: number | null): number | null {
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new Error(`${k} must be a number or blank.`);
  if (v < 0) throw new Error(`${k} cannot be negative.`);
  if (PERCENT_KEYS.has(k as SettingKey) && v > 5)
    throw new Error(
      `${SETTING_LABEL[k as SettingKey]} must be between 0% and 500%.`,
    );
  if (v > 10_000_000) throw new Error(`${k} is too large.`);
  return v;
}

/**
 * Server-side merge of an estimator's save. Changed or explicitly confirmed
 * values become `estimator_confirmed` with actor and time; untouched values
 * keep their provenance. Unknown keys are refused, never silently dropped.
 */
export function applySettingsPatch(
  current: TakeoffSettings,
  patch: SettingsPatch,
  actor: string | null,
  at: string = new Date().toISOString(),
): TakeoffSettings {
  const next = structuredClone(current);
  const confirm = new Set(patch.confirm ?? []);
  const confirmed = (
    _prev: SettingValue,
    value: number | null,
  ): SettingValue => ({
    value,
    source: "estimator_confirmed",
    actor,
    at,
    note: null,
  });
  for (const [k, v] of Object.entries(patch.values ?? {})) {
    if (!(SETTING_KEYS as readonly string[]).includes(k))
      throw new Error(`Unknown setting "${k}".`);
    const key = k as SettingKey;
    const value = checkValue(key, v ?? null);
    const prev = next.values[key];
    if (prev.value !== value || confirm.has(key))
      next.values[key] = confirmed(prev, value);
    if (prev.value !== value)
      next.conflicts = next.conflicts.filter((c) => c.key !== key);
  }
  for (const k of confirm)
    if ((SETTING_KEYS as readonly string[]).includes(k)) {
      const key = k as SettingKey;
      next.values[key] = confirmed(next.values[key], next.values[key].value);
    }
  for (const [k, v] of Object.entries(patch.extra ?? {})) {
    if (!/^area_[A-Z0-9-]{1,12}$/.test(k))
      throw new Error(`Unknown setting "${k}".`);
    next.extra[k] = {
      value: checkValue(k, v),
      source: "estimator_confirmed",
      actor,
      at,
    };
  }
  if (patch.profitBase !== undefined) {
    if (
      patch.profitBase !== "direct" &&
      patch.profitBase !== "direct_plus_overhead"
    )
      throw new Error("Unknown profit base.");
    if (
      patch.profitBase !== next.profitBase.value ||
      confirm.has("profitBase")
    ) {
      next.profitBase = {
        value: patch.profitBase,
        source: "estimator_confirmed",
        note: null,
      };
      next.conflicts = next.conflicts.filter((c) => c.key !== "profitBase");
    }
  } else if (confirm.has("profitBase")) {
    next.profitBase = {
      ...next.profitBase,
      source: "estimator_confirmed",
      note: null,
    };
    next.conflicts = next.conflicts.filter((c) => c.key !== "profitBase");
  }
  if (patch.includeNewFixtures !== undefined)
    next.includeNewFixtures = Boolean(patch.includeNewFixtures);
  if (patch.rates) {
    const merged = mergeRates(
      patch.rates as unknown as Record<string, unknown>,
    );
    for (const k of Object.keys(merged) as (keyof typeof merged)[]) {
      checkValue("Hours", merged[k].labor);
      if (k !== "new")
        checkValue("Rate", (merged[k] as { material: number }).material);
    }
    if (
      JSON.stringify(merged) !== JSON.stringify(next.rates) ||
      confirm.has("rates")
    )
      next.ratesSource = "estimator_confirmed";
    next.rates = merged;
  } else if (confirm.has("rates")) next.ratesSource = "estimator_confirmed";
  for (const k of patch.resolveConflicts ?? [])
    next.conflicts = next.conflicts.filter((c) => c.key !== k);
  return next;
}

export const SOURCE_TEXT: Record<SettingSource, string> = {
  proposed_default: "proposed app default — not confirmed",
  imported_historical: "imported historical value — confirm",
  document: "stated in the documents",
  estimator_confirmed: "estimator confirmed",
  legacy_unknown: "saved before sources were recorded — source unknown",
};

export function describeSource(v: {
  source: SettingSource;
  actor?: string | null;
  at?: string | null;
  note?: string | null;
}) {
  const who =
    v.source === "estimator_confirmed"
      ? ` (${v.actor ?? "unknown user"}${v.at ? `, ${v.at.slice(0, 10)}` : ""})`
      : "";
  return `${SOURCE_TEXT[v.source]}${who}${v.note ? ` — ${v.note}` : ""}`;
}

/**
 * Value for CALCULATION. Unconfirmed proposed defaults are not used in the
 * electrical estimate (shown as the proposal, value blank) so a default can
 * never pose as an estimator's number. Everything else is used as stored.
 */
export function calcInput(v: SettingValue): {
  value: number | null;
  source: string;
} {
  if (v.source === "proposed_default")
    return {
      value: null,
      source: `${describeSource(v)}${v.value !== null ? ` (proposed ${v.value})` : ""}; not used until confirmed`,
    };
  return { value: v.value, source: describeSource(v) };
}

/** Numbers for the legacy lighting-only workbook (pre-bid takeoffs). */
export function toLightingSettings(s: TakeoffSettings): LightingSettings {
  const pick = (k: SettingKey, d: number) => s.values[k].value ?? d;
  return {
    includeNewFixtures: s.includeNewFixtures,
    laborRatePerHour: pick("laborRate", D.laborRatePerHour),
    overheadPct: pick("overhead", D.overheadPct),
    profitPct: pick("profit", D.profitPct),
    profitBase:
      s.profitBase.value === "direct" ? "total" : "total_plus_overheads",
    glWorkersCompPct: pick("glWorkersComp", D.glWorkersCompPct),
    pmFeesPct: pick("pmFees", D.pmFeesPct),
    bondingPct: pick("bond", D.bondingPct),
    rates: s.rates,
  };
}
