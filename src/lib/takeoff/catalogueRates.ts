/**
 * Matching takeoff rows against the shared rate catalogue.
 *
 * Reuses the scoring in `./rates` unchanged. Differences from the template
 * flow:
 *  - catalogue rates are already per ONE unit, so catalogue units "C" and "M"
 *    are normalised and never flagged `unit_mismatch`;
 *  - unit-compatible rows are searched first, the rest only as a fallback;
 *  - a catalogue rate is NEVER applied automatically — the reviewer chooses.
 *    When one candidate is clearly best it is marked `recommended`.
 *
 * Catalogue rates are historical or sample estimating inputs, not supplier
 * quotations.
 */
import type { ReviewReason } from "./types";
import {
  canonicalUnit,
  matchRate,
  type RateCandidate,
  type RateRecord,
  type RateTarget,
  tokens,
  unitsCompatible,
} from "./rates";

export type CatalogueRateRecord = {
  id: number;
  itemCode: string;
  section: string | null;
  description: string;
  unit: string | null;
  materialRate: number | null;
  laborHours: number | null;
  editionYear: number | null;
  rateType: string | null;
  sourceCode: string;
  sourceTitle: string | null;
  pageRef: string | null;
};

export type CatalogueCandidate = RateCandidate & {
  catalogue: {
    itemCode: string;
    editionYear: number | null;
    rateType: string | null;
    sourceCode: string;
    sourceTitle: string | null;
    pageRef: string | null;
  };
  recommended?: boolean;
};

export type CatalogueMatch = {
  status: "ambiguous" | "unmatched";
  candidates: CatalogueCandidate[];
  reasons: ReviewReason[];
};

/** C (per hundred) and M (per thousand) are normalised in the catalogue. */
export function catalogueUnitNormalised(unit: string | null): boolean {
  const u = canonicalUnit(unit);
  return u === "C" || u === "M";
}

export function catalogueUnitCompatible(
  rowUnit: string | null,
  catalogueUnit: string | null,
): boolean {
  return (
    catalogueUnitNormalised(catalogueUnit) ||
    unitsCompatible(rowUnit, catalogueUnit)
  );
}

/** "NEE27" → "NEE 2027 preview"; falls back to the source code. */
export function editionLabel(r: {
  sourceCode: string;
  editionYear: number | null;
  rateType: string | null;
}): string {
  const book = r.sourceCode.replace(/\d+$/, "") || r.sourceCode;
  return [book, r.editionYear ?? undefined, r.rateType ?? undefined]
    .filter((x) => x !== undefined && x !== "")
    .join(" ");
}

function pageLabel(pageRef: string | null): string | null {
  if (!pageRef) return null;
  const p = pageRef.trim();
  return /^\d+$/.test(p) ? `PDF p${p}` : p;
}

/** True when a row's rate was chosen from the shared rate catalogue. */
export function isCatalogueRateSource(rateSource: string | null): boolean {
  return (
    !!rateSource &&
    /^\S+-\d+ · .*\(supplied estimating input\)$/.test(rateSource)
  );
}

/** "NEE27-00123 · NEE 2027 preview · PDF p18 (supplied estimating input)" */
export function catalogueRateSourceString(r: {
  itemCode: string;
  sourceCode: string;
  editionYear: number | null;
  rateType: string | null;
  pageRef: string | null;
}): string {
  return `${[r.itemCode, editionLabel(r), pageLabel(r.pageRef)]
    .filter(Boolean)
    .join(" · ")} (supplied estimating input)`;
}

/**
 * Book vocabulary differs from drawing vocabulary ("# 600 KCMIL copper
 * building wire" vs "feeder conductor 600 kcmil CU"). Both sides are
 * normalised the same way before scoring; descriptions shown are untouched.
 */
export function normaliseForCatalogue(s: string): string {
  return ` ${s.toUpperCase()} `
    .replace(/#\s*(\d+(?:\/0)?)\s*(KCMIL|MCM)\b/g, " $1 KCMIL")
    .replace(/#\s*(\d\/0)\b/g, " $1")
    .replace(/(\d)\s*MCM\b/g, "$1 KCMIL")
    .replace(/\bMCM\b/g, "KCMIL")
    .replace(/\bCU\b/g, "COPPER")
    .replace(/\bAL\b/g, "ALUMINUM")
    .replace(/\bALUMINIUM\b/g, "ALUMINUM")
    .replace(/\bCONDUCTORS?\b/g, "WIRE")
    .replace(/\bRECEPTACLES?\b|\bOUTLETS?\b/g, "RECEPTACLE")
    .replace(/\bLUMINAIRES?\b|\bLIGHT FIXTURES?\b/g, "FIXTURE")
    .replace(/\b([A-Z]{3,}[^S\W])S\b/g, "$1")
    .trim();
}

/** Inverted token index so each row is scored only against plausible rates. */
export type CatalogueIndex = {
  records: CatalogueRateRecord[];
  byToken: Map<string, number[]>;
};

export function buildCatalogueIndex(
  records: CatalogueRateRecord[],
): CatalogueIndex {
  const byToken = new Map<string, number[]>();
  records.forEach((r, i) => {
    for (const t of new Set(tokens(normaliseForCatalogue(r.description)))) {
      const list = byToken.get(t);
      if (list) list.push(i);
      else byToken.set(t, [i]);
    }
  });
  return { records, byToken };
}

function toRateRecord(r: CatalogueRateRecord): RateRecord {
  return {
    id: r.id,
    tab: null,
    description: normaliseForCatalogue(r.description),
    unit: r.unit,
    materialRate: r.materialRate,
    laborHours: r.laborHours,
    isPlaceholder: false,
    sourceLabel: `${r.itemCode} · ${editionLabel(r)}${r.sourceTitle ? ` · ${r.sourceTitle}` : ""}`,
  };
}

const MIN_CATALOGUE_SCORE = 0.45;

export function matchCatalogueRate(
  target: RateTarget,
  index: CatalogueIndex,
): CatalogueMatch {
  const n = (v: string | null | undefined) =>
    v ? normaliseForCatalogue(v) : v;
  const scored: RateTarget = {
    ...target,
    description: normaliseForCatalogue(target.description),
    manufacturer: n(target.manufacturer),
    model: n(target.model),
    spec: n(target.spec),
  };
  const text = [
    scored.description,
    scored.manufacturer,
    scored.model,
    scored.spec,
  ]
    .filter(Boolean)
    .join(" ");
  if (/^Unmapped symbol/i.test(target.description))
    return { status: "unmatched", candidates: [], reasons: ["missing_rate"] };
  // Words that describe the item — bare numbers and "X" from dimensions
  // ("3 11/16 x 7") would otherwise pull in unrelated items.
  const words = new Set(
    tokens(text).filter((t) => t.length >= 3 && /[A-Z]{3}/.test(t)),
  );
  const pool = new Set<number>();
  for (const t of words)
    for (const i of index.byToken.get(t) ?? []) pool.add(i);
  const shortlist = [...pool].map((i) => index.records[i]);
  const byId = new Map(shortlist.map((r) => [r.id, r]));

  const compatible = shortlist.filter((r) =>
    catalogueUnitCompatible(target.unit, r.unit),
  );
  const relevantOf = (records: CatalogueRateRecord[]) =>
    matchRate(scored, records.map(toRateRecord)).candidates.filter(
      (c) =>
        c.score >= MIN_CATALOGUE_SCORE &&
        tokens(c.description).some((t) => words.has(t)),
    );
  let relevant = relevantOf(compatible);
  if (relevant.length === 0) relevant = relevantOf(shortlist);

  const candidates: CatalogueCandidate[] = relevant.map((c) => {
    const r = byId.get(c.rateId) as CatalogueRateRecord;
    return {
      ...c,
      description: r.description,
      unitCompatible: catalogueUnitCompatible(target.unit, r.unit),
      catalogue: {
        itemCode: r.itemCode,
        editionYear: r.editionYear,
        rateType: r.rateType,
        sourceCode: r.sourceCode,
        sourceTitle: r.sourceTitle,
        pageRef: r.pageRef,
      },
    };
  });
  // Equal scores: the latest edition first.
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      (b.catalogue.editionYear ?? 0) - (a.catalogue.editionYear ?? 0),
  );
  if (candidates.length === 0)
    return { status: "unmatched", candidates, reasons: ["missing_rate"] };

  const [best, second] = candidates;
  if (
    best.unitCompatible &&
    best.score >= 0.6 &&
    (!second || best.score - second.score >= 0.15)
  )
    best.recommended = true;
  const reasons: ReviewReason[] = ["ambiguous_rate"];
  if (!best.unitCompatible) reasons.push("unit_mismatch");
  return { status: "ambiguous", candidates, reasons };
}

/** Distinct edition years among chosen catalogue rows; >1 means mixed. */
export function mixedEditions(years: (number | null)[]): number[] {
  return [...new Set(years.filter((y): y is number => y !== null))].sort();
}
