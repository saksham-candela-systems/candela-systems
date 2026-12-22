/**
 * Builds the multi-trade bid takeoff from page records and the lighting
 * result: sheet index, items per trade from legends/schedules, per-sheet
 * drawn counts on the latest issue, CSI sections from the specs, and the
 * open-item list. Pricing is applied separately (`applyCostBookRates`). Pure.
 */
import {
  normalizeType,
  parseProvideNotes,
  quantityTableFromItems,
} from "../est/stated";
import {
  pageScopes,
  type SystemKey,
  scopeForBox,
  scopeLabel as scopeLabelOf,
  systemCoverage,
  systemsOnPage,
} from "../evidence/scope";
import {
  mergePictureFeeders,
  pictureEquipmentObs,
} from "../evidence/deviceAdapter";
import { equipmentOn, mergeEquipment } from "../evidence/equipment";
import { resultBlockers } from "../est/readiness";
import { categoryOf } from "../itemCategory";
import {
  responsibilitiesIn,
  responsibilityConflicts,
} from "../evidence/responsibility";
import { compareSheets, markerCondition } from "../lighting/build";
import { toLines } from "../lighting/pageAnalysis";
import { UNTAGGED, issueStatus } from "../lighting/types";
import type {
  LightingResult,
  PackageFile,
  PageRecord,
  SheetIssue,
  TextItem,
} from "../lighting/types";
import {
  type Definition,
  definitionsOn,
  drawnDeviceNumbers,
  drawnHits,
  numberedDevicesOn,
} from "./extract";
import {
  disciplineOf,
  ENRICH_PREFIXES,
  expandItems,
  isDefinitionSheet,
  sheetPrefix,
  TRADES,
  type TradeDef,
  type TradeKey,
  tradeOfSheet,
} from "./trades";
import type {
  Alternate,
  BidHeader,
  BidLine,
  BidResult,
  IndexRow,
  ItemScope,
  SpecSection,
  UnreadablePage,
} from "./types";

// ─── helpers ───────────────────────────────────────────────────────────────

const pageOf = (pages: PageRecord[], s: { fileSha: string; page: number }) =>
  pages.find((p) => p.fileSha === s.fileSha && p.page === s.page);

export function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase())
    .replace(
      /\b(Av|Dmx|Led|Ptz|Cat|Wap|Vga|Dvi|Ac|Dc|Em|Gfci|Ul|Nema)\b/g,
      (w) => w.toUpperCase(),
    );
}

const ACTION: Record<ItemScope, string> = {
  new: "Furnish & Install",
  remove: "Remove Existing",
  relocate: "Relocate Existing",
  reinstall: "Remove & Reinstall Existing",
  remain: "Existing To Remain –",
};

export function describe(scope: ItemScope, what: string): string {
  return `${ACTION[scope]} ${what}`.replace(/\s+/g, " ").trim();
}

export function perSheetText(per: Record<string, number | null>): string {
  return Object.entries(per)
    .sort(([a], [b]) => compareSheets(a, b))
    .map(([s, n]) => `${s} ${n ?? "not read"}`)
    .join(", ");
}

export function sumPerSheet(per: Record<string, number | null>): number | null {
  const v = Object.values(per);
  if (!v.length || v.some((x) => x === null)) return null;
  return v.reduce<number>((a, x) => a + (x ?? 0), 0);
}

const isPlanTitle = (t: string | null) =>
  /\bPLANS?\b|\bRCP\b/i.test(t ?? "") &&
  !/ENLARGED|SECTIONS?\b|ELEVATION|DIAGRAM|SCHEDULES?\b|RISER|LEGEND/i.test(
    t ?? "",
  );
const isEnlargedTitle = (t: string | null) => /ENLARGED/i.test(t ?? "");
const isRemovalSheet = (sheet: string, title: string | null) =>
  /^(ED|TD|AD|MD|PD)$/.test(sheetPrefix(sheet)) || /REMOVAL/i.test(title ?? "");

/** Definition sheets: legends, symbol keys and schedules (not risers/diagrams). */
const isTradeDefinitionSheet = (t: string | null) =>
  isDefinitionSheet(t) &&
  (!/RISER|DIAGRAM/i.test(t ?? "") || /SCHEDULE/i.test(t ?? ""));

const LIGHTING_DEF =
  /LUMINAIRE|EXIT SIGN|EMERGENCY (WALL|CEILING) MOUNTED LIGHT|TRACK LIGHTING|DOWNLIGHT|WALL SCONCE/i;

/** Junk pairs from table headers ("CATWALK → AV EQUIPMENT"). */
export function plausibleDefinition(
  code: string,
  description: string,
): boolean {
  const letters = code.replace(/[^A-Z]/g, "");
  if (!/\d/.test(code) && letters.length >= 5) {
    // Long letter-only codes must read as an acronym of the description.
    const first = description.trim()[0]?.toUpperCase();
    if (first !== code[0]) return false;
  }
  if (/^\(?\d|^It is a violation|Beaver St|www\./i.test(description))
    return false;
  return true;
}

// ─── sheet index ───────────────────────────────────────────────────────────

export function sheetIndex(sheets: SheetIssue[]): IndexRow[] {
  const current = new Map(
    sheets.filter((s) => issueStatus(s) === "current").map((s) => [s.sheet, s]),
  );
  return sheets.map((s) => ({
    sheet: s.sheet,
    title: s.title,
    building: s.building ?? null,
    discipline: disciplineOf(s.sheet),
    trade: tradeOfSheet(s.sheet)?.key ?? null,
    issue: s.issue,
    fileName: s.fileName,
    page: s.page,
    status: issueStatus(s),
    supersededBy: s.superseded ? (current.get(s.sheet)?.issue ?? null) : null,
    revisionReason: s.revisionReason ?? null,
  }));
}

export function unreadablePages(pages: PageRecord[]): UnreadablePage[] {
  return pages
    .filter(
      (p) =>
        (p.fileKind === "drawings" || p.fileKind === "addendum") &&
        !p.sheet &&
        !p.hasText &&
        !p.drawingList,
    )
    .sort((a, b) => a.fileName.localeCompare(b.fileName) || a.page - b.page)
    .map((p) => ({
      fileName: p.fileName,
      page: p.page,
      reason: `No text layer and no readable sheet number${p.visionError ? ` (picture reader: ${p.visionError})` : ""}. Contents not taken off.`,
    }));
}

// ─── header ────────────────────────────────────────────────────────────────

const MONTHS =
  "January|February|March|April|May|June|July|August|September|October|November|December";

export function bidDateOf(text: string | null): string | null {
  if (!text) return null;
  const m = new RegExp(
    `(${MONTHS})\\s+(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s*,?\\s*(\\d{4})(?:\\s*(?:at)?\\s*(\\d{1,2}:\\d{2}\\s*[AP]\\.?M\\.?))?`,
    "i",
  ).exec(text);
  if (!m) return null;
  return `${titleCase(m[1])} ${m[2]}, ${m[3]}${m[4] ? ` ${m[4].replace(/[\s.]+/g, "").toUpperCase()}` : ""}`;
}

function header(
  lighting: LightingResult,
  files: PackageFile[],
  pages: PageRecord[],
  current: SheetIssue[],
  builtAt: string,
): BidHeader {
  const h = lighting.header;
  const sources: Record<string, string> = {};
  if (h.projectName && h.sources.projectName)
    sources.projectName = h.sources.projectName;
  const bidDate = bidDateOf(h.bidDate);
  if (bidDate && h.sources.bidDate) sources.bidDate = h.sources.bidDate;
  let client: string | null = null;
  for (const s of current) {
    if (!tradeOfSheet(s.sheet)) continue;
    const p = pageOf(pages, s);
    const hit = (p?.textItems ?? []).find((i) =>
      /^[A-Z][A-Z .'&-]*\b(SCHOOL DISTRICT|UNIVERSITY|COLLEGE|BOARD OF EDUCATION)$/.test(
        i[0].trim(),
      ),
    );
    if (hit) {
      client = titleCase(hit[0]);
      sources.client = `${s.sheet} title block (${s.fileName} p.${s.page})`;
      break;
    }
  }
  const addenda = files
    .filter((f) => f.kind === "addendum")
    .sort((a, b) => (a.addendumNo ?? 0) - (b.addendumNo ?? 0));
  const addendaReviewed = addenda.length
    ? addenda
        .map((f) =>
          f.addendumNo === null
            ? f.name
            : `Addendum ${String(f.addendumNo).padStart(2, "0")}`,
        )
        .join(", ")
    : null;
  if (addendaReviewed)
    sources.addendaReviewed = addenda.map((f) => f.name).join("; ");
  return {
    projectName: h.projectName,
    client,
    bidDate,
    addendaReviewed,
    preparedDate: builtAt.slice(0, 10),
    sources,
  };
}

// ─── specs ─────────────────────────────────────────────────────────────────

export function specSections(pages: PageRecord[]): SpecSection[] {
  const out = new Map<string, SpecSection>();
  const ordered = [...pages].sort(
    (a, b) =>
      Number(a.fileKind === "addendum") - Number(b.fileKind === "addendum") ||
      (a.addendumNo ?? 0) - (b.addendumNo ?? 0),
  );
  for (const p of ordered) {
    const s = p.specSection;
    if (!s || s.continued) continue;
    // Later issues (addenda) replace the section reference.
    out.set(s.number, {
      number: s.number,
      title: s.title,
      fileName: p.fileName,
      page: p.page,
    });
  }
  return [...out.values()].sort((a, b) => a.number.localeCompare(b.number));
}

const CSI_RULES: { re: RegExp; sections: string[] }[] = [
  {
    re: /SMOKE|HEAT DETECTOR|PULL STATION|NOTIFICATION|FIRE ALARM|SPEAKER|DOOR HOLD|SMOKE DAMPER|FAN SHUT|MONITOR MODULE|FLOW SWITCH|TAMPER|PRESSURE SWITCH|GAS DETECTOR|CARBON MONOXIDE/i,
    sections: ["2831", "2846"],
  },
  {
    re: /CARD READER|DOOR CONTACT|REQUEST TO EXIT/i,
    sections: ["2813", "2810"],
  },
  { re: /CAMERA|SURVEILLANCE/i, sections: ["2823", "2820"] },
  { re: /WIRELESS|ACCESS POINT/i, sections: ["2711", "2715", "2703"] },
  {
    re: /DATA|NETWORK|PATCH|CAT ?6/i,
    sections: ["2703", "2715", "2716", "2711"],
  },
  {
    re: /SWITCH|SENSOR|RECEPTACLE|DIMMER|CORD REEL/i,
    sections: ["262726"],
  },
  {
    re: /JUNCTION BOX|HAND ?HOLE|FLOOR BOX|DOG HOUSE|BOX$/i,
    sections: ["260540", "2605"],
  },
  { re: /HANGER|SUPPORT/i, sections: ["260529", "260190"] },
  {
    re: /LUMINAIRE|LIGHTING FIXTURE|FIXTURE TYPE/i,
    sections: ["2650", "2651"],
  },
  {
    re: /GENERATOR|METER|SHUNT|GROUND FAULT|PANEL ?BOARD/i,
    sections: ["2624", "2632"],
  },
];

export function csiFor(
  trade: TradeDef,
  description: string,
  scope: ItemScope,
  specs: SpecSection[],
): { number: string; title: string; fromSpecs: boolean } {
  const pool =
    trade.key === "electrical"
      ? specs.filter((x) => !/THEATRICAL/i.test(x.title))
      : specs;
  const find = (prefixes: string[]) => {
    for (const p of prefixes) {
      const s = pool.find((x) => x.number.startsWith(p));
      if (s) return { number: s.number, title: s.title, fromSpecs: true };
    }
    return null;
  };
  if (trade.key === "electrical") {
    if (scope !== "new") {
      const demo = find(["260015", "260505", "2605"]);
      if (demo && /DEMOLITION/i.test(demo.title)) return demo;
    }
    for (const r of CSI_RULES)
      if (r.re.test(description)) {
        const hit = find(r.sections);
        if (hit) return hit;
      }
    return (
      find(["260010", "260500"]) ?? { ...trade.defaultCsi, fromSpecs: false }
    );
  }
  const byTrade: Record<Exclude<TradeKey, "electrical">, string[]> = {
    av: /PROJECTION SCREEN/i.test(description) ? ["111320", "2741"] : ["2741"],
    rigging: ["110610", "1161", "1166"],
    theatrical: ["265000", "2656", "1161"],
  };
  return (
    find(byTrade[trade.key as Exclude<TradeKey, "electrical">]) ?? {
      ...trade.defaultCsi,
      fromSpecs: false,
    }
  );
}

// ─── alternates & allowances ───────────────────────────────────────────────

function specLines(pages: PageRecord[], prefix: string) {
  return pages
    .filter((p) => p.specSection?.number.startsWith(prefix) && p.textItems)
    .sort((a, b) => a.fileName.localeCompare(b.fileName) || a.page - b.page)
    .flatMap((p) =>
      toLines(expandItems(p.textItems)).map((l) => ({
        text: l
          .map((i) => i.str)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim(),
        src: `Spec ${p.specSection?.number}, ${p.fileName} p.${p.page}`,
      })),
    );
}

export function alternatesOf(pages: PageRecord[]): Alternate[] {
  const lines = specLines(pages, "0123");
  const out: Alternate[] = [];
  lines.forEach((l, i) => {
    const m =
      /^(?:[A-Z]\.\s*)?(ADD|DEDUCT)?\s*Alternate\s+No\.?\s*(\d+)\s*[–—:-]\s*(.+)$/i.exec(
        l.text,
      );
    if (!m) return;
    let desc = m[3];
    const next = lines[i + 1]?.text ?? "";
    if (
      next &&
      !/^[A-Z]\.\s|^\d+\.\s|ALTERNATES 0123/.test(next) &&
      desc.length < 120
    )
      desc = `${desc} ${next}`;
    out.push({
      label: `${m[1] ? titleCase(m[1]) : ""} Alternate No. ${m[2]}`.trim(),
      kind: m[1]
        ? m[1].toUpperCase() === "ADD"
          ? "add"
          : "deduct"
        : "unknown",
      description: desc.replace(/\s+/g, " ").trim(),
      source: l.src,
    });
  });
  return out;
}

export function allowancesOf(pages: PageRecord[]): (Alternate & {
  amount: number | null;
})[] {
  const lines = specLines(pages, "0121");
  const out: (Alternate & { amount: number | null })[] = [];
  let current = "";
  for (const l of lines) {
    const head = /Allowance\s+No\.?\s*(\d+)\s*[,:]?\s*(.*)$/i.exec(l.text);
    if (head)
      current = `Allowance No. ${head[1]}: ${head[2]}`.replace(/:\s*$/, "");
    const m =
      /^(?:\d+\.\s*)?(Contract No\.[^$]+?)\s*\$\s*([\d,]+(?:\.\d\d)?)\s*$/i.exec(
        l.text,
      );
    if (m && current)
      out.push({
        label: current.split(":")[0],
        kind: "unknown",
        description: `${current.replace(/^Allowance No\. \d+:\s*/, "")} — ${m[1].trim()}`,
        source: l.src,
        amount: Number(m[2].replace(/,/g, "")),
      });
  }
  return out;
}

// ─── items per trade ───────────────────────────────────────────────────────

type CodeInfo = {
  /** Definition scope + code: "AMS:E|D1". */
  key: string;
  code: string;
  /** Legend family the definition applies to ("AMS:E"). */
  family: string;
  building: string | null;
  descriptions: string[];
  /** Legend condition per description ("new", "existing", "demolish"). */
  descConditions: string[];
  defSheets: Set<string>;
  /** Drawing series the definition applies to (E for E/ED, T for T/TD). */
  families: Set<string>;
};

/** E and ED share the E legend; T and TD share the T legend. */
export function familyOf(sheet: string): string {
  const p = sheetPrefix(sheet);
  // Legends are scoped to their building: AMS-E001 never defines CRES symbols.
  const building =
    /^([A-Z]{2,6})-(?=[A-Z]{1,3}-?(?:\d|SEC|SV|TEL))/.exec(sheet)?.[1] ?? "";
  return `${building}:${/^[ET]D$/.test(p) ? p[0] : p}`;
}

const NOT_CODES_EXTRA = new Set(["GENERAL", "APRON", "CATWALK"]);
const NOT_AN_ITEM =
  /\bNOTE\b|SUBSCRIPT|INDICATES ZONE|INDIVIDUALLY|^SCHEDULE$|^LIGHTING FIXTURE$/i;

/** "AMS:E|D1" → "D1 (AMS)"; unscoped → "D1". */
function scopeLabel(defKey: string): string {
  const [fam, code] = [
    defKey.slice(0, defKey.indexOf("|")),
    defKey.slice(defKey.indexOf("|") + 1),
  ];
  const b = fam.slice(0, fam.indexOf(":"));
  return b ? `${code} (${b})` : code;
}

function pickDescription(c: CodeInfo, scope: ItemScope): string {
  const want =
    scope === "remove" || scope === "relocate" || scope === "reinstall"
      ? ["demolish", "existing"]
      : scope === "remain"
        ? ["existing"]
        : ["new"];
  for (const w of want) {
    const i = c.descConditions.indexOf(w);
    if (i >= 0) return c.descriptions[i];
  }
  const plain = c.descriptions.findIndex(
    (_, i) => c.descConditions[i] === "new",
  );
  return c.descriptions[plain >= 0 ? plain : 0];
}

const cleanWhat = (d: string) =>
  d
    .replace(/\bBEING REMOVED\b/i, "")
    .replace(/^EXISTING\s+/i, "")
    .replace(/,\s*[A-Z]+-\d\s*=.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

type TradeRead = {
  lines: BidLine[];
  openItems: string[];
  mismatches: string[];
};

function readTrade(
  trade: TradeDef,
  current: SheetIssue[],
  pages: PageRecord[],
  specs: SpecSection[],
  exclude: Set<string>,
  legendAbbrev: Record<string, string>,
): TradeRead {
  const openItems: string[] = [];
  const mismatches: string[] = [];
  const referenceOnly = new Set<string>();
  const mine = current.filter((s) => tradeOfSheet(s.sheet)?.key === trade.key);
  const itemsOf = (s: SheetIssue): TextItem[] =>
    expandItems(pageOf(pages, s)?.textItems);

  // 1) Legends and schedules.
  // Keyed by legend scope + code: AMS D1 and CRES D1 are different products.
  const codes = new Map<string, CodeInfo>();
  // FA / TS sheets with no legend of their own use the building's
  // electrical legend (FA devices are usually keyed on E001).
  const planFamily = (sheet: string) => {
    const f = familyOf(sheet);
    if (/:(FA|TS)$/.test(f) && ![...codes.values()].some((c) => c.family === f))
      return f.replace(/:(FA|TS)$/, ":E");
    return f;
  };
  const addDef = (code: string, desc: string, sheet: string, cond: string) => {
    const family = familyOf(sheet);
    const key = `${family}|${code}`;
    if (exclude.has(code)) return;
    const d = desc.replace(/\s+/g, " ").trim();
    if (NOT_AN_ITEM.test(d) || /XXX/.test(code) || NOT_CODES_EXTRA.has(code))
      return;
    // AV/theatrical keys repeat 120 V devices "for reference only".
    if (trade.key !== "electrical" && /120\s?VAC|RECEPTACLE FLUSH/i.test(d)) {
      referenceOnly.add(`${code} (${d})`);
      return;
    }
    let c = codes.get(key);
    if (!c) {
      c = {
        key,
        code,
        family,
        building: family.slice(0, family.indexOf(":")) || null,
        descriptions: [],
        descConditions: [],
        defSheets: new Set(),
        families: new Set(),
      };
      codes.set(key, c);
    }
    if (!c.descriptions.some((x) => x.toUpperCase() === d.toUpperCase())) {
      c.descriptions.push(d);
      c.descConditions.push(cond);
    }
    c.defSheets.add(sheet);
    c.families.add(family);
  };
  const defSheets = mine.filter(
    (s) =>
      isTradeDefinitionSheet(s.title) &&
      // Fixture and panel schedules belong to the lighting takeoff.
      !(
        trade.key === "electrical" &&
        (s.kind === "fixture_schedule" || s.kind === "panel_schedule")
      ),
  );
  const scheduleRows = new Map<string, Definition[]>();
  for (const s of defSheets) {
    const p = pageOf(pages, s);
    if (!p) continue;
    const defs = definitionsOn(itemsOf(s), {
      allowRoomLike: trade.key === "rigging" || trade.key === "theatrical",
    }).filter((d) => plausibleDefinition(d.code, d.description));
    for (const d of defs) {
      if (trade.key === "electrical" && LIGHTING_DEF.test(d.description))
        continue;
      addDef(d.code, d.description, s.sheet, "new");
      if (/SCHEDULE/i.test(s.title ?? ""))
        scheduleRows.set(d.code, [...(scheduleRows.get(d.code) ?? []), d]);
    }
    for (const v of p.legendSymbols ?? []) {
      if (LIGHTING_DEF.test(v.description)) continue;
      if (!/^\$?[A-Z]{1,4}\d{0,2}(?:-\d)?$/.test(v.tag)) continue;
      addDef(v.tag, v.description, s.sheet, v.condition);
      // Plans often print the base code ("WAP") for "WAP-1/2/3".
      const base = v.tag.replace(/-\d$/, "");
      if (base !== v.tag)
        addDef(base, v.description.split(/,/)[0], s.sheet, v.condition);
    }
    if (p.legendError)
      openItems.push(
        `${trade.tab}: legend on ${s.sheet} could not be picture-read (${p.legendError}). Symbols on it were not identified.`,
      );
  }

  /** Two meanings for one code in the SAME legend scope and condition. */
  const conflicting = (c: CodeInfo) =>
    new Set(c.descConditions).size < c.descConditions.length;
  const codesIn = (fam: string) =>
    new Set(
      [...codes.values()].filter((c) => c.family === fam).map((c) => c.code),
    );
  // Keyed by building: AMS device 103 and CRES device 103 are different devices.
  const deviceType = new Map<string, string>();
  const devKey = (b: string | null | undefined, no: string) =>
    `${b ?? ""}#${no}`;
  for (const s of defSheets)
    for (const d of numberedDevicesOn(itemsOf(s), codesIn(planFamily(s.sheet))))
      if (!deviceType.has(devKey(s.building, d.no)))
        deviceType.set(
          devKey(s.building, d.no),
          `${planFamily(s.sheet)}|${d.type}`,
        );
  const anyBuildingDevices = [...deviceType.keys()].some(
    (k) => !k.startsWith("#"),
  );
  // A device schedule naming no building serves plans only when no schedule
  // names one; otherwise an unknown-building plan stays unmatched.
  const devBuilding = (b: string | null | undefined) =>
    anyBuildingDevices ? (b ?? "\u0000none") : "";
  const devNumbersFor = (b: string | null | undefined) =>
    new Set(
      [...deviceType.keys()]
        .filter((k) => k.startsWith(`${devBuilding(b)}#`))
        .map((k) => k.slice(k.indexOf("#") + 1)),
    );
  const numberedTypes = new Set(deviceType.values());
  const schedCount = new Map<string, number>();
  for (const t of deviceType.values())
    schedCount.set(t, (schedCount.get(t) ?? 0) + 1);

  // 2) Plans.
  const plans = mine.filter(
    (s) => isPlanTitle(s.title) && !isEnlargedTitle(s.title),
  );
  for (const s of mine.filter((x) => isEnlargedTitle(x.title)))
    openItems.push(
      `${trade.tab}: ${s.sheet} "${s.title}" is an enlarged plan; not counted to avoid double counting the main plans. Confirm nothing appears only there.`,
    );
  const countableFor = (sheet: string, title: string | null) => {
    const fam = planFamily(sheet);
    const lightingOnly =
      /LIGHTING PLAN/i.test(title ?? "") && !/POWER|SYSTEMS/i.test(title ?? "");
    return new Set(
      [...codes.values()]
        .filter((c) => !numberedTypes.has(c.key) && c.family === fam)
        // Lone letters on lighting plans are switch legs and grid marks.
        .filter((c) => !(lightingOnly && /^[A-Z]$/.test(c.code)))
        .map((c) => c.code),
    );
  };
  const skippedLetters = new Set<string>();
  type Key = string; // family|code|scope
  const per = new Map<Key, Record<string, number | null>>();
  // Per key → sheet → view scope label → count (assigned before totals).
  const perView = new Map<
    string,
    Map<string, Map<string, { n: number; why: string }>>
  >();
  const bump = (
    defKey: string,
    scope: ItemScope,
    sheet: string,
    n = 1,
    view: { label: string; why: string } = { label: "BASE", why: "" },
  ) => {
    const k = `${defKey}|${scope}`;
    const r = per.get(k) ?? {};
    r[sheet] = (r[sheet] ?? 0) + n;
    per.set(k, r);
    const bySheet = perView.get(k) ?? new Map();
    const byLabel = bySheet.get(sheet) ?? new Map();
    const e = byLabel.get(view.label) ?? { n: 0, why: view.why };
    e.n += n;
    byLabel.set(view.label, e);
    bySheet.set(sheet, byLabel);
    perView.set(k, bySheet);
  };
  type VBox = { x: number; y: number; w: number; h: number };
  const viewAt = (items: { str: string; box: VBox }[], box: VBox | null) => {
    const vs = scopeForBox(pageScopes(items), box);
    return { label: scopeLabelOf(vs), why: vs.why };
  };
  const seenNumbers = new Map<string, string>();
  const repeatNumbers: string[] = [];
  const remainOnRemoval = new Set<string>();
  const relocateSkippedNew = new Map<string, number>();
  for (const s of plans) {
    const p = pageOf(pages, s);
    if (!p) continue;
    if (!p.hasText || !p.textItems) {
      openItems.push(
        `${trade.tab}: ${s.sheet} (${s.fileName} p.${s.page}) has no text layer; its items were not counted.`,
      );
      for (const k of per.keys())
        if (k.startsWith(`${planFamily(s.sheet)}|`))
          per.get(k)![s.sheet] = null;
      continue;
    }
    const items = itemsOf(s);
    const fam = planFamily(s.sheet);
    const removal = isRemovalSheet(s.sheet, s.title);
    // Numbered devices: each number counted once, on the first plan it is on.
    for (const no of drawnDeviceNumbers(
      items,
      devNumbersFor(s.building),
      p.excludedRegions,
    )) {
      const nk = `${devBuilding(s.building)}#${no}`;
      if (seenNumbers.has(nk)) {
        repeatNumbers.push(`${no} (${seenNumbers.get(nk)} and ${s.sheet})`);
        continue;
      }
      seenNumbers.set(nk, s.sheet);
      bump(
        deviceType.get(nk) as string,
        removal ? "remove" : "new",
        s.sheet,
        1,
        viewAt(items, null),
      );
    }
    const countable = countableFor(s.sheet, s.title);
    for (const c of codes.values())
      if (/^[A-Z]$/.test(c.code) && c.family === fam && !countable.has(c.code))
        skippedLetters.add(`${c.code} on ${s.sheet}`);
    const { hits, loose } = drawnHits(
      items,
      countable,
      p.excludedRegions,
      exclude,
    );
    if (removal)
      for (const m of loose)
        bump(
          `${fam}|${m.code === "EXR" ? "?EXR" : "?ERL"}`,
          m.code === "EXR" ? "remain" : "relocate",
          s.sheet,
          1,
          viewAt(items, m.box),
        );
    for (const h of hits) {
      const c = h.marker ? markerCondition(h.marker, legendAbbrev) : null;
      let scope: ItemScope;
      if (removal) {
        scope =
          c === "remain"
            ? "remain"
            : c === "relocate" || c === "reinstall"
              ? "relocate"
              : "remove";
        if (scope === "remain") remainOnRemoval.add(`${fam}|${h.code}`);
      } else if (c === "remain") {
        scope = "remain";
      } else if (c === "relocate" || c === "reinstall") {
        relocateSkippedNew.set(
          `${fam}|${h.code}`,
          (relocateSkippedNew.get(`${fam}|${h.code}`) ?? 0) + 1,
        );
        continue;
      } else scope = "new";
      bump(`${fam}|${h.code}`, scope, s.sheet, 1, viewAt(items, h.box));
    }
  }
  // Existing-to-remain shown on both removal and new plans: keep the removal count.
  for (const [k, r] of per) {
    const cut = k.lastIndexOf("|");
    const defKey = k.slice(0, cut);
    const scope = k.slice(cut + 1);
    if (scope !== "remain" || !remainOnRemoval.has(defKey)) continue;
    for (const sh of Object.keys(r))
      if (!isRemovalSheet(sh, mine.find((x) => x.sheet === sh)?.title ?? null))
        delete r[sh];
  }
  if (referenceOnly.size)
    openItems.push(
      `${trade.tab}: electrical devices in this trade's key are shown for reference only (by the electrical trade) and were not taken off here: ${[...referenceOnly].join("; ")}.`,
    );
  if (skippedLetters.size)
    openItems.push(
      `${trade.tab}: single-letter codes were not counted on lighting-only plans (they mark switch legs and grids there): ${[...skippedLetters].slice(0, 15).join(", ")}${skippedLetters.size > 15 ? " …" : ""}.`,
    );
  if (repeatNumbers.length)
    openItems.push(
      `${trade.tab}: device numbers shown on more than one sheet were counted once — ${repeatNumbers.slice(0, 12).join("; ")}${repeatNumbers.length > 12 ? " …" : ""}.`,
    );
  for (const [defKey, n] of relocateSkippedNew)
    openItems.push(
      `${trade.tab}: ${n} "${scopeLabel(defKey)}" with ERL on new-work plans not added again (relocations are counted on the removal plans).`,
    );

  // 3) Schedule-only items without tags (e.g. drapery schedule rows).
  const tagless = new Map<string, { rows: number; sheet: string }>();
  for (const s of defSheets) {
    const items = itemsOf(s);
    for (const it of items) {
      const right = items.find(
        (o) =>
          o !== it &&
          Math.abs(o.box.y - it.box.y) < it.box.h * 0.6 &&
          o.box.x > it.box.x + it.box.w &&
          o.box.x - (it.box.x + it.box.w) < 0.08 &&
          /^\d+'\s*-\s*\d+"$/.test(o.str.trim()),
      );
      if (!right) continue;
      const d = it.str.replace(/\s+/g, " ").trim();
      if (!/[A-Z]{3}/.test(d) || /^\d/.test(d)) continue;
      const t = tagless.get(d) ?? { rows: 0, sheet: s.sheet };
      t.rows++;
      tagless.set(d, t);
    }
  }

  // 4) Lines.
  const lines: BidLine[] = [];
  const keyOfLine = new Map<BidLine, string>();
  const allCodes = [...codes.values()].sort(
    (a, b) =>
      a.code.localeCompare(b.code, "en", { numeric: true }) ||
      a.family.localeCompare(b.family),
  );
  for (const c of allCodes) {
    const scopes = (
      ["remove", "relocate", "new", "remain"] as ItemScope[]
    ).filter((sc) => per.has(`${c.key}|${sc}`));
    const sched = numberedTypes.has(c.key)
      ? (schedCount.get(c.key) ?? 0)
      : null;
    if (!scopes.length) {
      if (sched)
        scopes.push("new"); // scheduled but not found drawn → blank quantity line
      else {
        const base = c.code.replace(/-\d$/, "");
        if (
          base !== c.code &&
          [...per.keys()].some((k) => k.startsWith(`${c.family}|${base}|`))
        )
          continue; // counted under the printed base code
        openItems.push(
          `${trade.tab}: "${scopeLabel(c.key)}" (${c.descriptions[0]}) is defined on ${[...c.defSheets].join(", ")} but was not found as text on any plan. Not taken off — confirm it is not drawn.`,
        );
        continue;
      }
    }
    for (const scope of scopes) {
      const perSheet = per.get(`${c.key}|${scope}`) ?? {};
      const unresolvedDef = conflicting(c);
      const counted = Object.keys(perSheet).length
        ? sumPerSheet(perSheet)
        : null;
      const drawn = unresolvedDef ? null : counted;
      const main = titleCase(cleanWhat(pickDescription(c, scope)));
      const desc = describe(scope, `${main} (${c.code})`);
      const csi = csiFor(trade, `${c.descriptions.join(" ")}`, scope, specs);
      const notes: string[] = [];
      if (Object.keys(perSheet).length)
        notes.push(`Per sheet: ${perSheetText(perSheet)}.`);
      if (unresolvedDef) {
        notes.push(
          `Definition unresolved: ${[...c.defSheets].join(", ")} give${c.defSheets.size > 1 ? "" : "s"} ${c.descriptions.length} meanings for "${c.code}" in the same legend scope (${c.descriptions.map(titleCase).join(" / ")}). Known count ${counted ?? "?"} is kept but not confirmed or priced — confirm which product applies.`,
        );
        openItems.push(
          `${trade.tab}: "${scopeLabel(c.key)}" has conflicting definitions on ${[...c.defSheets].join(", ")}; its quantity is unresolved until the product is confirmed.`,
        );
      }
      if (/^\$?[A-Z]$/.test(c.code))
        notes.push(
          `Single-letter symbol "${c.code}" — the count may include grid or room letters. Verify on the drawings.`,
        );
      if (sched !== null && scope !== "remove") {
        if (drawn === null && !Object.keys(perSheet).length)
          notes.push(
            `Schedule lists ${sched} (${[...c.defSheets].join(", ")}); none found as text on the plans. Quantity left blank — count from the drawings.`,
          );
        else if (drawn !== sched) {
          notes.push(
            `Schedule count ${sched} (${[...c.defSheets].join(", ")}) differs from drawn count ${drawn ?? "?"} (${Object.keys(perSheet).join(", ")}). Drawn count used.`,
          );
          mismatches.push(
            `${trade.tab} – ${c.code} ${main}: schedule ${sched} (${[...c.defSheets].join(", ")}) vs drawn ${drawn ?? "?"} (${Object.keys(perSheet).join(", ")}).`,
          );
        } else
          notes.push(
            `Matches schedule count ${sched} (${[...c.defSheets].join(", ")}).`,
          );
      }
      if (scope === "remain")
        notes.push("Existing to remain — recorded, no work priced.");
      if (scope === "relocate")
        notes.push(
          "Marked ERL (relocate: disconnect, remove, reinstall and reconnect) per the legend.",
        );
      const defIssue = current.find((x) => c.defSheets.has(x.sheet));
      lines.push({
        id: c.building
          ? `${trade.key}:${c.building}:${c.code}:${scope}`
          : `${trade.key}:${c.code}:${scope}`,
        trade: trade.key,
        csi: csi.number,
        csiTitle: csi.title,
        csiFromSpecs: csi.fromSpecs,
        scope,
        code: c.code,
        description: desc,
        unit: "EA",
        perSheet,
        qty: Object.keys(perSheet).length ? drawn : null,
        building: c.building,
        category: categoryOf({
          trade: trade.key,
          description: desc,
          definitionText: pickDescription(c, scope),
        }),
        definition: unresolvedDef
          ? null
          : {
              key: `${trade.key}|${c.family}|${c.code}|${defIssue?.issue ?? ""}`,
              building: c.building,
              tag: c.code,
              description: pickDescription(c, scope),
              manufacturer: null,
              model: null,
              sourceSheet: [...c.defSheets].join(", "),
              sourceIssue: defIssue?.issue ?? "",
              emergency: false,
            },
        dwg: Object.keys(perSheet).length
          ? Object.keys(perSheet).sort(compareSheets).join(", ")
          : [...c.defSheets].join(", "),
        details: [
          `${/SCHEDULE/i.test(defSheets.find((d) => c.defSheets.has(d.sheet))?.title ?? "") ? "Schedule" : "Legend"} ${[...c.defSheets].join(", ")}`,
          csi.fromSpecs ? `Spec ${csi.number}` : "",
        ]
          .filter(Boolean)
          .join("; "),
        scheduleQty: sched,
        scheduleSource: sched !== null ? [...c.defSheets].join(", ") : null,
        materialRate: null,
        laborHours: null,
        rateSource: null,
        notes,
      });
      keyOfLine.set(lines[lines.length - 1], `${c.key}|${scope}`);
    }
  }
  for (const [k, perSheet] of per) {
    const m = /^(.*)\|(\?ERL|\?EXR)\|(relocate|remain)$/.exec(k);
    if (!m) continue;
    const fam = m[1];
    const marker = m[2];
    const scope = m[3] as ItemScope;
    const building = fam.slice(0, fam.indexOf(":")) || null;
    const csi = csiFor(trade, "", scope, specs);
    lines.push({
      id: building
        ? `${trade.key}:${building}:${marker}`
        : `${trade.key}:${marker}`,
      building,
      trade: trade.key,
      csi: csi.number,
      csiTitle: csi.title,
      csiFromSpecs: csi.fromSpecs,
      scope,
      code: marker.slice(1),
      description: describe(
        scope,
        `Item Marked ${marker.slice(1)} – Symbol Not Identified From Text`,
      ),
      unit: "EA",
      perSheet,
      qty: sumPerSheet(perSheet),
      dwg: Object.keys(perSheet).sort(compareSheets).join(", "),
      details: "Removal plans; legend ERL/EXR notes",
      scheduleQty: null,
      scheduleSource: null,
      materialRate: null,
      laborHours: null,
      rateSource: null,
      notes: [
        `Per sheet: ${perSheetText(perSheet)}.`,
        `${marker.slice(1)} markers with no readable device tag beside them (the symbol is a graphic). Identify each item on the drawing before pricing.`,
      ],
    });
  }
  for (const [d, t] of tagless) {
    const csi = csiFor(trade, d, "new", specs);
    lines.push({
      id: `${trade.key}:sched:${d}`,
      trade: trade.key,
      csi: csi.number,
      csiTitle: csi.title,
      csiFromSpecs: csi.fromSpecs,
      scope: "new",
      code: null,
      description: describe("new", titleCase(d)),
      unit: "EA",
      perSheet: { [t.sheet]: t.rows },
      qty: t.rows,
      dwg: t.sheet,
      details: [
        `Schedule ${t.sheet}`,
        csi.fromSpecs ? `Spec ${csi.number}` : "",
      ]
        .filter(Boolean)
        .join("; "),
      scheduleQty: t.rows,
      scheduleSource: t.sheet,
      materialRate: null,
      laborHours: null,
      rateSource: null,
      notes: [
        `Per sheet: ${t.sheet} ${t.rows}. Count = schedule rows on ${t.sheet}; this item has no tag on the plans, so no separate drawn count was possible.`,
      ],
    });
  }
  // Split each counted line by the view scope of its observations.
  const out: BidLine[] = [];
  for (const line of lines) {
    const k = keyOfLine.get(line);
    const bySheet = k ? perView.get(k) : undefined;
    const labels = new Set<string>();
    for (const m of bySheet?.values() ?? [])
      for (const lb of m.keys()) labels.add(lb);
    if (
      !bySheet ||
      (labels.size <= 1 &&
        !labels.has("UNRESOLVED") &&
        [...labels].every((x) => x === "BASE"))
    ) {
      out.push({ ...line, viewScope: "BASE" });
      continue;
    }
    for (const label of labels) {
      const perSheet: Record<string, number | null> = {};
      let why = "";
      for (const [sheet, m] of bySheet) {
        const e = m.get(label);
        if (!e) continue;
        perSheet[sheet] = line.perSheet[sheet] === null ? null : e.n;
        why ||= e.why;
      }
      out.push({
        ...line,
        id: label === "BASE" ? line.id : `${line.id}|${label}`,
        perSheet,
        qty: line.qty === null ? null : sumPerSheet(perSheet),
        dwg: Object.keys(perSheet).sort(compareSheets).join(", "),
        viewScope: label,
        details: [
          line.details,
          label === "UNRESOLVED"
            ? `SCOPE UNRESOLVED — ${why}`
            : label === "BASE"
              ? ""
              : `ALT ${label} — ${why}`,
        ]
          .filter(Boolean)
          .join("; "),
        notes: [
          ...line.notes.filter((n) => !n.startsWith("Per sheet:")),
          `Per sheet: ${perSheetText(perSheet)}.`,
        ],
      });
    }
  }
  return { lines: out, openItems, mismatches };
}

// ─── lighting (Electrical) ─────────────────────────────────────────────────

function lightingLines(
  lighting: LightingResult,
  specs: SpecSection[],
): { lines: BidLine[]; mismatches: string[] } {
  const trade = TRADES[0];
  const lines: BidLine[] = [];
  const groupById = new Map(lighting.groups.map((g) => [g.id, g]));
  const scopeOf: Record<string, ItemScope> = {
    remove: "remove",
    reinstall: "reinstall",
    relocate: "relocate",
    track_head_remove: "remove",
    new: "new",
  };
  for (const l of lighting.lines) {
    // ERL/EXR markers with no fixture tag are read per trade instead.
    const gs = l.groupIds
      .map((id) => groupById.get(id))
      .filter((g) => !!g)
      .filter((g) => !(g.tag === UNTAGGED && g.basis === "text"));
    if (!gs.length && l.qty !== null) continue;
    const perSheet: Record<string, number | null> = {};
    for (const g of gs) {
      const prev = perSheet[g.sheet];
      perSheet[g.sheet] =
        prev === null || g.qty === null ? null : (prev ?? 0) + g.qty;
    }
    const unread = /excludes unread sheet\(s\) ([A-Z0-9, .-]+)/.exec(
      l.details,
    )?.[1];
    for (const sh of (unread ?? "")
      .split(/,\s*/)
      .map((x) => x.replace(/\.$/, ""))
      .filter(Boolean))
      if (!(sh in perSheet)) perSheet[sh] = null;
    const scope = scopeOf[l.kind];
    const csi = csiFor(trade, "LUMINAIRE", scope, specs);
    const tag =
      l.definition?.tag ??
      (l.kind === "new" && l.key.startsWith("new:") && !l.key.includes("|")
        ? l.key.slice(4)
        : (gs[0]?.tag ?? null));
    const what = l.description
      .replace(
        /^(Furnish And Install New|Remove And Reinstall Existing|Remove Existing|Relocate Existing)\s*/i,
        "",
      )
      .replace(/\.$/, "");
    const notes: string[] = [];
    if (Object.keys(perSheet).length)
      notes.push(`Per sheet: ${perSheetText(perSheet)}.`);
    if (l.flag && !/^Supply priced by quotation\.?$/.test(l.flag))
      notes.push(l.flag.replace("see Review", "see the per-sheet note"));
    if (gs.some((g) => g.basis === "vision"))
      notes.push(
        "Some counts came from the picture reader (dashed or untagged fixtures) — check against the drawing.",
      );
    const qty = l.qty === null ? null : sumPerSheet(perSheet);
    if (qty === null && l.qty === null)
      notes.push(
        'Quantity left blank: at least one sheet could not be counted (listed as "not read" above). Count by eye.',
      );
    lines.push({
      id: `electrical:lighting:${l.key}`,
      trade: "electrical",
      csi: csi.number,
      csiTitle: csi.title,
      csiFromSpecs: csi.fromSpecs,
      scope,
      code: tag,
      description: describe(scope, titleCase(what)),
      unit: "EA",
      perSheet,
      qty,
      dwg: Object.keys(perSheet).sort(compareSheets).join(", "),
      details: [
        tag
          ? `Fixture schedule ${l.definition?.sourceSheet ?? "(sheet not identified)"}`
          : "Removal plans; legend E001",
        csi.fromSpecs ? `Spec ${csi.number}` : "",
      ]
        .filter(Boolean)
        .join("; "),
      scheduleQty: null,
      scheduleSource: null,
      materialRate: null,
      laborHours: null,
      rateSource: null,
      notes,
      building: l.building ?? null,
      definition: l.definition ?? null,
      system: "lighting_fixture",
      // Lines from the lighting result come from the fixture schedule.
      category: "lighting_fixture",
    });
  }
  // View scope was assigned to every count group before aggregation: one
  // line per (definition, action, BASE/alternate) — never merged.
  const split: BidLine[] = [];
  for (const line of lines) {
    const src = lighting.lines.find(
      (l) => `electrical:lighting:${l.key}` === line.id,
    );
    const gs = (src?.groupIds ?? [])
      .map((id) => groupById.get(id))
      .filter((g): g is NonNullable<typeof g> => !!g);
    const labels = [...new Set(gs.map((g) => g.viewScope ?? "BASE"))];
    // Unconfirmed tag text on a sheet: the counted total is a minimum.
    const reviewed = <T extends BidLine>(l: T, mine: typeof gs): T => {
      const n = mine.reduce((a, g) => a + (g.reviewCandidates ?? 0), 0);
      const gaps = mine.filter((g) => g.atLeast);
      if (!n && !gaps.length) return l;
      return {
        ...l,
        qtyAtLeast: true,
        notes: [
          ...l.notes,
          ...(n
            ? [
                `${n} unconfirmed tag text(s) on ${[...new Set(mine.filter((g) => g.reviewCandidates).map((g) => g.sheet))].join(", ")} not counted — at least ${l.qty ?? 0}; see Review.`,
              ]
            : []),
          ...gaps.map((g) => `${g.sheet}: ${g.atLeast} — total is a minimum.`),
        ],
      };
    };
    if (labels.length <= 1 && (labels[0] ?? "BASE") === "BASE") {
      split.push(reviewed({ ...line, viewScope: "BASE" }, gs));
      continue;
    }
    for (const label of labels) {
      const mine = gs.filter((g) => (g.viewScope ?? "BASE") === label);
      const perSheet: Record<string, number | null> = {};
      for (const g of mine) {
        const prev = perSheet[g.sheet];
        perSheet[g.sheet] =
          prev === null || g.qty === null ? null : (prev ?? 0) + g.qty;
      }
      const why = mine[0]?.viewScopeWhy ?? "";
      split.push(
        reviewed(
          {
            ...line,
            id: label === "BASE" ? line.id : `${line.id}|${label}`,
            perSheet,
            qty: line.qty === null ? null : sumPerSheet(perSheet),
            dwg: Object.keys(perSheet).sort(compareSheets).join(", "),
            viewScope: label,
            details: [
              line.details,
              label === "UNRESOLVED"
                ? `SCOPE UNRESOLVED — ${why}`
                : label === "BASE"
                  ? ""
                  : `ALT ${label} — ${why}`,
            ]
              .filter(Boolean)
              .join("; "),
            notes: [
              ...line.notes.filter((n) => !n.startsWith("Per sheet:")),
              `Per sheet: ${perSheetText(perSheet)}.`,
            ],
          },
          mine,
        ),
      );
    }
  }
  lines.length = 0;
  lines.push(...split);
  const mismatches = lighting.flags
    .filter(
      (f) =>
        f.topic === "Schedule note quantity" || f.topic === "Panel schedule",
    )
    .map((f) => `Electrical – ${f.message}`);
  for (const m of mismatches) {
    const tag = /Type ([A-Z0-9-]+)/.exec(m)?.[1];
    const line = lines.find((l) => l.code === tag && l.scope === "new");
    if (line) line.notes.push(m.replace(/^Electrical – /, "Schedule check: "));
  }
  return { lines, mismatches };
}

// ─── entry point ───────────────────────────────────────────────────────────

/**
 * Quantities the sheets STATE: device quantity tables (E-SEC sheets) and
 * "PROVIDE (n) …" notes on any electrical-family sheet, whatever its prefix.
 * They are kept as stated observations (basis in the notes); a page that
 * names exactly one alternate puts them in that alternate for review.
 */
export function statedLines(
  current: SheetIssue[],
  pages: PageRecord[],
): { lines: BidLine[]; openItems: string[] } {
  const lines: BidLine[] = [];
  const openItems: string[] = [];
  for (const s of current) {
    if (sheetPrefix(s.sheet) !== "E") continue;
    const p = pageOf(pages, s);
    if (!p?.textItems?.length) continue;
    const items = expandItems(p.textItems);
    // Scope is assigned per VIEW from markers in/near the view, before
    // aggregation. A page naming several alternates never defaults an
    // unmarked view to BASE.
    const ps = pageScopes(items);
    const ctx = {
      sheetKey: s.sheet,
      page: s.page,
      view: s.title ?? "",
      scope: { kind: "base" as const },
    };
    // PROVIDE (n) notes are read per text line so each keeps its position.
    const rows = new Map<number, typeof items>();
    for (const it of items) {
      const k = Math.round((it.box.y + it.box.h / 2) * 400);
      rows.set(k, [...(rows.get(k) ?? []), it]);
    }
    const noteObs = [...rows.values()].flatMap((row) => {
      const sorted = [...row].sort((a, b) => a.box.x - b.box.x);
      const text = sorted.map((i) => i.str).join(" ");
      const x0 = Math.min(...sorted.map((i) => i.box.x));
      const y0 = Math.min(...sorted.map((i) => i.box.y));
      const box = {
        x: x0,
        y: y0,
        w: Math.max(...sorted.map((i) => i.box.x + i.box.w)) - x0,
        h: Math.max(...sorted.map((i) => i.box.y + i.box.h)) - y0,
      };
      return parseProvideNotes(text, { ...ctx, system: "electrical" })
        .filter((o) => o.quantity !== null && o.quantity > 1)
        .map((o) => ({ ...o, box }));
    });
    const obs = [...quantityTableFromItems(items, ctx), ...noteObs].map(
      (o, i) => ({
        ...o,
        id: `${s.sheet}:p${s.page}:stated:${i}`,
        viewScope: scopeForBox(ps, o.box ?? null),
      }),
    );
    const unresolvedScope = obs.filter(
      (o) => o.viewScope.kind === "unresolved",
    );
    if (unresolvedScope.length)
      openItems.push(
        `${s.sheet}: ${unresolvedScope.length} stated quantit${unresolvedScope.length === 1 ? "y" : "ies"} could not be assigned to BASE or one alternate (${[...new Set(unresolvedScope.flatMap((o) => (o.viewScope.kind === "unresolved" ? o.viewScope.candidates : [])))].join(", ")}) — kept out of BASE until assigned.`,
      );
    for (const o of obs) {
      const vs = o.viewScope;
      const scopeNote =
        vs.kind === "alternate"
          ? `ALT ${vs.id} — ${vs.why}`
          : vs.kind === "unresolved"
            ? `SCOPE UNRESOLVED (${vs.candidates.join(", ")}) — ${vs.why}`
            : "";
      lines.push({
        id: o.id,
        trade: "electrical",
        csi: "",
        csiTitle: "",
        csiFromSpecs: false,
        scope:
          o.action === "remove"
            ? "remove"
            : o.action === "relocate"
              ? "relocate"
              : "new",
        code: null,
        description: titleCase(o.description),
        category: categoryOf({
          trade: "electrical",
          description: o.description,
        }),
        viewScope: scopeLabelOf(vs),
        unit: "EA",
        perSheet: { [s.sheet]: o.quantity },
        qty: o.quantity,
        dwg: s.sheet,
        details: scopeNote,
        scheduleQty: null,
        scheduleSource: null,
        materialRate: null,
        laborHours: null,
        rateSource: null,
        notes: [
          `Stated quantity (${o.basis === "stated_table" ? "quantity table" : "note"}): ${o.source}`,
        ],
      });
    }
  }
  return { lines, openItems };
}

export function buildBid(input: {
  files: PackageFile[];
  pages: PageRecord[];
  lighting: LightingResult;
  /** Explicit project system scope (included/excluded with reasons). */
  systemScope?:
    | { system: SystemKey; included: boolean; reason: string | null }[]
    | null;
}): BidResult {
  const { files, pages, lighting } = input;
  const builtAt = new Date().toISOString();
  const current = lighting.sheets.filter((s) => issueStatus(s) === "current");
  const index = sheetIndex(lighting.sheets);
  const unreadable = unreadablePages(pages);
  const specs = specSections(pages);
  const prefixesFound = [
    ...new Set(current.map((s) => sheetPrefix(s.sheet)).filter(Boolean)),
  ].sort();

  const legendAbbrev: Record<string, string> = {};
  for (const s of current.filter((x) => x.kind === "legend"))
    Object.assign(legendAbbrev, pageOf(pages, s)?.abbreviations ?? {});

  const fixtureTags = new Set(lighting.fixtureTypes.map((t) => t.tag));
  const lines: BidLine[] = [];
  const openItems: string[] = [];
  const mismatches: string[] = [];
  const light = lightingLines(lighting, specs);
  lines.push(...light.lines);
  mismatches.push(...light.mismatches);
  for (const t of TRADES) {
    const r = readTrade(
      t,
      current,
      pages,
      specs,
      t.key === "electrical" ? fixtureTags : new Set(),
      legendAbbrev,
    );
    lines.push(...r.lines);
    openItems.push(...r.openItems);
    mismatches.push(...r.mismatches);
  }

  const stated = statedLines(current, pages);
  // A stated quantity (table / PROVIDE note) and the drawn instances of the
  // same devices on the same sheet and scope are one representation: the
  // stated figure is used, the drawn count on that sheet becomes a check.
  for (const st of stated.lines) {
    const sheet = st.dwg;
    const type = normalizeType(st.description);
    const scopeOfLine = (l: BidLine) =>
      /SCOPE UNRESOLVED/.test(l.details)
        ? "UNRESOLVED"
        : (/\bALT\s+(\S+)/.exec(l.details)?.[1] ?? "BASE");
    for (const d of lines) {
      if (d.scope !== st.scope || !(sheet in d.perSheet)) continue;
      if (
        normalizeType(
          d.description.replace(
            /^(Furnish & Install|Remove Existing|Relocate Existing)\s*/i,
            "",
          ),
        ) !== type
      )
        continue;
      if (scopeOfLine(d) !== scopeOfLine(st)) continue;
      const counted = d.perSheet[sheet];
      delete d.perSheet[sheet];
      d.qty = sumPerSheet(d.perSheet);
      d.notes.push(
        `${sheet}: drawn count ${counted ?? "unknown"} not added — the sheet states ${st.qty ?? "?"} for the same devices${counted !== null && st.qty !== null && counted !== st.qty ? ` (variance: stated ${st.qty}, counted ${counted})` : ""}.`,
      );
    }
  }
  lines.push(...stated.lines);
  openItems.push(...stated.openItems);

  // Selected non-lighting devices drawn as graphic symbols (picture reader).
  // A searchable/stated count of the same symbol on the same sheet is the
  // same representation: the text count stands, the picture is a check.
  const dv = deviceVisionLines(
    current,
    pages,
    lines,
    specs,
    input.systemScope ?? null,
  );
  lines.push(...dv.lines);
  openItems.push(...dv.openItems);

  // Selected systems vs systems an active reader counted. FA on E sheets and
  // security/AV on E-SEC sheets are detected from content, not prefix.
  const sysPages = current
    .map((s) => ({
      sheet: s.sheet,
      text: (expandItems(pageOf(pages, s)?.textItems) ?? [])
        .map((i) => i.str)
        .join(" "),
    }))
    .filter((p) => p.text);
  // A system is processed only when an active reader produced lines of
  // that category AND every sheet carrying its content was read in full.
  const catSystem = (c: string | undefined): SystemKey | null =>
    !c || c === "unknown"
      ? null
      : c === "lighting_fixture"
        ? "lighting"
        : [
              "fire_alarm",
              "communications",
              "security",
              "av",
              "theatrical",
              "rigging",
            ].includes(c)
          ? (c as SystemKey)
          : "electrical";
  const withLines = new Set(
    lines.map((l) => catSystem(l.category)).filter((x): x is SystemKey => !!x),
  );
  const readSheets = new Set(
    current
      .filter(
        (x) =>
          ENRICH_PREFIXES.has(sheetPrefix(x.sheet)) &&
          !!pageOf(pages, x)?.textItems?.length,
      )
      .map((x) => x.sheet),
  );
  const contentSheets = new Map<SystemKey, string[]>();
  for (const p of sysPages)
    for (const k of systemsOnPage(p.text))
      contentSheets.set(k, [...(contentSheets.get(k) ?? []), p.sheet]);
  const processedBy = [...withLines].filter(
    (k) =>
      k === "lighting" ||
      ((contentSheets.get(k) ?? []).every(
        (sh) => readSheets.has(sh) || dv.readBy.get(k)?.has(sh),
      ) &&
        !dv.unresolvedSystems.has(k)),
  );
  const found = new Set(sysPages.flatMap((p) => systemsOnPage(p.text)));
  const scope = input.systemScope ?? null;
  const excluded = (scope ?? []).filter((x) => !x.included);
  const selected = scope?.length
    ? scope.filter((x) => x.included).map((x) => x.system)
    : [...new Set<SystemKey>(["electrical", "lighting", ...found])];
  const systems = systemCoverage({
    pages: sysPages,
    selected,
    processedBy,
    excluded: excluded.map((x) => ({
      system: x.system,
      reason: x.reason ?? "excluded",
    })),
  });
  for (const sc of systems.filter((x) => x.status === "incomplete"))
    openItems.push(`System incomplete: ${sc.why}.`);

  // Equipment from one-lines, risers and panel/gear schedules: one physical
  // item per building + tag across views (a panel's lighting-load mention is
  // not a panel takeoff). Existing gear is reported, not priced.
  const equipObs = current
    .filter(
      (s) =>
        /ONE[- ]?LINE|RISER|PANEL|SCHEDULE|DIAGRAM|POWER DISTRIBUTION/i.test(
          s.title ?? "",
        ) && sheetPrefix(s.sheet) === "E",
    )
    .flatMap((s) => {
      const p = pageOf(pages, s);
      if (!p?.textItems?.length) return [];
      return equipmentOn(
        toLines(expandItems(p.textItems)).map((l) =>
          l.map((i) => i.str).join(" "),
        ),
        { building: s.building ?? null, sheet: s.sheet },
      );
    });
  // Picture-read equipment (scanned risers/one-lines/schedules and plans)
  // joins the same identity merge, so one panel seen on a plan, a riser and
  // a schedule is still one item.
  for (const s of current) {
    const p = pageOf(pages, s);
    if (!p?.deviceEquipment?.length || p.deviceVisionError) continue;
    equipObs.push(
      ...pictureEquipmentObs(p.deviceEquipment, {
        building: s.building ?? null,
        sheet: s.sheet,
      }),
    );
  }
  const equipment = mergeEquipment(equipObs);
  const KIND_LABEL: Record<string, string> = {
    panelboard: "Panelboard",
    switchboard: "Switchboard",
    transformer: "Transformer",
    ats: "Automatic Transfer Switch",
    generator: "Generator",
    disconnect: "Disconnect",
    dimmer_rack: "Dimmer Rack",
    relay_rack: "Relay Rack",
  };
  for (const e of equipment) {
    // Existing-to-remain gear is reported, not priced.
    if (e.action === "remain") continue;
    const eqScope: ItemScope =
      e.action === "remove"
        ? "remove"
        : e.action === "relocate"
          ? "relocate"
          : "new";
    const theatrical = e.kind === "dimmer_rack" || e.kind === "relay_rack";
    lines.push({
      id: `equip|${e.key}`,
      trade: theatrical ? "theatrical" : "electrical",
      csi: "",
      csiTitle: "",
      csiFromSpecs: false,
      scope: eqScope,
      code: e.tag,
      viewScope: e.viewScope,
      rating: {
        size: null,
        poles: null,
        amps: e.amps,
        kva: e.kva,
        voltage: null,
      },
      description: describe(
        eqScope,
        `${KIND_LABEL[e.kind]} ${e.tag}${e.amps ? ` ${e.amps}A` : ""}${e.kva ? ` ${e.kva} KVA` : ""}`,
      ),
      unit: "EA",
      perSheet: Object.fromEntries(
        e.sheets.map((sh, i) => [sh, i === 0 ? 1 : 0]),
      ),
      qty: 1,
      dwg: e.sheets.join(", "),
      details: "",
      scheduleQty: null,
      scheduleSource: null,
      materialRate: null,
      laborHours: null,
      rateSource: null,
      notes: [
        `Equipment observed on ${e.sheets.join(", ")} (one physical item${e.sheets.length > 1 ? " across views" : ""}).`,
        ...(e.conflict ? [`Unresolved: ${e.conflict} — rating not used.`] : []),
      ],
      building: e.building,
      system: theatrical ? "theatrical" : null,
      category: theatrical ? "theatrical" : "gear",
    });
  }

  // Feeders read by picture: one run per full identity (both endpoints,
  // sets, conductors, raceway). Length only when written on a sheet.
  for (const f of mergePictureFeeders(
    current.flatMap((s) => {
      const p = pageOf(pages, s);
      return p?.deviceFeeders?.length && !p.deviceVisionError
        ? [
            {
              building: s.building ?? null,
              sheet: s.sheet,
              feeders: p.deviceFeeders,
            },
          ]
        : [];
    }),
  )) {
    const o = f.obs;
    const len = f.lengths.length === 1 ? f.lengths[0] : null;
    const spec = [
      o.sets && o.sets > 1 ? `${o.sets} sets` : "",
      o.conductorsPerSet
        ? `${o.conductorsPerSet}#${o.conductorSize ?? "?"}`
        : (o.conductorSize ?? ""),
      o.conductorMaterial ?? "",
      o.groundSize ? `${o.groundsPerSet ?? 1}#${o.groundSize} G` : "",
      o.conduitSize
        ? `in ${o.conduitSize}${o.conduitType ? ` ${o.conduitType}` : ""}`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    lines.push({
      id: `feeder|${f.key ?? `${f.building ?? "-"}|${f.sheets[0]}|${o.from ?? "?"}|${o.to ?? "?"}|${lines.length}`}`,
      trade: "electrical",
      csi: "",
      csiTitle: "",
      csiFromSpecs: false,
      scope: "new",
      code: null,
      description: `Feeder ${o.from ?? "?"} to ${o.to ?? "?"}${spec ? ` — ${spec}` : ""}`,
      unit: "LF",
      perSheet: Object.fromEntries(
        f.sheets.map((sh, i) => [sh, i === 0 ? len : 0]),
      ),
      qty: len,
      dwg: f.sheets.join(", "),
      details: "Picture reader (riser / one-line / plan)",
      scheduleQty: null,
      scheduleSource: null,
      materialRate: null,
      laborHours: null,
      rateSource: null,
      notes: [
        len !== null
          ? `Length ${len} LF stated on the drawing.`
          : f.lengths.length > 1
            ? `Stated lengths disagree (${f.lengths.join(" / ")} LF) — resolve before pricing.`
            : "Length not stated — measure on a scaled plan (never taken from NTS risers).",
        ...(!f.key
          ? ["An endpoint is missing — kept as its own run, not merged."]
          : []),
      ],
      building: f.building,
      category: "raceway_wire",
    });
  }

  // Responsibilities (separate from trade/action/alternate scope): specs and
  // manuals as scanned, plus notes on the current drawing sheets.
  const responsibilities = [
    ...pages.flatMap((p) => p.responsibilities ?? []),
    ...sysPages.flatMap((p) => responsibilitiesIn(p.text, `sheet ${p.sheet}`)),
  ];
  const respConflicts = responsibilityConflicts(responsibilities);
  for (const c of respConflicts)
    openItems.push(
      `Responsibility conflict — ${c.topic.replace("_", " ")} of ${c.subject.toLowerCase()}: ${c.parties.join(" vs ")} (${c.sources.join("; ")}). Resolve before pricing.`,
    );

  for (const t of TRADES)
    if (!current.some((s) => t.prefixes.includes(sheetPrefix(s.sheet))))
      openItems.push(
        `${t.tab}: no ${t.prefixes.join("/")}-prefixed sheets were found. This does NOT show the scope is absent — ${t.tab} items can sit on E-series and security sheets; review those sheets' notes.`,
      );
  for (const u of unreadable)
    openItems.push(`Unreadable page: ${u.fileName} p.${u.page} — ${u.reason}`);
  for (const f of lighting.flags.filter(
    (x) => x.topic === "Unreadable sheet" || x.topic === "Untagged removals",
  ))
    openItems.push(`Electrical: ${f.sheet} — ${f.message}`);

  return {
    builtAt,
    header: header(lighting, files, pages, current, builtAt),
    prefixesFound,
    index,
    unreadable,
    specSections: specs,
    lines,
    alternates: alternatesOf(pages),
    allowances: allowancesOf(pages),
    checks: [],
    openItems,
    mismatches,
    systems,
    responsibilities,
    responsibilityConflicts: respConflicts,
    equipment,
    blockers: resultBlockers(lighting, {
      systems,
      responsibilities,
      responsibilityConflicts: respConflicts,
    }),
  };
}

// ─── selected-system picture observations → lines ─────────────────────────

const VISION_TRADE: Record<string, TradeKey> = {
  av: "av",
  theatrical: "theatrical",
  rigging: "rigging",
};
const VISION_SCOPE: Record<string, ItemScope> = {
  new: "new",
  remove: "remove",
  relocate: "relocate",
  remain: "remain",
};

export function deviceVisionLines(
  current: SheetIssue[],
  pages: PageRecord[],
  existing: BidLine[],
  specs: SpecSection[],
  systemScope:
    | { system: SystemKey; included: boolean; reason: string | null }[]
    | null,
): {
  lines: BidLine[];
  openItems: string[];
  unresolvedSystems: Set<SystemKey>;
  /** Sheets fully read by picture, per system (any drawing prefix). */
  readBy: Map<SystemKey, Set<string>>;
} {
  const readBy = new Map<SystemKey, Set<string>>();
  const out: BidLine[] = [];
  const openItems: string[] = [];
  const unresolvedSystems = new Set<SystemKey>();
  const excluded = new Set(
    (systemScope ?? []).filter((x) => !x.included).map((x) => x.system),
  );
  const byKey = new Map<string, BidLine>();
  // Equipment tags identified by the picture reader, per building: a plan
  // symbol of the same tag is that equipment, not a second device.
  const equipTags = new Set<string>();
  for (const s of current)
    for (const e of pageOf(pages, s)?.deviceEquipment ?? [])
      equipTags.add(`${s.building ?? ""}|${e.tag.replace(/[-\s]/g, "")}`);
  // Main-plan identities (building/scope/symbol/action/unit) — an enlarged
  // view of the same identity may repeat main-plan devices.
  const identity = (
    b: string | null,
    o: { symbol: string; action: string; viewScope: string; unit?: string },
  ) => `${b ?? ""}|${o.viewScope}|${o.symbol}|${o.action}|${o.unit ?? "EA"}`;
  const mainSeen = new Map<string, string[]>();
  const counted = new Set<string>();
  for (const s of current) {
    const p = pageOf(pages, s);
    if (
      !p?.deviceVision ||
      p.deviceVisionError ||
      p.kind === "enlarged_plan" ||
      p.deviceTriage?.disposition === "exclude"
    )
      continue;
    for (const o of p.deviceVision) {
      const k = identity(s.building ?? null, o);
      mainSeen.set(k, [...(mainSeen.get(k) ?? []), s.sheet]);
    }
  }
  // Weak-hint pages (keyword only in notes, bare ceiling plan on another
  // discipline) are not auto-read: listed as unresolved review, not zero.
  const reviewSheets = current
    .filter((s) => pageOf(pages, s)?.deviceTriage?.disposition === "review")
    .map((s) => s.sheet);
  if (reviewSheets.length)
    openItems.push(
      `Device scope to review on ${reviewSheets.length} sheet(s) of other disciplines (${reviewSheets.slice(0, 8).join(", ")}${reviewSheets.length > 8 ? "…" : ""}): only a weak hint of selected systems, so they were not picture-read. Quantities there are unresolved, not zero — open a sheet to include it.`,
    );
  for (const s of current) {
    const p = pageOf(pages, s);
    if (!p?.deviceVisionSystems?.length) continue;
    // A page the current triage excludes keeps its old reading only as
    // history: it is not counted.
    if (p.deviceTriage?.disposition === "exclude") continue;
    const wanted = p.deviceVisionSystems.filter((k) => !excluded.has(k));
    if (p.deviceVisionError || !p.deviceVision) {
      for (const k of wanted) unresolvedSystems.add(k);
      openItems.push(
        `${s.sheet}: selected ${wanted.map((k) => k.replace("_", " ")).join(", ")} devices were not read by picture (${p.deviceVisionError ?? "not read"}). Quantities unresolved.`,
      );
      continue;
    }
    if (p.deviceVisionComplete)
      for (const k of wanted)
        readBy.set(k, new Set([...(readBy.get(k) ?? []), s.sheet]));
    if (!p.deviceVisionComplete) {
      for (const k of wanted) unresolvedSystems.add(k);
      openItems.push(
        `${s.sheet}: picture reading of ${wanted.map((k) => k.replace("_", " ")).join(", ")} incomplete${p.deviceVisionUnread?.length ? ` (unread: ${p.deviceVisionUnread.join("; ")})` : ""}. Counts from the readable regions are kept as minimums.`,
      );
    }
    for (const q of p.deviceQuestions ?? [])
      openItems.push(`${s.sheet}: question from drawing reading — ${q}`);
    for (const n of p.deviceScopeNotes ?? [])
      openItems.push(`${s.sheet}: scope note — ${n}`);
    const building = s.building ?? null;
    const enlargedSheet = p.kind === "enlarged_plan";
    for (const o of p.deviceVision) {
      if (excluded.has(o.system) || !wanted.includes(o.system)) continue;
      const scope = VISION_SCOPE[o.action] ?? "new";
      const unit = o.unit ?? "EA";
      const what = o.definition?.trim() || o.symbol;
      if (
        o.category === "gear" &&
        equipTags.has(`${building ?? ""}|${o.symbol.replace(/[-\s]/g, "")}`)
      )
        continue; // priced once as equipment (same physical item)
      const sameText = existing.find(
        (l) =>
          s.sheet in l.perSheet &&
          (l.building ?? null) === building &&
          l.scope === scope &&
          (l.code ?? "").toUpperCase() === o.symbol &&
          (l.category ?? "") === o.category,
      );
      if (sameText) {
        if (
          !sameText.notes.some((n) =>
            n.startsWith(`${s.sheet}: picture reader`),
          )
        )
          sameText.notes.push(
            `${s.sheet}: picture reader also saw ${o.symbol} — text/stated count used (one representation).`,
          );
        continue;
      }
      const trade = TRADES.find(
        (t) => t.key === (VISION_TRADE[o.system] ?? "electrical"),
      ) as TradeDef;
      const fbo = o.furnishedByOthers === true;
      const sizeText = o.size?.trim().toUpperCase() || null;
      const amps = sizeText ? /(\d{2,4})\s*A(?:MP)?S?\b/.exec(sizeText) : null;
      const kva = sizeText ? /(\d+(?:\.\d+)?)\s*KVA\b/.exec(sizeText) : null;
      // Size, poles and definition are cost-distinct: a 60A/2P and a
      // 100A/3P disconnect with the same symbol are two lines.
      const id = `vision:${o.system}:${building ?? "-"}:${o.symbol}:${o.itemType ?? "-"}:${scope}:${o.viewScope}:${unit}:${sizeText ?? "-"}:${o.poles ?? "-"}:${(o.definition ?? "").trim().toUpperCase()}${fbo ? ":fbo" : ""}`;
      let line = byKey.get(id);
      if (!line) {
        const csi = csiFor(trade, what, scope, specs);
        line = {
          id,
          trade: trade.key,
          csi: csi.number,
          csiTitle: csi.title,
          csiFromSpecs: csi.fromSpecs,
          scope,
          code: o.symbol,
          description: describe(
            scope,
            `${titleCase(what)}${sizeText ? ` ${sizeText}` : ""}${o.poles ? ` ${o.poles}P` : ""}`,
          ),
          unit,
          rating:
            sizeText || o.poles
              ? {
                  size: sizeText,
                  poles: o.poles ?? null,
                  amps: amps ? Number(amps[1]) : null,
                  kva: kva ? Number(kva[1]) : null,
                  voltage: null,
                }
              : null,
          supply: fbo ? "install_only" : "furnish_install",
          perSheet: {},
          qty: 0,
          dwg: "",
          details: [
            `Picture reader (graphic symbols), ${o.system.replace("_", " ")}`,
            o.definitionSheet
              ? `Legend ${o.definitionSheet}`
              : "no applicable legend definition",
            o.viewScope !== "BASE" ? `ALT ${o.viewScope}` : "",
            o.size ? `size ${o.size}` : "",
            o.poles ? `${o.poles}P` : "",
            fbo ? "FURNISHED BY OTHERS — install only" : "",
          ]
            .filter(Boolean)
            .join("; "),
          scheduleQty: null,
          scheduleSource: null,
          materialRate: null,
          laborHours: null,
          rateSource: null,
          notes: [],
          building,
          category: o.category,
          itemType: o.itemType ?? null,
          system: o.system,
          viewScope: o.viewScope,
          definition: o.definition
            ? {
                key: `${o.system}|${building ?? ""}|${o.symbol}|${o.definitionSheet ?? s.sheet}`,
                building,
                tag: o.symbol,
                description: o.definition,
                manufacturer: null,
                model: null,
                sourceSheet: o.definitionSheet ?? s.sheet,
                sourceIssue: s.issue,
                emergency: false,
              }
            : null,
        };
        byKey.set(id, line);
        out.push(line);
      }
      // Enlarged view of an identity also counted on a main plan: may be
      // the same physical devices. Not added; needs review (range shown).
      if (enlargedSheet) {
        const main = mainSeen.get(identity(building, { ...o, unit }));
        if (main?.length) {
          line.notes.push(
            `${s.sheet} (enlarged view): ${o.qty ?? "?"} ${unit} of ${o.symbol}${o.region ? ` in ${o.region}` : ""} also drawn on ${[...new Set(main)].join(", ")} — not added; confirm whether the main plan already includes them.`,
          );
          line.qtyAtLeast = true;
          openItems.push(
            `${s.sheet}: enlarged view shows ${o.symbol} also present on ${[...new Set(main)].join(", ")} — possible overlap, review before pricing.`,
          );
          continue;
        }
      }
      const prev = line.perSheet[s.sheet];
      if (o.ambiguous || o.qty === null) {
        // An unreadable group never erases what was counted elsewhere.
        line.qtyAtLeast = true;
        line.notes.push(
          `${s.sheet}: ${o.symbol}${o.region ? ` in ${o.region}` : ""} could not be ${unit === "LF" ? "measured" : "counted"} reliably by picture${o.note ? ` (${o.note})` : ""} — not included; total is a minimum.`,
        );
        if (prev === undefined) line.perSheet[s.sheet] = 0;
      } else {
        line.perSheet[s.sheet] = (prev ?? 0) + o.qty;
        counted.add(line.id);
      }
      if (o.confidence === "low")
        line.notes.push(
          `${s.sheet}: low-confidence reading of ${o.symbol}${o.region ? ` in ${o.region}` : ""} — check.`,
        );
    }
    // A sheet with unread regions: the known subtotal stands, labelled.
    if (!p.deviceVisionComplete)
      for (const l of out)
        if (s.sheet in l.perSheet && !l.qtyAtLeast) {
          l.qtyAtLeast = true;
          l.notes.push(
            `${s.sheet}: part of the sheet was unreadable — at least ${l.perSheet[s.sheet]} here.`,
          );
        }
  }
  for (const l of out) {
    // Nothing countable at all is unknown, not zero.
    l.qty = counted.has(l.id) ? sumPerSheet(l.perSheet) : null;
    l.dwg = Object.keys(l.perSheet).sort(compareSheets).join(", ");
    if (l.qtyAtLeast && l.qty !== null)
      l.notes.unshift(`Incomplete: at least ${l.qty} ${l.unit}.`);
    if (!l.definition)
      l.notes.push(
        "No applicable legend/schedule definition — identify before pricing.",
      );
  }
  return { lines: out, openItems, unresolvedSystems, readBy };
}
