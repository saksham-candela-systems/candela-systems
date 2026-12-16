/**
 * src/lib/__tests__/sheetDiff.test.ts
 *
 * What the estimator is agreeing to when they press Accept.
 *
 * The form's chat stages operations, and the grid tints, outlines and strikes
 * through rows from this diff. So this is the thing standing between "Lumen
 * proposed a change" and a costing sheet quietly becoming something nobody
 * reviewed — and the property that matters most is the boring one: the diff
 * describes exactly what `applySheetOps` does, because it is computed BY
 * running it.
 */

import { describe, expect, it } from "vitest";
import { cellField, defaultSheetColumns } from "@/lib/sheetColumns";
import {
  applySheetOps,
  CUSTOM_FIELD_PREFIX,
  type SheetOp,
} from "@/lib/sheetModel";
import { diffSheets, fieldLabel, sheetDiff } from "@/lib/sheetDiff";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

function row(over: Partial<DraftGridRow> = {}): DraftGridRow {
  return {
    id: "row-1",
    description: "2x4 3-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W",
    qty: 10,
    wattsBefore: 96,
    wattsAfter: 40,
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
    rows: [row(), row({ id: "row-2", description: "Wall Pack 100W", qty: 4 })],
    attachedFiles: [],
    ...over,
  };
}

describe("sheetDiff", () => {
  it("reports nothing for no operations", () => {
    const diff = sheetDiff(sheet(), []);
    expect(diff.empty).toBe(true);
    expect(diff.added.size).toBe(0);
    expect(diff.removed.size).toBe(0);
    expect(diff.changed.size).toBe(0);
    expect(diff.sheetFields).toEqual([]);
  });

  it("reports nothing for an operation that changes nothing", () => {
    // Setting a value to what it already is must not light the grid up —
    // the estimator would look for a change that isn't there.
    const diff = sheetDiff(sheet(), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "materialCost",
        value: 8,
      },
    ]);
    expect(diff.empty).toBe(true);
  });

  it("names the cell that changes, with the value it is replacing", () => {
    // The old value is what the grid shows on hover, so it has to be the
    // value from BEFORE, not the one being written.
    const diff = sheetDiff(sheet(), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "materialCost",
        value: 9,
      },
    ]);
    expect(diff.empty).toBe(false);
    expect(diff.changed.get("row-1")).toEqual([
      { field: "materialCost", before: "8", after: "9" },
    ]);
    // And it touched nothing else.
    expect(diff.changed.has("row-2")).toBe(false);
    expect(diff.added.size + diff.removed.size).toBe(0);
  });

  it("reports several cells on one row separately", () => {
    // "set watts before to 64 and after to 29" — both cells get outlined.
    const diff = sheetDiff(sheet(), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "wattsBefore",
        value: 64,
      },
      { type: "set_row_field", rowId: "row-1", field: "wattsAfter", value: 29 },
    ]);
    const fields = (diff.changed.get("row-1") ?? []).map((c) => c.field).sort();
    expect(fields).toEqual(["wattsAfter", "wattsBefore"]);
  });

  it("reports an added row as added, not as a row full of changes", () => {
    const diff = sheetDiff(sheet(), [
      {
        type: "add_row",
        rowId: "row-new",
        values: { description: "LED Exit Sign Retrofit", qty: 12 },
      },
    ]);
    expect([...diff.added]).toEqual(["row-new"]);
    expect(diff.changed.size).toBe(0);
    expect(diff.removed.size).toBe(0);
  });

  it("reports a removed row as removed", () => {
    const diff = sheetDiff(sheet(), [{ type: "remove_row", rowId: "row-2" }]);
    expect([...diff.removed]).toEqual(["row-2"]);
    expect(diff.added.size).toBe(0);
  });

  it("does not mistake a reorder for an add and a remove", () => {
    // Rows are matched by id, so moving one must be invisible here —
    // otherwise a reorder would tint half the sheet.
    const diff = sheetDiff(sheet(), [
      { type: "move_row", rowId: "row-2", toIndex: 0 },
    ]);
    expect(diff.added.size).toBe(0);
    expect(diff.removed.size).toBe(0);
    expect(diff.changed.size).toBe(0);
  });

  it("names a project-level change, which has no row to highlight", () => {
    // Scenario 3 from the call. Without this the banner would say a change
    // was staged and the grid would show absolutely nothing.
    const diff = sheetDiff(sheet(), [
      { type: "set_sheet_field", field: "energyRatePerKwh", value: 0.11 },
      { type: "set_sheet_field", field: "annualOperatingHours", value: 4380 },
    ]);
    expect(diff.empty).toBe(false);
    expect(diff.changed.size).toBe(0);
    expect(diff.sheetFields).toEqual([
      { field: "energyRatePerKwh", before: "—", after: "0.11" },
      { field: "annualOperatingHours", before: "—", after: "4380" },
    ]);
  });

  it("tells a cleared rate apart from a rate of zero", () => {
    // Null means "use the workspace default" and 0 means "this site earns
    // nothing". Showing them the same way would hide a real change.
    const withRate = sheet({ incentivePerWatt: 0.8 });
    const cleared = sheetDiff(withRate, [
      { type: "set_sheet_field", field: "incentivePerWatt", value: null },
    ]);
    expect(cleared.sheetFields).toEqual([
      { field: "incentivePerWatt", before: "0.8", after: "—" },
    ]);

    const zeroed = sheetDiff(withRate, [
      { type: "set_sheet_field", field: "incentivePerWatt", value: 0 },
    ]);
    expect(zeroed.sheetFields).toEqual([
      { field: "incentivePerWatt", before: "0.8", after: "0" },
    ]);
  });

  it("reports a change to a user-added column's cell", () => {
    const columns = defaultSheetColumns();
    const extra = {
      key: "col-zone",
      label: "Zone",
      type: "text" as const,
      formula: "",
      format: "number" as const,
    };
    const base = sheet({
      columns: [...columns, extra],
      rows: [row({ customFields: { "col-zone": "North" } })],
    });
    const diff = sheetDiff(base, [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: `${CUSTOM_FIELD_PREFIX}col-zone`,
        value: "South",
      },
    ]);
    const change = diff.changed.get("row-1")?.[0];
    expect(change).toEqual({
      field: `${CUSTOM_FIELD_PREFIX}col-zone`,
      before: "North",
      after: "South",
    });
    // And the grid can find the cell to outline from the column alone.
    expect(cellField(extra)).toBe(change?.field);
  });

  it("survives an operation that cannot be applied", () => {
    // A preview that throws would take the whole form down with it. The
    // error belongs to whoever tries to APPLY the ops, not to the preview.
    const diff = sheetDiff(sheet(), [
      { type: "set_row_field", rowId: "no-such-row", field: "qty", value: 1 },
    ]);
    expect(diff.empty).toBe(true);
  });

  it("describes exactly what applying the ops does", () => {
    // The property the grid relies on: what is highlighted and what happens
    // on Accept come from the same function, so they cannot disagree.
    const before = sheet();
    const ops = [
      {
        type: "set_row_field" as const,
        rowId: "row-1",
        field: "qty",
        value: 25,
      },
      { type: "remove_row" as const, rowId: "row-2" },
      {
        type: "add_row" as const,
        rowId: "row-new",
        values: { description: "Exit sign", qty: 12 },
      },
      {
        type: "set_sheet_field" as const,
        field: "energyRatePerKwh",
        value: 0.11,
      },
    ];
    const diff = sheetDiff(before, ops);
    const after = applySheetOps(before, ops);

    const beforeIds = new Set(before.rows.map((r) => r.id));
    const afterIds = new Set(after.rows.map((r) => r.id));
    for (const id of diff.added) {
      expect(afterIds.has(id) && !beforeIds.has(id), id).toBe(true);
    }
    for (const id of diff.removed) {
      expect(beforeIds.has(id) && !afterIds.has(id), id).toBe(true);
    }
    for (const [id, cells] of diff.changed) {
      const next = after.rows.find((r) => r.id === id);
      for (const cell of cells) {
        expect(String(next?.[cell.field as "qty"]), cell.field).toBe(
          cell.after,
        );
      }
    }
    for (const change of diff.sheetFields) {
      expect(String(after[change.field as "energyRatePerKwh"])).toBe(
        change.after,
      );
    }
  });
});

describe("fieldLabel", () => {
  it("uses the name the estimator would recognise", () => {
    expect(fieldLabel("materialCost")).toBe("Material cost");
    expect(fieldLabel("energyRatePerKwh")).toBe("Energy rate ($/kWh)");
    expect(fieldLabel("annualOperatingHours")).toBe("Annual operating hours");
  });

  it("falls back to something readable for a field it doesn't know", () => {
    // A field added in a later release must never render as a blank label.
    expect(fieldLabel("someBrandNewField")).toBe("Some Brand New Field");
  });

  it("uses a user column's own key rather than inventing a name", () => {
    expect(fieldLabel(`${CUSTOM_FIELD_PREFIX}col-zone`)).toBe("col-zone");
  });
});

/**
 * The entry point used by a whole-form save, which replaces the sheet
 * outright and so has no operations to apply.
 *
 * The same comparison, reachable directly — a form save and a cell edited on
 * the quote must describe themselves identically, or the quote's history
 * would depend on which screen the change was made from.
 */
describe("diffSheets", () => {
  it("reports two sheets that are the same as empty", () => {
    const diff = diffSheets(sheet(), sheet());
    expect(diff.empty).toBe(true);
    expect(diff.items).toEqual([]);
  });

  it("matches what sheetDiff reports for the same change", () => {
    const before = sheet();
    const ops: SheetOp[] = [
      { type: "set_row_field", rowId: "row-1", field: "qty", value: 25 },
    ];
    const viaOps = sheetDiff(before, ops);
    const viaSheets = diffSheets(before, applySheetOps(before, ops));

    expect([...viaSheets.changed.keys()]).toEqual([...viaOps.changed.keys()]);
    expect(viaSheets.changed.get("row-1")).toEqual(viaOps.changed.get("row-1"));
  });

  it("reports an additional item by id, not by position", () => {
    // Deleting the first of three must not read as the other two changing.
    const before = sheet({
      additionalItems: [
        { id: "a", label: "Lift", amount: 1500, notes: "" },
        { id: "b", label: "Permit", amount: 450, notes: "" },
        { id: "c", label: "Dumpster", amount: 300, notes: "" },
      ],
    });
    const after = sheet({
      additionalItems: [
        { id: "b", label: "Permit", amount: 450, notes: "" },
        { id: "c", label: "Dumpster", amount: 300, notes: "" },
      ],
    });

    const diff = diffSheets(before, after);
    expect(diff.items).toHaveLength(1);
    expect(diff.items[0]).toMatchObject({
      id: "a",
      kind: "removed",
      label: "Lift",
      amount: 1500,
    });
  });

  it("names a renamed item by what it is called now", () => {
    const before = sheet({
      additionalItems: [{ id: "a", label: "Lift", amount: 1500, notes: "" }],
    });
    const after = sheet({
      additionalItems: [
        { id: "a", label: "Boom lift", amount: 1500, notes: "" },
      ],
    });

    const diff = diffSheets(before, after);
    expect(diff.items[0].kind).toBe("changed");
    expect(diff.items[0].label).toBe("Boom lift");
    expect(diff.items[0].changes).toEqual([
      { field: "label", before: "Lift", after: "Boom lift" },
    ]);
  });

  it("sees a field the older sheet does not even have a key for", () => {
    // A payload saved before a field existed carries no key for it at all.
    // Comparing only the first sheet's keys would silently drop the change
    // that introduced it.
    const before = sheet();
    delete (before as Partial<DraftPayload>).incentivePerWatt;
    const after = sheet({ incentivePerWatt: 0.8 });

    const diff = diffSheets(before, after);
    expect(
      diff.sheetFields.find((f) => f.field === "incentivePerWatt"),
    ).toEqual({ field: "incentivePerWatt", before: "—", after: "0.8" });
  });
});
