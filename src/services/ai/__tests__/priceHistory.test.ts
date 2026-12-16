/**
 * The price-history lookup: the arithmetic, the citations, and the two
 * structural guarantees — it cannot write, and it cannot become an edit.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  matchesQuery,
  normalizeForSearch,
  summarizePriceHistory,
  type PriceHistoryLine,
} from "@/services/db/priceHistoryService";
import { priceHistoryLookup } from "@/services/ai/capabilities/lookupPriceHistory";
import { LOOKUP_IDS } from "@/services/ai/capabilities/lookupTypes";
import { validateAndRepairOps } from "@/services/ai/lumenProposer";
import { capabilityIds } from "@/services/ai/capabilities";

const at = (iso: string) => new Date(iso).toISOString();

function line(overrides: Partial<PriceHistoryLine> = {}): PriceHistoryLine {
  return {
    lineItemId: 1,
    projectId: 7,
    quoteId: 70,
    projectName: "ASA Rogers Park",
    quoteNumber: "ASA-2026-014",
    usedAt: at("2026-09-04"),
    description: "2x4 3-Lamp T8 Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W non-dimming",
    qty: 212,
    materialCostPer: 48,
    laborMinutesPerFixture: 30,
    wattsBefore: 96,
    wattsAfter: 40,
    ...overrides,
  };
}

describe("matching a fixture description", () => {
  it("matches Shashi's phrasing across description and retrofit", () => {
    // "two by four, T8 non-dimming" — the words are split between the two
    // fields, and a literal substring test would find nothing.
    expect(matchesQuery("2x4 t8 non dimming", line())).toBe(true);
    expect(matchesQuery("T8 NON-DIMMING 2X4", line())).toBe(true);
  });

  it("requires every word, so an unrelated fixture doesn't match", () => {
    expect(matchesQuery("2x4 t8 dimming wallpack", line())).toBe(false);
    expect(matchesQuery("high bay", line())).toBe(false);
  });

  it("ignores case and punctuation", () => {
    expect(normalizeForSearch("2x4  3-Lamp, T8!")).toBe("2x4 3 lamp t8");
  });

  it("never matches on an empty query", () => {
    expect(matchesQuery("", line())).toBe(false);
    expect(matchesQuery("   ", line())).toBe(false);
  });
});

describe("what the answer is built from", () => {
  it("'the last price' is the most recent line, not the average", () => {
    const answer = summarizePriceHistory("2x4 t8", [
      line({ lineItemId: 1, materialCostPer: 40, usedAt: at("2025-03-01") }),
      line({
        lineItemId: 2,
        materialCostPer: 52,
        usedAt: at("2026-08-30"),
        projectName: "Elston Depot",
        projectId: 9,
      }),
      line({ lineItemId: 3, materialCostPer: 44, usedAt: at("2026-01-15") }),
    ]);
    expect(answer.stats.lastMaterialCost).toBe(52);
    expect(answer.stats.lastProjectName).toBe("Elston Depot");
    // Newest first, so an answer quoting the first rows quotes recent ones.
    expect(answer.lines[0].lineItemId).toBe(2);
  });

  it("reports the median, min and max across the matches", () => {
    const answer = summarizePriceHistory("2x4", [
      line({ materialCostPer: 40 }),
      line({ materialCostPer: 48 }),
      line({ materialCostPer: 62 }),
    ]);
    expect(answer.stats.medianMaterialCost).toBe(48);
    expect(answer.stats.minMaterialCost).toBe(40);
    expect(answer.stats.maxMaterialCost).toBe(62);
    expect(answer.stats.lineCount).toBe(3);
  });

  it("counts distinct projects, not lines", () => {
    const answer = summarizePriceHistory("2x4", [
      line({ projectId: 1 }),
      line({ projectId: 1 }),
      line({ projectId: 2 }),
    ]);
    expect(answer.stats.projectCount).toBe(2);
  });

  it("cites history the way the sheet's suggestions do", () => {
    const answer = summarizePriceHistory("2x4", [
      line({
        projectId: 7,
        projectName: "ASA Rogers Park",
        materialCostPer: 44,
      }),
      line({
        projectId: 9,
        projectName: "Elston Depot",
        materialCostPer: 52,
        usedAt: at("2026-08-30"),
      }),
    ]);
    // Same shape and wording as prompt 5's evidence, so a chat answer and an
    // autocomplete row read alike.
    expect(answer.evidence.map((e) => `${e.label} ${e.detail}`.trim())).toEqual(
      [
        "from ASA Rogers Park",
        "used in 2 projects",
        "$44.00–$52.00 across 2 projects",
      ],
    );
    expect(answer.evidence[0].projectId).toBe(7);
  });

  it("says nothing rather than inventing a figure when there are no matches", () => {
    const answer = summarizePriceHistory("hovercraft", []);
    expect(answer.stats.lineCount).toBe(0);
    expect(answer.stats.lastMaterialCost).toBeNull();
    expect(answer.stats.medianMaterialCost).toBeNull();
    expect(answer.evidence).toEqual([]);
  });

  it("handles lines whose project was deleted", () => {
    const answer = summarizePriceHistory("2x4", [
      line({ projectId: null, projectName: null, quoteId: null }),
    ]);
    // The price still counts; it just cannot be cited by name.
    expect(answer.stats.lineCount).toBe(1);
    expect(answer.stats.lastMaterialCost).toBe(48);
    expect(answer.evidence.some((e) => e.label === "from")).toBe(false);
  });

  it("ignores lines with no material cost when computing the spread", () => {
    const answer = summarizePriceHistory("2x4", [
      line({ materialCostPer: null }),
      line({ materialCostPer: 50 }),
    ]);
    expect(answer.stats.minMaterialCost).toBe(50);
    expect(answer.stats.maxMaterialCost).toBe(50);
  });
});

describe("the lookup's arguments", () => {
  it("accepts a plain description", () => {
    expect(
      priceHistoryLookup.schema.safeParse({ description: "2x4 T8" }).success,
    ).toBe(true);
  });

  it("refuses an empty or absent description rather than searching for nothing", () => {
    expect(priceHistoryLookup.schema.safeParse({}).success).toBe(false);
    expect(
      priceHistoryLookup.schema.safeParse({ description: "" }).success,
    ).toBe(false);
    expect(
      priceHistoryLookup.schema.safeParse({ description: "x" }).success,
    ).toBe(false);
  });

  it("refuses a limit that would blow the prompt budget", () => {
    expect(
      priceHistoryLookup.schema.safeParse({ description: "2x4", limit: 500 })
        .success,
    ).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The two structural guarantees
// ─────────────────────────────────────────────────────────────────────────────

describe("a lookup cannot write", () => {
  it("has no member that could apply anything", () => {
    // A capability has apply/stages/fieldWhitelist; a lookup has none of them,
    // so there is nothing for a future change to hang a write on.
    expect("apply" in priceHistoryLookup).toBe(false);
    expect("stages" in priceHistoryLookup).toBe(false);
    expect("fieldWhitelist" in priceHistoryLookup).toBe(false);
    expect("repair" in priceHistoryLookup).toBe(false);
    expect(typeof priceHistoryLookup.run).toBe("function");
  });

  it("queries the database without a single write", () => {
    // Read the service and assert it contains no mutation. Cheap, and it
    // fails the moment someone adds one to a path an AI can reach.
    const source = readFileSync(
      "src/services/db/priceHistoryService.ts",
      "utf8",
    );
    for (const forbidden of [
      ".insert(",
      ".update(",
      ".delete(",
      "db.execute",
      "sql`",
    ]) {
      expect(source, `must not contain ${forbidden}`).not.toContain(forbidden);
    }
    expect(source).toContain(".select(");
  });
});

describe("a lookup can never become a pending change", () => {
  it("produces no ops when the model sends one where an op belongs", () => {
    for (const id of LOOKUP_IDS) {
      const { ops, warnings } = validateAndRepairOps(
        [
          { type: id, args: { description: "2x4 T8" } },
          { type: "lookup", lookup: id, args: { description: "2x4 T8" } },
        ],
        [],
        false,
      );
      expect(ops, id).toHaveLength(0);
      expect(warnings.join(" "), id).toContain("look up");
    }
  });

  it("is not in the write registry at all", () => {
    for (const id of LOOKUP_IDS) {
      expect(capabilityIds(), id).not.toContain(id);
    }
  });
});

describe("the rules the model is given", () => {
  // Normalised, because the doc is wrapped for the prompt and a rule can
  // legitimately straddle a line break.
  const doc = priceHistoryLookup.promptDoc.replace(/\s+/g, " ");

  it("forbids estimating from general knowledge", () => {
    expect(doc).toMatch(/never estimate/i);
    expect(doc).toMatch(/general knowledge/i);
  });

  it("requires citations, not bare numbers", () => {
    expect(doc).toMatch(/cite/i);
    expect(doc).toMatch(/project name/i);
    expect(doc).toMatch(/date/i);
  });

  it("requires saying so plainly when there is no history", () => {
    expect(doc).toMatch(/found:false|no history/i);
    expect(doc).toMatch(/do not offer a guess|say plainly/i);
  });
});
