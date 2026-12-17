/**
 * Feeder identity and conductor composition (pure).
 *
 * Two feeder observations are the same run only with compatible building,
 * BOTH endpoints, sets, conductors and raceway. A destination alone is never
 * a duplicate key: normal source → ATS-1 and generator → ATS-1 stay separate.
 * Phase / neutral / ground counts come only from explicit drawing text.
 */

export type FeederIdentityInput = {
  building: string | null;
  from: string | null;
  to: string | null;
  sets: number | null;
  conductorsPerSet: number | null;
  conductorSize: string | null;
  conduitSize: string | null;
};

const norm = (s: string | null | undefined) =>
  s ? s.toUpperCase().replace(/[\s.\-_]+/g, "") : null;

/**
 * Merge key, or null when the observation cannot be identified well enough
 * to merge with anything (it is kept as its own run).
 */
export function feederMergeKey(f: FeederIdentityInput): string | null {
  const from = norm(f.from);
  const to = norm(f.to);
  if (!from || !to || from === "?" || to === "?") return null;
  return [
    norm(f.building) ?? "UNKNOWN-BUILDING",
    from,
    to,
    f.sets ?? "?",
    f.conductorsPerSet ?? "?",
    norm(f.conductorSize) ?? "?",
    norm(f.conduitSize) ?? "?",
  ].join("|");
}

/**
 * Explicit composition: "3#4/0, 1#4/0N, 1#4G" or "4#500KCMIL (3 PH + N) & 1#2/0 GND".
 * Returns nulls for anything not stated — never inferred from voltage/system.
 */
export function conductorComposition(text: string | null): {
  phase: number | null;
  neutral: number | null;
  ground: number | null;
} {
  const t = (text ?? "").toUpperCase().replace(/\s+/g, " ");
  let phase: number | null = null;
  let neutral: number | null = null;
  let ground: number | null = null;
  let untagged = 0;
  for (const m of t.matchAll(
    /(\d+)\s*-?\s*#\s*(\d+\/0|\d+)\s*(?:AWG|KCMIL|MCM)?\s*(N(?:EUT(?:RAL)?)?|G(?:ND|ROUND)?|EGC|PH(?:ASE)?)?\b/g,
  )) {
    const n = Number(m[1]);
    const tag = m[3] ?? "";
    if (/^N/.test(tag)) neutral = (neutral ?? 0) + n;
    else if (/^(G|EGC)/.test(tag)) ground = (ground ?? 0) + n;
    else if (/^PH/.test(tag)) phase = (phase ?? 0) + n;
    else untagged += n;
  }
  // Unlabelled conductors are phase ONLY when the neutral is labelled
  // separately in the same callout (the composition is then explicit).
  if (phase === null && neutral !== null && untagged > 0) phase = untagged;
  const ph = /\((\d)\s*PH(?:ASE)?\s*\+\s*N\)/.exec(t);
  if (ph) {
    phase = Number(ph[1]);
    neutral = 1;
  }
  return { phase, neutral, ground };
}

// ─── per-view scales and measured length ────────────────────────────────

export type ViewScale = {
  label: string;
  box: { x: number; y: number; w: number; h: number };
  /** Real feet per PDF point; null for NTS / unreadable. */
  feetPerPoint: number | null;
};

const SCALE_RE =
  /SCALE\s*:?\s*(N\.?T\.?S\.?|NONE|NOT TO SCALE|(\d+)(?:\s*\/\s*(\d+))?\s*"\s*=\s*1'\s*-?\s*0?"?)/i;

/** Scale notes on a page (each applies to its nearest view). */
export function viewScales(
  items: { str: string; box: ViewScale["box"] }[],
): ViewScale[] {
  const out: ViewScale[] = [];
  for (const i of items) {
    const m = SCALE_RE.exec(i.str.toUpperCase());
    if (!m) continue;
    if (/N\.?T\.?S|NONE|NOT TO SCALE/.test(m[1])) {
      out.push({ label: m[0], box: i.box, feetPerPoint: null });
      continue;
    }
    const inches = m[3] ? Number(m[2]) / Number(m[3]) : Number(m[2]);
    // `inches` of paper = 1 foot; 72 points per inch.
    out.push({
      label: m[0],
      box: i.box,
      feetPerPoint: inches > 0 ? 1 / (inches * 72) : null,
    });
  }
  return out;
}

/**
 * Route length: explicit dimension first; else calibrated geometry under the
 * view's own scale. NTS or no scale → null with the reason (never a guess).
 */
export function routeLength(input: {
  statedFeet?: number | null;
  vertices?: { x: number; y: number }[];
  scale?: ViewScale | null;
}): {
  feet: number | null;
  basis: "stated" | "measured" | "unknown";
  why: string;
} {
  if (input.statedFeet !== undefined && input.statedFeet !== null)
    return {
      feet: input.statedFeet,
      basis: "stated",
      why: `dimension stated on the drawing (${input.statedFeet} ft)`,
    };
  const v = input.vertices ?? [];
  if (v.length < 2)
    return {
      feet: null,
      basis: "unknown",
      why: "no stated length and no route drawn",
    };
  if (!input.scale)
    return {
      feet: null,
      basis: "unknown",
      why: "view has no scale; geometric length refused",
    };
  if (input.scale.feetPerPoint === null)
    return {
      feet: null,
      basis: "unknown",
      why: `view is ${input.scale.label} (not to scale); geometric length refused`,
    };
  let pts = 0;
  for (let i = 1; i < v.length; i++)
    pts += Math.hypot(v[i].x - v[i - 1].x, v[i].y - v[i - 1].y);
  const feet = Math.round(pts * input.scale.feetPerPoint * 100) / 100;
  return {
    feet,
    basis: "measured",
    why: `${v.length} vertices, ${Math.round(pts)} pt at ${input.scale.label}`,
  };
}

/** Persisted route evidence on a feeder (estimator-drawn vertices). */
export type FeederRoute = {
  sheetLabel: string;
  /** Stable takeoff-sheet id chosen by the user (preferred over the label). */
  sheetId?: number | null;
  /** Building the route is drawn in (disambiguates repeated labels). */
  building?: string | null;
  /** Filled by the server: the exact source the route was measured on. */
  source?: RouteSource;
  /** Vertices in PDF points of the source sheet (coordinate contract). */
  vertices: { x: number; y: number }[];
  /** Which scale note of that sheet/view the route is measured under. */
  scaleLabel: string | null;
  /** Filled by the server: result of the measurement. */
  feet?: number | null;
  why?: string;
};

export type RouteSource = {
  sheetId: number;
  building: string | null;
  sheetLabel: string;
  fileHash: string;
  page: number;
  scaleText: string | null;
  scaleLabel: string | null;
  widthPt: number | null;
  heightPt: number | null;
  /** Coordinate frame of the vertices. */
  frame: "pdf-points";
};

export type RouteSheetRow = {
  id: number;
  sheetLabel: string | null;
  building: string | null;
  fileHash: string;
  pageNumber: number;
  scaleText: string | null;
  scaleNone: boolean;
  widthPt: number | null;
  heightPt: number | null;
};

/**
 * Exact source for a route. A stable sheet id wins; otherwise the label
 * (bare "E311" or building-qualified "CRES-E311") plus optional building
 * must identify exactly ONE sheet — two buildings' E311 are never resolved
 * by row order.
 */
export function resolveRouteSheet(
  route: FeederRoute,
  sheets: RouteSheetRow[],
): { sheet: RouteSheetRow } | { error: string } {
  if (route.sheetId != null) {
    const s = sheets.find((x) => x.id === route.sheetId);
    if (!s) return { error: "That sheet is not part of this takeoff." };
    if (route.building != null && (s.building ?? null) !== route.building)
      return { error: "The chosen sheet belongs to a different building." };
    return { sheet: s };
  }
  const norm = (v: string) => v.replace(/\s+/g, "").toUpperCase();
  const want = norm(route.sheetLabel ?? "");
  if (!want) return { error: "Choose the sheet the route is drawn on." };
  const hits = sheets.filter((s) => {
    if (!s.sheetLabel) return false;
    const label = norm(s.sheetLabel);
    const qualified = s.building ? norm(`${s.building}-${s.sheetLabel}`) : null;
    if (label !== want && qualified !== want) return false;
    if (route.building != null) return (s.building ?? null) === route.building;
    return true;
  });
  if (!hits.length)
    return { error: `Sheet ${route.sheetLabel} is not part of this takeoff.` };
  if (hits.length > 1)
    return {
      error: `Sheet ${route.sheetLabel} is ambiguous: it exists in ${hits
        .map((h) => h.building ?? "an unknown building")
        .join(", ")}. Choose the building/sheet the route is on.`,
    };
  return { sheet: hits[0] };
}

/** Vertices must lie inside the source page (PDF points). */
export function routeVerticesError(
  vertices: { x: number; y: number }[],
  sheet: { widthPt: number | null; heightPt: number | null },
): string | null {
  if (vertices.length < 2) return "A route needs at least two points.";
  if (vertices.some((v) => !Number.isFinite(v.x) || !Number.isFinite(v.y)))
    return "Route vertices must be numbers (PDF points).";
  if (vertices.some((v) => v.x < 0 || v.y < 0))
    return "Route points must be inside the sheet (no negative coordinates).";
  if (
    sheet.widthPt != null &&
    sheet.heightPt != null &&
    vertices.some(
      (v) => v.x > sheet.widthPt! + 0.5 || v.y > sheet.heightPt! + 0.5,
    )
  )
    return `Route points must be inside the sheet (${Math.round(sheet.widthPt)} × ${Math.round(sheet.heightPt)} points).`;
  return null;
}

/**
 * Measure a persisted route under the sheet's own scale notes. With several
 * view scales the chosen label must match one; NTS / no scale → unresolved.
 */
export function measureFeederRoute(input: {
  route: FeederRoute;
  sheetScaleText: string | null;
  sheetScaleNone: boolean;
}): { feet: number | null; basis: "measured" | "unknown"; why: string } {
  if (input.sheetScaleNone)
    return {
      feet: null,
      basis: "unknown",
      why: `${input.route.sheetLabel} is marked "Scale: None"; measured length refused`,
    };
  const notes = viewScales(
    (input.sheetScaleText ?? "")
      .split(/\s*[;|]\s*|\n/)
      .filter(Boolean)
      .map((t) => ({
        str: /SCALE/i.test(t) ? t : `SCALE: ${t}`,
        box: { x: 0, y: 0, w: 0, h: 0 },
      })),
  );
  if (!notes.length)
    return {
      feet: null,
      basis: "unknown",
      why: `no scale read for ${input.route.sheetLabel}; measured length refused`,
    };
  const pick = input.route.scaleLabel
    ? notes.find((n) =>
        n.label
          .replace(/\s+/g, "")
          .toUpperCase()
          .includes(
            input.route.scaleLabel?.replace(/\s+/g, "").toUpperCase() ?? "",
          ),
      )
    : notes.length === 1
      ? notes[0]
      : null;
  if (!pick)
    return {
      feet: null,
      basis: "unknown",
      why: `${input.route.sheetLabel} has ${notes.length} view scales (${notes.map((n) => n.label).join("; ")}); choose the view the route is on`,
    };
  const r = routeLength({ vertices: input.route.vertices, scale: pick });
  return {
    feet: r.feet,
    basis: r.basis === "measured" ? "measured" : "unknown",
    why: `${input.route.sheetLabel}: ${r.why}`,
  };
}
