/**
 * Provisional package budgets, special-order review and the historical
 * small fire-alarm rule (pure).
 *
 * The Lumen lighting profile is HISTORICAL and editable — never a current
 * supplier price. It applies only after a project explicitly activates it,
 * and a budget never clears the missing-quote blocker.
 */
export const LUMEN_LIGHTING_PROFILE_ID = "lumen-lighting-supply-historical@1";

export type LightingClass =
  | "downlight"
  | "troffer"
  | "suspended_linear"
  | "recessed_linear"
  | "surface_strip"
  | "wall_sconce"
  | "high_bay"
  | "exit"
  | "emergency_unit"
  | "exterior_wall"
  | "site_pole"
  | "track"
  | "continuous_linear"
  | "step_aisle"
  | "vaportight"
  | "decorative"
  | "theatrical"
  | "other";

export const LUMEN_LIGHTING_BUDGETS: Record<
  LightingClass,
  { rate: number; unit: "EA" | "FT"; label: string }
> = {
  downlight: { rate: 380, unit: "EA", label: "Downlight" },
  troffer: { rate: 320, unit: "EA", label: "Troffer / flat panel" },
  suspended_linear: { rate: 650, unit: "EA", label: "Suspended linear" },
  recessed_linear: { rate: 420, unit: "EA", label: "Recessed linear" },
  surface_strip: { rate: 220, unit: "EA", label: "Surface strip" },
  wall_sconce: { rate: 450, unit: "EA", label: "Wall sconce" },
  high_bay: { rate: 650, unit: "EA", label: "High bay" },
  exit: { rate: 220, unit: "EA", label: "Exit sign" },
  emergency_unit: { rate: 300, unit: "EA", label: "Emergency unit" },
  exterior_wall: { rate: 600, unit: "EA", label: "Exterior wall" },
  site_pole: { rate: 4500, unit: "EA", label: "Site pole" },
  track: { rate: 180, unit: "EA", label: "Track" },
  continuous_linear: { rate: 90, unit: "FT", label: "Continuous linear" },
  step_aisle: { rate: 90, unit: "FT", label: "Step / aisle" },
  vaportight: { rate: 320, unit: "EA", label: "Vaportight" },
  decorative: { rate: 1200, unit: "EA", label: "Decorative" },
  theatrical: { rate: 3500, unit: "EA", label: "Theatrical" },
  other: { rate: 450, unit: "EA", label: "Other" },
};
export const EMERGENCY_BATTERY_ADDER = 180;

const CLASS_RULES: [LightingClass, RegExp][] = [
  ["exit", /\bexit\b/i],
  ["emergency_unit", /\b(emergency (light(ing)? )?unit|bug ?eye|em unit)\b/i],
  ["theatrical", /\b(theatrical|stage light|ellipsoidal|fresnel)\b/i],
  ["site_pole", /\b(site|pole|area light)\b/i],
  ["step_aisle", /\b(step|aisle) ?light/i],
  ["continuous_linear", /\bcontinuous\b/i],
  ["high_bay", /\bhigh ?bay\b/i],
  ["vaportight", /\bvapou?r ?tight\b/i],
  ["track", /\btrack\b/i],
  ["exterior_wall", /\b(exterior|outdoor)\b.*\bwall|\bwall ?pack\b/i],
  ["wall_sconce", /\bsconce\b/i],
  ["suspended_linear", /\b(suspended|pendant)\b.*\blinear|\blinear pendant\b/i],
  ["recessed_linear", /\brecessed\b.*\blinear|\blinear slot\b/i],
  ["troffer", /\b(troffer|flat ?panel|2x[24]|1x4)\b/i],
  ["surface_strip", /\b(strip|wrap)\b/i],
  ["downlight", /\b(downlight|can light|recessed round)\b/i],
  ["decorative", /\b(decorative|chandelier|custom pendant)\b/i],
];

export function classifyLighting(description: string): LightingClass {
  for (const [c, re] of CLASS_RULES) if (re.test(description)) return c;
  return "other";
}

/** Diameter in feet when the text describes a ring/round fixture. */
export function ringDiameterFt(text: string): number | null {
  if (!/\b(ring|round|circular|halo|annular|dia\.?|diameter|Ø)\b|Ø/i.test(text))
    return null;
  const m =
    text.match(
      /(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:-?\s*(?:dia\.?|diameter|Ø))?/i,
    ) ?? null;
  const inch = text.match(/(\d+(?:\.\d+)?)\s*(?:"|in\b|inch)/i);
  const isDia = /\b(dia\.?|diameter|ring|round|circular)\b|Ø/i.test(text);
  if (!isDia) return null;
  if (m) return Number(m[1]);
  if (inch) return Number(inch[1]) / 12;
  return null;
}

export type SpecialReview = {
  kind: "custom" | "large_ring" | "missing_model";
  reason: string;
};

/** Lines that need firm quote / specification review (no generic budget). */
export function specialOrderReview(l: {
  description: string;
  detail?: string;
  manufacturer?: string | null;
  model?: string | null;
}): SpecialReview[] {
  const text = `${l.description} ${l.detail ?? ""}`;
  const out: SpecialReview[] = [];
  if (/\b(custom|special[- ]order|made to order|bespoke)\b/i.test(text))
    out.push({
      kind: "custom",
      reason: "custom / special-order fixture — firm quote review required",
    });
  const d = ringDiameterFt(text);
  if (d !== null && d >= 3)
    out.push({
      kind: "large_ring",
      reason: `ring/round fixture ${+d.toFixed(2)} FT diameter (≥ 3 FT) — firm quote review required; not a straight-linear budget`,
    });
  if (!l.manufacturer?.trim() || !l.model?.trim())
    out.push({
      kind: "missing_model",
      reason:
        "manufacturer/catalog number missing — vendor/specification review required (no product invented)",
    });
  return out;
}

/**
 * Historical profile budget per unit for a lighting line, or null when the
 * line needs firm review (custom / large ring) or the unit does not match.
 */
export function lumenLightingBudget(l: {
  description: string;
  detail?: string;
  unit: string;
  battery?: boolean;
  rates?: Partial<Record<LightingClass, number>>;
  batteryAdder?: number;
}): { perUnit: number | null; cls: LightingClass; calc: string } {
  const cls = classifyLighting(`${l.description} ${l.detail ?? ""}`);
  const review = specialOrderReview({
    ...l,
    manufacturer: "x",
    model: "x",
  });
  if (review.length)
    return {
      perUnit: null,
      cls,
      calc: `no generic budget: ${review.map((r) => r.reason).join("; ")}`,
    };
  const def = LUMEN_LIGHTING_BUDGETS[cls];
  const unit = l.unit === "LF" ? "FT" : l.unit;
  if (unit !== def.unit)
    return {
      perUnit: null,
      cls,
      calc: `profile ${def.label} is per ${def.unit}; line is per ${l.unit}`,
    };
  const rate = l.rates?.[cls] ?? def.rate;
  // Exit/emergency units carry their own battery — no second adder.
  const adder =
    l.battery && cls !== "exit" && cls !== "emergency_unit"
      ? (l.batteryAdder ?? EMERGENCY_BATTERY_ADDER)
      : 0;
  return {
    perUnit: rate + adder,
    cls,
    calc: `${def.label} $${rate}/${def.unit}${adder ? ` + emergency battery $${adder}` : ""} (historical Lumen profile)`,
  };
}

export const hasBattery = (text: string) =>
  /\b(em|emergency|battery|w\/ ?bat|nightlight)\b/i.test(text);

// ─── small fire-alarm rule ────────────────────────────────────────────────

export type SmallFaConfig = {
  enabled: boolean;
  maxDevices: number;
  /** null = unknown → never auto-eligible. */
  newPanel: boolean | null;
  compatibilityConfirmed: boolean | null;
  programmingResolved: boolean | null;
  /** Reviewed in-house supply rate per device (required when eligible). */
  supplyRatePerDevice: number | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  /**
   * Independent FA system identity. Without it (or without a reviewer) the
   * device count is the whole project FA scope across ALL packages.
   */
  systemId?: string | null;
  systemReviewedBy?: string | null;
};

export const DEFAULT_SMALL_FA: SmallFaConfig = {
  enabled: false,
  maxDevices: 3,
  newPanel: null,
  compatibilityConfirmed: null,
  programmingResolved: null,
  supplyRatePerDevice: null,
};

/**
 * Device count is the WHOLE project (or reviewed independent system) FA
 * scope across every package, so a large system cannot be split into small
 * packages that each qualify.
 */
export function smallFaEligibility(
  cfg: SmallFaConfig,
  deviceCount: number | null,
  hasAcceptedQuote: boolean,
): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!cfg.enabled) reasons.push("small-FA rule not enabled for this project");
  if (deviceCount === null) reasons.push("FA device quantity unknown");
  else if (deviceCount > cfg.maxDevices)
    reasons.push(
      `${deviceCount} devices in the project FA scope exceeds ${cfg.maxDevices}`,
    );
  if (cfg.newPanel !== false)
    reasons.push(
      cfg.newPanel ? "a new FA panel is required" : "new-panel need unknown",
    );
  if (cfg.compatibilityConfirmed !== true)
    reasons.push("existing-system compatibility not confirmed");
  if (cfg.programmingResolved !== true)
    reasons.push("programming obligation not resolved");
  if (cfg.supplyRatePerDevice === null)
    reasons.push("no reviewed in-house device supply rate");
  if (hasAcceptedQuote)
    reasons.push(
      "an accepted vendor quote covers this scope (it takes precedence)",
    );
  return { eligible: reasons.length === 0, reasons };
}
