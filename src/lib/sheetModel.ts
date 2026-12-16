/**
 * src/lib/sheetModel.ts
 *
 * The costing sheet as a value, and the line items it projects to.
 *
 * ---------------------------------------------------------------------------
 * Why this module exists
 * ---------------------------------------------------------------------------
 *
 * Until this shipped, `line_items` was written by eight different places and
 * the intake form was rebuilt from `projects.intake_snapshot`, which none of
 * those eight updated. So a price changed on the quote — by hand or by Lumen —
 * was invisible to the form, and the next form save deleted every line and
 * reinserted them from the stale snapshot. The customer's actual question on
 * the Sept 17 call was whether a change made on the quote "goes back to the
 * form". It didn't, and worse, it was silently reverted.
 *
 * The fix is a direction of travel, stated once:
 *
 *     THE SHEET OWNS PRICING. `line_items` ARE ITS PROJECTION.
 *
 * Every pricing edit, wherever it is made, becomes an operation on the sheet;
 * the sheet is saved; and the line items are recomputed from it. There is no
 * second source of truth to drift.
 *
 * ---------------------------------------------------------------------------
 * Why it is pure, and why that matters
 * ---------------------------------------------------------------------------
 *
 * No database imports, no server-only imports, no I/O. The server projects a
 * sheet to decide what to write; the form projects the same sheet to show the
 * estimator what the quote will say. Identical code, so the two cannot
 * disagree — the same reason `@/lib/summaryRows` exists for the summary and
 * `@/lib/sheetColumns` for the columns.
 *
 * It is also what makes re-projection safe. `projectLineItems` is a pure
 * function of the sheet, so running it twice produces byte-identical rows,
 * which is what lets `sheetWriteService` recover from a torn write by simply
 * doing it again.
 */

import {
  ensureSeededColumns,
  evaluateSheetRow,
  isInputColumn,
  type SheetColumn,
  type SheetRow,
  standardRoleValues,
} from "@/lib/sheetColumns";
import {
  normalizeTaxChoice,
  normalizeTaxMode,
  parseTaxRatePct,
  rowTaxError,
} from "@/lib/itemTax";
import type {
  DraftAdditionalItem,
  DraftGridRow,
  DraftPayload,
} from "@/services/db/draftService";

// ---------------------------------------------------------------------------
// Stable identity for a projected row
// ---------------------------------------------------------------------------

/**
 * The prefix marking a projected row as one of the four fixed budgets.
 *
 * Budgets are not sheet rows — they are four named fields on the form that
 * each flatten into one equipment line — so they need an identity that is
 * derived rather than stored. It has to be STABLE across saves: this string is
 * what matches an existing `line_items` row on the next projection, and a
 * budget whose id changed would be deleted and reinserted, taking its id (and
 * therefore any pending Lumen op pointing at it) with it.
 */
export const BUDGET_ROW_PREFIX = "budget:";
export const ADDITIONAL_ROW_PREFIX = "additional:";

export type BudgetKey = "equipment" | "dumpster" | "sample" | "misc";

export const BUDGET_KEYS: BudgetKey[] = [
  "equipment",
  "dumpster",
  "sample",
  "misc",
];

/** `sheet_row_id` for one of the four budgets. */
export function budgetRowId(key: BudgetKey): string {
  return `${BUDGET_ROW_PREFIX}${key}`;
}

/** `sheet_row_id` for an additional overall item. */
export function additionalRowId(id: string): string {
  return `${ADDITIONAL_ROW_PREFIX}${id}`;
}

/**
 * The ids a sheet rebuilt from its own line items gives its rows.
 *
 * Derived from the line item id, which is what makes a reconstructed sheet
 * match the rows it came from — a rebuilt row and its line item recognise each
 * other, so the projection updates the line instead of replacing it.
 *
 * They live here, beside the two above, because they are the same vocabulary:
 * three modules mint these ids (reconstruction, reconciliation's rescue path,
 * and the repair in Settings) and a second copy of either string is how a
 * restored line stops being recognised as the line it restores.
 */
export function restoredRowId(lineItemId: number): string {
  return `row-restored-${lineItemId}`;
}

export function restoredItemId(lineItemId: number): string {
  return `item-restored-${lineItemId}`;
}

/** What a `sheet_row_id` refers to, so a caller can route an edit correctly. */
export type SheetRowRef =
  | { kind: "fixture"; rowId: string }
  | { kind: "budget"; budget: BudgetKey }
  | { kind: "additional"; id: string };

/**
 * Reads a `sheet_row_id` back into what it points at.
 *
 * The quote's line editor needs this: an equipment line is a budget or an
 * additional item, and those take completely different ops. Returns null for
 * a legacy row that has no id yet, so the caller can say so rather than
 * guessing and editing the wrong thing.
 */
export function parseSheetRowId(
  sheetRowId: string | null | undefined,
): SheetRowRef | null {
  if (!sheetRowId) return null;
  if (sheetRowId.startsWith(BUDGET_ROW_PREFIX)) {
    const budget = sheetRowId.slice(BUDGET_ROW_PREFIX.length) as BudgetKey;
    return BUDGET_KEYS.includes(budget) ? { kind: "budget", budget } : null;
  }
  if (sheetRowId.startsWith(ADDITIONAL_ROW_PREFIX)) {
    const id = sheetRowId.slice(ADDITIONAL_ROW_PREFIX.length);
    return id ? { kind: "additional", id } : null;
  }
  return { kind: "fixture", rowId: sheetRowId };
}

/** The label each budget flattens into on the quote. Fixed — see `splitLabelNotes`. */
export const BUDGET_LABEL: Record<BudgetKey, string> = {
  equipment: "Equipment Budget",
  dumpster: "Dumpster Budget",
  sample: "Sample Budget",
  misc: "Misc. Costs",
};

/** The sheet fields each budget reads from. */
export const BUDGET_FIELDS: Record<
  BudgetKey,
  { amount: keyof DraftPayload; notes: keyof DraftPayload }
> = {
  equipment: { amount: "equipmentBudget", notes: "equipmentBudgetNotes" },
  dumpster: { amount: "dumpsterBudget", notes: "dumpsterBudgetNotes" },
  sample: { amount: "sampleBudget", notes: "sampleBudgetNotes" },
  misc: { amount: "miscCostsBudget", notes: "miscCostsNotes" },
};

// ---------------------------------------------------------------------------
// The projection
// ---------------------------------------------------------------------------

/**
 * One line item, exactly as it should be stored.
 *
 * Deliberately NOT `typeof lineItems.$inferInsert`: that type comes from the
 * schema module, which this file must not import if it is to stay isomorphic.
 * `quoteId` is added by the write service, which is the only thing that knows
 * it.
 */
export type ProjectedLineItem = {
  sheetRowId: string;
  kind: "fixture" | "equipment";
  sortOrder: number;
  description: string;
  ledRetrofit: string | null;
  qty: number;
  /** Null = EA (whole items). */
  unit: string | null;
  laborCostPer: string | null;
  materialCostPer: string | null;
  recyclingCostPer: string | null;
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutesPerFixture: string | null;
  miscCostPer: string | null;
  materialMarkupPct: string | null;
  incentivePerFixture: string | null;
  unitPrice: string | null;
  unitPriceOverride: string | null;
  customFields: string;
  notes: string | null;
  /** null = inherit project default. */
  taxChoice: "custom" | "none" | null;
  /** Custom rate, percentage, as typed ("0" is a real rate). */
  taxRatePct: string | null;
  // Estimate layout — null on retrofit-layout rows and project charges.
  csi?: string | null;
  dwg?: string | null;
  details?: string | null;
  calcText?: string | null;
  unitHours?: string | null;
  rateSource?: string | null;
  rateStatus?: string | null;
  tab?: string | null;
  sectionPath?: string | null;
};

/**
 * A row's quantity as the projection stores it: non-negative, to 4 decimal
 * places. Measured rows (conductor LF, area SF) keep their fraction; a
 * whole-fixture row is unchanged because a whole number rounds to itself.
 * This replaced `Math.round`, which silently turned 12.5 LF into 13.
 */
export function sheetQty(v: unknown): number {
  const n = num(v);
  if (n <= 0) return 0;
  return Math.round(n * 10_000) / 10_000;
}

export const SHEET_UNITS = ["EA", "LF", "SF", "CY", "LS"] as const;
export type SheetUnit = (typeof SHEET_UNITS)[number];

/** Null for EA/blank so pre-unit rows and EA rows project identically. */
export function normalizeUnit(v: unknown): SheetUnit | null {
  const u = typeof v === "string" ? v.trim().toUpperCase() : "";
  if (!u || u === "EA") return null;
  return (SHEET_UNITS as readonly string[]).includes(u)
    ? (u as SheetUnit)
    : null;
}

/**
 * Whether a line item counts toward the project's fixture count. A length,
 * area, volume or lump-sum row is never a fixture, however large its qty.
 */
export function countsAsFixture(li: {
  kind: string;
  unit?: string | null;
}): boolean {
  return li.kind === "fixture" && normalizeUnit(li.unit) === null;
}

function num(v: unknown): number {
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A per-UNIT money value, stored exactly as computed.
 *
 * ---------------------------------------------------------------------------
 * Why this is not rounded, at all
 * ---------------------------------------------------------------------------
 *
 * Every one of these is multiplied by `qty` before anybody reads it, and the
 * costing grid does that multiplication at full precision. Rounding here and
 * multiplying there is a different sum from multiplying first and rounding
 * last, so any rounding at this point puts the two screens into permanent,
 * unexplainable disagreement:
 *
 *   25 min at $100/hr = $41.6666…   stored $41.67  × 12 = $500.04
 *                                   exact          × 12 = $500.00
 *
 * That was reported as the quote and the form differing on labour by three
 * cents; on a 230-fixture job the same cause was out by 77.
 *
 * **A fixed number of decimal places does not fix it, it only moves it.** At
 * 4dp, 23 minutes at $92/hr across 137 fixtures is still a cent adrift. The
 * only way the two agree by construction rather than within a tolerance is
 * for the quote to multiply the *identical* number the grid did — so the
 * value is stored at full precision. `String` gives the shortest decimal that
 * round-trips to the same double, which is exactly that number and nothing
 * longer. The columns are unconstrained `numeric`, so Postgres keeps it.
 *
 * **Round at the edges instead.** Totals are rounded when written to the
 * quote (`recomputeTotals`), and values are rounded where they are shown
 * (`roundToCent` in the editor, `fmtCurrency` everywhere else). A rounded
 * intermediate is the bug. `materialSellAgrees.test.ts` holds the line.
 */
function unitMoney(value: number): string {
  if (!Number.isFinite(value)) return "0";
  // Exponent form ("1e+21") is not a valid numeric literal. Unreachable for
  // money, and a quiet wrong answer if it ever were, so it is handled.
  if (Math.abs(value) >= 1e15) return value.toFixed(4);
  return String(value);
}

/** Money, clamped at zero. Mirrors `safeNonNegMoney` in the intake service. */
function safeNonNegMoney(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

/**
 * Money that may legitimately be negative — a credit, a lamp return.
 *
 * Mirrors `safeMoney`: a non-finite value reads as 0, a negative one passes
 * through. Dropping credits was a real bug once and must not come back.
 */
function safeMoney(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : 0;
}

/**
 * A wattage on its way into an integer column.
 *
 * `== null` rather than falsy: a typed 0 is a fixture being removed and earns
 * the full reduction, while a blank cell is a line nobody measured and must
 * stay null so the quote can report it as missing instead of pricing it.
 */
function safeWatts(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export type ProjectionOptions = {
  /**
   * Columns to evaluate formulas against. Defaults to the sheet's own.
   *
   * Only ever passed by a caller that has already seeded a legacy column list
   * and wants to avoid doing it twice.
   */
  columns?: SheetColumn[];
};

/**
 * Every line item this sheet should produce, in order.
 *
 * Behaviour is deliberately identical to the `lineItemRowsFromIntake` +
 * `equipmentSeedsFromIntake` pair it replaces, plus the row-to-payload mapping
 * the intake form used to do on its own — the three were one projection split
 * across two files and a component, which is why the form's Estimated Total
 * and the quote's total could disagree. The only addition is `sheetRowId`.
 */
export function projectLineItems(
  sheet: DraftPayload,
  opts: ProjectionOptions = {},
): ProjectedLineItem[] {
  const columns = opts.columns ?? ensureSeededColumns(sheet.columns, null);
  const isLabor = sheet.materialMode === "labor_only";
  const laborRate = num(sheet.internalLaborRate);
  const incentivesEnabled = Boolean(sheet.incentivesEnabled);

  const rows: ProjectedLineItem[] = [];
  let order = 0;

  for (const row of sheet.rows ?? []) {
    // A row with no description is an empty line somebody has not filled in
    // yet. It stays on the sheet and produces nothing — which is exactly why
    // the snapshot has to exist: the quote alone could never restore it.
    if (!row.description?.trim()) continue;
    const qty = sheetQty(row.qty);
    if (qty <= 0) continue;

    const minutes = Math.max(0, num(row.laborMinutes));
    const laborCostPer = (minutes / 60) * laborRate;
    const materialCostPer = isLabor ? 0 : safeNonNegMoney(row.materialCost);
    const markupPct = Math.max(0, num(row.markupPct));
    const miscCostPer = safeNonNegMoney(row.miscCost);
    const recyclingCostPer = safeNonNegMoney(row.recyclingCost);
    const incentivePerFixture = incentivesEnabled
      ? safeNonNegMoney(row.incentivePerFixture)
      : 0;
    const sheetPrice = unitPriceOverrideFor(
      columns,
      row,
      qty,
      laborRate,
      isLabor,
    );

    if (row.tab) {
      // Estimate row: $/unit material + unit hours × labour rate. No
      // per-line markup, misc, recycling, incentive or price override —
      // markups are explicit per-tab lines on the project.
      const hrsKnown = !row.unresolvedRates?.includes("laborMinutes");
      const matKnown = !row.unresolvedRates?.includes("materialCost");
      const hours = minutes / 60;
      rows.push({
        sheetRowId: row.id,
        kind: row.itemKind === "equipment" ? "equipment" : "fixture",
        sortOrder: ++order,
        description: row.description.trim().slice(0, 500),
        ledRetrofit: null,
        qty,
        unit: normalizeUnit(row.unit),
        laborCostPer: hrsKnown ? unitMoney(laborCostPer) : null,
        materialCostPer: matKnown ? unitMoney(materialCostPer) : null,
        recyclingCostPer: null,
        wattsBefore: null,
        wattsAfter: null,
        laborMinutesPerFixture:
          hrsKnown && minutes > 0 ? minutes.toFixed(4) : null,
        miscCostPer: null,
        materialMarkupPct: "0.0000",
        incentivePerFixture: null,
        unitPrice: null,
        unitPriceOverride: null,
        customFields: JSON.stringify({
          ...(row.drawingSource ? { drawingSource: row.drawingSource } : {}),
        }),
        notes: row.notes?.trim() || null,
        taxChoice: null,
        taxRatePct: null,
        csi: row.csi?.trim() || null,
        dwg: row.dwg?.trim() || null,
        details: row.details?.trim() || null,
        calcText: row.calcText?.trim() || null,
        unitHours: hrsKnown ? hours.toFixed(4) : null,
        rateSource: row.rateSource?.trim() || null,
        rateStatus: row.rateStatus ?? null,
        tab: row.tab,
        sectionPath: row.sectionPath?.trim() || null,
      });
      continue;
    }

    rows.push({
      sheetRowId: row.id,
      kind: row.itemKind === "equipment" ? "equipment" : "fixture",
      sortOrder: ++order,
      description: row.description.trim().slice(0, 500),
      ledRetrofit: row.ledRetrofit?.trim().slice(0, 500) || null,
      qty,
      unit: normalizeUnit(row.unit),
      // Per-unit and multiplied by qty downstream, so stored exactly — see
      // `unitMoney`. Rounding any of these to the cent here is what made the
      // quote's labour total disagree with the grid's.
      laborCostPer:
        row.unresolvedRates?.includes("laborMinutes") && !minutes
          ? null
          : unitMoney(laborCostPer),
      materialCostPer:
        row.unresolvedRates?.includes("materialCost") && !materialCostPer
          ? null
          : unitMoney(materialCostPer),
      recyclingCostPer: unitMoney(recyclingCostPer),
      wattsBefore: safeWatts(row.wattsBefore),
      wattsAfter: safeWatts(row.wattsAfter),
      // Fractional, to 4dp: the quote's Labor $/ea is converted back to
      // minutes on the way in ($104 at $100/hr is 62.4), and two places is
      // not enough at every rate — $50 at $85/hr needs 35.2941 to come back
      // as $50.00 rather than $49.99.
      laborMinutesPerFixture: minutes > 0 ? minutes.toFixed(4) : null,
      miscCostPer: unitMoney(miscCostPer),
      /**
       * Always written, including when it is zero.
       *
       * `computeQuote` falls back to the workspace markup when a line carries
       * none, which is right for a line that predates the sheet — but a sheet
       * row ALWAYS has an answer. Markup % is a plain number column, so a
       * blank cell reads as 0 and there is no way for the sheet to mean
       * "leave it to the workspace". Storing null for a 0 therefore handed
       * the line to a fallback the estimator never asked for: the grid showed
       * Material Sell equal to the cost while the quote charged 1.15× it, the
       * exact "markup applied twice over" shape that gets reported as broken
       * pricing. `materialSellAgrees.test.ts` pins it.
       *
       * Consequence worth knowing: a row added by Lumen's `add_line` starts
       * at 0% (see `blankRow`) rather than silently inheriting the workspace
       * markup. The sheet now states what will be charged, and an estimator
       * reviewing the staged line can see it is 0 and set it.
       */
      materialMarkupPct: (markupPct / 100).toFixed(4),
      incentivePerFixture: incentivePerFixture
        ? incentivePerFixture.toFixed(2)
        : null,
      unitPrice:
        row.itemKind === "equipment"
          ? row.unresolvedRates &&
            ((!minutes && row.unresolvedRates.includes("laborMinutes")) ||
              (!materialCostPer &&
                row.unresolvedRates.includes("materialCost")))
            ? null
            : (sheetPrice ??
              unitMoney(
                laborCostPer +
                  materialCostPer * (1 + markupPct / 100) +
                  miscCostPer +
                  recyclingCostPer,
              ))
          : null,
      unitPriceOverride: sheetPrice,
      customFields: JSON.stringify({
        ...customFieldsFor(columns, row),
        ...(row.drawingSource ? { drawingSource: row.drawingSource } : {}),
      }),
      notes: row.notes?.trim() || null,
      ...projectedTax(row),
    });
  }

  for (const seed of equipmentSeeds(sheet)) {
    rows.push({
      sheetRowId: seed.sheetRowId,
      kind: "equipment",
      sortOrder: ++order,
      description: seed.description.slice(0, 500),
      ledRetrofit: null,
      unit: null,
      qty: 1,
      laborCostPer: null,
      materialCostPer: null,
      recyclingCostPer: null,
      wattsBefore: null,
      wattsAfter: null,
      laborMinutesPerFixture: null,
      miscCostPer: null,
      materialMarkupPct: null,
      incentivePerFixture: null,
      unitPrice: seed.amount.toFixed(2),
      unitPriceOverride: null,
      customFields: "{}",
      notes: null,
      taxChoice: null,
      taxRatePct: null,
    });
  }

  return rows;
}

/**
 * A row's tax choice as line-item columns. "default" is stored as null (the
 * inherit marker); a custom rate is stored as typed, including an explicit 0.
 * An unparseable custom rate is kept as "custom" with a null rate so it reads
 * as INVALID downstream — never as no-tax and never as the default.
 */
function projectedTax(row: DraftGridRow): {
  taxChoice: "custom" | "none" | null;
  taxRatePct: string | null;
} {
  const choice = normalizeTaxChoice(row.taxChoice);
  if (choice === "none") return { taxChoice: "none", taxRatePct: null };
  if (choice === "custom") {
    const p = parseTaxRatePct(row.taxRatePct);
    return { taxChoice: "custom", taxRatePct: p.ok ? String(p.value) : null };
  }
  return { taxChoice: null, taxRatePct: null };
}

/**
 * Every row whose tax setting cannot be saved, in sheet order. Empty when
 * the sheet is in legacy mode (row choices are not used there).
 */
export function sheetTaxErrors(
  sheet: Pick<DraftPayload, "rows" | "taxMode">,
): { rowId: string; index: number; message: string }[] {
  if (normalizeTaxMode(sheet.taxMode) !== "item") return [];
  const out: { rowId: string; index: number; message: string }[] = [];
  (sheet.rows ?? []).forEach((r, index) => {
    const message = rowTaxError(r.taxChoice, r.taxRatePct);
    if (message) out.push({ rowId: r.id, index, message });
  });
  return out;
}

/**
 * The price per fixture the SHEET arrived at, when it differs from the
 * standard arithmetic.
 *
 * Sent only when somebody has rewritten one of the pricing formulas, so an
 * ordinary quote is priced by the quote engine exactly as it always was. It is
 * derived from the line's subtotal ÷ qty rather than from the Unit Price
 * column, so a rewritten *Subtotal* formula is honoured too.
 */
function unitPriceOverrideFor(
  columns: SheetColumn[],
  row: DraftGridRow,
  qty: number,
  laborRate: number,
  isLabor: boolean,
): string | null {
  const ctx = {
    laborRate,
    isLaborOnly: isLabor,
    // Always true here: the projection zeroes the incentive itself when the
    // job has incentives off, and telling the formula engine otherwise would
    // change a rewritten Subtotal formula's answer.
    incentivesEnabled: true,
  };
  const result = evaluateSheetRow(columns, row as SheetRow, ctx);
  const subtotalCol = columns.find((c) => c.role === "subtotal");
  const fromColumn = subtotalCol ? result.values[subtotalCol.key] : undefined;
  const sheetSubtotal =
    fromColumn != null && Number.isFinite(fromColumn)
      ? fromColumn
      : (result.scope.subtotal ?? 0);

  const standard = standardRoleValues(row as SheetRow, ctx);
  const sheetUnitPrice = qty > 0 ? sheetSubtotal / qty : 0;
  const diverges = Math.abs(sheetUnitPrice - standard.unitPrice) > 0.005;
  // Stored exactly, for the same reason as the costs above. The 0.005
  // threshold stays at the cent: it answers "has somebody rewritten a
  // formula?", which is a question about dollars.
  return diverges ? unitMoney(sheetUnitPrice) : null;
}

/**
 * The per-line values behind the user's OWN columns.
 *
 * Only role-less columns: the seeded ones already have their own database
 * fields, and repeating them here would print every price twice on the quote.
 * A formula column stores its computed result, not its expression, so a saved
 * quote holds real numbers.
 */
function customFieldsFor(
  columns: SheetColumn[],
  row: DraftGridRow,
): Record<string, string> {
  const result = evaluateSheetRow(columns, row as SheetRow, {
    laborRate: 0,
    isLaborOnly: false,
    incentivesEnabled: true,
  });
  const out: Record<string, string> = {};
  for (const col of columns) {
    if (col.role) continue;
    out[col.key] =
      col.type === "text"
        ? (row.customFields?.[col.key] ?? "")
        : String(result.values[col.key] ?? "");
  }
  return out;
}

/** Budgets and additional items, each flattened into one equipment line. */
function equipmentSeeds(sheet: DraftPayload): {
  sheetRowId: string;
  description: string;
  amount: number;
}[] {
  const seeds: { sheetRowId: string; description: string; amount: number }[] =
    [];

  for (const key of BUDGET_KEYS) {
    const fields = BUDGET_FIELDS[key];
    const raw = sheet[fields.amount] as number | null | undefined;
    if (raw == null || safeNonNegMoney(raw) <= 0) continue;
    const notes = String(sheet[fields.notes] ?? "").trim();
    const label = BUDGET_LABEL[key];
    seeds.push({
      sheetRowId: budgetRowId(key),
      description: notes ? `${label} — ${notes}` : label,
      amount: safeNonNegMoney(raw),
    });
  }

  for (const item of sheet.additionalItems ?? []) {
    const amount = safeMoney(item.amount);
    if (!item.label?.trim() || amount === 0) continue;
    const notes = item.notes?.trim();
    seeds.push({
      sheetRowId: additionalRowId(item.id),
      description: notes
        ? `${item.label.trim()} — ${notes}`
        : item.label.trim(),
      amount,
    });
  }

  return seeds;
}

// ---------------------------------------------------------------------------
// The operation vocabulary
// ---------------------------------------------------------------------------

/**
 * Row fields an op may write.
 *
 * A whitelist rather than `keyof DraftGridRow` on purpose: `id` and
 * `customFields` are structure, not values, and letting an op set either would
 * let a caller re-key a row — which is exactly the identity the projection
 * depends on.
 */
export const SHEET_ROW_FIELDS = [
  "itemKind",
  "drawingSource",
  "unresolvedRates",
  "description",
  "ledRetrofit",
  "qty",
  "laborMinutes",
  "materialCost",
  "markupPct",
  "miscCost",
  "incentivePerFixture",
  "wattsBefore",
  "wattsAfter",
  "recyclingCost",
  "notes",
  /** "default" | "custom" | "none" — item-level sales tax choice. */
  "taxChoice",
  /** Custom tax rate, percentage. Validated: 0–100, explicit 0 allowed. */
  "taxRatePct",
  /** Unit of measure; see `normalizeUnit`. */
  "unit",
  // Estimate layout.
  "tab",
  "csi",
  "dwg",
  "details",
  "calcText",
  "rateSource",
  "rateStatus",
  "sectionPath",
] as const;

/** Estimate-layout text fields: blank/null is stored as null. */
const ESTIMATE_TEXT_FIELDS: SheetRowField[] = [
  "csi",
  "dwg",
  "details",
  "calcText",
  "rateSource",
  "sectionPath",
];

export type SheetRowField = (typeof SHEET_ROW_FIELDS)[number];

/** Row fields that hold text; everything else in the whitelist is numeric. */
const TEXT_ROW_FIELDS: SheetRowField[] = [
  "itemKind",
  "drawingSource",
  "unresolvedRates",
  "description",
  "ledRetrofit",
  "notes",
  "unit",
];

/** Row fields where a blank means "unknown" rather than 0. */
const NULLABLE_ROW_FIELDS: SheetRowField[] = ["wattsBefore", "wattsAfter"];

/** The prefix addressing a user-added column's cell on a row. */
export const CUSTOM_FIELD_PREFIX = "custom:";

/**
 * Sheet-level fields an op may write.
 *
 * Everything on the payload except `columns`, `rows`, `additionalItems` and
 * `attachedFiles`, which have ops of their own because they are collections.
 */
export const SHEET_FIELDS = [
  "projectName",
  "customer",
  "estimatorName",
  "estimatorEmail",
  "address",
  "buildingUnit",
  "city",
  "state",
  "postalCode",
  "country",
  "internalLaborRate",
  "materialMode",
  "incentivesEnabled",
  "incentiveAmount",
  "incentiveProgramName",
  "equipmentBudget",
  "equipmentBudgetNotes",
  "dumpsterBudget",
  "dumpsterBudgetNotes",
  "sampleBudget",
  "sampleBudgetNotes",
  "miscCostsBudget",
  "miscCostsNotes",
  "note",
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  /** Optional sales tax on this job, as a percentage. Blank = no tax. */
  "salesTaxPct",
  /** "project" (legacy) | "item". */
  "taxMode",
] as const;

export type SheetField = (typeof SHEET_FIELDS)[number];

const NUMERIC_SHEET_FIELDS: SheetField[] = [
  "internalLaborRate",
  "incentiveAmount",
  "equipmentBudget",
  "dumpsterBudget",
  "sampleBudget",
  "miscCostsBudget",
];

/**
 * Sheet fields where a blank means "use the workspace default", not 0.
 *
 * The plain numeric path above coerces an empty value to 0, which for these
 * three would turn "we haven't set a rate for this job" into "this job earns
 * $0.00/W" — a real and very different answer. Same distinction as
 * `NULLABLE_ROW_FIELDS` makes for an unmeasured wattage.
 */
const NULLABLE_NUMERIC_SHEET_FIELDS: SheetField[] = [
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  /**
   * Blank means NO sales tax, which is arithmetically the same as 0 but not
   * the same fact — and keeping it null is what lets an unrelated save leave
   * a rate alone instead of writing a zero over it.
   */
  "salesTaxPct",
];

const BOOLEAN_SHEET_FIELDS: SheetField[] = ["incentivesEnabled"];

const MATERIAL_MODES = ["material_supply", "labor_only", "mix"] as const;

export type SheetColumnPatch = Partial<
  Pick<SheetColumn, "label" | "type" | "formula" | "format" | "width">
>;

export type SheetOp =
  | {
      type: "set_row_field";
      rowId: string;
      field: string;
      value: string | number | null;
    }
  | {
      type: "add_row";
      /** Idempotent imports never replace a row already present. */
      ifAbsent?: boolean;
      rowId?: string;
      afterRowId?: string | null;
      values?: Record<string, string | number | null>;
    }
  | { type: "remove_row"; rowId: string }
  | { type: "move_row"; rowId: string; toIndex: number }
  | {
      type: "set_sheet_field";
      field: string;
      value: string | number | boolean | null;
    }
  | {
      type: "upsert_additional_item";
      id?: string;
      label?: string;
      amount?: number;
      notes?: string;
    }
  | { type: "remove_additional_item"; id: string }
  | { type: "add_column"; column: SheetColumn; atIndex?: number }
  | { type: "set_column"; key: string; patch: SheetColumnPatch }
  | { type: "remove_column"; key: string };

/** Raised when an op names a field, row or column the sheet will not accept. */
export class SheetOpError extends Error {
  readonly op: SheetOp;
  constructor(message: string, op: SheetOp) {
    super(message);
    this.name = "SheetOpError";
    this.op = op;
  }
}

// ---------------------------------------------------------------------------
// Applying operations
// ---------------------------------------------------------------------------

function blankRow(id: string): DraftGridRow {
  return {
    id,
    description: "",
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
  };
}

/** A row id that cannot collide with one the form generated. */
function generatedRowId(seed: number): string {
  return `row-op-${Date.now().toString(36)}-${seed.toString(36)}`;
}

function generatedItemId(seed: number): string {
  return `item-op-${Date.now().toString(36)}-${seed.toString(36)}`;
}

function coerceRowValue(
  field: SheetRowField,
  value: string | number | null,
  op: SheetOp,
): string | number | null {
  if (field === "taxChoice") {
    if (value == null || value === "") return "default";
    if (value === "default" || value === "custom" || value === "none")
      return value;
    throw new SheetOpError(
      `"${value}" is not a tax choice — use default, custom or none.`,
      op,
    );
  }
  if (field === "taxRatePct") {
    if (value == null || value === "") return null;
    const p = parseTaxRatePct(value);
    if (!p.ok) throw new SheetOpError(p.error, op);
    return p.value;
  }
  if (field === "tab") {
    if (
      value === "electrical" ||
      value === "fire_alarm" ||
      value === "communications"
    )
      return value;
    throw new SheetOpError(
      `"${value}" is not a tab — use electrical, fire_alarm or communications.`,
      op,
    );
  }
  if (field === "rateStatus") {
    if (value == null || value === "") return null;
    if (
      ["matched", "ambiguous", "unmatched", "manual", "placeholder"].includes(
        String(value),
      )
    )
      return String(value);
    throw new SheetOpError(`"${value}" is not a rate status.`, op);
  }
  if (ESTIMATE_TEXT_FIELDS.includes(field)) {
    const t = value == null ? "" : String(value).trim();
    return t === "" ? null : t;
  }
  if (field === "unit") {
    const u = value == null ? "" : String(value).trim().toUpperCase();
    if (u === "") return "";
    if (!(SHEET_UNITS as readonly string[]).includes(u)) {
      throw new SheetOpError(
        `"${value}" is not a unit — use ${SHEET_UNITS.join(", ")}.`,
        op,
      );
    }
    return u;
  }
  if (TEXT_ROW_FIELDS.includes(field))
    return value == null ? "" : String(value);
  if (NULLABLE_ROW_FIELDS.includes(field)) {
    if (value == null || value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n)) {
      throw new SheetOpError(`"${value}" is not a number for ${field}.`, op);
    }
    return n;
  }
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) {
    throw new SheetOpError(`"${value}" is not a number for ${field}.`, op);
  }
  return n;
}

/**
 * Writes one field on a row, honouring the whitelist.
 *
 * `custom:<key>` addresses a user-added column's cell, and only ever an INPUT
 * column: a formula column's value is calculated on every projection, so a
 * typed value there would be silently overwritten and reads as the app
 * ignoring the edit.
 */
function applyRowField(
  row: DraftGridRow,
  columns: SheetColumn[],
  field: string,
  value: string | number | null,
  op: SheetOp,
): DraftGridRow {
  if (field.startsWith(CUSTOM_FIELD_PREFIX)) {
    const key = field.slice(CUSTOM_FIELD_PREFIX.length);
    const col = columns.find((c) => c.key === key);
    if (!col) {
      throw new SheetOpError(`There is no column "${key}" on this sheet.`, op);
    }
    if (!isInputColumn(col)) {
      throw new SheetOpError(
        `"${col.label || key}" is calculated — edit its formula on the form instead.`,
        op,
      );
    }
    return {
      ...row,
      customFields: {
        ...row.customFields,
        [key]: value == null ? "" : String(value),
      },
    };
  }

  if (!(SHEET_ROW_FIELDS as readonly string[]).includes(field)) {
    throw new SheetOpError(`"${field}" is not a field a line can hold.`, op);
  }
  const typed = field as SheetRowField;
  return {
    ...row,
    ...(row.unresolvedRates && ["laborMinutes", "materialCost"].includes(typed)
      ? {
          unresolvedRates: row.unresolvedRates
            .split(",")
            .filter((f) => f !== typed)
            .join(","),
        }
      : {}),
    [typed]: coerceRowValue(typed, value, op),
  };
}

function requireRowIndex(
  rows: DraftGridRow[],
  rowId: string,
  op: SheetOp,
): number {
  const index = rows.findIndex((r) => r.id === rowId);
  if (index === -1) {
    throw new SheetOpError(`There is no line "${rowId}" on this sheet.`, op);
  }
  return index;
}

/**
 * Applies a batch of operations to a sheet, returning a NEW sheet.
 *
 * Pure: the input is never mutated, so a caller can compare before and after,
 * and a failed batch leaves the original intact rather than half-applied.
 * Operations are applied in order and each sees the result of the last, so
 * adding a row and then setting a field on it works in one call.
 */
export function applySheetOps(
  sheet: DraftPayload,
  ops: SheetOp[],
): DraftPayload {
  let next: DraftPayload = {
    ...sheet,
    columns: [...(sheet.columns ?? [])],
    rows: [...(sheet.rows ?? [])],
    additionalItems: [...(sheet.additionalItems ?? [])],
  };
  let generated = 0;

  for (const op of ops) {
    switch (op.type) {
      case "set_row_field": {
        const index = requireRowIndex(next.rows, op.rowId, op);
        const rows = [...next.rows];
        rows[index] = applyRowField(
          rows[index],
          next.columns as SheetColumn[],
          op.field,
          op.value,
          op,
        );
        next = { ...next, rows };
        break;
      }

      case "add_row": {
        const id = op.rowId ?? generatedRowId(generated++);
        if (next.rows.some((r) => r.id === id)) {
          if (op.ifAbsent) break;
          throw new SheetOpError(`A line "${id}" already exists.`, op);
        }
        let row = blankRow(id);
        for (const [field, value] of Object.entries(op.values ?? {})) {
          row = applyRowField(
            row,
            next.columns as SheetColumn[],
            field,
            value,
            op,
          );
        }
        const rows = [...next.rows];
        const after = op.afterRowId
          ? rows.findIndex((r) => r.id === op.afterRowId)
          : -1;
        if (after === -1) rows.push(row);
        else rows.splice(after + 1, 0, row);
        next = { ...next, rows };
        break;
      }

      case "remove_row": {
        requireRowIndex(next.rows, op.rowId, op);
        next = { ...next, rows: next.rows.filter((r) => r.id !== op.rowId) };
        break;
      }

      case "move_row": {
        const from = requireRowIndex(next.rows, op.rowId, op);
        const to = Math.max(0, Math.min(next.rows.length - 1, op.toIndex));
        if (from === to) break;
        const rows = [...next.rows];
        const [moved] = rows.splice(from, 1);
        rows.splice(to, 0, moved);
        next = { ...next, rows };
        break;
      }

      case "set_sheet_field": {
        if (!(SHEET_FIELDS as readonly string[]).includes(op.field)) {
          throw new SheetOpError(
            `"${op.field}" is not a field this form holds.`,
            op,
          );
        }
        const field = op.field as SheetField;
        let value: string | number | boolean;
        if (NULLABLE_NUMERIC_SHEET_FIELDS.includes(field)) {
          // Explicitly clearing back to the workspace default.
          if (op.value == null || op.value === "") {
            next = { ...next, [field]: null } as DraftPayload;
            break;
          }
          const n = Number(op.value);
          if (!Number.isFinite(n) || n < 0) {
            throw new SheetOpError(
              `"${op.value}" is not a usable rate for ${op.field}.`,
              op,
            );
          }
          next = { ...next, [field]: n } as DraftPayload;
          break;
        }
        if (BOOLEAN_SHEET_FIELDS.includes(field)) {
          value = op.value === true || op.value === "true";
        } else if (NUMERIC_SHEET_FIELDS.includes(field)) {
          const n = Number(op.value ?? 0);
          if (!Number.isFinite(n)) {
            throw new SheetOpError(
              `"${op.value}" is not a number for ${op.field}.`,
              op,
            );
          }
          value = n;
        } else if (field === "taxMode") {
          const mode = String(op.value);
          if (mode !== "project" && mode !== "item") {
            throw new SheetOpError(`"${mode}" is not a tax mode.`, op);
          }
          value = mode;
        } else if (field === "materialMode") {
          const mode = String(op.value);
          if (!(MATERIAL_MODES as readonly string[]).includes(mode)) {
            throw new SheetOpError(`"${mode}" is not a supply mode.`, op);
          }
          value = mode;
        } else {
          value = op.value == null ? "" : String(op.value);
        }
        next = { ...next, [field]: value } as DraftPayload;
        break;
      }

      case "upsert_additional_item": {
        const items = [...next.additionalItems];
        const index = op.id ? items.findIndex((i) => i.id === op.id) : -1;
        if (index === -1) {
          const item: DraftAdditionalItem = {
            id: op.id ?? generatedItemId(generated++),
            label: op.label ?? "",
            amount: Number(op.amount ?? 0) || 0,
            notes: op.notes ?? "",
          };
          items.push(item);
        } else {
          items[index] = {
            ...items[index],
            ...(op.label !== undefined ? { label: op.label } : {}),
            ...(op.amount !== undefined
              ? { amount: Number(op.amount) || 0 }
              : {}),
            ...(op.notes !== undefined ? { notes: op.notes } : {}),
          };
        }
        next = { ...next, additionalItems: items };
        break;
      }

      case "remove_additional_item": {
        next = {
          ...next,
          additionalItems: next.additionalItems.filter((i) => i.id !== op.id),
        };
        break;
      }

      case "add_column": {
        if (next.columns.some((c) => c.key === op.column.key)) {
          throw new SheetOpError(
            `A column "${op.column.key}" already exists.`,
            op,
          );
        }
        const columns = [...next.columns];
        const at = op.atIndex ?? columns.length;
        columns.splice(Math.max(0, Math.min(columns.length, at)), 0, {
          ...op.column,
        });
        next = { ...next, columns };
        break;
      }

      case "set_column": {
        const index = next.columns.findIndex((c) => c.key === op.key);
        if (index === -1) {
          throw new SheetOpError(`There is no column "${op.key}".`, op);
        }
        const columns = [...next.columns];
        columns[index] = { ...columns[index], ...op.patch };
        next = { ...next, columns };
        break;
      }

      case "remove_column": {
        const index = next.columns.findIndex((c) => c.key === op.key);
        if (index === -1) {
          throw new SheetOpError(`There is no column "${op.key}".`, op);
        }
        next = {
          ...next,
          columns: next.columns.filter((c) => c.key !== op.key),
        };
        break;
      }

      default: {
        const exhaustive: never = op;
        throw new Error(
          `Unknown sheet operation: ${JSON.stringify(exhaustive)}`,
        );
      }
    }
  }

  return next;
}

// ---------------------------------------------------------------------------
// Translating a quote-side edit into sheet operations
// ---------------------------------------------------------------------------

/**
 * Quote line-item fields the editor can change, and where they live on the
 * sheet.
 *
 * `laborCostPer` is the interesting one: the quote shows labour as $/fixture
 * while the sheet stores minutes, so the edit is divided by the labour rate on
 * the way in. That conversion is why `labor_minutes_per_fixture` is a 2dp
 * numeric — at $100/hr, $104 is 62.4 minutes, and an integer column would
 * round it to 62 and hand back $103.33.
 */
export const QUOTE_FIELD_TO_ROW_FIELD = {
  description: "description",
  ledRetrofit: "ledRetrofit",
  qty: "qty",
  notes: "notes",
  materialCostPer: "materialCost",
  miscCostPer: "miscCost",
  recyclingCostPer: "recyclingCost",
  wattsBefore: "wattsBefore",
  wattsAfter: "wattsAfter",
  incentivePerFixture: "incentivePerFixture",
} as const satisfies Record<string, SheetRowField>;

export type QuoteEditableField =
  | keyof typeof QUOTE_FIELD_TO_ROW_FIELD
  | "laborCostPer"
  | "materialMarkupPct";

/** Raised when a quote-side edit cannot be expressed as a sheet operation. */
export class QuoteEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuoteEditError";
  }
}

/**
 * The minutes a labour $/fixture figure corresponds to, to 2dp.
 *
 * Refuses rather than guessing when the rate is 0: the sheet has no way to
 * store dollars, so there is no honest conversion, and silently writing 0
 * minutes would wipe the line's labour cost.
 */
export function laborMinutesForCost(
  laborCostPer: number,
  laborRate: number,
): number {
  if (!Number.isFinite(laborRate) || laborRate <= 0) {
    throw new QuoteEditError(
      "Set an internal labour rate on the form first — labour is minutes × rate.",
    );
  }
  return Math.round((laborCostPer / laborRate) * 60 * 10000) / 10000;
}

/**
 * Sheet operations for one changed field on one quote line.
 *
 * Returns an empty array for a field the sheet deliberately does not hold —
 * a fixture's `unitPrice`, which the quote engine ignores for fixtures anyway.
 */
export function sheetOpsForQuoteField(input: {
  ref: SheetRowRef;
  field: QuoteEditableField | "unitPrice";
  value: string | number | null;
  laborRate: number;
}): SheetOp[] {
  const { ref, field, value, laborRate } = input;

  if (ref.kind === "budget" || ref.kind === "additional") {
    // An equipment line carries an amount and a description, nothing else.
    // Its qty is always 1 by construction, so an edit there has nothing to
    // write and is dropped rather than pretending to take effect.
    if (field === "unitPrice") {
      const amount = Number(value ?? 0) || 0;
      if (ref.kind === "budget") {
        return [
          {
            type: "set_sheet_field",
            field: BUDGET_FIELDS[ref.budget].amount as string,
            value: amount,
          },
        ];
      }
      return [{ type: "upsert_additional_item", id: ref.id, amount }];
    }
    if (field === "description") {
      const [label, notes] = splitLabelNotes(String(value ?? ""));
      if (ref.kind === "budget") {
        // Budget labels are fixed — only the note travels.
        return [
          {
            type: "set_sheet_field",
            field: BUDGET_FIELDS[ref.budget].notes as string,
            value: notes,
          },
        ];
      }
      return [{ type: "upsert_additional_item", id: ref.id, label, notes }];
    }
    return [];
  }

  if (field === "unitPrice") return [];

  if (field === "laborCostPer") {
    return [
      {
        type: "set_row_field",
        rowId: ref.rowId,
        field: "laborMinutes",
        value: laborMinutesForCost(Number(value ?? 0) || 0, laborRate),
      },
    ];
  }

  if (field === "materialMarkupPct") {
    // Stored as a decimal on the line item, shown as a percentage on the sheet.
    return [
      {
        type: "set_row_field",
        rowId: ref.rowId,
        field: "markupPct",
        value: (Number(value ?? 0) || 0) * 100,
      },
    ];
  }

  const rowField = QUOTE_FIELD_TO_ROW_FIELD[field];
  return [{ type: "set_row_field", rowId: ref.rowId, field: rowField, value }];
}

/** Splits "Equipment Budget — needs a lift" into label + notes. */
export function splitLabelNotes(description: string): [string, string] {
  const idx = description.indexOf(" — ");
  if (idx === -1) return [description, ""];
  return [description.slice(0, idx), description.slice(idx + 3)];
}

/** Sheet operations that remove whatever a `sheet_row_id` points at. */
export function sheetOpsForRemoval(ref: SheetRowRef): SheetOp[] {
  if (ref.kind === "fixture") {
    return [{ type: "remove_row", rowId: ref.rowId }];
  }
  if (ref.kind === "additional") {
    return [{ type: "remove_additional_item", id: ref.id }];
  }
  // A budget is a field, not a row: zeroing it is what removes its line.
  return [
    {
      type: "set_sheet_field",
      field: BUDGET_FIELDS[ref.budget].amount as string,
      value: 0,
    },
  ];
}
