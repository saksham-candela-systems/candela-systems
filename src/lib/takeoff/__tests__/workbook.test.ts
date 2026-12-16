import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  computeTakeoffEstimate,
  hoursToSheetMinutes,
  sheetMinutesToHours,
} from "../estimate";
import {
  buildTakeoffWorkbook,
  type ExportRow,
  type TakeoffExportData,
} from "../workbook";
import { evaluate, readBook } from "./miniExcel";

const row = (p: Partial<ExportRow> & { id: string }): ExportRow => ({
  tab: "electrical",
  dwg: "E.201",
  details: null,
  csi: "26 05 19",
  description: "Item",
  manufacturer: null,
  model: null,
  spec: null,
  qty: 1,
  calcText: null,
  unit: "EA",
  materialRate: 10,
  laborHours: 0.5,
  rateSource: "Template row 12",
  rateStatus: "matched",
  qtyBasis: "counted",
  reviewStatus: "accepted",
  reviewReasons: [],
  referenceQty: null,
  assumptions: null,
  ...p,
});

function data(p: Partial<TakeoffExportData> = {}): TakeoffExportData {
  return {
    projectName: "Test Project",
    customer: "Acme",
    runId: 7,
    runRevision: 3,
    exportVersion: 2,
    generatedAt: "2026-11-30 10:00",
    parserVersion: "takeoff-1",
    laborRate: 95,
    processingComplete: true,
    rateSourceLabel: "Template.ods",
    adjustments: [
      {
        id: "oh",
        label: "Overhead",
        pct: 0.1,
        basis: "direct",
        source: "Template",
      },
      {
        id: "pf",
        label: "Profit",
        pct: 0.08,
        basis: "running_subtotal",
        source: "Template",
      },
      {
        id: "ins",
        label: "Insurance",
        pct: 0.02,
        basis: "labor_cost",
        source: "Template",
      },
      {
        id: "bond",
        label: "Bond",
        pct: null,
        basis: "running_subtotal",
        source: "Template",
      },
      {
        id: "pm",
        label: "PM fee",
        pct: 0.03,
        basis: "unknown",
        source: "Template",
      },
    ],
    rows: [
      row({
        id: "r1",
        qty: 12.5,
        unit: "LF",
        materialRate: 2.35,
        laborHours: 0.04,
        description: "#12 THHN",
      }),
      row({
        id: "r2",
        qty: 7,
        materialRate: 48,
        laborHours: 0.75,
        description: "Smoke detector",
        tab: "fire_alarm",
      }),
      row({
        id: "r3",
        qty: null,
        materialRate: 30,
        laborHours: 1,
        description: "Unknown count",
        qtyBasis: "unknown",
      }),
      row({
        id: "r4",
        qty: 3,
        materialRate: null,
        laborHours: 0.5,
        description: "No rate",
        rateStatus: "unmatched",
      }),
      row({
        id: "r5",
        qty: 1,
        unit: "LS",
        materialRate: null,
        laborHours: null,
        description: "GEAR QUOTE",
        rateStatus: "placeholder",
      }),
      row({
        id: "r6",
        qty: 0,
        materialRate: 5,
        laborHours: 0.1,
        description: "Real zero",
      }),
      row({
        id: "r7",
        qty: 4,
        materialRate: 99,
        laborHours: 9,
        description: "Rejected",
        reviewStatus: "rejected",
      }),
      row({
        id: "r8",
        qty: 2,
        materialRate: 150,
        laborHours: 2,
        description: 'Data outlet =HYPERLINK("http://x")',
        tab: "communications",
      }),
    ],
    evidence: [
      {
        rowId: "r2",
        tab: "fire_alarm",
        sheetLabel: "FA.201",
        pageNumber: 9,
        filename: "set.pdf",
        region: "Corridor",
        tag: "SD",
        qty: 7,
        unit: "EA",
        basis: "counted",
        locator: null,
        excludedReason: null,
        note: null,
      },
    ],
    sheets: [],
    symbols: [],
    issues: [
      {
        severity: "review",
        kind: "missing_drawing",
        message: "AX100 not supplied",
        sheetLabel: null,
        rowId: null,
      },
    ],
    ...p,
  };
}

function summaryValue(
  book: ReturnType<typeof readBook>["book"],
  label: string,
) {
  const cells = book.get("Summary");
  if (!cells) throw new Error("no summary");
  for (const [ref, c] of cells) {
    if (ref.startsWith("A") && c.v === label)
      return evaluate(book, "Summary", `B${ref.slice(1)}`);
  }
  throw new Error(`label ${label} not found`);
}

describe("takeoff workbook", () => {
  it("is a real xlsx with the required sheets that SheetJS can open", () => {
    const bytes = buildTakeoffWorkbook(data());
    expect(bytes[0]).toBe(0x50); // "PK" zip, not CSV
    const wb = XLSX.read(bytes, { type: "array" });
    expect(wb.SheetNames).toEqual([
      "Summary",
      "Electrical",
      "FA",
      "Communications",
      "Takeoff Evidence",
      "Assumptions and Review Items",
      "Sheet Inventory",
    ]);
  });

  it("workbook formulas, evaluated independently, agree with the app's totals", () => {
    const d = data();
    const { book } = readBook(buildTakeoffWorkbook(d));
    const app = computeTakeoffEstimate(
      d.rows as never,
      d.laborRate,
      d.adjustments,
    );
    const close = (a: unknown, b: number | null) => {
      if (b === null) expect(a).toBe("");
      else expect(Number(a)).toBeCloseTo(b, 9);
    };
    close(summaryValue(book, "Priced material"), app.material);
    close(summaryValue(book, "Priced labour hours"), app.laborHours);
    close(
      summaryValue(book, "Labour cost = Σ scope hours × scope rate"),
      app.laborCost,
    );
    close(summaryValue(book, "Direct cost = material + labour"), app.direct);
    for (const a of app.adjustments) {
      const v = summaryValue(
        book,
        d.adjustments.find((x) => x.id === a.id)?.label ?? "",
      );
      // An unknown basis is shown as visible text, an unknown rate as blank — never 0.
      if (a.basis === "unknown") expect(v).toBe("NOT APPLIED — basis unknown");
      else close(v, a.amount);
    }
    close(
      summaryValue(
        book,
        "PRICED TOTAL — NOT A COMPLETE PROJECT TOTAL (see Review Items)",
      ),
      app.pricedTotal,
    );
    expect(app.complete).toBe(false);
  });

  it("keeps unknown quantities and rates visible and never turns them into 0", () => {
    const { book } = readBook(buildTakeoffWorkbook(data()));
    const e = book.get("Electrical");
    // r3 (unknown qty) is the 2nd electrical row → row 6
    expect(e?.get("F6")?.v).toBe("UNKNOWN");
    expect(evaluate(book, "Electrical", "J6")).toBe("");
    expect(e?.get("I7")?.v).toBe("NO RATE");
    expect(evaluate(book, "Electrical", "J7")).toBe("");
    expect(e?.get("I8")?.v).toBe("QUOTE PENDING");
    // A real zero stays a priced zero.
    expect(evaluate(book, "Electrical", "J9")).toBe(0);
  });

  it("keeps decimal measured quantities exactly", () => {
    const { book } = readBook(buildTakeoffWorkbook(data()));
    expect(book.get("Electrical")?.get("F5")?.v).toBe(12.5);
    expect(Number(evaluate(book, "Electrical", "J5"))).toBeCloseTo(29.375, 10);
  });

  it("excludes rejected rows from the estimate tabs", () => {
    const { book } = readBook(buildTakeoffWorkbook(data()));
    const texts = [...(book.get("Electrical")?.values() ?? [])].map((c) => c.v);
    expect(
      texts.some((t) => typeof t === "string" && t.includes("Rejected")),
    ).toBe(false);
  });

  it("writes untrusted text as inert inline strings, never formulas", () => {
    const { files } = readBook(buildTakeoffWorkbook(data()));
    const comms = files["xl/worksheets/sheet4.xml"];
    expect(comms).toContain("Data outlet =HYPERLINK");
    expect(comms).not.toMatch(/<f>[^<]*HYPERLINK/);
    expect(
      Object.keys(files).some(
        (k) => k.includes("externalLink") || k.includes("vba"),
      ),
    ).toBe(false);
  });

  it("freezes headers, sets filters and print titles", () => {
    const { files } = readBook(buildTakeoffWorkbook(data()));
    expect(files["xl/worksheets/sheet2.xml"]).toContain('state="frozen"');
    expect(files["xl/worksheets/sheet2.xml"]).toContain("<autoFilter");
    expect(files["xl/workbook.xml"]).toContain("_xlnm.Print_Titles");
  });

  it("uses each discipline's hourly rate, and Excel totals reconcile to the app", () => {
    const rates = { electrical: 81, fire_alarm: 77.67, communications: 77.67 };
    const d = data({ laborRate: rates });
    const { book } = readBook(buildTakeoffWorkbook(d));
    const app = computeTakeoffEstimate(d.rows as never, rates, d.adjustments);
    const expected = app.tabs.reduce(
      (s, t) => s + t.pricedLaborHours * rates[t.tab],
      0,
    );
    expect(app.laborCost).toBeCloseTo(expected, 9);
    expect(
      Number(summaryValue(book, "Labour cost = Σ scope hours × scope rate")),
    ).toBeCloseTo(expected, 9);
    expect(
      Number(summaryValue(book, "Direct cost = material + labour")),
    ).toBeCloseTo(app.direct!, 9);
  });

  it("leaves labour cost unknown when a needed discipline rate is missing", () => {
    const d = data({
      laborRate: { electrical: 81, fire_alarm: null, communications: 77.67 },
    });
    const app = computeTakeoffEstimate(
      d.rows as never,
      d.laborRate,
      d.adjustments,
    );
    if (app.tabs.some((t) => t.tab === "fire_alarm")) {
      expect(app.laborCost).toBeNull();
      expect(app.incompleteReasons).toContain("Labour rate not set");
    }
  });

  it("labels a fully supported estimate as TOTAL", () => {
    const d = data({
      adjustments: [
        { id: "oh", label: "Overhead", pct: 0.1, basis: "direct", source: "x" },
      ],
      rows: [row({ id: "a", qty: 2 })],
    });
    const app = computeTakeoffEstimate(
      d.rows as never,
      d.laborRate,
      d.adjustments,
    );
    expect(app.complete).toBe(true);
    const { book } = readBook(buildTakeoffWorkbook(d));
    expect(Number(summaryValue(book, "TOTAL"))).toBeCloseTo(
      app.pricedTotal as number,
      9,
    );
  });
});

describe("labour hours vs minutes", () => {
  it("converts template hours to costing-sheet minutes and back exactly", () => {
    expect(hoursToSheetMinutes(0.75)).toBe(45);
    expect(hoursToSheetMinutes(1.25)).toBe(75);
    expect(sheetMinutesToHours(hoursToSheetMinutes(0.3333))).toBeCloseTo(
      0.3333,
      4,
    );
  });
  it("labour cost is hours × hourly rate (not minutes × rate)", () => {
    const t = computeTakeoffEstimate(
      [
        {
          id: "a",
          tab: "electrical",
          qty: 10,
          materialRate: 0,
          laborHours: 0.5,
          reviewStatus: "accepted",
          rateStatus: "matched",
        },
      ],
      80,
      [],
    );
    expect(t.laborHours).toBe(5);
    expect(t.laborCost).toBe(400);
  });
  it("an unknown labour rate leaves labour cost unknown", () => {
    const t = computeTakeoffEstimate(
      [
        {
          id: "a",
          tab: "electrical",
          qty: 10,
          materialRate: 1,
          laborHours: 0.5,
          reviewStatus: "accepted",
          rateStatus: "matched",
        },
      ],
      null,
      [],
    );
    expect(t.laborCost).toBeNull();
    expect(t.complete).toBe(false);
  });
});
