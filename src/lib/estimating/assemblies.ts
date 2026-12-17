/**
 * Versioned branch/cabling assemblies. The Lumen PRELIMINARY ALLOWANCE
 * profile is disabled until an estimator selects it for a project; every
 * generated quantity is an ASSUMED ALLOWANCE (never measured evidence).
 * Wire/conduit choices are historical estimating templates, not engineered
 * sizing. A constituent without a cost-book key or rate stays unresolved.
 */
import type { EstimateLine } from "../takeoff/est/workbook";

export const ASSEMBLY_PROFILE = "lumen-preliminary-allowance@1";

export type AssemblyId =
  | "lighting_branch"
  | "receptacle_branch"
  | "equipment_connection"
  | "fire_alarm"
  | "data"
  | "security"
  | "av"
  | "theatrical";

type Constituent = {
  id: string;
  label: string;
  /** Feet of this constituent per eligible point. */
  perPoint: number;
  /** Selected cost-book key (historical template); null = unresolved. */
  key: string | null;
  kind: "raceway" | "conductor" | "cable";
  optional?: boolean;
};

type AssemblyDef = {
  id: AssemblyId;
  label: string;
  section: string;
  /** Route feet per point, for the trace. */
  route: number;
  eligible: (l: EstimateLine) => boolean;
  constituents: Constituent[];
};

const NEW = (l: EstimateLine) =>
  !/^DEMOLITION/.test(l.section) &&
  !/^(Remove|Relocate|Existing)/i.test(l.description) &&
  l.unit === "EA";
const txt = (l: EstimateLine) => `${l.description} ${l.detail}`.toUpperCase();

export const ASSEMBLIES: AssemblyDef[] = [
  {
    id: "lighting_branch",
    label: "Lighting branch",
    section: "CONDUITS/CONDUCTORS – LIGHTING",
    route: 20,
    eligible: (l) => NEW(l) && l.category === "lighting_fixture",
    constituents: [
      {
        id: "raceway",
        label: '3/4" EMT',
        perPoint: 20,
        key: "conduit_emt@0.75",
        kind: "raceway",
      },
      {
        id: "conductor",
        label: "#12 Cu (3 conductors)",
        perPoint: 60,
        key: "wire_cu@12",
        kind: "conductor",
      },
    ],
  },
  {
    id: "receptacle_branch",
    label: "Receptacle branch",
    section: "CONDUITS/CONDUCTORS – POWER",
    route: 30,
    eligible: (l) =>
      NEW(l) &&
      l.category === "wiring_device" &&
      /RECEPTACLE|GFCI|DUPLEX/.test(txt(l)),
    constituents: [
      {
        id: "raceway",
        label: '3/4" EMT',
        perPoint: 30,
        key: "conduit_emt@0.75",
        kind: "raceway",
      },
      {
        id: "conductor",
        label: "#12 Cu (3 conductors)",
        perPoint: 90,
        key: "wire_cu@12",
        kind: "conductor",
      },
    ],
  },
  {
    id: "equipment_connection",
    label: "Equipment connection",
    section: "CONDUITS/CONDUCTORS – POWER",
    route: 50,
    eligible: (l) => NEW(l) && l.category === "equipment_connection",
    constituents: [
      {
        id: "conductor",
        label: "3 conductors (size from design)",
        perPoint: 150,
        key: null,
        kind: "conductor",
      },
    ],
  },
  {
    id: "fire_alarm",
    label: "Fire alarm",
    section: "FIRE ALARM SYSTEM",
    route: 40,
    eligible: (l) => NEW(l) && l.category === "fire_alarm",
    constituents: [
      {
        id: "cable",
        label: "FA cable/raceway",
        perPoint: 40,
        key: "fa_cable_conduit",
        kind: "cable",
      },
    ],
  },
  {
    id: "data",
    label: "Data",
    section: "LOW VOLTAGE SYSTEM",
    route: 120,
    eligible: (l) =>
      NEW(l) &&
      l.category === "communications" &&
      /DATA|OUTLET|WAP|WIRELESS/.test(txt(l)),
    constituents: [
      {
        id: "cable",
        label: "CAT6 (2 × 120 FT)",
        perPoint: 240,
        key: "cat6_cable",
        kind: "cable",
      },
    ],
  },
  {
    id: "security",
    label: "Security",
    section: "SECURITY SYSTEM",
    route: 150,
    eligible: (l) => NEW(l) && l.category === "security",
    constituents: [
      {
        id: "cable",
        label: "Security cable",
        perPoint: 150,
        key: "security_cable",
        kind: "cable",
      },
    ],
  },
  {
    id: "av",
    label: "AV",
    section: "AUDIO/VISUAL",
    route: 60,
    eligible: (l) => NEW(l) && l.category === "av",
    constituents: [
      {
        id: "cable",
        label: "AV cable",
        perPoint: 60,
        key: "av_cable",
        kind: "cable",
      },
      {
        id: "conduit",
        label: "Conduit (60% of route, size from design)",
        perPoint: 36,
        key: null,
        kind: "raceway",
        optional: true,
      },
    ],
  },
  {
    id: "theatrical",
    label: "Theatrical",
    section: "THEATRE",
    route: 60,
    eligible: (l) => NEW(l) && l.category === "theatrical",
    constituents: [
      {
        id: "dmx",
        label: "DMX cable",
        perPoint: 60,
        key: "dmx_cable",
        kind: "cable",
      },
      {
        id: "power",
        label: "Power route, 3 conductors (size from design)",
        perPoint: 180,
        key: null,
        kind: "conductor",
        optional: true,
      },
    ],
  },
];

export type AssemblyConfig = {
  profile: typeof ASSEMBLY_PROFILE;
  /** Selected for this project (disabled until selected). */
  enabled: boolean;
  /** Which assemblies of the profile are active. */
  active: AssemblyId[];
  /** Optional constituents switched on, e.g. "av.conduit". */
  optionalOn: string[];
  /** Per-constituent spec overrides (design specification read first). */
  overrides: Record<string, { key?: string | null; perPoint?: number }>;
  /** Measured coverage that replaces allowance points (explicit mapping). */
  coverage: {
    assembly: AssemblyId;
    building: string;
    scope: string;
    points: number;
    reason: string;
  }[];
  /** Feeder placeholders: 75 FT ONLY for each explicitly selected run. */
  feeders: { id: string; building: string; label: string }[];
  /** Purchasing presentation: estimating increment / conduit stock length. */
  roundIncrementFt: number | null;
  conduitStockFt: number | null;
};

export function defaultAssemblies(): AssemblyConfig {
  return {
    profile: ASSEMBLY_PROFILE,
    enabled: false,
    active: [],
    optionalOn: [],
    overrides: {},
    coverage: [],
    feeders: [],
    roundIncrementFt: 5,
    conduitStockFt: 10,
  };
}

export type RateLookup = (key: string) => {
  material: number | null;
  laborHours: number | null;
  ref: string;
} | null;

export type AssemblyReport = {
  assembly: string;
  building: string;
  scope: string;
  points: number;
  suppressed: number;
  sourceLineIds: string[];
  constituents: {
    label: string;
    key: string | null;
    installedFt: number;
    purchaseFt: number | null;
    stockPieces: number | null;
    rate: string;
  }[];
  issues: string[];
};

/** Generates allowance lines (stable ids) and a trace per group. */
export function generateAssemblies(
  lines: EstimateLine[],
  cfg: AssemblyConfig,
  lookup: RateLookup,
): { lines: EstimateLine[]; report: AssemblyReport[] } {
  if (!cfg.enabled) return { lines: [], report: [] };
  const out: EstimateLine[] = [];
  const report: AssemblyReport[] = [];
  const src = lines.filter((l) => !l.generated);
  for (const a of ASSEMBLIES) {
    if (!cfg.active.includes(a.id)) continue;
    const groups = new Map<string, EstimateLine[]>();
    for (const l of src) {
      if (!a.eligible(l) || l.responsibility === "by_others") continue;
      const k = `${l.building}|${l.scope}`;
      groups.set(k, [...(groups.get(k) ?? []), l]);
    }
    for (const [k, ls] of groups) {
      const [building, scope] = k.split("|");
      const issues: string[] = [];
      const unknownQty = ls.filter((l) => l.qty === null);
      if (unknownQty.length)
        issues.push(
          `${unknownQty.length} source line(s) have an unknown quantity — their points are not counted.`,
        );
      const total = ls.reduce((s, l) => s + (l.qty ?? 0), 0);
      const suppressed = Math.min(
        total,
        cfg.coverage
          .filter(
            (c) =>
              c.assembly === a.id &&
              c.building === building &&
              c.scope === scope,
          )
          .reduce((s, c) => s + c.points, 0),
      );
      const N = total - suppressed;
      const rep: AssemblyReport = {
        assembly: a.label,
        building,
        scope,
        points: N,
        suppressed,
        sourceLineIds: ls.map((l) => l.id ?? l.description),
        constituents: [],
        issues,
      };
      for (const c of a.constituents) {
        const cid = `${a.id}.${c.id}`;
        if (c.optional && !cfg.optionalOn.includes(cid)) continue;
        const ov = cfg.overrides[cid] ?? {};
        const key = ov.key === undefined ? c.key : ov.key;
        const per = ov.perPoint ?? c.perPoint;
        const ft = N * per;
        const rate = key ? lookup(key) : null;
        if (!key)
          issues.push(
            `${c.label}: no specification/cost-book item selected — unresolved.`,
          );
        else if (!rate)
          issues.push(
            `${c.label}: "${key}" not in the selected cost book — unresolved.`,
          );
        const inc = cfg.roundIncrementFt;
        const purchaseFt = inc ? Math.ceil(ft / inc) * inc : null;
        const stock =
          c.kind === "raceway" && cfg.conduitStockFt
            ? Math.ceil(ft / cfg.conduitStockFt)
            : null;
        rep.constituents.push({
          label: c.label,
          key,
          installedFt: ft,
          purchaseFt,
          stockPieces: stock,
          rate: rate ? rate.ref : "unresolved",
        });
        if (N <= 0) continue;
        out.push({
          id: `asm:${cid}:${building}:${scope}`,
          generated: { kind: "assembly", rule: cid, profile: ASSEMBLY_PROFILE },
          building,
          scope,
          section: a.section,
          dwg: "",
          detail: `ALLOWANCE (assumed, not measured): ${N} point(s) × ${per} FT = ${ft} FT installed${purchaseFt !== null ? `; purchase ${purchaseFt} FT (${inc}-FT increment)` : ""}${stock !== null ? `; ${stock} × ${cfg.conduitStockFt}-FT sticks` : ""}`,
          csi: "",
          description: `${a.label} — ${c.label} (allowance)`,
          qty: ft,
          unit: "FT",
          waste: null,
          materialRate: rate?.material ?? null,
          hoursPerUnit: rate?.laborHours ?? null,
          responsibility: "included",
          status:
            rate && rate.material !== null && rate.laborHours !== null
              ? "allowance"
              : "NO RATE",
          source: `assembly ${cid} · ${ASSEMBLY_PROFILE} · historical template, not engineered sizing · ${rate ? `rate: ${rate.ref}` : "rate: unresolved"} · points from ${ls.length} line(s)${suppressed ? ` (${suppressed} covered by measured runs)` : ""}`,
          rateRef: rate?.ref ?? null,
        });
      }
      report.push(rep);
    }
  }
  for (const f of cfg.feeders)
    out.push({
      id: `asm:feeder:${f.id}`,
      generated: {
        kind: "assembly",
        rule: "feeder_placeholder",
        profile: ASSEMBLY_PROFILE,
      },
      building: f.building,
      scope: "BASE",
      section: "CONDUCTORS",
      dwg: "",
      detail: `PLACEHOLDER (unmeasured): 75 FT for "${f.label}" — explicitly selected for this run only`,
      csi: "",
      description: `Feeder placeholder — ${f.label}`,
      qty: 75,
      unit: "FT",
      waste: null,
      materialRate: null,
      hoursPerUnit: null,
      responsibility: "included",
      status: "NO RATE",
      source:
        "feeder placeholder · size/material from design required — unresolved",
    });
  return { lines: out, report };
}

export function validateAssemblies(v: unknown): AssemblyConfig {
  const d = defaultAssemblies();
  if (!v || typeof v !== "object") return d;
  const x = v as Partial<AssemblyConfig>;
  const ids = new Set(ASSEMBLIES.map((a) => a.id));
  const cids = new Set(
    ASSEMBLIES.flatMap((a) => a.constituents.map((c) => `${a.id}.${c.id}`)),
  );
  const active = (Array.isArray(x.active) ? x.active : []).filter((a) =>
    ids.has(a),
  );
  const overrides: AssemblyConfig["overrides"] = {};
  for (const [k, o] of Object.entries(x.overrides ?? {})) {
    if (!cids.has(k)) throw new Error(`Unknown assembly constituent "${k}".`);
    const per = o?.perPoint;
    if (
      per !== undefined &&
      (typeof per !== "number" || per < 0 || per > 10_000)
    )
      throw new Error("Feet per point must be between 0 and 10,000.");
    overrides[k] = {
      ...(o?.key !== undefined
        ? { key: o.key === null ? null : String(o.key).slice(0, 80) }
        : {}),
      ...(per !== undefined ? { perPoint: per } : {}),
    };
  }
  const coverage = (Array.isArray(x.coverage) ? x.coverage : []).map((c) => {
    if (!ids.has(c.assembly)) throw new Error("Unknown assembly in coverage.");
    if (!c.building || !c.scope)
      throw new Error("Coverage needs a building and scope.");
    if (!(Number.isInteger(c.points) && c.points >= 0))
      throw new Error("Coverage points must be a whole number.");
    if (!c.reason?.trim())
      throw new Error(
        "Coverage needs a reason (which measured run covers it).",
      );
    return { ...c, reason: c.reason.slice(0, 300) };
  });
  const feeders = (Array.isArray(x.feeders) ? x.feeders : []).map((f) => {
    if (!f.building || !f.label?.trim())
      throw new Error("A feeder placeholder needs a building and a run name.");
    return {
      id: String(f.id || f.label).slice(0, 60),
      building: f.building,
      label: f.label.slice(0, 120),
    };
  });
  const inc = (n: unknown) =>
    n === null
      ? null
      : typeof n === "number" && n > 0 && n <= 100
        ? n
        : undefined;
  return {
    profile: ASSEMBLY_PROFILE,
    enabled: x.enabled === true,
    active,
    optionalOn: (Array.isArray(x.optionalOn) ? x.optionalOn : []).filter((c) =>
      cids.has(c),
    ),
    overrides,
    coverage,
    feeders,
    roundIncrementFt: inc(x.roundIncrementFt) ?? d.roundIncrementFt,
    conduitStockFt: inc(x.conduitStockFt) ?? d.conduitStockFt,
  };
}
