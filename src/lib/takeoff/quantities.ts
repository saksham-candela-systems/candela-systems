/**
 * Deterministic quantity logic for drawing takeoff.
 *
 * The model reports what it SEES (count groups, feeder attributes). Every
 * number that is derived from those observations — totals, conductor and
 * conduit lengths — is computed here, in code, from typed inputs. No model
 * output is ever evaluated as an expression.
 */
import type {
  DeviceCondition,
  Discipline,
  Locator,
  QtyBasis,
  ReviewReason,
  SheetKind,
  TakeoffUnit,
} from "./types";

// ─── Count aggregation ──────────────────────────────────────────────────────

/** Where on the sheet a count group was seen, as the model reported it. */
export type CountContext =
  | "plan"
  | "legend"
  | "schedule"
  | "enlarged_detail"
  | "riser"
  | "diagram";

export type DetectionInput = {
  id: string;
  sheetId: number;
  sheetLabel: string | null;
  sheetKey: string;
  sheetKind: SheetKind;
  floor: string | null;
  symbolKey: string;
  tag: string | null;
  discipline: Discipline;
  condition: DeviceCondition;
  region: string | null;
  /** null = the group exists but its count could not be read. */
  qty: number | null;
  unit: TakeoffUnit;
  basis: QtyBasis;
  context: CountContext;
  ambiguous: boolean;
  locator: Locator | null;
};

export type DetectionDecision = {
  id: string;
  /** null = contributes; otherwise why it was dropped. */
  excludedReason: string | null;
  possibleDuplicate: boolean;
};

/**
 * Drops detections that would double-count, and says why.
 *
 *  - legend / schedule examples never count;
 *  - an enlarged detail repeats the plan it enlarges, so it never counts;
 *  - a riser/diagram count is used ONLY when no plan on any sheet shows that
 *    item (and is then flagged), because risers repeat plan equipment;
 *  - the same drawing sheet supplied twice (same normalised id, e.g. two
 *    copies in different PDFs) is counted once — the first page read wins.
 *
 * Legitimately repeated devices (two identical smoke detectors in two rooms)
 * are NOT merged: they arrive as separate groups or as a group qty > 1.
 */
export function decideDetections(
  detections: DetectionInput[],
): DetectionDecision[] {
  const planItems = new Set(
    detections
      .filter((d) => d.context === "plan" && isPlanSheet(d.sheetKind))
      .map((d) => itemKey(d)),
  );

  // First sheet id seen for each normalised sheet key.
  const canonicalSheet = new Map<string, number>();
  for (const d of detections) {
    if (!d.sheetKey) continue;
    if (!canonicalSheet.has(d.sheetKey))
      canonicalSheet.set(d.sheetKey, d.sheetId);
  }

  // Exact repeats of a group on one sheet (same symbol, region and count) are
  // suspicious — overlapping tiles produce exactly this — so they are flagged,
  // not dropped.
  const seenGroup = new Map<string, number>();
  for (const d of detections) {
    const k = `${d.sheetId}|${itemKey(d)}|${(d.region ?? "").toLowerCase()}|${d.qty}`;
    seenGroup.set(k, (seenGroup.get(k) ?? 0) + 1);
  }

  return detections.map((d) => {
    const groupKey = `${d.sheetId}|${itemKey(d)}|${(d.region ?? "").toLowerCase()}|${d.qty}`;
    const possibleDuplicate = (seenGroup.get(groupKey) ?? 0) > 1;
    let excludedReason: string | null = null;
    if (d.context === "legend" || d.sheetKind === "legend") {
      excludedReason = "Legend symbol — not an installed device";
    } else if (d.context === "schedule" || d.sheetKind === "schedule") {
      excludedReason = "Schedule entry — not an installed device";
    } else if (d.context === "enlarged_detail" || d.sheetKind === "detail") {
      excludedReason = "Enlarged detail repeats the plan";
    } else if (
      (d.context === "riser" ||
        d.context === "diagram" ||
        d.sheetKind === "riser") &&
      planItems.has(itemKey(d))
    ) {
      excludedReason = "Shown on riser/diagram and counted on plans";
    } else if (d.sheetKey && canonicalSheet.get(d.sheetKey) !== d.sheetId) {
      excludedReason = "Same drawing sheet supplied more than once";
    }
    return { id: d.id, excludedReason, possibleDuplicate };
  });
}

function isPlanSheet(kind: SheetKind): boolean {
  return kind === "plan";
}

function itemKey(d: {
  discipline: string;
  symbolKey: string;
  condition: string;
}) {
  return `${d.discipline}|${d.symbolKey}|${d.condition}`;
}

export type AggregatedRow = {
  rowKey: string;
  discipline: Discipline;
  symbolKey: string;
  condition: DeviceCondition;
  unit: TakeoffUnit;
  /** null when any contributing group's count is unknown. */
  qty: number | null;
  /** Sum of the groups whose count IS known — shown, never priced. */
  knownQty: number;
  unknownGroups: number;
  basis: QtyBasis;
  detectionIds: string[];
  sheetLabels: string[];
  floors: string[];
  reasons: ReviewReason[];
  calcText: string;
};

const BASIS_WEIGHT: Record<QtyBasis, number> = {
  counted: 0,
  stated: 0,
  measured: 1,
  calculated: 1,
  manual: 2,
  reference: 3,
  assumed: 3,
  unknown: 4,
};

/** The weakest basis among the inputs — a row is only as good as its worst part. */
export function weakestBasis(bases: QtyBasis[]): QtyBasis {
  if (bases.length === 0) return "unknown";
  return bases.reduce((a, b) => (BASIS_WEIGHT[b] > BASIS_WEIGHT[a] ? b : a));
}

export function aggregateDetections(
  detections: DetectionInput[],
  decisions: DetectionDecision[],
): AggregatedRow[] {
  const decisionById = new Map(decisions.map((d) => [d.id, d]));
  const groups = new Map<string, DetectionInput[]>();
  for (const d of detections) {
    if (decisionById.get(d.id)?.excludedReason) continue;
    const key = `${itemKey(d)}|${d.unit}`;
    const list = groups.get(key) ?? [];
    list.push(d);
    groups.set(key, list);
  }

  const rows: AggregatedRow[] = [];
  for (const [rowKey, list] of groups) {
    const first = list[0];
    const known = list.filter((d) => d.qty !== null);
    const unknownGroups = list.length - known.length;
    const knownQty = round4(known.reduce((s, d) => s + (d.qty ?? 0), 0));
    const reasons = new Set<ReviewReason>();
    if (unknownGroups > 0) reasons.add("missing_quantity");
    if (list.some((d) => d.ambiguous)) reasons.add("ambiguous_symbol");
    if (list.some((d) => decisionById.get(d.id)?.possibleDuplicate)) {
      reasons.add("possible_duplicate");
    }
    if (first.condition !== "new") reasons.add("existing_or_demo");
    if (list.some((d) => d.context === "riser" || d.context === "diagram")) {
      reasons.add("possible_duplicate");
    }

    const bySheet = new Map<string, number>();
    for (const d of known) {
      const label = d.sheetLabel ?? `sheet ${d.sheetId}`;
      bySheet.set(label, round4((bySheet.get(label) ?? 0) + (d.qty ?? 0)));
    }
    const parts = [...bySheet].map(([s, q]) => `${s}: ${fmt(q)}`);
    if (unknownGroups) parts.push(`${unknownGroups} group(s) unreadable`);

    rows.push({
      rowKey,
      discipline: first.discipline,
      symbolKey: first.symbolKey,
      condition: first.condition,
      unit: first.unit,
      qty: unknownGroups > 0 ? null : knownQty,
      knownQty,
      unknownGroups,
      basis:
        unknownGroups > 0 ? "unknown" : weakestBasis(list.map((d) => d.basis)),
      detectionIds: list.map((d) => d.id),
      sheetLabels: [...new Set(list.map((d) => d.sheetLabel ?? ""))].filter(
        Boolean,
      ),
      floors: [...new Set(list.map((d) => d.floor ?? ""))].filter(Boolean),
      reasons: [...reasons],
      calcText: parts.join(" + "),
    });
  }
  return rows;
}

// ─── Feeders ────────────────────────────────────────────────────────────────

export type LengthBasis = "stated" | "measured" | "assumed" | "unknown";

export type FeederCalc = {
  kind: "feeder";
  from: string | null;
  to: string | null;
  sets: number | null;
  conductorsPerSet: number | null;
  conductorSize: string | null;
  conductorMaterial: string | null;
  groundSize: string | null;
  groundsPerSet: number | null;
  conduitSize: string | null;
  conduitType: string | null;
  /** One-way route length per set, in feet. */
  routeLengthFt: number | null;
  lengthBasis: LengthBasis;
  /** Explicit, visible allowance added to the route (vertical rises, terminations). */
  allowanceFt: number;
  allowanceNote: string | null;
  /** Source sheet says "Scale: None" — measuring from it is refused. */
  sourceScaleNone: boolean;
};

export type FeederQuantities = {
  conductorLf: number | null;
  groundLf: number | null;
  conduitLf: number | null;
  runLengthFt: number | null;
  explain: { conductor: string; ground: string; conduit: string };
};

export class FeederInputError extends Error {}

export function validateFeeder(f: FeederCalc): void {
  if (f.lengthBasis === "measured" && f.sourceScaleNone) {
    throw new FeederInputError(
      "This feeder's sheet is marked “Scale: None” — a length cannot be measured from it. Use stated or assumed instead.",
    );
  }
  for (const [k, v] of [
    ["sets", f.sets],
    ["conductorsPerSet", f.conductorsPerSet],
    ["groundsPerSet", f.groundsPerSet],
    ["routeLengthFt", f.routeLengthFt],
  ] as const) {
    if (v !== null && (!Number.isFinite(v) || v < 0)) {
      throw new FeederInputError(
        `${k} must be a non-negative number or blank.`,
      );
    }
  }
  if (!Number.isFinite(f.allowanceFt) || f.allowanceFt < 0) {
    throw new FeederInputError("allowanceFt must be a non-negative number.");
  }
}

/**
 * Conductor and conduit quantities, calculated separately.
 *   conductor LF = sets × conductors/set × (route + allowance)
 *   ground LF    = sets × grounds/set   × (route + allowance)
 *   conduit LF   = sets × (route + allowance)   — one raceway per set
 * Any unknown input makes the dependent result unknown (null), never 0.
 */
export function feederQuantities(f: FeederCalc): FeederQuantities {
  validateFeeder(f);
  const run =
    f.routeLengthFt === null ? null : round4(f.routeLengthFt + f.allowanceFt);
  const runText =
    f.routeLengthFt === null
      ? "route length unknown"
      : `(${fmt(f.routeLengthFt)} ft ${f.lengthBasis}${f.allowanceFt ? ` + ${fmt(f.allowanceFt)} ft allowance` : ""})`;
  const mul = (...xs: (number | null)[]) =>
    xs.some((x) => x === null)
      ? null
      : round4(xs.reduce<number>((a, b) => a * (b as number), 1));

  const conductorLf = mul(f.sets, f.conductorsPerSet, run);
  const groundLf = f.groundSize ? mul(f.sets, f.groundsPerSet, run) : null;
  const conduitLf = mul(f.sets, run);
  return {
    conductorLf,
    groundLf,
    conduitLf,
    runLengthFt: run,
    explain: {
      conductor: `${f.sets ?? "?"} sets × ${f.conductorsPerSet ?? "?"} conductors × ${runText} = ${conductorLf === null ? "unknown" : `${fmt(conductorLf)} LF`}`,
      ground: f.groundSize
        ? `${f.sets ?? "?"} sets × ${f.groundsPerSet ?? "?"} grounds × ${runText} = ${groundLf === null ? "unknown" : `${fmt(groundLf)} LF`}`
        : "no grounding conductor stated",
      conduit: `${f.sets ?? "?"} raceways × ${runText} = ${conduitLf === null ? "unknown" : `${fmt(conduitLf)} LF`}`,
    },
  };
}

/** Basis for a feeder-derived row: an assumed route makes the row assumed. */
export function feederBasis(f: FeederCalc): QtyBasis {
  if (f.routeLengthFt === null || f.lengthBasis === "unknown") return "unknown";
  if (f.lengthBasis === "assumed") return "assumed";
  if (f.lengthBasis === "measured") return "measured";
  return "calculated";
}

// ─── Calibrated measurement ────────────────────────────────────────────────

export type Point = { x: number; y: number };

/**
 * A view calibration: two points on the page and the real distance between
 * them. Page coordinates are whatever unit the viewer uses (PDF points);
 * `rotationDeg` is the page's display rotation, undone before measuring so a
 * rotated sheet measures the same as an upright one.
 */
export type Calibration = {
  a: Point;
  b: Point;
  realFeet: number;
  rotationDeg: 0 | 90 | 180 | 270;
  pageWidth: number;
  pageHeight: number;
};

export function unrotate(
  p: Point,
  c: Pick<Calibration, "rotationDeg" | "pageWidth" | "pageHeight">,
): Point {
  switch (c.rotationDeg) {
    case 90:
      return { x: p.y, y: c.pageWidth - p.x };
    case 180:
      return { x: c.pageWidth - p.x, y: c.pageHeight - p.y };
    case 270:
      return { x: c.pageHeight - p.y, y: p.x };
    default:
      return p;
  }
}

export function feetPerUnit(c: Calibration): number {
  const a = unrotate(c.a, c);
  const b = unrotate(c.b, c);
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(d > 0) || !(c.realFeet > 0)) {
    throw new FeederInputError(
      "Calibration needs two distinct points and a positive real distance.",
    );
  }
  return c.realFeet / d;
}

/** Length of a polyline in feet under a calibration. */
export function measurePolylineFeet(points: Point[], c: Calibration): number {
  const k = feetPerUnit(c);
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const p = unrotate(points[i - 1], c);
    const q = unrotate(points[i], c);
    total += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return round4(total * k);
}

// ─── helpers ────────────────────────────────────────────────────────────────

export function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}
