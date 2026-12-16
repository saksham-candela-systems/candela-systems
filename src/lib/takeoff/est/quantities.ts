/**
 * Deterministic length and assembly arithmetic. Lengths come only from a
 * calibrated view; NTS views and missing routes stay unknown (null).
 */

export type Calibration = {
  /** Real feet per PDF point in this view. */
  feetPerPoint: number;
  source: string;
};

/**
 * "1/8\" = 1'-0\"" → feet per PDF point (72 pt = 1 in). Returns null for
 * NTS / "AS NOTED" / unreadable scales.
 */
export function calibrateFromScale(scale: string): Calibration | null {
  const s = scale.toUpperCase().replace(/\s+/g, "");
  if (/NTS|NOTTOSCALE|NONE|ASNOTED/.test(s)) return null;
  const m =
    /^(?:SCALE:)?(\d+)(?:\/(\d+))?(?:-(\d+)\/(\d+))?"=(\d+)'(?:-(\d+)")?$/.exec(
      s,
    );
  if (!m) return null;
  let inches = Number(m[1]) / (m[2] ? Number(m[2]) : 1);
  if (m[3]) inches = Number(m[1]) + Number(m[3]) / Number(m[4]);
  const feet = Number(m[5]) + (m[6] ? Number(m[6]) / 12 : 0);
  if (!inches || !feet) return null;
  return { feetPerPoint: feet / (inches * 72), source: scale };
}

/** Calibration from a dimension drawn on the view (two points + stated feet). */
export function calibrateFromDimension(
  a: { x: number; y: number },
  b: { x: number; y: number },
  feet: number,
): Calibration {
  const pts = Math.hypot(b.x - a.x, b.y - a.y);
  if (!pts || feet <= 0) throw new Error("Invalid dimension for calibration");
  return { feetPerPoint: feet / pts, source: `dimension ${feet} ft` };
}

/** Route length in feet along the drawn polyline; null without calibration. */
export function polylineFeet(
  pts: { x: number; y: number }[],
  cal: Calibration | null,
): number | null {
  if (!cal || pts.length < 2) return null;
  let d = 0;
  for (let i = 1; i < pts.length; i++)
    d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return d * cal.feetPerPoint;
}

export type FeederSpec = {
  sets: number;
  /** Phase + neutral conductors per set, by size (mixed sizes allowed). */
  conductors: { size: string; count: number }[];
  grounds: { size: string; count: number }[];
  /** Raceways per set (1 = one conduit per set). */
  racewaysPerSet: number;
  racewaySize: string;
};

export type FeederQty = {
  runFeet: number | null;
  conductorFeet: Record<string, number | null>;
  groundFeet: Record<string, number | null>;
  conduitFeet: number | null;
  unresolved: string[];
};

/**
 * run = route + separately identified allowances. Conductor feet = sets ×
 * per-set count × run; conduit feet = raceways × run. Waste is NOT applied
 * here: purchase quantities apply waste later and never lengthen the route.
 */
export function feederQuantities(
  spec: FeederSpec,
  routeFeet: number | null,
  allowances: { riseFeet?: number; terminationFeet?: number } = {},
): FeederQty {
  const unresolved: string[] = [];
  const run =
    routeFeet === null
      ? null
      : routeFeet +
        (allowances.riseFeet ?? 0) +
        (allowances.terminationFeet ?? 0);
  if (run === null) unresolved.push("route length not measured or stated");
  const per = (items: { size: string; count: number }[]) =>
    Object.fromEntries(
      items.map((c) => [
        c.size,
        run === null ? null : spec.sets * c.count * run,
      ]),
    );
  return {
    runFeet: run,
    conductorFeet: per(spec.conductors),
    groundFeet: per(spec.grounds),
    conduitFeet: run === null ? null : spec.sets * spec.racewaysPerSet * run,
    unresolved,
  };
}

/** "(2) SETS OF 4-#500MCM & 1-#2/0 GND IN (2) 4\"C" → FeederSpec. */
export function parseFeeder(text: string): FeederSpec | null {
  const t = text.toUpperCase().replace(/\s+/g, " ");
  const c = /(\d+)\s*-?\s*#\s*(\d+\/0|\d+)\s*(MCM|KCMIL)?/.exec(t);
  if (!c) return null;
  const sets = Number(/\((\d+)\)\s*SETS?/.exec(t)?.[1] ?? 1);
  const g =
    /&\s*(\d+)\s*-?\s*#\s*(\d+\/0|\d+)\s*(?:MCM|KCMIL)?\s*G(?:ND|ROUND)?/.exec(
      t,
    );
  const r =
    /IN\s*(?:\((\d+)\)\s*)?([\d-]+(?:\/\d)?)"\s*C/.exec(t) ??
    /\((\d+)\)\s*([\d-]+(?:\/\d)?)"\s*C/.exec(t);
  const raceways = r?.[1] ? Number(r[1]) : 1;
  return {
    sets,
    conductors: [{ size: `#${c[2]}${c[3] ? "MCM" : ""}`, count: Number(c[1]) }],
    grounds: g ? [{ size: `#${g[2]}`, count: Number(g[1]) }] : [],
    racewaysPerSet: Math.max(1, Math.round(raceways / sets)),
    racewaySize: r ? `${r[2]}"` : "?",
  };
}

/**
 * Multi-conductor cable ("#12/3C MC") is bought by cable foot: the conductor
 * count is a specification, not a multiplier.
 */
export function cableQuantity(spec: string, routeFeet: number | null) {
  const m = /#(\d+)\/(\d+)C/i.exec(spec);
  return {
    cableFeet: routeFeet,
    conductorFeetInside:
      routeFeet === null || !m ? null : routeFeet * Number(m[2]),
    purchaseUnit: "FT of cable",
  };
}

/** FT/LF/feet → "FT"; keeps EA/LS/SF; anything else unchanged. */
export function normalizeUnit(u: string): string {
  const s = u.trim().toUpperCase();
  if (["FT", "LF", "FEET", "FOOT", "L.F."].includes(s)) return "FT";
  if (["EA", "EACH", "COUNT", "NO", "NOS"].includes(s)) return "EA";
  return s;
}

/** Stock pieces for purchase: installed × (1+waste) ÷ stock length, rounded up. */
export function purchasePieces(
  installedFeet: number,
  waste: number,
  stockFeet: number,
) {
  const withWaste = installedFeet * (1 + waste);
  return {
    withWaste,
    pieces: Math.ceil(withWaste / stockFeet - 1e-9),
    stockFeet,
  };
}
