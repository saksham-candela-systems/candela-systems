import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { gridsFromSheetJs, importTemplate } from "../templateImport";

/** A small workbook in the reference layout, with real formulas. */
function workbook() {
  const wb = XLSX.utils.book_new();
  const elec: (string | number | null)[][] = [
    ["ESTIMATE"],
    [],
    [
      "SR",
      "DWG",
      "DETAILS",
      "CSI NO",
      "DESCRIPTION",
      "QTY.",
      "Calc.",
      "UNIT",
      "$/UNIT MAT.",
      "$/TOTAL MAT.",
      "UNIT LAB.",
      "TOTAL LAB.",
    ],
    [
      1,
      "E.201",
      "",
      "26 27 26",
      "DUPLEX RECEPTACLE 20A",
      40,
      "",
      "EA",
      12.5,
      null,
      0.6,
      null,
    ],
    [
      2,
      "AX100-AX102",
      "",
      "26 05 19",
      "#12 THHN CU",
      1500,
      "",
      "LF",
      0.42,
      null,
      0.01,
      null,
    ],
    [3, "", "", "26 24 00", "GEAR QUOTE", 1, "", "LS", 0, null, 0, null],
    ["", "", "", "", "LIGHTING FIXTURES", null, "", "", null, null, null, null],
    [],
    ["", "", "", "", "MATERIAL TOTAL", null, "", "", null, 0, null, null],
    ["", "", "", "", "LABOR TOTAL", null, "", "", null, 0, null, null],
    ["", "", "", "", "OVERHEAD ON LABOR", null, "", "", null, 0, null, null],
    ["", "", "", "", "PROFIT", null, "", "", null, 0, null, null],
    ["", "", "", "", "Labour rate $/hr", 95, "", "", null, null, null, null],
  ];
  const ws = XLSX.utils.aoa_to_sheet(elec);
  ws.J4 = { t: "n", f: "F4*I4", v: 500 };
  ws.J9 = { t: "n", f: "SUM(J4:J6)", v: 1130 };
  ws.J10 = { t: "n", f: "SUM(L4:L6)*95", v: 0 };
  // Label says labour, formula applies to the MATERIAL total → flagged.
  ws.J11 = { t: "n", f: "J9*0.1", v: 113 };
  ws.J12 = { t: "n", f: "(J9+J10)*0.08", v: 0 };
  XLSX.utils.book_append_sheet(wb, ws, "Electrical");
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ["SR", "DWG", "DESCRIPTION", "QTY.", "UNIT", "$/UNIT MAT.", "UNIT LAB."],
      [1, "FA.101", "SMOKE DETECTOR", 22, "EA", 45, 0.75],
      [2, "", "FIRE ALARM QUOTE", 1, "LS", 0, 0],
    ]),
    "FA",
  );
  return wb;
}

function parse(bytes: ArrayBuffer | Uint8Array) {
  const wb = XLSX.read(bytes, { type: "array", cellFormula: true });
  return importTemplate(
    gridsFromSheetJs(
      wb as never,
      XLSX.utils.decode_range,
      XLSX.utils.encode_cell,
    ),
  );
}

describe("template import", () => {
  for (const bookType of ["xlsx", "ods"] as const) {
    it(`reads ${bookType} structurally: mapping, rates, placeholders, refs`, () => {
      const out = parse(XLSX.write(workbook(), { type: "array", bookType }));
      const elec = out.sheets.find((s) => s.name === "Electrical");
      expect(elec?.tab).toBe("electrical");
      expect(elec?.headerRow).toBe(3);
      expect(elec?.mapping.description).toBe(4);
      expect(elec?.mapping.materialRate).toBe(8);
      expect(elec?.mapping.laborHours).toBe(10);

      const dup = out.rates.find((r) => r.description.startsWith("DUPLEX"));
      expect(dup).toMatchObject({
        unit: "EA",
        materialRate: 12.5,
        laborHours: 0.6,
        referenceQty: 40,
        isPlaceholder: false,
      });
      expect(
        out.rates.find((r) => r.description === "GEAR QUOTE")?.isPlaceholder,
      ).toBe(true);
      expect(
        out.rates.find((r) => r.description === "FIRE ALARM QUOTE")?.tab,
      ).toBe("fire_alarm");
      // Heading lines are not rates.
      expect(out.rates.some((r) => r.description === "LIGHTING FIXTURES")).toBe(
        false,
      );
      expect(out.drawingRefs).toEqual(
        expect.arrayContaining(["E201", "AX100"]),
      );
      expect(out.laborRate?.value).toBe(95);
    });
  }

  it("works out markup bases from the formula and flags label/formula conflicts", () => {
    const out = parse(
      XLSX.write(workbook(), { type: "array", bookType: "xlsx" }),
    );
    const oh = out.markups.find((m) => m.label.startsWith("OVERHEAD"));
    expect(oh?.pct).toBeCloseTo(0.1);
    expect(oh?.basis).toBe("material");
    expect(oh?.warning).toMatch(/Label suggests labor cost/);
    const profit = out.markups.find((m) => m.label.startsWith("PROFIT"));
    expect(profit?.pct).toBeCloseTo(0.08);
    expect(profit?.warning).toMatch(/several bases|confirm/);
  });
});
