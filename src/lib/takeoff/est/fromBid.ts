import { categoryOf } from "../itemCategory";
/**
 * Bid takeoff result → building-separated estimate lines and settings for
 * the five-sheet workbook. Lines are split by the building of each sheet in
 * their per-sheet counts, so AMS and CRES quantities never merge.
 */
import type { BidLine, BidResult } from "../bid/types";
import { adaptSettings, calcInput, type SettingKey } from "./settingsContract";
import { normalizeUnit } from "./quantities";
import { scopeKey, scopeOf } from "./stated";
import type { EstimateLine, EstimateSettings } from "./workbook";

export function buildingOfSheet(sheet: string): string | null {
  return (
    /^([A-Z]{2,6})-(?=[A-Z]{1,3}-?(?:\d|SEC|SV|TEL))/.exec(sheet)?.[1] ?? null
  );
}

export const UNRESOLVED_SECTION = "UNRESOLVED – REVIEW CLASSIFICATION";

export type Classification = {
  section: string;
  basis: "system" | "trade" | "scope" | "csi" | "description" | "none";
  resolved: boolean;
  why: string;
};

type Classifiable = Pick<BidLine, "trade" | "scope" | "description" | "unit"> &
  Partial<Pick<BidLine, "csi" | "csiFromSpecs" | "system">>;

const SYSTEM_SECTION: Record<string, string> = {
  lighting_fixture: "LIGHTING FIXTURES",
  lighting_control: "LIGHTING CONTROLS",
  data_network: "LOW VOLTAGE SYSTEM",
  access_control: "SECURITY SYSTEM",
  security: "SECURITY SYSTEM",
  fire_alarm: "FIRE ALARM SYSTEM",
  audio_visual: "AUDIO/VISUAL",
  wiring_device: "WIRING DEVICES",
  permanent_equipment: "EQUIPMENT",
  temporary_work: "TEMPORARY POWER ALLOWANCES",
};

/** CSI families that discriminate systems (only when read from the specs). */
function csiSection(csi: string): string | null {
  const d = csi.replace(/\D/g, "");
  if (/^015/.test(d)) return "TEMPORARY POWER ALLOWANCES";
  if (/^2632/.test(d)) return "EQUIPMENT";
  if (/^2609/.test(d)) return "LIGHTING CONTROLS";
  if (/^265/.test(d)) return "LIGHTING FIXTURES";
  if (/^2813/.test(d) || /^281[0-9]/.test(d) || /^282/.test(d))
    return "SECURITY SYSTEM";
  if (/^283|^2846/.test(d)) return "FIRE ALARM SYSTEM";
  if (/^274/.test(d)) return "AUDIO/VISUAL";
  if (/^27/.test(d)) return "LOW VOLTAGE SYSTEM";
  return null;
}

/**
 * Section of an estimate line. Explicit system fields and definition context
 * win; spec CSI next; description rules are a discriminating fallback; with
 * no evidence the line stays UNRESOLVED instead of being guessed.
 */
export function classifyLine(l: Classifiable): Classification {
  const d = l.description.toUpperCase();
  const sys = l.system ? SYSTEM_SECTION[l.system] : undefined;
  if (sys)
    return {
      section: sys,
      basis: "system",
      resolved: true,
      why: `system: ${l.system}`,
    };
  if (
    l.trade === "theatrical" ||
    l.trade === "rigging" ||
    /THEAT|STAGE|DMX|CHROMA|SOURCE ?4|FRESNEL|FOS ?4/.test(d)
  )
    return {
      section: "THEATRE",
      basis: "trade",
      resolved: true,
      why: `trade ${l.trade}`,
    };
  if (l.scope === "remove" || l.scope === "relocate" || l.scope === "reinstall")
    return {
      section: "DEMOLITION, RELOCATION & RE-INSTALLATION",
      basis: "scope",
      resolved: true,
      why: `work action ${l.scope}`,
    };
  if (l.csi && l.csiFromSpecs) {
    const c = csiSection(l.csi);
    if (c)
      return {
        section: c,
        basis: "csi",
        resolved: true,
        why: `spec section ${l.csi}`,
      };
  }
  const by = (section: string, why: string): Classification => ({
    section,
    basis: "description",
    resolved: true,
    why,
  });
  const generator = /GENERATOR|\bGENSET\b/.test(d);
  if (/TEMPORARY|\bTEMP\.? POWER|RENTAL|PORTABLE GENERATOR/.test(d))
    return by("TEMPORARY POWER ALLOWANCES", "temporary work");
  if (generator) return by("EQUIPMENT", "permanent generator");
  if (/WIRELESS ACCESS POINT|\bWAP\b|\bWI-?FI\b/.test(d))
    return by("LOW VOLTAGE SYSTEM", "wireless access point (data/network)");
  if (
    /SMOKE|STROBE|PULL STATION|FIRE ALARM|HEAT DET|HORN|FACP|ANNUNCIAT|DOOR RELEASE|DOOR HOLDER/.test(
      d,
    )
  )
    return by("FIRE ALARM SYSTEM", "fire alarm device");
  if (
    /CARD (READER|ACCESS)|ACCESS CONTROL|PROX(IMITY)? READER|DOOR STRIKE|ELECTRIC STRIKE|MAG(NETIC)? LOCK|REQUEST[- ]TO[- ]EXIT|\bREX\b|KEYPAD|DOOR CONTACT|\bPIM\b/.test(
      d,
    )
  )
    return by("SECURITY SYSTEM", "access control");
  if (/CAMERA|\bCCTV\b|MOTION DET|INTRUSION|INTERCOM|\bPIR\b/.test(d))
    return by("SECURITY SYSTEM", "security");
  if (
    l.trade === "av" ||
    /SPEAKER|CLOCK|DISPLAY|PROJECTOR|SCREEN|TELEVISION|\bAV\b|AUDIO|INTERACTIVE/.test(
      d,
    )
  )
    return by("AUDIO/VISUAL", "audio/visual");
  if (/\bDATA\b|CAT ?6|NETWORK|FIBER|\bTEL\b|TELE\/|TELECOM/.test(d))
    return by("LOW VOLTAGE SYSTEM", "data/network");
  if (
    /OCCUPANCY|VACANCY|DIMMER|PHOTOCELL|TIME ?CLOCK|LIGHTING CONTROL|DAYLIGHT|LOW[- ]VOLTAGE SWITCH|SENSOR/.test(
      d,
    ) &&
    !/DISCONNECT|SAFETY|MOTOR RATED/.test(d)
  )
    return by("LIGHTING CONTROLS", "lighting control");
  if (/FIXTURE|LUMINAIRE|\bEXIT\b|DOWNLIGHT|\bLED\b|TROFFER/.test(d))
    return by("LIGHTING FIXTURES", "luminaire");
  if (/SWITCH(?!BOARD|GEAR)/.test(d) && !/DISCONNECT|SAFETY|TRANSFER/.test(d)) {
    if (/LIGHT/.test(d))
      return by("LIGHTING CONTROLS", "switch controlling lighting");
    if (
      /SINGLE[- ]POLE|\b3[- ]WAY\b|\b4[- ]WAY\b|TOGGLE|WALL SWITCH|MOTOR RATED/.test(
        d,
      )
    )
      return by("WIRING DEVICES", "wiring switch");
    return {
      section: UNRESOLVED_SECTION,
      basis: "none",
      resolved: false,
      why: "switch with no context to tell lighting control from wiring device",
    };
  }
  if (/RECEPTACLE|GFCI|\bGFI\b|FLOOR BOX/.test(d))
    return by("WIRING DEVICES", "wiring device");
  if (/SWITCHBOARD|DISTRIBUTION BOARD|\bMDP\b|\bMSB\b|TRANSFORMER/.test(d))
    return by("DISTRIBUTION", "distribution");
  if (/PANELBOARD|PANEL\b/.test(d) && !/ACCESS PANEL/.test(d))
    return by("PANELS", "panelboard");
  if (/BREAKER/.test(d)) return by("BREAKERS", "breaker");
  if (/DISCONNECT|SAFETY SWITCH/.test(d))
    return by("DISCONNECT SWITCHES", "disconnect");
  if (/GROUND/.test(d)) return by("GROUNDING", "grounding");
  if (/CONDUIT|\bEMT\b|\bRGS\b|\bPVC\b|LFMC|\bFMC\b/.test(d))
    return by("CONDUITS", "conduit");
  if (/THHN|THWN|FEEDER|CONDUCTOR|#\d|MCM|KCMIL/.test(d))
    return by("CONDUCTORS", "conductor");
  if (/CONNECTION|HAND DRYER|DAMPER|\bRTU\b|\bAHU\b|EF-|PUMP/.test(d))
    return by("EQUIPMENT", "equipment connection");
  return {
    section: UNRESOLVED_SECTION,
    basis: "none",
    resolved: false,
    why: "no system, spec or description evidence",
  };
}

export function sectionOf(l: Classifiable): string {
  return classifyLine(l).section;
}

/** Splits one line into building-specific lines using its per-sheet counts. */
export function splitByBuilding(
  l: BidLine,
): { building: string; qty: number | null; sheets: string[] }[] {
  const by = new Map<string, { qty: number | null; sheets: string[] }>();
  const entries = Object.entries(l.perSheet);
  // Building known at aggregation (definition-level lines) wins.
  if (l.building)
    return [
      {
        building: l.building,
        qty: l.qty,
        sheets: entries.length
          ? entries.map(([s]) => s)
          : l.dwg.split(/,\s*/).filter(Boolean),
      },
    ];
  if (!entries.length) {
    const sheets = l.dwg.split(/,\s*/).filter(Boolean);
    const bs = [
      ...new Set(sheets.map((x) => buildingOfSheet(x) ?? "UNASSIGNED")),
    ];
    // a line without per-sheet counts can only be split if one building is named
    if (bs.length === 1) return [{ building: bs[0], qty: l.qty, sheets }];
    return [{ building: "UNASSIGNED", qty: l.qty, sheets }];
  }
  for (const [sheet, q] of entries) {
    const b = buildingOfSheet(sheet) ?? "UNASSIGNED";
    const cur = by.get(b) ?? { qty: 0, sheets: [] };
    cur.qty = cur.qty === null || q === null ? null : cur.qty + q;
    cur.sheets.push(sheet);
    by.set(b, cur);
  }
  return [...by.entries()].map(([building, v]) => ({ building, ...v }));
}

export function estimateLinesFromBid(bid: BidResult): EstimateLine[] {
  const out: EstimateLine[] = [];
  for (const l of bid.lines) {
    if (l.scope === "remain") continue;
    // An observation whose view scope could not be assigned stays out of
    // BASE (and out of any alternate) until assigned.
    const scope = l.viewScope
      ? l.viewScope
      : /SCOPE UNRESOLVED/.test(l.details)
        ? "UNRESOLVED"
        : scopeKey(scopeOf(`${l.details} ${l.notes.join(" ")}`));
    const cls = classifyLine(l);
    for (const part of splitByBuilding(l)) {
      out.push({
        id: `${l.id}@${part.building}`,
        trade: l.trade,
        category:
          l.category ??
          (l.system === "lighting_fixture"
            ? "lighting_fixture"
            : categoryOf({ trade: l.trade, description: l.description })),
        definitionKey: l.definition?.key ?? null,
        manufacturer: l.definition?.manufacturer ?? null,
        model: l.definition?.model ?? null,
        rateRef: l.costRef?.ref ?? null,
        awaitingQuote: l.awaitingQuote ?? null,
        qtyComplete: l.qtyAtLeast ? false : undefined,
        supply: l.supply,
        rating: l.rating ?? null,
        building: part.building,
        scope,
        section: cls.section,
        dwg: part.sheets.join(", ") || l.dwg,
        detail: l.details,
        csi: l.csi,
        description: l.description,
        qty: part.qty,
        unit: normalizeUnit(l.unit),
        waste: normalizeUnit(l.unit) === "FT" ? null : 0,
        materialRate: l.materialRate,
        hoursPerUnit: l.laborHours,
        // Installation is included; package supply awaiting a quote is
        // carried as typed `awaitingQuote`, never inferred from note text.
        responsibility: "included",
        status:
          part.qty === null
            ? "QUANTITY UNKNOWN"
            : l.qtyAtLeast
              ? "MINIMUM QUANTITY"
              : l.materialRate === null || l.laborHours === null
                ? "NO RATE"
                : "priced",
        source: [
          l.rateSource ? `rate: ${l.rateSource}` : "rate: none matched",
          l.definition
            ? `definition: ${l.definition.key}${l.definition.manufacturer ? ` · ${l.definition.manufacturer}` : ""}${l.definition.model ? ` ${l.definition.model}` : ""}`
            : "",
          cls.resolved
            ? `section: ${cls.why}`
            : `section UNRESOLVED: ${cls.why}`,
          ...l.notes,
        ]
          .filter(Boolean)
          .join(" · "),
      });
    }
  }
  return out;
}

/**
 * Settings for the estimate, read through the one settings contract. A value
 * is used only when it is a real saved/confirmed value; proposed defaults
 * and unresolved conflicts stay blank and say why.
 */
export function estimateSettingsFromBid(
  bid: BidResult,
  saved: unknown,
  buildings: { code: string; name: string; address: string }[],
): EstimateSettings {
  const st = adaptSettings(saved);
  const pick = (k: SettingKey) => calcInput(st.values[k]);
  const extra = (k: string) =>
    st.extra[k]
      ? calcInput(st.extra[k])
      : {
          value: null,
          source: "not stated in the documents and no estimator setting saved",
        };
  // Buildings come from the sheet index AND from the lines themselves, so a
  // priced line is never silently dropped from the workbook because its
  // building was not in the sheet index.
  const found = [
    ...new Set(
      [
        ...bid.index.map((x) => x.building),
        ...bid.lines.flatMap((l) => splitByBuilding(l).map((p) => p.building)),
      ].filter((b) => b && b !== "UNASSIGNED"),
    ),
  ] as string[];
  const list = buildings.length
    ? [
        ...buildings,
        ...found
          .filter((code) => !buildings.some((b) => b.code === code))
          .map((code) => ({
            code,
            name: code,
            address: "not in saved buildings — estimator to confirm",
          })),
      ]
    : found.map((code) => ({
        code,
        name: code,
        address: "not read — estimator to confirm",
      }));
  if (
    bid.lines.some((l) =>
      splitByBuilding(l).some((p) => p.building === "UNASSIGNED"),
    )
  )
    list.push({
      code: "UNASSIGNED",
      name: "Building not identified",
      address: "sheet building not read",
    });
  const altIds = [
    ...new Set(
      estimateLinesFromBid(bid)
        .map((l) => l.scope)
        .filter((s) => s !== "BASE" && s !== "UNRESOLVED"),
    ),
  ];
  return {
    projectName: bid.header.projectName ?? "Project name not read",
    addenda: bid.header.addendaReviewed ?? "not stated",
    date: bid.header.preparedDate,
    scopeLabel: "ELECTRICAL + LV + FA",
    laborRate: pick("laborRate"),
    prevailingWage: pick("prevailingWage"),
    materialTax: pick("materialTax"),
    laborTax: pick("laborTax"),
    overhead: pick("overhead"),
    profit: pick("profit"),
    profitBase: st.profitBase.value,
    bond: pick("bond"),
    allowance: pick("allowance"),
    mobilization: pick("mobilization"),
    subcontracts: pick("subcontracts"),
    bidSecurity: pick("bidSecurity"),
    supervisionPct: pick("supervisionPct"),
    manLoad: pick("manLoad"),
    workdayHours: extra("workdayHours"),
    buildings: list.map((b) => ({
      ...b,
      tab:
        b.code === "UNASSIGNED"
          ? "Electrical - Unassigned"
          : `Electrical - ${b.code === "CRES" ? "Cres" : b.code}`,
      materialTab:
        b.code === "UNASSIGNED"
          ? "Material List - Unassigned"
          : `Material List - ${b.code === "CRES" ? "Cres" : b.code}`,
      area: extra(`area_${b.code}`),
    })),
    alternates: altIds.map((id) => {
      const a = bid.alternates.find((x) => x.label.toUpperCase().includes(id));
      return {
        id,
        label: a ? `${id} — ${a.description}` : `ALTERNATE ${id}`,
        semantics: a?.kind ?? "unknown",
      };
    }),
    blockers: bid.blockers ?? [],
  };
}
