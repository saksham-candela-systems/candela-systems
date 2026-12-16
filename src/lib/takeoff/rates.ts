/**
 * Matching takeoff rows to imported estimating rates.
 *
 * Imported rates are SUPPLIED ESTIMATING INPUTS — never treated as current
 * market quotations. A rate is applied automatically only when exactly one
 * candidate is clearly best, its unit is compatible and no size/rating token
 * contradicts the row. Everything else is offered to the reviewer.
 */
import type { RateStatus, ReviewReason } from "./types";

export type RateRecord = {
  id: number;
  tab: string | null;
  description: string;
  unit: string | null;
  materialRate: number | null;
  laborHours: number | null;
  isPlaceholder: boolean;
  sourceLabel: string;
};

export type RateTarget = {
  tab: string;
  description: string;
  manufacturer?: string | null;
  model?: string | null;
  spec?: string | null;
  unit: string;
};

export type RateCandidate = {
  rateId: number;
  description: string;
  unit: string | null;
  materialRate: number | null;
  laborHours: number | null;
  score: number;
  unitCompatible: boolean;
  sourceLabel: string;
};

export type RateMatch = {
  status: RateStatus;
  chosen: RateCandidate | null;
  candidates: RateCandidate[];
  reasons: ReviewReason[];
};

const UNIT_ALIASES: Record<string, string> = {
  EA: "EA",
  E: "EA",
  EACH: "EA",
  PC: "EA",
  PCS: "EA",
  NO: "EA",
  LF: "LF",
  FT: "LF",
  FEET: "LF",
  "L.F.": "LF",
  SF: "SF",
  SQFT: "SF",
  CY: "CY",
  LS: "LS",
  LOT: "LS",
  C: "C",
  M: "M",
};

/** Canonical unit, or the upper-cased input when unrecognised. */
export function canonicalUnit(u: string | null | undefined): string | null {
  if (!u) return null;
  const k = u.trim().toUpperCase().replace(/\s+/g, "");
  return UNIT_ALIASES[k] ?? k;
}

/**
 * "C" (per hundred) and "M" (per thousand) are length/count multipliers the
 * template may use; they are NOT silently converted — treated as incompatible
 * so the reviewer decides.
 */
export function unitsCompatible(a: string | null, b: string | null): boolean {
  const x = canonicalUnit(a);
  const y = canonicalUnit(b);
  if (!x || !y) return false;
  return x === y;
}

const STOP = new Set([
  "THE",
  "AND",
  "OF",
  "WITH",
  "W",
  "FOR",
  "TO",
  "IN",
  "A",
  "AN",
  "NEW",
  "TYPE",
  "INSTALL",
  "FURNISH",
  "SUPPLY",
]);

export function tokens(s: string): string[] {
  return s
    .toUpperCase()
    .replace(/[“”"]/g, " IN ")
    .split(/[^A-Z0-9/#.]+/)
    .map((t) => t.replace(/^[.]+|[.]+$/g, ""))
    .filter((t) => t.length > 0 && !STOP.has(t));
}

/** Size/rating tokens — "3/4", "#12", "500KCMIL", "100A", "20A", "2P". */
export function sizeTokens(s: string): string[] {
  const up = ` ${s.toUpperCase()} `;
  const out = new Set<string>();
  for (const m of up.matchAll(
    /#\s?\d+(?:\/0)?|\b\d+(?:\.\d+)?\s?(?:KCMIL|MCM|AWG|A|AMP|V|KVA|P|POLE|IN)\b|\b\d+\s?\/\s?\d+\b|\b\d+-\d\/\d\b/g,
  )) {
    out.add(
      m[0]
        .replace(/\s+/g, "")
        .replace("AMP", "A")
        .replace("MCM", "KCMIL")
        .replace("POLE", "P"),
    );
  }
  return [...out];
}

export function isQuotePlaceholder(description: string): boolean {
  return /\bQUOTE\b|\bBY (?:OTHERS|VENDOR)\b|\bALLOWANCE\b/i.test(description);
}

function score(target: RateTarget, rate: RateRecord): number {
  const targetText = [
    target.description,
    target.manufacturer,
    target.model,
    target.spec,
  ]
    .filter(Boolean)
    .join(" ");
  const a = new Set(tokens(targetText));
  const b = new Set(tokens(rate.description));
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  // Overlap relative to the RATE's description: a short rate name fully
  // contained in a detailed row description should score high.
  let s =
    (inter / Math.min(a.size, b.size)) * 0.7 +
    (inter / new Set([...a, ...b]).size) * 0.3;

  const ts = sizeTokens(targetText);
  const rs = sizeTokens(rate.description);
  if (ts.length && rs.length) {
    const overlap = ts.some((t) => rs.includes(t));
    // A conflicting size is disqualifying: #12 wire is not #4 wire.
    if (!overlap) return 0;
    s += 0.1;
  }
  if (
    target.model &&
    rate.description.toUpperCase().includes(target.model.toUpperCase())
  ) {
    s += 0.2;
  }
  if (rate.tab && target.tab && rate.tab === target.tab) s += 0.05;
  return Math.min(1, s);
}

export function matchRate(target: RateTarget, rates: RateRecord[]): RateMatch {
  const candidates: RateCandidate[] = rates
    .filter((r) => !r.isPlaceholder)
    .map((r) => ({
      rateId: r.id,
      description: r.description,
      unit: r.unit,
      materialRate: r.materialRate,
      laborHours: r.laborHours,
      score: Math.round(score(target, r) * 1000) / 1000,
      unitCompatible: unitsCompatible(target.unit, r.unit),
      sourceLabel: r.sourceLabel,
    }))
    .filter((c) => c.score >= 0.35)
    .sort((x, y) => y.score - x.score)
    .slice(0, 5);

  if (candidates.length === 0) {
    return {
      status: "unmatched",
      chosen: null,
      candidates,
      reasons: ["missing_rate"],
    };
  }
  const [best, second] = candidates;
  const clear =
    best.score >= 0.6 && (!second || best.score - second.score >= 0.15);
  if (clear && best.unitCompatible) {
    return { status: "matched", chosen: best, candidates, reasons: [] };
  }
  const reasons: ReviewReason[] = ["ambiguous_rate"];
  if (!best.unitCompatible) reasons.push("unit_mismatch");
  return { status: "ambiguous", chosen: null, candidates, reasons };
}
