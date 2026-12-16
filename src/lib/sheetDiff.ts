/**
 * src/lib/sheetDiff.ts
 *
 * What a proposal will actually do to the costing sheet.
 *
 * Computed by applying the ops to a COPY and comparing, rather than by
 * interpreting each op. That matters: the ops are the instruction, the diff
 * is the consequence, and only the second one tells the estimator what they
 * are agreeing to. It also means the preview cannot drift from the result —
 * both come from `applySheetOps`.
 *
 * Pure, and used only for display.
 */

import {
  applySheetOps,
  CUSTOM_FIELD_PREFIX,
  type SheetOp,
  SHEET_ROW_FIELDS,
  type SheetRowField,
} from "@/lib/sheetModel";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

export type CellChange = {
  field: string;
  /** What it says now — shown on hover, so the change is checkable. */
  before: string;
  after: string;
};

/**
 * One additional overall item, added, removed or edited.
 *
 * Separate from `sheetFields`, which can only say "2 item(s) → 3 item(s)".
 * That is enough to colour a banner and nowhere near enough for a history
 * entry: "Lift rental: $1,500.00 → $2,000.00" is the thing somebody reading
 * back through a quote actually needs.
 */
export type ItemChange = {
  id: string;
  /** The item's own label, for naming it in a sentence. */
  label: string;
  kind: "added" | "removed" | "changed";
  /** Empty for an add or a remove — the label and amount say it all. */
  changes: CellChange[];
  /** The amount, so an add/remove can state what it was worth. */
  amount: number;
};

export type SheetDiff = {
  /** Row ids that will be added. */
  added: Set<string>;
  /** Row ids that will be removed. */
  removed: Set<string>;
  /** Row id → the cells that will change on it. */
  changed: Map<string, CellChange[]>;
  /** Project-level fields that will change, for the banner. */
  sheetFields: CellChange[];
  /**
   * Additional overall items, itemised.
   *
   * `sheetFields` still carries a one-line `additionalItems` summary for the
   * banner, so anything reading both must pick one and ignore the other or it
   * will report the same change twice.
   */
  items: ItemChange[];
  /** True when the proposal does nothing at all. */
  empty: boolean;
};

/**
 * What to call a field when telling somebody it is about to change.
 *
 * The diff addresses fields the way the sheet stores them
 * (`annualOperatingHours`, `materialCost`, `custom:col-3`), which is not what
 * the estimator called them when they asked. Anything user-facing goes
 * through here; anything unmapped falls back to splitting the camel case,
 * which reads acceptably and never shows a blank.
 */
const FIELD_LABELS: Record<string, string> = {
  // Row cells
  description: "Fixture",
  ledRetrofit: "LED retrofit",
  qty: "Qty",
  laborMinutes: "Labour minutes",
  materialCost: "Material cost",
  markupPct: "Markup %",
  miscCost: "Misc. cost",
  incentivePerFixture: "Incentive per fixture",
  wattsBefore: "Watts before",
  wattsAfter: "Watts after",
  recyclingCost: "Recycling cost",
  notes: "Notes",
  // Project-level
  internalLaborRate: "Internal labour rate",
  materialMode: "Material supply",
  incentivesEnabled: "Incentives",
  incentiveAmount: "Incentive amount",
  incentiveProgramName: "Incentive programme",
  energyRatePerKwh: "Energy rate ($/kWh)",
  annualOperatingHours: "Annual operating hours",
  incentivePerWatt: "Incentive ($/W reduced)",
  salesTaxPct: "Sales tax (%)",
  equipmentBudget: "Equipment budget",
  equipmentBudgetNotes: "Equipment budget notes",
  dumpsterBudget: "Dumpster budget",
  dumpsterBudgetNotes: "Dumpster budget notes",
  sampleBudget: "Sample budget",
  sampleBudgetNotes: "Sample budget notes",
  miscCostsBudget: "Misc. costs",
  miscCostsNotes: "Misc. costs notes",
  additionalItems: "Additional items",
  note: "Project note",
};

export function fieldLabel(field: string): string {
  if (field.startsWith(CUSTOM_FIELD_PREFIX)) {
    // A user-added column. Its own label lives on the column, not here, so
    // the key is the honest fallback.
    return field.slice(CUSTOM_FIELD_PREFIX.length);
  }
  const known = FIELD_LABELS[field];
  if (known) return known;
  const spaced = field.replace(/([A-Z])/g, " $1").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function show(value: unknown): string {
  if (value == null || value === "") return "—";
  return String(value);
}

function readRowField(row: DraftGridRow, field: string): unknown {
  if (field.startsWith(CUSTOM_FIELD_PREFIX)) {
    return row.customFields?.[field.slice(CUSTOM_FIELD_PREFIX.length)];
  }
  return (row as unknown as Record<string, unknown>)[field];
}

/** Every field a row change could touch, so nothing is missed. */
const WATCHED: readonly string[] = SHEET_ROW_FIELDS;

/**
 * The before-and-after of applying `ops` to `sheet`.
 *
 * Never throws: an op that cannot be applied is the caller's problem to
 * report, and a preview that crashes the form would be worse than one that
 * shows nothing.
 */
export function sheetDiff(sheet: DraftPayload, ops: SheetOp[]): SheetDiff {
  if (ops.length === 0) return emptyDiff();

  let after: DraftPayload;
  try {
    after = applySheetOps(sheet, ops);
  } catch {
    return emptyDiff();
  }

  return diffSheets(sheet, after);
}

function emptyDiff(): SheetDiff {
  return {
    added: new Set(),
    removed: new Set(),
    changed: new Map(),
    sheetFields: [],
    items: [],
    empty: true,
  };
}

/**
 * The before-and-after of two sheets, with no ops involved.
 *
 * The same comparison `sheetDiff` runs, reachable directly — a whole-form save
 * replaces the sheet outright rather than describing itself as operations, so
 * there is nothing to apply and the only way to say what changed is to compare
 * the two. One function, so a change made on the quote and the same change
 * made on the form are described identically.
 */
export function diffSheets(
  sheet: DraftPayload,
  after: DraftPayload,
): SheetDiff {
  const beforeRows = new Map((sheet.rows ?? []).map((r) => [r.id, r]));
  const afterRows = new Map((after.rows ?? []).map((r) => [r.id, r]));

  const added = new Set<string>();
  const removed = new Set<string>();
  const changed = new Map<string, CellChange[]>();

  for (const id of afterRows.keys()) {
    if (!beforeRows.has(id)) added.add(id);
  }
  for (const id of beforeRows.keys()) {
    if (!afterRows.has(id)) removed.add(id);
  }

  for (const [id, before] of beforeRows) {
    const next = afterRows.get(id);
    if (!next) continue;
    const cells: CellChange[] = [];
    for (const field of WATCHED) {
      const a = readRowField(before, field);
      const b = readRowField(next, field as SheetRowField);
      if (show(a) !== show(b)) {
        cells.push({ field, before: show(a), after: show(b) });
      }
    }
    // A user column's cell, which is not in the fixed whitelist.
    const keys = new Set([
      ...Object.keys(before.customFields ?? {}),
      ...Object.keys(next.customFields ?? {}),
    ]);
    for (const key of keys) {
      const a = before.customFields?.[key];
      const b = next.customFields?.[key];
      if (show(a) !== show(b)) {
        cells.push({
          field: `${CUSTOM_FIELD_PREFIX}${key}`,
          before: show(a),
          after: show(b),
        });
      }
    }
    if (cells.length > 0) changed.set(id, cells);
  }

  /**
   * Project-level changes — a rate, the labour rate, the incentive switch.
   *
   * They have no row to highlight, so the banner names them instead. Without
   * this, "use $0.11 per kWh for this project" would stage silently and the
   * grid would show nothing changing at all.
   */
  const sheetFields: CellChange[] = [];
  // Both key sets, not just the first sheet's: a payload saved before a field
  // existed does not carry that key at all, and comparing only the keys it
  // happens to have would silently drop the change that added it.
  const fieldKeys = new Set([
    ...Object.keys(sheet),
    ...Object.keys(after),
  ]) as Set<keyof DraftPayload>;
  for (const key of fieldKeys) {
    if (key === "rows" || key === "columns" || key === "attachedFiles")
      continue;
    if (key === "additionalItems") continue;
    const a = sheet[key];
    const b = after[key];
    if (show(a) !== show(b)) {
      sheetFields.push({ field: key, before: show(a), after: show(b) });
    }
  }

  const items = diffAdditionalItems(sheet, after);

  const itemsBefore = JSON.stringify(sheet.additionalItems ?? []);
  const itemsAfter = JSON.stringify(after.additionalItems ?? []);
  if (itemsBefore !== itemsAfter) {
    sheetFields.push({
      field: "additionalItems",
      before: `${(sheet.additionalItems ?? []).length} item(s)`,
      after: `${(after.additionalItems ?? []).length} item(s)`,
    });
  }

  return {
    added,
    removed,
    changed,
    sheetFields,
    items,
    empty:
      added.size === 0 &&
      removed.size === 0 &&
      changed.size === 0 &&
      sheetFields.length === 0,
  };
}

/**
 * Additional overall items, matched by their own id.
 *
 * By id and not by position: reordering the list, or deleting the first of
 * three, would otherwise read as every item below it changing at once.
 */
function diffAdditionalItems(
  before: DraftPayload,
  after: DraftPayload,
): ItemChange[] {
  const was = new Map((before.additionalItems ?? []).map((i) => [i.id, i]));
  const now = new Map((after.additionalItems ?? []).map((i) => [i.id, i]));
  const out: ItemChange[] = [];

  for (const [id, item] of now) {
    const old = was.get(id);
    if (!old) {
      out.push({
        id,
        label: item.label,
        kind: "added",
        changes: [],
        amount: Number(item.amount ?? 0),
      });
      continue;
    }
    const changes: CellChange[] = [];
    for (const field of ["label", "amount", "notes"] as const) {
      if (show(old[field]) !== show(item[field])) {
        changes.push({
          field,
          before: show(old[field]),
          after: show(item[field]),
        });
      }
    }
    if (changes.length > 0) {
      out.push({
        id,
        // The label it has NOW, so an entry that renamed it still names the
        // thing the reader is looking at on the quote.
        label: item.label,
        kind: "changed",
        changes,
        amount: Number(item.amount ?? 0),
      });
    }
  }

  for (const [id, item] of was) {
    if (now.has(id)) continue;
    out.push({
      id,
      label: item.label,
      kind: "removed",
      changes: [],
      amount: Number(item.amount ?? 0),
    });
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// One operation at a time
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single staged operation, described on its own so it can be approved on
 * its own.
 *
 * `sheetDiff` above answers "what will this whole proposal do?", which is the
 * right question for a summary and the wrong one for a decision: a request
 * that halves five quantities and drops the labour rate arrives as one
 * paragraph and six buttons' worth of consequence. Each op is described here
 * by running it ALONE against the current sheet — the same way the whole
 * proposal is described, so an individual row cannot claim something the
 * batch preview does not show.
 */
export type SheetChange = {
  /** Stable for as long as this proposal is staged. */
  id: string;
  op: SheetOp;
  /** What it changes, named as the estimator knows it. */
  label: string;
  /** Which row it lands on, for pointing at the grid. Null for a setting. */
  rowId: string | null;
  /** Current value, or null when the change is an add or a removal. */
  before: string | null;
  after: string | null;
  /** A whole-row action reads as a sentence rather than a before/after pair. */
  kind: "cell" | "row-added" | "row-removed" | "setting" | "item" | "other";
};

/** The row's own name, for pointing at it in a sentence. */
function rowTitle(sheet: DraftPayload, rowId: string): string {
  const row = (sheet.rows ?? []).find((r) => r.id === rowId);
  const described = row?.description?.trim();
  if (described) return described;
  const index = (sheet.rows ?? []).findIndex((r) => r.id === rowId);
  return index >= 0 ? `row ${index + 1}` : "a row";
}

/**
 * What an op WRITES TO, for working out which changes can be decided alone.
 *
 * Derived from the op rather than from its consequence, because that is what
 * stays true when the consequence is "nothing changed": two ops setting the
 * same cell are tied together even if the second happens to write the value
 * that was already there.
 */
export function sheetOpTargetKey(op: SheetOp): string {
  switch (op.type) {
    case "set_row_field":
      return `row:${op.rowId}:${op.field}`;
    case "remove_row":
    case "move_row":
      return `row:${op.rowId}`;
    case "add_row":
      return `row:${op.rowId ?? "new"}`;
    case "set_sheet_field":
      return `sheet:${op.field}`;
    case "upsert_additional_item":
      return `item:${op.id ?? "new"}`;
    case "remove_additional_item":
      return `item:${op.id}`;
    default:
      // Column operations and anything added later: keyed by type, so two of
      // them are treated as related and a single one is still independent.
      return `op:${(op as { type: string }).type}`;
  }
}

/**
 * Every staged op, described individually.
 *
 * `ids` is positional and must be the same length as `ops` — the caller owns
 * the names so they can survive one of the list being resolved.
 */
export function describeSheetOps(
  sheet: DraftPayload,
  ops: SheetOp[],
  ids: string[],
): SheetChange[] {
  return ops.map((op, i) => {
    const id = ids[i] ?? `op-${i}`;
    const alone = sheetDiff(sheet, [op]);

    const [addedRow] = [...alone.added];
    if (addedRow) {
      const after = (() => {
        try {
          return applySheetOps(sheet, [op]);
        } catch {
          return null;
        }
      })();
      const described = after?.rows?.find(
        (r) => r.id === addedRow,
      )?.description;
      return {
        id,
        op,
        label: `Add a line${described?.trim() ? `: ${described.trim()}` : ""}`,
        rowId: addedRow,
        before: null,
        after: null,
        kind: "row-added" as const,
      };
    }

    const [removedRow] = [...alone.removed];
    if (removedRow) {
      return {
        id,
        op,
        label: `Remove "${rowTitle(sheet, removedRow)}"`,
        rowId: removedRow,
        before: null,
        after: null,
        kind: "row-removed" as const,
      };
    }

    const [changedRow] = [...alone.changed.keys()];
    if (changedRow) {
      const cell = alone.changed.get(changedRow)?.[0];
      return {
        id,
        op,
        label: cell
          ? `${fieldLabel(cell.field)} on "${rowTitle(sheet, changedRow)}"`
          : `Change "${rowTitle(sheet, changedRow)}"`,
        rowId: changedRow,
        before: cell?.before ?? null,
        after: cell?.after ?? null,
        kind: "cell" as const,
      };
    }

    const [setting] = alone.sheetFields;
    if (setting) {
      return {
        id,
        op,
        label: fieldLabel(setting.field),
        rowId: null,
        before: setting.before,
        after: setting.after,
        kind: "setting" as const,
      };
    }

    const [item] = alone.items;
    if (item) {
      const change = item.changes[0];
      return {
        id,
        op,
        label:
          item.kind === "added"
            ? `Add overall item: ${item.label}`
            : item.kind === "removed"
              ? `Remove overall item: ${item.label}`
              : `${item.label}${change ? ` — ${fieldLabel(change.field)}` : ""}`,
        rowId: null,
        before: change?.before ?? null,
        after: change?.after ?? null,
        kind: "item" as const,
      };
    }

    /**
     * An op whose effect is already in place — a quantity "changed" to the
     * number it already holds. Still listed, and still approvable: hiding it
     * would make the count in the chat disagree with the list under it, and
     * the estimator would be looking for a seventh change that was never
     * drawn.
     */
    return {
      id,
      op,
      label: `${fieldLabel(
        (op as { field?: string }).field ?? op.type,
      )} — no change`,
      rowId: (op as { rowId?: string }).rowId ?? null,
      before: null,
      after: null,
      kind: "other" as const,
    };
  });
}
