/**
 * Bid line pricing. Rates come only from the project's explicitly selected
 * Price Book (`applyCostBookRates`). Without one every line stays unpriced
 * with a "NO RATE" note — rates are never invented.
 */
import { categoryOf, systemOfCategory } from "../itemCategory";
import { categoryOfItemType, familyOfItemType } from "../itemTypes";
import type { BidLine } from "./types";

export const NO_PRICE_BOOK_NOTE =
  "NO RATE — select a Price Book for this project.";

/** The item noun to match: no action, code or tag. */
export function catalogueQuery(l: BidLine): string {
  return l.description
    .replace(
      /^(Furnish & Install|Remove Existing|Relocate Existing|Remove & Reinstall Existing|Existing To Remain –)\s*/i,
      "",
    )
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+-\s+.*$/, (m) => m.slice(0, 60));
}

/** No Price Book selected: every line keeps a blank rate and says why. */
export function markUnpriced(lines: BidLine[]): BidLine[] {
  return lines.map((l) =>
    l.scope === "remain"
      ? { ...l, notes: [...l.notes, "Not priced (no work)."] }
      : {
          ...l,
          materialRate: null,
          laborHours: null,
          rateSource: null,
          costRef: null,
          notes: [...l.notes, NO_PRICE_BOOK_NOTE],
        },
  );
}

// ─── selected Price Book (explicit per project) ──────────────────────────

export type SelectedCostBook = {
  entries: import("@/lib/costBook/resolve").CostBookEntry[];
  company: import("@/lib/costBook/resolve").CompanyRate[];
  setCode: string;
  projectId: number | null;
  asOf?: string;
};

const BID_UNIT: Record<string, string> = { LF: "FT" };

/**
 * Prices bid lines from the project's explicitly selected Price Book. Match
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
      categoryOfItemType(l.itemType) ??
      (l.system === "lighting_fixture"
        ? "lighting_fixture"
        : categoryOf({ trade: l.trade, description: l.description }));
    const system = systemOfCategory(category);
    const isLightingFixture = category === "lighting_fixture";
    // A reader-supplied glossary type is the typed crosswalk to the Book;
    // description matching is only the fallback.
    const installFamily =
      familyOfItemType(l.itemType) ??
      resolve.familyFor({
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
            size: resolve.sizeFor(installFamily, l.description, l.rating),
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
      notes.push("NO RATE — material blank in the Price Book.");
    if (r.laborHours === null)
      notes.push("NO RATE — labour hours blank in the Price Book.");
    // Furnished by others (stated on the drawings): install labor is
    // priced; supply is not charged. Not an assumption — the source says so.
    if (l.supply === "install_only") {
      notes.push(
        "Furnished by others — supply not priced; installation labor from the Price Book.",
      );
      return {
        ...l,
        materialRate: 0,
        laborHours: r.laborHours,
        rateSource: `${r.ref} (install only)`,
        costRef,
        awaitingQuote: null,
        notes,
      };
    }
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
