/**
 * src/lib/duplicateMaterial.ts
 *
 * A job-wide charge that is the costing grid's material cost billed a second
 * time.
 *
 * Project 12 carried a fixture schedule whose material came to $8,000 AND an
 * additional item reading "LED Retrofit Materials – 100 fixtures" at $8,000.
 * Both are inside the subtotal — `projectLineItems` turns every budget and
 * additional item into a charge — so the customer was quoted the same
 * materials twice and the arithmetic was perfectly self-consistent about it.
 *
 * The rule and its wording live here because TWO unrelated surfaces report
 * it: the form's insight list (`@/lib/sheetInsights`, driven by the draft
 * payload) and the quote's analysis (`@/lib/quoteAnalyzer`, driven by line
 * items and a computed summary). Implemented once per surface they would
 * drift — the recurring defect in this codebase — so each hands its own data
 * to `findDuplicateMaterial` and prints what comes back.
 *
 * Pure: it reads numbers and strings and returns findings. It NEVER adjusts
 * an amount. A charge that legitimately restates the material cost does
 * happen (an ESCO billing materials as one line while the grid carries them
 * per fixture for costing), so this asks rather than corrects.
 */

import { normalizeFixtureName } from "./fixtureLibrary";

/**
 * How close an amount has to be to the material total to be suspicious.
 *
 * 2%: close enough that a rounded or slightly-adjusted restatement of the
 * same figure is caught, far enough from the exact-equality test that a
 * re-keyed $8,000 against a computed $7,998.40 still reads as the same
 * number — which is how these actually get entered.
 */
export const MATERIAL_MATCH_TOLERANCE = 0.02;

/**
 * The fewest words a grid row's text needs before its name is used to match.
 *
 * A row whose retrofit reads just "LED" would otherwise match almost every
 * job-wide line anybody ever names, and a warning that fires constantly is
 * one nobody reads.
 */
const MIN_MATCH_WORDS = 2;

/** One job-wide charge: a budget bucket or an additional item. */
export type ChargeLine = {
  id: string;
  label: string;
  amount: number;
};

export type DuplicateMaterialFinding = {
  line: ChargeLine;
  /** Σ(material cost × qty) across the fixture rows. */
  materialTotal: number;
  /**
   * Why it was flagged. `amount` is the stronger signal and wins when both
   * apply — it states two figures the reader can compare directly.
   */
  match: "amount" | "label";
  /** The grid row's text this label was named after, for `label` matches. */
  matchedRow?: string;
};

/** Comparison words for a name, or null when there are too few to trust. */
function matchWords(text: string | null | undefined): string | null {
  const normalised = normalizeFixtureName(text ?? "");
  if (!normalised) return null;
  return normalised.split(" ").filter(Boolean).length >= MIN_MATCH_WORDS
    ? normalised
    : null;
}

/**
 * The job-wide charges that look like the grid's material billed again.
 *
 * @param lines         every budget and additional item, already labelled
 *                      the way the quote prints them
 * @param materialTotal Σ(material cost × qty) from the fixture rows. Pass 0
 *                      on a labor-only job: the grid charges no material
 *                      there, so a materials line is the ONLY place it is
 *                      charged and is not a duplicate at all.
 * @param rowTexts      each fixture row's description and retrofit text
 */
export function findDuplicateMaterial(
  lines: ChargeLine[],
  materialTotal: number,
  rowTexts: (string | null | undefined)[],
): DuplicateMaterialFinding[] {
  if (!(materialTotal > 0)) return [];
  const names = rowTexts.map(matchWords).filter((n): n is string => n !== null);
  const tolerance = materialTotal * MATERIAL_MATCH_TOLERANCE;

  const out: DuplicateMaterialFinding[] = [];
  for (const line of lines) {
    if (!(line.amount > 0)) continue;

    if (Math.abs(line.amount - materialTotal) <= tolerance) {
      out.push({ line, materialTotal, match: "amount" });
      continue;
    }

    // Named after a row in the grid. Containment either way, because the
    // charge is usually the row's name plus a qualifier ("LED Retrofit
    // Materials – 100 fixtures" against a "LED Retrofit" row).
    const label = normalizeFixtureName(line.label);
    if (!label) continue;
    const matchedRow = names.find(
      (name) => label.includes(name) || name.includes(label),
    );
    if (matchedRow) {
      out.push({ line, materialTotal, match: "label", matchedRow });
    }
  }
  return out;
}

export const DUPLICATE_MATERIAL_HEADLINE = "Material may be counted twice";

/**
 * What to print under that headline.
 *
 * Two wordings, because claiming a charge "is the same as" the material cost
 * when the two figures differ would be its own false statement — the label
 * match names the row it was matched against and prints both numbers instead.
 *
 * @param fmt the caller's own currency formatter, so the figures read the
 *            same as every other amount on that surface
 */
export function duplicateMaterialDetail(
  finding: DuplicateMaterialFinding,
  fmt: (amount: number) => string,
): string {
  const amount = fmt(finding.line.amount);
  const total = fmt(finding.materialTotal);
  if (finding.match === "amount") {
    return (
      `"${finding.line.label}" (${amount}) is the same as the material cost ` +
      `already in the costing grid (${total}). Check it is not counted twice.`
    );
  }
  return (
    `"${finding.line.label}" (${amount}) is named after a line already in the ` +
    `costing grid, whose material comes to ${total}. Check it is not counted twice.`
  );
}
