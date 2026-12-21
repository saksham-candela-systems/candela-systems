/**
 * Backtesting: a parsed reference workbook against a prepared estimate.
 *
 * Matching is by identity (building, BASE/alternate scope, unit and the
 * normalized description carrying system/action/spec). Only exact identity
 * counts as matched; near matches are listed as candidates for review. The
 * report gives counts WITH denominators per category and difference lists
 * — deliberately no single accuracy percentage. Material-list tabs are
 * derived lists, never extra scope. A reference value never fills a
 * quantity the drawings did not give.
 */
import type { EstimateLine, EstimateSettings } from "../takeoff/est/workbook";
import type { ParsedReference, ReferenceLine } from "./parse";

const UNIT_ALIASES: Record<string, string> = {
  LF: "FT",
  FT: "FT",
  "FT.": "FT",
  FEET: "FT",
  EA: "EA",
  EACH: "EA",
  PC: "EA",
  LS: "LS",
  LOT: "LS",
};
export const normUnit = (u: string) => {
  const k = u.trim().toUpperCase();
  return UNIT_ALIASES[k] ?? k;
};

export function normText(s: string): string {
  return s
    .toUpperCase()
    .replace(/(\d)\s*(?:"|''|IN\b|INCH(?:ES)?\b)/g, "$1IN ")
    .replace(/[^A-Z0-9/.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const tokens = (s: string) => new Set(normText(s).split(" ").filter(Boolean));
function jaccard(a: Set<string>, b: Set<string>) {
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const u = a.size + b.size - inter;
  return u === 0 ? 0 : inter / u;
}

const scopeClass = (s: string) =>
  s === "BASE" ? "BASE" : s.toUpperCase().replace(/\s+/g, "");
const isQuoteOrAllowance = (l: ReferenceLine) =>
  /\b(QUOTE|QUOTATION|ALLOWANCE|BUDGET)\b/i.test(
    `${l.section} ${l.description}`,
  );

export type LineDiff = {
  field: "qty" | "waste" | "unitMaterial" | "unitHours" | "wage" | "unit";
  reference: number | string | null;
  estimate: number | string | null;
  note?: string;
};

export type Match = {
  reference: {
    sheet: string;
    row: number;
    description: string;
    building: string | null;
    scope: string;
  };
  estimate: {
    id?: string;
    building: string;
    scope: string;
    description: string;
    dwg: string;
  };
  diffs: LineDiff[];
};

export type Candidate = {
  reference: Match["reference"];
  candidates: {
    id?: string;
    description: string;
    building: string;
    score: number;
  }[];
};

export type ComparisonReport = {
  sha256: string | null;
  counts: {
    referenceDetailLines: number;
    estimateLines: number;
    matched: number;
    needsReview: number;
    unmatchedReference: number;
    estimateOnly: number;
    quoteOrAllowanceLines: number;
    materialListRowsIgnored: number;
  };
  matched: Match[];
  needsReview: Candidate[];
  unmatchedReference: Match["reference"][];
  estimateOnly: Match["estimate"][];
  quoteOrAllowance: Match["reference"][];
  /** Per reference section: lines matched of lines present. */
  categories: {
    section: string;
    matched: number;
    of: number;
    missing: boolean;
  }[];
  policy: { item: string; reference: string; estimate: string }[];
  qtyNotFilled: {
    reference: Match["reference"];
    referenceQty: number | null;
  }[];
  review: string[];
  notes: string[];
};

const refOf = (l: ReferenceLine): Match["reference"] => ({
  sheet: l.sheet,
  row: l.row,
  description: l.description,
  building: l.building,
  scope: l.scope,
});
const estOf = (l: EstimateLine): Match["estimate"] => ({
  id: l.id,
  building: l.building,
  scope: l.scope,
  description: l.description,
  dwg: l.dwg,
});

const differs = (a: number | null, b: number | null, tol = 1e-6) =>
  a === null || b === null ? a !== b : Math.abs(a - b) > tol;

export function compareReference(
  ref: ParsedReference,
  lines: EstimateLine[],
  st: Pick<EstimateSettings, "laborRate">,
): ComparisonReport {
  const est = lines.filter((l) => !l.generated);
  const detail = ref.lines.filter((l) => l.kind === "detail");
  const materialRows = ref.lines.length - detail.length;
  const scoped = detail.filter((l) => !isQuoteOrAllowance(l));
  const quoteOrAllowance = detail.filter(isQuoteOrAllowance).map(refOf);
  const used = new Set<number>();
  const estTokens = est.map((l) => tokens(l.description));
  const estNorm = est.map((l) => normText(l.description));
  const matched: Match[] = [];
  const needsReview: Candidate[] = [];
  const unmatched: Match["reference"][] = [];
  const qtyNotFilled: ComparisonReport["qtyNotFilled"] = [];
  const perSection = new Map<string, { matched: number; of: number }>();

  const eligible = (r: ReferenceLine, e: EstimateLine) =>
    (r.building === null || r.building === e.building.toUpperCase()) &&
    scopeClass(r.scope) === scopeClass(e.scope) &&
    normUnit(r.unit) === normUnit(e.unit);

  for (const r of scoped) {
    const sec = r.section || "(no section)";
    const ps = perSection.get(sec) ?? { matched: 0, of: 0 };
    ps.of++;
    perSection.set(sec, ps);
    const rn = normText(r.description);
    const exact = est
      .map((_, i) => i)
      .filter((i) => !used.has(i) && eligible(r, est[i]) && estNorm[i] === rn);
    if (exact.length === 1) {
      const i = exact[0];
      used.add(i);
      ps.matched++;
      const e = est[i];
      const diffs: LineDiff[] = [];
      if (e.qty === null) {
        diffs.push({
          field: "qty",
          reference: r.qty,
          estimate: null,
          note: "estimate quantity unknown — reference quantity is NOT used to fill it",
        });
        qtyNotFilled.push({ reference: refOf(r), referenceQty: r.qty });
      } else if (differs(r.qty, e.qty))
        diffs.push({ field: "qty", reference: r.qty, estimate: e.qty });
      if (differs(r.waste, e.waste))
        diffs.push({ field: "waste", reference: r.waste, estimate: e.waste });
      if (differs(r.unitMaterial, e.materialRate))
        diffs.push({
          field: "unitMaterial",
          reference: r.unitMaterial,
          estimate: e.materialRate,
        });
      if (differs(r.unitHours, e.hoursPerUnit))
        diffs.push({
          field: "unitHours",
          reference: r.unitHours,
          estimate: e.hoursPerUnit,
        });
      if (r.wage !== null && differs(r.wage, st.laborRate.value))
        diffs.push({
          field: "wage",
          reference: r.wage,
          estimate: st.laborRate.value,
        });
      matched.push({ reference: refOf(r), estimate: estOf(e), diffs });
      continue;
    }
    const rt = tokens(r.description);
    const cands = est
      .map((e, i) => ({ e, i, score: jaccard(rt, estTokens[i]) }))
      .filter(
        (x) =>
          !used.has(x.i) &&
          (r.building === null || r.building === x.e.building.toUpperCase()) &&
          (x.score >= 0.5 || (exact.length > 1 && exact.includes(x.i))),
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    if (cands.length)
      needsReview.push({
        reference: refOf(r),
        candidates: cands.map((x) => ({
          id: x.e.id,
          description: x.e.description,
          building: x.e.building,
          score: Math.round(x.score * 100) / 100,
        })),
      });
    else unmatched.push(refOf(r));
  }

  const wages = [
    ...new Set(
      detail.map((l) => l.wage).filter((w): w is number => w !== null),
    ),
  ];
  const policy: ComparisonReport["policy"] = [];
  if (wages.length && wages.some((w) => w !== st.laborRate.value))
    policy.push({
      item: "Hourly wage",
      reference: wages.join(", "),
      estimate:
        st.laborRate.value === null ? "not stated" : String(st.laborRate.value),
    });
  const wastes = [
    ...new Set(
      detail.map((l) => l.waste).filter((w): w is number => w !== null),
    ),
  ];
  const estWastes = [
    ...new Set(est.map((l) => l.waste).filter((w): w is number => w !== null)),
  ];
  if (wastes.join() !== estWastes.join())
    policy.push({
      item: "Waste factors",
      reference: wastes.join(", ") || "none",
      estimate: estWastes.join(", ") || "none",
    });

  const review = [...ref.review];
  const checks = detail.filter((l) => l.checks.length);
  if (checks.length)
    review.push(
      `${checks.length} reference line(s) whose cached totals disagree with their own inputs (see sheet/row).`,
    );

  return {
    sha256: ref.sha256,
    counts: {
      referenceDetailLines: scoped.length,
      estimateLines: est.length,
      matched: matched.length,
      needsReview: needsReview.length,
      unmatchedReference: unmatched.length,
      estimateOnly: est.length - used.size,
      quoteOrAllowanceLines: quoteOrAllowance.length,
      materialListRowsIgnored: materialRows,
    },
    matched,
    needsReview,
    unmatchedReference: unmatched,
    estimateOnly: est.filter((_, i) => !used.has(i)).map(estOf),
    quoteOrAllowance,
    categories: [...perSection.entries()].map(([section, v]) => ({
      section,
      ...v,
      missing: v.matched === 0,
    })),
    policy,
    qtyNotFilled,
    review,
    notes: [
      "Counts are shown with their denominators; no single accuracy percentage is computed.",
      "Material-list tabs are derived lists and are not counted as scope.",
      "Reference quantities never fill quantities missing from the drawings.",
    ],
  };
}
