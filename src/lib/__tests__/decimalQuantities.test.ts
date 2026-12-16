/**
 * Decimal quantities and units on the costing sheet (drawing takeoff).
 *
 * Measured rows (1,600.5 LF of conductor) must survive the projection to
 * line_items without being rounded, and must never be counted as fixtures —
 * while whole-fixture rows behave exactly as before.
 */
import { describe, expect, it } from "vitest";
import { defaultSheetColumns } from "@/lib/sheetColumns";
import {
  applySheetOps,
  countsAsFixture,
  projectLineItems,
  SheetOpError,
  sheetQty,
} from "@/lib/sheetModel";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";
import {
  drawingRowOp,
  drawingPricingIssues,
  quantityReady,
} from "@/lib/takeoff/sheetAdapter";
import type { TakeoffRow } from "@/server/db/schema";
import { readCell, writeCell } from "@/lib/sheetColumns";

function drawing(over: Partial<TakeoffRow> = {}): TakeoffRow {
  return {
    id: "test-sd",
    runId: 3,
    rowKey: "fire_alarm|SD|new",
    building: null,
    tab: "fire_alarm",
    sortOrder: 0,
    csi: null,
    dwg: "FA101",
    details: null,
    description: "Smoke detector",
    manufacturer: "Acme",
    model: "SD1",
    spec: null,
    floor: null,
    unit: "EA",
    qty: 12,
    qtyBasis: "counted",
    calc: null,
    calcText: null,
    materialRate: null,
    laborHours: null,
    rateSource: null,
    rateStatus: "unmatched",
    rateCandidates: "[]",
    referenceQty: null,
    assumptions: null,
    reviewReasons: "[]",
    reviewStatus: "proposed",
    mergedInto: null,
    original: '{"qty":12}',
    sheetRowId: null,
    changeKind: null,
    updatedAt: new Date(),
    fixtureType: null,
    itemKind: "equipment",
    qtyKind: "observed",
    workStatus: "new",
    groupId: null,
    sourceOrder: null,
    catalogueMatch: null,
    csiRaw: null,
    materialNotation: null,
    task: null,
    sourceRef: null,
    ...over,
  };
}

function selection(
  confirmed: boolean,
  unitCost: number | null,
  hours: number | null,
) {
  return JSON.stringify({
    itemId: 7,
    code: "EQ-000007",
    description: "2#12 AWG MC Cable",
    price: {
      id: 70,
      unitCost,
      unit: "LF",
      status: "approved",
      supplier: null,
      effectiveDate: null,
      sourceRef: "wb.ods › Electrical › row 34",
    },
    labor:
      hours === null
        ? null
        : {
            id: 71,
            hoursPerUnit: hours,
            unit: "LF",
            task: "Install",
            method: null,
            effectiveDate: null,
            sourceRef: "wb.ods › Electrical › row 34",
          },
    confirmed,
    scope: "library",
    selectedAt: "2026-12-08T00:00:00Z",
  });
}

describe("library-backed drawing items", () => {
  const cable = (over: Partial<TakeoffRow>) =>
    drawing({
      description: "2#12 AWG MC Cable",
      unit: "LF",
      qty: 100,
      rateStatus: "matched",
      ...over,
    });

  it("carries a confirmed library price and install time, converting hours to minutes once", () => {
    const op = drawingRowOp(
      cable({ catalogueMatch: selection(true, 0.87, 0.029) }),
      [9],
    );
    expect(op.type === "add_row" && op.values).toMatchObject({
      materialCost: 0.87,
      laborMinutes: 1.74,
      unresolvedRates: "",
      unit: "LF",
      qty: 100,
    });
  });

  it("does not transfer an unconfirmed (auto) selection", () => {
    const op = drawingRowOp(
      cable({ catalogueMatch: selection(false, 0.87, 0.029) }),
      [9],
    );
    expect(op.type === "add_row" && op.values?.unresolvedRates).toBe(
      "materialCost,laborMinutes",
    );
  });

  it("keeps a missing install time unresolved while transferring the price", () => {
    const op = drawingRowOp(
      cable({ catalogueMatch: selection(true, 0.87, null) }),
      [9],
    );
    expect(op.type === "add_row" && op.values).toMatchObject({
      materialCost: 0.87,
      unresolvedRates: "laborMinutes",
    });
  });

  it("keeps a quote-required (unknown) price unresolved, unlike an intentional zero", () => {
    const unknown = drawingRowOp(
      cable({ catalogueMatch: selection(true, null, 0.029) }),
      [9],
    );
    const zero = drawingRowOp(
      cable({ catalogueMatch: selection(true, 0, 0.029) }),
      [9],
    );
    expect(unknown.type === "add_row" && unknown.values?.unresolvedRates).toBe(
      "materialCost",
    );
    expect(zero.type === "add_row" && zero.values?.unresolvedRates).toBe("");
  });

  it("re-adding after a re-read does not duplicate the sheet row", () => {
    const first = applySheetOps(sheet(), [
      drawingRowOp(
        cable({ catalogueMatch: selection(true, 0.87, 0.029) }),
        [9],
      ),
    ]);
    const again = applySheetOps(first, [
      drawingRowOp(
        cable({
          id: "reread",
          sheetRowId: "drawing-test-sd",
          catalogueMatch: selection(true, 0.87, 0.029),
        }),
        [10],
      ),
    ]);
    expect(again.rows.length).toBe(first.rows.length);
  });
});

describe("integrated drawing imports", () => {
  it("uses saved pricing gaps for the existing completion workflow and clears explicit zero", () => {
    const next = applySheetOps(sheet(), [drawingRowOp(drawing(), [9])]);
    expect(drawingPricingIssues(next.rows)).toHaveLength(2);
    const resolved = applySheetOps(next, [
      {
        type: "set_row_field",
        rowId: "drawing-test-sd",
        field: "materialCost",
        value: 0,
      },
      {
        type: "set_row_field",
        rowId: "drawing-test-sd",
        field: "laborMinutes",
        value: 30,
      },
    ]);
    expect(drawingPricingIssues(resolved.rows)).toEqual([]);
    // Drawing rows are estimate rows: priced from $/unit mat + unit hours × rate.
    expect(projectLineItems(resolved)[1]).toMatchObject({
      materialCostPer: "0",
      unitHours: "0.5000",
    });
  });
  it("adds unpriced equipment without replacing rows or fabricating a retrofit", () => {
    const before = sheet();
    const next = applySheetOps(before, [drawingRowOp(drawing(), [9])]);
    expect(next.rows[0]).toEqual(before.rows[0]);
    const item = projectLineItems(next)[1];
    expect(item).toMatchObject({
      kind: "equipment",
      qty: 12,
      ledRetrofit: null,
      unitPrice: null,
      materialCostPer: null,
      laborCostPer: null,
    });
    expect(countsAsFixture(item)).toBe(false);
    expect(JSON.parse(item.customFields!).drawingSource).toContain(
      '"fileIds":[9]',
    );
  });
  it("survives retry after a manual price and description edit without adding or overwriting", () => {
    const op = drawingRowOp(drawing(), [9]);
    const imported = applySheetOps(sheet(), [op]);
    const edited = applySheetOps(imported, [
      {
        type: "set_row_field",
        rowId: "drawing-test-sd",
        field: "description",
        value: "My correction",
      },
      {
        type: "set_row_field",
        rowId: "drawing-test-sd",
        field: "materialCost",
        value: 57,
      },
    ]);
    expect(applySheetOps(edited, [op])).toEqual(edited);
  });
  it("uses the previous sheet identity on a reread rather than appending", () => {
    const first = applySheetOps(sheet(), [drawingRowOp(drawing(), [9])]);
    const reread = drawing({
      id: "new-analysis-row",
      sheetRowId: "drawing-test-sd",
      qty: 50,
    });
    expect(applySheetOps(first, [drawingRowOp(reread, [10])])).toEqual(first);
  });
  it("keeps fractional LF and refuses fractional EA or unknown quantities", () => {
    expect(quantityReady({ qty: 1.25, unit: "LF" })).toBe(true);
    for (const qty of [null, 1.25, 0, -1, Number.NaN])
      expect(() => drawingRowOp(drawing({ qty }), [9])).toThrow();
    const next = applySheetOps(sheet(), [
      drawingRowOp(drawing({ qty: 123.25, unit: "LF" }), [9]),
    ]);
    expect(projectLineItems(next)[1].qty).toBe(123.25);
  });
  it("does not silently select matched rates and lets a typed zero resolve an unknown", () => {
    const next = applySheetOps(sheet(), [
      drawingRowOp(
        drawing({ materialRate: 150, laborHours: 1, rateStatus: "matched" }),
        [9],
      ),
    ]);
    const imported = next.rows[1];
    const material = defaultSheetColumns().find(
      (c) => c.role === "materialCost",
    )!;
    expect(readCell(imported, material)).toBe("");
    const corrected = { ...imported, ...writeCell(imported, material, "0") };
    expect(readCell(corrected, material)).toBe("0");
    expect(
      projectLineItems({ ...next, rows: [corrected] })[0].materialCostPer,
    ).toBe("0");
  });
});

function row(over: Partial<DraftGridRow> = {}): DraftGridRow {
  return {
    id: "row-1",
    description: "2x4 Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit",
    qty: 10,
    wattsBefore: 64,
    wattsAfter: 29,
    laborMinutes: 30,
    materialCost: 8,
    markupPct: 0,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
    ...over,
  };
}

function sheet(over: Partial<DraftPayload> = {}): DraftPayload {
  return {
    projectName: "Wacker Dr Retrofit",
    customer: "Candela",
    estimatorName: "Sam",
    estimatorEmail: "sam@example.com",
    address: "160 E Pearson",
    buildingUnit: "",
    city: "Chicago",
    state: "IL",
    postalCode: "60611",
    country: "United States",
    contactPerson: "",
    contactEmail: "",
    buildingType: "",
    utilityCompany: "",
    scope: "",
    internalLaborRate: 100,
    materialMode: "material_supply",
    incentivesEnabled: false,
    incentiveAmount: 0,
    incentiveProgramName: "",
    // Null = use the workspace default, which is what every project has
    // until somebody sets a rate for this one.
    energyRatePerKwh: null,
    annualOperatingHours: null,
    incentivePerWatt: null,
    equipmentBudget: 0,
    equipmentBudgetNotes: "",
    dumpsterBudget: 0,
    dumpsterBudgetNotes: "",
    sampleBudget: 0,
    sampleBudgetNotes: "",
    miscCostsBudget: 0,
    miscCostsNotes: "",
    additionalItems: [],
    note: "",
    columns: defaultSheetColumns(),
    rows: [row()],
    attachedFiles: [],
    ...over,
  };
}

/** A line item as the quote's editor holds it, built from the projection. */
describe("decimal quantities", () => {
  it("keeps a measured quantity's fraction through the projection", () => {
    const [li] = projectLineItems(
      sheet({ rows: [row({ qty: 1600.5, unit: "LF" })] }),
    );
    expect(li.qty).toBe(1600.5);
    expect(li.unit).toBe("LF");
  });

  it("leaves whole-fixture rows unchanged (EA projects as null unit)", () => {
    const [li] = projectLineItems(sheet({ rows: [row({ qty: 10 })] }));
    expect(li.qty).toBe(10);
    expect(li.unit).toBeNull();
    const [ea] = projectLineItems(
      sheet({ rows: [row({ qty: 10, unit: "EA" })] }),
    );
    expect(ea.unit).toBeNull();
  });

  it("rounds only beyond 4 decimal places and treats negatives as 0", () => {
    expect(sheetQty(12.34567)).toBe(12.3457);
    expect(sheetQty(-3)).toBe(0);
    expect(sheetQty("7.25")).toBe(7.25);
  });

  it("prices a decimal quantity exactly (labour minutes × rate, material)", () => {
    const [li] = projectLineItems(
      sheet({
        rows: [
          row({ qty: 12.5, unit: "LF", laborMinutes: 3, materialCost: 2 }),
        ],
      }),
    );
    // 3 min at $100/hr = $5 per LF
    expect(Number(li.laborCostPer)).toBeCloseTo(5, 6);
    expect(Number(li.materialCostPer)).toBe(2);
    expect(li.qty * Number(li.materialCostPer)).toBe(25);
  });

  it("does not count length/area/lump-sum rows as fixtures", () => {
    expect(countsAsFixture({ kind: "fixture", unit: null })).toBe(true);
    expect(countsAsFixture({ kind: "fixture", unit: "EA" })).toBe(true);
    expect(countsAsFixture({ kind: "fixture", unit: "LF" })).toBe(false);
    expect(countsAsFixture({ kind: "fixture", unit: "LS" })).toBe(false);
    expect(countsAsFixture({ kind: "equipment", unit: null })).toBe(false);
  });

  it("accepts known units through sheet ops and refuses others", () => {
    const next = applySheetOps(sheet(), [
      { type: "set_row_field", rowId: "row-1", field: "unit", value: "lf" },
      { type: "set_row_field", rowId: "row-1", field: "qty", value: 12.5 },
    ]);
    expect(next.rows[0].unit).toBe("LF");
    expect(next.rows[0].qty).toBe(12.5);
    expect(() =>
      applySheetOps(sheet(), [
        { type: "set_row_field", rowId: "row-1", field: "unit", value: "BOX" },
      ]),
    ).toThrow(SheetOpError);
  });
});
