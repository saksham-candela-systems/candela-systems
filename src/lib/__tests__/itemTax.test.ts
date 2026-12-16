/**
 * Item-level sales tax — the agreed rules, end to end through the pure layer:
 *   - taxable = each fixture row's MATERIAL selling amount (cost × (1+markup) × qty)
 *   - project-level charges (budgets, extra items) taxed at the default, floored at 0
 *   - tax BEFORE incentives/bonus; each tax rounded to the cent; total = Σ
 *   - legacy ("project") mode unchanged
 * Synthetic data only.
 */

import { describe, expect, it } from "vitest";
import {
  computeItemTax,
  effectiveRowTaxPct,
  parseTaxRatePct,
  rowTaxError,
} from "@/lib/itemTax";
import {
  type CalcLineItem,
  type CalcSettings,
  computeQuote,
} from "@/lib/pricing";
import {
  evaluateSheetRow,
  itemTaxColumns,
  parseTaxCell,
  readCell,
  TAX_AMOUNT_COLUMN_KEY,
  TAX_RATE_COLUMN_KEY,
  withItemTaxColumns,
  defaultSheetColumns,
  writeCell,
  type SheetRow,
} from "@/lib/sheetColumns";
import {
  applySheetOps,
  projectLineItems,
  SheetOpError,
  sheetTaxErrors,
} from "@/lib/sheetModel";
import { buildSummaryFinance } from "@/lib/summaryRows";
import { DEFAULT_SUMMARY_OPTIONS } from "@/lib/summaryOptions";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";
import { restoredRowFromLineItem } from "@/services/db/projectIntakeService";
import {
  CLONE_COPIED_LINE_ITEM_FIELDS,
  CLONE_COPIED_PROJECT_FIELDS,
} from "@/services/db/cloneProjectRules";
import {
  sheetOpsForProposal,
  validateAndRepairOps,
} from "@/services/ai/lumenProposer";
import type { PendingOp } from "@/lib/pendingOps";

const SETTINGS: CalcSettings = {
  materialMarkupPct: 0,
  depositPct: 0.3,
  incentivePerWatt: 0.8,
  energyRatePerKwh: 0.12,
  annualOperatingHours: 4000,
  madeInIllinoisBonusPct: 0.1,
};

/** A fixture line whose whole amount is material sell (no labor/misc/recycling). */
const line = (
  amount: number,
  tax: Partial<Pick<CalcLineItem, "taxChoice" | "taxRatePct">> = {},
  extra: Partial<CalcLineItem> = {},
): CalcLineItem => ({
  kind: "fixture",
  qty: 1,
  materialCostPer: amount,
  materialMarkupPct: 0,
  laborCostPer: 0,
  recyclingCostPer: 0,
  miscCostPer: 0,
  ...tax,
  ...extra,
});

const ABC = (): CalcLineItem[] => [
  line(1000),
  line(500, { taxChoice: "custom", taxRatePct: "5" }),
  line(300, { taxChoice: "none" }),
];

const item = (pct: number | string | null) => ({
  ...SETTINGS,
  salesTaxPct: pct,
  taxMode: "item" as const,
});

describe("item-level tax — worked example", () => {
  it("A inherit 8%, B custom 5%, C none → $105 tax, $1,905 total", () => {
    const q = computeQuote(ABC(), item(8));
    expect(q.subtotal).toBe(1800);
    expect(q.salesTax).toBe(105);
    expect(q.net).toBe(1905);
    expect(
      q.lineCalcs.map((l) => (l.kind === "fixture" ? l.tax : null)),
    ).toEqual([80, 25, 0]);
    expect(q.itemTax?.mixedRates).toBe(true);
  });

  it("1. default 8% → 10% changes only the inheriting row", () => {
    const q = computeQuote(ABC(), item(10));
    expect(
      q.lineCalcs.map((l) => (l.kind === "fixture" ? l.tax : null)),
    ).toEqual([100, 25, 0]);
    expect(q.salesTax).toBe(125);
    expect(q.net).toBe(1925);
  });

  it("2. B from custom to default at 10% → $50", () => {
    const items = ABC();
    items[1] = { ...items[1], taxChoice: null };
    const q = computeQuote(items, item(10));
    const b = q.lineCalcs[1];
    expect(b.kind === "fixture" && b.tax).toBe(50);
  });

  it("3. No tax stays $0 whatever the default", () => {
    for (const pct of [0, 8, 10, 25]) {
      const c = computeQuote(ABC(), item(pct)).lineCalcs[2];
      expect(c.kind === "fixture" && c.tax).toBe(0);
    }
  });

  it("4. explicit custom 0% never reverts to the default", () => {
    const q = computeQuote(
      [line(1000, { taxChoice: "custom", taxRatePct: "0" })],
      item(10),
    );
    expect(q.salesTax).toBe(0);
    expect(effectiveRowTaxPct("custom", 0, 10)).toBe(0);
    // ...and survives the sheet projection as custom 0, not null/default.
    const proj = projectLineItems(
      sheet([row({ taxChoice: "custom", taxRatePct: 0 })]),
    );
    expect(proj[0].taxChoice).toBe("custom");
    expect(proj[0].taxRatePct).toBe("0");
  });
});

describe("5. taxable base is the material selling amount only", () => {
  it("labor, misc and recycling are not taxed; markup and qty are", () => {
    const q = computeQuote(
      [
        line(
          100,
          {},
          {
            qty: 3,
            materialMarkupPct: 0.25,
            laborCostPer: 40,
            miscCostPer: 10,
            recyclingCostPer: 5,
          },
        ),
      ],
      item(10),
    );
    // material sell 125 × 3 = 375 → 37.50
    expect(q.salesTax).toBe(37.5);
    expect(q.subtotal).toBe((125 + 40 + 10 + 5) * 3);
    expect(q.net).toBe(q.subtotal + 37.5);
  });

  it("re-pricing never compounds: tax is not inside unit prices or subtotal", () => {
    const once = computeQuote(ABC(), item(8));
    const again = computeQuote(ABC(), item(8));
    expect(again.subtotal).toBe(once.subtotal);
    expect(again.net).toBe(once.net);
    const projected = projectLineItems(sheet([row({ materialCost: 100 })]));
    expect(projected[0].materialCostPer).toBe("100");
  });
});

describe("10. rounding", () => {
  it("row taxes are rounded per row and sum exactly to the total", () => {
    // 3 × $3.35 at 10% = 0.335 each → 0.34 each (half-up), total 1.02
    const items = [line(3.35), line(3.35), line(3.35)];
    const q = computeQuote(items, item(10));
    const rowTaxes = q.lineCalcs.map((l) => (l.kind === "fixture" ? l.tax : 0));
    expect(rowTaxes).toEqual([0.34, 0.34, 0.34]);
    expect(q.salesTax).toBe(1.02);
    const many = computeItemTax(
      Array.from({ length: 17 }, (_, i) => ({
        taxable: 12.345 + i * 0.111,
        choice: "custom",
        customPct: "8.875",
      })),
      0,
      8,
    );
    const sum = many.lines.reduce(
      (s, l) => Math.round((s + l.tax) * 100) / 100,
      0,
    );
    expect(sum).toBe(many.totalTax);
  });
});

describe("11. incentives, bonus and project-level charges", () => {
  it("tax is before incentives and bonus; they come off after", () => {
    const items = [
      line(1000, {}, { wattsBefore: 100, wattsAfter: 40, qty: 1 }),
    ];
    const q = computeQuote(items, item(10));
    // watt incentive 60 × 0.8 = 48, bonus 4.8
    expect(q.salesTax).toBe(100);
    expect(q.net).toBeCloseTo(1000 - 48 - 4.8 + 100, 6);
  });

  it("budgets/extra items are taxed at the default; credits reduce but never below 0", () => {
    const equipment = (p: number): CalcLineItem => ({
      kind: "equipment",
      qty: 1,
      unitPrice: p,
    });
    const q = computeQuote(
      [line(1000, { taxChoice: "none" }), equipment(200), equipment(-50)],
      item(10),
    );
    expect(q.itemTax?.otherChargesTaxable).toBe(150);
    expect(q.salesTax).toBe(15);
    const neg = computeQuote([line(100), equipment(-500)], item(10));
    expect(neg.itemTax?.otherChargesTax).toBe(0);
    expect(neg.salesTax).toBe(10);
    expect(neg.net).toBe(100 - 500 + 10);
  });

  it("a zero taxable row produces $0 tax", () => {
    const q = computeQuote([line(0)], item(10));
    expect(q.salesTax).toBe(0);
  });
});

describe("12. legacy projects keep their totals", () => {
  it("no taxMode / 'project' mode is the old after-incentives calculation", () => {
    const items = [
      line(
        1000,
        { taxChoice: "none" },
        { wattsBefore: 100, wattsAfter: 40, laborCostPer: 200 },
      ),
    ];
    const legacy = computeQuote(items, { ...SETTINGS, salesTaxPct: 10 });
    const explicit = computeQuote(items, {
      ...SETTINGS,
      salesTaxPct: 10,
      taxMode: "project",
    });
    // (1200 − 48 − 4.8) × 10% — the row's "none" is ignored in legacy mode.
    expect(legacy.salesTax).toBe(114.72);
    expect(explicit.net).toBe(legacy.net);
    expect(legacy.itemTax).toBeNull();
  });

  it("a sheet with no taxMode never reports row tax errors", () => {
    expect(
      sheetTaxErrors({
        rows: [
          row({ taxChoice: "custom", taxRatePct: "abc" }),
        ] as DraftGridRow[],
      }),
    ).toEqual([]);
  });
});

describe("9. validation", () => {
  it("accepts decimals and explicit 0; rejects negative, junk, non-finite, > 100, blank custom", () => {
    expect(parseTaxRatePct("8.25")).toEqual({ ok: true, value: 8.25 });
    expect(parseTaxRatePct(0)).toEqual({ ok: true, value: 0 });
    expect(parseTaxRatePct("5%")).toEqual({ ok: true, value: 5 });
    for (const bad of [
      "-1",
      -0.5,
      "abc",
      "1e400",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "101",
      "",
      null,
      "8.2.5",
    ]) {
      expect(parseTaxRatePct(bad as never).ok).toBe(false);
    }
    expect(rowTaxError("custom", "abc")).toMatch(/number/);
    expect(rowTaxError("custom", "")).toMatch(/Enter a tax rate/);
    expect(rowTaxError("default", "abc")).toBeNull();
  });

  it("an invalid custom rate is flagged — never no-tax, never the default", () => {
    const r = computeItemTax(
      [{ taxable: 100, choice: "custom", customPct: "abc" }],
      0,
      10,
    );
    expect(r.invalidCount).toBe(1);
    expect(r.lines[0].invalid).toBe(true);
    expect(effectiveRowTaxPct("custom", "abc", 10)).toBeNull();
    const errors = sheetTaxErrors({
      taxMode: "item",
      rows: [row({ taxChoice: "custom", taxRatePct: "-3" })] as DraftGridRow[],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].index).toBe(0);
  });

  it("server-side sheet ops reject bad rates and bad choices", () => {
    const s = sheet([row({})]);
    expect(() =>
      applySheetOps(s, [
        {
          type: "set_row_field",
          rowId: "r1",
          field: "taxRatePct",
          value: "-2",
        },
      ]),
    ).toThrow(SheetOpError);
    expect(() =>
      applySheetOps(s, [
        {
          type: "set_row_field",
          rowId: "r1",
          field: "taxChoice",
          value: "half",
        },
      ]),
    ).toThrow(SheetOpError);
    expect(() =>
      applySheetOps(s, [
        { type: "set_sheet_field", field: "taxMode", value: "weird" },
      ]),
    ).toThrow(SheetOpError);
    const ok = applySheetOps(s, [
      { type: "set_row_field", rowId: "r1", field: "taxRatePct", value: "0" },
      {
        type: "set_row_field",
        rowId: "r1",
        field: "taxChoice",
        value: "custom",
      },
    ]);
    expect(ok.rows[0].taxChoice).toBe("custom");
    expect(ok.rows[0].taxRatePct).toBe(0);
  });
});

// ─── Sheet / grid helpers ───────────────────────────────────────────────────

function row(p: Partial<DraftGridRow>): DraftGridRow {
  return {
    id: "r1",
    description: "Troffer",
    ledRetrofit: "",
    qty: 1,
    wattsBefore: null,
    wattsAfter: null,
    laborMinutes: 0,
    materialCost: 0,
    markupPct: 0,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
    ...p,
  };
}

function sheet(
  rows: DraftGridRow[],
  extra: Partial<DraftPayload> = {},
): DraftPayload {
  return {
    projectName: "Synthetic",
    customer: "Test Co",
    estimatorName: "",
    estimatorEmail: "",
    address: "1 Main",
    buildingUnit: "",
    city: "Chicago",
    state: "IL",
    postalCode: "",
    country: "United States",
    internalLaborRate: 100,
    materialMode: "material_supply",
    incentivesEnabled: false,
    incentiveAmount: 0,
    incentiveProgramName: "",
    energyRatePerKwh: null,
    annualOperatingHours: null,
    incentivePerWatt: null,
    salesTaxPct: 8,
    taxMode: "item",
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
    rows,
    attachedFiles: [],
    ...extra,
  } as DraftPayload;
}

describe("6/7/8. persistence, duplication, bulk cell values", () => {
  it("projection → line items → restored row keeps each choice", () => {
    const rows = [
      row({ id: "a" }),
      row({ id: "b", taxChoice: "custom", taxRatePct: 5 }),
      row({ id: "c", taxChoice: "none" }),
    ];
    const projected = projectLineItems(sheet(rows));
    expect(projected.map((p) => [p.taxChoice, p.taxRatePct])).toEqual([
      [null, null],
      ["custom", "5"],
      ["none", null],
    ]);
    const restored = projected.map((p, i) =>
      restoredRowFromLineItem(
        { ...p, id: i + 1, customFields: p.customFields },
        100,
      ),
    );
    expect(restored.map((r) => r.taxChoice ?? "default")).toEqual([
      "default",
      "custom",
      "none",
    ]);
    expect(restored[1].taxRatePct).toBe("5");
  });

  it("clone copies tax mode and each line's choice + rate", () => {
    expect(CLONE_COPIED_PROJECT_FIELDS).toContain("taxMode");
    expect(CLONE_COPIED_LINE_ITEM_FIELDS).toContain("taxChoice");
    expect(CLONE_COPIED_LINE_ITEM_FIELDS).toContain("taxRatePct");
  });

  it("Sales tax cells round-trip through copy/paste/fill (readCell → writeCell)", () => {
    const [rate] = itemTaxColumns();
    for (const r of [
      { taxChoice: "default" as const },
      { taxChoice: "none" as const },
      { taxChoice: "custom" as const, taxRatePct: 8.25 },
      { taxChoice: "custom" as const, taxRatePct: 0 },
    ]) {
      const src = row(r) as SheetRow;
      const pasted = writeCell(row({}) as SheetRow, rate, readCell(src, rate));
      expect(pasted.taxChoice).toBe(r.taxChoice);
      if (r.taxChoice === "custom")
        expect(Number(pasted.taxRatePct)).toBe(r.taxRatePct);
    }
    expect(parseTaxCell("No tax").taxChoice).toBe("none");
    expect(parseTaxCell("Default (8%)").taxChoice).toBe("default");
    expect(parseTaxCell("").taxChoice).toBe("default");
    expect(parseTaxCell("abc")).toEqual({
      taxChoice: "custom",
      taxRatePct: "abc",
    });
  });

  it("tax columns sit right after Subtotal", () => {
    const cols = withItemTaxColumns(defaultSheetColumns());
    const i = cols.findIndex((c) => c.role === "subtotal");
    expect(cols[i + 1].key).toBe(TAX_RATE_COLUMN_KEY);
    expect(cols[i + 2].key).toBe(TAX_AMOUNT_COLUMN_KEY);
  });
});

describe("13. preview, quote and summary agree", () => {
  it("grid Tax amount equals the quote's per-line tax and total", () => {
    const rows = [
      row({
        id: "a",
        qty: 7,
        materialCost: 33.33,
        markupPct: 17,
        laborMinutes: 30,
      }),
      row({
        id: "b",
        qty: 3,
        materialCost: 12.5,
        markupPct: 15,
        taxChoice: "custom",
        taxRatePct: "8.875",
      }),
      row({ id: "c", qty: 2, materialCost: 99, taxChoice: "none" }),
    ];
    const s = sheet(rows, { salesTaxPct: 6.25, equipmentBudget: 250 });
    const cols = withItemTaxColumns(s.columns);
    const ctx = {
      laborRate: 100,
      isLaborOnly: false,
      incentivesEnabled: false,
      defaultTaxPct: 6.25,
    };
    const gridTaxes = rows.map(
      (r) =>
        evaluateSheetRow(cols, r as SheetRow, ctx).values[
          TAX_AMOUNT_COLUMN_KEY
        ],
    );
    const q = computeQuote(projectLineItems(s) as never, {
      ...SETTINGS,
      salesTaxPct: 6.25,
      taxMode: "item",
    });
    const quoteTaxes = q.lineCalcs
      .filter((l) => l.kind === "fixture")
      .map((l) => (l.kind === "fixture" ? l.tax : 0));
    expect(gridTaxes).toEqual(quoteTaxes);
    expect(q.salesTax).toBe(
      Math.round(
        (quoteTaxes.reduce((a, b) => a + b, 0) +
          (q.itemTax?.otherChargesTax ?? 0)) *
          100,
      ) / 100,
    );
  });

  it("mixed rates print 'Sales tax' with a by-rate breakdown, not one project %", () => {
    const q = computeQuote(ABC(), item(8));
    const { rows } = buildSummaryFinance({
      presentation: {
        options: { ...DEFAULT_SUMMARY_OPTIONS },
        labels: {},
        customRows: [],
      },
      isTurnkey: true,
      summary: q,
      incentivePerWatt: 0.8,
      madeInIllinoisBonusPct: 0.1,
      depositPct: 0.3,
      formatCurrency: (n) => `$${n.toFixed(2)}`,
      formatCredit: (n) => `(${n.toFixed(2)})`,
    });
    const tax = rows.find((r) => r.key === "salesTax");
    expect(tax?.label).toBe("Sales tax");
    expect(tax?.note).toContain("8% of");
    expect(tax?.note).toContain("5% of");
  });
});

describe("14. Lumen edits row tax through the validated proposal flow", () => {
  const FIXTURES = [
    {
      id: 1,
      description: "Troffer",
      ledRetrofit: null,
      kind: "fixture",
      qty: 4,
      taxChoice: null,
      taxRatePct: null,
    },
  ];
  const current = (taxMode: string) => ({ salesTaxPct: 8, taxMode });

  it("refused on a legacy (project-wide) tax project", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "set_line_tax",
          lineItemId: 1,
          lineDescription: "Troffer",
          taxChoice: "none",
        },
      ],
      FIXTURES,
      false,
      undefined,
      current("project"),
      "sheet",
    );
    expect(ops).toEqual([]);
    expect(warnings.join(" ")).toMatch(/item-level/);
  });

  it("invalid custom rate is refused, never staged as no tax", () => {
    const { ops } = validateAndRepairOps(
      [
        {
          type: "set_line_tax",
          lineItemId: 1,
          lineDescription: "Troffer",
          taxChoice: "custom",
          taxRatePct: -4,
        },
      ],
      FIXTURES,
      false,
      undefined,
      current("item"),
      "sheet",
    );
    expect(ops).toEqual([]);
  });

  it("a valid custom rate becomes sheet ops that apply cleanly", async () => {
    const { ops } = validateAndRepairOps(
      [
        {
          type: "set_line_tax",
          lineItemId: 1,
          lineDescription: "Troffer",
          taxChoice: "custom",
          taxRatePct: 5.5,
        },
      ],
      FIXTURES,
      false,
      undefined,
      current("item"),
      "sheet",
    );
    expect(ops).toHaveLength(1);
    const { sheetOps, warnings } = await sheetOpsForProposal(
      ops as PendingOp[],
      {
        rowIdFor: new Map([[1, "r1"]]),
        laborRate: 100,
      },
    );
    expect(warnings).toEqual([]);
    const next = applySheetOps(sheet([row({})]), sheetOps);
    expect(next.rows[0].taxChoice).toBe("custom");
    expect(next.rows[0].taxRatePct).toBe(5.5);
  });
});
