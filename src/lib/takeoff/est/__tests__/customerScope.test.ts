import { describe, expect, it } from "vitest";
import {
  buildCustomerScopeSheets,
  buildScopeGroups,
  scrubText,
  writeCustomerScopeWorkbook,
} from "../customerScope";
import type { EstimateLine, EstimateSettings } from "../workbook";
import { zipParts } from "./zipParts";

const st: Pick<EstimateSettings, "buildings" | "alternates" | "projectName"> = {
  projectName: "Ardsley UFSD — Electrical",
  buildings: [
    {
      code: "AMS",
      tab: "Electrical - AMS",
      materialTab: "Material List - AMS",
      name: "Ardsley Middle School",
      address: "700 Ashford Avenue",
      area: { value: 1, source: "t" },
    },
    {
      code: "CRES",
      tab: "Electrical - Cres",
      materialTab: "Material List - Cres",
      name: "Concord Road ES",
      address: "2 Concord Road",
      area: { value: null, source: "t" },
    },
  ],
  alternates: [{ id: "EC-1", label: "ALTERNATE EC-1", semantics: "add" }],
};

const line = (o: Partial<EstimateLine>): EstimateLine => ({
  id: "x",
  building: "AMS",
  scope: "BASE",
  section: "CONDUITS",
  dwg: "AMS-E311",
  detail: "internal detail note North Colonie",
  csi: "260533",
  description: '4"C EMT',
  qty: 495.99,
  unit: "FT",
  waste: 0.05,
  materialRate: 19.99,
  hoursPerUnit: 0.2,
  responsibility: "included",
  status: "priced at $588,750 budget",
  source: "Shaker historical wage 162 markup overhead profit contingency",
  rateRef: "lumen-historical-v1:conduit",
  manufacturer: "Quality Lighting",
  model: "Edward Simon quote",
  awaitingQuote: { package: "Aura / JCI / RKL", budgetPerUnit: 123.45 },
  ...o,
});

const LINES: EstimateLine[] = [
  line({}),
  line({
    id: "f",
    section: "LIGHTING FIXTURES",
    description: "Type A1 fixture — Quality Lighting quote $1,250.00",
    qty: 0,
    unit: "EA",
    responsibility: "quoted",
  }),
  line({
    id: "u",
    description: '=HYPERLINK("http://x")',
    qty: null,
    unit: "EA",
  }),
  line({ id: "p", description: "+SUM(A1)", building: "CRES", scope: "EC-1" }),
  line({ id: "m", description: "-48V DC supply", building: "CRES" }),
  line({ id: "at", description: "@cmd", building: "CRES" }),
  line({
    id: "g",
    description: "Contingency adjustment row",
    generated: { kind: "adjustment", rule: "contingency", profile: "p" },
  }),
  line({
    id: "al",
    section: "TEMPORARY POWER ALLOWANCES",
    description: "Temp power allowance $25,000",
  }),
  line({
    id: "bo",
    description: "Fire alarm panel",
    responsibility: "by_others",
    section: "FIRE ALARM SYSTEM",
  }),
];

describe("customer scope sheet (no prices)", () => {
  it("whitelists fields and groups by building / BASE-alternate / section", () => {
    const groups = buildScopeGroups(LINES, st);
    expect(groups.map((g) => `${g.building}|${g.scope}|${g.section}`)).toEqual([
      "AMS|BASE|CONDUITS",
      "AMS|BASE|LIGHTING FIXTURES",
      "AMS|BASE|FIRE ALARM SYSTEM",
      "CRES|BASE|CONDUITS",
      "CRES|EC-1|CONDUITS",
    ]);
    const rows = groups.flatMap((g) => g.rows);
    // generated adjustment and allowance rows are not customer scope
    expect(rows.some((r) => /Contingency|allowance/i.test(r.description))).toBe(
      false,
    );
    for (const r of rows)
      expect(Object.keys(r).sort()).toEqual(
        [
          "csi",
          "description",
          "drawing",
          "inclusion",
          "item",
          "quantity",
          "unit",
        ].sort(),
      );
    // unknown blank, confirmed zero stays zero
    expect(
      rows.find((r) => r.description.includes("HYPERLINK"))?.quantity,
    ).toBeNull();
    expect(
      rows.find((r) => r.description.startsWith("Type A1"))?.quantity,
    ).toBe(0);
  });

  it("scrubs amounts and supplier names out of text", () => {
    expect(
      scrubText("Type A1 — Quality Lighting quote $1,250.00", [
        "Quality Lighting",
      ]),
    ).toBe("Type A1 —");
    expect(scrubText("=1+1", [])).toBe(" =1+1");
  });

  it("leak test: every package part is free of prices, internal terms and formulas", () => {
    const bytes = writeCustomerScopeWorkbook(LINES, st);
    const parts = zipParts(bytes);
    const names = Object.keys(parts);
    expect(
      names.some((n) => /comments|vmlDrawing|threadedComments/i.test(n)),
    ).toBe(false);
    const banned: RegExp[] = [
      /\$\s*\d/,
      /\b\d{1,3}(,\d{3})+\.\d{2}\b/,
      /\b(wages?|markups?|overhead|profit|contingency|budget)\b/i,
      /Quality Lighting|\bAura\b|\bJCI\b|\bRKL\b|Edward Simon/,
      /Shaker/,
      /North Colonie/,
      /\$588,750/,
      /<f>|<f /,
      /state="hidden"|state="veryHidden"/,
      /definedName/,
      /19\.99|162|0\.2<|123\.45/,
      /lumen-historical/,
    ];
    for (const [name, xml] of Object.entries(parts))
      for (const re of banned)
        expect(`${name}: ${re} ${re.test(xml) ? xml.match(re)?.[0] : ""}`).toBe(
          `${name}: ${re} `,
        );
    const sheet = parts["xl/worksheets/sheet1.xml"];
    expect(sheet).toContain("ITEM");
    expect(sheet).toContain("INCLUSION / RESPONSIBILITY");
    expect(sheet).toContain("By others — not included");
    // formula-like text is an inline string, never a formula
    expect(sheet).toContain(" =HYPERLINK(&quot;http://x&quot;)");
    expect(sheet).toContain(" +SUM(A1)");
    expect(sheet).toContain(" -48V DC supply");
    expect(sheet).toContain(" @cmd");
    expect(parts["docProps/core.xml"]).toContain(
      "<dc:title>Scope of work</dc:title>",
    );
    expect(parts["docProps/core.xml"]).toContain("<dc:creator></dc:creator>");
  });

  it("sheet construction never carries priced columns", () => {
    const [sh] = buildCustomerScopeSheets(LINES, st);
    const width = Math.max(...sh.rows.map((r) => r.length));
    expect(width).toBe(7);
    expect(sh.rows.flat().some((c) => c?.t === "f")).toBe(false);
  });
});
