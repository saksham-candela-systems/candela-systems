/**
 * The contractor "Estimate" layout of the Job Costing sheet.
 *
 * One line = qty × ($/unit material) + qty × (unit HOURS) × labour rate.
 * Unit hours are hours per unit, never dollars. Every computed figure is
 * `null` when an input it needs is missing — a blank cell, never $0.00.
 *
 * Lines are grouped per tab (Electrical, Fire Alarm, Communications) into
 * CSI division > section > sub-group. The same item under two sections stays
 * two lines: nothing is ever merged across sections. Each tab ends with its
 * subtotal, the user's markup lines (explicit basis, none seeded) and the tab
 * total; the grand total is the sum of the tab totals.
 */

export const ESTIMATE_TABS = [
  "electrical",
  "fire_alarm",
  "communications",
] as const;
export type EstimateTab = (typeof ESTIMATE_TABS)[number];

export const TAB_LABEL: Record<EstimateTab, string> = {
  electrical: "Electrical",
  fire_alarm: "Fire Alarm",
  communications: "Communications",
};

export const ESTIMATE_UNITS = ["EA", "LF", "SF", "CY", "LS"] as const;
export type EstimateUnit = (typeof ESTIMATE_UNITS)[number];

export type RateStatus =
  | "matched"
  | "ambiguous"
  | "unmatched"
  | "manual"
  | "placeholder";

export const RATE_STATUS_LABEL: Record<RateStatus, string> = {
  matched: "Matched",
  ambiguous: "Ambiguous",
  unmatched: "Unmatched",
  manual: "Manual",
  placeholder: "Placeholder",
};

export type MarkupBasis = "material" | "labor" | "subtotal" | "running";
export type MarkupKind =
  | "overhead"
  | "profit"
  | "tax"
  | "bond"
  | "contingency"
  | "other";

export const MARKUP_BASIS_LABEL: Record<MarkupBasis, string> = {
  material: "of material",
  labor: "of labor $",
  subtotal: "of tab subtotal",
  running: "of subtotal + markups above",
};

export type EstimateMarkup = {
  id: string;
  tab: EstimateTab;
  kind: MarkupKind;
  label: string;
  basis: MarkupBasis;
  /** Percentage as typed (10 = 10%). Null = not entered yet → contributes nothing. */
  pct: number | null;
  /** Raw arithmetic entry of `pct` ("10+5"); the server evaluates it. */
  pctRaw?: string | null;
};

/** The inputs of one estimate line. `null` = not entered. */
export type EstimateInputs = {
  qty: number | null;
  matUnit: number | null;
  unitHours: number | null;
};

export type LineMaths = {
  totalMat: number | null;
  totalHrs: number | null;
  laborDollars: number | null;
  lineTotal: number | null;
  /** Some part of the line total is missing (material, hours or rate). */
  partial: boolean;
};

const finite = (n: number | null | undefined): n is number =>
  typeof n === "number" && Number.isFinite(n);

export const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/**
 * Line maths. A blank labour rate shows hours only (Labor $ blank). The line
 * total adds whatever money is known and is flagged `partial` when a piece
 * is missing, so a subtotal never hides known cost and never invents $0.
 */
export function lineMaths(
  i: EstimateInputs,
  laborRate: number | null,
): LineMaths {
  const totalMat =
    finite(i.qty) && finite(i.matUnit) ? round2(i.qty * i.matUnit) : null;
  const totalHrs =
    finite(i.qty) && finite(i.unitHours) ? round4(i.qty * i.unitHours) : null;
  const rate = finite(laborRate) && laborRate > 0 ? laborRate : null;
  const laborDollars =
    totalHrs !== null && rate !== null ? round2(totalHrs * rate) : null;
  const hasLabour = totalHrs !== null;
  const lineTotal =
    totalMat === null && laborDollars === null
      ? null
      : round2((totalMat ?? 0) + (laborDollars ?? 0));
  const partial =
    lineTotal !== null &&
    (totalMat === null || !hasLabour || laborDollars === null);
  return { totalMat, totalHrs, laborDollars, lineTotal, partial };
}

// ─── Lines ─────────────────────────────────────────────────────────────────

/** The fields of a sheet row the estimate reads (a subset of DraftGridRow). */
export type EstimateSourceRow = {
  id: string;
  description: string;
  qty: number | null;
  unit?: string;
  materialCost: number;
  laborMinutes: number;
  unresolvedRates?: string;
  /** Raw arithmetic entries ("1+1") beside the evaluated numbers. */
  cellInputs?: { qty?: string; matUnit?: string; unitHours?: string };
  drawingSource?: string;
  csi?: string | null;
  dwg?: string | null;
  details?: string | null;
  calcText?: string | null;
  rateSource?: string | null;
  rateStatus?: RateStatus | null;
  tab?: EstimateTab | null;
  sectionPath?: string | null;
  itemKind?: "fixture" | "equipment";
  /**
   * For a row written by the retired retrofit layout (no `tab` yet): the
   * line total its stored pricing produces (labor + material sell +
   * recycling + misc). Shown instead of the estimate maths so the project
   * keeps its stored total until someone edits the row.
   */
  legacyLineTotal?: number | null;
};

export type EstimateLine = {
  id: string;
  index: number;
  tab: EstimateTab;
  division: string;
  section: string;
  subgroup: string | null;
  csi: string | null;
  dwg: string | null;
  description: string;
  details: string | null;
  qty: number | null;
  calcText: string | null;
  unit: string;
  matUnit: number | null;
  unitHours: number | null;
  rateSource: string | null;
  rateStatus: RateStatus | null;
  hasEvidence: boolean;
  /** Still priced by the retired retrofit layout (until edited). */
  legacy: boolean;
  maths: LineMaths;
};

function unresolved(row: EstimateSourceRow, field: string): boolean {
  return (row.unresolvedRates ?? "").split(",").includes(field);
}

/** $/unit material and unit HOURS of a sheet row (blank when unresolved). */
export function rowInputs(row: EstimateSourceRow): EstimateInputs {
  return {
    qty: finite(row.qty) ? row.qty : null,
    matUnit: unresolved(row, "materialCost")
      ? null
      : finite(row.materialCost)
        ? row.materialCost
        : null,
    unitHours: unresolved(row, "laborMinutes")
      ? null
      : finite(row.laborMinutes)
        ? round4(row.laborMinutes / 60)
        : null,
  };
}

export function isEstimateTab(v: unknown): v is EstimateTab {
  return (ESTIMATE_TABS as readonly string[]).includes(v as string);
}

export function toEstimateLines(
  rows: EstimateSourceRow[],
  laborRate: number | null,
): EstimateLine[] {
  return rows.map((row, index) => {
    const inputs = rowInputs(row);
    const legacy = !isEstimateTab(row.tab);
    const tab = isEstimateTab(row.tab) ? row.tab : "electrical";
    const maths = lineMaths(inputs, laborRate);
    if (legacy && typeof row.legacyLineTotal === "number") {
      maths.lineTotal = round2(row.legacyLineTotal);
      maths.partial = false;
    }
    const place = placeLine({
      tab,
      csi: row.csi ?? null,
      sectionPath: row.sectionPath ?? null,
      description: row.description,
    });
    return {
      id: row.id,
      index,
      tab,
      ...place,
      csi: row.csi ?? place.csi,
      dwg: row.dwg ?? null,
      description: row.description,
      details: row.details ?? null,
      qty: inputs.qty,
      calcText: row.calcText ?? null,
      unit: (row.unit ?? "EA").toUpperCase(),
      matUnit: inputs.matUnit,
      unitHours: inputs.unitHours,
      rateSource: row.rateSource ?? null,
      rateStatus: row.rateStatus ?? null,
      hasEvidence: !!row.drawingSource,
      legacy,
      maths,
    };
  });
}

// ─── CSI placement ─────────────────────────────────────────────────────────

type CsiRule = { test: RegExp; csi: string; title: string };

/** Keyword → CSI section. Order matters: the first match wins. */
const CSI_RULES: Record<EstimateTab, CsiRule[]> = {
  electrical: [
    {
      test: /\bswitchboard|\bswitchgear/i,
      csi: "26 24 13",
      title: "Switchboards",
    },
    {
      test: /\bpanel ?board|\bpanel\b|\bmdp\b|\bdistribution panel|\blighting panel/i,
      csi: "26 24 16",
      title: "Panelboards",
    },
    {
      test: /\bmeter|\btrans-?s\b|\bct cabinet/i,
      csi: "26 27 13",
      title: "Electricity Metering",
    },
    {
      test: /\btransformer/i,
      csi: "26 22 00",
      title: "Low-Voltage Transformers",
    },
    {
      test: /\bdisconnect|\bsafety switch|\bbreaker|\bmain c(ircui)?t\.? breaker/i,
      csi: "26 28 00",
      title: "Overcurrent Protective Devices",
    },
    {
      test: /\bsurge|\bspd\b|\btvss/i,
      csi: "26 43 13",
      title: "Surge Protective Devices",
    },
    {
      test: /\bground(ing)?\b|\bbonding|\bground rod|\bground bar|\bcounterpoise|\belectrode/i,
      csi: "26 05 26",
      title: "Grounding and Bonding",
    },
    {
      test: /\bconduit|\bemt\b|\brmc\b|\bpvc\b|\braceway|\bcdt\b/i,
      csi: "26 05 33",
      title: "Raceways and Boxes",
    },
    {
      test: /\bjunction box|\bpull box|\bend box|\bboxes?\b/i,
      csi: "26 05 33",
      title: "Raceways and Boxes",
    },
    {
      test: /\bfeeder|\bconductor|\bwire\b|\bcable\b|\bkcmil|\bmcm\b|\bawg\b|\bthhn|\bxhhw|\bthw/i,
      csi: "26 05 19",
      title: "Low-Voltage Conductors and Cables",
    },
    {
      test: /\breceptacle|\boutlet|\bswitch\b|\bdimmer|\bgfci|\bwiring device|\boccupancy sensor/i,
      csi: "26 27 26",
      title: "Wiring Devices",
    },
    {
      test: /\bemergency|\bexit sign|\bexit\b/i,
      csi: "26 52 00",
      title: "Safety Lighting",
    },
    {
      test: /\bexterior|\boutdoor|\blandscape|\bpole light|\bbollard|\bsite light/i,
      csi: "26 56 00",
      title: "Exterior Lighting",
    },
    {
      test: /\bled\b|\blight|\bluminaire|\bfixture|\bdownlight|\btroffer|\bfixture|\blamp|\bchandelier|\bsconce|\bvanity/i,
      csi: "26 51 00",
      title: "Interior Lighting",
    },
    {
      test: /\bheat pump|\berv\b|\bhvac|\bmotor|\bequipment connection|\bpump\b|\bfan\b|\bunit heater|\bcondensing/i,
      csi: "26 05 00",
      title: "Equipment Connections",
    },
  ],
  fire_alarm: [
    {
      test: /\bfacp\b|\bcontrol panel|\bannunciator|\bfire alarm panel|\bnac\b|\bpower supply/i,
      csi: "28 46 11",
      title: "Fire Alarm Control Equipment",
    },
    {
      test: /\bsmoke|\bheat detector|\bduct detector|\bco\b|\bcarbon monoxide|\bdetector/i,
      csi: "28 46 21",
      title: "Initiating Devices — Detectors",
    },
    {
      test: /\bpull station|\bmanual station|\bflow switch|\btamper|\bmonitor module|\bcontrol module|\brelay/i,
      csi: "28 46 21",
      title: "Initiating Devices — Modules and Stations",
    },
    {
      test: /\bhorn|\bstrobe|\bspeaker|\bchime|\bbell|\bnotification/i,
      csi: "28 46 31",
      title: "Notification Appliances",
    },
    {
      test: /\bwire\b|\bcable\b|\bconduit|\bfplr?\b/i,
      csi: "28 05 13",
      title: "Conductors and Cables",
    },
  ],
  communications: [
    {
      test: /\brack|\bpatch panel|\bcabinet|\bground bar|\btgb\b|\btmgb\b/i,
      csi: "27 11 00",
      title: "Communications Equipment Rooms",
    },
    {
      test: /\bcable\b|\bcat ?6|\bcat ?5|\bfiber|\bbackbone|\bconduit|\bsleeve/i,
      csi: "27 10 00",
      title: "Structured Cabling",
    },
    {
      test: /\bdata|\bvoice|\btelecom|\boutlet|\bjack|\bwap\b|\bwireless|\bphone/i,
      csi: "27 15 00",
      title: "Communications Horizontal Cabling — Outlets",
    },
    {
      test: /\bcamera|\bcctv|\bsecurity|\baccess control|\bcard reader|\bintercom|\bdoor/i,
      csi: "28 10 00",
      title: "Access Control and Surveillance",
    },
  ],
};

const DIVISION_TITLE: Record<string, string> = {
  "26": "26 — Electrical",
  "27": "27 — Communications",
  "28": "28 — Electronic Safety and Security",
};

const TAB_DIVISION: Record<EstimateTab, string> = {
  electrical: "26",
  fire_alarm: "28",
  communications: "27",
};

/** "260519" / "26 05 19" / "26-05-19.13" → "26 05 19". */
export function normaliseCsi(csi: string | null | undefined): string | null {
  if (!csi) return null;
  const d = csi.replace(/[^\d]/g, "");
  if (d.length < 2) return null;
  const p = d.padEnd(6, "0").slice(0, 6);
  return `${p.slice(0, 2)} ${p.slice(2, 4)} ${p.slice(4, 6)}`;
}

/** The CSI section an item belongs to, from its description and tab. */
export function csiForItem(
  description: string,
  tab: EstimateTab,
): { csi: string; title: string } | null {
  for (const rule of CSI_RULES[tab] ?? []) {
    if (rule.test.test(description))
      return { csi: rule.csi, title: rule.title };
  }
  return null;
}

const SECTION_SEP = " > ";

/** Division / section / sub-group of a line. */
export function placeLine(input: {
  tab: EstimateTab;
  csi: string | null;
  sectionPath: string | null;
  description: string;
}): {
  division: string;
  section: string;
  subgroup: string | null;
  csi: string | null;
} {
  if (input.sectionPath?.trim()) {
    const [a, b, c] = input.sectionPath.split(SECTION_SEP).map((s) => s.trim());
    // A path with one part is a section under the tab's division.
    if (!b) {
      const code = normaliseCsi(a) ?? normaliseCsi(input.csi);
      const div = code?.slice(0, 2) ?? TAB_DIVISION[input.tab];
      return {
        division: DIVISION_TITLE[div] ?? `${div} — Division ${div}`,
        section: a,
        subgroup: null,
        csi: code,
      };
    }
    return {
      division: a,
      section: b,
      subgroup: c || null,
      csi: normaliseCsi(input.csi),
    };
  }
  const code = normaliseCsi(input.csi);
  const rule = csiForItem(input.description, input.tab);
  const csi = code ?? rule?.csi ?? null;
  const div = csi?.slice(0, 2) ?? TAB_DIVISION[input.tab];
  const section = rule
    ? `${csi === rule.csi ? rule.csi : (csi ?? rule.csi)} ${rule.title}`
    : csi
      ? `${csi}`
      : "Unassigned items";
  return {
    division: DIVISION_TITLE[div] ?? `${div} — Division ${div}`,
    section,
    subgroup: null,
    csi,
  };
}

/** The section path to store for a line placed by `placeLine`. */
export function sectionPathFor(p: {
  division: string;
  section: string;
  subgroup: string | null;
}): string {
  return [p.division, p.section, p.subgroup].filter(Boolean).join(SECTION_SEP);
}

// ─── Totals ────────────────────────────────────────────────────────────────

export type Money = {
  mat: number;
  hrs: number;
  labor: number;
  total: number;
};

const zero = (): Money => ({ mat: 0, hrs: 0, labor: 0, total: 0 });

function add(a: Money, m: LineMaths): Money {
  return {
    mat: round2(a.mat + (m.totalMat ?? 0)),
    hrs: round4(a.hrs + (m.totalHrs ?? 0)),
    labor: round2(a.labor + (m.laborDollars ?? 0)),
    total: round2(a.total + (m.lineTotal ?? 0)),
  };
}

export type SubgroupNode = {
  key: string;
  title: string;
  lines: EstimateLine[];
  totals: Money;
};

export type SectionNode = {
  key: string;
  title: string;
  /** Lines directly under the section, then its sub-groups. */
  lines: EstimateLine[];
  subgroups: SubgroupNode[];
  totals: Money;
};

export type DivisionNode = {
  key: string;
  title: string;
  sections: SectionNode[];
  totals: Money;
};

export type MarkupLine = EstimateMarkup & {
  amount: number | null;
  base: number;
};

export type TabNode = {
  tab: EstimateTab;
  divisions: DivisionNode[];
  lineCount: number;
  subtotal: Money;
  markups: MarkupLine[];
  markupTotal: number;
  total: number;
};

export type EstimateTotals = {
  tabs: TabNode[];
  grandTotal: number;
  grandMat: number;
  grandHrs: number;
  grandLabor: number;
};

/** Markup amounts for a tab, in order; each has an explicit basis. */
export function applyMarkups(
  subtotal: Money,
  markups: EstimateMarkup[],
): { lines: MarkupLine[]; total: number } {
  let running = subtotal.total;
  let sum = 0;
  const lines = markups.map((m) => {
    const base =
      m.basis === "material"
        ? subtotal.mat
        : m.basis === "labor"
          ? subtotal.labor
          : m.basis === "subtotal"
            ? subtotal.total
            : running;
    const amount = finite(m.pct) ? round2((base * m.pct) / 100) : null;
    if (amount !== null) {
      sum = round2(sum + amount);
      running = round2(running + amount);
    }
    return { ...m, base, amount };
  });
  return { lines, total: sum };
}

export function buildEstimate(
  lines: EstimateLine[],
  markups: EstimateMarkup[],
): EstimateTotals {
  const tabs: TabNode[] = ESTIMATE_TABS.map((tab) => {
    const tabLines = lines.filter((l) => l.tab === tab);
    const divisions = new Map<string, DivisionNode>();
    for (const l of tabLines) {
      let div = divisions.get(l.division);
      if (!div) {
        div = {
          key: `${tab}|${l.division}`,
          title: l.division,
          sections: [],
          totals: zero(),
        };
        divisions.set(l.division, div);
      }
      let sec = div.sections.find((s) => s.title === l.section);
      if (!sec) {
        sec = {
          key: `${div.key}|${l.section}`,
          title: l.section,
          lines: [],
          subgroups: [],
          totals: zero(),
        };
        div.sections.push(sec);
      }
      if (l.subgroup) {
        let sg = sec.subgroups.find((g) => g.title === l.subgroup);
        if (!sg) {
          sg = {
            key: `${sec.key}|${l.subgroup}`,
            title: l.subgroup,
            lines: [],
            totals: zero(),
          };
          sec.subgroups.push(sg);
        }
        sg.lines.push(l);
        sg.totals = add(sg.totals, l.maths);
      } else {
        sec.lines.push(l);
      }
      sec.totals = add(sec.totals, l.maths);
      div.totals = add(div.totals, l.maths);
    }
    const sortedDivs = [...divisions.values()].sort((a, b) =>
      a.title.localeCompare(b.title),
    );
    for (const d of sortedDivs)
      d.sections.sort((a, b) => a.title.localeCompare(b.title));
    const subtotal = tabLines.reduce((acc, l) => add(acc, l.maths), zero());
    const m = applyMarkups(
      subtotal,
      markups.filter((x) => x.tab === tab),
    );
    return {
      tab,
      divisions: sortedDivs,
      lineCount: tabLines.length,
      subtotal,
      markups: m.lines,
      markupTotal: m.total,
      total: round2(subtotal.total + m.total),
    };
  });
  return {
    tabs,
    grandTotal: round2(tabs.reduce((s, t) => s + t.total, 0)),
    grandMat: round2(tabs.reduce((s, t) => s + t.subtotal.mat, 0)),
    grandHrs: round4(tabs.reduce((s, t) => s + t.subtotal.hrs, 0)),
    grandLabor: round2(tabs.reduce((s, t) => s + t.subtotal.labor, 0)),
  };
}

export function parseMarkups(raw: string | null | undefined): EstimateMarkup[] {
  try {
    const v = JSON.parse(raw ?? "[]") as EstimateMarkup[];
    return Array.isArray(v)
      ? v.filter(
          (m) => m && isEstimateTab(m.tab) && typeof m.label === "string",
        )
      : [];
  } catch {
    return [];
  }
}

// ─── Parsing ───────────────────────────────────────────────────────────────

/** "$1,234.50", "11.00", "(12)" → number; anything else → null. */
export function parseNumberCell(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s || s === "-" || s === "—") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$,\s]/g, "").replace(/(hrs?|hours?)$/i, "");
  if (!/^-?\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

export function normaliseUnit(v: string | null | undefined): string | null {
  const u = (v ?? "").trim().toUpperCase().replace(/\./g, "");
  if (!u) return null;
  const alias: Record<string, string> = {
    EACH: "EA",
    E: "EA",
    PC: "EA",
    PCS: "EA",
    FT: "LF",
    LFT: "LF",
    SQFT: "SF",
    LOT: "LS",
    LUMP: "LS",
  };
  const c = alias[u] ?? u;
  return (ESTIMATE_UNITS as readonly string[]).includes(c) ? c : null;
}
