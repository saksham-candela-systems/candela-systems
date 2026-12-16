import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CalcSettings, computeQuote } from "@/lib/pricing";
import type { QuickQuoteIntake, QuickQuoteLine } from "@/lib/quickQuote";
import {
  buildProposalSheet,
  proposalBlockers,
  validateScopeWording,
} from "@/lib/quickQuoteProposal";
import { projectLineItems } from "@/lib/sheetModel";

const settings: CalcSettings = {
  materialMarkupPct: "0.15",
  depositPct: "0.3",
  incentivePerWatt: "0.8",
  energyRatePerKwh: "0.123",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1",
};

const user = (value: string) => ({ value, source: "user" as const });
const line = (over: Partial<QuickQuoteLine>): QuickQuoteLine => ({
  id: Math.random().toString(36),
  product: "Product X",
  quantity: 100,
  material: { amount: 120, unit: "per_fixture", source: "user" },
  labor: { amount: 45, unit: "per_fixture", source: "user" },
  ...over,
});
const intake = (
  lines: QuickQuoteLine[],
  over: Partial<QuickQuoteIntake> = {},
): QuickQuoteIntake => ({
  customer: user("Acme Corp"),
  projectName: user("Warehouse retrofit"),
  location: user("Chicago, IL"),
  scope: { value: "turnkey", source: "user" },
  lines,
  requirements: ["Night work only"],
  exclusions: ["Permits"],
  questions: [],
  pricing: { markupPct: 0, markupSource: "user", salesTaxPct: null },
  ...over,
});
const ctx = {
  estimatorName: "",
  estimatorEmail: "",
  quickQuoteRef: "qq:1:x",
  request: "req",
};

function totals(i: QuickQuoteIntake) {
  const built = buildProposalSheet(i, ctx);
  const items = projectLineItems(built.sheet);
  const model = built.sheet.materialMode === "labor_only" ? "labor" : "turnkey";
  return { built, items, q: computeQuote(items, settings, model) };
}

describe("Quick Quote → costing sheet", () => {
  it("sample: $12,000 material cost and $4,500 labor before markup", () => {
    const { q, items } = totals(intake([line({})]));
    expect(q.materialCost).toBeCloseTo(12000, 6);
    expect(q.labor).toBeCloseTo(4500, 6);
    expect(items[0]).toMatchObject({ description: "Product X", qty: 100 });
    // markup is the disclosed choice, applied by the pricing engine only
    const marked = totals(
      intake([line({})], {
        pricing: { markupPct: 15, markupSource: "default", salesTaxPct: null },
      }),
    );
    expect(marked.q.materialCost).toBeCloseTo(12000, 6);
    expect(marked.q.materials).toBeCloseTo(13800, 6);
  });

  it("keeps multiple product lines", () => {
    const { items, q } = totals(
      intake([
        line({
          product: "Product A",
          quantity: 40,
          material: { amount: 80, unit: "per_fixture", source: "user" },
        }),
        line({
          product: "Product B",
          quantity: 25,
          material: { amount: 150, unit: "per_fixture", source: "user" },
          labor: { amount: 30, unit: "per_fixture", source: "user" },
        }),
      ]),
    );
    expect(
      items
        .filter((i) => i.kind === "fixture")
        .map((i) => [i.description, i.qty]),
    ).toEqual([
      ["Product A", 40],
      ["Product B", 25],
    ]);
    expect(q.materialCost).toBeCloseTo(40 * 80 + 25 * 150, 6);
    expect(q.labor).toBeCloseTo(40 * 45 + 25 * 30, 6);
  });

  it("blocks hourly labor without hours, then computes it with hours", () => {
    const hourly = line({
      labor: { amount: 45, unit: "per_hour", source: "user" },
    });
    const b = proposalBlockers(intake([hourly]));
    expect(b.join(" ")).toMatch(
      /Product X: labor is \$45\.00 per hour, but no labor time was given/,
    );
    expect(() => buildProposalSheet(intake([hourly]), ctx)).toThrow();

    const withHours = {
      ...hourly,
      laborHours: { value: 0.5, basis: "per_fixture" as const },
    };
    const { q, built } = totals(intake([withHours]));
    expect(q.labor).toBeCloseTo(100 * 0.5 * 45, 6);
    expect(built.laborRate).toBe(45);
    const total = {
      ...hourly,
      laborHours: { value: 80, basis: "total" as const },
    };
    expect(totals(intake([total])).q.labor).toBeCloseTo(80 * 45, 6);
  });

  it("does not multiply a total labor amount by quantity", () => {
    const even = totals(
      intake([line({ labor: { amount: 900, unit: "total", source: "user" } })]),
    );
    expect(even.q.labor).toBeCloseTo(900, 6);
    const uneven = totals(
      intake([
        line({
          quantity: 3,
          labor: { amount: 1000, unit: "total", source: "user" },
        }),
      ]),
    );
    expect(uneven.q.labor + uneven.q.equipment).toBeCloseTo(1000, 6);
    expect(uneven.q.labor + uneven.q.equipment).not.toBeCloseTo(3000, 0);
  });

  it("blocks unclear units and open questions", () => {
    const b = proposalBlockers(
      intake(
        [line({ labor: { amount: 45, unit: "unknown", source: "user" } })],
        {
          questions: [
            {
              id: "1",
              field: "lines.0.labor",
              question: "Per fixture or per hour?",
            },
          ],
        },
      ),
    );
    expect(b).toEqual(
      expect.arrayContaining([
        "Product X: labor cost unit",
        "Open question: Per fixture or per hour?",
      ]),
    );
  });

  it("waits for source selection when a prior quote was referenced", () => {
    const b = proposalBlockers(
      intake([line({})], {
        sourceQuote: { ref: "Q-00018", status: "pending_selection" },
      }),
    );
    expect(b.join(" ")).toMatch(
      /Prior quote Q-00018: preview and select a source quote, or continue from scratch/,
    );
    expect(proposalBlockers(intake([line({})], { sourceQuote: null }))).toEqual(
      [],
    );
  });

  it("keeps missing incentives and wattage missing, and preserves requirements", () => {
    const { built, q } = totals(intake([line({})]));
    expect(built.sheet.incentivesEnabled).toBe(false);
    expect(built.sheet.rows[0].wattsBefore).toBeNull();
    expect(q.incentive).toBe(0);
    expect(built.sheet.note).toContain("Night work only");
    expect(built.sheet.note).toContain("Permits");
    expect(built.sheet.city).toBe("Chicago");
    expect(built.sheet.state).toBe("IL");
  });

  it("rejects AI scope wording with invented claims or numbers", () => {
    const facts = "Customer: Acme\nLines: 100 × Product X";
    expect(
      validateScopeWording(
        "We will furnish and install 100 Product X fixtures for Acme at the site.",
        facts,
      ),
    ).toEqual([]);
    expect(
      validateScopeWording(
        "We will install 100 Product X fixtures with a 10 year warranty for Acme.",
        facts,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateScopeWording(
        "We will install 120 Product X fixtures for Acme at the site today.",
        facts,
      ),
    ).toContain("number not in the facts: 120");
  });
});

describe("generation is safe to retry", () => {
  const src = readFileSync(
    join(process.cwd(), "src/services/db/quickQuoteProposalService.ts"),
    "utf8",
  );
  it("saves the latest edits before reading them", () => {
    expect(src.indexOf("persistQuickQuoteDraft(owner, data)")).toBeLessThan(
      src.indexOf("proposalBlockers(payload.intake)"),
    );
  });
  it("returns an existing link, claims the intake, and recovers by marker", () => {
    expect(src).toContain("alreadyGenerated: true");
    expect(src).toContain('generationStatus: "generating"');
    expect(src).toContain("quickQuoteRef");
    expect(src).toContain("createProjectFromIntake");
  });
  it("never sends or approves", () => {
    expect(src).not.toMatch(/sendQuote|status: "sent"|approvals\b|"approved"/);
  });
});
