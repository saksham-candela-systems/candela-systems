/**
 * The project's estimating configuration, stored inside the takeoff's
 * versioned settings JSON (`settings.estimating`). `policy: null` = the
 * estimate was saved before pricing policies existed and keeps its old
 * recap semantics until an estimator explicitly selects a policy.
 */
import {
  type AssemblyConfig,
  defaultAssemblies,
  validateAssemblies,
} from "./assemblies";
import { defaultRules, type RuleConfig, validateRules } from "./adjustments";
import { type PricingPolicy, validatePolicy } from "./policy";

export const ESTIMATING_CONFIG_VERSION = 1;

export type EstimatingConfig = {
  version: typeof ESTIMATING_CONFIG_VERSION;
  policy: PricingPolicy | null;
  rules: RuleConfig[];
  assemblies: AssemblyConfig;
};

export function defaultEstimating(): EstimatingConfig {
  return {
    version: ESTIMATING_CONFIG_VERSION,
    policy: null,
    rules: defaultRules(),
    assemblies: defaultAssemblies(),
  };
}

/** Reads any stored shape; invalid parts fall back to safe defaults. */
export function adaptEstimating(raw: unknown): EstimatingConfig {
  const d = defaultEstimating();
  if (!raw || typeof raw !== "object") return d;
  const x = raw as Partial<EstimatingConfig>;
  const safe = <T>(f: () => T, fb: T) => {
    try {
      return f();
    } catch {
      return fb;
    }
  };
  return {
    version: ESTIMATING_CONFIG_VERSION,
    policy: x.policy ? safe(() => validatePolicy(x.policy), null) : null,
    rules: safe(() => validateRules(x.rules), d.rules),
    assemblies: safe(() => validateAssemblies(x.assemblies), d.assemblies),
  };
}

/** Strict server validation of a save (errors are shown, never swallowed). */
export function validateEstimating(raw: unknown): EstimatingConfig {
  if (!raw || typeof raw !== "object") throw new Error("Nothing to save.");
  const x = raw as Partial<EstimatingConfig>;
  return {
    version: ESTIMATING_CONFIG_VERSION,
    policy: x.policy ? validatePolicy(x.policy) : null,
    rules: validateRules(x.rules),
    assemblies: validateAssemblies(x.assemblies),
  };
}

/** Flattened leaf values, for field-level change history. */
export function flattenConfig(
  c: EstimatingConfig,
  prefix = "",
  out: Record<string, string | number | boolean | null> = {},
): Record<string, string | number | boolean | null> {
  const walk = (v: unknown, p: string) => {
    if (v === null || typeof v !== "object") {
      out[p] = (v ?? null) as string | number | boolean | null;
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        const id =
          x && typeof x === "object" && "id" in x
            ? String((x as { id: unknown }).id)
            : String(i);
        walk(x, `${p}[${id}]`);
      });
      if (!v.length) out[p] = "[]";
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
  };
  walk(c, prefix);
  return out;
}
