import { describe, expect, it } from "vitest";
import {
  annotateHistory,
  arithmeticCorrectionNote,
  findArithmeticErrors,
} from "../arithmeticCheck";

describe("findArithmeticErrors", () => {
  it("accepts a correct calculation with units and currency", () => {
    expect(
      findArithmeticErrors(
        "9 kW × 4,000 h × $0.12/kWh = **$4,320/yr**, below the $5,000–$15,000 range.",
      ),
    ).toEqual([]);
  });

  it("flags a wrong calculation and gives the real value", () => {
    const [e] = findArithmeticErrors("20 kW × 5,000 h × $0.12/kWh = $1,200/yr");
    expect(e.claimed).toBe(1200);
    expect(e.actual).toBeCloseTo(12000);
  });

  it("flags the error carried into a follow-up", () => {
    const errs = findArithmeticErrors(
      "9 kW × 4,000 h × $0.12/kWh = **$432/yr**",
    );
    expect(errs).toHaveLength(1);
    expect(errs[0].actual).toBeCloseTo(4320);
  });

  it("allows sensible rounding", () => {
    expect(findArithmeticErrors("9 × 4,000 × 0.12 = 4,300")).toEqual([]);
  });

  it("handles division and the letter x as an operator", () => {
    expect(findArithmeticErrors("$15,000 ÷ $4,320 = 3.47 years")).toEqual([]);
    expect(findArithmeticErrors("$15,000 ÷ $4,320 = 34.7 years")).toHaveLength(
      1,
    );
    expect(findArithmeticErrors("10 x 20 = 200")).toEqual([]);
  });

  it("checks several calculations independently", () => {
    const errs = findArithmeticErrors(
      "20 × 5,000 × 0.12 = 12,000 and 9 × 4,000 × 0.12 = 432",
    );
    expect(errs.map((e) => e.claimed)).toEqual([432]);
  });

  it("ignores text with no written calculation", () => {
    expect(
      findArithmeticErrors("Savings range from $5,000 to $15,000."),
    ).toEqual([]);
  });
});

describe("arithmeticCorrectionNote", () => {
  it("is empty when nothing is wrong", () => {
    expect(arithmeticCorrectionNote([], "in your draft reply")).toBe("");
  });

  it("states the error, the right value, and keeps correct maths untouched", () => {
    const note = arithmeticCorrectionNote(
      findArithmeticErrors("20 × 5,000 × 0.12 = 1,200"),
      "earlier in this conversation",
    );
    expect(note).toContain("is WRONG");
    expect(note).toContain("12,000");
    expect(note).toMatch(/correct must stay exactly as it is/);
  });
});

describe("annotateHistory", () => {
  it("attaches the correction to a wrong earlier answer only", () => {
    const history = [
      { role: "user" as const, content: "20 × 5,000 × 0.12 = 1,200?" },
      { role: "assistant" as const, content: "20 × 5,000 × 0.12 = 1,200" },
      { role: "assistant" as const, content: "9 × 4,000 × 0.12 = 4,320" },
    ];
    const out = annotateHistory(history);
    expect(out[0].content).toBe(history[0].content);
    expect(out[1].content).toMatch(/Verification: .*= 12,000, not 1,200/);
    expect(out[2].content).toBe(history[2].content);
  });

  it("does not modify the array it was given", () => {
    const history = [{ role: "assistant" as const, content: "2 × 2 = 5" }];
    annotateHistory(history);
    expect(history[0].content).toBe("2 × 2 = 5");
  });
});
