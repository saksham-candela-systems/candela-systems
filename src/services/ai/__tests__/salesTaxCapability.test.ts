/**
 * src/services/ai/__tests__/salesTaxCapability.test.ts
 *
 * "Change the sales tax to 18%" has to actually change the sales tax.
 *
 * It did not. The field arrived with the rest of the pricing inputs but
 * nothing told Lumen it existed, so the model reached for a name it invented
 * (`salesTaxRate`), the whitelist refused it by listing the eight fields it
 * does know, and the estimator was told — in the middle of an otherwise
 * successful reply — that the number they had just been shown on the form
 * could not be changed.
 *
 * The path is traced end to end here, because each half passing on its own is
 * how it got into that state: the op has to survive validation, turn into a
 * sheet operation, and land on the payload as a percentage rather than a
 * fraction.
 */

import { describe, expect, it } from "vitest";
import { applySheetOps } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";
import { describePendingOp, type PendingOp } from "@/lib/pendingOps";
import {
  sheetOpsForProposal,
  validateAndRepairOps,
} from "@/services/ai/lumenProposer";

const FIXTURES = [
  {
    id: 24,
    description: "2x4 3-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W",
    kind: "fixture",
    qty: 212,
    wattsBefore: 96,
    wattsAfter: 40,
  },
];

const CURRENT = {
  incentivePerWatt: 0.8,
  incentivesEnabled: false,
  incentiveAmount: null,
  incentiveProgramName: null,
  marginTargetPct: 20,
  internalLaborRate: 100,
  salesTaxPct: null,
};

const repair = (raw: unknown[], surface: "sheet" | "proposal" = "sheet") =>
  validateAndRepairOps(raw, FIXTURES, false, undefined, CURRENT, surface);

const taxOp = (newValue: unknown) => ({
  type: "set_project_field",
  field: "salesTaxPct",
  newValue,
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe("set_project_field accepts the sales tax rate", () => {
  it("stages it on the costing form", () => {
    const { ops, warnings } = repair([taxOp(18)]);
    expect(warnings).toEqual([]);
    expect(ops).toEqual([
      {
        type: "set_project_field",
        field: "salesTaxPct",
        label: "sales tax",
        oldValue: null,
        newValue: 18,
      },
    ]);
  });

  it("stages it on the quote too", () => {
    const { ops } = repair([taxOp(8.25)], "proposal");
    expect(ops).toHaveLength(1);
  });

  it("reads 10.5 as 10.5%, not as a fraction and not as 1050%", () => {
    const { ops } = repair([taxOp(10.5)]);
    expect(
      (ops[0] as Extract<PendingOp, { type: "set_project_field" }>).newValue,
    ).toBe(10.5);
  });

  it("reports the rate the job is on now, so the review can say what changed", () => {
    const { ops } = validateAndRepairOps(
      [taxOp(18)],
      FIXTURES,
      false,
      undefined,
      { ...CURRENT, salesTaxPct: 10.5 },
      "sheet",
    );
    expect(
      (ops[0] as Extract<PendingOp, { type: "set_project_field" }>).oldValue,
    ).toBe(10.5);
  });

  it("takes null as 'no sales tax on this job'", () => {
    const { ops, warnings } = repair([taxOp(null)]);
    expect(warnings).toEqual([]);
    expect(
      (ops[0] as Extract<PendingOp, { type: "set_project_field" }>).newValue,
    ).toBeNull();
  });

  it("refuses a rate the pricing engine would refuse to apply", () => {
    for (const bad of [-5, 150]) {
      const { ops, warnings } = repair([taxOp(bad)]);
      expect(ops).toEqual([]);
      expect(warnings.length).toBeGreaterThan(0);
    }
  });

  it("still refuses a field nobody has heard of", () => {
    const { ops, warnings } = repair([
      { type: "set_project_field", field: "salesTaxRate", newValue: 18 },
    ]);
    expect(ops).toEqual([]);
    // And the refusal now lists sales tax as something it CAN do, so the
    // model's next attempt has the right name in front of it.
    expect(warnings.join(" ")).toContain("salesTaxPct");
  });

  it("describes the change in words the estimator can check", () => {
    const { ops } = repair([taxOp(18)]);
    expect(describePendingOp(ops[0])).toContain("18%");
  });
});

// ---------------------------------------------------------------------------
// …all the way onto the sheet
// ---------------------------------------------------------------------------

describe("the staged rate reaches the costing sheet", () => {
  const sheet = {
    salesTaxPct: null,
    rows: [],
    columns: [],
    additionalItems: [],
  } as unknown as DraftPayload;

  const toSheetOps = async (newValue: unknown) => {
    const { ops } = repair([taxOp(newValue)]);
    const { sheetOps, warnings } = await sheetOpsForProposal(ops, {
      rowIdFor: new Map(),
      laborRate: 100,
    });
    return { sheetOps, warnings };
  };

  it("turns into a sheet operation rather than a database write", async () => {
    const { sheetOps, warnings } = await toSheetOps(18);
    // A capability that reached for the database on this surface throws, and
    // the throw lands in `warnings` — an empty list is the proof it emitted
    // a sheet op instead.
    expect(warnings).toEqual([]);
    expect(sheetOps).toEqual([
      { type: "set_sheet_field", field: "salesTaxPct", value: 18 },
    ]);
  });

  it("is a proposal the form can actually stage — sheetOps is not empty", async () => {
    // The symptom when this was broken: the chat said "changes staged" and
    // no banner ever appeared, because nothing survived to stage.
    const { sheetOps } = await toSheetOps(18);
    expect(sheetOps.length).toBeGreaterThan(0);
  });

  it("lands on the payload as the percentage that was asked for", async () => {
    const { sheetOps } = await toSheetOps(18);
    expect(applySheetOps(sheet, sheetOps).salesTaxPct).toBe(18);
  });

  it("clears the rate when the change was 'no tax'", async () => {
    const taxed = { ...sheet, salesTaxPct: 10.5 } as DraftPayload;
    const { sheetOps } = await toSheetOps(null);
    expect(applySheetOps(taxed, sheetOps).salesTaxPct).toBeNull();
  });
});
