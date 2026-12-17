import { describe, expect, it } from "vitest";
import {
  displayFromStored,
  EXPR_LIMITS,
  evaluateCell,
  type NumericFieldSpec,
} from "../numericExpression";

const qty: NumericFieldSpec = {
  unit: "quantity",
  label: "Quantity",
  nullable: true,
  min: 0,
  decimals: 4,
  suffix: "EA",
};
const pct: NumericFieldSpec = {
  unit: "percent",
  label: "Markup",
  nullable: false,
  min: 0,
  max: 1000,
  decimals: 4,
  storeAsFraction: true,
};
const usd: NumericFieldSpec = {
  unit: "usd",
  label: "Material",
  nullable: true,
  min: 0,
  decimals: 4,
};
const ok = (s: string, spec = qty) => {
  const r = evaluateCell(s, spec);
  if (!r.ok) throw new Error(r.error);
  return r;
};
const bad = (s: string, spec = qty) => {
  const r = evaluateCell(s, spec);
  expect(r.ok).toBe(false);
  return r.ok ? "" : r.error;
};

describe("numeric cell expressions", () => {
  it("keeps the raw text and evaluates authoritatively", () => {
    expect(ok("1+1")).toMatchObject({
      raw: "1+1",
      stored: 2,
      isExpression: true,
    });
    expect(ok("2")).toMatchObject({ stored: 2, isExpression: false });
    expect(ok("=(2+3)*4")).toMatchObject({ raw: "=(2+3)*4", stored: 20 });
  });
  it("precedence, parentheses, decimals, unary", () => {
    expect(ok("2+3*4").stored).toBe(14);
    expect(ok("(2+3)*4").stored).toBe(20);
    expect(ok("0.1+0.2").stored).toBe(0.3);
    expect(ok("-(-3)").stored).toBe(3);
    expect(ok("+4 - -1").stored).toBe(5);
    expect(ok(".5*2").stored).toBe(1);
    expect(ok("10/4").stored).toBe(2.5);
    expect(ok("1/3", usd).stored).toBe(0.3333);
  });
  it("zero is a value; blank is null; required blank is rejected", () => {
    expect(ok("0").stored).toBe(0);
    expect(ok("1-1").stored).toBe(0);
    expect(ok("  ").stored).toBeNull();
    expect(bad("", pct)).toMatch(/required/);
  });
  it("percent fields evaluate in percent and convert once", () => {
    expect(ok("10+5", pct)).toMatchObject({
      raw: "10+5",
      display: 15,
      stored: 0.15,
    });
    expect(displayFromStored(0.15, pct)).toBe("15");
  });
  it("field validation still applies", () => {
    expect(bad("1-2")).toMatch(/at least 0/);
    expect(bad("1.5", { ...qty, integer: true })).toMatch(/whole/);
    expect(bad("2000", pct)).toMatch(/at most/);
  });
  it("rejects invalid, executable and oversized input", () => {
    expect(bad("1+")).toMatch(/incomplete/);
    expect(bad("1/0")).toMatch(/Division by zero/);
    expect(bad("1/(2-2)")).toMatch(/Division by zero/);
    expect(bad("alert(1)")).toMatch(/not allowed/);
    expect(bad("Math.max(1,2)")).toMatch(/not allowed/);
    expect(bad("a.b")).toMatch(/not allowed/);
    expect(bad("A1+B2")).toMatch(/not allowed/);
    expect(bad("SUM(1,2)")).toMatch(/not allowed/);
    expect(bad("2**3")).toMatch(/Unexpected/);
    expect(bad("1..2")).toMatch(/not a number/);
    expect(bad("(1")).toMatch(/closing/);
    expect(bad("1)")).toMatch(/closing/);
    expect(bad("Room 101")).toMatch(/not allowed/);
    expect(bad(`${"(".repeat(40)}1${")".repeat(40)}`)).toMatch(/nested/);
    expect(bad(`${"1+".repeat(150)}1`)).toMatch(/under|too long/);
    expect(bad("9".repeat(19))).toMatch(/digits/);
    expect(bad("999999999999999999*999999999999999999")).toMatch(/too large/);
    expect(bad("x".repeat(EXPR_LIMITS.maxLength + 1))).toMatch(/under/);
  });
});
