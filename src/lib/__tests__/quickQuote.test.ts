import { describe, expect, it } from "vitest";
import {
  type AiExtraction,
  QUICK_QUOTE_EXAMPLE,
  aiExtractionSchema,
  detectUnit,
  groundExtraction,
  mergeIntake,
  missingInfo,
} from "@/lib/quickQuote";
import { classifyReply } from "@/lib/quickQuoteExtraction";
import { extractJsonObjects } from "@/services/ai/lumenProposer";

const cost = (
  amount: number | null,
  unit: AiExtraction["lines"][number]["labor"]["unit"] = null,
) => ({ amount, unit });
const ai = (over: Partial<AiExtraction>): AiExtraction => ({
  customer: null,
  projectName: null,
  location: null,
  scope: null,
  lines: [],
  requirements: [],
  exclusions: [],
  questions: [],
  ...over,
});

describe("Quick Quote extraction grounding", () => {
  it("extracts the dashboard example exactly", () => {
    const i = groundExtraction(
      QUICK_QUOTE_EXAMPLE,
      ai({
        scope: "turnkey",
        lines: [
          {
            product: "Product X",
            quantity: 100,
            material: cost(120, "per_fixture"),
            labor: cost(45, "per_fixture"),
          },
        ],
      }),
    );
    expect(i.lines).toHaveLength(1);
    expect(i.lines[0]).toMatchObject({
      product: "Product X",
      quantity: 100,
      material: { amount: 120, unit: "per_fixture", source: "user" },
      labor: { amount: 45, unit: "per_fixture", source: "user" },
    });
    expect(i.questions).toEqual([]);
  });

  it("keeps two product lines separate", () => {
    const req =
      "Quote 40 Product A at $80 each and 25 Product B at $150 each, labor $30 per fixture for both.";
    const i = groundExtraction(
      req,
      ai({
        lines: [
          {
            product: "Product A",
            quantity: 40,
            material: cost(80, "per_fixture"),
            labor: cost(30, "per_fixture"),
          },
          {
            product: "Product B",
            quantity: 25,
            material: cost(150, "per_fixture"),
            labor: cost(30, "per_fixture"),
          },
        ],
      }),
    );
    expect(
      i.lines.map((l) => [l.product, l.quantity, l.material.amount]),
    ).toEqual([
      ["Product A", 40, 80],
      ["Product B", 25, 150],
    ]);
  });

  it("leaves missing prices missing and drops invented values", () => {
    const req = "Proposal for 60 Product Z fixtures for Acme.";
    const i = groundExtraction(
      req,
      ai({
        customer: "Globex", // not in the request
        lines: [
          {
            product: "Product Z",
            quantity: 60,
            material: cost(99, "per_fixture"),
            labor: cost(null),
          },
        ],
      }),
    );
    expect(i.customer.value).toBeNull();
    expect(i.lines[0].material).toEqual({
      amount: null,
      unit: null,
      source: "missing",
    });
    expect(i.lines[0].labor.amount).toBeNull();
    expect(missingInfo(i)).toEqual(
      expect.arrayContaining([
        "Product Z: material cost",
        "Product Z: labor cost",
      ]),
    );
  });

  it("never turns an hourly labor rate into a per-fixture rate", () => {
    const req =
      "100 Product X fixtures, material $120 per fixture, labor $45/hour.";
    expect(detectUnit(req, 45)).toBe("per_hour");
    const i = groundExtraction(
      req,
      ai({
        lines: [
          {
            product: "Product X",
            quantity: 100,
            material: cost(120, "per_fixture"),
            labor: cost(45, "per_fixture"),
          },
        ],
      }),
    );
    expect(i.lines[0].labor.unit).toBe("per_hour");
  });

  it("asks a focused question when a unit is ambiguous", () => {
    const req = "100 Product X fixtures, labor 45.";
    const i = groundExtraction(
      req,
      ai({
        lines: [
          {
            product: "Product X",
            quantity: 100,
            material: cost(null),
            labor: cost(45, "per_fixture"),
          },
        ],
      }),
    );
    expect(i.lines[0].labor.unit).toBe("unknown");
    expect(i.questions[0].question).toMatch(
      /per fixture, per hour, or a total/,
    );
  });

  it("retains earlier details when a correction arrives", () => {
    const req = "100 Product X fixtures, material $120 per fixture, labor 45.";
    const first = groundExtraction(
      req,
      ai({
        lines: [
          {
            product: "Product X",
            quantity: 100,
            material: cost(120, "per_fixture"),
            labor: cost(45),
          },
        ],
      }),
    );
    const clar = "Labor is per hour. Customer is Acme Corp.";
    const second = groundExtraction(
      `${req}\n${clar}`,
      ai({
        customer: "Acme Corp",
        lines: [
          {
            product: "Product X",
            quantity: null,
            material: cost(null),
            labor: cost(45, "per_hour"),
          },
        ],
      }),
      clar,
    );
    const merged = mergeIntake(first, second);
    expect(merged.customer.value).toBe("Acme Corp");
    expect(merged.lines).toHaveLength(1);
    expect(merged.lines[0]).toMatchObject({
      id: first.lines[0].id,
      quantity: 100,
      material: { amount: 120, unit: "per_fixture" },
      labor: { amount: 45, unit: "per_hour" },
    });
    expect(merged.questions).toEqual([]);
  });

  it("rejects AI output that does not match the strict schema", () => {
    const read = (text: string) =>
      classifyReply(
        { text, stopReason: "end_turn" },
        aiExtractionSchema,
        extractJsonObjects,
      ).kind;
    expect(read('{"customer":"x"}')).toBe("schema");
    const good = JSON.stringify(ai({}));
    expect(read(`Here:\n\`\`\`json\n${good}\n\`\`\``)).toBe("ok");
    expect(read(JSON.stringify({ ...ai({}), extra: 1 }))).toBe("schema");
  });
});
