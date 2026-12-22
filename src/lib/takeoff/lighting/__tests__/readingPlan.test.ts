/**
 * Fix 3 — shared reading-plan decisions: building-prefixed sheet ids, weak
 * keyword routing vs genuine coordination evidence, bounded identification
 * of unidentified scans, and manifest accounting. Pure (no AI, no DB).
 */
import { describe, expect, it } from "vitest";
import { seriesOf, triageDevicePage } from "../deviceTriage";
import {
  normalizeSheetId,
  scanIndexDecision,
  sheetInScope,
  summarizeManifest,
} from "../readingPlan";
import type { CompactItem } from "../types";

const item = (s: string, x: number, y: number): CompactItem => [
  s,
  x,
  y,
  0.004 * s.length,
  0.004,
];
const titleBlock = {
  label: "Title block",
  box: { x: 0.85, y: 0.8, w: 0.15, h: 0.2 },
};

describe("building-prefixed sheet ids", () => {
  it("strip the building before the discipline check", () => {
    expect(normalizeSheetId("AMS-E202")).toEqual({
      building: "AMS",
      sheet: "E202",
      series: "E",
    });
    expect(normalizeSheetId("CRES E201").series).toBe("E");
    expect(normalizeSheetId("CRES-A101").series).toBe("A");
    expect(normalizeSheetId("FA-101")).toMatchObject({
      building: null,
      series: "FA",
    });
    expect(seriesOf("AMS-M301")).toBe("M");
    expect(sheetInScope("AMS-E202", ["electrical"])).toBe(true);
    expect(sheetInScope("AMS-A101", ["electrical"])).toBe(false);
    expect(sheetInScope(null, ["electrical"])).toBeNull();
  });

  it("a building-prefixed E plan is read as electrical, a prefixed A sheet is not", () => {
    const base = { kind: "other" as const, hasText: true };
    const e = triageDevicePage({
      page: {
        ...base,
        sheet: "AMS-E202",
        title: "FIRST FLOOR POWER PLAN",
        textItems: [item("PANEL LP-1", 0.4, 0.4)],
      },
      selected: ["electrical"],
      named: [],
    });
    expect(e.disposition).toBe("include");
    const a = triageDevicePage({
      page: {
        ...base,
        sheet: "AMS-A101",
        title: "FLOOR PLAN",
        textItems: [item("CORRIDOR", 0.4, 0.4)],
      },
      selected: ["electrical"],
      named: [],
    });
    expect(a.disposition).toBe("exclude");
  });
});

describe("weak keyword routing vs genuine coordination", () => {
  const run = (sheet: string, title: string, items: CompactItem[]) =>
    triageDevicePage({
      page: {
        sheet,
        title,
        kind: "other",
        hasText: true,
        textItems: items,
        excludedRegions: [titleBlock],
      },
      selected: ["electrical"],
      // What the caller derives from the page text (systemsOnPage).
      named: items.some((i) => /RECEPTACLE|PANELBOARD/.test(i[0]))
        ? ["electrical"]
        : [],
    });

  it("a device word only inside GENERAL NOTES is review, not a full-sheet AI read", () => {
    const t = run("M201", "SECOND FLOOR HVAC PLAN", [
      item("GENERAL NOTES:", 0.05, 0.05),
      item("COORDINATE ALL RECEPTACLES AND", 0.05, 0.058),
      item("ELECTRICAL DEVICES WITH EC.", 0.05, 0.066),
      item("AHU-1", 0.5, 0.5),
    ]);
    expect(t.disposition).toBe("review");
    expect(t.reason).toMatch(/notes\/legends/);
    expect(t.systems).toEqual([]);
  });

  it("a numbered note paragraph is not symbol evidence", () => {
    const t = run("P101", "PLUMBING PLAN", [
      item("3. PROVIDE GFCI RECEPTACLE PER EC", 0.5, 0.5),
    ]);
    expect(t.disposition).toBe("review");
  });

  it("a bare 'ceiling plan' title on an architectural sheet is review", () => {
    const t = run("A201", "REFLECTED CEILING PLAN", [item("ACT-1", 0.5, 0.5)]);
    expect(t.disposition).toBe("review");
  });

  it("a device callout drawn in the plan area is a coordination connection (read)", () => {
    const t = run("M301", "ROOF PLAN - MECHANICAL", [
      item("RTU-1", 0.5, 0.5),
      item("DISCONNECT", 0.52, 0.5),
    ]);
    expect(t.disposition).toBe("include");
    expect(t.reason).toMatch(
      /Coordination evidence in the plan area: "DISCONNECT"/,
    );
    expect(t.systems).toEqual(["electrical"]);
  });

  it("a selected-system title on another discipline is read", () => {
    const t = run("A501", "ELECTRICAL COORDINATION PLAN", [
      item("X", 0.5, 0.5),
    ]);
    expect(t.disposition).toBe("include");
  });

  it("E-series sheets keep their existing triage", () => {
    const t = run("E101", "POWER PLAN", [item("RECEPTACLE NOTES", 0.6, 0.1)]);
    expect(t.disposition).toBe("include");
  });
});

describe("unidentified scans: bounded identification or explicit review", () => {
  it("neighbours outside the selected systems → review with the OCR status", () => {
    const d = scanIndexDecision({
      ocr: { status: "unavailable" },
      neighbors: [
        { sheet: "CRES-A101", page: 3 },
        { sheet: "M201", page: 5 },
      ],
      selected: ["electrical", "lighting"],
      queued: 0,
    });
    expect(d.decision).toBe("review");
    expect(d.reason).toMatch(/OCR unavailable/);
    expect(d.reason).toMatch(/hint only/);
  });

  it("a building-prefixed electrical neighbour is a hint for one AI index read", () => {
    const d = scanIndexDecision({
      ocr: { status: "failed", error: "pdftoppm crashed" },
      neighbors: [{ sheet: "AMS-E202", page: 210 }],
      selected: ["electrical"],
      queued: 0,
    });
    expect(d.decision).toBe("ai_index");
    expect(d.reason).toMatch(/OCR failed \(pdftoppm crashed\)/);
  });

  it("missing OCR never becomes a full-document sweep: bounded, then review", () => {
    const cap = 3;
    let queued = 0;
    const out = Array.from({ length: 10 }, () => {
      const d = scanIndexDecision({
        ocr: { status: "unavailable" },
        neighbors: [],
        selected: ["electrical"],
        queued,
        cap,
      });
      if (d.decision === "ai_index") queued++;
      return d.decision;
    });
    expect(out.filter((x) => x === "ai_index")).toHaveLength(cap);
    expect(out.filter((x) => x === "review")).toHaveLength(7);
  });
});

describe("reading manifest", () => {
  it("counts decisions per reader and lists AI and review work first", () => {
    const m = summarizeManifest([
      {
        fileSha: "s",
        page: 9,
        sheet: "E1",
        reader: "devices",
        systems: [],
        decision: "skip",
        reason: "x",
      },
      {
        fileSha: "s",
        page: 2,
        sheet: "E2",
        reader: "fixtures",
        systems: [],
        decision: "native",
        reason: "x",
      },
      {
        fileSha: "s",
        page: 3,
        sheet: "E3",
        reader: "devices",
        systems: [],
        decision: "ai",
        reason: "x",
      },
      {
        fileSha: "s",
        page: 4,
        sheet: "A4",
        reader: "devices",
        systems: [],
        decision: "review",
        reason: "x",
      },
    ]);
    expect(m.byDecision).toEqual({
      ai: 1,
      native: 1,
      cached: 0,
      review: 1,
      skip: 1,
    });
    expect(m.byReader.devices).toEqual({ skip: 1, ai: 1, review: 1 });
    expect(m.tasks.map((t) => t.decision)).toEqual([
      "ai",
      "review",
      "native",
      "skip",
    ]);
  });
});
