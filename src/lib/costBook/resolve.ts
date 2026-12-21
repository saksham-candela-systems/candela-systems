/**
 * Rate resolution against a selected Price Book set (pure).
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

/**
 * The version that applies on `asOf` among versions of one rate identity:
 * project-specific (for this project) beats company-wide; then the latest
 * effective date not after `asOf`; then the highest version. A saved
 * future-effective replacement does NOT hide today's version, and a past
 * `asOf` selects the version that applied then. `supersededAt` is history
 * only and never removes a version from date-based selection.
 */
export function applicableVersion(
  versions: CompanyRate[],
  asOf: string,
  projectId: number | null,
): CompanyRate | null {
  const hits = versions.filter(
    (c) =>
      c.effectiveDate <= asOf &&
      (c.projectId === null || c.projectId === projectId),
  );
  hits.sort(
    (a, b) =>
      Number(b.projectId !== null) - Number(a.projectId !== null) ||
      b.effectiveDate.localeCompare(a.effectiveDate) ||
      b.version - a.version,
  );
  return hits[0] ?? null;
}

const asOfOf = (req: RateRequest) =>
  req.asOf ?? new Date().toISOString().slice(0, 10);

/** Applicable company version for a seed key in this context, if any. */
export function applicableOverride(
  seedKey: string,
  req: RateRequest,
  company: CompanyRate[],
  entry: CostBookEntry,
): CompanyRate | null {
  return applicableVersion(
    company.filter(
      (c) =>
        c.seedKey === seedKey &&
        c.setCode === entry.setCode &&
        c.unitNormalized === entry.unitNormalized &&
        c.system === entry.system &&
        c.action === entry.action &&
        (entry.size === null ||
          (c.size !== null &&
            c.size.kind === entry.size.kind &&
            c.size.order === entry.size.order)),
    ),
    asOfOf(req),
    req.projectId ?? null,
  );
}

/**
 * Reviewed custom company entries (no seed) applicable on `asOf`, as
 * candidates. They carry no package/budget and keep full company provenance;
 * nothing is written into the historical seed set.
 */
export function customCandidates(
  company: CompanyRate[],
  req: RateRequest,
  setCode: string | null,
): (CostBookEntry & { custom: CompanyRate })[] {
  const byKey = new Map<string, CompanyRate[]>();
  for (const c of company)
    if (!c.seedKey && (setCode === null || c.setCode === setCode))
      byKey.set(c.rateKey, [...(byKey.get(c.rateKey) ?? []), c]);
  const out: (CostBookEntry & { custom: CompanyRate })[] = [];
  for (const versions of byKey.values()) {
    const v = applicableVersion(versions, asOfOf(req), req.projectId ?? null);
    if (!v) continue;
    out.push({
      id: -v.id,
      setCode: v.setCode,
      key: v.rateKey,
      family: v.family,
      trade: "Company",
      csi: null,
      description: v.description,
      unit: v.unitNormalized === "FT" ? "LF" : v.unitNormalized,
      unitNormalized: v.unitNormalized,
      material: v.material,
      laborHours: v.laborHours,
      package: null,
      budgetEquipment: null,
      source: `company custom entry by ${v.author}`,
      notes: v.reason,
      system: v.system,
      action: v.action,
      size: v.size,
      sourceRow: 0,
      raw: {} as CostBookEntry["raw"],
      custom: v,
    });
  }
  return out;
}

function finish(
  entry: CostBookEntry,
  inOverride: CompanyRate | null,
  reasons: string[],
): RateResolution {
  const custom = (entry as { custom?: CompanyRate }).custom ?? null;
  const override = custom ?? inOverride;
  const material = override ? override.material : entry.material;
  const laborHours = override ? override.laborHours : entry.laborHours;
  if (custom)
    reasons.push(
      `company custom entry ${custom.rateKey} v${custom.version} by ${custom.author} effective ${custom.effectiveDate}${custom.projectId !== null ? ` (project ${custom.projectId} only)` : ""}: ${custom.reason}`,
    );
  else if (override)
    reasons.push(
      `company rate ${override.rateKey} v${override.version} by ${override.author} effective ${override.effectiveDate}${override.projectId !== null ? ` (project ${override.projectId} only)` : ""} overrides seed ${entry.key}`,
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
    ref: custom
      ? `${entry.setCode}:${custom.rateKey}@v${custom.version}`
      : `${entry.setCode}:${entry.key}${override ? `+${override.rateKey}@v${override.version}` : ""}`,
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
    return MISSING([`unit "${req.unit}" has no Price Book equivalent`]);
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
  const setCode = entries[0]?.setCode ?? null;
  const compatible = [
    ...entries,
    ...customCandidates(company, req, setCode),
  ].filter(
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

type Cat = import("@/lib/takeoff/itemCategory").ItemCategory;

/** Description rules, each tied to the item category it may apply to. */
const FAMILY_RULES: [RegExp, string, Cat][] = [
  [/\bgfci\b.*\b(wp|weather)/i, "receptacle_wp_gfci", "wiring_device"],
  [/\b(wp|weather\w*)\b.*\bgfci\b/i, "receptacle_wp_gfci", "wiring_device"],
  [/\bgfci\b/i, "receptacle_gfci", "wiring_device"],
  [/\bquad(ruplex)?\b.*recept/i, "receptacle_quad", "wiring_device"],
  [/\busb\b.*recept/i, "receptacle_usb", "wiring_device"],
  [/\bsimplex\b.*recept/i, "receptacle_simplex", "wiring_device"],
  [/\bduplex\b.*recept/i, "receptacle_duplex", "wiring_device"],
  [/\bfloor box\b|\bpoke[- ]?through\b/i, "floor_box", "wiring_device"],
  [/\b3[- ]?way\b.*switch/i, "switch_3way", "wiring_device"],
  [/\b4[- ]?way\b.*switch/i, "switch_4way", "wiring_device"],
  [/\bsingle[- ]pole\b.*switch/i, "switch_single_pole", "wiring_device"],
  [/\b(key|pilot)\b.*switch/i, "switch_keyed", "wiring_device"],
  [/\bdimmer\b/i, "switch_dimmer", "lighting_control"],
  [
    /\bceiling\b.*\b(occupancy|vacancy)\b|\b(occupancy|vacancy)\b.*\bceiling\b/i,
    "occupancy_sensor_ceiling",
    "lighting_control",
  ],
  [
    /\bwall\b.*\boccupancy\b|\boccupancy\b.*\bwall\b/i,
    "occupancy_sensor_wall",
    "lighting_control",
  ],
  [/\bdaylight|photo ?sensor\b/i, "daylight_sensor", "lighting_control"],
  [/\bphotocell\b/i, "photocell", "lighting_control"],
  [
    /\bcontrol station\b|\bkeypad\b/i,
    "lighting_control_station",
    "lighting_control",
  ],
  [/\bcontactor\b/i, "lighting_contactor", "lighting_control"],
  [/\brelay panel\b/i, "lighting_relay_panel", "lighting_control"],
  [/\bexit sign\b/i, "exit_sign", "lighting_fixture"],
  [
    /\bemergency (lighting unit|light|battery unit)\b/i,
    "emergency_light",
    "lighting_fixture",
  ],
  [/\bfloor data\b/i, "data_floor", "communications"],
  [
    /\bwireless access point|\bwap\b|\bceiling data\b/i,
    "data_outlet_ceiling",
    "communications",
  ],
  [
    /\bdata\b|\btel(\/| )?data\b|\bcat ?6\b.*\boutlet\b/i,
    "data_outlet",
    "communications",
  ],
  [/\bcamera\b/i, "camera", "security"],
  [
    /\bcard reader|door contact|\brex\b|request to exit|door strike/i,
    "access_control_device",
    "security",
  ],
  [/\bintercom\b|\bclock\b/i, "intercom_device", "security"],
  [/\bduct detector|\bbeam detector/i, "fa_device_heavy", "fire_alarm"],
  [
    /\bfacp\b|\bnac (panel|extender)\b|\bannunciator\b|fire alarm control/i,
    "fa_panel",
    "fire_alarm",
  ],
  [
    /\bsmoke|\bheat detector|\bhorn|\bstrobe|\bpull station|\bmodule\b|\bdetector\b/i,
    "fa_device",
    "fire_alarm",
  ],
  [/\bspeaker\b|\bprojector\b|\bdisplay\b|\btelevision\b/i, "av_speaker", "av"],
  [/\brack\b/i, "av_rack", "av"],
  [/\bpanelboard\b|\bpanel\b/i, "panelboard", "gear"],
  [/\bswitchboard\b/i, "panelboard", "gear"],
  [/\btransformer\b/i, "transformer", "gear"],
  [/\bdisconnect\b/i, "disconnect", "gear"],
  [/\bwireway\b|\bgutter\b/i, "wireway_lf", "raceway_wire"],
  [/\bPVC\b.*\bconduit\b|\bconduit\b.*\bPVC\b/i, "conduit_pvc", "raceway_wire"],
  [/\bEMT\b|\bconduit\b/i, "conduit_emt", "raceway_wire"],
  [
    /#\s*\d{1,3}(\/0)?\s*(AWG)?\b.*\b(CU|copper|THHN|THWN|wire|conductor)\b|\b(AWG|kcmil)\b/i,
    "wire_cu",
    "raceway_wire",
  ],
  [/\bcircuit breaker\b|\bbreaker\b/i, "breaker", "gear"],
  [/\bautomatic transfer switch\b|\bats\b/i, "ats", "gear"],
  [/\bgenerator\b/i, "generator", "gear"],
  [/\bsurge\b/i, "surge_protector", "gear"],
  [/\bmeter\b/i, "meter", "gear"],
  [
    /\bequipment connection\b|\bmotor\b|\bvfd\b|\bpump\b|\bfan\b|\brtu\b|\bhvac\b/i,
    "equipment_connection",
    "equipment_connection",
  ],
  [/\bjunction box\b/i, "junction_box", "raceway_wire"],
];

/**
 * Install family for a line. With an explicit category only that category's
 * rules apply (a receptacle can never become a fixture); a lighting fixture
 * maps to the fixture installation families.
 */
export function familyFor(input: {
  description: string;
  unit: string;
  category?: Cat | null;
  /** @deprecated legacy callers; use `category`. */
  isLightingFixture?: boolean;
  isTheatrical?: boolean;
}): string | null {
  const d = input.description;
  const cat: Cat | null =
    input.category ??
    (input.isLightingFixture
      ? "lighting_fixture"
      : input.isTheatrical
        ? "theatrical"
        : null);
  if (cat === "theatrical" || cat === "rigging") return null;
  if (cat === "lighting_fixture") {
    if (/\bexit\b/i.test(d) && /\bsign\b/i.test(d)) return "exit_sign";
    if (/\bemergency (lighting unit|light|battery unit)\b/i.test(d))
      return "emergency_light";
    if (/^(FT|LF)$/i.test(input.unit)) return "light_fixture_linear_lf";
    return "light_fixture";
  }
  for (const [re, fam, c] of FAMILY_RULES)
    if ((cat === null || cat === "unknown" || c === cat) && re.test(d))
      return fam;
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
    f === "light_fixture_linear_lf" ||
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
  if (/^(occupancy|daylight|photocell|lighting_)/.test(f))
    return "demo_lighting_control";
  if (/^equipment_connection/.test(f)) return "demo_equipment_connection";
  if (f === "disconnect") return "demo_disconnect";
  if (f === "panelboard") return "demo_panel";
  if (f === "transformer") return "demo_transformer";
  if (f === "junction_box") return "demo_junction_box";
  return null;
}

/** Typed rating carried from extraction (preferred over description text). */
export type TypedRating = {
  size?: string | null;
  amps?: number | null;
  kva?: number | null;
};

/** Conduit trade size in inches: 3/4", 1 1/4", 2". */
export function conduitInches(text: string): number | null {
  const m =
    /(\d+)?\s*(?:-|\s)?\s*(\d)\/(\d)\s*(?:"|IN\b|INCH)|(\d+(?:\.\d+)?)\s*(?:"|IN\b|INCH)/i.exec(
      text,
    );
  if (!m) return null;
  if (m[4]) return Number(m[4]);
  return (m[1] ? Number(m[1]) : 0) + Number(m[2]) / Number(m[3]);
}

/** Amps / kVA / wire / conduit size read explicitly; never guessed. */
export function sizeFor(
  family: string | null,
  description: string,
  typed?: TypedRating | null,
): SizeInfo | null {
  if (!family) return null;
  if (
    typed?.amps &&
    ["panelboard", "disconnect", "breaker", "equipment_connection"].includes(
      family,
    )
  )
    return { label: String(typed.amps), kind: "amps", order: typed.amps };
  if (typed?.kva && family === "transformer")
    return { label: String(typed.kva), kind: "kva", order: typed.kva };
  if (typed?.size) {
    const viaSize = sizeFor(family, typed.size);
    if (viaSize) return viaSize;
  }
  if (family === "conduit_emt" || family === "conduit_pvc") {
    const inch = conduitInches(description);
    return inch === null
      ? null
      : { label: String(inch), kind: "conduit", order: inch };
  }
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
