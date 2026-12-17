/**
 * Deterministic quantity logic for drawing takeoff.
 *
 * The model reports what it SEES (count groups, feeder attributes). Every
 * number that is derived from those observations — totals, conductor and
 * conduit lengths — is computed here, in code, from typed inputs. No model
 * output is ever evaluated as an expression.
 */
import {
  compareIssueEvidence,
  issueEvidenceText,
  validateIssueEvidence,
} from "./issueEvidence";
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
  /** Building from the sheet's own drawing-number cell; null = unknown. */
  building?: string | null;
  /** Source file content hash and physical page. */
  fileHash?: string | null;
  page?: number | null;
  /** Issue evidence printed on the sheet (not plot or licence dates). */
  issueBlockText?: string | null;
  revision?: string | null;
  revisionDate?: string | null;
  identityVersion?: number | null;
};

export type DetectionDecision = {
  id: string;
  /** null = contributes; otherwise why it was dropped. */
  excludedReason: string | null;
  possibleDuplicate: boolean;
  /**
   * Set when this sheet number was supplied more than once and no copy has a
   * later issue: the count is kept as evidence but is not a confirmed total.
   */
  unresolvedIssue?: string | null;
};

/** Sheet-level identity and issue evidence for one page of the run. */
export type SheetCopyInfo = {
  sheetId: number;
  sheetKey: string;
  sheetLabel: string | null;
  building: string | null;
  /** Content hash of the source file and the physical page. */
  fileHash: string | null;
  page: number | null;
  /** Raw issue-block text; null when never captured (legacy reads). */
  issueBlockText: string | null;
  revision: string | null;
  revisionDate: string | null;
  /** null = read before building/issue identity was captured. */
  identityVersion: number | null;
};

export type SheetCopyGroup = {
  /** "AMS|E101" — building + normalised sheet number. */
  issueKey: string;
  building: string | null;
  sheetLabel: string;
  candidateSet: string;
  status: "resolved" | "unresolved";
  why: string;
  candidates: {
    sheetId: number;
    fileHash: string | null;
    page: number | null;
    status: "current" | "superseded" | "unresolved";
    evidence: string;
  }[];
  decision: { state: "applied" | "stale"; decision: IssueDecision } | null;
};

/** Persisted estimator choice of the valid copy (shared decision contract). */
export type IssueDecision = {
  id: string;
  kind: "select_sheet_issue";
  subject: string;
  choice: { fileSha: string; page: number };
  candidateSet: string;
  reason: string;
  actor: string | null;
  at: string;
  building?: string | null;
  sheet?: string | null;
  rejected?: { fileSha: string; page: number }[];
  candidates?: { fileSha: string; page: number; version: number | null }[];
};

export function copyRef(c: {
  fileHash: string | null;
  page: number | null;
  sheetId: number;
}) {
  return c.fileHash ? `${c.fileHash}:${c.page ?? "?"}` : `sheet#${c.sheetId}`;
}

/**
 * For each building + sheet number supplied on more than one page: a copy
 * with strictly later VALIDATED issue evidence supersedes the others. Tied,
 * unverified or contradictory copies are unresolved unless the source is
 * proven the same (identical file content hash and page) or a saved
 * estimator decision for this exact candidate set selects one. Equal counts,
 * titles, file names and page/upload order are never evidence.
 */
export function resolveSheetCopies(
  sheets: SheetCopyInfo[],
  decisions: IssueDecision[] = [],
): {
  bySheet: Map<
    number,
    { status: "current" | "superseded" | "unresolved"; why: string }
  >;
  groups: SheetCopyGroup[];
} {
  const byKey = new Map<string, SheetCopyInfo[]>();
  for (const x of sheets) {
    if (!x.sheetKey) continue;
    const k = `${x.building ?? ""}|${x.sheetKey}`;
    byKey.set(k, [...(byKey.get(k) ?? []), x]);
  }
  const bySheet = new Map<
    number,
    { status: "current" | "superseded" | "unresolved"; why: string }
  >();
  const groups: SheetCopyGroup[] = [];
  for (const [issueKey, list] of byKey) {
    if (list.length < 2) continue;
    const label = list[0].sheetLabel ?? list[0].sheetKey;
    const building = list[0].building;
    // Identity is established only by a building read from the drawing-number
    // cell. "No building found anywhere" or "the reader ran" proves nothing.
    const identityKnown = building !== null;
    const ev = new Map(
      list.map((x) => [
        x.sheetId,
        validateIssueEvidence({
          blockText: x.issueBlockText,
          reportedDate: x.revisionDate,
        }),
      ]),
    );
    const candidateSet = list.map(copyRef).sort().join(",");
    const set = (
      id: number,
      status: "current" | "superseded" | "unresolved",
      why: string,
    ) => bySheet.set(id, { status, why });

    let contradiction = false;
    const beaten = new Set<number>();
    if (identityKnown)
      for (const a of list)
        for (const b of list) {
          if (a === b) continue;
          const ea = ev.get(a.sheetId);
          const eb = ev.get(b.sheetId);
          if (!ea || !eb) continue;
          if (ea.status === "conflict" || eb.status === "conflict")
            contradiction = true;
          if (ea.status !== "valid" || eb.status !== "valid") continue;
          const c = compareIssueEvidence(ea, eb);
          if (c === null) contradiction = true;
          else if (c > 0) beaten.add(b.sheetId);
        }
    const unbeaten = list.filter((x) => !beaten.has(x.sheetId));
    let winner: SheetCopyInfo | null = null;
    let why = "";
    let decisionState: SheetCopyGroup["decision"] = null;
    if (identityKnown && !contradiction && unbeaten.length === 1) {
      winner = unbeaten[0];
      const e = ev.get(winner.sheetId);
      why = `latest validated issue of ${label}${e ? ` (${issueEvidenceText(e)})` : ""}`;
    }
    const tied = unbeaten.length ? unbeaten : list;
    if (!winner) {
      const decision = [...decisions]
        .reverse()
        .find((d) => d.kind === "select_sheet_issue" && d.subject === issueKey);
      if (decision) {
        const pick = tied.find(
          (x) =>
            x.fileHash === decision.choice.fileSha &&
            x.page === decision.choice.page,
        );
        const versionsMatch = (decision.candidates ?? []).every((c) => {
          const now = list.find(
            (x) => x.fileHash === c.fileSha && x.page === c.page,
          );
          return !!now && (now.identityVersion ?? null) === (c.version ?? null);
        });
        if (pick && decision.candidateSet === candidateSet && versionsMatch) {
          winner = pick;
          why = `estimator selected this copy (${decision.actor ?? "unknown user"}, ${decision.at.slice(0, 10)}): ${decision.reason}`;
          decisionState = { state: "applied", decision };
        } else decisionState = { state: "stale", decision };
      }
    }
    if (!winner && identityKnown && !contradiction) {
      const refs = new Set(
        tied.map((x) => (x.fileHash ? `${x.fileHash}:${x.page}` : null)),
      );
      if (refs.size === 1 && !refs.has(null)) {
        winner = tied.reduce((a, b) => (a.sheetId < b.sheetId ? a : b));
        why = `${tied.length} copies of ${label} are the same source page (identical file content hash ${winner.fileHash?.slice(0, 12)}…, page ${winner.page}); counted once`;
      }
    }
    if (winner) {
      for (const x of list)
        set(
          x.sheetId,
          x === winner ? "current" : "superseded",
          x === winner ? why : `${label}: not counted — ${why}`,
        );
    } else {
      const reason = !identityKnown
        ? building === null && list.some((x) => x.identityVersion === null)
          ? "read before building identity was captured; re-read the sheets or choose the valid copy"
          : "building not read from the drawing-number cell, so the copies cannot be compared"
        : contradiction
          ? "issue evidence is contradictory"
          : "no copy has validated later issue evidence";
      const whyU = `${label} supplied ${list.length} times — ${reason}${decisionState?.state === "stale" ? "; the saved choice no longer matches these copies (evidence changed), choose again" : ""}. Quantity unresolved until the valid issue is chosen`;
      for (const x of list)
        set(
          x.sheetId,
          tied.includes(x) ? "unresolved" : "superseded",
          tied.includes(x)
            ? whyU
            : `Superseded by a later validated issue of ${label}`,
        );
    }
    groups.push({
      issueKey,
      building,
      sheetLabel: label,
      candidateSet,
      status: winner ? "resolved" : "unresolved",
      why: winner ? why : (bySheet.get(tied[0].sheetId)?.why ?? ""),
      candidates: list.map((x) => {
        const e = ev.get(x.sheetId);
        return {
          sheetId: x.sheetId,
          fileHash: x.fileHash,
          page: x.page,
          status: bySheet.get(x.sheetId)?.status ?? "unresolved",
          evidence: e ? issueEvidenceText(e) : "no issue evidence",
        };
      }),
      decision: decisionState,
    });
  }
  return { bySheet, groups };
}

/** Legacy callers pass detections only: derive sheet info from them. */
function sheetsFromDetections(detections: DetectionInput[]): SheetCopyInfo[] {
  const m = new Map<number, SheetCopyInfo>();
  for (const d of detections)
    if (!m.has(d.sheetId))
      m.set(d.sheetId, {
        sheetId: d.sheetId,
        sheetKey: d.sheetKey,
        sheetLabel: d.sheetLabel,
        building: d.building ?? null,
        fileHash: d.fileHash ?? null,
        page: d.page ?? null,
        issueBlockText: d.issueBlockText ?? null,
        revision: d.revision ?? null,
        revisionDate: d.revisionDate ?? null,
        identityVersion: d.identityVersion ?? null,
      });
  return [...m.values()];
}

export function decideDetections(
  detections: DetectionInput[],
  opts: { sheets?: SheetCopyInfo[]; issueDecisions?: IssueDecision[] } = {},
): DetectionDecision[] {
  const planItems = new Set(
    detections
      .filter((d) => d.context === "plan" && isPlanSheet(d.sheetKind))
      .map((d) => itemKey(d)),
  );

  const copies = resolveSheetCopies(
    opts.sheets ?? sheetsFromDetections(detections),
    opts.issueDecisions,
  ).bySheet;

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
    } else if (copies.get(d.sheetId)?.status === "superseded") {
      excludedReason = copies.get(d.sheetId)?.why ?? "Superseded sheet copy";
    }
    const c = copies.get(d.sheetId);
    return {
      id: d.id,
      excludedReason,
      possibleDuplicate,
      unresolvedIssue:
        !excludedReason && c?.status === "unresolved" ? c.why : null,
    };
  });
}

function isPlanSheet(kind: SheetKind): boolean {
  return kind === "plan";
}

/** Building-scoped item identity; unchanged for runs with no building. */
function itemKey(d: {
  discipline: string;
  symbolKey: string;
  condition: string;
  building?: string | null;
}) {
  const k = `${d.discipline}|${d.symbolKey}|${d.condition}`;
  return d.building ? `${d.building}|${k}` : k;
}

export type AggregatedRow = {
  rowKey: string;
  /** Building of every contributing sheet; null = unknown. */
  building: string | null;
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
    const unresolved = list.filter(
      (d) => decisionById.get(d.id)?.unresolvedIssue,
    );
    const known = list.filter(
      (d) => d.qty !== null && !decisionById.get(d.id)?.unresolvedIssue,
    );
    const unknownGroups = list.length - known.length;
    const knownQty = round4(known.reduce((s, d) => s + (d.qty ?? 0), 0));
    const reasons = new Set<ReviewReason>();
    if (unknownGroups > unresolved.length) reasons.add("missing_quantity");
    if (unresolved.length > 0) reasons.add("possible_duplicate");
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
    const unreadable = unknownGroups - unresolved.length;
    if (unreadable) parts.push(`${unreadable} group(s) unreadable`);
    if (unresolved.length)
      parts.push(
        `${unresolved.length} group(s) on unresolved duplicate sheets (${[...new Set(unresolved.map((d) => decisionById.get(d.id)?.unresolvedIssue))].join("; ")})`,
      );

    rows.push({
      rowKey,
      building: first.building ?? null,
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
  /** Phase conductors per set, when the drawing states them separately. */
  phasePerSet?: number | null;
  /** Neutral conductors per set, when stated separately. */
  neutralPerSet?: number | null;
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
  /** Persisted measured route (vertices + view scale) and its evidence. */
  route?: import("./evidence/feeders").FeederRoute | null;
};

export type FeederQuantities = {
  conductorLf: number | null;
  /** route × sets × phase/set; null unless phase count is known. */
  phaseLf?: number | null;
  /** route × sets × neutral/set; null unless neutral count is known. */
  neutralLf?: number | null;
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

  const split =
    f.phasePerSet !== undefined &&
    f.phasePerSet !== null &&
    f.neutralPerSet !== undefined &&
    f.neutralPerSet !== null;
  const conductorLf = mul(
    f.sets,
    split
      ? (f.phasePerSet as number) + (f.neutralPerSet as number)
      : f.conductorsPerSet,
    run,
  );
  const phaseLf = split ? mul(f.sets, f.phasePerSet ?? null, run) : null;
  const neutralLf = split ? mul(f.sets, f.neutralPerSet ?? null, run) : null;
  const groundLf = f.groundSize ? mul(f.sets, f.groundsPerSet, run) : null;
  const conduitLf = mul(f.sets, run);
  return {
    conductorLf,
    phaseLf,
    neutralLf,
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

/**
 * Builds the persisted decision for choosing one candidate of an
 * unresolved sheet group. Throws when the choice is not a candidate.
 */
export function makeIssueDecision(input: {
  group: SheetCopyGroup;
  sheets: SheetCopyInfo[];
  sheetId: number;
  reason: string;
  actor: string | null;
  at: Date;
}): IssueDecision {
  const reason = input.reason.trim().slice(0, 500);
  if (!reason) throw new Error("Give a reason for choosing this copy.");
  const pick = input.group.candidates.find((c) => c.sheetId === input.sheetId);
  if (!pick || (input.group.status !== "unresolved" && !input.group.decision))
    throw new Error("That copy is not one of the unresolved duplicates.");
  if (!pick.fileHash || pick.page === null)
    throw new Error("That copy has no source file identity to record.");
  const info = (id: number) => input.sheets.find((x) => x.sheetId === id);
  return {
    id: `d${input.at.getTime()}`,
    kind: "select_sheet_issue",
    subject: input.group.issueKey,
    choice: { fileSha: pick.fileHash, page: pick.page },
    candidateSet: input.group.candidateSet,
    building: input.group.building,
    sheet: input.group.sheetLabel,
    rejected: input.group.candidates
      .filter((c) => c !== pick && c.fileHash)
      .map((c) => ({ fileSha: c.fileHash as string, page: c.page ?? 0 })),
    candidates: input.group.candidates
      .filter((c) => c.fileHash)
      .map((c) => ({
        fileSha: c.fileHash as string,
        page: c.page ?? 0,
        version: info(c.sheetId)?.identityVersion ?? null,
      })),
    reason,
    actor: input.actor,
    at: input.at.toISOString(),
  };
}
