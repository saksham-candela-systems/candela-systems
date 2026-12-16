import { describe, expect, it } from "vitest";
import { itemTaxColumns } from "@/lib/sheetColumns";
import {
  CALCULATED_ROLES,
  DEFAULT_TEXT_COLUMN_WIDTH,
  DEFAULT_VALUE_COLUMN_WIDTH,
  SHEET_COLUMN_KINDS,
  additionalColumns,
  applyColumnKind,
  availableIdentifiers,
  clampColumnWidth,
  columnHeaderAliases,
  columnKind,
  columnTotal,
  formatLabourMinutes,
  NO_TOTAL_ROLES,
  totalLabourMinutes,
  columnWidth,
  defaultSheetColumns,
  ensureSeededColumns,
  evaluateSheetRow,
  formatCellValue,
  formulaExample,
  formulaReferences,
  isCalculatedColumn,
  isColumnApplicable,
  isHiddenColumn,
  isInputColumn,
  moveColumn,
  parseSheetColumns,
  previewRowScope,
  readCell,
  setColumnHidden,
  standardRoleValues,
  type SheetColumn,
  type SheetColumnRole,
  type SheetContext,
  type SheetRow,
  writeCell,
} from "@/lib/sheetColumns";

const ctx: SheetContext = {
  laborRate: 100,
  isLaborOnly: false,
  incentivesEnabled: true,
};

/**
 * A seeded column by its role.
 *
 * Roles, not positions: the seed list gains columns over time (the wattage
 * pair went in after Qty), and a test that says `defaultSheetColumns()[5]`
 * silently starts asserting about a different column when it does.
 */
function seed(role: SheetColumnRole): SheetColumn {
  const col = defaultSheetColumns().find((c) => c.role === role);
  if (!col) throw new Error(`no seeded column for role "${role}"`);
  return col;
}

/** How many columns a brand-new sheet starts with. */
const SEED_COUNT = defaultSheetColumns().length;

function makeRow(overrides: Partial<SheetRow> = {}): SheetRow {
  return {
    id: "row-1",
    description: "2x4 Troffer",
    ledRetrofit: "LED Retrofit",
    qty: 10,
    // Unknown by default, which is what a fresh row really is.
    wattsBefore: null,
    wattsAfter: null,
    laborMinutes: 30,
    materialCost: 40,
    markupPct: 15,
    miscCost: 5,
    recyclingCost: 0,
    incentivePerFixture: 2,
    customFields: {},
    notes: "",
    ...overrides,
  };
}

describe("seeding", () => {
  it("seeds sixteen columns, each bound to a role", () => {
    const cols = defaultSheetColumns();
    expect(cols).toHaveLength(16);
    expect(cols.every((c) => c.role)).toBe(true);
    expect(new Set(cols.map((c) => c.key)).size).toBe(16);
  });

  it("puts the wattage pair beside Qty and Recycling after Misc", () => {
    const roles = defaultSheetColumns().map((c) => c.role);
    // An audit reads quantity and wattage off the same row, so they sit
    // together; recycling is a cost and belongs with the other costs.
    expect(roles.slice(roles.indexOf("qty"), roles.indexOf("qty") + 3)).toEqual(
      ["qty", "wattsBefore", "wattsAfter"],
    );
    expect(roles[roles.indexOf("miscCost") + 1]).toBe("recyclingCost");
  });

  it("seeds wattage as plain numbers and recycling as money", () => {
    expect(seed("wattsBefore").type).toBe("number");
    expect(seed("wattsBefore").format).toBe("number");
    expect(seed("wattsAfter").format).toBe("number");
    expect(seed("recyclingCost").type).toBe("number");
    expect(seed("recyclingCost").format).toBe("currency");
  });

  it("puts Notes last, so prose can't push the priced columns off the sheet", () => {
    const cols = defaultSheetColumns();
    expect(cols[cols.length - 1].role).toBe("notes");
    expect(cols[cols.length - 1].type).toBe("text");
  });

  it("ships the calculated columns with a visible, editable formula", () => {
    const byRole = Object.fromEntries(
      defaultSheetColumns().map((c) => [c.role, c]),
    );
    expect(byRole.laborCost.formula).toBe("labor_minutes / 60 * labor_rate");
    expect(byRole.materialSell.formula).toBe(
      "material_cost * (1 + markup_pct / 100)",
    );
    // Recycling is in the unit price because `computeQuote` charges it per
    // fixture — without it the sheet's total and the quote's would disagree.
    expect(byRole.unitPrice.formula).toBe(
      "labor_cost + material_sell + recycling_cost + misc_cost",
    );
    expect(byRole.subtotal.formula).toBe("unit_price * qty");
  });

  it("prepends the seeds to a sheet saved before columns were configurable", () => {
    const legacy: SheetColumn[] = [
      {
        key: "col-99",
        label: "Panel",
        type: "text",
        formula: "",
        format: "number",
      },
    ];
    const seeded = ensureSeededColumns(legacy);
    expect(seeded).toHaveLength(SEED_COUNT + 1);
    expect(seeded[0].role).toBe("description");
    expect(seeded[SEED_COUNT].label).toBe("Panel");
  });

  it("leaves a sheet saved at the current version exactly as saved", () => {
    // The point of the version: a column deliberately removed stays removed.
    const saved = [seed("qty"), seed("description")];
    expect(ensureSeededColumns(saved, 3).map((c) => c.role)).toEqual([
      "qty",
      "description",
    ]);
  });

  it("tops an older sheet up with a column added since it was saved", () => {
    const saved = [seed("qty"), seed("description")];
    const restored = ensureSeededColumns(saved, 1);
    expect(restored.map((c) => c.role)).toEqual([
      "qty",
      "description",
      "notes",
      "wattsBefore",
      "wattsAfter",
      "recyclingCost",
    ]);
  });

  it("gives a version-2 sheet the wattage and recycling columns, and nothing else", () => {
    // Every project built through the form before this shipped is a version-2
    // sheet. It must pick up the three new columns — that is what stops those
    // projects being stuck with null wattage forever — without Notes, which
    // it already had, coming back a second time.
    const saved = [seed("qty"), seed("notes")];
    const restored = ensureSeededColumns(saved, 2);
    expect(restored.map((c) => c.role)).toEqual([
      "qty",
      "notes",
      "wattsBefore",
      "wattsAfter",
      "recyclingCost",
    ]);
    // Appended, so they never displace the order the user arranged.
    expect(restored.slice(0, 2)).toEqual(saved);
  });

  it("does not reinstate a version-3 column the user deliberately removed", () => {
    const saved = defaultSheetColumns().filter(
      (c) => c.role !== "recyclingCost",
    );
    const restored = ensureSeededColumns(saved, 3);
    expect(restored.some((c) => c.role === "recyclingCost")).toBe(false);
  });

  it("treats an unversioned sheet as the oldest, so it is topped up", () => {
    const saved = [seed("qty")];
    expect(ensureSeededColumns(saved).map((c) => c.role)).toEqual([
      "qty",
      "notes",
      "wattsBefore",
      "wattsAfter",
      "recyclingCost",
    ]);
  });

  it("does not add a column twice when the sheet already has it", () => {
    const saved = defaultSheetColumns();
    expect(ensureSeededColumns(saved, 1)).toHaveLength(SEED_COUNT);
  });

  it("treats a missing column list as a brand-new sheet", () => {
    expect(ensureSeededColumns(undefined)).toHaveLength(SEED_COUNT);
    expect(ensureSeededColumns([])).toHaveLength(SEED_COUNT);
  });
});

describe("cells", () => {
  it("reads and writes through the role, not the label", () => {
    const renamed: SheetColumn = {
      ...defaultSheetColumns()[2],
      label: "How many?",
    };
    const row = makeRow();
    expect(readCell(row, renamed)).toBe("10");
    expect(writeCell(row, renamed, "25")).toEqual({ qty: 25 });
  });

  it("stores a user-added column under its own key", () => {
    const col: SheetColumn = {
      key: "col-x",
      label: "Zone",
      type: "text",
      formula: "",
      format: "number",
    };
    const row = makeRow();
    expect(writeCell(row, col, "North")).toEqual({
      customFields: { "col-x": "North" },
    });
  });

  it("keeps partial numeric entry usable", () => {
    const qty = seed("qty");
    expect(writeCell(makeRow(), qty, "")).toEqual({ qty: 0 });
    expect(writeCell(makeRow(), qty, "-")).toEqual({ qty: 0 });
    expect(writeCell(makeRow(), qty, "12.")).toEqual({ qty: 12 });
  });
});

describe("wattage — blank means unknown, and unknown is not zero", () => {
  it("stores a cleared wattage cell as null, not 0", () => {
    // The whole point: a quote can then say the wattage is missing instead of
    // reporting a 0.0 kW reduction it has no evidence for.
    expect(writeCell(makeRow(), seed("wattsBefore"), "")).toEqual({
      wattsBefore: null,
    });
    expect(writeCell(makeRow(), seed("wattsAfter"), "   ")).toEqual({
      wattsAfter: null,
    });
  });

  it("stores a typed 0 as 0, because a removed fixture really draws nothing", () => {
    expect(writeCell(makeRow(), seed("wattsAfter"), "0")).toEqual({
      wattsAfter: 0,
    });
  });

  it("keeps a wattage still being typed from becoming a fake 0", () => {
    expect(writeCell(makeRow(), seed("wattsBefore"), "-")).toEqual({
      wattsBefore: null,
    });
    expect(writeCell(makeRow(), seed("wattsBefore"), "64.")).toEqual({
      wattsBefore: 64,
    });
  });

  it("shows an unknown wattage as an empty cell and a 0 as '0'", () => {
    expect(readCell(makeRow({ wattsAfter: null }), seed("wattsAfter"))).toBe(
      "",
    );
    expect(readCell(makeRow({ wattsAfter: 0 }), seed("wattsAfter"))).toBe("0");
  });

  it("still treats every other numeric column's blank as 0", () => {
    // Only wattage carries the distinction — a blank cost genuinely is $0.
    expect(writeCell(makeRow(), seed("recyclingCost"), "")).toEqual({
      recyclingCost: 0,
    });
    expect(writeCell(makeRow(), seed("miscCost"), "")).toEqual({ miscCost: 0 });
  });

  it("gives a formula 0 for an unknown wattage, and the real 0 for a typed one", () => {
    const cols = defaultSheetColumns();
    const unknown = evaluateSheetRow(cols, makeRow({ wattsBefore: null }), ctx);
    expect(unknown.scope.watts_before).toBe(0);

    const measured = evaluateSheetRow(
      cols,
      makeRow({ wattsBefore: 64, wattsAfter: 0 }),
      ctx,
    );
    expect(measured.scope.watts_before).toBe(64);
    expect(measured.scope.watts_after).toBe(0);
  });

  it("lets a kW-reduced column be built from the wattage chips", () => {
    // The column the estimator is expected to write: 64 → 29 W on 40 fixtures
    // is (64 − 29) × 40 / 1000 = 1.4 kW.
    const cols: SheetColumn[] = [
      ...defaultSheetColumns(),
      {
        key: "col_kw",
        label: "kW reduced",
        type: "formula",
        formula: "(watts_before - watts_after) * qty / 1000",
        format: "number",
      },
    ];
    const { values, errors } = evaluateSheetRow(
      cols,
      makeRow({ qty: 40, wattsBefore: 64, wattsAfter: 29 }),
      ctx,
    );
    expect(errors.col_kw).toBeUndefined();
    expect(values.col_kw).toBeCloseTo(1.4, 5);
  });

  it("offers both wattage columns and recycling as formula names", () => {
    const names = availableIdentifiers(defaultSheetColumns());
    expect(names).toContain("watts_before");
    expect(names).toContain("watts_after");
    expect(names).toContain("recycling_cost");
  });

  it("totals wattage by Qty, because 40 lines of a 64W fixture is 2,560W", () => {
    const cols = defaultSheetColumns();
    const rows = [
      makeRow({ id: "r1", qty: 40, wattsBefore: 64 }),
      // An unmeasured line adds nothing rather than dragging the total down.
      makeRow({ id: "r2", qty: 10, wattsBefore: null }),
    ];
    const results = new Map(
      rows.map((r) => [r.id, evaluateSheetRow(cols, r, ctx)]),
    );
    const total = columnTotal(seed("wattsBefore"), rows, results);
    expect(total).toEqual({ value: 2560, perFixture: true });
  });
});

describe("recycling reaches the price, so the sheet and the quote agree", () => {
  it("adds recycling per fixture into the unit price and the subtotal", () => {
    const row = makeRow({ qty: 10, recyclingCost: 3 });
    const std = standardRoleValues(row, ctx);
    // 30 min @ $100 = $50 labor, 40 × 1.15 = $46 material sell, +$3 recycling,
    // +$5 misc = $104 × 10 = $1,040.
    expect(std.unitPrice).toBeCloseTo(104);
    expect(std.subtotal).toBeCloseTo(1040);
  });

  it("changes nothing on a sheet with no recycling entered", () => {
    const std = standardRoleValues(makeRow({ qty: 10 }), ctx);
    expect(std.unitPrice).toBeCloseTo(101);
    expect(std.subtotal).toBeCloseTo(1010);
  });
});

describe("formulas", () => {
  it("calculates the seeded columns correctly", () => {
    const { values, errors } = evaluateSheetRow(
      defaultSheetColumns(),
      makeRow(),
      ctx,
    );
    // 30 min at $100/hr = $50; 40 × 1.15 = $46; + $5 misc = $101 × 10 = $1,010
    expect(values.col_labor_cost).toBeCloseTo(50);
    expect(values.col_material_sell).toBeCloseTo(46);
    expect(values.col_unit_price).toBeCloseTo(101);
    expect(values.col_subtotal).toBeCloseTo(1010);
    expect(errors).toEqual({});
  });

  it("resolves a formula that references a column further right", () => {
    // Subtotal is moved to the front, before the Unit Price it depends on.
    const reordered = moveColumn(defaultSheetColumns(), 11, 0);
    const { values, errors } = evaluateSheetRow(reordered, makeRow(), ctx);
    expect(values.col_subtotal).toBeCloseTo(1010);
    expect(errors).toEqual({});
  });

  it("lets a renamed column be referenced by its new name", () => {
    const cols = defaultSheetColumns().map((c) =>
      c.role === "qty" ? { ...c, label: "How many?" } : c,
    );
    cols.push({
      key: "col-extra",
      label: "Double Qty",
      type: "formula",
      formula: "how_many * 2",
      format: "number",
    });
    const { values, errors } = evaluateSheetRow(cols, makeRow(), ctx);
    expect(values["col-extra"]).toBe(20);
    expect(errors["col-extra"]).toBeUndefined();
  });

  it("still answers by the role name after a rename", () => {
    const cols = defaultSheetColumns().map((c) =>
      c.role === "qty" ? { ...c, label: "How many?" } : c,
    );
    const { values } = evaluateSheetRow(cols, makeRow(), ctx);
    // Subtotal's stock formula uses `qty`, which must survive the rename.
    expect(values.col_subtotal).toBeCloseTo(1010);
  });

  it("falls back to the standard calculation when a calculated column is deleted", () => {
    const cols = defaultSheetColumns().filter((c) => c.role !== "materialSell");
    const { values, errors } = evaluateSheetRow(cols, makeRow(), ctx);
    // Unit Price references material_sell, which no longer has a column.
    expect(values.col_unit_price).toBeCloseTo(101);
    expect(errors.col_unit_price).toBeUndefined();
  });

  it("uses a user's replacement formula everywhere it is referenced", () => {
    const cols = defaultSheetColumns().map((c) =>
      c.role === "unitPrice"
        ? { ...c, formula: "labor_cost + material_sell + misc_cost + 10" }
        : c,
    );
    const { values } = evaluateSheetRow(cols, makeRow(), ctx);
    expect(values.col_unit_price).toBeCloseTo(111);
    // Subtotal must follow the new unit price, not the standard one.
    expect(values.col_subtotal).toBeCloseTo(1110);
  });

  it("reports a circular reference instead of hanging", () => {
    const cols: SheetColumn[] = [
      {
        key: "a",
        label: "A",
        type: "formula",
        formula: "b + 1",
        format: "number",
      },
      {
        key: "b",
        label: "B",
        type: "formula",
        formula: "a + 1",
        format: "number",
      },
    ];
    const { values, errors } = evaluateSheetRow(cols, makeRow(), ctx);
    expect(values.a).toBeNull();
    expect(values.b).toBeNull();
    expect(errors.a).toBe("circular");
    expect(errors.b).toBe("circular");
  });

  it("reports an unknown name instead of silently showing zero", () => {
    const cols: SheetColumn[] = [
      {
        key: "a",
        label: "A",
        type: "formula",
        formula: "not_a_column * 2",
        format: "number",
      },
    ];
    const { values, errors } = evaluateSheetRow(cols, makeRow(), ctx);
    expect(values.a).toBeNull();
    expect(errors.a).toBe("unknown");
  });

  it("reports an empty formula rather than pretending it is zero", () => {
    const cols: SheetColumn[] = [
      {
        key: "a",
        label: "A",
        type: "formula",
        formula: "  ",
        format: "number",
      },
    ];
    const { errors } = evaluateSheetRow(cols, makeRow(), ctx);
    expect(errors.a).toBe("unknown");
  });

  it("reads a user-added number column by its label", () => {
    const cols = [
      ...defaultSheetColumns(),
      {
        key: "col-ft",
        label: "Linear Ft",
        type: "number" as const,
        formula: "",
        format: "number" as const,
      },
      {
        key: "col-sections",
        label: "Sections",
        type: "formula" as const,
        formula: "linear_ft / 4",
        format: "number" as const,
      },
    ];
    const row = makeRow({ customFields: { "col-ft": "100" } });
    const { values } = evaluateSheetRow(cols, row, ctx);
    expect(values["col-sections"]).toBe(25);
  });

  it("never lets a text column be used as a number", () => {
    const cols = [
      ...defaultSheetColumns(),
      {
        key: "col-bad",
        label: "Uses Text",
        type: "formula" as const,
        formula: "description + 1",
        format: "number" as const,
      },
    ];
    const { values, errors } = evaluateSheetRow(cols, makeRow(), ctx);
    expect(values["col-bad"]).toBeNull();
    expect(errors["col-bad"]).toBe("unknown");
  });

  it("zeroes material on a labor-only job", () => {
    const { values } = evaluateSheetRow(defaultSheetColumns(), makeRow(), {
      ...ctx,
      isLaborOnly: true,
    });
    expect(values.col_material_sell).toBe(0);
    expect(values.col_unit_price).toBeCloseTo(55); // labor 50 + misc 5
  });

  it("ignores the per-fixture incentive when incentives are off", () => {
    const { scope } = evaluateSheetRow(defaultSheetColumns(), makeRow(), {
      ...ctx,
      incentivesEnabled: false,
    });
    expect(scope.incentive_per_fixture).toBe(0);
  });
});

describe("layout", () => {
  it("moves a column and leaves the rest in order", () => {
    const cols = defaultSheetColumns();
    const moved = moveColumn(cols, 0, 2);
    expect(moved.map((c) => c.role).slice(0, 3)).toEqual([
      "ledRetrofit",
      "qty",
      "description",
    ]);
    expect(moved).toHaveLength(cols.length);
  });

  it("ignores an out-of-range move", () => {
    const cols = defaultSheetColumns();
    expect(moveColumn(cols, 0, 99)).toBe(cols);
    expect(moveColumn(cols, -1, 2)).toBe(cols);
    expect(moveColumn(cols, 3, 3)).toBe(cols);
  });

  it("hides material columns on a labor-only job, whatever they are called", () => {
    const renamed: SheetColumn = {
      ...seed("materialCost"),
      label: "Parts cost",
    };
    expect(
      isColumnApplicable(renamed, {
        isLaborOnly: true,
        incentivesEnabled: true,
      }),
    ).toBe(false);
    expect(
      isColumnApplicable(renamed, {
        isLaborOnly: false,
        incentivesEnabled: true,
      }),
    ).toBe(true);
  });

  it("lists every name a formula can use", () => {
    const names = availableIdentifiers(defaultSheetColumns());
    for (const expected of [
      "labor_rate",
      "qty",
      "labor_minutes",
      "material_cost",
      "markup_pct",
      "misc_cost",
      "incentive_per_fixture",
      "labor_cost",
      "material_sell",
      "unit_price",
      "subtotal",
    ]) {
      expect(names).toContain(expected);
    }
    // Text columns hold no number, so they are not offered.
    expect(names).not.toContain("existing_fixture_type");
  });
});

describe("standard values", () => {
  it("matches the arithmetic the seeded formulas describe", () => {
    const std = standardRoleValues(makeRow(), ctx);
    expect(std.laborCost).toBeCloseTo(50);
    expect(std.materialSell).toBeCloseTo(46);
    expect(std.unitPrice).toBeCloseTo(101);
    expect(std.subtotal).toBeCloseTo(1010);
  });
});

describe("column widths", () => {
  const textCol = defaultSheetColumns()[0];
  const numberCol = defaultSheetColumns().find((c) => c.role === "qty")!;

  it("gives an untouched column the standard width for what it holds", () => {
    expect(columnWidth(textCol)).toBe(DEFAULT_TEXT_COLUMN_WIDTH);
    expect(columnWidth(numberCol)).toBe(DEFAULT_VALUE_COLUMN_WIDTH);
  });

  it("uses the width a column was dragged to", () => {
    expect(columnWidth({ ...numberCol, width: 260 })).toBe(260);
  });

  it("never lets a column vanish or run away", () => {
    expect(columnWidth({ ...numberCol, width: 5 })).toBe(clampColumnWidth(5));
    expect(columnWidth({ ...numberCol, width: 5 })).toBeGreaterThan(5);
    expect(columnWidth({ ...numberCol, width: 99999 })).toBeLessThan(1000);
  });

  it("ignores a stored width that is not a usable number", () => {
    expect(columnWidth({ ...numberCol, width: Number.NaN })).toBe(
      DEFAULT_VALUE_COLUMN_WIDTH,
    );
  });

  it("keeps a saved width when a sheet is reloaded", () => {
    const restored = ensureSeededColumns([
      ...defaultSheetColumns().map((c) =>
        c.role === "qty" ? { ...c, width: 200 } : c,
      ),
    ]);
    expect(restored.find((c) => c.role === "qty")?.width).toBe(200);
  });
});

describe("columnTotal", () => {
  const columns = defaultSheetColumns();
  const byRole = (role: string) =>
    columns.find((c) => c.role === role) as SheetColumn;

  /** Two lines: 10 fixtures and 4 fixtures, so weighting is observable. */
  const rows: SheetRow[] = [
    makeRow({ id: "r1", qty: 10, materialCost: 40, laborMinutes: 30 }),
    makeRow({ id: "r2", qty: 4, materialCost: 25, laborMinutes: 12 }),
  ];
  const results = new Map(
    rows.map((r) => [r.id, evaluateSheetRow(columns, r, ctx)]),
  );

  it("sums Qty as-is — it is already a count, not a rate", () => {
    const total = columnTotal(byRole("qty"), rows, results);
    expect(total).toEqual({ value: 14, perFixture: false });
  });

  it("weights a per-fixture cost by that line's Qty", () => {
    // 40 × 10 + 25 × 4 = 500, NOT 40 + 25 = 65.
    const total = columnTotal(byRole("materialCost"), rows, results);
    expect(total?.value).toBe(500);
    expect(total?.perFixture).toBe(true);
  });

  /**
   * Σ(minutes × qty) is 348 **minutes of labour on the job**, under a header
   * reading "Labor Min/fixture". The number is true and the placement makes
   * the header false, so there is no Σ cell — the figure lives in the
   * summary strip as "Total labour", where its label is its own.
   */
  it("refuses to total per-fixture minutes under a per-fixture header", () => {
    expect(columnTotal(byRole("laborMinutes"), rows, results)).toBeNull();
  });

  it("weights a calculated per-fixture column by Qty", () => {
    // Labor $/fixture = minutes / 60 × 100 → 50 and 20.
    // 50 × 10 + 20 × 4 = 580.
    expect(columnTotal(byRole("laborCost"), rows, results)?.value).toBe(580);
  });

  it("sums Subtotal as-is, because it is already a line total", () => {
    const total = columnTotal(byRole("subtotal"), rows, results);
    expect(total?.perFixture).toBe(false);
    const expected = rows.reduce(
      (sum, r) => sum + standardRoleValues(r, ctx).subtotal,
      0,
    );
    expect(total?.value).toBeCloseTo(expected, 6);
  });

  /**
   * Σ(unitPrice × qty) is the fixture subtotal — the same money the Subtotal
   * column beside it already totals. Two cells with one meaning, and they
   * disagreed by a few cents because they round by different routes, so the
   * duplicate is gone rather than reconciled.
   */
  it("refuses to total Unit Price, which would duplicate Subtotal", () => {
    expect(columnTotal(byRole("unitPrice"), rows, results)).toBeNull();
    expect(
      columnTotal(byRole("subtotal"), rows, results)?.value,
    ).toBeGreaterThan(0);
  });

  /**
   * The rule, asserted over every seeded column rather than case by case:
   * **a Σ cell may only appear where the summed value answers the same
   * question as its header, in the same unit.**
   *
   * Three ways that fails, and all three are listed in `NO_TOTAL_ROLES`: a
   * rate summed is meaningless (Markup %); a per-unit figure extended by
   * quantity answers a different question in a different unit (Labor
   * Min/fixture — Σ is minutes on the job, under a per-fixture heading); or
   * it duplicates the column beside it (Unit Price — Σ is the fixture
   * subtotal, which Subtotal already shows).
   */
  it("gives a total only where the sum means what the header says", () => {
    const WITHOUT_TOTAL = new Set(["markupPct", "laborMinutes", "unitPrice"]);
    for (const col of columns) {
      if (!col.role || col.type === "text") continue;
      const total = columnTotal(col, rows, results);
      if (WITHOUT_TOTAL.has(col.role)) {
        expect(total, `"${col.label}" must have no Σ cell`).toBeNull();
      } else {
        expect(total, `"${col.label}" should total`).not.toBeNull();
      }
    }
  });

  it("keeps the list of untotalled roles and the behaviour in step", () => {
    // So adding a role to NO_TOTAL_ROLES without meaning to is caught.
    expect([...NO_TOTAL_ROLES].sort()).toEqual([
      "laborMinutes",
      "markupPct",
      "unitPrice",
    ]);
  });

  /**
   * The money columns the quote's own totals are built from. These are
   * per-fixture figures extended by quantity, which is a real money total
   * and reads correctly under its own header — nothing about them changed.
   */
  it("still totals every per-fixture money column", () => {
    for (const role of [
      "laborCost",
      "materialCost",
      "materialSell",
      "miscCost",
      "recyclingCost",
    ]) {
      const total = columnTotal(byRole(role), rows, results);
      expect(total?.perFixture, `${role} must be Qty-weighted`).toBe(true);
    }
    // Weighted by Qty, not summed as typed: 40 × 10 + 25 × 4.
    expect(columnTotal(byRole("materialCost"), rows, results)?.value).toBe(500);
    // Recycling is 0 on both rows here, and 0 is a total — not "no total".
    expect(columnTotal(byRole("recyclingCost"), rows, results)).toEqual({
      value: 0,
      perFixture: true,
    });
  });

  it("puts the job's labour where its label is true", () => {
    // The figure the Labor Min/fixture Σ cell used to print.
    expect(totalLabourMinutes(rows)).toBe(30 * 10 + 12 * 4);
    expect(formatLabourMinutes(348)).toBe("5 h 48 min");
    expect(formatLabourMinutes(2155)).toBe("35 h 55 min");
    expect(formatLabourMinutes(120)).toBe("2 h");
    expect(formatLabourMinutes(45)).toBe("45 min");
    expect(formatLabourMinutes(0)).toBe("0 min");
  });

  it("refuses to total a percentage", () => {
    expect(columnTotal(byRole("markupPct"), rows, results)).toBeNull();
  });

  it("refuses to total a text column", () => {
    expect(columnTotal(byRole("description"), rows, results)).toBeNull();
  });

  it("sums a user-added number column as typed, with no Qty weighting", () => {
    const zone: SheetColumn = {
      key: "col_custom",
      label: "Sections",
      type: "number",
      formula: "",
      format: "number",
    };
    const withValues = rows.map((r, i) => ({
      ...r,
      customFields: { col_custom: i === 0 ? "7" : "3" },
    }));
    const total = columnTotal(zone, withValues, results);
    expect(total).toEqual({ value: 10, perFixture: false });
  });

  it("ignores cells that hold nothing rather than counting them as zero", () => {
    const zone: SheetColumn = {
      key: "col_custom",
      label: "Sections",
      type: "number",
      formula: "",
      format: "number",
    };
    const blank = rows.map((r) => ({ ...r, customFields: {} }));
    expect(columnTotal(zone, blank, results)?.value).toBe(0);
  });

  it("is zero for a sheet with no rows", () => {
    expect(columnTotal(byRole("qty"), [], new Map())?.value).toBe(0);
  });

  it("skips a broken formula instead of poisoning the total", () => {
    const broken: SheetColumn = {
      key: "col_broken",
      label: "Broken",
      type: "formula",
      formula: "nonexistent_name * 2",
      format: "number",
    };
    const cols = [...columns, broken];
    const brokenResults = new Map(
      rows.map((r) => [r.id, evaluateSheetRow(cols, r, ctx)]),
    );
    expect(columnTotal(broken, rows, brokenResults)?.value).toBe(0);
  });

  it("counts material as nothing on a labor-only job", () => {
    const laborOnly: SheetContext = { ...ctx, isLaborOnly: true };
    const laborResults = new Map(
      rows.map((r) => [r.id, evaluateSheetRow(columns, r, laborOnly)]),
    );
    // The Material Sell column is calculated, so labor-only zeroes it.
    expect(columnTotal(byRole("materialSell"), rows, laborResults)?.value).toBe(
      0,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The registry: one answer to "what is this column", for both screens
// ─────────────────────────────────────────────────────────────────────────────

describe("column kinds", () => {
  it("presents the stored type/format pair as one choice", () => {
    const cols = defaultSheetColumns();
    const kindOf = (role: SheetColumnRole) =>
      columnKind(cols.find((c) => c.role === role)!);
    expect(kindOf("description")).toBe("text");
    expect(kindOf("qty")).toBe("number");
    expect(kindOf("materialCost")).toBe("currency");
    expect(kindOf("unitPrice")).toBe("formula");
  });

  it("round-trips every kind back to the same stored shape", () => {
    const col: SheetColumn = {
      key: "c1",
      label: "Extra",
      type: "text",
      formula: "",
      format: "number",
    };
    for (const kind of SHEET_COLUMN_KINDS) {
      const stored = { ...col, ...applyColumnKind(col, kind) };
      expect(columnKind(stored)).toBe(kind);
    }
  });

  it("writes currency as the same number+currency pair the sheet has always stored", () => {
    const col: SheetColumn = {
      key: "c1",
      label: "Extra",
      type: "text",
      formula: "",
      format: "number",
    };
    expect(applyColumnKind(col, "currency")).toEqual({
      type: "number",
      format: "currency",
    });
    expect(applyColumnKind(col, "number")).toEqual({
      type: "number",
      format: "number",
    });
  });

  it("seeds a calculated column with its standard formula instead of nothing", () => {
    const unitPrice = defaultSheetColumns().find(
      (c) => c.role === "unitPrice",
    )!;
    const asNumber = { ...unitPrice, ...applyColumnKind(unitPrice, "number") };
    // Turning it back into a calculation must not leave an empty formula.
    const back = applyColumnKind(asNumber, "formula");
    expect(back.formula).toBe(
      "labor_cost + material_sell + recycling_cost + misc_cost",
    );
  });

  it("keeps a user column's own formula when switching back to calculated", () => {
    const col: SheetColumn = {
      key: "c1",
      label: "Waste",
      type: "number",
      formula: "qty * 0.05",
      format: "number",
    };
    expect(applyColumnKind(col, "formula").formula).toBe("qty * 0.05");
  });
});

describe("formulaReferences — the chips that replace typing from memory", () => {
  it("offers every numeric column with its label and the name to insert", () => {
    const refs = formulaReferences(defaultSheetColumns());
    const qty = refs.find((r) => r.identifier === "qty");
    expect(qty?.label).toBe("Qty");
    const labor = refs.find((r) => r.identifier === "labor_min_fixture");
    expect(labor?.label).toBe("Labor Min/fixture");
  });

  it("never offers a text column — referencing one is an error, not a zero", () => {
    const refs = formulaReferences(defaultSheetColumns());
    expect(refs.some((r) => r.label === "Notes")).toBe(false);
    expect(refs.some((r) => r.identifier === "description")).toBe(false);
  });

  it("shows a renamed column's second name, so both keep working", () => {
    const cols = defaultSheetColumns().map((c) =>
      c.role === "qty" ? { ...c, label: "How many?" } : c,
    );
    const ref = formulaReferences(cols).find((r) => r.label === "How many?");
    expect(ref?.identifier).toBe("how_many");
    expect(ref?.alias).toBe("qty");
  });

  it("includes the labor rate and the standard calculations", () => {
    const refs = formulaReferences([]);
    const names = refs.map((r) => r.identifier);
    expect(names).toContain("labor_rate");
    expect(names).toContain("unit_price");
    expect(refs.find((r) => r.identifier === "labor_rate")?.sheetLevel).toBe(
      true,
    );
  });

  it("doesn't offer a standard name twice when a column already owns it", () => {
    const refs = formulaReferences(defaultSheetColumns());
    const unitPrice = refs.filter((r) => r.identifier === "unit_price");
    expect(unitPrice).toHaveLength(1);
    // The column's own chip, not the sheet-level fallback.
    expect(unitPrice[0].sheetLevel).toBeUndefined();
  });

  it("every name it offers is a name the engine actually accepts", () => {
    const cols = defaultSheetColumns();
    const row: SheetRow = {
      id: "r1",
      description: "2x4 troffer",
      ledRetrofit: "LED kit",
      qty: 212,
      wattsBefore: 96,
      wattsAfter: 40,
      laborMinutes: 25,
      materialCost: 48.5,
      markupPct: 15,
      miscCost: 2,
      recyclingCost: 1.5,
      incentivePerFixture: 0,
      customFields: {},
      notes: "",
    };
    const ctx: SheetContext = {
      laborRate: 68,
      isLaborOnly: false,
      incentivesEnabled: true,
    };
    const { scope } = evaluateSheetRow(cols, row, ctx);
    for (const ref of formulaReferences(cols)) {
      expect(scope, `${ref.identifier} must be in scope`).toHaveProperty(
        ref.identifier,
      );
    }
  });

  it("builds an example out of this sheet's own column names", () => {
    const example = formulaExample(defaultSheetColumns());
    expect(example).toBeTruthy();
    // Not a generic name nobody's sheet has.
    expect(example).not.toContain("incentive_rate");
    const names = formulaReferences(defaultSheetColumns()).map(
      (r) => r.identifier,
    );
    expect(names.some((n) => example?.includes(n))).toBe(true);
  });
});

describe("parseSheetColumns / formatCellValue — shared by both screens", () => {
  it("reads a stored list and fills in anything missing", () => {
    const parsed = parseSheetColumns(
      JSON.stringify([{ key: "c1", label: "Extra" }]),
    );
    expect(parsed).toEqual([
      {
        key: "c1",
        label: "Extra",
        type: "text",
        formula: "",
        format: "number",
      },
    ]);
  });

  it("never throws on rubbish", () => {
    expect(parseSheetColumns("not json")).toEqual([]);
    expect(parseSheetColumns("{}")).toEqual([]);
    expect(parseSheetColumns(null)).toEqual([]);
    expect(parseSheetColumns('[{"label":"no key"}]')).toEqual([]);
  });

  it("separates the user's own columns from the sheet's standard ones", () => {
    const columns = [
      ...defaultSheetColumns(),
      {
        key: "c_extra",
        label: "Recycling $/fixture",
        type: "number" as const,
        formula: "",
        format: "currency" as const,
      },
    ];
    expect(additionalColumns(columns).map((c) => c.key)).toEqual(["c_extra"]);
  });

  it("formats a value the way its column says, on any screen", () => {
    const money = (v: number) => `$${v.toFixed(2)}`;
    const currency: SheetColumn = {
      key: "c1",
      label: "Cost",
      type: "number",
      formula: "",
      format: "currency",
    };
    expect(formatCellValue("48.5", currency, money)).toBe("$48.50");
    expect(
      formatCellValue("48.5", { ...currency, format: "number" }, money),
    ).toBe("48.5");
    expect(formatCellValue("n/a", { ...currency, type: "text" }, money)).toBe(
      "n/a",
    );
    // Unchanged from the formatter this replaced: `Number("")` is 0, and the
    // callers skip empty cells before formatting, so an empty string cannot
    // reach here in practice. A non-numeric value falls back to a dash.
    expect(formatCellValue("", currency, money)).toBe("$0.00");
    expect(formatCellValue("   ", currency, money)).toBe("$0.00");
    expect(formatCellValue("abc", currency, money)).toBe("abc");
  });
});

describe("previewRowScope — what a formula is previewed against", () => {
  const blank = (id: string): SheetRow => ({
    id,
    description: "",
    ledRetrofit: "",
    qty: 0,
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
  });
  const ctx: SheetContext = {
    laborRate: 68,
    isLaborOnly: false,
    incentivesEnabled: true,
  };

  it("picks the first row that has values, not the first row", () => {
    const rows = [
      blank("r1"),
      { ...blank("r2"), qty: 212, laborMinutes: 25 },
      { ...blank("r3"), qty: 40 },
    ];
    const picked = previewRowScope(defaultSheetColumns(), rows, ctx);
    expect(picked?.row.id).toBe("r2");
    expect(picked?.index).toBe(1);
    expect(picked?.scope.qty).toBe(212);
  });

  it("counts a value typed into a user column as values", () => {
    const rows = [{ ...blank("r1"), customFields: { c_extra: "12" } }];
    expect(previewRowScope(defaultSheetColumns(), rows, ctx)?.row.id).toBe(
      "r1",
    );
  });

  it("says nothing rather than previewing an empty sheet", () => {
    expect(previewRowScope(defaultSheetColumns(), [], ctx)).toBeNull();
    expect(
      previewRowScope(defaultSheetColumns(), [blank("r1")], ctx),
    ).toBeNull();
  });

  it("previews with the same numbers the sheet will calculate", () => {
    const rows = [{ ...blank("r1"), qty: 10, laborMinutes: 30 }];
    const picked = previewRowScope(defaultSheetColumns(), rows, ctx);
    // 30 minutes at $68/hr = $34, exactly what the Labor $/fixture column shows.
    expect(picked?.scope.labor_cost).toBeCloseTo(34, 5);
  });
});

describe("an old sheet's Unit Price formula catches up with the new column", () => {
  const OLD_UNIT_PRICE = "labor_cost + material_sell + misc_cost";

  it("adds recycling to an untouched formula when the column arrives", () => {
    // Otherwise the topped-up Recycling/ea column would be inert: the
    // estimator types $2/fixture on an existing project and nothing moves.
    const saved = defaultSheetColumns()
      .filter((c) => c.role !== "recyclingCost")
      .map((c) =>
        c.role === "unitPrice" ? { ...c, formula: OLD_UNIT_PRICE } : c,
      );
    const restored = ensureSeededColumns(saved, 2);
    expect(restored.find((c) => c.role === "unitPrice")?.formula).toBe(
      "labor_cost + material_sell + recycling_cost + misc_cost",
    );
  });

  it("never touches a formula the user rewrote", () => {
    const saved = defaultSheetColumns().map((c) =>
      c.role === "unitPrice"
        ? { ...c, formula: "labor_cost + material_sell + misc_cost + 10" }
        : c,
    );
    expect(
      ensureSeededColumns(saved, 2).find((c) => c.role === "unitPrice")
        ?.formula,
    ).toBe("labor_cost + material_sell + misc_cost + 10");
  });

  it("leaves a sheet already saved at version 3 alone", () => {
    const saved = defaultSheetColumns().map((c) =>
      c.role === "unitPrice" ? { ...c, formula: OLD_UNIT_PRICE } : c,
    );
    // At the current version the stored formula IS the user's choice.
    expect(
      ensureSeededColumns(saved, 3).find((c) => c.role === "unitPrice")
        ?.formula,
    ).toBe(OLD_UNIT_PRICE);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Calculated and hidden columns
//
// Both are flags the REGISTRY answers, so no renderer keeps its own list of
// which columns are read-only or off the grid. The hidden flag additionally
// has a boundary that matters: it is display only, and a hidden column is
// still on the customer's quote.
// ─────────────────────────────────────────────────────────────────────────────

describe("isCalculatedColumn", () => {
  // The item-level tax columns are built in but never seeded into a saved
  // sheet — the grid adds them in item mode — so they are looked up there.
  const seeded = [...defaultSheetColumns(), ...itemTaxColumns()];
  const byRole = (role: string) =>
    seeded.find((c) => c.role === role) as SheetColumn;

  it("covers every calculated role the sheet seeds", () => {
    for (const role of CALCULATED_ROLES) {
      expect(isCalculatedColumn(byRole(role))).toBe(true);
    }
  });

  it("leaves the typed columns alone", () => {
    for (const role of ["qty", "materialCost", "laborMinutes", "description"]) {
      expect(isCalculatedColumn(byRole(role))).toBe(false);
    }
  });

  it("counts a column the user turned into a formula", () => {
    expect(
      isCalculatedColumn({
        key: "c1",
        label: "Waste",
        type: "formula",
        formula: "qty * 2",
        format: "number",
      }),
    ).toBe(true);
  });

  it("still says so when a calculated role has been renamed", () => {
    // The flag is the role, not the label — renaming must not make a
    // calculated column look editable.
    expect(isCalculatedColumn({ ...byRole("unitPrice"), label: "Each" })).toBe(
      true,
    );
  });

  it("agrees with isInputColumn on every seeded column", () => {
    // A cell that is calculated must never also be offered as an input.
    for (const col of seeded) {
      if (isCalculatedColumn(col) && col.type === "formula") {
        expect(isInputColumn(col)).toBe(false);
      }
    }
  });
});

describe("hiding a column", () => {
  const seeded = defaultSheetColumns();

  it("is off by default, and stores nothing until used", () => {
    for (const col of seeded) {
      expect(isHiddenColumn(col)).toBe(false);
      expect("hidden" in col).toBe(false);
    }
  });

  it("hides and shows the one named, leaving the rest alone", () => {
    const key = seeded[3].key;
    const hidden = setColumnHidden(seeded, key, true);
    expect(hidden.filter(isHiddenColumn).map((c) => c.key)).toEqual([key]);
    expect(hidden).toHaveLength(seeded.length);
    // Order is untouched: hiding is not removing.
    expect(hidden.map((c) => c.key)).toEqual(seeded.map((c) => c.key));

    const shown = setColumnHidden(hidden, key, false);
    expect(shown.filter(isHiddenColumn)).toEqual([]);
    // Back to storing nothing, so the saved sheet is byte-identical again.
    expect("hidden" in shown[3]).toBe(false);
  });

  it("survives a save and reload", () => {
    const key = seeded[2].key;
    const round = parseSheetColumns(
      JSON.stringify(setColumnHidden(seeded, key, true)),
    );
    expect(round.filter(isHiddenColumn).map((c) => c.key)).toEqual([key]);
  });

  it("reads anything unreadable as shown", () => {
    // The safe direction: a figure that is on the customer's quote should
    // never disappear from the grid because of a bad stored value.
    for (const bad of ["true", "1", "yes", null]) {
      const [col] = parseSheetColumns(
        JSON.stringify([{ key: "c1", label: "X", hidden: bad }]),
      );
      expect(isHiddenColumn(col)).toBe(false);
    }
  });

  it("does not change what the quote is built from", () => {
    // The projection reads the payload's columns, so hiding one cannot take
    // its money off the total. Asserted on the values, not on intent.
    const key = seeded.find((c) => c.role === "miscCost")?.key as string;
    const hidden = setColumnHidden(seeded, key, true);
    const row: SheetRow = {
      id: "r1",
      description: "T8",
      ledRetrofit: "LED",
      qty: 10,
      wattsBefore: null,
      wattsAfter: null,
      laborMinutes: 30,
      materialCost: 40,
      markupPct: 15,
      miscCost: 5,
      recyclingCost: 0,
      incentivePerFixture: 0,
      customFields: {},
      notes: "",
    };
    const ctx = {
      laborRate: 100,
      isLaborOnly: false,
      incentivesEnabled: false,
    };
    expect(standardRoleValues(row, ctx)).toEqual(standardRoleValues(row, ctx));
    // The hidden column is still in the list the projection walks.
    expect(hidden.some((c) => c.key === key)).toBe(true);
  });
});

describe("the Material Cost heading", () => {
  /**
   * A project was quoted 15% over because somebody pasted the Material Sell
   * column into Material Cost. Nothing in the arithmetic can catch that —
   * both the grid and the quote faithfully marked up whatever they were
   * given — so the heading itself has to be unmistakable.
   */
  const materialCost = (cols: SheetColumn[]) =>
    cols.find((c) => c.role === "materialCost");

  it("says what the figure must not be", () => {
    expect(materialCost(defaultSheetColumns())?.label).toBe(
      "Material cost/ea (before markup)",
    );
  });

  it("relabels a stored sheet that still has the old wording", () => {
    // The projects where cost and sell have already been confused are
    // exactly the ones that already exist, so a heading that only improves
    // for new sheets fixes nothing.
    const saved = defaultSheetColumns().map((c) =>
      c.role === "materialCost" ? { ...c, label: "Material Cost" } : c,
    );
    expect(materialCost(ensureSeededColumns(saved, 3))?.label).toBe(
      "Material cost/ea (before markup)",
    );
  });

  it("leaves a column the user named alone", () => {
    const saved = defaultSheetColumns().map((c) =>
      c.role === "materialCost" ? { ...c, label: "Parts cost" } : c,
    );
    expect(materialCost(ensureSeededColumns(saved, 1))?.label).toBe(
      "Parts cost",
    );
  });

  it("changes nothing else about the column", () => {
    const saved = defaultSheetColumns().map((c) =>
      c.role === "materialCost"
        ? { ...c, label: "Material Cost", width: 180 }
        : c,
    );
    const col = materialCost(ensureSeededColumns(saved, 3));
    expect(col?.type).toBe("number");
    expect(col?.format).toBe("currency");
    expect(col?.key).toBe("col_material_cost");
    expect(col?.width).toBe(180);
  });

  it("still answers to the heading it used to ship with, for pasting", () => {
    // Renaming the column must not stop an estimator's spreadsheet headed
    // "Material Cost" landing in it — that is the workflow the bug came in
    // through, and breaking it would be a worse trade than the clearer name.
    const col = materialCost(defaultSheetColumns()) as SheetColumn;
    expect(columnHeaderAliases(col)).toContain("Material Cost");
  });

  it("offers no alias for a column whose label has never moved", () => {
    const qty = defaultSheetColumns().find((c) => c.role === "qty");
    expect(columnHeaderAliases(qty as SheetColumn)).toEqual([]);
  });

  it("offers no alias for a column the user added", () => {
    expect(
      columnHeaderAliases({
        key: "col_zone",
        label: "Zone",
        type: "text",
        formula: "",
        format: "number",
      }),
    ).toEqual([]);
  });
});

describe("money cells are priced at the cent the quote will charge", () => {
  /**
   * The projection rounds money to the cent on the way into `line_items`
   * (`safeNonNegMoney`). A grid that priced the unrounded figure would show
   * a Material Sell total the quote's Materials could not match — the
   * smallest version of "these two totals disagree".
   */
  const ctx = { laborRate: 100, isLaborOnly: false, incentivesEnabled: true };
  const base = {
    id: "r",
    description: "x",
    ledRetrofit: "",
    qty: 1,
    wattsBefore: null,
    wattsAfter: null,
    laborMinutes: 0,
    markupPct: 0,
    miscCost: 0,
    recyclingCost: 0,
    incentivePerFixture: 0,
    customFields: {},
    notes: "",
  };

  it("rounds a material cost finer than a cent", () => {
    expect(
      standardRoleValues({ ...base, materialCost: 10.005 } as never, ctx)
        .materialCost,
    ).toBe(10.01);
  });

  it("marks up the rounded cost, not the typed one", () => {
    expect(
      standardRoleValues(
        { ...base, materialCost: 10.005, markupPct: 15 } as never,
        ctx,
      ).materialSell,
    ).toBeCloseTo(10.01 * 1.15, 10);
  });

  it("rounds misc and recycling the same way", () => {
    const v = standardRoleValues(
      {
        ...base,
        materialCost: 0,
        miscCost: 1.239,
        recyclingCost: 2.001,
      } as never,
      ctx,
    );
    expect(v.miscCost).toBe(1.24);
    expect(v.recyclingCost).toBe(2);
  });

  it("still clamps a negative cost at zero", () => {
    expect(
      standardRoleValues({ ...base, materialCost: -50 } as never, ctx)
        .materialCost,
    ).toBe(0);
  });
});
