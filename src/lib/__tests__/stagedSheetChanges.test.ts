/**
 * src/lib/__tests__/stagedSheetChanges.test.ts
 *
 * One request to the costing form, several decisions.
 *
 * "Set sales tax to 18%, halve every quantity and drop the labour rate by
 * 20%" is one sentence and seven operations. It used to be ONE Accept and ONE
 * Discard, and the grid underneath showed the halved quantities with nothing
 * but an amber outline to say they had not happened yet — which reads as a
 * change that has already been made.
 *
 * What is protected here is the model under the fix: each op described on its
 * own, in the estimator's words, with the before value as well as the after,
 * and the ordering rules that say which ones can be decided alone.
 */

import { describe, expect, it } from "vitest";
import {
  dependenciesByTarget,
  describeBlockedAction,
  targetsConflict,
} from "@/lib/changeDependencies";
import { describeSheetOps, sheetOpTargetKey } from "@/lib/sheetDiff";
import { applySheetOps, type SheetOp } from "@/lib/sheetModel";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

const row = (id: string, description: string, qty: number): DraftGridRow => ({
  id,
  description,
  ledRetrofit: "LED Retrofit",
  qty,
  wattsBefore: 100,
  wattsAfter: 40,
  laborMinutes: 30,
  materialCost: 40,
  markupPct: 15,
  miscCost: 0,
  recyclingCost: 0,
  incentivePerFixture: 0,
  customFields: {},
  notes: "",
});

const SHEET = {
  internalLaborRate: 100,
  salesTaxPct: null,
  rows: [
    row("r1", "2x4 3-Lamp T8 Fluorescent Troffer", 10),
    row("r2", "2x2 Fluorescent Panel", 20),
  ],
  columns: [],
  additionalItems: [],
} as unknown as DraftPayload;

/** The request from the screenshot, reduced to two rows. */
const OPS: SheetOp[] = [
  { type: "set_sheet_field", field: "salesTaxPct", value: 18 },
  { type: "set_row_field", rowId: "r1", field: "qty", value: 5 },
  { type: "set_row_field", rowId: "r2", field: "qty", value: 10 },
  { type: "set_sheet_field", field: "internalLaborRate", value: 80 },
];
const IDS = ["a", "b", "c", "d"];

const described = () => describeSheetOps(SHEET, OPS, IDS);

// ---------------------------------------------------------------------------
// One item per change
// ---------------------------------------------------------------------------

describe("describeSheetOps", () => {
  it("gives every operation its own reviewable entry", () => {
    const changes = described();
    expect(changes).toHaveLength(OPS.length);
    expect(changes.map((c) => c.id)).toEqual(IDS);
  });

  it("names a row change by the field and the row the estimator can see", () => {
    const qty = described()[1];
    expect(qty.label).toBe('Qty on "2x4 3-Lamp T8 Fluorescent Troffer"');
    expect(qty.rowId).toBe("r1");
    expect(qty.kind).toBe("cell");
  });

  it("carries the value it is changing FROM, not only the new one", () => {
    // The whole complaint: a cell showing "5" with no sign of the 10 it
    // replaces is indistinguishable from a change already made.
    const [, first, second] = described();
    expect(first.before).toBe("10");
    expect(first.after).toBe("5");
    expect(second.before).toBe("20");
    expect(second.after).toBe("10");
  });

  it("names a project setting by its label, with its before and after", () => {
    const [tax] = described();
    expect(tax.label).toBe("Sales tax (%)");
    expect(tax.before).toBe("—");
    expect(tax.after).toBe("18");
    expect(tax.rowId).toBeNull();
    expect(tax.kind).toBe("setting");
  });

  it("describes a row being added and a row being removed as actions", () => {
    const ops: SheetOp[] = [
      { type: "add_row", rowId: "r9", values: { description: "Dumpster" } },
      { type: "remove_row", rowId: "r2" },
    ];
    const [added, removed] = describeSheetOps(SHEET, ops, ["x", "y"]);
    expect(added.kind).toBe("row-added");
    expect(added.label).toContain("Dumpster");
    expect(removed.kind).toBe("row-removed");
    expect(removed.label).toBe('Remove "2x2 Fluorescent Panel"');
  });

  it("still lists an operation that turns out to change nothing", () => {
    // Otherwise the count in the chat and the list under it disagree, and
    // the estimator looks for a change that was never drawn.
    const [none] = describeSheetOps(
      SHEET,
      [{ type: "set_row_field", rowId: "r1", field: "qty", value: 10 }],
      ["z"],
    );
    expect(none.kind).toBe("other");
    expect(none.label).toContain("no change");
  });

  it("describes each operation against the sheet as it stands, not as a running total", () => {
    // Two independent quantity changes must each report their own before —
    // describing op 3 after op 2 had been folded in would make the second
    // row's "before" the first row's "after".
    const changes = described();
    expect(changes[1].before).not.toBe(changes[2].before);
  });
});

// ---------------------------------------------------------------------------
// Accepting one leaves the others alone
// ---------------------------------------------------------------------------

describe("applying one operation at a time", () => {
  it("changes only what that operation names", () => {
    const after = applySheetOps(SHEET, [OPS[1]]);
    expect(after.rows?.[0].qty).toBe(5);
    // Untouched: the second row, the labour rate and the tax are still
    // waiting for their own decision.
    expect(after.rows?.[1].qty).toBe(20);
    expect(after.internalLaborRate).toBe(100);
    expect(after.salesTaxPct).toBeNull();
  });

  it("gets to the same sheet whether taken one by one or all at once", () => {
    const allAtOnce = applySheetOps(SHEET, OPS);
    const oneByOne = OPS.reduce(
      (sheet, op) => applySheetOps(sheet, [op]),
      SHEET,
    );
    expect(oneByOne.salesTaxPct).toBe(allAtOnce.salesTaxPct);
    expect(oneByOne.internalLaborRate).toBe(allAtOnce.internalLaborRate);
    expect(oneByOne.rows?.map((r) => r.qty)).toEqual(
      allAtOnce.rows?.map((r) => r.qty),
    );
  });
});

// ---------------------------------------------------------------------------
// Which decisions are independent
// ---------------------------------------------------------------------------

describe("sheetOpTargetKey and the ordering rules", () => {
  it("leaves four changes to four different things independent", () => {
    const links = dependenciesByTarget(OPS.map(sheetOpTargetKey));
    for (const link of links) {
      expect(link.requires).toEqual([]);
      expect(link.requiredBy).toEqual([]);
    }
  });

  it("ties two changes to the same cell together, later onto earlier", () => {
    const ops: SheetOp[] = [
      { type: "set_row_field", rowId: "r1", field: "qty", value: 5 },
      { type: "set_row_field", rowId: "r1", field: "qty", value: 7 },
    ];
    const links = dependenciesByTarget(ops.map(sheetOpTargetKey));
    expect(links[1].requires).toEqual([0]);
    expect(links[0].requiredBy).toEqual([1]);
  });

  it("ties a row's cells to the operation that adds the row", () => {
    const ops: SheetOp[] = [
      { type: "add_row", rowId: "r9" },
      { type: "set_row_field", rowId: "r9", field: "qty", value: 4 },
    ];
    const links = dependenciesByTarget(ops.map(sheetOpTargetKey));
    expect(links[1].requires).toEqual([0]);
  });

  it("does not confuse row 7 with row 70", () => {
    expect(targetsConflict("row:7", "row:70")).toBe(false);
    expect(targetsConflict("row:7", "row:7:qty")).toBe(true);
  });

  it("explains a blocked action in one sentence, or says nothing", () => {
    expect(describeBlockedAction("accept", [])).toBeNull();
    expect(describeBlockedAction("accept", ["Qty on row 1"])).toContain(
      "still pending",
    );
    expect(describeBlockedAction("discard", ["Qty on row 1"])).toContain(
      "Discard all",
    );
  });
});
