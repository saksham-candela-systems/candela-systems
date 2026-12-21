/**
 * THE single mapping from the historical defaults.json keys to the app's
 * typed estimating settings. Used by the defaults import, the company
 * defaults editor, the project diff/apply and the knowledge-card effective
 * values — there is no second calculator.
 *
 * Values are stored once in typed units: percentages as FRACTIONS (28.48% →
 * 0.2848), money in dollars, hours/feet/counts as numbers.
 *
 * target "project" = a field of the project's EstimatingConfig
 * (settings.estimating) that applyCompanyDefaults may write to a draft;
 * target "reference" = a code constant / profile value shown and versioned
 * for review, never applied per project.
 */
import { PRESETS } from "@/lib/estimating/policy";
import { RULE_BY_ID, type RuleId } from "@/lib/estimating/adjustments";
import { ASSEMBLIES, type AssemblyId } from "@/lib/estimating/assemblies";
import {
  DEFAULT_SMALL_FA,
  EMERGENCY_BATTERY_ADDER,
  LUMEN_LIGHTING_BUDGETS,
  type LightingClass,
} from "@/lib/vendor/budgets";

export type SettingUnit =
  | "percent"
  | "money"
  | "money_month"
  | "hours"
  | "count"
  | "months"
  | "feet"
  | "wires"
  | "basis"
  | "boolean";

export type SettingValue = number | string | boolean | null;

export type SettingDef = {
  legacyKey: string;
  path: string;
  group: "policy" | "adjustments" | "wiring" | "lighting";
  label: string;
  unit: SettingUnit;
  target: "project" | "reference";
  requiresConfirmation?: boolean;
  /** Current value in this app's code (preset / rule default / constant). */
  codeValue: () => SettingValue;
};

const candela = PRESETS.candela.policy;
const rule = (id: RuleId) => RULE_BY_ID[id].defaults;
const asm = (id: AssemblyId) => ASSEMBLIES.find((a) => a.id === id);
const route = (id: AssemblyId) => asm(id)?.route ?? null;
const wiresOf = (id: AssemblyId, cid: string) => {
  const a = asm(id);
  const c = a?.constituents.find((x) => x.id === cid);
  return a && c ? c.perPoint / a.route : null;
};

const P = (
  legacyKey: string,
  path: string,
  label: string,
  unit: SettingUnit,
  codeValue: () => SettingValue,
  extra: Partial<SettingDef> = {},
): SettingDef => ({
  legacyKey,
  path,
  group: "policy",
  label,
  unit,
  target: "project",
  codeValue,
  ...extra,
});
const A = (
  legacyKey: string,
  path: string,
  label: string,
  unit: SettingUnit,
  codeValue: () => SettingValue,
  target: "project" | "reference" = "project",
): SettingDef => ({
  legacyKey,
  path,
  group: "adjustments",
  label,
  unit,
  target,
  codeValue,
});
const W = (
  legacyKey: string,
  path: string,
  label: string,
  unit: SettingUnit,
  codeValue: () => SettingValue,
): SettingDef => ({
  legacyKey,
  path,
  group: "wiring",
  label,
  unit,
  target: "reference",
  codeValue,
});

const LIGHTING_KEYS: [string, LightingClass | "battery", string][] = [
  ["downlight", "downlight", "Downlight"],
  ["troffer_flat_panel", "troffer", "Troffer / flat panel"],
  ["linear_suspended", "suspended_linear", "Suspended linear"],
  ["linear_recessed", "recessed_linear", "Recessed linear"],
  ["linear_surface_strip", "surface_strip", "Surface strip"],
  ["wall_sconce", "wall_sconce", "Wall sconce"],
  ["high_bay", "high_bay", "High bay"],
  ["exit_sign", "exit", "Exit sign"],
  ["emergency_unit", "emergency_unit", "Emergency unit"],
  ["exterior_wall", "exterior_wall", "Exterior wall"],
  ["site_pole", "site_pole", "Site pole"],
  ["track", "track", "Track"],
  ["linear_per_ft", "continuous_linear", "Continuous linear (per FT)"],
  ["step_aisle_per_ft", "step_aisle", "Step / aisle (per FT)"],
  ["vaportight", "vaportight", "Vaportight"],
  ["decorative", "decorative", "Decorative"],
  ["theatrical", "theatrical", "Theatrical"],
  ["other", "other", "Other"],
  ["emergency_battery_adder", "battery", "Emergency battery adder"],
];

export const SETTINGS_MAP: SettingDef[] = [
  P(
    "labor_rate",
    "policy.wage.value",
    "Labor rate (prevailing wage)",
    "money",
    () => candela.wage.value,
    { requiresConfirmation: true },
  ),
  P(
    "overhead_pct_of_labor",
    "policy.overhead.rate",
    "Overhead (% of labor)",
    "percent",
    () => candela.overhead.rate,
  ),
  P(
    "gl_wc_pct_of_labor",
    "policy.gl.rate",
    "GL & WC (% of labor)",
    "percent",
    () => candela.gl.rate,
  ),
  P(
    "profit_pct",
    "policy.profit.rate",
    "Profit (% of labor + material)",
    "percent",
    () => candela.profit.rate,
  ),
  P("pm_pct", "policy.pm.rate", "PM fee", "percent", () => candela.pm.rate),
  P(
    "pm_basis",
    "policy.pm.base",
    "PM fee basis",
    "basis",
    () => candela.pm.base,
  ),
  P(
    "bond_pct",
    "policy.bond.rate",
    "Bond (when the bid requires one)",
    "percent",
    () => candela.bond.rate,
    { requiresConfirmation: true },
  ),
  A(
    "renovation_labor_factor_pct",
    "rules.renovation.pct",
    "Renovation productivity",
    "percent",
    () => rule("renovation").pct,
  ),
  A(
    "renovation_factor_auto",
    "reference.renovation_factor_auto",
    "Renovation factor applied automatically",
    "boolean",
    () => false,
    "reference",
  ),
  A(
    "small_tools_consumables_pct_of_labor",
    "rules.tools.pct",
    "Small tools / consumables (% of labor)",
    "percent",
    () => rule("tools").pct,
  ),
  A(
    "material_waste_pct",
    "rules.waste.pct",
    "Material waste",
    "percent",
    () => rule("waste").pct,
  ),
  A(
    "contingency_pct",
    "rules.contingency.pct",
    "Contingency",
    "percent",
    () => rule("contingency").pct,
  ),
  A(
    "material_escalation_pct",
    "rules.escalation.pct",
    "Material escalation",
    "percent",
    () => rule("escalation").pct,
  ),
  A(
    "lift_rental_months",
    "rules.lift.months",
    "Lift rental months",
    "months",
    () => rule("lift").months ?? null,
  ),
  A(
    "lift_rental_per_month",
    "rules.lift.monthly",
    "Lift rental per month",
    "money_month",
    () => rule("lift").monthly ?? null,
  ),
  A(
    "supervision_pct_of_hours",
    "rules.supervision.pct",
    "Nonworking supervision (% of hours)",
    "percent",
    () => rule("supervision").pct,
  ),
  A(
    "small_qty_min_hours",
    "rules.small_qty_min.minHours",
    "Small quantity minimum hours per item",
    "hours",
    () => rule("small_qty_min").minHours,
  ),
  A(
    "small_qty_max",
    "rules.small_qty_min.maxQty",
    "Small quantity: max qty",
    "count",
    () => rule("small_qty_min").maxQty ?? null,
  ),
  A(
    "temp_power_pct_of_hours",
    "rules.temp_power.pct",
    "Temporary power (% of hours)",
    "percent",
    () => rule("temp_power").pct,
  ),
  A(
    "temp_power_min_hours",
    "rules.temp_power.minHours",
    "Temporary power minimum hours",
    "hours",
    () => rule("temp_power").minHours,
  ),
  A(
    "fa_inhouse_max_devices",
    "reference.vendor.smallFa.maxDevices",
    "Small fire alarm: max devices priced in-house",
    "count",
    () => DEFAULT_SMALL_FA.maxDevices,
    "reference",
  ),
  W(
    "lighting_lf_per_point",
    "reference.assemblies.lighting_branch.route",
    "Lighting LF per point",
    "feet",
    () => route("lighting_branch"),
  ),
  W(
    "lighting_wires",
    "reference.assemblies.lighting_branch.wires",
    "Lighting wires",
    "wires",
    () => wiresOf("lighting_branch", "conductor"),
  ),
  W(
    "device_lf_per_point",
    "reference.assemblies.receptacle_branch.route",
    "Device LF per point",
    "feet",
    () => route("receptacle_branch"),
  ),
  W(
    "device_wires",
    "reference.assemblies.receptacle_branch.wires",
    "Device wires",
    "wires",
    () => wiresOf("receptacle_branch", "conductor"),
  ),
  W(
    "equipment_lf_per_connection",
    "reference.assemblies.equipment_connection.route",
    "Equipment LF per connection",
    "feet",
    () => route("equipment_connection"),
  ),
  W(
    "equipment_wires",
    "reference.assemblies.equipment_connection.wires",
    "Equipment wires",
    "wires",
    () => wiresOf("equipment_connection", "conductor"),
  ),
  W(
    "fa_lf_per_device",
    "reference.assemblies.fire_alarm.route",
    "Fire alarm LF per device",
    "feet",
    () => route("fire_alarm"),
  ),
  W(
    "data_cables_per_outlet",
    "reference.assemblies.data.cables",
    "Data cables per outlet",
    "count",
    () => wiresOf("data", "cable"),
  ),
  W(
    "data_lf_per_cable",
    "reference.assemblies.data.route",
    "Data LF per cable",
    "feet",
    () => route("data"),
  ),
  W(
    "security_lf_per_device",
    "reference.assemblies.security.route",
    "Security LF per device",
    "feet",
    () => route("security"),
  ),
  W(
    "av_lf_per_device",
    "reference.assemblies.av.route",
    "AV LF per device",
    "feet",
    () => route("av"),
  ),
  W(
    "theatrical_lf_per_device",
    "reference.assemblies.theatrical.route",
    "Theatrical LF per device",
    "feet",
    () => route("theatrical"),
  ),
  W(
    "default_feeder_length_ft",
    "reference.assemblies.feederPlaceholderFt",
    "Feeder placeholder length",
    "feet",
    () => 75,
  ),
  ...LIGHTING_KEYS.map(
    ([k, cls, label]): SettingDef => ({
      legacyKey: k,
      path: `reference.lightingBudget.${cls}`,
      group: "lighting",
      label: `Lighting budget — ${label}`,
      unit: "money",
      target: "reference",
      codeValue: () =>
        cls === "battery"
          ? EMERGENCY_BATTERY_ADDER
          : LUMEN_LIGHTING_BUDGETS[cls].rate,
    }),
  ),
];

export const SETTING_BY_PATH = new Map(SETTINGS_MAP.map((d) => [d.path, d]));
export const SETTING_BY_LEGACY = new Map(
  SETTINGS_MAP.map((d) => [d.legacyKey, d]),
);

export type CompanyDefaultValues = Record<string, SettingValue>;

const fraction = (pct: number) => Number((pct / 100).toFixed(10));

function convert(def: SettingDef, v: unknown): SettingValue {
  if (def.unit === "percent") {
    if (typeof v !== "number")
      throw new Error(`${def.legacyKey}: not a number`);
    return fraction(v);
  }
  if (def.unit === "basis") {
    if (v === "labor") return "labor";
    if (v === "total") return "direct";
    throw new Error(`${def.legacyKey}: unknown basis ${String(v)}`);
  }
  if (def.unit === "boolean") return v === true;
  if (typeof v !== "number") throw new Error(`${def.legacyKey}: not a number`);
  return v;
}

/** defaults.json → typed company default values (default preset only). */
export function valuesFromLegacyDefaults(raw: string): {
  values: CompanyDefaultValues;
  unmapped: string[];
} {
  const j = JSON.parse(raw) as {
    default_preset: string;
    presets: Record<string, Record<string, unknown>>;
    adjustments: Record<string, unknown>;
    wiring_allowances: Record<string, unknown>;
    lighting_budget_per_fixture: Record<string, unknown>;
  };
  const preset = j.presets[j.default_preset];
  if (!preset) throw new Error("defaults.json: default preset missing");
  const values: CompanyDefaultValues = {};
  const unmapped: string[] = [];
  const groups = [
    preset,
    j.adjustments,
    j.wiring_allowances,
    j.lighting_budget_per_fixture,
  ];
  for (const g of groups)
    for (const [k, v] of Object.entries(g)) {
      if (k.startsWith("_") || k === "label") continue;
      const def = SETTING_BY_LEGACY.get(k);
      if (!def) {
        unmapped.push(k);
        continue;
      }
      values[def.path] = convert(def, v);
    }
  return { values, unmapped };
}

/** Validates a client-edited value set against the map (typed units). */
export function validateDefaultValues(v: unknown): CompanyDefaultValues {
  if (!v || typeof v !== "object") throw new Error("No values.");
  const out: CompanyDefaultValues = {};
  for (const [path, x] of Object.entries(v as Record<string, unknown>)) {
    const def = SETTING_BY_PATH.get(path);
    if (!def) throw new Error(`Unknown setting ${path}.`);
    if (x === null) {
      out[path] = null;
      continue;
    }
    if (def.unit === "basis") {
      if (x !== "labor" && x !== "direct")
        throw new Error(`${def.label}: basis must be labor or direct.`);
      out[path] = x;
    } else if (def.unit === "boolean") {
      if (typeof x !== "boolean") throw new Error(`${def.label}: yes/no.`);
      out[path] = x;
    } else {
      if (typeof x !== "number" || !Number.isFinite(x) || x < 0)
        throw new Error(`${def.label} must be a non-negative number.`);
      if (def.unit === "percent" && x > 1)
        throw new Error(`${def.label} must be at most 100%.`);
      out[path] = Number(x.toFixed(10));
    }
  }
  return out;
}

export function formatSetting(def: SettingDef, v: SettingValue): string {
  if (v === null || v === undefined) return "not set";
  switch (def.unit) {
    case "percent":
      return `${+(Number(v) * 100).toFixed(4)}%`;
    case "money":
      return `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    case "money_month":
      return `$${Number(v).toLocaleString("en-US")}/month`;
    case "hours":
      return `${v} h`;
    case "feet":
      return `${v} FT`;
    case "months":
      return `${v} months`;
    case "basis":
      return v === "labor" ? "labor only" : "whole job (direct cost)";
    case "boolean":
      return v ? "yes" : "no";
    default:
      return String(v);
  }
}

/** Effective values for the legacy keys a knowledge record names. */
export function effectiveFor(
  legacyKeys: string[],
  company: CompanyDefaultValues | null,
): {
  legacyKey: string;
  label: string;
  company: string | null;
  code: string;
  requiresConfirmation: boolean;
}[] {
  return legacyKeys.flatMap((k) => {
    const def = SETTING_BY_LEGACY.get(k);
    if (!def) return [];
    return [
      {
        legacyKey: k,
        label: def.label,
        company:
          company && def.path in company
            ? formatSetting(def, company[def.path])
            : null,
        code: formatSetting(def, def.codeValue()),
        requiresConfirmation: !!def.requiresConfirmation,
      },
    ];
  });
}
