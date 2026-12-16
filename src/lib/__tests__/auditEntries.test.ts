/**
 * src/lib/__tests__/auditEntries.test.ts
 *
 * What the quote's history is able to tell somebody months later.
 *
 * The reported failure was blunt: creating a project recorded nothing at all,
 * and every save afterwards recorded one row reading "3 changes to the
 * costing sheet" with the field, old-value and new-value columns left null.
 * So the properties worth pinning here are the ones that were missing:
 *
 *  - a creation leaves a history, and it names the opening position;
 *  - every changed field produces its own entry, carrying BOTH values;
 *  - a value that did not change produces nothing;
 *  - "—" (nobody has said) survives, and is never turned into "$0.00".
 *
 * Pure, so the wording is checkable without a database or a browser.
 */

import { describe, expect, it } from "vitest";
import {
  type AuditDraft,
  MAX_AUDIT_ENTRIES,
  PROJECT_AUDIT_LABELS,
  projectCreationEntries,
  QUOTE_AUDIT_LABELS,
  recordChangeEntries,
  sheetChangeEntries,
  truncate,
} from "@/lib/auditEntries";
import { defaultSheetColumns } from "@/lib/sheetColumns";
import { applySheetOps, type SheetOp } from "@/lib/sheetModel";
import { diffSheets } from "@/lib/sheetDiff";
import type { DraftGridRow, DraftPayload } from "@/services/db/draftService";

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
    rows: [row(), row({ id: "row-2", description: "Wall Pack 100W", qty: 4 })],
    attachedFiles: [],
    ...over,
  };
}

/** The real path: apply the ops, compare, describe. */
function entriesFor(before: DraftPayload, ops: SheetOp[]): AuditDraft[] {
  const after = applySheetOps(before, ops);
  return sheetChangeEntries(before, after, diffSheets(before, after));
}

const descriptions = (entries: AuditDraft[]) =>
  entries.map((e) => e.description).join("\n");

describe("a change to a costing line", () => {
  it("records the field, what it was, and what it is now", () => {
    const entries = entriesFor(sheet(), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "materialCost",
        value: 9.5,
      },
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0].field).toBe("materialCost");
    expect(entries[0].oldValue).toBe("$8.00");
    expect(entries[0].newValue).toBe("$9.50");
    expect(entries[0].sheetRowId).toBe("row-1");
    expect(entries[0].description).toContain("2x4 3-Lamp Fluorescent Troffer");
    expect(entries[0].description).toContain("$8.00 → $9.50");
  });

  it("names the line, so two rows are never confused", () => {
    const entries = entriesFor(sheet(), [
      { type: "set_row_field", rowId: "row-1", field: "qty", value: 12 },
      { type: "set_row_field", rowId: "row-2", field: "qty", value: 6 },
    ]);

    expect(entries).toHaveLength(2);
    expect(descriptions(entries)).toContain('"2x4 3-Lamp Fluorescent Troffer"');
    expect(descriptions(entries)).toContain('"Wall Pack 100W"');
  });

  it("records nothing when the value does not actually change", () => {
    const entries = entriesFor(sheet(), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "materialCost",
        value: 8,
      },
    ]);
    expect(entries).toEqual([]);
  });

  it("keeps an unmeasured wattage as unknown rather than zero", () => {
    // A blank wattage is "nobody has measured it" and a 0 is "delamped".
    // Printing "$0.00 → 64" would assert a measurement that was never taken.
    const before = sheet({ rows: [row({ wattsBefore: null })] });
    const entries = entriesFor(before, [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "wattsBefore",
        value: 64,
      },
    ]);

    expect(entries[0].oldValue).toBe("—");
    expect(entries[0].newValue).toBe("64");
  });

  it("records an added line and a removed line as such", () => {
    const added = entriesFor(sheet(), [
      { type: "add_row", rowId: "row-9", values: { description: "Exit sign" } },
    ]);
    expect(added[0].opType).toBe("add_line");
    expect(added[0].description).toContain("Exit sign");

    const removed = entriesFor(sheet(), [
      { type: "remove_row", rowId: "row-2" },
    ]);
    expect(removed[0].opType).toBe("remove_line");
    expect(removed[0].description).toContain("Wall Pack 100W");
  });

  it("records a cell in a column the workspace added, by that column's name", () => {
    const columns = [
      ...defaultSheetColumns(),
      {
        key: "col-zone",
        label: "Zone",
        type: "text" as const,
        formula: "",
        format: "number" as const,
      },
    ];
    const entries = entriesFor(sheet({ columns }), [
      {
        type: "set_row_field",
        rowId: "row-1",
        field: "custom:col-zone",
        value: "North Wing",
      },
    ]);

    expect(entries).toHaveLength(1);
    // "Zone", not "col-zone" — the history has to say what the estimator sees.
    expect(entries[0].description).toContain("Zone");
    expect(entries[0].description).not.toContain("col-zone");
    expect(entries[0].newValue).toBe("North Wing");
  });
});

describe("a change to the project's own settings", () => {
  it("records the labour rate as money", () => {
    const entries = entriesFor(sheet(), [
      { type: "set_sheet_field", field: "internalLaborRate", value: 115 },
    ]);
    expect(entries[0].opType).toBe("update_project_field");
    expect(entries[0].oldValue).toBe("$100.00");
    expect(entries[0].newValue).toBe("$115.00");
  });

  it("records the pricing model in the words the form uses", () => {
    const entries = entriesFor(sheet(), [
      { type: "set_sheet_field", field: "materialMode", value: "labor_only" },
    ]);
    expect(entries[0].oldValue).toBe("Material supply + labor");
    expect(entries[0].newValue).toBe("Labor only");
  });

  it("tells a rate of zero apart from no rate at all", () => {
    // $0.00/W is a real answer — a job with no rebate programme. Null is
    // "use the workspace default". The history must not merge them.
    const entries = entriesFor(sheet(), [
      { type: "set_sheet_field", field: "incentivePerWatt", value: 0 },
    ]);
    expect(entries[0].oldValue).toBe("—");
    expect(entries[0].newValue).toBe("$0.00");
  });
});

describe("additional overall items", () => {
  const withItem = sheet({
    additionalItems: [
      { id: "item-1", label: "Lift rental", amount: 1500, notes: "" },
    ],
  });

  it("records an amount change by the item's own name", () => {
    const entries = entriesFor(withItem, [
      { type: "upsert_additional_item", id: "item-1", amount: 2000 },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].description).toContain("Lift rental");
    expect(entries[0].oldValue).toBe("$1,500.00");
    expect(entries[0].newValue).toBe("$2,000.00");
  });

  it("records a removal with what it was worth", () => {
    const entries = entriesFor(withItem, [
      { type: "remove_additional_item", id: "item-1" },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].opType).toBe("remove_line");
    expect(entries[0].description).toContain("$1,500.00");
  });

  it("does not also report them as a bare count", () => {
    // `sheetFields` still carries an "additionalItems: 1 item(s) → 2 item(s)"
    // summary for the staged-changes banner. Logging that as well would put
    // every item change in the history twice, saying less the second time.
    const entries = entriesFor(withItem, [
      {
        type: "upsert_additional_item",
        id: "item-2",
        label: "Permit",
        amount: 450,
      },
    ]);
    expect(entries.filter((e) => e.field === "additionalItems")).toEqual([]);
    expect(entries).toHaveLength(1);
  });
});

describe("columns", () => {
  it("records a rename and a formula change against the column", () => {
    const columns = defaultSheetColumns();
    const target = columns.find((c) => c.role === "qty");
    if (!target) throw new Error("expected a qty column");

    const entries = entriesFor(sheet({ columns }), [
      {
        type: "set_column",
        key: target.key,
        patch: { label: "How many?" },
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].opType).toBe("update_column");
    expect(entries[0].oldValue).toBe(target.label);
    expect(entries[0].newValue).toBe("How many?");
  });

  it("records a removed column", () => {
    const columns = defaultSheetColumns();
    const target = columns[columns.length - 1];
    const entries = entriesFor(sheet({ columns }), [
      { type: "remove_column", key: target.key },
    ]);
    expect(entries.some((e) => e.opType === "remove_column")).toBe(true);
  });
});

describe("a very large save", () => {
  it("is capped, and says how many it folded away", () => {
    // Pasting a 300-row block is one legitimate action. A row per cell would
    // bury every other entry in the history.
    const rows = Array.from({ length: 400 }, (_, i) =>
      row({ id: `row-${i}`, description: `Fixture ${i}` }),
    );
    const before = sheet({ rows });
    const ops: SheetOp[] = rows.map((r) => ({
      type: "set_row_field",
      rowId: r.id,
      field: "qty",
      value: 99,
    }));

    const entries = entriesFor(before, ops);
    expect(entries).toHaveLength(MAX_AUDIT_ENTRIES + 1);
    expect(entries[entries.length - 1].description).toContain(
      "further changes",
    );
  });
});

describe("creating a project", () => {
  it("opens the history with the reference and the opening position", () => {
    const entries = projectCreationEntries(sheet(), {
      referenceCode: "IL-0007",
      quoteNumber: "Q-00007",
      lineCount: 2,
      grandTotal: 4320,
    });

    const text = descriptions(entries);
    expect(entries[0].opType).toBe("create_project");
    expect(entries[0].description).toContain("IL-0007");
    expect(entries[0].description).toContain("Q-00007");
    expect(text).toContain("Customer: Candela");
    expect(text).toContain("160 E Pearson");
    expect(text).toContain("Chicago, IL");
    expect(text).toContain("Estimator: Sam");
    expect(text).toContain("Material supply + labor");
    expect(text).toContain("$100.00/hr");
    expect(text).toContain("2 lines");
    expect(text).toContain("Opening total: $4,320.00");
  });

  it("says what it is a copy of, when it is one", () => {
    const entries = projectCreationEntries(sheet(), {
      referenceCode: "IL-0007-COPY",
      quoteNumber: "Q-00008",
      lineCount: 2,
      copiedFrom: "IL-0007 (Wacker Dr Retrofit)",
    });
    expect(entries[0].description).toContain("copy of IL-0007");
  });

  it("never claims a previous value", () => {
    // Nothing came before a creation. An "—" in `oldValue` would read as a
    // change from blank rather than as the starting position.
    const entries = projectCreationEntries(sheet(), {
      referenceCode: "IL-0007",
      quoteNumber: "Q-00007",
      lineCount: 2,
    });
    expect(entries.every((e) => e.oldValue === null)).toBe(true);
  });

  it("leaves out what was never filled in", () => {
    const entries = projectCreationEntries(
      sheet({ customer: "", estimatorName: "", estimatorEmail: "" }),
      { referenceCode: "IL-0007", quoteNumber: "Q-00007", lineCount: 0 },
    );
    expect(descriptions(entries)).not.toContain("Customer:");
    expect(descriptions(entries)).not.toContain("Estimator:");
  });
});

describe("the records the costing sheet does not own", () => {
  it("records only the fields that were actually sent and changed", () => {
    const entries = recordChangeEntries({
      before: {
        notes: "Old note",
        validUntil: "2026-01-01",
        estimatorName: "Sam",
      },
      after: { notes: "New note", estimatorName: "Sam" },
      labels: QUOTE_AUDIT_LABELS,
      opType: "update_quote_field",
    });

    // `estimatorName` was sent but is unchanged; `validUntil` was not sent.
    expect(entries).toHaveLength(1);
    expect(entries[0].field).toBe("notes");
    expect(entries[0].oldValue).toBe("Old note");
    expect(entries[0].newValue).toBe("New note");
  });

  it("records a field being filled in for the first time", () => {
    const entries = recordChangeEntries({
      before: { contactPerson: null },
      after: { contactPerson: "Dana Reyes" },
      labels: PROJECT_AUDIT_LABELS,
      opType: "update_project_field",
    });
    expect(entries[0].oldValue).toBe("—");
    expect(entries[0].newValue).toBe("Dana Reyes");
  });

  it("ignores a column it has no label for", () => {
    // The totals are derived by the recompute that follows every write.
    // Logging them would record the cause and its arithmetic as two changes.
    const entries = recordChangeEntries({
      before: { grandTotal: "100.00" },
      after: { grandTotal: "200.00" },
      labels: QUOTE_AUDIT_LABELS,
      opType: "update_quote_field",
    });
    expect(entries).toEqual([]);
  });

  it("keeps the full text but shortens the one-line description", () => {
    const long = "A. ".repeat(200);
    const entries = recordChangeEntries({
      before: { termsText: "Short" },
      after: { termsText: long },
      labels: QUOTE_AUDIT_LABELS,
      opType: "update_quote_field",
    });
    expect(entries[0].newValue).toBe(long);
    expect(entries[0].description.length).toBeLessThan(200);
  });
});

describe("truncate", () => {
  it("collapses whitespace and marks what it cut", () => {
    expect(truncate("one   two\nthree", 80)).toBe("one two three");
    expect(truncate("abcdefghij", 5)).toBe("abcd…");
  });
});
