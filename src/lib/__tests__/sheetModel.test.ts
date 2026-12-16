/**
 * src/lib/__tests__/sheetModel.test.ts
 *
 * The sheet as a value: what it projects to, and what an operation does to it.
 *
 * The regression that started this — material $8 → $9 on the quote, reopen the
 * form, it shows $8, save, and the $9 is gone — is a round trip through three
 * things: the quote-side edit becomes a sheet operation, the sheet projects
 * back to line items, and the form reads the same sheet. All three are pure,
 * so the whole loop can be checked here without a database.
 */

import { describe, expect, it } from "vitest";
import {
  describeQuoteEdit,
  type EditableQuoteLine,
  QuoteEditError,
  sheetOpsForEdits,
  willLeaveQuote,
} from "@/lib/quoteSheetEdits";
import { defaultSheetColumns } from "@/lib/sheetColumns";
import {
  additionalRowId,
  applySheetOps,
  budgetRowId,
  laborMinutesForCost,
  parseSheetRowId,
  projectLineItems,
  type SheetOp,
  SheetOpError,
} from "@/lib/sheetModel";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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
function quoteLine(over: Partial<EditableQuoteLine> = {}): EditableQuoteLine {
  const projected = projectLineItems(sheet())[0];
  return {
    id: 1,
    sheetRowId: projected.sheetRowId,
    kind: projected.kind,
    description: projected.description,
    ledRetrofit: projected.ledRetrofit,
    qty: projected.qty,
    laborCostPer: projected.laborCostPer,
    materialCostPer: projected.materialCostPer,
    recyclingCostPer: projected.recyclingCostPer,
    miscCostPer: projected.miscCostPer,
    unitPrice: projected.unitPrice,
    ...over,
  };
}

// ---------------------------------------------------------------------------

describe("projectLineItems", () => {
  it("gives every fixture line its sheet row's id", () => {
    const rows = projectLineItems(
      sheet({ rows: [row({ id: "row-a" }), row({ id: "row-b" })] }),
    );
    expect(rows.map((r) => r.sheetRowId)).toEqual(["row-a", "row-b"]);
  });

  it("names a budget by its fixed key, not by its position", () => {
    const rows = projectLineItems(
      sheet({ equipmentBudget: 1500, dumpsterBudget: 400 }),
    );
    const equipment = rows.filter((r) => r.kind === "equipment");
    expect(equipment.map((r) => r.sheetRowId)).toEqual([
      budgetRowId("equipment"),
      budgetRowId("dumpster"),
    ]);
    // The id must not move when another budget is added before it, or a
    // projection would delete and reinsert the row and change its database id.
    const withSample = projectLineItems(
      sheet({ equipmentBudget: 1500, sampleBudget: 200, dumpsterBudget: 400 }),
    ).filter((r) => r.kind === "equipment");
    expect(withSample.map((r) => r.sheetRowId)).toContain(
      budgetRowId("dumpster"),
    );
  });

  it("names an additional item by its own id", () => {
    const rows = projectLineItems(
      sheet({
        additionalItems: [
          { id: "item-7", label: "Permit fee", amount: 450, notes: "" },
        ],
      }),
    );
    const item = rows.find((r) => r.kind === "equipment");
    expect(item?.sheetRowId).toBe(additionalRowId("item-7"));
    expect(item?.unitPrice).toBe("450.00");
  });

  it("skips a row with no description and a row with no quantity", () => {
    const rows = projectLineItems(
      sheet({
        rows: [
          row({ id: "a" }),
          row({ id: "b", description: "   " }),
          row({ id: "c", qty: 0 }),
        ],
      }),
    );
    expect(rows.map((r) => r.sheetRowId)).toEqual(["a"]);
  });

  it("prices labour from minutes and the rate", () => {
    const [line] = projectLineItems(sheet());
    // 30 minutes at $100/hr.
    expect(Number(line.laborCostPer)).toBe(50);
    expect(line.laborMinutesPerFixture).toBe("30.0000");
  });

  /**
   * A DERIVED per-unit value is stored exactly, not rounded.
   *
   * `computeQuote` multiplies every one of these by qty, and the grid does
   * the same multiplication at full precision. 25 minutes at $100/hr is
   * $41.6666…; stored as $41.67 and taken ×12 it gives $500.04 where the
   * grid shows $500.00 — which is how the quote and the form came to
   * disagree about labour. A fixed number of decimals only moves the
   * disagreement (4dp is still a cent out at 137 × 23 min × $92/hr), so
   * nothing is rounded here at all. Pinned as a string, because the
   * precision IS the behaviour and `Number(...)` has already lost it.
   */
  it("keeps a derived per-unit value exact", () => {
    const [line] = projectLineItems(
      sheet({ rows: [row({ laborMinutes: 25 })] }),
    );
    expect(line.laborCostPer).toBe(String((25 / 60) * 100));
    expect(Number(line.laborCostPer)).toBe((25 / 60) * 100);
  });

  /**
   * A TYPED cost is still rounded to the cent, and deliberately so.
   *
   * `money()` in `@/lib/sheetColumns` rounds the grid's own cells the same
   * way, so a supplier figure pasted with more precision is priced
   * identically on both screens. Keeping four places here instead would make
   * the grid and the quote disagree again, in the other direction —
   * `materialSellAgrees.test.ts` has the case.
   */
  it("still rounds a typed cost to the cent, as the grid does", () => {
    const [line] = projectLineItems(
      sheet({ rows: [row({ materialCost: 10.005, miscCost: 2.344 })] }),
    );
    expect(Number(line.materialCostPer)).toBe(10.01);
    expect(Number(line.miscCostPer)).toBe(2.34);
  });

  it("zeroes material on a labor-only job but keeps recycling", () => {
    const [line] = projectLineItems(
      sheet({
        materialMode: "labor_only",
        rows: [row({ materialCost: 40, recyclingCost: 2 })],
      }),
    );
    expect(Number(line.materialCostPer)).toBe(0);
    expect(Number(line.recyclingCostPer)).toBe(2);
  });

  it("keeps an unmeasured wattage null and a typed zero zero", () => {
    const [unknown] = projectLineItems(
      sheet({ rows: [row({ wattsBefore: null, wattsAfter: null })] }),
    );
    expect(unknown.wattsBefore).toBeNull();
    expect(unknown.wattsAfter).toBeNull();

    const [removed] = projectLineItems(
      sheet({ rows: [row({ wattsBefore: 64, wattsAfter: 0 })] }),
    );
    expect(removed.wattsAfter).toBe(0);
  });

  it("is a pure function — projecting twice gives identical rows", () => {
    const s = sheet({ equipmentBudget: 900 });
    expect(projectLineItems(s)).toEqual(projectLineItems(s));
  });

  it("sends no unit-price override for an ordinary sheet", () => {
    const [line] = projectLineItems(sheet());
    expect(line.unitPriceOverride).toBeNull();
  });

  it("sends the sheet's own price when a formula has been rewritten", () => {
    const columns = defaultSheetColumns().map((c) =>
      c.role === "unitPrice"
        ? { ...c, formula: "labor_cost + material_sell + misc_cost + 10" }
        : c,
    );
    const [line] = projectLineItems(sheet({ columns }));
    // 50 labour + 8 material + 10 = 68.
    expect(Number(line.unitPriceOverride)).toBe(68);
  });
});

describe("applySheetOps", () => {
  it("never mutates the sheet it was given", () => {
    const before = sheet();
    const snapshot = JSON.parse(JSON.stringify(before));
    applySheetOps(before, [
      { type: "set_row_field", rowId: "row-1", field: "qty", value: 99 },
    ]);
    expect(before).toEqual(snapshot);
  });

  it("sets a whitelisted row field", () => {
    const next = applySheetOps(sheet(), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "materialCost",
        value: 9,
      },
    ]);
    expect(next.rows[0].materialCost).toBe(9);
  });

  it("refuses a field that is not on the whitelist", () => {
    expect(() =>
      applySheetOps(sheet(), [
        { type: "set_row_field", rowId: "row-1", field: "id", value: "x" },
      ]),
    ).toThrow(SheetOpError);
  });

  it("refuses a row that does not exist", () => {
    expect(() =>
      applySheetOps(sheet(), [
        { type: "set_row_field", rowId: "nope", field: "qty", value: 1 },
      ]),
    ).toThrow(/no line/i);
  });

  it("writes a user column's cell, but only when it is an input", () => {
    const columns = [
      ...defaultSheetColumns(),
      {
        key: "col_zone",
        label: "Zone",
        type: "text" as const,
        formula: "",
        format: "number" as const,
      },
      {
        key: "col_calc",
        label: "Calc",
        type: "formula" as const,
        formula: "qty * 2",
        format: "number" as const,
      },
    ];
    const next = applySheetOps(sheet({ columns }), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "custom:col_zone",
        value: "North",
      },
    ]);
    expect(next.rows[0].customFields.col_zone).toBe("North");

    // A calculated cell is recomputed on every projection, so a typed value
    // there would be silently overwritten. Refused, with the reason.
    expect(() =>
      applySheetOps(sheet({ columns }), [
        {
          type: "set_row_field",
          rowId: "row-1",
          field: "custom:col_calc",
          value: "5",
        },
      ]),
    ).toThrow(/calculated/i);
  });

  it("keeps a blank wattage unknown rather than zero", () => {
    const next = applySheetOps(sheet(), [
      { type: "set_row_field", rowId: "row-1", field: "wattsAfter", value: "" },
    ]);
    expect(next.rows[0].wattsAfter).toBeNull();
    const typed = applySheetOps(sheet(), [
      { type: "set_row_field", rowId: "row-1", field: "wattsAfter", value: 0 },
    ]);
    expect(typed.rows[0].wattsAfter).toBe(0);
  });

  it("adds, moves and removes rows", () => {
    let next = applySheetOps(sheet(), [
      {
        type: "add_row",
        rowId: "row-2",
        afterRowId: "row-1",
        values: { description: "Wall pack", qty: 4 },
      },
    ]);
    expect(next.rows.map((r) => r.id)).toEqual(["row-1", "row-2"]);
    expect(next.rows[1].description).toBe("Wall pack");

    next = applySheetOps(next, [
      { type: "move_row", rowId: "row-2", toIndex: 0 },
    ]);
    expect(next.rows.map((r) => r.id)).toEqual(["row-2", "row-1"]);

    next = applySheetOps(next, [{ type: "remove_row", rowId: "row-1" }]);
    expect(next.rows.map((r) => r.id)).toEqual(["row-2"]);
  });

  it("applies operations in order, so a row can be added then filled", () => {
    const next = applySheetOps(sheet(), [
      { type: "add_row", rowId: "row-9" },
      { type: "set_row_field", rowId: "row-9", field: "qty", value: 12 },
    ]);
    expect(next.rows.find((r) => r.id === "row-9")?.qty).toBe(12);
  });

  it("sets a sheet-level field and refuses one that isn't whitelisted", () => {
    const next = applySheetOps(sheet(), [
      { type: "set_sheet_field", field: "internalLaborRate", value: "85" },
    ]);
    expect(next.internalLaborRate).toBe(85);
    expect(() =>
      applySheetOps(sheet(), [
        { type: "set_sheet_field", field: "referenceCode", value: "X" },
      ]),
    ).toThrow(/not a field/i);
  });

  it("upserts and removes an additional item", () => {
    let next = applySheetOps(sheet(), [
      {
        type: "upsert_additional_item",
        id: "item-1",
        label: "Permit",
        amount: 450,
      },
    ]);
    expect(next.additionalItems).toHaveLength(1);
    next = applySheetOps(next, [
      { type: "upsert_additional_item", id: "item-1", amount: 500 },
    ]);
    expect(next.additionalItems[0]).toMatchObject({
      label: "Permit",
      amount: 500,
    });
    next = applySheetOps(next, [
      { type: "remove_additional_item", id: "item-1" },
    ]);
    expect(next.additionalItems).toHaveLength(0);
  });

  it("leaves the sheet untouched when one op in a batch is bad", () => {
    const before = sheet();
    expect(() =>
      applySheetOps(before, [
        { type: "set_row_field", rowId: "row-1", field: "qty", value: 5 },
        { type: "set_row_field", rowId: "ghost", field: "qty", value: 5 },
      ]),
    ).toThrow();
    expect(before.rows[0].qty).toBe(10);
  });
});

describe("parseSheetRowId", () => {
  it("tells a fixture, a budget and an additional item apart", () => {
    expect(parseSheetRowId("row-1")).toEqual({
      kind: "fixture",
      rowId: "row-1",
    });
    expect(parseSheetRowId(budgetRowId("sample"))).toEqual({
      kind: "budget",
      budget: "sample",
    });
    expect(parseSheetRowId(additionalRowId("item-3"))).toEqual({
      kind: "additional",
      id: "item-3",
    });
  });

  it("returns nothing for a line that has no sheet row yet", () => {
    expect(parseSheetRowId(null)).toBeNull();
    expect(parseSheetRowId("")).toBeNull();
  });
});

describe("labour dollars round-trip through minutes", () => {
  /**
   * The reason `labor_minutes_per_fixture` is a 2dp numeric rather than an
   * integer. At $100/hr, $104 is 62.4 minutes; rounded to 62 it comes back as
   * $103.33 and the estimator's typed figure visibly changes on save.
   */
  for (const rate of [85, 92, 100]) {
    it(`holds at $${rate}/hr`, () => {
      for (const dollars of [104, 50, 12.5, 7.77, 250]) {
        const minutes = laborMinutesForCost(dollars, rate);
        const back = Math.round((minutes / 60) * rate * 100) / 100;
        expect(back).toBeCloseTo(dollars, 2);
      }
    });
  }

  it("refuses rather than guessing when no rate is set", () => {
    expect(() => laborMinutesForCost(104, 0)).toThrow(/internal labour rate/i);
  });
});

describe("sheetOpsForEdits — the quote's editor", () => {
  it("produces nothing when nothing changed", () => {
    const line = quoteLine();
    expect(
      sheetOpsForEdits({
        original: [line],
        edited: [{ ...line }],
        removedIds: [],
        laborRate: 100,
      }),
    ).toEqual([]);
  });

  it("THE REGRESSION: material 8 → 9 reaches the sheet", () => {
    const line = quoteLine();
    expect(Number(line.materialCostPer)).toBe(8);

    const ops = sheetOpsForEdits({
      original: [line],
      edited: [{ ...line, materialCostPer: 9 }],
      removedIds: [],
      laborRate: 100,
    });
    expect(ops).toEqual([
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "materialCost",
        value: 9,
      },
    ]);

    // The sheet now says 9 — which is what the form reads.
    const next = applySheetOps(sheet(), ops);
    expect(next.rows[0].materialCost).toBe(9);

    // And saving the form unchanged from there re-projects 9, not 8.
    expect(Number(projectLineItems(next)[0].materialCostPer)).toBe(9);
  });

  /**
   * The risk that came with storing per-unit money exactly: the quote shows
   * these to the cent, so a line whose stored labour is $41.6666… displays as
   * $41.67, and anything that compared the DISPLAYED figure with the stored
   * one would read "opened edit mode" as "changed the price". Opening and
   * saving without touching anything must write nothing at all.
   */
  it("writes nothing when a fractional line is saved untouched", () => {
    const awkward = sheet({ rows: [row({ laborMinutes: 25, qty: 12 })] });
    const projected = projectLineItems(awkward)[0];
    expect(Number(projected.laborCostPer)).not.toBe(
      Math.round(Number(projected.laborCostPer) * 100) / 100,
    );

    const line = quoteLine({
      sheetRowId: projected.sheetRowId,
      laborCostPer: projected.laborCostPer,
      materialCostPer: projected.materialCostPer,
      recyclingCostPer: projected.recyclingCostPer,
      miscCostPer: projected.miscCostPer,
      qty: projected.qty,
    });

    expect(
      sheetOpsForEdits({
        original: [line],
        edited: [{ ...line }],
        removedIds: [],
        laborRate: 100,
      }),
    ).toEqual([]);
  });

  it("converts a labour dollar edit into minutes", () => {
    const line = quoteLine();
    const ops = sheetOpsForEdits({
      original: [line],
      edited: [{ ...line, laborCostPer: 104 }],
      removedIds: [],
      laborRate: 100,
    });
    expect(ops).toEqual([
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "laborMinutes",
        value: 62.4,
      },
    ]);
    const next = applySheetOps(sheet(), ops);
    expect(Number(projectLineItems(next)[0].laborCostPer)).toBe(104);
  });

  it("refuses a labour edit when the job has no labour rate", () => {
    const line = quoteLine();
    expect(() =>
      sheetOpsForEdits({
        original: [line],
        edited: [{ ...line, laborCostPer: 104 }],
        removedIds: [],
        laborRate: 0,
      }),
    ).toThrow(/internal labour rate/i);
  });

  it("maps an equipment line's price to the budget it came from", () => {
    const projected = projectLineItems(sheet({ dumpsterBudget: 400 })).find(
      (r) => r.kind === "equipment",
    );
    const line = quoteLine({
      id: 2,
      kind: "equipment",
      sheetRowId: projected?.sheetRowId ?? "",
      description: projected?.description ?? "",
      unitPrice: projected?.unitPrice ?? null,
    });
    const ops = sheetOpsForEdits({
      original: [line],
      edited: [{ ...line, unitPrice: 550 }],
      removedIds: [],
      laborRate: 100,
    });
    expect(ops).toEqual([
      { type: "set_sheet_field", field: "dumpsterBudget", value: 550 },
    ]);
    const next = applySheetOps(sheet({ dumpsterBudget: 400 }), ops);
    expect(next.dumpsterBudget).toBe(550);
  });

  it("removes the right thing for each kind of line", () => {
    const s = sheet({
      equipmentBudget: 1000,
      additionalItems: [
        { id: "item-2", label: "Permit", amount: 450, notes: "" },
      ],
    });
    const projected = projectLineItems(s);
    const lines = projected.map((p, i) =>
      quoteLine({
        id: i + 1,
        kind: p.kind,
        sheetRowId: p.sheetRowId,
        description: p.description,
        unitPrice: p.unitPrice,
      }),
    );
    const ops = sheetOpsForEdits({
      original: lines,
      edited: [],
      removedIds: lines.map((l) => l.id),
      laborRate: 100,
    });
    expect(ops).toEqual([
      { type: "remove_row", rowId: "row-1" },
      // A budget is a field, so removing its line means zeroing it.
      { type: "set_sheet_field", field: "equipmentBudget", value: 0 },
      { type: "remove_additional_item", id: "item-2" },
    ]);
  });

  it("refuses a line that isn't linked to the sheet yet", () => {
    const line = quoteLine({ sheetRowId: null });
    expect(() =>
      sheetOpsForEdits({
        original: [line],
        edited: [{ ...line, qty: 3 }],
        removedIds: [],
        laborRate: 100,
      }),
    ).toThrow(QuoteEditError);
  });

  it("drops a fixture unit-price edit, which the quote engine ignores anyway", () => {
    const line = quoteLine();
    const ops = sheetOpsForEdits({
      original: [line],
      edited: [{ ...line, unitPrice: 999 }],
      removedIds: [],
      laborRate: 100,
    });
    expect(ops).toEqual([]);
  });
});

describe("qty 0 parks a line rather than deleting it", () => {
  it("leaves the quote but stays on the sheet", () => {
    const next = applySheetOps(sheet(), [
      { type: "set_row_field", rowId: "row-1", field: "qty", value: 0 },
    ]);
    expect(next.rows).toHaveLength(1);
    expect(projectLineItems(next)).toHaveLength(0);
  });

  it("is reported, so the row doesn't just vanish", () => {
    expect(willLeaveQuote({ kind: "fixture", qty: 0 })).toBe(true);
    expect(willLeaveQuote({ kind: "fixture", qty: 1 })).toBe(false);
    // An equipment line's qty is always 1 by construction.
    expect(willLeaveQuote({ kind: "equipment", qty: 0 })).toBe(false);
  });
});

describe("describeQuoteEdit", () => {
  it("says what the save did", () => {
    expect(describeQuoteEdit(3, 1)).toContain("2 costing lines");
    expect(describeQuoteEdit(3, 1)).toContain("1 line removed");
    expect(describeQuoteEdit(2, 0)).not.toContain("removed");
  });

  it("reads as a sentence, because it heads a history group", () => {
    // "1 change(s) to costing lines" is tolerable in a log file and not in a
    // panel somebody reads to reconstruct what happened to a quote.
    const one = describeQuoteEdit(1, 0, 1);
    expect(one).toContain("1 costing line");
    expect(one).toContain("1 project detail");
    expect(one).not.toContain("(s)");
    expect(describeQuoteEdit(2, 0, 2)).toContain("2 project details");
  });
});

describe("a batch of operations is one description", () => {
  it("covers every op type in the vocabulary", () => {
    // If a new op type is added without a case, `applySheetOps` throws on the
    // exhaustive check — this keeps the vocabulary and the implementation in
    // step rather than letting an unknown op be silently ignored.
    const ops: SheetOp[] = [
      { type: "add_row", rowId: "r2" },
      { type: "set_row_field", rowId: "r2", field: "qty", value: 1 },
      { type: "move_row", rowId: "r2", toIndex: 0 },
      { type: "set_sheet_field", field: "customer", value: "Acme" },
      { type: "upsert_additional_item", id: "i1", label: "X", amount: 1 },
      { type: "remove_additional_item", id: "i1" },
      {
        type: "add_column",
        column: {
          key: "c1",
          label: "C",
          type: "number",
          formula: "",
          format: "number",
        },
      },
      { type: "set_column", key: "c1", patch: { label: "C2" } },
      { type: "remove_column", key: "c1" },
      { type: "remove_row", rowId: "r2" },
    ];
    expect(() => applySheetOps(sheet(), ops)).not.toThrow();
  });
});

describe("the markup a line is projected with", () => {
  /**
   * `computeQuote` falls back to the workspace markup when a line carries
   * none. That is right for a line item written before the sheet existed —
   * and wrong for every row the sheet projects, because Markup % is a plain
   * number column where a blank cell reads as 0 and there is no way to mean
   * "leave it to the workspace".
   *
   * Storing null for a 0 handed the line to that fallback: the grid showed
   * Material Sell equal to the cost while the quote charged 1.15× it. That
   * is the reported shape exactly — a quote 1.15× the grid — reached by a
   * different route from the project that prompted it.
   */
  it("states the markup even when it is nothing", () => {
    const [line] = projectLineItems(
      sheet({ rows: [row({ materialCost: 80, markupPct: 0 })] }),
    );
    expect(line.materialMarkupPct).toBe("0.0000");
  });

  it("carries the row's own markup through as a decimal", () => {
    const [line] = projectLineItems(
      sheet({ rows: [row({ materialCost: 80, markupPct: 22.5 })] }),
    );
    expect(line.materialMarkupPct).toBe("0.2250");
  });

  it("clamps a negative markup rather than crediting the customer", () => {
    const [line] = projectLineItems(
      sheet({ rows: [row({ materialCost: 80, markupPct: -10 })] }),
    );
    expect(line.materialMarkupPct).toBe("0.0000");
  });

  it("leaves an equipment line with no markup at all", () => {
    // Budgets and additional items carry a price, not a cost, so there is
    // nothing for a markup to apply to.
    const lines = projectLineItems(sheet({ equipmentBudget: 1500 }));
    const equipment = lines.find((l) => l.kind === "equipment");
    expect(equipment?.materialMarkupPct).toBeNull();
    expect(equipment?.materialCostPer).toBeNull();
  });
});
