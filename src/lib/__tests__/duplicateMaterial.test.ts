/**
 * src/lib/__tests__/duplicateMaterial.test.ts
 *
 * Material billed twice — the rule, and the two surfaces that report it.
 *
 * Project 12 carried a fixture schedule whose material came to $8,000 AND an
 * additional item reading "LED Retrofit Materials – 100 fixtures" at $8,000,
 * both inside the $52,100 subtotal. Nothing was inconsistent; the customer
 * was simply quoted the same materials twice.
 *
 * Two things are pinned here. The rule itself — which is about tolerances and
 * names, so it is easy to make fire either constantly or never. And that the
 * QUOTE page reports it too: the form's insight list and the quote's analysis
 * are unrelated code paths, and the one that would silently lose this is the
 * quote, because it never consumed `sheetInsights` at all.
 */

import { describe, expect, it } from "vitest";
import {
  type ChargeLine,
  DUPLICATE_MATERIAL_HEADLINE,
  duplicateMaterialDetail,
  findDuplicateMaterial,
  MATERIAL_MATCH_TOLERANCE,
} from "@/lib/duplicateMaterial";
import { computeQuote } from "@/lib/pricing";
import { type AnalyzerSettings, analyzeQuote } from "@/lib/quoteAnalyzer";

const line = (over: Partial<ChargeLine> = {}): ChargeLine => ({
  id: "a1",
  label: "LED Retrofit Materials – 100 fixtures",
  amount: 8000,
  ...over,
});

/** Project 12's schedule: 100 fixtures at $80 material. */
const ROW_TEXTS = ["LED Retrofit Kit, 40W", "2x4 3-Lamp Fluorescent Troffer"];
const MATERIAL_TOTAL = 8000;

describe("findDuplicateMaterial", () => {
  it("flags a charge equal to the grid's material total", () => {
    const found = findDuplicateMaterial([line()], MATERIAL_TOTAL, ROW_TEXTS);
    expect(found).toHaveLength(1);
    expect(found[0].match).toBe("amount");
    expect(found[0].materialTotal).toBe(MATERIAL_TOTAL);
  });

  it("holds the tolerance at 2% either side", () => {
    const edge = MATERIAL_TOTAL * (1 + MATERIAL_MATCH_TOLERANCE);
    const just = (amount: number) =>
      findDuplicateMaterial([line({ amount })], MATERIAL_TOTAL, []).length;
    // Exactly on the boundary counts; a cent past it does not.
    expect(just(edge)).toBe(1);
    expect(just(edge + 0.01)).toBe(0);
    expect(just(MATERIAL_TOTAL * (1 - MATERIAL_MATCH_TOLERANCE))).toBe(1);
    expect(just(MATERIAL_TOTAL * (1 - MATERIAL_MATCH_TOLERANCE) - 0.01)).toBe(
      0,
    );
  });

  it("flags a charge named after a grid row at any amount", () => {
    const found = findDuplicateMaterial(
      [line({ label: "LED Retrofit Kit, 40W — supply only", amount: 2500 })],
      MATERIAL_TOTAL,
      ROW_TEXTS,
    );
    expect(found).toHaveLength(1);
    expect(found[0].match).toBe("label");
  });

  it("prefers the amount match when both apply", () => {
    // The stronger signal: it can state two figures side by side.
    const found = findDuplicateMaterial(
      [line({ label: "LED Retrofit Kit, 40W", amount: 8000 })],
      MATERIAL_TOTAL,
      ROW_TEXTS,
    );
    expect(found.map((f) => f.match)).toEqual(["amount"]);
  });

  it("ignores a row whose name is too short to mean anything", () => {
    // A row retrofit of just "LED" would otherwise match nearly every
    // job-wide line anybody names, and a warning that always fires is one
    // nobody reads.
    expect(
      findDuplicateMaterial(
        [line({ label: "LED display board", amount: 300 })],
        MATERIAL_TOTAL,
        ["LED"],
      ),
    ).toEqual([]);
  });

  it("says nothing when the grid charges no material", () => {
    // Includes every labor-only job, where material is charged once.
    expect(findDuplicateMaterial([line()], 0, ROW_TEXTS)).toEqual([]);
    expect(findDuplicateMaterial([line()], -5, ROW_TEXTS)).toEqual([]);
  });

  it("ignores a charge of zero or less", () => {
    expect(
      findDuplicateMaterial(
        [line({ amount: 0 }), line({ id: "a2", amount: -8000 })],
        MATERIAL_TOTAL,
        ROW_TEXTS,
      ),
    ).toEqual([]);
  });

  it("leaves an unrelated cost of a similar size alone", () => {
    expect(
      findDuplicateMaterial(
        [line({ label: "Scaffolding hire", amount: 8500 })],
        MATERIAL_TOTAL,
        ROW_TEXTS,
      ),
    ).toEqual([]);
  });

  it("never touches the lines it is given", () => {
    const lines = [line()];
    const before = JSON.stringify(lines);
    findDuplicateMaterial(lines, MATERIAL_TOTAL, ROW_TEXTS);
    expect(JSON.stringify(lines)).toBe(before);
  });
});

describe("duplicateMaterialDetail", () => {
  const money = (n: number) => `$${n.toLocaleString("en-US")}`;

  it("states both figures when the amounts match", () => {
    const [found] = findDuplicateMaterial([line()], MATERIAL_TOTAL, ROW_TEXTS);
    expect(duplicateMaterialDetail(found, money)).toBe(
      '"LED Retrofit Materials – 100 fixtures" ($8,000) is the same as the ' +
        "material cost already in the costing grid ($8,000). Check it is not " +
        "counted twice.",
    );
  });

  it("does not claim a different amount is 'the same'", () => {
    const [found] = findDuplicateMaterial(
      [line({ label: "LED Retrofit Kit, 40W", amount: 2500 })],
      MATERIAL_TOTAL,
      ROW_TEXTS,
    );
    const detail = duplicateMaterialDetail(found, money);
    expect(detail).toContain("($2,500) is named after a line");
    expect(detail).toContain("comes to $8,000");
    expect(detail).not.toContain("is the same as");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The quote page
//
// `analyzeQuote` is the only thing the quote's panel and chat read, and it
// never consumed `sheetInsights` — so this is the surface that would silently
// not report it.
// ─────────────────────────────────────────────────────────────────────────────

const SETTINGS: AnalyzerSettings = {
  materialMarkupPct: 0.15,
  laborBilledRate: 100,
  laborLoadedCost: 45,
  minutesPerFixture: 30,
  incentivePerWatt: 0.8,
  madeInIllinoisBonusPct: 0.1,
  depositPct: 0.3,
};

function quoteAnalysis(equipment: { description: string; total: number }[]) {
  const items = [
    {
      id: 1,
      kind: "fixture",
      description: "2x4 3-Lamp Fluorescent Troffer",
      ledRetrofit: "LED Retrofit Kit, 40W",
      qty: 100,
      laborCostPer: "60",
      materialCostPer: "80",
      recyclingCostPer: "0",
      miscCostPer: "0",
      wattsBefore: 96,
      wattsAfter: 40,
    },
    ...equipment.map((e, i) => ({
      id: 100 + i,
      kind: "equipment",
      description: e.description,
      qty: 1,
      unitPrice: String(e.total),
    })),
  ];
  const summary = computeQuote(items as never, SETTINGS as never, "turnkey");
  return analyzeQuote(
    { model: "turnkey", scope: "", buildingType: "", notes: "" } as never,
    {} as never,
    items as never,
    summary,
    SETTINGS,
  );
}

describe("the quote's own analysis reports it too", () => {
  it("warns, in the same words, about project 12's pair", () => {
    const { suggestions } = quoteAnalysis([
      { description: "LED Retrofit Materials – 100 fixtures", total: 8000 },
    ]);
    const found = suggestions.find((s) =>
      s.id.startsWith("duplicate-material-"),
    );
    expect(found?.headline).toBe(DUPLICATE_MATERIAL_HEADLINE);
    expect(found?.detail).toBe(
      '"LED Retrofit Materials – 100 fixtures" ($8,000) is the same as the ' +
        "material cost already in the costing grid ($8,000). Check it is not " +
        "counted twice.",
    );
  });

  it("never offers to change the amount", () => {
    const { suggestions } = quoteAnalysis([
      { description: "LED Retrofit Materials", total: 8000 },
    ]);
    const found = suggestions.find((s) =>
      s.id.startsWith("duplicate-material-"),
    );
    expect(found?.ops).toBeNull();
    expect(found?.actionLabel).toBeNull();
  });

  it("survives the cap of five, because it is the costliest mistake", () => {
    // Enough other findings to fill the list; this must still be in it.
    const { suggestions } = quoteAnalysis([
      { description: "LED Retrofit Materials", total: 8000 },
      { description: "LED Retrofit Kit, 40W spares", total: 900 },
    ]);
    expect(suggestions.length).toBeLessThanOrEqual(5);
    expect(
      suggestions.filter((s) => s.id.startsWith("duplicate-material-")),
    ).toHaveLength(2);
  });

  it("leaves a genuine equipment line alone", () => {
    const { suggestions } = quoteAnalysis([
      { description: "Scissor lift rental, one week", total: 1500 },
    ]);
    expect(
      suggestions.filter((s) => s.id.startsWith("duplicate-material-")),
    ).toEqual([]);
  });
});
