import { describe, expect, it } from "vitest";
import {
  type Cell,
  sanitizeSheetName,
  uniqueSheetNames,
  writeXlsx,
} from "../../xlsxWriter";
import {
  buildEstimateSheets,
  type EstimateLine,
  type EstimateSettings,
  writeEstimateWorkbook,
} from "../workbook";
import { zipParts } from "./zipParts";

const v = (value: number | null, source = "test input") => ({ value, source });
const settings = (over: Partial<EstimateSettings> = {}): EstimateSettings => ({
  projectName: "Test & Co",
  addenda: "none",
  date: "2026-12-15",
  scopeLabel: "ELECTRICAL + LV + FA",
  laborRate: v(162),
  prevailingWage: v(null),
  materialTax: v(0),
  laborTax: v(0),
  overhead: v(0.2),
  profit: v(0.2),
  profitBase: "direct",
  bond: v(0.0365),
  allowance: v(0),
  mobilization: v(0),
  subcontracts: v(0),
  bidSecurity: v(0),
  supervisionPct: v(0),
  manLoad: v(5),
  buildings: [
    {
      code: "AMS",
      tab: "Electrical - AMS",
      materialTab: "Material List - AMS",
      name: "AMS",
      address: "a",
      area: v(0),
    },
    {
      code: "CRES",
      tab: "Electrical - Cres",
      materialTab: "Material List - Cres",
      name: "Cres",
      address: "b",
      area: v(null),
    },
  ],
  alternates: [],
  ...over,
});
const line = (o: Partial<EstimateLine> = {}): EstimateLine => ({
  building: "AMS",
  scope: "BASE",
  section: "CONDUITS",
  dwg: "AMS-E311",
  detail: "",
  csi: "260533",
  description: '4"C EMT',
  qty: 495.99,
  unit: "FT",
  waste: 0.05,
  materialRate: 19.99,
  hoursPerUnit: 0.2,
  responsibility: "included",
  status: "priced",
  source: "test",
  ...o,
});

const findLabel = (rows: Cell[][], re: RegExp) => {
  const i = rows.findIndex((r) => r[1]?.t === "s" && re.test(r[1].v));
  return i;
};

describe("estimate workbook polish", () => {
  it("detail header row 7 is A..R in the house order", () => {
    const sh = buildEstimateSheets([line()], settings());
    const det = sh.find((s) => s.name === "Electrical - AMS");
    const hdr = det?.rows[6].map((c) => (c?.t === "s" ? c.v : null));
    expect(hdr).toEqual([
      "SR. NO.", // A item
      "DWG. NO.", // B drawing
      "DETAIL NO.", // C detail/reference
      "CSI NO.", // D CSI
      "DESCRIPTION", // E
      "QUANTITY", // F
      "UNIT", // G
      "WASTAGE", // H waste %
      "QTY WITH WASTAGE", // I adjusted qty
      "UNIT MATERIAL COST", // J
      "MATERIAL COST", // K extended material
      "MANHOUR RATE", // L hourly wage
      "UNIT MANHOURS", // M
      "TOTAL MANHOURS", // N
      "MANHOURS COST", // O extended labor
      "UNIT COST", // P unit combined
      "TOTAL COST", // Q extended combined
      "STATUS / SOURCE", // R
    ]);
    expect(sh.map((s) => s.name).slice(0, 5)).toEqual([
      "Bid Recap & Summary",
      "Electrical - AMS",
      "Electrical - Cres",
      "Material List - AMS",
      "Material List - Cres",
    ]);
    expect(det?.freezeRow).toBe(8);
    expect(det?.printTitleRow).toBe(7);
  });

  it("AMS 4in EMT line computes exactly", () => {
    const { sheets } = writeEstimateWorkbook([line()], settings());
    const det = sheets.find((s) => s.name === "Electrical - AMS");
    const r = det?.rows.find(
      (row) => row[4]?.t === "s" && row[4].v === '4"C EMT',
    );
    const c = (i: number) => (r?.[i]?.t === "f" ? r[i].cached : null);
    expect(c(8)).toBeCloseTo(520.7895, 9);
    expect(c(10)).toBeCloseTo(10410.582105, 6);
    expect(c(13)).toBeCloseTo(104.1579, 9);
    expect(c(14)).toBeCloseTo(16873.5798, 6);
    expect(c(16)).toBeCloseTo(27284.161905, 6);
  });

  it("a 7-hour workday stays 7 hours; not stated stays blank (never 8)", () => {
    const seven = writeEstimateWorkbook(
      [line()],
      settings({ workdayHours: v(7) }),
    ).sheets[0];
    const i = findLabel(seven.rows, /^Man-days/);
    expect(seven.rows[i][1]).toMatchObject({ v: "Man-days (7 h workday)" });
    const md = seven.rows[i][3];
    expect(md?.t === "f" && md.cached).toBeCloseTo(104.1579 / 7, 9);
    const dur = seven.rows[i + 1][3];
    expect(dur?.t === "f" && dur.cached).toBeCloseTo(104.1579 / 7 / 5, 9);

    const none = writeEstimateWorkbook([line()], settings()).sheets[0];
    const j = findLabel(none.rows, /^Man-days/);
    const mdn = none.rows[j][3];
    expect(mdn?.t === "f" ? mdn.cached : "x").toBe("");
    expect(JSON.stringify(none.rows)).not.toMatch(/\/8\b|\(8 h\)/);
  });

  it("zero area / zero man load never divide by zero", () => {
    const { sheets } = writeEstimateWorkbook(
      [line()],
      settings({ manLoad: v(0), workdayHours: v(7) }),
    );
    const bad = sheets
      .flatMap((s) => s.rows.flat())
      .filter(
        (c) =>
          c?.t === "f" &&
          typeof c.cached === "string" &&
          c.cached.startsWith("#"),
      );
    expect(bad).toEqual([]);
  });

  it("unknown inputs blank, confirmed zeros zero", () => {
    const { sheets } = writeEstimateWorkbook(
      [line({ qty: null }), line({ description: "zero", qty: 0 })],
      settings(),
    );
    const det = sheets[1];
    const unk = det.rows.find((r) => r[4]?.t === "s" && r[4].v === '4"C EMT');
    const zero = det.rows.find((r) => r[4]?.t === "s" && r[4].v === "zero");
    expect(unk?.[5]?.t).toBe("b");
    const k = unk?.[10];
    expect(k?.t === "f" ? k.cached : 1).toBe("");
    expect(zero?.[5]).toMatchObject({ t: "n", v: 0 });
    const kz = zero?.[10];
    expect(kz?.t === "f" ? kz.cached : 1).toBe(0);
  });

  it("package: widths, row heights, print titles, landscape fit, header/footer, formats", () => {
    const long = "x".repeat(300);
    const { bytes } = writeEstimateWorkbook(
      [line({ description: long })],
      settings(),
    );
    const p = zipParts(bytes);
    const det = p["xl/worksheets/sheet2.xml"];
    expect(det).toContain('customWidth="1"');
    expect(det).toMatch(/ht="\d+(\.\d+)?" customHeight="1"/);
    expect(det).toContain('state="frozen"');
    expect(det).toContain(
      'orientation="landscape" fitToWidth="1" fitToHeight="0"',
    );
    expect(det).toContain("<pageMargins");
    expect(det).toContain(
      "<oddFooter>&amp;L&amp;A&amp;RPage &amp;P of &amp;N</oddFooter>",
    );
    expect(det).toContain("Test &amp;&amp; Co");
    expect(p["xl/workbook.xml"]).toContain(
      '<definedName name="_xlnm.Print_Titles" localSheetId="1">\'Electrical - AMS\'!$7:$7</definedName>',
    );
    expect(p["xl/styles.xml"]).toContain('formatCode="&quot;$&quot;#,##0.00"');
    expect(p["xl/styles.xml"]).toContain('formatCode="0.00%"');
    expect(p["xl/styles.xml"]).toContain("&quot; h&quot;");
    expect(det).not.toMatch(/<f><\/f>/);
  });

  it("formula-like source text is a literal inline string", () => {
    const { bytes } = writeEstimateWorkbook(
      [line({ description: "=HYPERLINK(1)", source: "@x" })],
      settings(),
    );
    const det = zipParts(bytes)["xl/worksheets/sheet2.xml"];
    expect(det).toContain('t="inlineStr"');
    expect(det).not.toContain("<f>HYPERLINK");
  });
});

describe("sheet names", () => {
  it("are unique, ≤31 chars and legal for similar long names", () => {
    const names = uniqueSheetNames([
      "Electrical - Ardsley Middle School Building A",
      "Electrical - Ardsley Middle School Building B",
      "electrical - ardsley middle school building a",
      "Bad/Name:[x]*?",
      "",
    ]);
    expect(names.every((n) => n.length <= 31)).toBe(true);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    expect(names[3]).not.toMatch(/[\\/?*[\]:]/);
    expect(names[4]).toBe("Sheet");
    expect(sanitizeSheetName("'quoted'", new Set())).toBe("quoted");
  });

  it("long building tabs are renamed before formulas reference them", () => {
    const st = settings({
      buildings: [
        {
          code: "A",
          tab: "Electrical - Ardsley Middle School Building A",
          materialTab: "Material List - Ardsley Middle School Building A",
          name: "A",
          address: "",
          area: v(1),
        },
        {
          code: "B",
          tab: "Electrical - Ardsley Middle School Building B",
          materialTab: "Material List - Ardsley Middle School Building B",
          name: "B",
          address: "",
          area: v(1),
        },
      ],
    });
    const { sheets } = writeEstimateWorkbook(
      [line({ building: "A" }), line({ building: "B" })],
      st,
    );
    expect(sheets.every((s) => s.name.length <= 31)).toBe(true);
    expect(new Set(sheets.map((s) => s.name)).size).toBe(sheets.length);
  });

  it("rejects empty formulas", () => {
    expect(() =>
      writeXlsx([{ name: "S", rows: [[{ t: "f", f: " " }]] }]),
    ).toThrow(/Empty formula/);
  });
});
