import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type EstimateLine,
  type EstimateSettings,
  writeEstimateWorkbook,
} from "../../takeoff/est/workbook";
import { type Cell, writeXlsx } from "../../takeoff/xlsxWriter";
import { compareReference } from "../compare";
import { detectHeader, parseReferenceWorkbook, roleOf } from "../parse";
import { readXlsx } from "../xlsxRead";

const v = (value: number | null, source = "t") => ({ value, source });
const settings = (over: Partial<EstimateSettings> = {}): EstimateSettings => ({
  projectName: "Synthetic",
  addenda: "none",
  date: "2026-12-15",
  scopeLabel: "ELECTRICAL",
  laborRate: v(162),
  prevailingWage: v(null),
  materialTax: v(0),
  laborTax: v(0),
  overhead: v(0),
  profit: v(0),
  profitBase: "direct",
  bond: v(0),
  allowance: v(0),
  mobilization: v(0),
  subcontracts: v(0),
  bidSecurity: v(0),
  supervisionPct: v(0),
  manLoad: v(1),
  buildings: [
    {
      code: "AMS",
      tab: "Electrical - AMS",
      materialTab: "Material List - AMS",
      name: "AMS",
      address: "",
      area: v(1),
    },
    {
      code: "CRES",
      tab: "Electrical - Cres",
      materialTab: "Material List - Cres",
      name: "Cres",
      address: "",
      area: v(1),
    },
  ],
  alternates: [{ id: "EC-1", label: "ALTERNATE EC-1", semantics: "add" }],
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

const s = (x: string): Cell => ({ t: "s", v: x });
const n = (x: number): Cell => ({ t: "n", v: x });

/** Row-22 trade workbook built with the writer (header on row 22). */
function tradeFixture(): Uint8Array {
  const pad = (k: number) => Array.from({ length: k }, () => [] as Cell[]);
  const rows: Cell[][] = [
    [s("TRADE ESTIMATE")],
    ...pad(20),
    [
      s("ITEM"),
      s("DRAWING"),
      s("DESCRIPTION"),
      s("QTY"),
      s("UNIT"),
      s("PREVAILING WAGE RATE ($/h)"),
      s("UNIT MANHOURS (h/unit)"),
      s("TOTAL MANHOURS"),
      s("EXTENDED LABOR"),
    ],
    [null, null, s("THEATRICAL LIGHTING")],
    [
      n(1),
      s("TL-1"),
      s("Dimmer rack"),
      n(4),
      s("EA"),
      n(162),
      n(0.5),
      { t: "f", f: "D24*G24", cached: 2 },
      { t: "f", f: "H24*F24", cached: 324 },
    ],
    // extended-only: TOTAL MANHOURS 2 is not multiplied by qty 4 again
    [
      n(2),
      s("TL-2"),
      s("=SUM(A1:A9) literal"),
      n(4),
      s("EA"),
      n(162),
      null,
      n(2),
      n(324),
    ],
  ];
  const minutes: Cell[][] = [
    [
      s("ITEM"),
      s("DESCRIPTION"),
      s("QTY"),
      s("UNIT"),
      s("WAGE $/H"),
      s("UNIT MANHOURS (minutes)"),
    ],
    [n(1), s("Truss hoist"), n(4), s("EA"), n(162), n(30)],
  ];
  const ambiguous: Cell[][] = [
    [s("DESCRIPTION"), s("QTY"), s("QUANTITY"), s("UNIT")],
    [s("Rigging point"), n(1), n(2), s("EA")],
  ];
  return writeXlsx([
    { name: "Summary", rows: [[s("SUMMARY")]] },
    { name: "Theatrical Lighting", rows },
    { name: "Rigging", rows: minutes },
    { name: "AV", rows: ambiguous },
  ]);
}

describe("header roles", () => {
  it("maps by text, with $/h vs h/unit vs extended h kept apart", () => {
    expect(roleOf("PREVAILING WAGE RATE")).toBe("wage");
    expect(roleOf("MANHOUR RATE")).toBe("wage");
    expect(roleOf("UNIT MANHOURS")).toBe("unit_hours");
    expect(roleOf("TOTAL MANHOURS")).toBe("total_hours");
    expect(roleOf("MANHOURS COST")).toBe("ext_labor");
    expect(roleOf("QTY WITH WASTAGE")).toBe("adj_qty");
    expect(roleOf("UNIT MATERIAL COST")).toBe("unit_material");
    expect(roleOf("MATERIAL COST")).toBe("ext_material");
    expect(roleOf("UNIT COST")).toBe("unit_combined");
    expect(roleOf("TOTAL COST")).toBe("ext_combined");
    expect(roleOf("DWG. NO.")).toBe("drawing");
  });
});

describe("row-7 building workbook (synthetic, written then reparsed)", () => {
  const bytes = writeEstimateWorkbook(
    [
      line(),
      line({
        description: "Duplex receptacle",
        unit: "EA",
        qty: 10,
        waste: 0,
        materialRate: 5,
        hoursPerUnit: 0.3,
        section: "WIRING DEVICES",
      }),
      line({
        building: "CRES",
        description: "Exit sign",
        unit: "EA",
        qty: 3,
        waste: 0,
        materialRate: 80,
        hoursPerUnit: 1,
        section: "LIGHTING FIXTURES",
      }),
      line({
        building: "CRES",
        scope: "EC-1",
        description: "Alt fixture",
        unit: "EA",
        qty: 2,
        waste: 0,
        materialRate: 1,
        hoursPerUnit: 1,
      }),
    ],
    settings(),
  ).bytes;
  const sha = createHash("sha256").update(bytes).digest("hex");
  const ref = parseReferenceWorkbook(bytes, sha);

  it("detects row 7, classifies tabs and keeps coordinates/formulas/cached values", () => {
    const ams = ref.sheets.find((x) => x.name === "Electrical - AMS");
    expect(ams?.layout).toBe("building_row7");
    expect(ams?.header?.row).toBe(7);
    expect(ref.sheets.find((x) => x.name === "Bid Recap & Summary")?.kind).toBe(
      "summary",
    );
    expect(ref.sheets.find((x) => x.name === "Material List - AMS")?.kind).toBe(
      "material_list",
    );
    expect(ref.sha256).toBe(sha);
    const emt = ref.lines.find(
      (l) => l.kind === "detail" && l.description === '4"C EMT',
    );
    expect(emt?.building).toBe("AMS");
    expect(emt?.section).toBe("CONDUITS");
    expect(emt?.cells.ext_material?.ref).toMatch(/^Electrical - AMS!K\d+$/);
    expect(emt?.cells.ext_material?.f).toMatch(/I\d+\*J\d+/);
    expect(emt?.computed.adjQty).toBe(520.7895);
    expect(emt?.computed.material).toBe(10410.582105);
    expect(emt?.computed.hours).toBe(104.1579);
    expect(emt?.computed.labor).toBe(16873.5798);
    expect(emt?.computed.direct).toBe(27284.161905);
    expect(emt?.stated.direct).toBeCloseTo(27284.161905, 6);
    expect(emt?.checks).toEqual([]);
    const alt = ref.lines.find((l) => l.description === "Alt fixture");
    expect(alt?.scope).toBe("EC-1");
  });

  it("compares against an estimate with denominators, no single percent", () => {
    const est = [
      line({ qty: 500 }),
      line({
        description: "Duplex receptacle",
        unit: "EA",
        qty: null,
        waste: 0,
        materialRate: 5,
        hoursPerUnit: 0.3,
        section: "WIRING DEVICES",
      }),
      line({
        building: "CRES",
        description: "Exit sign LED",
        unit: "EA",
        qty: 3,
        waste: 0,
        materialRate: 80,
        hoursPerUnit: 1,
      }),
      line({
        building: "CRES",
        scope: "EC-1",
        description: "Alt fixture",
        unit: "EA",
        qty: 2,
        waste: 0,
        materialRate: 1,
        hoursPerUnit: 1,
      }),
      line({ description: "Only in estimate", unit: "EA", qty: 1 }),
    ];
    const rep = compareReference(ref, est, { laborRate: v(150) });
    expect(rep.counts.referenceDetailLines).toBe(4);
    expect(rep.counts.matched).toBe(3);
    expect(rep.counts.needsReview).toBe(1);
    expect(rep.needsReview[0].candidates[0].description).toBe("Exit sign LED");
    expect(rep.counts.estimateOnly).toBe(2);
    expect(rep.counts.materialListRowsIgnored).toBeGreaterThan(0);
    expect(Object.keys(rep).concat(Object.keys(rep.counts)).join()).not.toMatch(
      /accuracy|percent|score/i,
    );
    const emt = rep.matched.find((m) => m.reference.description === '4"C EMT');
    expect(emt?.diffs).toContainEqual({
      field: "qty",
      reference: 495.99,
      estimate: 500,
    });
    expect(emt?.diffs).toContainEqual({
      field: "wage",
      reference: 162,
      estimate: 150,
    });
    // reference never fills a missing PDF count
    expect(rep.qtyNotFilled).toHaveLength(1);
    expect(est[1].qty).toBeNull();
    expect(rep.policy.find((p) => p.item === "Hourly wage")).toBeTruthy();
    const cats = Object.fromEntries(rep.categories.map((c) => [c.section, c]));
    expect(cats.CONDUITS).toMatchObject({ matched: 1, of: 1 });
  });
});

describe("row-22 trade workbook and unit controls", () => {
  const ref = parseReferenceWorkbook(tradeFixture());

  it("detects row 22 and computes qty4 × 0.5 h × $162 → 2 h, $324", () => {
    const tl = ref.sheets.find((x) => x.name === "Theatrical Lighting");
    expect(tl?.header?.row).toBe(22);
    expect(tl?.layout).toBe("trade_row22");
    const a = ref.lines.find((l) => l.description === "Dimmer rack");
    expect(a?.trade).toBe("THEATRICAL LIGHTING");
    expect(a?.section).toBe("THEATRICAL LIGHTING");
    expect(a?.computed.hours).toBe(2);
    expect(a?.computed.labor).toBe(324);
    expect(a?.cells.total_hours).toMatchObject({ f: "D24*G24", v: 2 });
    expect(a?.checks).toEqual([]);
  });

  it("extended 2 h is not multiplied by qty 4", () => {
    const b = ref.lines.find((l) => l.description.startsWith("=SUM"));
    expect(b?.description).toBe("=SUM(A1:A9) literal");
    expect(b?.cells.description?.f).toBeUndefined();
    expect(b?.computed.hours).toBe(2);
    expect(b?.computed.labor).toBe(324);
  });

  it("30 minutes per unit = 0.5 h/unit → 2 h, $324", () => {
    const c = ref.lines.find((l) => l.description === "Truss hoist");
    expect(c?.unitHours).toBe(0.5);
    expect(c?.computed.hours).toBe(2);
    expect(c?.computed.labor).toBe(324);
  });

  it("ambiguous header mappings are returned for review", () => {
    expect(
      ref.review.some((r) => /AV: header "qty" matched by B1, C1/.test(r)),
    ).toBe(true);
    const raw = readXlsx(tradeFixture());
    expect(detectHeader(raw[3])?.ambiguous).toEqual([
      { role: "qty", columns: ["B1", "C1"] },
    ]);
  });
});
