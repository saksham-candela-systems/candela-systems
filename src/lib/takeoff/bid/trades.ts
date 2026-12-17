/**
 * Trades of the bid takeoff workbook and the drawing-series → discipline
 * map used by the sheet index. Pure.
 */
import type { CompactItem, TextItem } from "../lighting/types";

export type TradeKey = "electrical" | "av" | "rigging" | "theatrical";

export type TradeDef = {
  key: TradeKey;
  tab: string;
  /** Drawing series read for this trade. */
  prefixes: string[];
  /** Default CSI when no spec section in the set matches. */
  defaultCsi: { number: string; title: string };
};

export const TRADES: TradeDef[] = [
  {
    key: "electrical",
    tab: "Electrical",
    // FA and TS (technology / security) sheets are electrical-family scope:
    // a dedicated FA sheet is read, never treated as absent.
    prefixes: ["E", "ED", "T", "TD", "FA", "TS"],
    defaultCsi: { number: "260000", title: "ELECTRICAL" },
  },
  {
    key: "av",
    tab: "AV",
    prefixes: ["AV"],
    defaultCsi: { number: "274100", title: "AUDIO-VIDEO SYSTEMS" },
  },
  {
    key: "rigging",
    tab: "Rigging",
    prefixes: ["TR"],
    defaultCsi: { number: "116100", title: "THEATRICAL RIGGING" },
  },
  {
    key: "theatrical",
    tab: "Theatrical Lighting",
    prefixes: ["TL"],
    defaultCsi: {
      number: "265000",
      title: "THEATRICAL LIGHTING CONTROLS AND FIXTURES",
    },
  },
];

/** Series read from the text layer in full (trade sheets). */
export const ENRICH_PREFIXES = new Set(TRADES.flatMap((t) => t.prefixes));

export function sheetPrefix(sheet: string): string {
  return (
    /^[A-Z]+/.exec(
      sheet
        .replace(/^SHS\d-?/, "")
        // building qualifier from the drawing-number cell: "AMS-E101" → "E101"
        .replace(/^[A-Z]{2,6}-(?=[A-Z]{1,3}-?(?:\d|SEC|SV|TEL))/, ""),
    )?.[0] ?? ""
  );
}

export function tradeOfSheet(sheet: string): TradeDef | null {
  const p = sheetPrefix(sheet);
  return TRADES.find((t) => t.prefixes.includes(p)) ?? null;
}

const DISCIPLINE: Record<string, string> = {
  A: "Architectural",
  AD: "Architectural removals",
  AF: "Architectural finishes",
  AV: "Audiovisual",
  B: "Hazardous materials",
  C: "Civil / site",
  E: "Electrical",
  ED: "Electrical removals",
  FE: "Furniture & equipment",
  FP: "Fire protection",
  G: "General",
  H: "Hazardous materials",
  J: "Hazardous materials",
  LS: "Life safety",
  M: "Mechanical",
  MD: "Mechanical removals",
  P: "Plumbing",
  PD: "Plumbing removals",
  S: "Structural",
  T: "Technology",
  TC: "Life safety / exiting",
  TD: "Technology removals",
  TL: "Theatrical lighting",
  TR: "Theatrical rigging",
  TS: "Security",
};

export function disciplineOf(sheet: string): string {
  if (/^SHS\d-?S/.test(sheet)) return "Structural";
  return DISCIPLINE[sheetPrefix(sheet)] ?? "Other";
}

export function compactItems(items: TextItem[]): CompactItem[] {
  const r = (v: number) => Math.round(v * 100000) / 100000;
  return (
    items
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping NULs the database rejects
      .map((i) => ({ ...i, str: i.str.replace(/[\u0000-\u001f]/g, " ") }))
      .filter((i) => i.str.trim())
      .map((i) => [i.str, r(i.box.x), r(i.box.y), r(i.box.w), r(i.box.h)])
  );
}

export function expandItems(items: CompactItem[] | undefined): TextItem[] {
  return (items ?? []).map(([str, x, y, w, h]) => ({
    str,
    box: { x, y, w, h },
    size: h,
  }));
}

const LISTED_SHEET = /^\d-[A-Z]{1,3}\d{3}(?:\.[A-Z0-9]{1,3})?$/;

/**
 * Addendum narrative pages repeat the drawing list ("3-ED213.M | PARTIAL …")
 * and have no title block. Such a page names many sheets but is none of them.
 */
export function isDrawingList(items: { str: string }[]): boolean {
  const refs = new Set<string>();
  let titleBlock = false;
  for (const it of items) {
    const s = it.str.trim();
    if (LISTED_SHEET.test(s)) refs.add(s);
    if (/^Sheet\s*No\.?$|^COPYRIGHT$/i.test(s)) titleBlock = true;
  }
  return refs.size >= 8 && !titleBlock;
}

/** "SECTION 26 51 00 - INTERIOR LIGHTING" at the top of a spec page. */
export function specSectionOf(
  text: string,
): { number: string; title: string } | null {
  const head = text.replace(/\s+/g, " ").slice(0, 400);
  const m =
    /SECTION\s+(\d{2})\s?(\d{2})\s?(\d{2})(?:\.\d{1,2})?\s*[-–—:]?\s*([A-Z][A-Z0-9 ,&/'()-]{3,90}?)(?=\s+PART\s+1|\s+1\.1|\s+GENERAL\b|$)/.exec(
      head,
    );
  if (!m) return null;
  if (!/PART\s+1|1\.1\s/.test(head)) return null;
  return {
    number: `${m[1]}${m[2]}${m[3]}`,
    title: m[4].replace(/\s+/g, " ").trim(),
  };
}

/** Sheets that define symbols or schedule items for a trade. */
export function isLegendSheet(title: string | null): boolean {
  return /LEGEND|SYMBOL|DEVICE KEY|NOTES AND SCHEDULES/i.test(title ?? "");
}

export function isDefinitionSheet(title: string | null): boolean {
  return isLegendSheet(title) || /SCHEDULE|RISER|KEY/i.test(title ?? "");
}

/** Spec divisions kept for CSI codes, alternates and allowances. */
export function specSectionWanted(n: string): boolean {
  return /^(26|27|28|11|14)/.test(n) || /^012[1-3]/.test(n);
}
