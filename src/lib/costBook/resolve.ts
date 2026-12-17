/**
 * Rate resolution against a selected cost-book set (pure).
 *
 * Order of evidence: unit → system → work action → family + size/rating →
 * description similarity. A request above the largest available size is
 * MISSING, never clamped to a smaller item. Missing or incompatible rates stay
 * missing. Package budgets are provisional and never a vendor quote.
 */
import {
  BRACKET_FAMILIES,
  type CostBookAction,
  type CostBookEntryInput,
  type CostBookSystem,
  normalizeUnit,
  type SizeInfo,
  wireKcmil,
} from "./parse";

export type CostBookEntry = CostBookEntryInput & {
  id: number;
  setCode: string;
};

/** A company override (seedKey set) or custom entry (seedKey null), one version. */
export type CompanyRate = {
  id: number;
  /** Stable identity across versions. */
  rateKey: string;
  version: number;
  seedKey: string | null;
  setCode: string;
  description: string;
  unitNormalized: "EA" | "FT" | "LS";
  system: CostBookSystem;
  action: CostBookAction;
  family: string;
  size: SizeInfo | null;
  material: number | null;
  laborHours: number | null;
  author: string;
  effectiveDate: string;
  reason: string;
  supersededAt: string | null;
  /** Explicit applicability: null = every project using this set. */
  projectId: number | null;
};

export type RateRequest = {
  unit: string;
  system: CostBookSystem;
  action: CostBookAction;
  family?: string | null;
  size?: SizeInfo | null;
  description: string;
  /** ISO date the rate must be effective on (defaults to today). */
  asOf?: string;
  projectId?: number | null;
};

export type RateResolution = {
  status: "matched" | "missing" | "ambiguous";
  entry: CostBookEntry | null;
  override: CompanyRate | null;
  material: number | null;
  laborHours: number | null;
  unit: "EA" | "FT" | "LS" | null;
  package: string | null;
  budgetEquipment: number | null;
  /** True when supply depends on a package with no accepted vendor quote. */
  awaitingQuote: boolean;
  reasons: string[];
  ref: string | null;
};

const MISSING = (reasons: string[]): RateResolution => ({
  status: "missing",
  entry: null,
  override: null,
  material: null,
  laborHours: null,
  unit: null,
  package: null,
  budgetEquipment: null,
  awaitingQuote: false,
  reasons,
  ref: null,
});

function words(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9/ ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}
const STOP = new Set([
  "install",
  "the",
  "and",
  "with",
  "by",
  "of",
  "existing",
  "per",
  "furnish",
]);

export function similarity(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

function sizeFits(
  family: string,
  entrySize: SizeInfo | null,
  want: SizeInfo,
): boolean {
  if (!entrySize || entrySize.kind !== want.kind) return false;
  if (BRACKET_FAMILIES.has(family)) return want.order <= entrySize.order + 1e-9;
  return Math.abs(entrySize.order - want.order) < 1e-6;
}

function pickSized(
  family: string,
  list: CostBookEntry[],
  want: SizeInfo,
): { entry: CostBookEntry | null; why: string } {
  const sized = list.filter((e) => e.size?.kind === want.kind);
  const fits = sized
    .filter((e) => sizeFits(family, e.size, want))
    .sort((a, b) => (a.size?.order ?? 0) - (b.size?.order ?? 0));
  if (fits[0])
    return {
      entry: fits[0],
      why: BRACKET_FAMILIES.has(family)
        ? `size ${want.label} fits bracket ${fits[0].key}`
        : `size ${want.label} matches ${fits[0].key} exactly`,
    };
  const max = sized.reduce<CostBookEntry | null>(
    (m, e) => (!m || (e.size?.order ?? 0) > (m.size?.order ?? 0) ? e : m),
    null,
  );
  return {
    entry: null,
    why:
      max && want.order > (max.size?.order ?? 0)
        ? `requested size ${want.label} is larger than the largest entry (${max.key}); not clamped to a smaller item`
        : `no ${family} entry for size ${want.label}`,
  };
}

/** Active company version for a seed key in this context, if any. */
export function applicableOverride(
  seedKey: string,
  req: RateRequest,
  company: CompanyRate[],
  entry: CostBookEntry,
): CompanyRate | null {
  const asOf = req.asOf ?? new Date().toISOString().slice(0, 10);
  const hits = company.filter(
    (c) =>
      c.seedKey === seedKey &&
      c.setCode === entry.setCode &&
      !c.supersededAt &&
      c.effectiveDate <= asOf &&
      (c.projectId === null || c.projectId === (req.projectId ?? null)) &&
      c.unitNormalized === entry.unitNormalized &&
      c.system === entry.system &&
      c.action === entry.action &&
      (entry.size === null ||
        (c.size !== null &&
          c.size.kind === entry.size.kind &&
          c.size.order === entry.size.order)),
  );
  // Project-specific beats company-wide; then latest effective, then version.
  hits.sort(
    (a, b) =>
      Number(b.projectId !== null) - Number(a.projectId !== null) ||
      b.effectiveDate.localeCompare(a.effectiveDate) ||
      b.version - a.version,
  );
  return hits[0] ?? null;
}

function finish(
  entry: CostBookEntry,
  override: CompanyRate | null,
  reasons: string[],
): RateResolution {
  const material = override ? override.material : entry.material;
  const laborHours = override ? override.laborHours : entry.laborHours;
  if (override)
    reasons.push(
      `company rate ${override.rateKey} v${override.version} by ${override.author} effective ${override.effectiveDate} overrides seed ${entry.key}`,
    );
  if (material === null)
    reasons.push("material rate is blank — missing, not zero");
  if (laborHours === null)
    reasons.push("labour hours are blank — missing, not zero");
  if (entry.package)
    reasons.push(
      `supply by "${entry.package}" package — awaiting vendor pricing${entry.budgetEquipment !== null ? `; historical budget $${entry.budgetEquipment}/${entry.unit} is provisional, not an accepted vendor price` : ""}`,
    );
  return {
    status: "matched",
    entry,
    override,
    material,
    laborHours,
    unit: entry.unitNormalized,
    package: entry.package,
    budgetEquipment: entry.budgetEquipment,
    awaitingQuote: !!entry.package,
    reasons,
    ref: `${entry.setCode}:${entry.key}${override ? `+${override.rateKey}@v${override.version}` : ""}`,
  };
}

export function resolveRate(
  req: RateRequest,
  entries: CostBookEntry[],
  company: CompanyRate[] = [],
): RateResolution {
  let unit: "EA" | "FT" | "LS";
  try {
    unit = normalizeUnit(req.unit);
  } catch {
    return MISSING([`unit "${req.unit}" has no cost-book equivalent`]);
  }
  const reasons = [
    `unit ${unit}`,
    `system ${req.system}`,
    `action ${req.action}`,
  ];
  // Allowance/LS items are never auto-applied: they need an explicit setting.
  if (req.action === "allowance")
    return MISSING([
      ...reasons,
      "lump-sum allowances are not applied automatically",
    ]);
  const compatible = entries.filter(
    (e) =>
      e.unitNormalized === unit &&
      e.system === req.system &&
      e.action === req.action,
  );
  if (!compatible.length)
    return MISSING([
      ...reasons,
      "no entry with a compatible unit, system and action",
    ]);

  if (req.family) {
    const fam = compatible.filter((e) => e.family === req.family);
    if (!fam.length)
      return MISSING([...reasons, `no compatible ${req.family} entry`]);
    const sizedFamily = fam.some((e) => e.size);
    if (sizedFamily) {
      if (!req.size)
        return MISSING([
          ...reasons,
          `${req.family} needs a size/rating; none was read`,
        ]);
      const { entry, why } = pickSized(req.family, fam, req.size);
      if (!entry) return MISSING([...reasons, why]);
      return finish(entry, applicableOverride(entry.key, req, company, entry), [
        ...reasons,
        why,
      ]);
    }
    if (fam.length === 1)
      return finish(
        fam[0],
        applicableOverride(fam[0].key, req, company, fam[0]),
        [...reasons, `family ${req.family}`],
      );
  }

  // Description similarity only among unsized, non-placeholder candidates.
  const pool = compatible.filter((e) => !e.size && e.key !== "other");
  const scored = pool
    .map((e) => ({ e, s: similarity(req.description, e.description) }))
    .filter((x) => x.s >= 0.6)
    .sort((a, b) => b.s - a.s);
  if (!scored.length)
    return MISSING([
      ...reasons,
      `no description match for "${req.description}"`,
    ]);
  if (scored[1] && scored[1].s >= scored[0].s - 0.1)
    return {
      ...MISSING([
        ...reasons,
        `ambiguous: ${scored
          .slice(0, 3)
          .map((x) => x.e.key)
          .join(", ")}`,
      ]),
      status: "ambiguous",
    };
  const best = scored[0].e;
  return finish(best, applicableOverride(best.key, req, company, best), [
    ...reasons,
    `description similarity ${scored[0].s.toFixed(2)} to ${best.key}`,
  ]);
}

/** Extended cost with null propagation; wage is an explicit input. */
export function extend(
  qty: number | null,
  r: Pick<RateResolution, "material" | "laborHours">,
  wagePerHour: number | null,
): { material: number | null; hours: number | null; labor: number | null } {
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  const material =
    qty === null || r.material === null ? null : round(qty * r.material);
  const hours =
    qty === null || r.laborHours === null ? null : round(qty * r.laborHours);
  const labor =
    hours === null || wagePerHour === null ? null : round(hours * wagePerHour);
  return { material, hours, labor };
}

// ─── mapping takeoff lines to requests ──────────────────────────────────

const FAMILY_RULES: [RegExp, string][] = [
  [/\bgfci\b.*\b(wp|weather)/i, "receptacle_wp_gfci"],
  [/\b(wp|weather\w*)\b.*\bgfci\b/i, "receptacle_wp_gfci"],
  [/\bgfci\b/i, "receptacle_gfci"],
  [/\bquad(ruplex)?\b.*recept/i, "receptacle_quad"],
  [/\busb\b.*recept/i, "receptacle_usb"],
  [/\bsimplex\b.*recept/i, "receptacle_simplex"],
  [/\bduplex\b.*recept/i, "receptacle_duplex"],
  [/\b3[- ]?way\b.*switch/i, "switch_3way"],
  [/\b4[- ]?way\b.*switch/i, "switch_4way"],
  [/\bdimmer\b/i, "switch_dimmer"],
  [/\bsingle[- ]pole\b.*switch/i, "switch_single_pole"],
  [/\bexit sign\b/i, "exit_sign"],
  [/\bemergency (lighting unit|light|battery unit)\b/i, "emergency_light"],
  [
    /\bceiling\b.*\boccupancy\b|\boccupancy\b.*\bceiling\b/i,
    "occupancy_sensor_ceiling",
  ],
  [/\bwall\b.*\boccupancy\b|\boccupancy\b.*\bwall\b/i, "occupancy_sensor_wall"],
  [/\bdaylight|photo ?sensor\b/i, "daylight_sensor"],
  [/\bphotocell\b/i, "photocell"],
  [/\bdata outlet\b/i, "data_outlet"],
  [/\bwireless access point|\bwap\b/i, "data_outlet_ceiling"],
  [/\bcamera\b/i, "camera"],
  [/\bcard reader|door contact|\brex\b|door strike/i, "access_control_device"],
  [/\bpanelboard\b/i, "panelboard"],
  [/\bswitchboard\b/i, "panelboard"],
  [/\btransformer\b/i, "transformer"],
  [/\bdisconnect\b/i, "disconnect"],
  [/\bcircuit breaker\b|\bbreaker\b/i, "breaker"],
  [/\bautomatic transfer switch\b|\bats\b/i, "ats"],
  [/\bgenerator\b/i, "generator"],
  [/\bjunction box\b/i, "junction_box"],
];

/** Lighting-fixture definitions map to fixture install families. */
export function familyFor(input: {
  description: string;
  unit: string;
  isLightingFixture?: boolean;
  isTheatrical?: boolean;
}): string | null {
  const d = input.description;
  if (input.isTheatrical) return null;
  if (/\bexit\b/i.test(d) && /\bsign\b/i.test(d)) return "exit_sign";
  if (input.isLightingFixture) {
    if (/^(FT|LF)$/i.test(input.unit)) return "light_fixture_linear_lf";
    return "light_fixture";
  }
  for (const [re, fam] of FAMILY_RULES) if (re.test(d)) return fam;
  return null;
}

/**
 * Work-action family for removal / reinstall / relocation of an item. Only
 * the categories the book actually distinguishes; otherwise null (missing).
 */
export function actionFamilyFor(input: {
  action: CostBookAction;
  system: CostBookSystem;
  installFamily: string | null;
  isLightingFixture?: boolean;
  unit: string;
}): string | null {
  const { action, system, installFamily: f } = input;
  const fixture =
    input.isLightingFixture ||
    f === "light_fixture" ||
    f === "exit_sign" ||
    f === "emergency_light";
  if (action === "install") return f;
  if (action === "reinstall")
    return fixture
      ? "remove_reinstall_fixture"
      : f
        ? "remove_reinstall_device"
        : null;
  if (action === "relocate") return f || fixture ? "relocate_device" : null;
  if (action !== "remove") return null;
  if (fixture)
    return /^(FT|LF)$/i.test(input.unit)
      ? "demo_linear_fixture_lf"
      : "demo_light_fixture";
  if (system === "fire_alarm") return "demo_fa_device";
  if (system === "communications") return "demo_comm_device";
  if (system === "av") return "demo_av_device";
  if (system === "security") return "demo_security_device";
  if (!f) return null;
  if (/^(receptacle|switch)_/.test(f)) return "demo_wiring_device";
  if (/^(occupancy|daylight|photocell|lighting_control)/.test(f))
    return "demo_lighting_control";
  if (f === "disconnect") return "demo_disconnect";
  if (f === "panelboard") return "demo_panel";
  if (f === "transformer") return "demo_transformer";
  if (f === "junction_box") return "demo_junction_box";
  return null;
}

/** Amps / kVA read explicitly from the line text; never guessed. */
export function sizeFor(
  family: string | null,
  description: string,
): SizeInfo | null {
  if (!family) return null;
  if (
    ["panelboard", "disconnect", "breaker", "equipment_connection"].includes(
      family,
    )
  ) {
    const m = /\b(\d{2,4})\s*A(?:MP)?S?\b/i.exec(description);
    return m ? { label: m[1], kind: "amps", order: Number(m[1]) } : null;
  }
  if (family === "transformer") {
    const m = /\b(\d+(?:\.\d+)?)\s*KVA\b/i.exec(description);
    return m ? { label: m[1], kind: "kva", order: Number(m[1]) } : null;
  }
  if (family === "wire_cu") {
    const m = /#?\s*(\d{1}\/0|\d{1,3})\s*(AWG|kcmil)/i.exec(description);
    const k = m ? wireKcmil(m[1]) : null;
    return m && k !== null ? { label: m[1], kind: "wire", order: k } : null;
  }
  return null;
}

export function systemForTrade(trade: string): CostBookSystem {
  const t = trade.toLowerCase();
  if (t === "av") return "av";
  if (t === "rigging") return "rigging";
  if (t.includes("theatrical")) return "theatrical";
  if (t.includes("fire")) return "fire_alarm";
  if (t.includes("security")) return "security";
  if (t.includes("comm") || t.includes("data") || t.includes("tele"))
    return "communications";
  return "electrical";
}

export function actionForScope(scope: string): CostBookAction | null {
  if (scope === "new") return "install";
  if (scope === "remove") return "remove";
  if (scope === "relocate") return "relocate";
  if (scope === "reinstall") return "reinstall";
  return null;
}
