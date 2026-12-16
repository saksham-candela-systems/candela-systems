/**
 * src/lib/sheetColumns.ts
 *
 * The Job Costing spreadsheet's column model.
 *
 * There is no such thing as a "built-in" column any more: a new project is
 * SEEDED with the twelve columns below, and from then on every one of them can
 * be renamed, retyped, re-formulated, reordered or deleted exactly like a
 * column the user adds themselves.
 *
 * What keeps the quote working while all of that is true is `role`: a stable
 * binding from a column to the thing it feeds (`qty`, `materialCost`, …). The
 * label is free text and only ever a display concern; the role is what the
 * submit path reads. Rename "Qty" to "How many?" and the quote is unaffected.
 *
 * Kept out of the route file so the seeding, ordering and formula-resolution
 * rules can be unit-tested on their own.
 */

import { evaluateFormula, uniqueIdentifiers } from "@/lib/formula";
import { effectiveRowTaxPct } from "@/lib/itemTax";
import { roundToCent } from "@/lib/round";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type SheetColumnType = "text" | "number" | "formula";
export type SheetColumnFormat = "number" | "currency";

/**
 * What a column feeds. Undefined for user-added columns, which are free-form
 * and are stored per row in `customFields`.
 *
 *   text inputs      description, ledRetrofit, notes
 *   numeric inputs   qty, wattsBefore, wattsAfter, laborMinutes, materialCost,
 *                    markupPct, miscCost, recyclingCost, incentivePerFixture
 *   calculated       laborCost, materialSell, unitPrice, subtotal
 */
export type SheetColumnRole =
  | "description"
  | "ledRetrofit"
  | "notes"
  | "qty"
  | "wattsBefore"
  | "wattsAfter"
  | "laborMinutes"
  | "materialCost"
  | "markupPct"
  | "miscCost"
  | "recyclingCost"
  | "incentivePerFixture"
  | "laborCost"
  | "materialSell"
  | "unitPrice"
  | "subtotal"
  /**
   * Item-level sales tax. Never stored in a sheet's column list — the grid
   * inserts them (see `itemTaxColumns`) only when the sheet is in item mode.
   */
  | "taxRate"
  | "taxAmount";

export type SheetColumn = {
  key: string;
  label: string;
  type: SheetColumnType;
  /** Only meaningful when `type === "formula"`. */
  formula: string;
  /** Display format for number/formula columns. */
  format: SheetColumnFormat;
  /** Stable binding to the quote. Absent on user-added columns. */
  role?: SheetColumnRole;
  /**
   * Width in pixels, set by dragging the column's edge on the sheet. Absent
   * until someone resizes it, in which case `columnWidth()` decides — so a
   * column that has never been touched follows the standard sizing and can
   * change with the design, while a deliberately sized one is left alone.
   */
  width?: number;
  /**
   * Hidden on the grid. Absent (not `false`) when shown, so an untouched
   * column stores nothing and the sheet's saved shape is unchanged for every
   * project that never hides one.
   *
   * DISPLAY ONLY. The value is still stored, still exported and still
   * projected onto the quote — see `isHiddenColumn`. Hiding is for reading a
   * wide sheet, never for taking a charge off the customer's total.
   */
  hidden?: boolean;
};

/** The per-row state the sheet reads and writes (mirrors `DraftGridRow`). */
export type SheetRow = {
  unresolvedRates?: string;
  id: string;
  description: string;
  ledRetrofit: string;
  qty: number;
  /**
   * Existing and proposed wattage per fixture.
   *
   * **`null` means unknown and is NOT the same as 0.** A `wattsAfter` of 0 is a
   * real, meaningful value — a fixture that is being removed or delamped — so
   * the two must stay distinguishable all the way from this cell through the
   * snapshot and the projection into `line_items`. Everything that adds them up
   * treats `null` as contributing nothing, which is what keeps a quote with no
   * wattage priced exactly as it was before these columns existed; what changes
   * is that the quote can now SAY the wattage is missing instead of printing a
   * confident 0.0 kW.
   */
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutes: number;
  materialCost: number;
  markupPct: number;
  miscCost: number;
  /** Disposal/recycling charge per fixture. Feeds `line_items.recyclingCostPer`. */
  recyclingCost: number;
  incentivePerFixture: number;
  customFields: Record<string, string>;
  /** Unit of measure; absent = EA. See `DraftGridRow.unit`. */
  unit?: string;
  notes: string;
  /** Item-level tax choice; absent = inherit the project default. */
  taxChoice?: "default" | "custom" | "none";
  /** Custom rate, percentage, as typed (may be invalid until corrected). */
  taxRatePct?: number | string | null;
};

export type SheetContext = {
  laborRate: number;
  /** Labor-only jobs price no material, so material inputs read as 0. */
  isLaborOnly: boolean;
  /** Incentives off ⇒ the per-fixture incentive is not counted. */
  incentivesEnabled: boolean;
  /** Item-level tax: the project default rate (percentage). Only read by a Tax amount column. */
  defaultTaxPct?: number | string | null;
};

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

/** Roles whose value the user types in. */
export const TEXT_ROLES = ["description", "ledRetrofit", "notes"] as const;

export const NUMERIC_INPUT_ROLES = [
  "qty",
  "wattsBefore",
  "wattsAfter",
  "laborMinutes",
  "materialCost",
  "markupPct",
  "miscCost",
  "recyclingCost",
  "incentivePerFixture",
] as const;

/**
 * Numeric roles where an empty cell means "unknown", not zero.
 *
 * Only the wattage pair: a blank wattage is a fixture nobody has measured,
 * while a blank cost is genuinely $0. Keeping the distinction is what lets the
 * quote report "wattage missing on 12 of 40 lines" rather than claiming a
 * 0.0 kW load reduction it has no evidence for.
 */
export const NULLABLE_NUMERIC_ROLES: SheetColumnRole[] = [
  "wattsBefore",
  "wattsAfter",
];

/** True when a blank cell in this column should be stored as `null`, not 0. */
export function isNullableNumericColumn(col: SheetColumn): boolean {
  return !!col.role && NULLABLE_NUMERIC_ROLES.includes(col.role);
}

/** Roles whose value is calculated from the others. */
export const CALCULATED_ROLES = [
  "laborCost",
  "materialSell",
  "unitPrice",
  "subtotal",
  "taxAmount",
] as const;

/**
 * The name a role always answers to inside a formula, whatever its column is
 * currently called. A column is additionally reachable by the slug of its own
 * label (see `columnIdentifiers`), so both `qty` and `how_many` work after a
 * rename.
 */
export const ROLE_IDENTIFIER: Record<SheetColumnRole, string> = {
  description: "description",
  ledRetrofit: "led_retrofit",
  notes: "notes",
  qty: "qty",
  wattsBefore: "watts_before",
  wattsAfter: "watts_after",
  laborMinutes: "labor_minutes",
  materialCost: "material_cost",
  markupPct: "markup_pct",
  miscCost: "misc_cost",
  recyclingCost: "recycling_cost",
  incentivePerFixture: "incentive_per_fixture",
  laborCost: "labor_cost",
  materialSell: "material_sell",
  unitPrice: "unit_price",
  subtotal: "subtotal",
  taxRate: "sales_tax_rate",
  taxAmount: "tax_amount",
};

/** Plain-English note shown in a column's settings, so a rename isn't scary. */
export const ROLE_DESCRIPTION: Record<SheetColumnRole, string> = {
  description: "Feeds the fixture description on the quote.",
  ledRetrofit: "Feeds the proposed retrofit shown on the quote.",
  notes:
    "The audit note for this line — e.g. whether it's an LED kit or an LED lamp. Internal: it appears on the detailed quote and PDF, never on the customer summary.",
  qty: "Feeds the quantity on the quote — every line total uses it.",
  wattsBefore:
    "Watts each existing fixture draws today. Drives the load reduction, the energy savings and the per-watt incentive. Leave blank if it isn't known — blank is not the same as 0, and the quote says so rather than claiming no reduction.",
  wattsAfter:
    "Watts each fixture will draw after the retrofit. Enter 0 for a fixture being removed or delamped; leave blank if it isn't known.",
  laborMinutes: "Minutes per fixture. Priced at the internal labor rate.",
  materialCost:
    "What one fixture's material costs you, before markup. Never the marked-up price — the sheet works that out in Material Sell.",
  markupPct: "Markup applied to this line's material cost.",
  miscCost: "Extra cost per fixture, added to the unit price.",
  recyclingCost:
    "Disposal and recycling charge per fixture, added to the unit price on the quote.",
  incentivePerFixture: "Rebate credited per fixture on the quote.",
  laborCost: "Calculated labor cost per fixture.",
  materialSell: "Calculated material price after markup.",
  unitPrice: "Calculated price per fixture — drives the quote total.",
  subtotal: "Calculated line total — drives the quote total.",
  taxRate:
    "This row's sales tax: the project default, a custom rate, or no tax.",
  taxAmount: "Calculated sales tax on this row's material selling amount.",
};

// ---------------------------------------------------------------------------
// Column widths
// ---------------------------------------------------------------------------

/**
 * Column sizing for the sheet.
 *
 * The sheet lays its columns out at a fixed width (like a spreadsheet) rather
 * than letting the browser share space out by content, so the width a user
 * drags a column to is exactly the width it keeps.
 */
export const MIN_COLUMN_WIDTH = 64;
export const MAX_COLUMN_WIDTH = 640;

/** Standard width of a column nobody has resized, by what it holds. */
export const DEFAULT_TEXT_COLUMN_WIDTH = 190;
export const DEFAULT_VALUE_COLUMN_WIDTH = 124;

/** The width a column is rendered at: the user's own, else the standard one. */
export function columnWidth(col: SheetColumn): number {
  if (typeof col.width === "number" && Number.isFinite(col.width)) {
    return clampColumnWidth(col.width);
  }
  return col.type === "text"
    ? DEFAULT_TEXT_COLUMN_WIDTH
    : DEFAULT_VALUE_COLUMN_WIDTH;
}

/** Keeps a dragged width usable — a column can neither vanish nor run away. */
export function clampColumnWidth(width: number): number {
  return Math.max(
    MIN_COLUMN_WIDTH,
    Math.min(MAX_COLUMN_WIDTH, Math.round(width)),
  );
}

/**
 * Roles the quote's money depends on. Removing one is warned about.
 *
 * The wattage pair is here because it is not only a physics figure: the quote's
 * per-watt incentive and the Made-in-IL bonus are both derived from
 * `wattsBefore − wattsAfter`, so losing the ability to edit them moves real
 * dollars.
 */
export const PRICING_ROLES: SheetColumnRole[] = [
  "qty",
  "wattsBefore",
  "wattsAfter",
  "laborMinutes",
  "materialCost",
  "markupPct",
  "miscCost",
  "recyclingCost",
  "unitPrice",
  "subtotal",
];

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

/**
 * The columns a brand-new project starts with. Keys are stable strings (not
 * generated ids) so a saved sheet reopens with the same columns even if the
 * seed list is reordered in a later release.
 *
 * The three calculated ones ship with their real formula filled in and
 * editable — that's the point: the arithmetic the app used to hide is now
 * shown, and can be replaced.
 */
export function defaultSheetColumns(): SheetColumn[] {
  return [
    {
      key: "col_description",
      label: "Existing Fixture Type",
      type: "text",
      formula: "",
      format: "number",
      role: "description",
    },
    {
      key: "col_led_retrofit",
      label: "Proposed Retrofit Solution",
      type: "text",
      formula: "",
      format: "number",
      role: "ledRetrofit",
    },
    {
      key: "col_qty",
      label: "Qty",
      type: "number",
      formula: "",
      format: "number",
      role: "qty",
    },
    /**
     * The before/after wattage of one fixture, sitting with Qty because the
     * three of them together are what the load reduction, the energy saving
     * and the per-watt incentive are calculated from — an audit reads them off
     * the same row of the sheet it came from.
     *
     * A blank cell is stored as `null` ("nobody measured this"), which is a
     * different thing from a typed 0 ("this fixture is being removed").
     */
    {
      key: "col_watts_before",
      label: "Watts Before",
      type: "number",
      formula: "",
      format: "number",
      role: "wattsBefore",
    },
    {
      key: "col_watts_after",
      label: "Watts After",
      type: "number",
      formula: "",
      format: "number",
      role: "wattsAfter",
    },
    {
      key: "col_labor_minutes",
      label: "Labor Min/fixture",
      type: "number",
      formula: "",
      format: "number",
      role: "laborMinutes",
    },
    {
      key: "col_labor_cost",
      label: "Labor $/fixture",
      type: "formula",
      formula: "labor_minutes / 60 * labor_rate",
      format: "currency",
      role: "laborCost",
    },
    /**
     * What the material COSTS, never what it sells for.
     *
     * The label spells out "before markup" because the two were mistaken for
     * each other on a real project: somebody pasted the Material Sell column
     * into this one, so every figure already carried the 15% and the quote
     * applied it a second time. Nothing in the arithmetic could catch that —
     * both screens faithfully marked up whatever they were given — so the
     * only defence is a heading that cannot be read as "the material price".
     */
    {
      key: "col_material_cost",
      label: "Material cost/ea (before markup)",
      type: "number",
      formula: "",
      format: "currency",
      role: "materialCost",
    },
    {
      key: "col_markup_pct",
      label: "Markup %",
      type: "number",
      formula: "",
      format: "number",
      role: "markupPct",
    },
    {
      key: "col_material_sell",
      label: "Material Sell",
      type: "formula",
      formula: "material_cost * (1 + markup_pct / 100)",
      format: "currency",
      role: "materialSell",
    },
    {
      key: "col_misc_cost",
      label: "Misc/fixture",
      type: "number",
      formula: "",
      format: "currency",
      role: "miscCost",
    },
    /**
     * Disposal/recycling per fixture. The quote's line editor has always had a
     * "Recycling/ea" column and `computeQuote` has always charged it inside the
     * price per fixture — the intake form simply had nowhere to type it, so the
     * projection hardcoded "0" and wiped whatever had been entered on the quote
     * the next time the form was saved.
     */
    {
      key: "col_recycling_cost",
      label: "Recycling/ea",
      type: "number",
      formula: "",
      format: "currency",
      role: "recyclingCost",
    },
    {
      key: "col_incentive",
      label: "Incentive/fixture",
      type: "number",
      formula: "",
      format: "currency",
      role: "incentivePerFixture",
    },
    {
      key: "col_unit_price",
      label: "Unit Price",
      type: "formula",
      // Recycling is in here because `computeQuote` charges it per fixture
      // (labor + material sell + recycling + misc). Leaving it out would mean
      // the form's Estimated Project Total and the quote's total disagreed the
      // moment anyone typed a recycling cost. Sheets already saved keep their
      // own stored formula, so no existing project's arithmetic moves.
      formula: "labor_cost + material_sell + recycling_cost + misc_cost",
      format: "currency",
      role: "unitPrice",
    },
    {
      key: "col_subtotal",
      label: "Subtotal",
      type: "formula",
      formula: "unit_price * qty",
      format: "currency",
      role: "subtotal",
    },
    /**
     * The audit note for the line. A column, not just the note icon in the
     * row's actions, so that the Notes column of an underwriting spreadsheet
     * comes across with the rest of a paste — the detail that says whether a
     * line is an LED kit or an LED lamp. Both edit the same value.
     *
     * Last, because it is prose: it is the one column that wants to be wide,
     * and it must not push the priced columns off the side of the sheet.
     */
    {
      key: "col_notes",
      label: "Notes",
      type: "text",
      formula: "",
      format: "number",
      role: "notes",
      width: 240,
    },
  ];
}

/**
 * Seed roles that were added to the model after sheets were already being
 * saved, with the payload version they arrived in.
 *
 * A stored sheet is only topped up with a role newer than the version it was
 * saved at. Without the version check, a column somebody deliberately removed
 * would be silently reinstated every time they reopened the form.
 */
const ROLES_ADDED_BY_VERSION: { role: SheetColumnRole; addedIn: number }[] = [
  { role: "notes", addedIn: 2 },
  { role: "wattsBefore", addedIn: 3 },
  { role: "wattsAfter", addedIn: 3 },
  { role: "recyclingCost", addedIn: 3 },
];

/**
 * Seeded formulas that had to change when a new column arrived, with the exact
 * text they used to ship as.
 *
 * Adding the Recycling/ea column to an old sheet is not enough on its own: that
 * sheet's stored Unit Price formula was written before the column existed and
 * doesn't mention it, so typing a recycling cost would change nothing at all
 * and say nothing about why. The formula is therefore refreshed too — but ONLY
 * when it is still byte-identical to the version it shipped as, so a formula
 * anybody has rewritten is left completely alone. Same rule as
 * `prompt_configs.is_customized`: repair an untouched default, never overwrite
 * a deliberate choice.
 */
const FORMULAS_UPDATED_BY_VERSION: {
  role: SheetColumnRole;
  addedIn: number;
  previous: string;
}[] = [
  {
    role: "unitPrice",
    addedIn: 3,
    previous: "labor_cost + material_sell + misc_cost",
  },
];

/**
 * Seeded labels that changed, with the exact text they used to ship as.
 *
 * A heading that only gets clearer on sheets created from now on fixes
 * nothing: the projects where cost and sell have already been confused are
 * precisely the ones that exist. So a stored column is relabelled too — but
 * ONLY when its label is still byte-identical to the text it shipped as, so a
 * column anybody has renamed is left completely alone. Same rule as the
 * formula refresh above, and as `prompt_configs.is_customized`: repair an
 * untouched default, never overwrite a deliberate choice.
 *
 * Each entry is also an ALIAS for pasting (see `columnHeaderAliases`) — a
 * spreadsheet headed "Material Cost" must still land in this column by name,
 * or renaming it would quietly break the very workflow that caused the bug.
 */
const LABELS_UPDATED_BY_VERSION: {
  role: SheetColumnRole;
  addedIn: number;
  previous: string;
}[] = [{ role: "materialCost", addedIn: 4, previous: "Material Cost" }];

/**
 * Headings a pasted block may use for this column besides its current label.
 *
 * Only ever the labels the column itself used to ship with. A label somebody
 * chose is the matcher for their own sheet; this exists so that OUR renaming
 * a seeded column does not stop an estimator's spreadsheet matching it.
 */
export function columnHeaderAliases(col: SheetColumn): string[] {
  if (!col.role) return [];
  const role = col.role;
  return LABELS_UPDATED_BY_VERSION.filter(
    (c) => c.role === role && c.previous !== col.label,
  ).map((c) => c.previous);
}

/** The formula a seeded calculated column ships with, for "reset this formula". */
export function defaultFormulaForRole(role: SheetColumnRole): string {
  return defaultSheetColumns().find((c) => c.role === role)?.formula ?? "";
}

/**
 * Brings a saved column list up to the current model.
 *
 * Two different kinds of catching up happen here:
 *
 *  - Sheets saved before columns were configurable stored ONLY the user's own
 *    extra columns, because the rest were hardcoded in the page. Such a list
 *    has no roles at all, so the seeds are prepended and the user's columns
 *    keep their place after them — reopening an old draft or project shows the
 *    same sheet it always did, now fully editable.
 *
 *  - A sheet saved at an older payload version predates any role added since,
 *    so those columns are appended. `savedVersion` is what makes this safe: a
 *    sheet saved at the current version is left exactly as it is, so a column
 *    the user chose to remove stays removed.
 */
export function ensureSeededColumns(
  columns: SheetColumn[] | null | undefined,
  savedVersion?: number | null,
): SheetColumn[] {
  const list = (columns ?? []).map(normaliseColumn);
  // No roles at all: a pre-configurable sheet. Everything is new to it.
  if (!list.some((c) => c.role)) return [...defaultSheetColumns(), ...list];

  const version = savedVersion ?? 1;
  const seeds = defaultSheetColumns();
  const missing = ROLES_ADDED_BY_VERSION.filter(
    ({ role, addedIn }) =>
      version < addedIn && !list.some((c) => c.role === role),
  )
    .map(({ role }) => seeds.find((c) => c.role === role))
    .filter((c): c is SheetColumn => Boolean(c));

  // An untouched formula that predates a new column is brought up to date, so
  // the column actually does something once it appears. An untouched label
  // whose wording has since been corrected is brought up to date for the same
  // reason — a renamed column is left exactly as the user named it.
  const updated = list.map((col) => {
    let next = col;
    const formulaChange = FORMULAS_UPDATED_BY_VERSION.find(
      (c) =>
        c.role === next.role &&
        version < c.addedIn &&
        next.formula.trim() === c.previous,
    );
    if (formulaChange) {
      const seeded = seeds.find((c) => c.role === formulaChange.role);
      if (seeded) next = { ...next, formula: seeded.formula };
    }
    const labelChange = LABELS_UPDATED_BY_VERSION.find(
      (c) =>
        c.role === next.role &&
        version < c.addedIn &&
        next.label.trim() === c.previous,
    );
    if (labelChange) {
      const seeded = seeds.find((c) => c.role === labelChange.role);
      if (seeded) next = { ...next, label: seeded.label };
    }
    return next;
  });

  return missing.length > 0 ? [...updated, ...missing] : updated;
}

/** Fills in anything a stored column is missing, so the UI never sees undefined. */
function normaliseColumn(
  col: Partial<SheetColumn> & { key: string },
): SheetColumn {
  return {
    key: col.key,
    label: col.label ?? "",
    type: col.type ?? "text",
    formula: col.formula ?? "",
    format: col.format ?? "number",
    ...(col.role ? { role: col.role } : {}),
    ...(typeof col.width === "number" && Number.isFinite(col.width)
      ? { width: clampColumnWidth(col.width) }
      : {}),
    // Only a stored `true` hides a column, so anything unreadable reads as
    // shown — the safe direction for a figure that is on the customer's quote.
    ...(col.hidden === true ? { hidden: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Reading and writing a cell
// ---------------------------------------------------------------------------

/** The row field a role reads from and writes to. */
const ROLE_FIELD: Partial<Record<SheetColumnRole, keyof SheetRow>> = {
  description: "description",
  ledRetrofit: "ledRetrofit",
  notes: "notes",
  qty: "qty",
  wattsBefore: "wattsBefore",
  wattsAfter: "wattsAfter",
  laborMinutes: "laborMinutes",
  materialCost: "materialCost",
  markupPct: "markupPct",
  miscCost: "miscCost",
  recyclingCost: "recyclingCost",
  incentivePerFixture: "incentivePerFixture",
};

/** True when this column holds a value the user types (not a calculation). */
export function isInputColumn(col: SheetColumn): boolean {
  return col.type !== "formula";
}

// ---------------------------------------------------------------------------
// Item-level sales tax columns
// ---------------------------------------------------------------------------

export const TAX_RATE_COLUMN_KEY = "col_sales_tax";
export const TAX_AMOUNT_COLUMN_KEY = "col_tax_amount";

/**
 * The two built-in tax columns. Not part of any saved column list: the grid
 * adds them when the sheet is in item-level tax mode, so a legacy sheet's
 * saved columns (and their formulas) are never touched.
 */
export function itemTaxColumns(): SheetColumn[] {
  return [
    {
      key: TAX_RATE_COLUMN_KEY,
      label: "Sales tax",
      type: "text",
      formula: "",
      format: "number",
      role: "taxRate",
      width: 150,
    },
    {
      key: TAX_AMOUNT_COLUMN_KEY,
      label: "Tax amount",
      type: "formula",
      formula: "",
      format: "currency",
      role: "taxAmount",
    },
  ];
}

/** Inserts the tax columns right after Subtotal (or at the end without one). */
export function withItemTaxColumns(columns: SheetColumn[]): SheetColumn[] {
  const tax = itemTaxColumns();
  const at = columns.findIndex((c) => c.role === "subtotal");
  if (at === -1) return [...columns, ...tax];
  return [...columns.slice(0, at + 1), ...tax, ...columns.slice(at + 1)];
}

/** What a Sales tax cell reads as — round-trips through `parseTaxCell`. */
export function formatTaxCell(
  row: Pick<SheetRow, "taxChoice" | "taxRatePct">,
): string {
  if (row.taxChoice === "none") return "No tax";
  if (row.taxChoice === "custom") {
    const v = row.taxRatePct;
    return v == null
      ? ""
      : `${String(v).trim()}${/^[\d.]+$/.test(String(v).trim()) ? "%" : ""}`;
  }
  return "Default";
}

/**
 * A typed/pasted/filled Sales tax cell → the row's choice.
 *  - "", "default", "use project default", "Default (8%)" → inherit
 *  - "no tax", "none", "exempt" → explicit no tax
 *  - "8.25", "8.25%", "0" → custom rate (0 is an explicit custom 0%)
 *  - anything else → custom with the raw text, flagged invalid — never
 *    silently turned into no tax or the default.
 */
export function parseTaxCell(
  raw: string,
): Pick<SheetRow, "taxChoice" | "taxRatePct"> {
  const t = String(raw ?? "").trim();
  const lower = t.toLowerCase();
  if (
    lower === "" ||
    lower.startsWith("default") ||
    lower.startsWith("use project default") ||
    lower === "inherit"
  ) {
    return { taxChoice: "default", taxRatePct: null };
  }
  if (
    lower === "no tax" ||
    lower === "none" ||
    lower === "exempt" ||
    lower === "no" ||
    lower === "tax exempt"
  ) {
    return { taxChoice: "none", taxRatePct: null };
  }
  const stripped = t
    .replace(/^custom\s*/i, "")
    .replace(/%$/, "")
    .trim();
  return { taxChoice: "custom", taxRatePct: stripped };
}

/**
 * True when this column's value is worked out rather than typed.
 *
 * The flag every renderer asks, so no component keeps its own list of which
 * columns are read-only. Two things make a column calculated: a seeded role
 * whose value is derived (`CALCULATED_ROLES`), and any column the user has
 * turned into a formula. `writeCell` already refuses both, so a component
 * that let one be typed into would offer an edit that silently does nothing.
 */
export function isCalculatedColumn(col: SheetColumn): boolean {
  if (col.type === "formula") return true;
  return (
    !!col.role && (CALCULATED_ROLES as readonly string[]).includes(col.role)
  );
}

/** Said of every calculated column, before whatever else its help says. */
export const CALCULATED_COLUMN_NOTE =
  "Calculated — not editable. It updates as the columns it is worked out from change.";

/**
 * Whether this column is hidden on the grid.
 *
 * Display only, and that boundary is load-bearing: a hidden column's value is
 * still stored, still exported to CSV and still projected onto the quote.
 * Hiding a priced column to make the sheet readable must never quietly take
 * its money off the customer's total.
 */
export function isHiddenColumn(col: SheetColumn): boolean {
  return col.hidden === true;
}

/** The same columns with one shown or hidden, for persisting the choice. */
export function setColumnHidden(
  columns: SheetColumn[],
  key: string,
  hidden: boolean,
): SheetColumn[] {
  return columns.map((col) => {
    if (col.key !== key) return col;
    if (hidden) return { ...col, hidden: true };
    // The key is DELETED rather than set to undefined, so showing a column
    // again leaves the sheet byte-identical to one that was never hidden.
    // `{...col, hidden: undefined}` would keep the key and make every saved
    // payload differ from an untouched one.
    const { hidden: _hidden, ...shown } = col;
    return shown;
  });
}

/**
 * The name a sheet op uses for this column's cell.
 *
 * The same mapping `readCell` and `writeCell` use, exposed because a diff
 * addresses cells by row field (`"materialCost"`, `"custom:xyz"`) while the
 * grid addresses them by column. Anything that highlights "this cell is about
 * to change" has to translate between the two, and it must translate the same
 * way the write does or it will outline the wrong cell.
 *
 * A calculated column has no field of its own — it has no stored value to
 * change — so it returns null.
 */
export function cellField(col: SheetColumn): string | null {
  if (col.type === "formula") return null;
  const field = col.role ? ROLE_FIELD[col.role] : undefined;
  return field ? String(field) : `${CUSTOM_CELL_PREFIX}${col.key}`;
}

/**
 * Prefix addressing a user-added column's cell, matching `sheetModel`'s
 * `CUSTOM_FIELD_PREFIX`. Duplicated rather than imported: `sheetModel` imports
 * this module, and the two-character string is not worth a cycle.
 */
const CUSTOM_CELL_PREFIX = "custom:";

/** The editable string shown in a cell. */
export function readCell(row: SheetRow, col: SheetColumn): string {
  if (col.role && row.unresolvedRates?.split(",").includes(col.role)) return "";
  if (col.role === "taxRate") return formatTaxCell(row);
  const field = col.role ? ROLE_FIELD[col.role] : undefined;
  if (field) {
    const value = row[field];
    return typeof value === "number" ? String(value) : String(value ?? "");
  }
  return row.customFields[col.key] ?? "";
}

/**
 * The row patch for a typed cell value. Numeric roles are parsed; a role-less
 * column is stored verbatim under its key, so retyping a column from text to
 * number never loses what was already entered.
 */
export function writeCell(
  row: SheetRow,
  col: SheetColumn,
  raw: string,
): Partial<SheetRow> {
  if (col.role === "taxRate") return parseTaxCell(raw);
  if (col.role === "taxAmount") return {};
  const field = col.role ? ROLE_FIELD[col.role] : undefined;
  if (!field) {
    return { customFields: { ...row.customFields, [col.key]: raw } };
  }
  if (field === "description" || field === "ledRetrofit" || field === "notes") {
    return { [field]: raw } as Partial<SheetRow>;
  }
  // Clearing a wattage cell means "unknown", so it must not collapse to 0 —
  // a typed 0 is a real answer (a fixture being removed) and the two have to
  // stay tellable apart for the quote to report missing wattage honestly.
  if (isNullableNumericColumn(col)) {
    return { [field]: parseNullableNumericCell(raw) } as Partial<SheetRow>;
  }
  return {
    [field]: parseNumericCell(raw),
    ...(row.unresolvedRates && col.role
      ? {
          unresolvedRates: row.unresolvedRates
            .split(",")
            .filter((f) => f !== col.role)
            .join(","),
        }
      : {}),
  } as Partial<SheetRow>;
}

/** Parses a typed cell into a number, tolerating partial input like "" or "-". */
export function parseNumericCell(raw: string): number {
  const cleaned = String(raw ?? "").replace(/[^0-9.-]/g, "");
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Same, but an empty or not-yet-a-number cell reads as `null` rather than 0.
 *
 * `"0"` still parses to `0`, which is the whole point: the difference between
 * "nobody measured this fixture" and "this fixture draws nothing afterwards"
 * is the difference between an honest quote and a fabricated one.
 */
export function parseNullableNumericCell(raw: string): number | null {
  const cleaned = String(raw ?? "").replace(/[^0-9.-]/g, "");
  if (cleaned.trim() === "") return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

// ---------------------------------------------------------------------------
// Formula resolution
// ---------------------------------------------------------------------------

/** Formula-safe names for each column, derived from its current label. */
export function columnIdentifiers(columns: SheetColumn[]): string[] {
  return uniqueIdentifiers(columns.map((c) => c.label?.trim() || c.key));
}

export type CellError = "unknown" | "circular";

export type SheetRowResult = {
  /** Calculated value per column key (number/formula columns only). */
  values: Record<string, number | null>;
  /** Why a formula produced nothing, per column key. */
  errors: Record<string, CellError>;
  /** Every name a formula on this row could have referenced, with its value. */
  scope: Record<string, number>;
};

/**
 * The standard arithmetic, used as the fallback for any calculated role whose
 * column the user has deleted or turned into a plain input. Without this,
 * deleting "Material Sell" would break the Unit Price formula that references
 * it — instead `material_sell` keeps answering with the standard calculation.
 */
export function standardRoleValues(row: SheetRow, ctx: SheetContext) {
  const laborCost =
    (Math.max(0, num(row.laborMinutes)) / 60) * num(ctx.laborRate);
  const materialCost = ctx.isLaborOnly ? 0 : money(row.materialCost);
  const materialSell =
    materialCost * (1 + Math.max(0, num(row.markupPct)) / 100);
  const miscCost = money(row.miscCost);
  // Matches `computeQuote`'s price per fixture exactly — labor + material sell
  // + recycling + misc — so the sheet's total and the quote's total agree.
  const recyclingCost = money(row.recyclingCost);
  const unitPrice = laborCost + materialSell + recyclingCost + miscCost;
  const subtotal = unitPrice * Math.max(0, num(row.qty));
  return {
    laborCost,
    materialSell,
    unitPrice,
    subtotal,
    materialCost,
    miscCost,
    recyclingCost,
  };
}

function num(v: unknown): number {
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A money cell, clamped at zero and rounded to the cent.
 *
 * Mirrors `safeNonNegMoney` in `@/lib/sheetModel`, which is what the
 * projection stores — so a cost pasted with more precision than a cent (a
 * supplier figure, a formula result) is priced here at the same rounded
 * number the quote will charge. Without the rounding the grid's Material
 * Sell total and the quote's Materials drift apart by cents that nobody can
 * account for, which is the smallest version of the "these two totals
 * disagree" report. `materialSellAgrees.test.ts` pins it.
 */
function money(v: unknown): number {
  const parsed = Math.max(0, num(v));
  return Math.round(parsed * 100) / 100;
}

/**
 * Calculates every column on one row.
 *
 * Formulas are resolved by repeated passes rather than in column order, so a
 * column may reference one that sits to its right, or one added later — the
 * order columns happen to be arranged in is a display choice and must not
 * change any number. Each pass resolves whatever formulas now have all their
 * inputs; when a pass resolves nothing, the rest are genuinely unresolvable
 * (a typo, or two formulas referencing each other) and are reported as errors
 * rather than silently showing 0.
 */
export function evaluateSheetRow(
  columns: SheetColumn[],
  row: SheetRow,
  ctx: SheetContext,
): SheetRowResult {
  const identifiers = columnIdentifiers(columns);
  const standard = standardRoleValues(row, ctx);

  const scope: Record<string, number> = {
    labor_rate: num(ctx.laborRate),
  };
  const values: Record<string, number | null> = {};
  const errors: Record<string, CellError> = {};

  // ── 1. Typed inputs ────────────────────────────────────────────────────
  const inputForRole: Record<string, number> = {
    qty: num(row.qty),
    // A formula has to be given a number, so an unknown wattage reads as 0
    // here — the same contribution it makes to every total. What "unknown"
    // costs is reported next to the figures it affects, not smuggled into the
    // arithmetic (see `computeQuote`'s missing-wattage count).
    watts_before: num(row.wattsBefore),
    watts_after: num(row.wattsAfter),
    labor_minutes: num(row.laborMinutes),
    material_cost: standard.materialCost,
    markup_pct: num(row.markupPct),
    misc_cost: standard.miscCost,
    recycling_cost: standard.recyclingCost,
    incentive_per_fixture: ctx.incentivesEnabled
      ? num(row.incentivePerFixture)
      : 0,
  };
  Object.assign(scope, inputForRole);

  columns.forEach((col, i) => {
    const identifier = identifiers[i];
    if (col.type === "formula") return;
    if (col.role && ROLE_IDENTIFIER[col.role] in inputForRole) {
      // Reachable by its label as well as by its role name.
      scope[identifier] = inputForRole[ROLE_IDENTIFIER[col.role]];
      values[col.key] = inputForRole[ROLE_IDENTIFIER[col.role]];
      return;
    }
    if (col.type === "number") {
      const value = parseNumericCell(row.customFields[col.key] ?? "");
      scope[identifier] = value;
      values[col.key] = value;
    }
    // Text columns hold no numeric value and stay out of scope entirely, so
    // referencing one is an error the user can see rather than a silent 0.
  });

  // ── 2. Calculated roles with no formula column of their own ────────────
  const ownedIdentifiers = new Set<string>();
  columns.forEach((col, i) => {
    if (col.type !== "formula") return;
    ownedIdentifiers.add(identifiers[i]);
    if (col.role) ownedIdentifiers.add(ROLE_IDENTIFIER[col.role]);
  });
  const fallbacks: Record<string, number> = {
    labor_cost: standard.laborCost,
    material_sell: standard.materialSell,
    unit_price: standard.unitPrice,
    subtotal: standard.subtotal,
  };
  for (const [name, value] of Object.entries(fallbacks)) {
    if (!ownedIdentifiers.has(name)) scope[name] = value;
  }

  // ── 3. Formulas, by repeated passes until nothing new resolves ─────────
  const pending = columns
    .map((col, i) => ({ col, identifier: identifiers[i] }))
    .filter(({ col }) => col.type === "formula" && col.role !== "taxAmount");

  let remaining = pending;
  while (remaining.length > 0) {
    const stillPending: typeof remaining = [];
    let progressed = false;

    for (const entry of remaining) {
      const { col, identifier } = entry;
      if (!col.formula?.trim()) {
        values[col.key] = null;
        errors[col.key] = "unknown";
        progressed = true;
        continue;
      }
      const result = evaluateFormula(col.formula, scope);
      if (result === null) {
        stillPending.push(entry);
        continue;
      }
      values[col.key] = result;
      scope[identifier] = result;
      if (col.role) scope[ROLE_IDENTIFIER[col.role]] = result;
      progressed = true;
    }

    if (!progressed) {
      // Nothing moved this pass: whatever is left can never resolve.
      for (const { col } of stillPending) {
        values[col.key] = null;
        errors[col.key] = referencesPending(
          col.formula,
          stillPending,
          identifiers,
          columns,
        )
          ? "circular"
          : "unknown";
      }
      break;
    }
    remaining = stillPending;
  }

  // ── 4. Item-level tax: same rule and rounding as `computeQuote` ────────
  //    Taxable = the STANDARD material sell × qty (what the quote taxes),
  //    never cost, labor, misc or recycling.
  for (const col of columns) {
    if (col.role !== "taxAmount") continue;
    const pct = effectiveRowTaxPct(
      row.taxChoice,
      row.taxRatePct,
      ctx.defaultTaxPct,
    );
    if (pct == null) {
      values[col.key] = null;
      continue;
    }
    values[col.key] = roundToCent(
      Math.max(0, standard.materialSell * Math.max(0, num(row.qty))) *
        (pct / 100),
    );
  }

  return { values, errors, scope };
}

/** True when a stuck formula mentions another stuck formula — i.e. a loop. */
function referencesPending(
  formula: string,
  stillPending: { col: SheetColumn; identifier: string }[],
  identifiers: string[],
  columns: SheetColumn[],
): boolean {
  const names = new Set<string>();
  for (const { col } of stillPending) {
    const idx = columns.indexOf(col);
    if (idx >= 0) names.add(identifiers[idx]);
    if (col.role) names.add(ROLE_IDENTIFIER[col.role]);
  }
  const mentioned = formula.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [];
  return mentioned.some((word) => names.has(word));
}

/**
 * Every name available to formulas on this sheet, for the help text under the
 * formula box. Built from the live columns, so it's always the truth.
 */
export function availableIdentifiers(columns: SheetColumn[]): string[] {
  const identifiers = columnIdentifiers(columns);
  const names = new Set<string>(["labor_rate"]);
  columns.forEach((col, i) => {
    if (col.type === "text") return;
    names.add(identifiers[i]);
    if (col.role) names.add(ROLE_IDENTIFIER[col.role]);
  });
  // The standard calculations always answer, even with their column deleted.
  for (const name of [
    "labor_cost",
    "material_sell",
    "unit_price",
    "subtotal",
  ]) {
    names.add(name);
  }
  return [...names];
}

/**
 * Whether a column applies to the current job. A labor-only job prices no
 * material, and per-fixture incentives only exist when incentives are on —
 * matching what the sheet has always done, but now keyed on the role instead
 * of a hardcoded column position, so it survives renaming and reordering.
 */
export function isColumnApplicable(
  col: SheetColumn,
  ctx: Pick<SheetContext, "isLaborOnly" | "incentivesEnabled">,
): boolean {
  if (
    ctx.isLaborOnly &&
    (col.role === "materialCost" ||
      col.role === "markupPct" ||
      col.role === "materialSell")
  ) {
    return false;
  }
  if (!ctx.incentivesEnabled && col.role === "incentivePerFixture")
    return false;
  return true;
}

// ---------------------------------------------------------------------------
// Column totals
// ---------------------------------------------------------------------------

/**
 * Roles whose cell holds a rate **per fixture**, not a line total.
 *
 * This is the whole reason column totals need a rule rather than a plain sum:
 * a Material Cost column showing $40 on a line of 120 fixtures contributes
 * $4,800 to the job, not $40. Summing the column as-typed would produce a
 * number that looks like a total but matches nothing on the quote.
 */
export const PER_FIXTURE_ROLES: SheetColumnRole[] = [
  // Wattage is per fixture too: 40 lines of a 64W fixture is 2,560W of
  // connected load, not 64W. Totalling it as typed would print a number that
  // matches nothing in the energy-savings section.
  "wattsBefore",
  "wattsAfter",
  "laborMinutes",
  "laborCost",
  "materialCost",
  "materialSell",
  "miscCost",
  "recyclingCost",
  "incentivePerFixture",
  "unitPrice",
];

/**
 * Roles with no Σ cell at all.
 *
 * ---------------------------------------------------------------------------
 * The rule
 * ---------------------------------------------------------------------------
 *
 * **A Σ cell may only appear where the summed value answers the same
 * question as its column header, in the same unit.** Three ways that fails,
 * one per entry below:
 *
 *  - **A rate summed is meaningless.** 15% markup on three lines is not 45%.
 *
 *  - **A per-unit figure extended by quantity can answer a DIFFERENT
 *    question in a different unit.** Σ(`laborMinutes` × qty) is 2,155
 *    *minutes of labour on the job* under a heading that says *per fixture*
 *    — a true number in a place that makes its header false. The figure is
 *    worth having, so it moved to the summary strip as "Total labour", in
 *    hours and minutes, where the label is its own.
 *
 *  - **Or it can duplicate the column beside it.** Σ(`unitPrice` × qty) IS
 *    the fixture subtotal, printed under a "Unit Price" heading with the
 *    Subtotal column showing the same thing one cell over — two cells, one
 *    meaning, and they disagreed by a few cents because they round by
 *    different routes.
 *
 * What stays: a money-per-fixture column extended by quantity is a real
 * money total and reads correctly under its own header. Material Sell,
 * Labor $, Misc and Recycling are exactly that, and they are what the
 * quote's Materials / Labor / Misc / Recycling totals are built from.
 * Nothing about them changes.
 */
export const NO_TOTAL_ROLES: SheetColumnRole[] = [
  "markupPct",
  "laborMinutes",
  "unitPrice",
];

export type ColumnTotal = {
  value: number;
  /** True when the total is Σ(cell × Qty) rather than Σ(cell). */
  perFixture: boolean;
};

/**
 * The total for one column, or `null` when a total would be meaningless (a
 * text column, or a percentage).
 *
 * `subtotal` is already a line total, so it sums as-is. Everything else with a
 * per-fixture role is weighted by that row's Qty. A column the user added has
 * no role, so nothing can be assumed about it and it sums as-typed.
 */
export function columnTotal(
  col: SheetColumn,
  rows: SheetRow[],
  results: Map<string, SheetRowResult>,
): ColumnTotal | null {
  if (col.type === "text") return null;
  if (col.role && NO_TOTAL_ROLES.includes(col.role)) return null;

  const perFixture = !!col.role && PER_FIXTURE_ROLES.includes(col.role);
  let value = 0;
  for (const row of rows) {
    const cell =
      col.type === "formula"
        ? (results.get(row.id)?.values[col.key] ?? null)
        : parseNumericCell(readCell(row, col));
    if (cell === null || !Number.isFinite(cell)) continue;
    value += perFixture ? cell * Math.max(0, num(row.qty)) : cell;
  }
  return { value, perFixture };
}

/** Moves a column to a new position, returning a new array. */
export function moveColumn(
  columns: SheetColumn[],
  from: number,
  to: number,
): SheetColumn[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= columns.length ||
    to >= columns.length
  ) {
    return columns;
  }
  const next = [...columns];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

// ---------------------------------------------------------------------------
// The registry: what a column IS, said once
//
// Both screens used to answer this question themselves — the New Project form
// with its own `ColumnType`/`ColumnFormat` unions and label maps, the quote
// page with its own `IntakeCustomColumn` type, its own JSON parser and its own
// value formatter. Two answers to one question is how a column ends up
// displayed as currency on one screen and a bare number on the other.
//
// Everything below is display and input assistance ONLY. The stored shape
// (`type` + `format`), the identifier scheme and `@/lib/formula` evaluation
// are untouched, so every formula already saved keeps working exactly as it
// does today.
// ---------------------------------------------------------------------------

/**
 * What a column is, as a person picks it.
 *
 * "Currency" is not a stored type: on disk it is `type: "number"` with
 * `format: "currency"`, exactly as it has always been. It is a KIND here
 * because "number or currency?" is one decision to a user and was two
 * dropdowns in the UI.
 */
export type SheetColumnKind = "text" | "number" | "currency" | "formula";

export const SHEET_COLUMN_KINDS: SheetColumnKind[] = [
  "text",
  "number",
  "currency",
  "formula",
];

export const COLUMN_KIND_LABEL: Record<SheetColumnKind, string> = {
  text: "Text",
  number: "Number",
  currency: "Currency ($)",
  formula: "Calculated",
};

export const COLUMN_KIND_HINT: Record<SheetColumnKind, string> = {
  text: "Typed in, shown as written.",
  number: "Typed in, shown as a number.",
  currency: "Typed in, shown as money.",
  formula: "Worked out from the other columns.",
};

/** The kind a stored column presents as. */
export function columnKind(col: SheetColumn): SheetColumnKind {
  if (col.type === "formula") return "formula";
  if (col.type === "text") return "text";
  return col.format === "currency" ? "currency" : "number";
}

/**
 * The stored patch for a chosen kind.
 *
 * Writes the same `type`/`format` pair the sheet has always stored, and seeds
 * a calculated column with its standard formula where there is one — turning
 * a column into a calculation with an empty formula is a dead end.
 */
export function applyColumnKind(
  col: SheetColumn,
  kind: SheetColumnKind,
): Partial<SheetColumn> {
  if (kind === "formula") {
    const seeded =
      col.formula?.trim() ||
      (col.role ? defaultFormulaForRole(col.role) : "") ||
      "";
    return {
      type: "formula",
      formula: seeded,
      // A calculation that isn't money reads better as a plain number, but a
      // column that was already money stays money.
      format: col.format,
    };
  }
  if (kind === "text") return { type: "text", format: col.format };
  return {
    type: "number",
    format: kind === "currency" ? "currency" : "number",
  };
}

/**
 * Can a formula refer to this column?
 *
 * Text columns hold no number, so they stay out of scope entirely — see
 * `evaluateSheetRow`, where referencing one is a visible error rather than a
 * silent zero.
 */
export function isReferenceable(col: SheetColumn): boolean {
  return col.type !== "text";
}

/** One name a formula can use, ready to show as a clickable chip. */
export type FormulaReference = {
  /** Column key, or a synthetic key for the sheet-level values. */
  key: string;
  /** What the column is called on screen. */
  label: string;
  /** The name to insert into a formula. */
  identifier: string;
  /** A second name the same column answers to (its role), when different. */
  alias?: string;
  kind: SheetColumnKind;
  /**
   * True for values that come from the job rather than a column — the labor
   * rate, and the standard calculations that keep answering even when their
   * column has been deleted.
   */
  sheetLevel?: boolean;
};

/**
 * Every name a formula on this sheet can use, with the label it belongs to.
 *
 * This is what makes the formula box clickable instead of a memory test:
 * Todd's actual complaint was "if you look at the formula, it's like grabbing
 * row names. We don't really know how to do it." The names were always listed
 * — as a comma-separated string of identifiers, with no indication of which
 * column each one was.
 */
export function formulaReferences(columns: SheetColumn[]): FormulaReference[] {
  const identifiers = columnIdentifiers(columns);
  const refs: FormulaReference[] = [];
  const seen = new Set<string>();

  columns.forEach((col, i) => {
    if (!isReferenceable(col)) return;
    const identifier = identifiers[i];
    if (seen.has(identifier)) return;
    seen.add(identifier);
    const roleIdentifier = col.role ? ROLE_IDENTIFIER[col.role] : undefined;
    refs.push({
      key: col.key,
      label: col.label?.trim() || identifier,
      identifier,
      ...(roleIdentifier && roleIdentifier !== identifier
        ? { alias: roleIdentifier }
        : {}),
      kind: columnKind(col),
    });
    if (roleIdentifier) seen.add(roleIdentifier);
  });

  // The job's labor rate, which is not a column but is in every scope.
  refs.push({
    key: "sheet_labor_rate",
    label: "Labor rate",
    identifier: "labor_rate",
    kind: "currency",
    sheetLevel: true,
  });

  /**
   * The standard calculations answer even when their column has been deleted
   * or turned into a plain input (see `evaluateSheetRow`), so they are offered
   * — but only when no column already owns that name, or the same chip would
   * appear twice.
   */
  const standard: { identifier: string; label: string }[] = [
    { identifier: "labor_cost", label: "Labor cost (standard)" },
    { identifier: "material_sell", label: "Material sell (standard)" },
    { identifier: "unit_price", label: "Unit price (standard)" },
    { identifier: "subtotal", label: "Subtotal (standard)" },
  ];
  for (const entry of standard) {
    if (seen.has(entry.identifier)) continue;
    seen.add(entry.identifier);
    refs.push({
      key: `sheet_${entry.identifier}`,
      label: entry.label,
      identifier: entry.identifier,
      kind: "currency",
      sheetLevel: true,
    });
  }

  return refs;
}

/**
 * An example formula written in THIS sheet's column names.
 *
 * A generic `(qty / 4) * incentive_rate` mentions names the sheet may not
 * have, which is the opposite of helpful when the complaint is not knowing
 * what to type.
 */
export function formulaExample(
  columns: SheetColumn[],
  exclude?: string,
): string | null {
  const refs = formulaReferences(columns).filter(
    (ref) => ref.identifier !== exclude,
  );
  const numeric = refs.filter((ref) => !ref.sheetLevel);
  if (numeric.length >= 2) {
    return `${numeric[0].identifier} * ${numeric[1].identifier}`;
  }
  if (numeric.length === 1) return `${numeric[0].identifier} * 1.1`;
  const fallback = refs[0];
  return fallback ? `${fallback.identifier} * 1.1` : null;
}

// ---------------------------------------------------------------------------
// Reading a stored column list, and showing a value
// ---------------------------------------------------------------------------

/**
 * Parses a stored `customColumns` JSON list — never throws.
 *
 * One parser for both screens. It returns FULL columns (via the same
 * `normaliseColumn` the form uses), so a caller cannot see a half-described
 * column and invent defaults of its own.
 */
export function parseSheetColumns(
  json: string | null | undefined,
): SheetColumn[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(
      (entry): entry is Partial<SheetColumn> & { key: string } =>
        !!entry &&
        typeof entry === "object" &&
        typeof (entry as { key?: unknown }).key === "string",
    )
    .map(normaliseColumn);
}

/**
 * The columns a user added, i.e. everything without a role.
 *
 * The quote's fixture table already prints every roled column (qty, material
 * cost, unit price…), so its "additional columns" footnote shows only these —
 * otherwise every price would appear twice.
 */
export function additionalColumns(columns: SheetColumn[]): SheetColumn[] {
  return columns.filter((col) => !col.role);
}

/** A stored cell value, formatted the way its column says. */
export function formatCellValue(
  raw: string,
  col: SheetColumn,
  formatCurrency: (value: number) => string,
): string {
  if (col.type === "text") return raw;
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw || "—";
  return col.format === "currency"
    ? formatCurrency(value)
    : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

// ---------------------------------------------------------------------------
// Previewing a formula while it is being typed
// ---------------------------------------------------------------------------

/**
 * The row a formula preview should be evaluated against, and its scope.
 *
 * The FIRST ROW WITH VALUES, not simply the first row: a sheet's opening row
 * is often still empty, and a preview of `0` tells the user nothing about
 * whether their formula is right. Returns null when the sheet has nothing to
 * calculate with yet, so the caller can say so instead of showing a fake
 * number.
 */
export function previewRowScope(
  columns: SheetColumn[],
  rows: SheetRow[],
  ctx: SheetContext,
): { row: SheetRow; index: number; scope: Record<string, number> } | null {
  if (rows.length === 0) return null;

  const hasValues = (row: SheetRow) =>
    num(row.qty) > 0 ||
    // A row that so far only has its wattage filled in still previews a
    // "kW reduced" formula usefully, which is exactly when one gets written.
    row.wattsBefore != null ||
    row.wattsAfter != null ||
    num(row.laborMinutes) > 0 ||
    num(row.materialCost) > 0 ||
    num(row.miscCost) > 0 ||
    num(row.recyclingCost) > 0 ||
    Object.values(row.customFields ?? {}).some(
      (value) => String(value ?? "").trim() !== "",
    );

  const index = rows.findIndex(hasValues);
  if (index === -1) return null;
  const row = rows[index];
  return {
    row,
    index,
    scope: evaluateSheetRow(columns, row, ctx).scope,
  };
}

/**
 * Total labour on the job, in minutes.
 *
 * Σ(minutes × qty) — the figure the Labor Min/fixture column used to print
 * in its Σ cell, where it contradicted its own header. It is a real and
 * useful number, so it lives here and is shown in the summary strip under a
 * label that matches what it is.
 */
export function totalLabourMinutes(rows: SheetRow[]): number {
  let minutes = 0;
  for (const row of rows) {
    const per = num(row.laborMinutes);
    if (!Number.isFinite(per) || per <= 0) continue;
    minutes += per * Math.max(0, num(row.qty));
  }
  return minutes;
}

/**
 * Minutes as a person would say them — "35 h 55 min".
 *
 * Hours and minutes rather than a decimal: 2,155 minutes means nothing at a
 * glance, "35 h 55 min" is a working week, and "35.9 hours" invites somebody
 * to read the .9 as minutes. Under an hour it drops the hours entirely.
 */
export function formatLabourMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}
