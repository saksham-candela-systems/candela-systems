import { describe, expect, it } from "vitest";
import { parseEstimatePaste } from "@/lib/estimate/paste";

describe("block paste keeps each cell's raw arithmetic", () => {
  it("1+1 stores 2 and keeps the text; plain numbers stay plain", () => {
    const r = parseEstimatePaste(
      "Pipe\t1+1\t\tLF\t$1,200\t\t(.5+.25)",
      "description",
    );
    expect(r.problems).toEqual([]);
    expect(r.lines[0].qty).toBe(2);
    expect(r.lines[0].rawInputs?.qty).toBe("1+1");
    expect(r.lines[0].matUnit).toBe(1200);
    expect(r.lines[0].rawInputs?.matUnit).toBeUndefined();
    expect(r.lines[0].unitHours).toBe(0.75);
    expect(r.lines[0].rawInputs?.unitHours).toBe("(.5+.25)");
  });
  it("invalid / divide-by-zero cells are reported (caller rejects the block)", () => {
    const r = parseEstimatePaste("A\t1/0\t\tEA\nB\t2\t\tEA", "description");
    expect(r.problems.length).toBe(1);
    expect(r.problems[0].row).toBe(1);
  });
  it("rejects code-like input without executing it", () => {
    const r = parseEstimatePaste("A\talert(1)\t\tEA", "description");
    expect(r.problems.length).toBe(1);
  });
});
