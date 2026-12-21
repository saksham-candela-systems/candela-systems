/**
 * Chooses which PDF pages of a quote document are worth sending to the AI,
 * from each page's own text. Pages without a usable text layer (scans) are
 * always kept, because their content cannot be judged without reading them.
 */

/** Below this many pages the whole document is sent as is. */
export const FILTER_MIN_PAGES = 6;
/** Characters of text below which a page counts as a scan / picture. */
const MIN_TEXT_CHARS = 40;

const RELEVANT =
  /\b(fixtures?|luminaires?|lamps?|bulbs?|LED|retrofit|relamp|troffers?|downlights?|high\s?bays?|low\s?bays?|wall\s?packs?|flood|exit\s?signs?|fluorescent|T5|T8|T12|HID|metal\s?halide|HPS|CFL|incandescent|halogen|ballasts?|drivers?|watts?|wattage|kw|kwh|lumens?|kelvin|\d{4}\s?K|qty|quantity|quantities|schedule|audit|scope|labor|install|price|pricing|cost|total|subtotal|rebate|utility|lift|disposal|recycl\w*)\b|\$\s?\d|\d+\s?W\b/gi;

export type PageText = { page: number; text: string };

export type PageSelection = {
  keep: number[];
  skipped: number[];
};

export function selectRelevantPages(pages: PageText[]): PageSelection {
  const total = pages.length;
  if (total < FILTER_MIN_PAGES)
    return { keep: pages.map((p) => p.page), skipped: [] };
  const keep = new Set<number>();
  for (const p of pages) {
    const text = p.text.replace(/\s+/g, " ").trim();
    if (text.length < MIN_TEXT_CHARS) {
      keep.add(p.page);
      continue;
    }
    const hits = text.match(RELEVANT)?.length ?? 0;
    if (hits >= 2) {
      // Tables often continue onto the next page with only numbers on it.
      keep.add(p.page);
      keep.add(p.page + 1);
      keep.add(p.page - 1);
    }
  }
  // Customer, site and address details usually sit on the first pages.
  keep.add(1);
  keep.add(2);
  const all = pages.map((p) => p.page);
  const kept = all.filter((n) => keep.has(n));
  // Not worth a partial read when almost everything is relevant anyway.
  if (kept.length >= total * 0.9) return { keep: all, skipped: [] };
  return { keep: kept, skipped: all.filter((n) => !keep.has(n)) };
}

/** "3–7, 12, 15–16" */
export function pageRanges(pages: number[]): string {
  const out: string[] = [];
  let start = pages[0];
  let prev = pages[0];
  for (const p of [...pages.slice(1), Number.NaN]) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    out.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = p;
    prev = p;
  }
  return out.join(", ");
}
