import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ColumnEditor } from "@/components/sheet/column-editor";
import {
  type SheetColumn,
  defaultSheetColumns,
  evaluateSheetRow,
  formulaReferences,
} from "@/lib/sheetColumns";

const COLUMNS = defaultSheetColumns();
const REFERENCES = formulaReferences(COLUMNS);

/**
 * The scope a real row produces: 212 fixtures, 25 min each at $68/hr.
 *
 * Built by the engine rather than typed out, because a hand-written scope
 * silently goes stale the moment a seeded column is added — a formula that
 * works perfectly in the app then fails here with "Unknown variable", which
 * is a test bug wearing a product bug's clothes.
 */
const PREVIEW = {
  scope: evaluateSheetRow(
    COLUMNS,
    {
      id: "row-1",
      description: "2x4 troffer",
      ledRetrofit: "LED kit",
      qty: 212,
      wattsBefore: 96,
      wattsAfter: 40,
      laborMinutes: 25,
      materialCost: 48.5,
      markupPct: 15,
      miscCost: 0,
      recyclingCost: 0,
      incentivePerFixture: 0,
      customFields: {},
      notes: "",
    },
    { laborRate: 68, isLaborOnly: false, incentivesEnabled: true },
  ).scope,
  rowNumber: 1,
  formatCurrency: (value: number) => `$${value.toFixed(2)}`,
};

const userColumn: SheetColumn = {
  key: "c_extra",
  label: "Recycling $/fixture",
  type: "formula",
  formula: "",
  format: "currency",
};

function setup(column: SheetColumn = userColumn, readOnly = false) {
  const onChange = vi.fn<(patch: Partial<SheetColumn>) => void>();
  const view = render(
    <ColumnEditor
      column={column}
      references={REFERENCES}
      onChange={onChange}
      preview={PREVIEW}
      readOnly={readOnly}
    />,
  );
  return { onChange, view };
}

describe("the chips that replace typing identifiers from memory", () => {
  it("offers every numeric column by its on-screen name", () => {
    setup();
    expect(screen.getByRole("button", { name: "Insert qty" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Insert labor_min_fixture" }),
    ).toBeVisible();
    // Both the label and the name to use are shown, because the complaint was
    // not knowing which was which.
    const chip = screen.getByRole("button", { name: "Insert qty" });
    expect(chip).toHaveTextContent("Qty");
    expect(chip).toHaveTextContent("qty");
  });

  it("does not offer text columns", () => {
    setup();
    expect(
      screen.queryByRole("button", { name: /Insert notes/ }),
    ).not.toBeInTheDocument();
  });

  it("never offers the column being edited — that can only be circular", () => {
    const subtotal = COLUMNS.find((c) => c.role === "subtotal")!;
    setup(subtotal);
    expect(
      screen.queryByRole("button", { name: "Insert subtotal" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Insert qty" })).toBeVisible();
  });

  it("inserts a column's name when its chip is clicked", async () => {
    const user = userEvent.setup();
    const { onChange } = setup();
    await user.click(screen.getByRole("button", { name: "Insert qty" }));
    expect(onChange).toHaveBeenCalledWith({ formula: "qty" });
  });

  it("inserts operators too, so a formula can be built entirely by clicking", async () => {
    const user = userEvent.setup();
    const { onChange } = setup({ ...userColumn, formula: "qty" });
    await user.click(screen.getByRole("button", { name: "Multiply" }));
    expect(onChange).toHaveBeenCalledWith({ formula: "qty * " });
  });

  it("inserts at the cursor, not at the end", async () => {
    const user = userEvent.setup();
    const { onChange } = setup({ ...userColumn, formula: "() * 2" });
    const box = screen.getByLabelText("Formula", { selector: "input" });
    // Put the caret between the brackets.
    await user.click(box);
    (box as HTMLInputElement).setSelectionRange(1, 1);
    await user.click(screen.getByRole("button", { name: "Insert qty" }));
    expect(onChange).toHaveBeenCalledWith({ formula: "(qty) * 2" });
  });
});

describe("the live preview", () => {
  it("shows what the formula works out to on a row with values", () => {
    setup({ ...userColumn, formula: "qty * 2" });
    const feedback = document.querySelector('[data-formula-feedback="ok"]');
    expect(feedback).toHaveTextContent("On row 1");
    expect(feedback).toHaveTextContent("424");
  });

  it("formats a money result the way the sheet does", () => {
    setup({ ...userColumn, formula: "material_cost * 1.5" });
    expect(
      document.querySelector('[data-formula-feedback="ok"]'),
    ).toHaveTextContent("$72.75");
  });

  it("names a column that doesn't exist instead of failing silently later", () => {
    setup({ ...userColumn, formula: "labour_min * 2" });
    const feedback = document.querySelector('[data-formula-feedback="error"]');
    expect(feedback).toHaveTextContent("labour_min");
    expect(feedback).toHaveTextContent("no column called");
  });

  it("reports a structural mistake in the engine's own words", () => {
    setup({ ...userColumn, formula: "(qty * 2" });
    expect(
      document.querySelector('[data-formula-feedback="error"]'),
    ).toHaveTextContent(/parenthesis/i);
  });

  it("says what to do when there is no formula yet", () => {
    setup();
    expect(screen.getByText(/Click the columns and operators/)).toBeVisible();
  });

  it("still validates the shape when the sheet has no values to preview", () => {
    const onChange = vi.fn();
    render(
      <ColumnEditor
        column={{ ...userColumn, formula: "qty * 2" }}
        references={REFERENCES}
        onChange={onChange}
        preview={null}
      />,
    );
    const feedback = document.querySelector('[data-formula-feedback="ok"]');
    expect(feedback).toHaveTextContent("reads correctly");
    // And it does not invent a number.
    expect(feedback).not.toHaveTextContent("On row");
  });
});

describe("what a column is", () => {
  it("offers one choice where there used to be two dropdowns", async () => {
    const user = userEvent.setup();
    const { onChange } = setup({ ...userColumn, type: "number" });
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Currency/ }));
    expect(onChange).toHaveBeenCalledWith({
      type: "number",
      format: "currency",
    });
  });

  it("seeds the standard formula when a seeded column becomes calculated again", async () => {
    const user = userEvent.setup();
    const unitPrice = COLUMNS.find((c) => c.role === "unitPrice")!;
    const { onChange } = setup({ ...unitPrice, type: "number", formula: "" });
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Calculated/ }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "formula",
        formula: "labor_cost + material_sell + recycling_cost + misc_cost",
      }),
    );
  });

  it("says what a standard column feeds, and the name formulas use for it", () => {
    const qty = COLUMNS.find((c) => c.role === "qty")!;
    setup(qty);
    expect(screen.getByText(/Feeds the quantity on the quote/)).toBeVisible();
  });

  it("offers to restore a rewritten standard formula", async () => {
    const user = userEvent.setup();
    const subtotal = COLUMNS.find((c) => c.role === "subtotal")!;
    const { onChange } = setup({
      ...subtotal,
      formula: "unit_price * qty * 2",
    });
    await user.click(screen.getByRole("button", { name: /Restore standard/ }));
    expect(onChange).toHaveBeenCalledWith({ formula: "unit_price * qty" });
  });
});

describe("read-only, as the quote page shows it", () => {
  it("shows the formula and what it computes, with nothing to click", () => {
    setup({ ...userColumn, formula: "qty * 2" }, true);
    expect(screen.getByDisplayValue("qty * 2")).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("button", { name: "Insert qty" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(
      document.querySelector('[data-formula-feedback="ok"]'),
    ).toHaveTextContent("424");
  });
});

describe("the formulas the app itself ships", () => {
  /**
   * Regression: the name check only knew each column's label-derived name, so
   * `labor_minutes / 60 * labor_rate` — the seeded Labor $/fixture formula,
   * written with ROLE names — was reported as "there is no column called
   * labor_minutes" on every project that had it. A browser run caught it.
   */
  it("accepts a column's role name as well as its label name", () => {
    const laborCost = COLUMNS.find((c) => c.role === "laborCost")!;
    render(
      <ColumnEditor
        column={laborCost}
        references={REFERENCES}
        onChange={vi.fn()}
        preview={PREVIEW}
      />,
    );
    expect(
      document.querySelector('[data-formula-feedback="error"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-formula-feedback="ok"]'),
    ).toHaveTextContent("works out to");
  });

  it("accepts every seeded formula on a sheet whose columns were renamed", () => {
    const renamed = COLUMNS.map((c) =>
      c.role === "qty" ? { ...c, label: "How many?" } : c,
    );
    const references = formulaReferences(renamed);
    for (const column of renamed.filter((c) => c.type === "formula")) {
      const { unmount } = render(
        <ColumnEditor
          column={column}
          references={references}
          onChange={vi.fn()}
          preview={PREVIEW}
        />,
      );
      expect(
        document.querySelector('[data-formula-feedback="error"]'),
        `${column.label}: ${column.formula}`,
      ).toBeNull();
      unmount();
    }
  });
});
