/**
 * The diagnostics added for the column editor.
 *
 * `formula.test.ts` is deliberately untouched: it pins the evaluation
 * semantics, and those must not move. This file covers only the new,
 * additive reporting — the same tokenizer and parser, no longer throwing the
 * reason away.
 */
import { describe, expect, it } from "vitest";
import {
  evaluateFormula,
  explainFormula,
  formulaIdentifiers,
  formulaSyntaxError,
} from "@/lib/formula";

const SCOPE = { qty: 212, labor_minutes: 25, labor_rate: 68, markup_pct: 15 };

describe("explainFormula", () => {
  it("agrees with evaluateFormula whenever there is a value", () => {
    for (const expression of [
      "qty * 2",
      "labor_minutes / 60 * labor_rate",
      "(qty + 1) * 3",
      "qty % 5",
      "2 ^ 10",
      "-qty",
    ]) {
      const explained = explainFormula(expression, SCOPE);
      expect(explained.ok).toBe(true);
      expect(explained.ok && explained.value).toBe(
        evaluateFormula(expression, SCOPE),
      );
    }
  });

  it("names the column somebody got wrong", () => {
    const result = explainFormula("labour_min * 2", SCOPE);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain("labour_min");
  });

  it("explains an unbalanced bracket", () => {
    const result = explainFormula("(qty * 2", SCOPE);
    expect(result.ok === false && result.message).toMatch(/parenthesis/i);
  });

  it("explains a stray operator", () => {
    expect(explainFormula("qty *", SCOPE).ok).toBe(false);
    expect(explainFormula("qty 2", SCOPE).ok).toBe(false);
    expect(explainFormula("qty ! 2", SCOPE).ok).toBe(false);
  });

  it("treats an empty formula as empty, not as an error to shout about", () => {
    const result = explainFormula("   ", SCOPE);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.empty).toBe(true);
  });

  it("still reports a value of zero as a value", () => {
    const result = explainFormula("qty * 0", SCOPE);
    expect(result).toEqual({ ok: true, value: 0 });
  });
});

describe("formulaSyntaxError", () => {
  it("passes an expression whose only problem is an unknown name", () => {
    // The chips exist to prevent name typos; structure is the other failure.
    expect(formulaSyntaxError("anything_at_all * 2")).toBeNull();
  });

  it("catches structural problems regardless of the names used", () => {
    expect(formulaSyntaxError("(qty * 2")).toMatch(/parenthesis/i);
    expect(formulaSyntaxError("qty *")).toBeTruthy();
  });

  it("says nothing about an empty expression", () => {
    expect(formulaSyntaxError("")).toBeNull();
  });
});

describe("formulaIdentifiers", () => {
  it("lists the names an expression uses, in order", () => {
    expect(formulaIdentifiers("labor_minutes / 60 * labor_rate")).toEqual([
      "labor_minutes",
      "labor_rate",
    ]);
  });

  it("returns nothing for an expression it cannot even tokenize", () => {
    expect(formulaIdentifiers("qty ! 2")).toEqual([]);
  });

  it("ignores numbers and operators", () => {
    expect(formulaIdentifiers("(2 + 3) * 4")).toEqual([]);
  });
});
