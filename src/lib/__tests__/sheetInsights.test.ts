/**
 * src/lib/__tests__/sheetInsights.test.ts
 *
 * What the form's chat says before anybody asks it anything.
 *
 * The customer's own words for what this surface is for were "you might have
 * forgotten the line item". These are the gaps where the arithmetic still
 * works and the answer is still wrong — the failures nobody notices until a
 * customer does. Two properties are worth pinning: a complete sheet must
 * produce NO insights (a panel that always complains is one nobody reads),
 * and every count quoted must come from the pricing engine rather than being
 * recounted here, or the panel and the quote will disagree.
 */

import { describe, expect, it } from "vitest";
import type { CalcSettings } from "@/lib/pricing";
import { defaultSheetColumns } from "@/lib/sheetColumns";
import { sheetInsights } from "@/lib/sheetInsights";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

const WORKSPACE: CalcSettings = {
  materialMarkupPct: 0.15,
  depositPct: 0.3,
  incentivePerWatt: 0.8,
  energyRatePerKwh: 0.123,
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: 0.1,
};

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
    rows: [row()],
    attachedFiles: [],
    ...over,
  };
}

const ids = (payload: DraftPayload, workspace = WORKSPACE) =>
  sheetInsights(payload, workspace).map((i) => i.id);

describe("sheetInsights", () => {
  it("says nothing about a sheet with nothing wrong with it", () => {
    expect(ids(sheet())).toEqual([]);
  });

  it("offers a way in on an empty sheet instead of a list of faults", () => {
    // A blank form has every "problem" at once, and naming them all would
    // be shouting at somebody who hasn't started.
    const out = sheetInsights(sheet({ rows: [] }), WORKSPACE);
    expect(out.map((i) => i.id)).toEqual(["sheet-empty"]);
    expect(out[0].tone).toBe("info");
  });

  it("ignores a row nobody has filled in yet", () => {
    // The grid always carries a blank trailing row; treating it as an
    // unpriced line would make the panel wrong on every sheet.
    const withBlank = sheet({
      rows: [row(), row({ id: "row-2", description: "", qty: 0 })],
    });
    expect(ids(withBlank)).toEqual([]);
  });

  it("counts the lines missing wattage, and says how many there are", () => {
    const out = sheetInsights(
      sheet({
        rows: [
          row(),
          row({ id: "row-2", wattsBefore: null, wattsAfter: null }),
          row({ id: "row-3", wattsBefore: null, wattsAfter: null }),
        ],
      }),
      WORKSPACE,
    );
    const insight = out.find((i) => i.id === "sheet-missing-wattage");
    expect(insight?.headline).toContain("**2 of 3**");
    expect(insight?.tone).toBe("warning");
  });

  it("treats a sheet with no wattage at all as the worse problem", () => {
    const out = sheetInsights(
      sheet({ rows: [row({ wattsBefore: null, wattsAfter: null })] }),
      WORKSPACE,
    );
    const insight = out.find((i) => i.id === "sheet-missing-wattage");
    expect(insight?.tone).toBe("problem");
    expect(insight?.detail).toMatch(/can't show a load reduction/i);
  });

  it("does not treat a delamped fixture as missing wattage", () => {
    // Zero after is a real measurement — the fixture is being removed.
    // Reading it as "unknown" would nag about a line that is complete.
    expect(ids(sheet({ rows: [row({ wattsAfter: 0 })] }))).toEqual([]);
  });

  it("flags zero material on a job that is supposed to supply it", () => {
    const out = sheetInsights(
      sheet({ rows: [row(), row({ id: "row-2", materialCost: 0 })] }),
      WORKSPACE,
    );
    const insight = out.find((i) => i.id === "sheet-zero-material");
    expect(insight?.headline).toContain("**1** of 2");
  });

  it("says nothing about material on a labour-only job", () => {
    // There is no material to be missing, so the same sheet is complete.
    const laborOnly = sheet({
      materialMode: "labor_only",
      rows: [row({ materialCost: 0 })],
    });
    expect(ids(laborOnly)).not.toContain("sheet-zero-material");
  });

  it("flags a labour rate of zero, and says what it costs", () => {
    const out = sheetInsights(sheet({ internalLaborRate: 0 }), WORKSPACE);
    const insight = out.find((i) => i.id === "sheet-no-labor-rate");
    expect(insight?.tone).toBe("problem");
    // The sheet's one row carries 30 minutes, all priced at nothing.
    expect(insight?.detail).toContain("1 line");
  });

  it("flags incentives switched on with nothing to apply", () => {
    const out = sheetInsights(
      sheet({ incentivesEnabled: true, incentivePerWatt: 0 }),
      { ...WORKSPACE, incentivePerWatt: 0 },
    );
    expect(out.map((i) => i.id)).toContain("sheet-incentives-no-rate");
  });

  it("stays quiet when the workspace default covers the incentive", () => {
    // Incentives on with no project rate is the normal case: the workspace
    // rate applies. Complaining about it would be wrong on most quotes.
    expect(ids(sheet({ incentivesEnabled: true }))).not.toContain(
      "sheet-incentives-no-rate",
    );
  });

  it("accepts a per-fixture rebate as the rate", () => {
    const out = sheetInsights(
      sheet({
        incentivesEnabled: true,
        incentivePerWatt: 0,
        rows: [row({ incentivePerFixture: 15 })],
      }),
      { ...WORKSPACE, incentivePerWatt: 0 },
    );
    expect(out.map((i) => i.id)).not.toContain("sheet-incentives-no-rate");
  });

  it("still reports what it can without the workspace rates", () => {
    // They arrive from a query, so the panel renders before they do. The
    // wattage count needs them; nothing else does.
    const out = sheetInsights(
      sheet({
        internalLaborRate: 0,
        rows: [row({ wattsBefore: null, wattsAfter: null })],
      }),
      null,
    );
    const seen = out.map((i) => i.id);
    expect(seen).toContain("sheet-no-labor-rate");
    expect(seen).not.toContain("sheet-missing-wattage");
  });

  it("gives every insight a unique id and something to read", () => {
    const out = sheetInsights(
      sheet({
        internalLaborRate: 0,
        incentivesEnabled: true,
        incentivePerWatt: 0,
        rows: [row({ materialCost: 0, wattsBefore: null, wattsAfter: null })],
      }),
      { ...WORKSPACE, incentivePerWatt: 0 },
    );
    expect(out.length).toBeGreaterThan(3);
    expect(new Set(out.map((i) => i.id)).size).toBe(out.length);
    for (const insight of out) {
      expect(insight.headline.trim(), insight.id).not.toBe("");
      expect(insight.detail.trim().length, insight.id).toBeGreaterThan(20);
    }
  });
});

describe("a line named like a credit that is actually a charge", () => {
  /** The real Q-00004 row: a rebate the customer is being billed for. */
  const q4 = () =>
    sheet({
      additionalItems: [
        {
          id: "a1",
          label: "Utility incentive/bonus eligible (by 9/30/25)",
          amount: 24349.65,
          notes: "",
        },
      ],
    });

  it("warns, naming the row and the amount it adds", () => {
    const out = sheetInsights(q4(), WORKSPACE);
    const found = out.find((i) => i.id.startsWith("sheet-credit-as-charge"));
    expect(found?.tone).toBe("warning");
    expect(found?.headline).toBe(
      "Utility incentive/bonus eligible (by 9/30/25) is a charge, not a credit",
    );
    expect(found?.detail).toBe(
      "Utility incentive/bonus eligible (by 9/30/25) adds $24,349.65 to the customer's total. Did you mean −$24,349.65?",
    );
  });

  it("never flips the sign — it only asks", () => {
    const payload = q4();
    const before = JSON.stringify(payload);
    sheetInsights(payload, WORKSPACE);
    expect(JSON.stringify(payload)).toBe(before);
    expect(payload.additionalItems[0].amount).toBe(24349.65);
  });

  it("says nothing when the credit is already negative", () => {
    const negative = sheet({
      additionalItems: [
        { id: "a1", label: "Lamp return credit", amount: -2796.96, notes: "" },
      ],
    });
    expect(ids(negative)).toEqual([]);
  });

  it("catches each of the words that mean money back", () => {
    for (const label of [
      "Utility incentive",
      "ComEd rebate",
      "Volume discount",
      "Return credit",
      "Material deduction",
      // Case and position don't matter.
      "PRE-PAY DISCOUNT applied at close",
    ]) {
      const out = ids(
        sheet({
          additionalItems: [{ id: "a1", label, amount: 100, notes: "" }],
        }),
      );
      expect(out, label).toContain("sheet-credit-as-charge:additional:a1");
    }
  });

  it("leaves an ordinary charge alone", () => {
    for (const label of ["Lift rental", "Permit fee", "Scaffolding", "Fuel"]) {
      expect(
        ids(
          sheet({
            additionalItems: [{ id: "a1", label, amount: 100, notes: "" }],
          }),
        ),
        label,
      ).toEqual([]);
    }
  });

  it("reads the words somebody typed on a budget's note", () => {
    // The four budget labels are fixed, so a credit can only be named in
    // the note — which is also what the quote prints beside the amount.
    const out = sheetInsights(
      sheet({
        equipmentBudget: 5000,
        equipmentBudgetNotes: "ComEd rebate advance",
      }),
      WORKSPACE,
    );
    const found = out.find(
      (i) => i.id === "sheet-credit-as-charge:budget:equipment",
    );
    expect(found?.headline).toBe(
      "Equipment Budget — ComEd rebate advance is a charge, not a credit",
    );
  });

  it("flags every offending row, not just the first", () => {
    const out = ids(
      sheet({
        dumpsterBudget: 800,
        dumpsterBudgetNotes: "less recycling credit",
        additionalItems: [
          { id: "a1", label: "Utility incentive", amount: 1000, notes: "" },
          { id: "a2", label: "Lift rental", amount: 500, notes: "" },
          { id: "a3", label: "Early-pay discount", amount: 250, notes: "" },
        ],
      }),
    );
    expect(out).toEqual([
      "sheet-credit-as-charge:budget:dumpster",
      "sheet-credit-as-charge:additional:a1",
      "sheet-credit-as-charge:additional:a3",
    ]);
  });
});

/**
 * Material billed twice.
 *
 * Project 12 carried a fixture schedule whose material came to $8,000 AND an
 * additional item reading "LED Retrofit Materials – 100 fixtures" at $8,000,
 * both inside the $52,100 subtotal. Every number was self-consistent and the
 * customer was quoted the same materials twice.
 */
describe("a job-wide charge that repeats the grid's material cost", () => {
  /** 100 fixtures at $80 material = $8,000, exactly project 12's shape. */
  const grid = [row({ id: "r1", qty: 100, materialCost: 80 })];

  it("warns when the amount matches the grid's material total", () => {
    const out = sheetInsights(
      sheet({
        rows: grid,
        additionalItems: [
          {
            id: "a1",
            label: "LED Retrofit Materials – 100 fixtures",
            amount: 8000,
            notes: "",
          },
        ],
      }),
      WORKSPACE,
    );
    const found = out.find((i) => i.id.startsWith("sheet-duplicate-material:"));
    expect(found?.tone).toBe("warning");
    expect(found?.headline).toBe("Material may be counted twice");
    expect(found?.detail).toBe(
      '"LED Retrofit Materials – 100 fixtures" ($8,000.00) is the same as the ' +
        "material cost already in the costing grid ($8,000.00). Check it is not " +
        "counted twice.",
    );
  });

  it("accepts a re-keyed figure a little off the computed one", () => {
    // $7,900 against $8,000 is 1.25% — the same number, typed by hand.
    expect(
      ids(
        sheet({
          rows: grid,
          additionalItems: [
            { id: "a1", label: "Materials", amount: 7900, notes: "" },
          ],
        }),
      ),
    ).toContain("sheet-duplicate-material:additional:a1");
  });

  it("leaves a charge that is merely similar in size alone", () => {
    // $8,500 is 6.25% out — a different cost that happens to be near it.
    expect(
      ids(
        sheet({
          rows: grid,
          additionalItems: [
            { id: "a1", label: "Scaffolding", amount: 8500, notes: "" },
          ],
        }),
      ),
    ).not.toContain("sheet-duplicate-material:additional:a1");
  });

  it("warns on a label named after a grid line, whatever the amount", () => {
    const out = sheetInsights(
      sheet({
        rows: grid,
        additionalItems: [
          {
            id: "a1",
            label: "LED Retrofit Kit, 40W — supply only",
            amount: 2500,
            notes: "",
          },
        ],
      }),
      WORKSPACE,
    );
    const found = out.find((i) => i.id.startsWith("sheet-duplicate-material:"));
    // Says what it matched and prints both figures, rather than claiming a
    // $2,500 line "is the same as" an $8,000 one.
    expect(found?.detail).toBe(
      '"LED Retrofit Kit, 40W — supply only" ($2,500.00) is named after a line ' +
        "already in the costing grid, whose material comes to $8,000.00. Check " +
        "it is not counted twice.",
    );
  });

  it("reads a budget's note, which is where the wording is typed", () => {
    expect(
      ids(
        sheet({
          rows: grid,
          miscCostsBudget: 8000,
          miscCostsNotes: "LED retrofit materials for the whole job",
        }),
      ),
    ).toContain("sheet-duplicate-material:budget:misc");
  });

  it("says nothing about an ordinary job-wide cost", () => {
    expect(
      ids(
        sheet({
          rows: grid,
          equipmentBudget: 1500,
          equipmentBudgetNotes: "Scissor lift, one week",
          additionalItems: [
            { id: "a1", label: "Permit fee", amount: 450, notes: "" },
          ],
        }),
      ).filter((id) => id.startsWith("sheet-duplicate-material:")),
    ).toEqual([]);
  });

  it("never fires on a labor-only job, where material is charged once", () => {
    // The grid charges no material on labor-only, so a materials line is the
    // ONLY place it is billed — correct, not duplicated.
    expect(
      ids(
        sheet({
          materialMode: "labor_only",
          rows: grid,
          additionalItems: [
            {
              id: "a1",
              label: "LED Retrofit Materials",
              amount: 8000,
              notes: "",
            },
          ],
        }),
      ).filter((id) => id.startsWith("sheet-duplicate-material:")),
    ).toEqual([]);
  });

  it("does not fire when the grid has no material cost at all", () => {
    expect(
      ids(
        sheet({
          rows: [row({ id: "r1", qty: 100, materialCost: 0 })],
          additionalItems: [
            { id: "a1", label: "Materials", amount: 8000, notes: "" },
          ],
        }),
      ).filter((id) => id.startsWith("sheet-duplicate-material:")),
    ).toEqual([]);
  });

  it("never adjusts the amount it warns about", () => {
    const payload = sheet({
      rows: grid,
      additionalItems: [
        { id: "a1", label: "Materials", amount: 8000, notes: "" },
      ],
    });
    const before = JSON.stringify(payload);
    sheetInsights(payload, WORKSPACE);
    expect(JSON.stringify(payload)).toBe(before);
  });

  it("flags each offending line separately", () => {
    expect(
      ids(
        sheet({
          rows: grid,
          additionalItems: [
            { id: "a1", label: "Materials", amount: 8000, notes: "" },
            {
              id: "a2",
              label: "LED Retrofit Kit, 40W",
              amount: 900,
              notes: "",
            },
            { id: "a3", label: "Parking", amount: 120, notes: "" },
          ],
        }),
      ).filter((id) => id.startsWith("sheet-duplicate-material:")),
    ).toEqual([
      "sheet-duplicate-material:additional:a1",
      "sheet-duplicate-material:additional:a2",
    ]);
  });
});

describe("a material cost that looks like it already carries the markup", () => {
  /**
   * The reported project, as it is actually stored. Its Material Cost column
   * is the previous version's Material Sell column, pasted one across:
   * 100 → 115, 72 → 82.80, 115 → 132.25, 175 → 201.25, 60 → 69. Both the
   * grid and the quote marked those up again and agreed with each other
   * perfectly, so no total could give it away — the only trace left is that
   * $132.25 is exactly $115 plus its own 15%.
   */
  const PASTED_SELL = [
    row({ id: "r1", description: "2x4 3-Lamp T8", qty: 10, materialCost: 115 }),
    row({ id: "r2", description: "2x2 Panel", qty: 20, materialCost: 82.8 }),
    row({ id: "r3", description: "4-Lamp T8", qty: 15, materialCost: 132.25 }),
    row({ id: "r4", description: "MH High-Bay", qty: 8, materialCost: 201.25 }),
    row({ id: "r5", description: "T8 Strip", qty: 12, materialCost: 69 }),
  ].map((r) => ({ ...r, markupPct: 15 }));

  it("asks about the sheet the markup was pasted into", () => {
    const out = sheetInsights(sheet({ rows: PASTED_SELL }), WORKSPACE);
    const found = out.find((i) => i.id === "sheet-cost-looks-like-sell");
    expect(found).toBeDefined();
    expect(found?.tone).toBe("warning");
    // Names the row and the one it matches, so it can be checked by eye.
    expect(found?.detail).toContain("4-Lamp T8");
    expect(found?.detail).toContain("$132.25");
    expect(found?.detail).toContain("2x4 3-Lamp T8");
    expect(found?.detail).toContain("$115.00");
  });

  it("asks once about the sheet, not once per row", () => {
    const out = sheetInsights(sheet({ rows: PASTED_SELL }), WORKSPACE);
    expect(
      out.filter((i) => i.id === "sheet-cost-looks-like-sell"),
    ).toHaveLength(1);
  });

  it("says plainly that it might be a coincidence", () => {
    // It cannot prove anything — a sheet with a $100 fixture and a $115 one
    // at 15% trips it too — so it must not read as a finding.
    const out = sheetInsights(sheet({ rows: PASTED_SELL }), WORKSPACE);
    const found = out.find((i) => i.id === "sheet-cost-looks-like-sell");
    expect(found?.detail).toMatch(/coincidence/i);
    expect(found?.detail).toMatch(/only worth a look/i);
  });

  it("stays quiet on a sheet whose costs are unrelated to each other", () => {
    expect(
      ids(
        sheet({
          rows: [
            row({ id: "r1", materialCost: 40, markupPct: 15 }),
            row({ id: "r2", materialCost: 137, markupPct: 15 }),
            row({ id: "r3", materialCost: 512, markupPct: 15 }),
          ],
        }),
      ),
    ).not.toContain("sheet-cost-looks-like-sell");
  });

  it("does not read two identically-priced lines as cost and sell", () => {
    // At 0% markup a sell price IS its cost, so without the markup guard
    // every pair of lines that cost the same would be flagged.
    expect(
      ids(
        sheet({
          rows: [
            row({ id: "r1", materialCost: 80, markupPct: 0 }),
            row({ id: "r2", materialCost: 80, markupPct: 0 }),
          ],
        }),
      ),
    ).not.toContain("sheet-cost-looks-like-sell");
  });

  it("tolerates a few percent, so a rounded paste still trips it", () => {
    expect(
      ids(
        sheet({
          rows: [
            row({ id: "r1", materialCost: 100, markupPct: 15 }),
            // 115 rounded off to a round number by whoever pasted it.
            row({ id: "r2", materialCost: 114, markupPct: 15 }),
          ],
        }),
      ),
    ).toContain("sheet-cost-looks-like-sell");
  });

  it("is not tripped by a figure that is merely in the same region", () => {
    expect(
      ids(
        sheet({
          rows: [
            row({ id: "r1", materialCost: 100, markupPct: 15 }),
            row({ id: "r2", materialCost: 125, markupPct: 15 }),
          ],
        }),
      ),
    ).not.toContain("sheet-cost-looks-like-sell");
  });

  it("counts the rows it does not spell out", () => {
    const rows = [100, 115, 132.25, 152.09, 174.9].map((cost, i) =>
      row({
        id: `r${i}`,
        description: `Line ${i}`,
        materialCost: cost,
        markupPct: 15,
      }),
    );
    const found = sheetInsights(sheet({ rows }), WORKSPACE).find(
      (i) => i.id === "sheet-cost-looks-like-sell",
    );
    expect(found?.headline).toContain("**4**");
    expect(found?.detail).toContain("and 1 more");
  });

  it("says nothing on a labor-only job, where no material is charged", () => {
    expect(
      ids(sheet({ materialMode: "labor_only", rows: PASTED_SELL })),
    ).not.toContain("sheet-cost-looks-like-sell");
  });

  it("leaves the sheet exactly as it found it", () => {
    const payload = sheet({ rows: PASTED_SELL });
    const before = JSON.stringify(payload);
    sheetInsights(payload, WORKSPACE);
    expect(JSON.stringify(payload)).toBe(before);
  });
});
