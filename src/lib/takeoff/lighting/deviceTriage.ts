/**
 * Relevance triage for the selected-system device picture reader. Pure.
 *
 * A page is only sent to the (paid, slow) device reader when its discipline,
 * its own text or its view type gives a reason to expect selected device
 * scope. Electrical scope drawn on other disciplines is preserved: any page
 * whose text names a selected system or carries device words is included,
 * ceiling plans are read as "uncertain", and pages without a text layer
 * (scans) are always read. Everything else gets a visible "exclude" with the
 * reason — never a silent skip.
 */
import type { DeviceTriage, PageRecord } from "./types";

type Sys = string;

/** Drawing series whose sheets carry selected-system devices by definition. */
const SERIES_SYSTEMS: Record<string, Sys[]> = {
  E: ["electrical"],
  ED: ["electrical"],
  EP: ["electrical"],
  EL: ["electrical"],
  ES: ["electrical"],
  FA: ["fire_alarm"],
  T: ["communications"],
  TD: ["communications"],
  TY: ["communications"],
  TS: ["security"],
  SEC: ["security"],
  AV: ["av"],
  TL: ["theatrical"],
  TR: ["rigging"],
};

const DEVICE_WORDS =
  /\b(RECEPTACLES?|DUPLEX|GFCI|J-?BOX|JUNCTION BOX|DISCONNECT|OCCUPANCY SENSOR|LIGHT(?:ING)? CONTROL|WALL SWITCH|FLOOR BOX|POKE[- ]THRU|DATA (?:OUTLET|DROP)|CARD READER|SMOKE DETECTOR|STROBE)\b/i;
const NOTES_ONLY_VIEW =
  /\b(GENERAL NOTES|NOTES|LEGENDS?|SYMBOLS?|ABBREVIATIONS|SPECIFICATIONS?|COVER|INDEX|TITLE SHEET)\b/i;
const RISER_VIEW = /\b(RISER|ONE[- ]?LINE|SINGLE[- ]?LINE|DIAGRAM)\b/i;
const CEILING_VIEW = /REFLECTED CEILING|\bRCP\b|CEILING PLAN/i;
const DEVICE_VIEW =
  /\b(POWER|SIGNAL|SYSTEMS?|DEVICES?|TECHNOLOGY|SECURITY|FIRE ALARM|AUDIO|VIDEO|STAGE)\b.*\bPLAN/i;
const NON_DEVICE_VIEW =
  /\b(ELEVATIONS?|SECTIONS?|DETAILS?|SCHEDULES?|DOOR|WINDOW|FINISH|PARTITION|WALL TYPES?|STAIR|ROOF|FOUNDATION|FRAMING|GRADING|SITE|LANDSCAP|COVER|INDEX|GENERAL NOTES|CODE|LIFE SAFETY|DIAGRAM|SPECIFICATIONS?)\b/i;

export function seriesOf(sheet: string | null): string {
  if (!sheet) return "";
  const s = sheet
    .toUpperCase()
    .replace(/^SHS\d-?/, "")
    .replace(/^[A-Z]{2,6}-(?=[A-Z]{1,3}-?(?:\d|SEC|SV|TEL))/, "");
  return /^[A-Z]+/.exec(s)?.[0] ?? "";
}

export function triageDevicePage(input: {
  page: Pick<PageRecord, "sheet" | "title" | "kind" | "hasText" | "textItems">;
  /** Device systems allowed by the project scope (counted when evidenced). */
  selected: Sys[];
  /**
   * Systems to read when the content cannot be checked (scan / uncertain
   * view): the explicitly selected systems, or electrical by default.
   */
  defaults?: Sys[];
  /** Systems the page's own text names. */
  named: Sys[];
}): DeviceTriage {
  const { page, selected } = input;
  const sel = (xs: Sys[]) => [
    ...new Set(xs.filter((x) => selected.includes(x))),
  ];
  const defaults = input.defaults ?? selected;
  const fallback = defaults.includes("electrical") ? ["electrical"] : defaults;
  const named = sel(input.named);
  const series = seriesOf(page.sheet);
  const title = page.title ?? "";
  const lightingPlan =
    page.kind === "lighting_plan" ||
    page.kind === "enlarged_plan" ||
    page.kind === "removal_plan";

  if (!selected.length || !defaults.length)
    return {
      disposition: "exclude",
      reason: "No device system is selected.",
      systems: [],
    };

  // An IDENTIFIED sheet of a discipline outside the selected device series
  // (architectural, mechanical, civil… — identified by its text layer or by
  // title-block OCR) is not device-read unless its title names a selected
  // system or shows a ceiling plan; it stays listed with this reason.
  // Unidentified scans are never excluded this way.
  if (
    page.sheet &&
    series &&
    !SERIES_SYSTEMS[series] &&
    !named.length &&
    !lightingPlan &&
    !(page.textItems ?? []).length &&
    !CEILING_VIEW.test(title)
  )
    return {
      disposition: "exclude",
      reason: `${series} sheet ${page.sheet}${page.hasText ? "" : " (scan identified by title block)"} — outside the selected device systems; its title names none of them. Open it to include it.`,
      systems: [],
    };
  // A scan cannot be checked without reading: every selected system.
  if (!page.hasText || !(page.textItems ?? []).length)
    return {
      disposition: SERIES_SYSTEMS[series] ? "include" : "uncertain",
      reason:
        "No text layer (scan) — content cannot be checked without reading",
      systems: [...defaults],
    };
  if (SERIES_SYSTEMS[series]) {
    // The prefix alone is not evidence: an E-series notes/legend/schedule
    // sheet with a text layer is read as text (scope notes, legends,
    // schedules) and reviewed, not device-counted by picture. Risers and
    // one-lines stay in (equipment + feeders); scans were handled above.
    const seriesText = (page.textItems ?? []).map((i) => i[0]).join(" ");
    if (
      NOTES_ONLY_VIEW.test(title) &&
      !RISER_VIEW.test(title) &&
      !DEVICE_WORDS.test(seriesText) &&
      !lightingPlan &&
      !/\bPLANS?\b/i.test(title)
    )
      return {
        disposition: "exclude",
        reason: `${series} series ${NOTES_ONLY_VIEW.exec(title)?.[0]?.toLowerCase() ?? "notes"} sheet — scope read from its text, no plan view to count`,
        systems: [],
      };
    const sys = sel([
      ...SERIES_SYSTEMS[series],
      ...named,
      ...(lightingPlan ? ["electrical"] : []),
    ]);
    if (sys.length)
      return {
        disposition: "include",
        reason: `${series} series sheet`,
        systems: sys,
      };
  }
  if (named.length || lightingPlan) {
    const sys = sel([...named, ...(lightingPlan ? ["electrical"] : [])]);
    if (sys.length)
      return {
        disposition: "include",
        reason: named.length
          ? `Page text names ${named.join(", ").replace(/_/g, " ")}`
          : "Lighting plan (carries switches/sensors)",
        systems: sys,
      };
  }
  const text = (page.textItems ?? []).map((i) => i[0]).join(" ");
  if (!page.hasText || !text.trim())
    return {
      disposition: "uncertain",
      reason:
        "No text layer (scan) — content cannot be checked without reading",
      systems: fallback,
    };
  if (DEVICE_WORDS.test(text))
    return {
      disposition: "include",
      reason: "Page text shows electrical devices",
      systems: sel(["electrical", ...named]).length
        ? sel(["electrical", ...named])
        : fallback,
    };
  if (CEILING_VIEW.test(title) || CEILING_VIEW.test(text.slice(0, 4000)))
    return {
      disposition: "uncertain",
      reason: "Ceiling plan (may show sensors/devices)",
      systems: fallback,
    };
  if (DEVICE_VIEW.test(title))
    return {
      disposition: "uncertain",
      reason: `View "${title.slice(0, 60)}" may show devices`,
      systems: fallback,
    };
  const view = NON_DEVICE_VIEW.exec(title)?.[0];
  return {
    disposition: "exclude",
    reason: `${series || "Unnumbered"} sheet${view ? ` (${view.toLowerCase()})` : ""}: text names no selected system`,
    systems: [],
  };
}
