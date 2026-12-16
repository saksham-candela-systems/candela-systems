/**
 * Bid takeoff result → building-separated estimate lines and settings for
 * the five-sheet workbook. Lines are split by the building of each sheet in
 * their per-sheet counts, so AMS and CRES quantities never merge.
 */
import type { BidLine, BidResult } from "../bid/types";
import type { LightingSettings } from "../lighting/types";
import { normalizeUnit } from "./quantities";
import { scopeKey, scopeOf } from "./stated";
import type { EstimateLine, EstimateSettings } from "./workbook";

export function buildingOfSheet(sheet: string): string | null {
  return (
    /^([A-Z]{2,6})-(?=[A-Z]{1,3}-?(?:\d|SEC|SV|TEL))/.exec(sheet)?.[1] ?? null
  );
}

export function sectionOf(
  l: Pick<BidLine, "trade" | "scope" | "description" | "unit">,
): string {
  const d = l.description.toUpperCase();
  if (
    l.trade === "theatrical" ||
    l.trade === "rigging" ||
    /THEAT|STAGE|DMX|CHROMA|SOURCE ?4|FRESNEL|FOS ?4/.test(d)
  )
    return "THEATRE";
  if (l.scope === "remove" || l.scope === "relocate" || l.scope === "reinstall")
    return "DEMOLITION, RELOCATION & RE-INSTALLATION";
  if (/TEMPORARY|GENERATOR/.test(d)) return "TEMPORARY POWER ALLOWANCES";
  if (
    /SMOKE|STROBE|PULL STATION|FIRE ALARM|HEAT DET|HORN|FACP|ANNUNCIAT|DOOR RELEASE|DOOR HOLDER/.test(
      d,
    )
  )
    return "FIRE ALARM SYSTEM";
  if (
    /CAMERA|CARD READER|DOOR CONTACT|MOTION DET|PIR\b|INTERCOM|KEYPAD|ACCESS|DOOR STRIKE|PIM/.test(
      d,
    )
  )
    return "SECURITY SYSTEM";
  if (
    /SPEAKER|CLOCK|DISPLAY|PROJECTOR|SCREEN|TELEVISION|\bAV\b|AUDIO|INTERACTIVE/.test(
      d,
    ) ||
    l.trade === "av"
  )
    return "AUDIO/VISUAL";
  if (/DATA|CAT ?6|WIRELESS|\bWAP\b|TEL\b|TELE\/|TELECOM/.test(d))
    return "LOW VOLTAGE SYSTEM";
  if (
    /SENSOR|SWITCH(?!BOARD)|DIMMER|PHOTOCELL|TIME ?CLOCK|LIGHTING CONTROL/.test(
      d,
    ) &&
    !/DISCONNECT|SAFETY|MOTOR RATED/.test(d)
  )
    return "LIGHTING CONTROLS";
  if (/FIXTURE|LUMINAIRE|EXIT|DOWNLIGHT|\bLED\b|TROFFER/.test(d))
    return "LIGHTING FIXTURES";
  if (/RECEPTACLE|GFCI|GFI|FLOOR BOX|MOTOR RATED/.test(d))
    return "WIRING DEVICES";
  if (/SWITCHBOARD|DISTRIBUTION BOARD|\bMDP\b|\bMSB\b|TRANSFORMER/.test(d))
    return "DISTRIBUTION";
  if (/PANELBOARD|PANEL\b/.test(d)) return "PANELS";
  if (/BREAKER/.test(d)) return "BREAKERS";
  if (/DISCONNECT|SAFETY SWITCH/.test(d)) return "DISCONNECT SWITCHES";
  if (/GROUND/.test(d)) return "GROUNDING";
  if (/CONDUIT|EMT|RGS|PVC|LFMC|FMC/.test(d)) return "CONDUITS";
  if (/THHN|THWN|FEEDER|CONDUCTOR|#\d|MCM|KCMIL/.test(d)) return "CONDUCTORS";
  if (/CONNECTION|EQUIPMENT|HAND DRYER|DAMPER|RTU|AHU|EF-|PUMP/.test(d))
    return "EQUIPMENT";
  return "MISCELLANEOUS";
}

/** Splits one line into building-specific lines using its per-sheet counts. */
export function splitByBuilding(
  l: BidLine,
): { building: string; qty: number | null; sheets: string[] }[] {
  const by = new Map<string, { qty: number | null; sheets: string[] }>();
  const entries = Object.entries(l.perSheet);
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
    const scope = scopeKey(scopeOf(`${l.details} ${l.notes.join(" ")}`));
    const quoted = l.notes.some((n) => /QUOTE/i.test(n));
    for (const part of splitByBuilding(l)) {
      out.push({
        building: part.building,
        scope,
        section: sectionOf(l),
        dwg: part.sheets.join(", ") || l.dwg,
        detail: l.details,
        csi: l.csi,
        description: l.description,
        qty: part.qty,
        unit: normalizeUnit(l.unit),
        waste: normalizeUnit(l.unit) === "FT" ? null : 0,
        materialRate: l.materialRate,
        hoursPerUnit: l.laborHours,
        responsibility: quoted ? "quoted" : "included",
        status:
          part.qty === null
            ? "QUANTITY UNKNOWN"
            : l.materialRate === null || l.laborHours === null
              ? "NO RATE"
              : "priced",
        source: [
          l.rateSource ? `rate: ${l.rateSource}` : "rate: none matched",
          ...l.notes,
        ].join(" · "),
      });
    }
  }
  return out;
}

const unknown = (why: string) => ({ value: null, source: why });

/**
 * Settings for the estimate. Nothing is taken from app defaults silently: a
 * rate is a value only when the estimator saved it, and its source says so.
 */
export function estimateSettingsFromBid(
  bid: BidResult,
  saved: Partial<LightingSettings> & {
    estimate?: Partial<Record<string, number>>;
  },
  buildings: { code: string; name: string; address: string }[],
): EstimateSettings {
  const est = saved.estimate ?? {};
  const pick = (k: string, label: string) =>
    typeof est[k] === "number"
      ? {
          value: est[k] as number,
          source: `estimator setting (${label}) — not stated in the documents`,
        }
      : unknown("not stated in the documents and no estimator setting saved");
  const labor =
    typeof saved.laborRatePerHour === "number" && "laborRatePerHour" in saved
      ? {
          value: saved.laborRatePerHour,
          source:
            "estimator setting saved on this takeoff — not stated in the documents",
        }
      : unknown(
          "no labor rate in the documents or saved settings (app default NOT used)",
        );
  const found = [
    ...new Set(bid.index.map((x) => x.building).filter(Boolean)),
  ] as string[];
  const list = buildings.length
    ? buildings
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
        .filter((s) => s !== "BASE"),
    ),
  ];
  return {
    projectName: bid.header.projectName ?? "Project name not read",
    addenda: bid.header.addendaReviewed ?? "not stated",
    date: bid.header.preparedDate,
    scopeLabel: "ELECTRICAL + LV + FA",
    laborRate: labor,
    prevailingWage: pick("prevailingWage", "prevailing wage"),
    materialTax: pick("materialTax", "material tax"),
    laborTax: pick("laborTax", "labor tax"),
    overhead: pick("overhead", "overhead"),
    profit: pick("profit", "profit"),
    profitBase: "direct",
    bond: pick("bond", "bond"),
    allowance: pick("allowance", "allowance"),
    mobilization: pick("mobilization", "mobilization"),
    subcontracts: pick("subcontracts", "subcontracts"),
    bidSecurity: pick("bidSecurity", "bid security"),
    supervisionPct: pick("supervisionPct", "supervision"),
    manLoad: pick("manLoad", "man load"),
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
      area: pick(`area_${b.code}`, `${b.code} area`),
    })),
    alternates: altIds.map((id) => {
      const a = bid.alternates.find((x) => x.label.toUpperCase().includes(id));
      return {
        id,
        label: a ? `${id} — ${a.description}` : `ALTERNATE ${id}`,
        semantics: a?.kind ?? "unknown",
      };
    }),
  };
}
