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
import { categoryOf, systemOfCategory } from "../itemCategory";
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

// ─── selected cost book (explicit per project) ──────────────────────────

export type SelectedCostBook = {
  entries: import("@/lib/costBook/resolve").CostBookEntry[];
  company: import("@/lib/costBook/resolve").CompanyRate[];
  setCode: string;
  projectId: number | null;
  asOf?: string;
};

const BID_UNIT: Record<string, string> = { LF: "FT" };

/**
 * Prices bid lines from the project's explicitly selected cost book. Match
 * evidence is unit → system → action → family/size → description; a line
 * with no compatible entry keeps a blank rate and says why. Package supply
 * is flagged as awaiting vendor pricing; the package budget is never used as
 * the line's material rate.
 */
export function applyCostBookRates(
  lines: BidLine[],
  book: SelectedCostBook,
  resolve: typeof import("@/lib/costBook/resolve"),
): BidLine[] {
  return lines.map((l) => {
    const notes = [...l.notes];
    if (l.scope === "remain")
      return { ...l, notes: [...notes, "Not priced (no work)."] };
    const action = resolve.actionForScope(l.scope);
    // Explicit item category; results saved before categories existed fall
    // back to their recorded system (fixtures were tagged "lighting_fixture").
    const category =
      l.category ??
      (l.system === "lighting_fixture"
        ? "lighting_fixture"
        : categoryOf({ trade: l.trade, description: l.description }));
    const system = systemOfCategory(category);
    const isLightingFixture = category === "lighting_fixture";
    const installFamily = resolve.familyFor({
      description: l.description,
      unit: l.unit,
      category,
    });
    const family = action
      ? resolve.actionFamilyFor({
          action,
          system,
          installFamily,
          isLightingFixture,
          unit: l.unit,
        })
      : null;
    const r = action
      ? resolve.resolveRate(
          {
            unit: BID_UNIT[l.unit] ?? l.unit,
            system,
            action,
            family,
            size: resolve.sizeFor(installFamily, l.description),
            description: catalogueQuery(l),
            asOf: book.asOf,
            projectId: book.projectId,
          },
          book.entries,
          book.company,
        )
      : null;
    const costRef = {
      ref: r?.ref ?? null,
      setCode: book.setCode,
      status: r?.status ?? ("missing" as const),
      reasons: r?.reasons ?? ["no work action for this scope"],
    };
    if (!r || r.status !== "matched") {
      notes.push(
        `NO RATE — ${book.setCode}: ${(r?.reasons ?? ["no work action"]).slice(-1)[0]}.`,
      );
      return {
        ...l,
        materialRate: null,
        laborHours: null,
        rateSource: null,
        costRef,
        notes,
      };
    }
    notes.push(
      `Rate: ${r.ref} (historical starter data, requires review) — ${r.reasons.slice(3).join("; ")}.`,
    );
    if (r.material === null)
      notes.push("NO RATE — material blank in the cost book.");
    if (r.laborHours === null)
      notes.push("NO RATE — labour hours blank in the cost book.");
    return {
      ...l,
      materialRate: r.material,
      laborHours: r.laborHours,
      rateSource: r.ref,
      costRef,
      awaitingQuote: r.package
        ? { package: r.package, budgetPerUnit: r.budgetEquipment }
        : null,
      notes,
    };
  });
}
