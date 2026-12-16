/**
 * Prices bid lines from the shared rate catalogue. A catalogue rate is used
 * only when the matcher marks one candidate as the clear best (recommended);
 * otherwise the price stays blank and the line is flagged "NO RATE". Rates
 * are never invented. Removal / relocation work has no entry in the
 * labour-hours table, so it is flagged rather than borrowed from install
 * hours.
 */
import {
  type CatalogueIndex,
  catalogueRateSourceString,
  matchCatalogueRate,
} from "../catalogueRates";
import type { BidLine } from "./types";

/** The item noun the catalogue should match: no action, code or tag. */
export function catalogueQuery(l: BidLine): string {
  return l.description
    .replace(
      /^(Furnish & Install|Remove Existing|Relocate Existing|Remove & Reinstall Existing|Existing To Remain –)\s*/i,
      "",
    )
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+-\s+.*$/, (m) => m.slice(0, 60));
}

export function applyRates(
  lines: BidLine[],
  index: CatalogueIndex,
  laborTableRows: number,
): BidLine[] {
  return lines.map((l) => {
    const notes = [...l.notes];
    if (l.scope === "remain")
      return { ...l, notes: [...notes, "Not priced (no work)."] };
    if (l.scope !== "new") {
      notes.push(
        `NO RATE — material: removal/relocation has no catalogue material price. Labour: the labour-hours table ${laborTableRows ? "has no matching removal/relocation entry" : "is empty"}; enter unit hours.`,
      );
      return { ...l, notes };
    }
    const m = matchCatalogueRate(
      { tab: l.trade, description: catalogueQuery(l), unit: l.unit },
      index,
    );
    const best = m.candidates.find((c) => c.recommended);
    if (!best) {
      const near = m.candidates[0];
      notes.push(
        `NO RATE — no clear catalogue match for "${catalogueQuery(l)}"${near ? ` (closest, not used: ${near.catalogue.itemCode} "${near.description.slice(0, 70)}")` : ""}.`,
      );
      return { ...l, notes };
    }
    const source = catalogueRateSourceString({
      itemCode: best.catalogue.itemCode,
      sourceCode: best.catalogue.sourceCode,
      editionYear: best.catalogue.editionYear,
      rateType: best.catalogue.rateType,
      pageRef: best.catalogue.pageRef,
    });
    notes.push(
      `Rate: ${source} — "${best.description.slice(0, 90)}". Verify the match.`,
    );
    if (best.materialRate === null)
      notes.push("NO RATE — material price missing in the catalogue entry.");
    if (best.laborHours === null)
      notes.push("NO RATE — labour hours missing in the catalogue entry.");
    return {
      ...l,
      materialRate: best.materialRate,
      laborHours: best.laborHours,
      rateSource: source,
      notes,
    };
  });
}
