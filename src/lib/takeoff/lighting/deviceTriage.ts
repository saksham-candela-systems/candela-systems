/**
 * Relevance triage for the selected-system device picture reader. Pure.
 *
 * A page is only sent to the (paid, slow) device reader when its discipline,
 * its own text or its view type gives a reason to expect selected device
 * scope. Electrical coordination drawn on other disciplines is preserved
 * when the DRAWING shows it (a selected-system title or device/equipment
 * labels in the plan area); a keyword only in notes or a bare "ceiling plan"
 * title on another discipline is a weak hint and becomes "review" (visible,
 * unresolved, not auto-read). Unidentified scans are read. Everything else
 * gets a visible "exclude" with the reason — never a silent skip. Sheet ids
 * are normalised (building prefix removed) before the discipline check.
 */
import { contextRegions, expandText } from "./nativeTags";
import { normalizeSheetId, SERIES_SYSTEMS } from "./readingPlan";
import type { Box, DeviceTriage, PageRecord } from "./types";

type Sys = string;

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
  return normalizeSheetId(sheet).series;
}

/** A selected-system title on another discipline's sheet (coordination plan). */
const TITLE_SYSTEM =
  /\b(ELECTRICAL|POWER|FIRE ALARM|TECHNOLOGY|TELECOM|SECURITY|AUDIO|VIDEO|SIGNAL|SYSTEMS)\b/i;
/** Device / equipment words that, written in the plan area, are symbol evidence. */
const SYMBOL_EVIDENCE =
  /\b(RECEPTACLES?|DUPLEX|GFCI|GFI|J-?BOX|JUNCTION BOX|DISCONNECT|OCCUPANCY SENSOR|WALL SWITCH|FLOOR BOX|POKE[- ]THRU|DATA (?:OUTLET|DROP)|CARD READER|SMOKE DETECTOR|STROBE|PULL STATION|CAMERA|SPEAKER|PROJECTOR|PANEL(?:BOARD)?\s+[A-Z0-9-]+|EQUIPMENT CONNECTION)\b/i;

const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const within = (b: Box, r: Box) => {
  const c = centre(b);
  return c.x >= r.x && c.x <= r.x + r.w && c.y >= r.y && c.y <= r.y + r.h;
};

/**
 * Device / equipment labels written in the DRAWING area (outside notes,
 * legends, schedules and the title block). A word in a general note is not
 * symbol evidence; a callout beside a symbol in the plan is.
 */
export function drawingAreaEvidence(
  page: Pick<PageRecord, "textItems"> & {
    excludedRegions?: PageRecord["excludedRegions"];
  },
): { label: string; box: Box }[] {
  const items = expandText(page as PageRecord);
  if (!items.length) return [];
  const regions = [
    ...(page.excludedRegions ?? []),
    ...contextRegions(items),
  ].map((r) => r.box);
  return items
    .filter(
      (i) =>
        i.str.trim().length <= 60 &&
        SYMBOL_EVIDENCE.test(i.str) &&
        // Numbered note paragraphs are notes even outside a NOTES block.
        !/^\s*\d+[.)]\s/.test(i.str) &&
        !regions.some((r) => within(i.box, r)),
    )
    .map((i) => ({ label: i.str.trim(), box: i.box }));
}

export function triageDevicePage(input: {
  page: Pick<
    PageRecord,
    "sheet" | "title" | "kind" | "hasText" | "textItems"
  > & { excludedRegions?: PageRecord["excludedRegions"] };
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
  // An identified scan of another discipline whose title only says
  // "ceiling plan": a weak hint, kept for review instead of a full-sheet read.
  if (
    page.sheet &&
    series &&
    !SERIES_SYSTEMS[series] &&
    !named.length &&
    !lightingPlan &&
    !(page.textItems ?? []).length
  )
    return {
      disposition: "review",
      reason: `${series} sheet ${page.sheet} (scan) — title shows a ceiling plan but no selected system; not picture-read automatically. Open it to include it.`,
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
  // Another discipline's sheet WITH a text layer (architectural,
  // mechanical, plumbing, civil…): coordination scope is read only on
  // drawing evidence — a selected-system title or device/equipment labels
  // in the plan area. A keyword in notes or "ceiling plan" alone is a weak
  // hint: the page stays visible as unresolved review, not a full read.
  if (series && !SERIES_SYSTEMS[series] && !lightingPlan) {
    const ev = drawingAreaEvidence(page);
    const titleNamesSystem = TITLE_SYSTEM.test(title);
    if (ev.length || titleNamesSystem) {
      const sys = sel([...named, ...(ev.length ? ["electrical"] : [])]);
      const systems = sys.length ? sys : fallback;
      return {
        disposition: "include",
        reason: titleNamesSystem
          ? `Coordination sheet: title "${title.slice(0, 60)}" names a selected system`
          : `Coordination evidence in the plan area: "${ev[0].label.slice(0, 40)}"${ev.length > 1 ? ` (+${ev.length - 1} more)` : ""}`,
        systems,
      };
    }
    const allText = (page.textItems ?? []).map((i) => i[0]).join(" ");
    const weak =
      named.length ||
      DEVICE_WORDS.test(allText) ||
      CEILING_VIEW.test(title) ||
      CEILING_VIEW.test(allText.slice(0, 4000));
    if (weak)
      return {
        disposition: "review",
        reason:
          `${series} sheet ${page.sheet ?? ""}: ${CEILING_VIEW.test(title) ? "ceiling plan" : "selected-system words appear only in notes/legends"} — no device symbol evidence in the drawing area, so it is not picture-read automatically. Open it to include it.`.replace(
            /\s+:/,
            ":",
          ),
        systems: [],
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
