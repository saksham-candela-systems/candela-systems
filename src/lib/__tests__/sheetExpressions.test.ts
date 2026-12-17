import { describe, expect, it } from "vitest";
import {
  dropRawForNumericOps,
  liveRaw,
  normalizeSheetExpressions,
  ESTIMATE_SPECS,
  sheetEvents,
} from "@/lib/sheetExpressions";

const row = (
  over: Record<string, unknown> = {},
): {
  id: string;
  description: string;
  qty: number;
  materialCost: number;
  laborMinutes: number;
  unresolvedRates?: string;
  cellInputs?: Record<string, string>;
  [k: string]: unknown;
} => ({
  id: "r1",
  description: "Duplex receptacle",
  qty: 1,
  materialCost: 24,
  laborMinutes: 24,
  unit: "EA",
  ...over,
});
const sheet = (rows: ReturnType<typeof row>[], extra = {}) => ({
  rows,
  internalLaborRate: 100,
  estimateMarkups: "[]",
  ...extra,
});

describe("job costing sheet arithmetic", () => {
  it("server evaluates raw entries and ignores caller numbers", () => {
    const { sheet: s, errors } = normalizeSheetExpressions(
      sheet([
        row({
          qty: 99,
          cellInputs: {
            qty: "=2+3*4",
            matUnit: "(2+3)*4",
            unitHours: "0.1+0.2",
          },
        }),
      ]),
    );
    expect(errors).toEqual([]);
    expect(s.rows[0]).toMatchObject({
      qty: 14,
      materialCost: 20,
      laborMinutes: 18,
      cellInputs: { qty: "=2+3*4", matUnit: "(2+3)*4", unitHours: "0.1+0.2" },
    });
  });
  it("clearing a nullable cell is blank, not zero; explicit 0 stays 0", () => {
    const { sheet: s } = normalizeSheetExpressions(
      sheet([row({ cellInputs: { matUnit: "", unitHours: "0" } })]),
    );
    expect(s.rows[0].unresolvedRates).toBe("materialCost");
    expect(s.rows[0].laborMinutes).toBe(0);
    expect(s.rows[0].unresolvedRates?.includes("laborMinutes")).toBe(false);
  });
  it("percent markup stays in percent units; labour rate in dollars", () => {
    const { sheet: s } = normalizeSheetExpressions(
      sheet([row()], {
        estimateInputs: { laborRate: "80+5" },
        estimateMarkups: JSON.stringify([{ id: "m", pct: 0, pctRaw: "10+5" }]),
      }),
    );
    expect(s.internalLaborRate).toBe(85);
    expect(JSON.parse(s.estimateMarkups as string)[0].pct).toBe(15);
  });
  it("rejects invalid entries instead of guessing", () => {
    for (const bad of ["1+", "1/0", "eval(1)", "a.b", "A1", "-(".repeat(30)])
      expect(
        normalizeSheetExpressions(sheet([row({ cellInputs: { qty: bad } })]))
          .errors.length,
      ).toBe(1);
  });
  it("a number set by an op drops the stale raw entry", () => {
    const s = dropRawForNumericOps(
      sheet([row({ cellInputs: { qty: "1+1", matUnit: "2*3" } })]),
      [{ type: "set_row_field", rowId: "r1", field: "qty" }],
    );
    expect(s.rows[0].cellInputs).toEqual({ matUnit: "2*3" });
    expect(liveRaw("1+1", 3, ESTIMATE_SPECS.qty)).toBeNull();
    expect(liveRaw("1+1", 2, ESTIMATE_SPECS.qty)).toBe("1+1");
  });
  it("history: raw-only change is an event; true no-op is not", () => {
    const a = sheet([row({ qty: 2 })]);
    const b = sheet([row({ qty: 2, cellInputs: { qty: "1+1" } })]);
    expect(sheetEvents(a, b)).toEqual([
      expect.objectContaining({
        field: "qty",
        beforeRaw: "2",
        afterRaw: "1+1",
        beforeValue: { n: 2 },
        afterValue: { n: 2 },
      }),
    ]);
    expect(sheetEvents(b, b)).toEqual([]);
  });
});
