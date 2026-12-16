/**
 * src/lib/auditEntries.ts
 *
 * Turning a change into history entries.
 *
 * ---------------------------------------------------------------------------
 * Why this is a module and not a few lines inside the write path
 * ---------------------------------------------------------------------------
 *
 * The quote's audit log is read by somebody asking "who changed this figure,
 * when, and what was it before?" For a long time it could not answer any of
 * the three for most edits: every save through the costing sheet wrote ONE
 * row reading "3 changes to the costing sheet", with the `field`, `old_value`
 * and `new_value` columns left null. The information existed — the sheet
 * before and the sheet after — and was thrown away at the last step.
 *
 * So the rule is: **the history is derived from the before-and-after, never
 * from the instruction.** An op says what was asked for; a diff says what
 * happened. Only the second one is worth keeping, and it is the only version
 * that is identical whether the change arrived as a Lumen proposal, a cell
 * edited on the quote, or a whole form save that carries no ops at all.
 *
 * Pure and dependency-free, so the wording can be tested without a database.
 */

import type { CellChange, SheetDiff } from "@/lib/sheetDiff";
import { fieldLabel } from "@/lib/sheetDiff";
import { CUSTOM_FIELD_PREFIX } from "@/lib/sheetModel";
import type { DraftPayload } from "@/services/db/draftService";

/**
 * One row destined for `quote_audit_log`.
 *
 * `sheetRowId` rather than a line-item id: this is computed before the
 * projection has run, and the caller resolves it against the real rows. A row
 * that has no line item (a qty-0 fixture, a $0 budget) simply has none, which
 * is correct — the change still happened and is still worth recording.
 */
export type AuditDraft = {
  opType: string;
  sheetRowId: string | null;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  description: string;
};

/**
 * How many entries one save may write.
 *
 * Pasting a 300-row block from Excel is a single, legitimate action that
 * touches thousands of cells. Writing a row for each would bury every other
 * entry in the history and make the panel unusable for exactly the person it
 * exists for, so past this point the change is summarised instead. The cap is
 * generous: an ordinary edit is a handful of entries and never reaches it.
 */
export const MAX_AUDIT_ENTRIES = 200;

// ---------------------------------------------------------------------------
// Formatting values for a human
// ---------------------------------------------------------------------------

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

/** Fields whose value is money, so it reads as money. */
const CURRENCY_FIELDS = new Set([
  "materialCost",
  "miscCost",
  "recyclingCost",
  "incentivePerFixture",
  "internalLaborRate",
  "incentiveAmount",
  "equipmentBudget",
  "dumpsterBudget",
  "sampleBudget",
  "miscCostsBudget",
  "energyRatePerKwh",
  "incentivePerWatt",
  "amount",
]);

// `salesTaxPct` is stored as a percentage already (10.5 = 10.5%), like
// `markupPct` on a grid row and unlike every decimal rate above.
const PERCENT_FIELDS = new Set(["markupPct", "salesTaxPct"]);

/** The material-supply mode, as the form words it. */
const MATERIAL_MODE_LABEL: Record<string, string> = {
  material_supply: "Material supply + labor",
  labor_only: "Labor only",
  mix: "Mix",
};

/**
 * A stored value as a person should read it.
 *
 * The diff hands over `show()`-formatted strings — the raw value, or "—" for
 * blank. "—" is deliberately preserved rather than turned into "$0.00": an
 * unmeasured wattage and a measured zero are different answers, and the whole
 * point of this entry is that the reader can tell what the figure used to be.
 */
export function formatAuditValue(field: string, raw: string): string {
  if (raw === "—" || raw === "") return "—";
  if (field === "materialMode") return MATERIAL_MODE_LABEL[raw] ?? raw;
  if (field === "incentivesEnabled") return raw === "true" ? "On" : "Off";
  const n = Number(raw);
  if (Number.isFinite(n)) {
    if (CURRENCY_FIELDS.has(field)) return USD.format(n);
    if (PERCENT_FIELDS.has(field)) return `${n}%`;
  }
  return raw;
}

/**
 * What to call a field, using the sheet's OWN column names where it has them.
 *
 * A workspace can rename any column on the costing sheet, so "custom:col-3"
 * and even a standard column's heading are per-project. Looking the label up
 * on the sheet means the history says what the estimator sees; falling back
 * to `fieldLabel` keeps a column that has since been deleted readable rather
 * than printing a key.
 */
export function auditFieldLabel(field: string, sheet?: DraftPayload): string {
  if (field.startsWith(CUSTOM_FIELD_PREFIX)) {
    const key = field.slice(CUSTOM_FIELD_PREFIX.length);
    const column = sheet?.columns?.find((c) => c.key === key);
    if (column?.label) return column.label;
  }
  return fieldLabel(field);
}

// ---------------------------------------------------------------------------
// Sheet changes → entries
// ---------------------------------------------------------------------------

/** A costing line, named the way the quote names it. */
function rowLabel(
  rowId: string,
  after: DraftPayload,
  before: DraftPayload,
): string {
  const row =
    after.rows?.find((r) => r.id === rowId) ??
    before.rows?.find((r) => r.id === rowId);
  const name = (row?.description || row?.ledRetrofit || "").trim();
  return name || "a costing line";
}

function cellEntry(
  rowId: string,
  label: string,
  change: CellChange,
  sheet: DraftPayload,
): AuditDraft {
  const name = auditFieldLabel(change.field, sheet);
  const from = formatAuditValue(change.field, change.before);
  const to = formatAuditValue(change.field, change.after);
  return {
    opType: "update_line_field",
    sheetRowId: rowId,
    field: change.field,
    oldValue: from,
    newValue: to,
    description: `${label} — ${name}: ${from} → ${to}`,
  };
}

/**
 * Every entry a sheet change should leave behind.
 *
 * Ordered so the history reads top-down the way the change happened: project
 * settings, then columns, then lines, then the additional items. Capped — see
 * `MAX_AUDIT_ENTRIES`.
 */
export function sheetChangeEntries(
  before: DraftPayload,
  after: DraftPayload,
  diff: SheetDiff,
): AuditDraft[] {
  const out: AuditDraft[] = [];

  // 1. Project-level settings. The `additionalItems` summary is skipped on
  //    purpose — `diff.items` says the same thing properly, and reporting
  //    both would log every item change twice.
  for (const change of diff.sheetFields) {
    if (change.field === "additionalItems") continue;
    const name = auditFieldLabel(change.field, after);
    const from = formatAuditValue(change.field, change.before);
    const to = formatAuditValue(change.field, change.after);
    out.push({
      opType: "update_project_field",
      sheetRowId: null,
      field: change.field,
      oldValue: from,
      newValue: to,
      description: `${name}: ${from} → ${to}`,
    });
  }

  // 2. Columns. Not part of `SheetDiff` — the staged preview has no use for
  //    them — but renaming a column or changing its formula changes every
  //    figure under it, which is precisely the kind of change somebody later
  //    cannot account for.
  out.push(...columnEntries(before, after));

  // 3. Lines.
  for (const rowId of diff.added) {
    const row = after.rows?.find((r) => r.id === rowId);
    const label = rowLabel(rowId, after, before);
    out.push({
      opType: "add_line",
      sheetRowId: rowId,
      field: null,
      oldValue: null,
      newValue: label,
      description: `Added costing line "${label}"${
        row?.qty ? ` (qty ${row.qty})` : ""
      }.`,
    });
  }

  for (const [rowId, cells] of diff.changed) {
    const label = rowLabel(rowId, after, before);
    for (const change of cells) {
      out.push(cellEntry(rowId, `"${label}"`, change, after));
    }
  }

  for (const rowId of diff.removed) {
    const label = rowLabel(rowId, after, before);
    out.push({
      opType: "remove_line",
      sheetRowId: rowId,
      field: null,
      oldValue: label,
      newValue: null,
      description: `Removed costing line "${label}".`,
    });
  }

  // 4. Additional overall items.
  for (const item of diff.items) {
    if (item.kind === "added") {
      out.push({
        opType: "add_line",
        sheetRowId: null,
        field: null,
        oldValue: null,
        newValue: item.label,
        description: `Added additional item "${item.label}" (${USD.format(item.amount)}).`,
      });
      continue;
    }
    if (item.kind === "removed") {
      out.push({
        opType: "remove_line",
        sheetRowId: null,
        field: null,
        oldValue: item.label,
        newValue: null,
        description: `Removed additional item "${item.label}" (${USD.format(item.amount)}).`,
      });
      continue;
    }
    for (const change of item.changes) {
      const name = auditFieldLabel(change.field, after);
      const from = formatAuditValue(change.field, change.before);
      const to = formatAuditValue(change.field, change.after);
      out.push({
        opType: "update_line_field",
        sheetRowId: null,
        field: change.field,
        oldValue: from,
        newValue: to,
        description: `Additional item "${item.label}" — ${name}: ${from} → ${to}`,
      });
    }
  }

  return capEntries(out);
}

/** Columns added, removed, renamed or re-formulated. */
function columnEntries(
  before: DraftPayload,
  after: DraftPayload,
): AuditDraft[] {
  const was = new Map((before.columns ?? []).map((c) => [c.key, c]));
  const now = new Map((after.columns ?? []).map((c) => [c.key, c]));
  const out: AuditDraft[] = [];

  for (const [key, column] of now) {
    const old = was.get(key);
    if (!old) {
      out.push({
        opType: "add_column",
        sheetRowId: null,
        field: `column:${key}`,
        oldValue: null,
        newValue: column.label,
        description: `Added the "${column.label}" column.`,
      });
      continue;
    }
    if (old.label !== column.label) {
      out.push({
        opType: "update_column",
        sheetRowId: null,
        field: `column:${key}`,
        oldValue: old.label,
        newValue: column.label,
        description: `Renamed the "${old.label}" column to "${column.label}".`,
      });
    }
    if ((old.formula ?? "") !== (column.formula ?? "")) {
      out.push({
        opType: "update_column",
        sheetRowId: null,
        field: `column:${key}:formula`,
        oldValue: old.formula || "—",
        newValue: column.formula || "—",
        description: `Changed the formula on "${column.label}": ${
          old.formula || "—"
        } → ${column.formula || "—"}`,
      });
    }
  }

  for (const [key, column] of was) {
    if (now.has(key)) continue;
    out.push({
      opType: "remove_column",
      sheetRowId: null,
      field: `column:${key}`,
      oldValue: column.label,
      newValue: null,
      description: `Removed the "${column.label}" column.`,
    });
  }

  return out;
}

/** Keeps the first `MAX_AUDIT_ENTRIES` and says how many were folded away. */
export function capEntries(entries: AuditDraft[]): AuditDraft[] {
  if (entries.length <= MAX_AUDIT_ENTRIES) return entries;
  const kept = entries.slice(0, MAX_AUDIT_ENTRIES);
  kept.push({
    opType: "sheet_write",
    sheetRowId: null,
    field: null,
    oldValue: null,
    newValue: null,
    description: `…and ${entries.length - MAX_AUDIT_ENTRIES} further changes in the same save.`,
  });
  return kept;
}

// ---------------------------------------------------------------------------
// Plain record changes → entries
// ---------------------------------------------------------------------------

/**
 * The before-and-after of a handful of named columns on one row.
 *
 * Used by the writers the costing sheet does not own — the quote header
 * (notes, validity, estimator, terms) and the customer details (contact,
 * building type, utility, margin target). Those are written with a plain
 * UPDATE, so their history has to be derived the same way: read the row,
 * compare, record. A field whose value is unchanged produces nothing, which
 * is what stops a save that touched one box logging all twelve.
 */
export function recordChangeEntries(input: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /** Field → the name to print. A field absent from here is not logged. */
  labels: Record<string, string>;
  opType: string;
}): AuditDraft[] {
  const out: AuditDraft[] = [];
  for (const [field, label] of Object.entries(input.labels)) {
    if (!(field in input.after)) continue;
    const from = showRecordValue(input.before[field]);
    const to = showRecordValue(input.after[field]);
    if (from === to) continue;
    const a = formatAuditValue(field, from);
    const b = formatAuditValue(field, to);
    out.push({
      opType: input.opType,
      sheetRowId: null,
      field,
      oldValue: a,
      newValue: b,
      description: `${label}: ${truncate(a)} → ${truncate(b)}`,
    });
  }
  return capEntries(out);
}

function showRecordValue(value: unknown): string {
  if (value == null || value === "") return "—";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

/**
 * Long free text, shortened for the one-line description only.
 *
 * The full before and after stay in `old_value`/`new_value`; a terms-and-
 * conditions rewrite would otherwise produce a history entry several
 * paragraphs long and push every other entry off the screen.
 */
export function truncate(value: string, max = 80): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

// ---------------------------------------------------------------------------
// Creating a project
// ---------------------------------------------------------------------------

/** What the creation entry can state that the sheet itself does not hold. */
export type CreationFacts = {
  referenceCode: string;
  quoteNumber: string;
  /** Costing lines the sheet projected onto the quote. */
  lineCount: number;
  /** The opening total, or null if it could not be computed. */
  grandTotal?: number | null;
  /** Set when this project was started as a copy of another. */
  copiedFrom?: string | null;
};

/**
 * The history a brand-new project starts with.
 *
 * There was none at all: the log opened at the first edit, so a quote whose
 * figures were questioned months later could show who changed a number and
 * never what it was created as, or by whom. A project that is never edited
 * had an empty history, which reads as "nothing is being recorded" rather
 * than "nothing has changed".
 *
 * Deliberately a handful of entries, not one per field on the form: this is
 * the opening position, and the fields chosen are the ones a later reader
 * actually checks — who the customer is, where the job is, who priced it, on
 * what basis, and what it came to.
 */
export function projectCreationEntries(
  sheet: DraftPayload,
  facts: CreationFacts,
): AuditDraft[] {
  const out: AuditDraft[] = [];

  const headline = facts.copiedFrom
    ? `Project created as a copy of ${facts.copiedFrom} — ${facts.referenceCode} / ${facts.quoteNumber}.`
    : `Project created — ${facts.referenceCode} / ${facts.quoteNumber}.`;
  out.push({
    opType: "create_project",
    sheetRowId: null,
    field: null,
    oldValue: null,
    newValue: null,
    description: headline,
  });

  const fact = (field: string, label: string, value: string) => {
    if (!value || value === "—") return;
    out.push({
      opType: "create_project",
      sheetRowId: null,
      field,
      // Nothing came before a creation, and saying so with "—" would invite
      // the reader to treat it as a change from blank rather than a start.
      oldValue: null,
      newValue: value,
      description: `${label}: ${truncate(value)}`,
    });
  };

  fact("customer", "Customer", sheet.customer?.trim() ?? "");
  fact("projectName", "Project", sheet.projectName?.trim() ?? "");
  fact("address", "Site", siteLine(sheet));
  fact(
    "estimatorName",
    "Estimator",
    [sheet.estimatorName?.trim(), sheet.estimatorEmail?.trim()]
      .filter(Boolean)
      .join(" · "),
  );
  fact(
    "materialMode",
    "Pricing model",
    formatAuditValue("materialMode", sheet.materialMode ?? ""),
  );
  fact(
    "internalLaborRate",
    "Internal labour rate",
    sheet.internalLaborRate
      ? `${USD.format(Number(sheet.internalLaborRate))}/hr`
      : "",
  );
  if (sheet.incentivesEnabled) {
    fact(
      "incentivesEnabled",
      "Incentives",
      sheet.incentiveProgramName?.trim()
        ? `On · ${sheet.incentiveProgramName.trim()}`
        : "On",
    );
  }
  if (sheet.incentivePerWatt != null) {
    fact(
      "incentivePerWatt",
      "Incentive rate",
      `${USD.format(Number(sheet.incentivePerWatt))}/W reduced`,
    );
  }

  const itemCount = sheet.additionalItems?.length ?? 0;
  fact(
    "lineCount",
    "Costing lines",
    `${facts.lineCount} line${facts.lineCount === 1 ? "" : "s"}${
      itemCount > 0
        ? ` · ${itemCount} additional item${itemCount === 1 ? "" : "s"}`
        : ""
    }`,
  );

  if (facts.grandTotal != null && Number.isFinite(facts.grandTotal)) {
    fact("grandTotal", "Opening total", USD.format(facts.grandTotal));
  }

  return out;
}

/** The jobsite on one line, skipping whatever is blank. */
function siteLine(sheet: DraftPayload): string {
  const street = [sheet.address, sheet.buildingUnit]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
  const region = [sheet.city?.trim(), sheet.state?.trim()]
    .filter(Boolean)
    .join(", ");
  return [street, region, sheet.postalCode?.trim()].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------
// The two records the costing sheet does not own
// ---------------------------------------------------------------------------

/**
 * Quote columns worth a history entry, and what to call each one.
 *
 * A deliberate list, not every column: the totals are derived by the one
 * recompute that follows every write, so logging them would record the same
 * change twice — once as the cause and once as its arithmetic — and bury the
 * cause. A column absent from here is simply not logged.
 */
export const QUOTE_AUDIT_LABELS: Record<string, string> = {
  status: "Quote status",
  notes: "Internal notes",
  validUntil: "Valid until",
  estimatorName: "Estimator",
  estimatorEmail: "Estimator email",
  scopeText: "Scope of work",
  termsText: "Terms & conditions",
  quoteNumber: "Quote number",
  summaryOptions: "Proposal summary layout",
  headerFields: "Quote letterhead",
  sentAt: "Sent",
};

/**
 * Project columns worth a history entry.
 *
 * Only the six with no representation on the costing sheet. Everything else
 * on `projects` — the name, the customer, the address, the rates, the
 * budgets — is written by the sheet write, which logs it from the sheet
 * itself; logging it here too would double every entry.
 */
export const PROJECT_AUDIT_LABELS: Record<string, string> = {
  contactPerson: "Contact person",
  contactEmail: "Contact email",
  buildingType: "Building type",
  utilityCompany: "Utility company",
  scope: "Scope",
  marginTargetPct: "Markup target",
};
