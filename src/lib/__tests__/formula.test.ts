import { describe, it, expect } from "vitest";
import { evaluateFormula, toIdentifier, uniqueIdentifiers } from "../formula";

describe("evaluateFormula", () => {
  it("evaluates basic arithmetic", () => {
    expect(evaluateFormula("1 + 2", {})).toBe(3);
    expect(evaluateFormula("10 - 4", {})).toBe(6);
    expect(evaluateFormula("3 * 4", {})).toBe(12);
    expect(evaluateFormula("10 / 4", {})).toBe(2.5);
    expect(evaluateFormula("10 % 3", {})).toBe(1);
    expect(evaluateFormula("2 ^ 3", {})).toBe(8);
  });

  it("respects operator precedence and parentheses", () => {
    expect(evaluateFormula("2 + 3 * 4", {})).toBe(14);
    expect(evaluateFormula("(2 + 3) * 4", {})).toBe(20);
    expect(evaluateFormula("-2 + 3", {})).toBe(1);
    expect(evaluateFormula("2 * -3", {})).toBe(-6);
  });

  it("resolves variables from the scope", () => {
    expect(evaluateFormula("qty * price", { qty: 10, price: 2.5 })).toBe(25);
  });

  it("supports a realistic incentive-style formula", () => {
    // e.g. a 100ft linear run converted to 4ft standard sections
    expect(
      evaluateFormula("(linear_feet / 4) * incentive_per_section", {
        linear_feet: 100,
        incentive_per_section: 5,
      }),
    ).toBe(125);
  });

  it("divides/mods by zero as 0 instead of throwing/NaN/Infinity", () => {
    expect(evaluateFormula("5 / 0", {})).toBe(0);
    expect(evaluateFormula("5 % 0", {})).toBe(0);
  });

  it("returns null for empty or whitespace-only expressions", () => {
    expect(evaluateFormula("", {})).toBeNull();
    expect(evaluateFormula("   ", {})).toBeNull();
  });

  it("returns null instead of throwing for malformed expressions", () => {
    expect(evaluateFormula("1 +", {})).toBeNull();
    expect(evaluateFormula("(1 + 2", {})).toBeNull();
    expect(evaluateFormula("1 2", {})).toBeNull();
  });

  it("returns null for unknown variables (never crashes the grid)", () => {
    expect(evaluateFormula("unknown_var * 2", { qty: 1 })).toBeNull();
  });

  it("never executes arbitrary JavaScript", () => {
    // These would be dangerous if this were eval()/new Function()-based.
    expect(evaluateFormula("process.exit()", {})).toBeNull();
    expect(evaluateFormula("require('fs')", {})).toBeNull();
    expect(evaluateFormula("1; console.log(1)", {})).toBeNull();
  });
});

describe("toIdentifier", () => {
  it("slugifies labels into safe identifiers", () => {
    expect(toIdentifier("Incentive $/ft")).toBe("incentive_ft");
    expect(toIdentifier("Recycling Fee")).toBe("recycling_fee");
    expect(toIdentifier("  Location ")).toBe("location");
  });

  it("falls back when the label has no usable characters", () => {
    expect(toIdentifier("$$$")).toBe("col");
    expect(toIdentifier("")).toBe("col");
  });
});

describe("uniqueIdentifiers", () => {
  it("de-duplicates identical labels", () => {
    expect(uniqueIdentifiers(["Notes", "Notes", "Notes"])).toEqual([
      "notes",
      "notes_2",
      "notes_3",
    ]);
  });

  it("leaves distinct labels untouched", () => {
    expect(uniqueIdentifiers(["Qty", "Incentive"])).toEqual([
      "qty",
      "incentive",
    ]);
  });
});
