/**
 * Turns a set of typed cell entries into the domain update, raw-entry writes
 * and history events for ONE row — or field errors and nothing else. Pure, so
 * the server uses it authoritatively and tests can exercise it directly.
 * Caller-supplied evaluated values are never accepted: only raw text.
 */
import {
  type EditableFieldSpec,
  type EditableTable,
  fieldSpec,
  typed,
} from "@/lib/editableFields";
import { displayFromStored, evaluateCell } from "@/lib/numericExpression";

export type StoredCell = { raw: string; value: number | null };

export type PlannedCell = {
  field: string;
  raw: string | null;
  value: number | null;
  unit: string;
};
export type PlannedEvent = {
  field: string;
  operation: "update";
  beforeRaw: string | null;
  afterRaw: string | null;
  beforeValue: ReturnType<typeof typed>;
  afterValue: ReturnType<typeof typed>;
  unit: string | null;
};

export type RowPlan =
  | {
      ok: true;
      set: Record<string, unknown>;
      cells: PlannedCell[];
      events: PlannedEvent[];
    }
  | { ok: false; errors: Record<string, string> };

/** The raw entry that is still valid for the current stored value, if any. */
export function liveRaw(
  cell: StoredCell | undefined,
  current: number | null,
): string | null {
  if (!cell) return null;
  return (cell.value ?? null) === (current ?? null) ? cell.raw : null;
}

const unitOf = (s: EditableFieldSpec, rowUnit: string | null) =>
  s.kind === "number"
    ? s.unit === "quantity"
      ? (rowUnit ?? "EA")
      : s.unit === "usd"
        ? "USD"
        : s.unit === "hours"
          ? "h"
          : s.unit === "minutes"
            ? "min"
            : s.unit === "percent"
              ? "%"
              : "count"
    : "text";

export function planRowEdit(
  table: EditableTable,
  current: Record<string, unknown>,
  cells: Record<string, StoredCell | undefined>,
  edits: Record<string, string | null | undefined>,
): RowPlan {
  const set: Record<string, unknown> = {};
  const out: PlannedCell[] = [];
  const events: PlannedEvent[] = [];
  const errors: Record<string, string> = {};
  const rowUnit = typeof current.unit === "string" ? current.unit : null;
  for (const [field, input] of Object.entries(edits)) {
    if (input === undefined) continue;
    const spec = fieldSpec(table, field);
    if (!spec) {
      errors[field] = `${field} cannot be edited here.`;
      continue;
    }
    if (typeof input !== "string" && input !== null) {
      errors[field] = `${spec.label}: enter text.`;
      continue;
    }
    if (spec.kind === "number") {
      const before = (current[field] as number | null | undefined) ?? null;
      const r = evaluateCell(input ?? "", spec);
      if (!r.ok) {
        errors[field] = `${spec.label}: ${r.error}`;
        continue;
      }
      const beforeRaw = liveRaw(cells[field], before);
      const shownBefore = beforeRaw ?? displayFromStored(before, spec);
      const rawChanged = r.raw !== shownBefore;
      const valueChanged = r.stored !== before;
      if (!rawChanged && !valueChanged) continue;
      if (valueChanged) set[field] = r.stored;
      const unit = unitOf(spec, rowUnit);
      out.push({
        field,
        raw: r.raw === "" ? null : r.raw,
        value: r.stored,
        unit,
      });
      events.push({
        field,
        operation: "update",
        beforeRaw,
        afterRaw: r.raw === "" ? null : r.raw,
        beforeValue: typed(before),
        afterValue: typed(r.stored),
        unit,
      });
    } else {
      const before = (current[field] as string | null | undefined) ?? null;
      const text = (input ?? "").trim();
      if (!text && !spec.nullable) {
        errors[field] = `${spec.label} is required.`;
        continue;
      }
      if (text.length > spec.maxLength) {
        errors[field] =
          `${spec.label} must be at most ${spec.maxLength} characters.`;
        continue;
      }
      if (spec.options && text && !spec.options.includes(text)) {
        errors[field] =
          `${spec.label} must be one of ${spec.options.join(", ")}.`;
        continue;
      }
      const after = text || null;
      if (after === before) continue;
      set[field] = after;
      events.push({
        field,
        operation: "update",
        beforeRaw: before,
        afterRaw: after,
        beforeValue: typed(before),
        afterValue: typed(after),
        unit: null,
      });
    }
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, set, cells: out, events };
}
