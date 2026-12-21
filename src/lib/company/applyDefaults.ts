/**
 * Diff / apply company defaults onto a project's EstimatingConfig (pure).
 * Only "project" settings from settingsMap are applicable. Applying never
 * confirms the wage or decides the bond, and never enables a disabled rule.
 */
import type { RuleConfig } from "@/lib/estimating/adjustments";
import type { EstimatingConfig } from "@/lib/estimating/config";
import { type Base, policyFromPreset } from "@/lib/estimating/policy";
import {
  type CompanyDefaultValues,
  SETTINGS_MAP,
  type SettingValue,
} from "./settingsMap";

export type DefaultsDiffRow = {
  path: string;
  label: string;
  company: SettingValue;
  project: SettingValue;
  differs: boolean;
  requiresConfirmation: boolean;
};

type RuleField = "pct" | "minHours" | "maxQty" | "months" | "monthly";

function read(c: EstimatingConfig, path: string): SettingValue {
  const [root, a, b] = path.split(".");
  if (root === "policy") {
    const p = c.policy;
    if (!p) return null;
    if (a === "wage") return p.wage.value;
    if (a === "bond") return p.bond.rate;
    const rate = p[a as "overhead" | "gl" | "profit" | "pm"];
    if (!rate) return null;
    return b === "base" ? rate.base : rate.rate;
  }
  if (root === "rules") {
    const r = c.rules.find((x) => x.id === a);
    return (r?.[b as RuleField] as number | null | undefined) ?? null;
  }
  return null;
}

export function diffDefaults(
  config: EstimatingConfig,
  company: CompanyDefaultValues,
): DefaultsDiffRow[] {
  return SETTINGS_MAP.filter(
    (d) => d.target === "project" && d.path in company,
  ).map((d) => {
    const project = read(config, d.path);
    return {
      path: d.path,
      label: d.label,
      company: company[d.path],
      project,
      differs: project !== company[d.path],
      requiresConfirmation: !!d.requiresConfirmation,
    };
  });
}

export function applyDefaults(
  config: EstimatingConfig,
  company: CompanyDefaultValues,
  selected: string[],
): { config: EstimatingConfig; applied: string[] } {
  const next = structuredClone(config);
  const applied: string[] = [];
  for (const path of selected) {
    const def = SETTINGS_MAP.find((d) => d.path === path);
    if (!def || def.target !== "project")
      throw new Error(`${path} cannot be applied to a project.`);
    if (!(path in company)) throw new Error(`${path} has no company value.`);
    const v = company[path];
    const [root, a, b] = path.split(".");
    if (root === "policy") {
      if (!next.policy) next.policy = policyFromPreset("candela");
      const p = next.policy;
      if (a === "wage") {
        p.wage = {
          value: v as number | null,
          raw: null,
          confirmed: false,
          source: "company default — confirm this job's prevailing wage",
          confirmedBy: null,
          confirmedAt: null,
        };
      } else if (a === "bond") {
        // A changed rate needs a fresh project decision on whether it applies.
        p.bond =
          p.bond.rate === v
            ? p.bond
            : {
                rate: v as number | null,
                required: null,
                decidedBy: null,
                decidedAt: null,
              };
      } else {
        const k = a as "overhead" | "gl" | "profit" | "pm";
        if (b === "base") p[k] = { ...p[k], base: v as Base };
        else p[k] = { ...p[k], rate: v as number | null, raw: null };
      }
      p.presetId = "custom";
    } else if (root === "rules") {
      const r = next.rules.find((x) => x.id === a) as RuleConfig | undefined;
      if (!r) throw new Error(`Rule ${a} not found.`);
      (r as Record<RuleField, unknown>)[b as RuleField] = v;
    }
    applied.push(path);
  }
  return { config: next, applied };
}
