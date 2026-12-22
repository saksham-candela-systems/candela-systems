/**
 * View-level scope and system accounting (pure).
 *
 *  - Alternates (BASE / EC-n / Alternate No. n) are assigned per VIEW, from
 *    markers inside the view or its title — before aggregation. A page that
 *    names several alternates never defaults an unassigned view to BASE; the
 *    observation is "unresolved" instead.
 *  - Systems are detected from page content (FA on E sheets, security/AV on
 *    E-SEC sheets), independent of the drawing prefix; a selected system with
 *    content but no reader that processed it is reported incomplete.
 */
import type { Rect } from "./geometry";

export type Item = { str: string; box: Rect };

export type ViewScope =
  | { kind: "base"; why: string }
  | { kind: "alternate"; id: string; why: string; pageLevel?: boolean }
  | { kind: "unresolved"; candidates: string[]; why: string };

const ALT_RE =
  /\bALT(?:ERNATE)?\.?\s*#?\s*(EC-\d+)\b|\b(EC-\d+)\b|\bALTERNATE\s*(?:NO\.?|#)\s*(\d+)\b|\bALT\.?\s*#\s*(\d+)\b/gi;
const BASE_RE = /\bBASE\s+BID\b/i;
const VIEW_RE =
  /\b(PLAN|ENLARGED|DETAIL|RISER|ONE[- ]LINE|DIAGRAM|SCHEDULE|ELEVATION|QUANTIT(Y|IES)|TABLE|SECTION)\b/i;

export function altIdsIn(text: string): string[] {
  const ids: string[] = [];
  for (const m of text.matchAll(ALT_RE)) {
    const id = (m[1] ?? m[2])?.toUpperCase() ?? `ALT-${m[3] ?? m[4]}`;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export type View = { title: string; box: Rect; alts: string[]; base: boolean };

const cx = (r: Rect) => r.x + r.w / 2;
const cy = (r: Rect) => r.y + r.h / 2;

/** View titles: short title-like lines naming a drawing view. */
export function viewsOn(items: Item[]): View[] {
  return items
    .filter((i) => {
      const t = i.str.trim();
      return (
        t.length >= 4 &&
        t.length <= 90 &&
        VIEW_RE.test(t) &&
        t === t.toUpperCase()
      );
    })
    .map((i) => ({
      title: i.str.trim(),
      box: i.box,
      alts: altIdsIn(i.str),
      base: BASE_RE.test(i.str),
    }));
}

/**
 * Nearest view to a point; titles normally sit BELOW their view, so a title
 * above the point is penalised.
 */
export function nearestView(views: View[], box: Rect): View | null {
  let best: View | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const v of views) {
    const dx = cx(v.box) - cx(box);
    const dy = cy(v.box) - cy(box);
    const d = Math.hypot(dx, dy * (dy < 0 ? 2.5 : 1));
    if (d < bestD) {
      bestD = d;
      best = v;
    }
  }
  return best;
}

/** Assign every alternate marker on the page to its nearest view. */
export function pageScopes(items: Item[]): {
  views: View[];
  markers: { id: string; box: Rect; inTitle: boolean }[];
} {
  const views = viewsOn(items);
  const markers: { id: string; box: Rect; inTitle: boolean }[] = [];
  for (const i of items)
    for (const id of altIdsIn(i.str)) {
      const inTitle = views.some((v) => v.box === i.box);
      markers.push({ id, box: i.box, inTitle });
      if (!inTitle) {
        const v = nearestView(views, i.box);
        if (
          v &&
          !v.alts.includes(id) &&
          Math.hypot(cx(v.box) - cx(i.box), cy(v.box) - cy(i.box)) < 0.25
        )
          v.alts.push(id);
      }
    }
  for (const i of items)
    if (BASE_RE.test(i.str)) {
      const v = nearestView(views, i.box);
      if (v) v.base = true;
    }
  return { views, markers };
}

export function scopeForBox(
  page: { views: View[]; markers: { id: string }[] },
  box: Rect | null,
): ViewScope {
  const pageAlts = [...new Set(page.markers.map((m) => m.id))];
  if (!pageAlts.length)
    return { kind: "base", why: "no alternate named on the page" };
  const v = box ? nearestView(page.views, box) : null;
  if (v) {
    if (v.alts.length === 1)
      return {
        kind: "alternate",
        id: v.alts[0],
        why: `view "${v.title}" is marked ${v.alts[0]}`,
      };
    if (v.alts.length > 1)
      return {
        kind: "unresolved",
        candidates: v.alts,
        why: `view "${v.title}" names several alternates (${v.alts.join(", ")})`,
      };
    if (v.base)
      return { kind: "base", why: `view "${v.title}" is marked BASE BID` };
    // Every alternate on the page is written in another view's own title
    // ("… LIGHTING PLAN - ALT EC-1"): the unmarked view is not that view.
    const titled = page.views.filter((o) => o !== v && o.alts.length);
    const inTitles = new Set(
      (page as { markers: { id: string; inTitle?: boolean }[] }).markers
        .filter((m) => m.inTitle)
        .map((m) => m.id),
    );
    if (titled.length && pageAlts.every((a) => inTitles.has(a)))
      return {
        kind: "base",
        why: `view "${v.title}" is not marked; ${pageAlts.join(", ")} is the title of ${titled.map((o) => `"${o.title}"`).join(", ")}`,
      };
  }
  if (pageAlts.length === 1)
    return {
      kind: "alternate",
      id: pageAlts[0],
      pageLevel: true,
      why: `page names only ${pageAlts[0]}; view not marked — confirm`,
    };
  return {
    kind: "unresolved",
    candidates: pageAlts,
    why: `page names several alternates (${pageAlts.join(", ")}) and this view is not marked — not put in BASE`,
  };
}

export function scopeLabel(s: ViewScope): string {
  return s.kind === "base"
    ? "BASE"
    : s.kind === "alternate"
      ? s.id
      : "UNRESOLVED";
}

// ─── systems ────────────────────────────────────────────────────────────

export type SystemKey =
  | "electrical"
  | "lighting"
  | "fire_alarm"
  | "communications"
  | "security"
  | "av"
  | "theatrical"
  | "rigging";

const SYSTEM_EVIDENCE: [SystemKey, RegExp][] = [
  [
    "fire_alarm",
    /\bFIRE ALARM\b|\bFACP\b|\bSMOKE DETECTOR\b|\bHORN[/ ]STROBE\b|\bPULL STATION\b|\bNAC PANEL\b|\bANNUNCIATOR\b/i,
  ],
  [
    "security",
    /\bCARD READER\b|\bDOOR CONTACT\b|\bCAMERA\b|\bACCESS CONTROL\b|\bINTRUSION\b/i,
  ],
  [
    "communications",
    /\bCAT ?6\b|\bWIRELESS ACCESS POINT\b|\bWAP\b|\bTEL\/DATA\b|\bDATA OUTLET\b|\bIDF\b|\bMDF\b/i,
  ],
  [
    "av",
    /\bPROJECTOR\b|\bINTERACTIVE DISPLAY\b|\bSPEAKER\b|\bAUDIO ?VISUAL\b|\bPA SYSTEM\b|\bCLOCK\b/i,
  ],
  ["theatrical", /\bTHEATRICAL\b|\bDIMMER RACK\b|\bDMX\b|\bSTAGE LIGHTING\b/i],
  ["rigging", /\bRIGGING\b|\bFLY SYSTEM\b|\bCURTAIN TRACK\b|\bBATTEN\b/i],
  ["lighting", /\bLIGHTING PLAN\b|\bFIXTURE SCHEDULE\b|\bLUMINAIRE\b/i],
  [
    "electrical",
    /\bPANELBOARD\b|\bRECEPTACLE\b|\bPOWER PLAN\b|\bONE[- ]LINE\b|\bFEEDER\b/i,
  ],
];

/** Systems evidenced by a page's own text, regardless of drawing prefix. */
export function systemsOnPage(text: string): SystemKey[] {
  return SYSTEM_EVIDENCE.filter(([, re]) => re.test(text)).map(([k]) => k);
}

export type SystemCoverage = {
  system: SystemKey;
  selected: boolean;
  sheets: string[];
  processed: boolean;
  status:
    | "processed"
    | "incomplete"
    | "not_selected"
    | "not_found"
    | "excluded";
  why: string;
};

/**
 * `processedBy` lists the systems an active reader actually counted (the
 * lighting reader, each bid trade reader, a general takeoff run).
 */
export function systemCoverage(input: {
  pages: { sheet: string; text: string }[];
  selected: SystemKey[];
  processedBy: SystemKey[];
  /** Systems explicitly outside project scope, with the recorded reason. */
  excluded?: { system: SystemKey; reason: string }[];
}): SystemCoverage[] {
  const found = new Map<SystemKey, string[]>();
  for (const p of input.pages)
    for (const s of systemsOnPage(p.text))
      found.set(s, [...(found.get(s) ?? []), p.sheet]);
  const all = new Set<SystemKey>([...found.keys(), ...input.selected]);
  return [...all].sort().map((system) => {
    const sheets = [...new Set(found.get(system) ?? [])];
    const selected = input.selected.includes(system);
    const processed = input.processedBy.includes(system);
    const ex = input.excluded?.find((e) => e.system === system);
    const status: SystemCoverage["status"] = ex
      ? "excluded"
      : !selected
        ? "not_selected"
        : !sheets.length
          ? "not_found"
          : processed
            ? "processed"
            : "incomplete";
    return {
      system,
      selected,
      sheets,
      processed,
      status,
      why:
        status === "excluded"
          ? `excluded from project scope: ${ex?.reason}`
          : status === "incomplete"
            ? `${system.replace("_", " ")} content on ${sheets.slice(0, 8).join(", ")}${sheets.length > 8 ? "…" : ""} was not counted by any reader — this system is incomplete`
            : status === "not_found"
              ? `selected but no ${system.replace("_", " ")} content was found`
              : status === "processed"
                ? `counted (${sheets.length} sheet(s))`
                : "not in the selected project scope",
    };
  });
}
