/**
 * The guard that stops this bug coming back.
 *
 * `duplicateQuote` built each cloned row by naming fields one at a time, and
 * that allow-list rotted: it silently omitted `customColumns` — the sheet
 * columns and their formulas, the entire reason the customer wanted a copy —
 * plus `summaryOptions`, the whole job-cost intake block, `intakeSnapshot`,
 * `marginTargetPct`, `postalCode`, `buildingUnit` and `country`. Nothing
 * failed; the data just wasn't there.
 *
 * So the test reads the REAL Drizzle table definitions and insists that every
 * column of `projects`, `quotes` and `line_items` is either cloned or named in
 * the exclusion list with a reason. Add a column later and this fails until
 * you classify it, which is the only way a copy can keep up with the schema.
 *
 * No database: the table definitions are the source of truth being checked.
 */

import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { lineItems, projects, quotes } from "@/server/db/schema";
import {
  CLONE_COPIED_LINE_ITEM_FIELDS,
  CLONE_COPIED_PROJECT_FIELDS,
  CLONE_COPIED_QUOTE_FIELDS,
  CLONE_EXCLUDED_LINE_ITEM_FIELDS,
  CLONE_EXCLUDED_PROJECT_FIELDS,
  CLONE_EXCLUDED_QUOTE_FIELDS,
  cloneLineItemRow,
  cloneProjectRow,
  cloneQuoteRow,
} from "../cloneProjectRules";

/** Every property name Drizzle knows about for a table. */
const columnsOf = (table: Parameters<typeof getTableColumns>[0]) =>
  Object.keys(getTableColumns(table));

describe("every column is classified — cloned or excluded on purpose", () => {
  const cases = [
    {
      table: "projects",
      columns: columnsOf(projects),
      copied: CLONE_COPIED_PROJECT_FIELDS as readonly string[],
      excluded: CLONE_EXCLUDED_PROJECT_FIELDS as readonly string[],
      clone: (row: Record<string, unknown>) =>
        cloneProjectRow(row, {
          referenceCode: "REF-COPY",
          name: "Name-COPY",
        }),
    },
    {
      table: "quotes",
      columns: columnsOf(quotes),
      copied: CLONE_COPIED_QUOTE_FIELDS as readonly string[],
      excluded: CLONE_EXCLUDED_QUOTE_FIELDS as readonly string[],
      clone: (row: Record<string, unknown>) =>
        cloneQuoteRow(row, { projectId: 2, quoteNumber: "Q-2" }),
    },
    {
      table: "line_items",
      columns: columnsOf(lineItems),
      copied: CLONE_COPIED_LINE_ITEM_FIELDS as readonly string[],
      excluded: CLONE_EXCLUDED_LINE_ITEM_FIELDS as readonly string[],
      clone: (row: Record<string, unknown>) => cloneLineItemRow(row, 2),
    },
  ];

  /** A row with every column present, so "did it survive the clone" is visible. */
  function sampleRow(columns: string[]): Record<string, unknown> {
    const row: Record<string, unknown> = {};
    for (const column of columns) row[column] = `value:${column}`;
    return row;
  }

  for (const testCase of cases) {
    it(`${testCase.table}: every column is classified`, () => {
      const classified = new Set([...testCase.copied, ...testCase.excluded]);
      const unclassified = testCase.columns.filter(
        (column) => !classified.has(column),
      );
      expect(
        unclassified,
        `New column(s) on ${testCase.table}: ${unclassified.join(", ")}. ` +
          "Add each to CLONE_COPIED_* (it travels with a copy) or to " +
          "CLONE_EXCLUDED_* with a one-line reason why it must not.",
      ).toEqual([]);
    });

    it(`${testCase.table}: neither list has a stale entry`, () => {
      const columns = new Set(testCase.columns);
      const stale = [...testCase.copied, ...testCase.excluded].filter(
        (name) => !columns.has(name),
      );
      expect(
        stale,
        `These columns no longer exist: ${stale.join(", ")}`,
      ).toEqual([]);
    });

    it(`${testCase.table}: a column is copied or excluded, never both`, () => {
      const excluded = new Set(testCase.excluded);
      expect(testCase.copied.filter((name) => excluded.has(name))).toEqual([]);
    });

    /**
     * The lists are a promise; this is the check that the code keeps it. If
     * anybody goes back to naming fields one at a time, the field they forget
     * shows up here.
     */
    it(`${testCase.table}: every column promised as copied really is`, () => {
      const row = sampleRow(testCase.columns);
      const clone = testCase.clone(row) as Record<string, unknown>;
      const missing = testCase.copied.filter(
        (name) => clone[name] !== row[name],
      );
      expect(missing, `Promised but not copied: ${missing.join(", ")}`).toEqual(
        [],
      );
    });

    /**
     * "Excluded" means "not inherited", which is not the same as "absent":
     * `name`, `status`, `referenceCode`, `quoteNumber`, `projectId` and
     * `sentAt` are all present on the copy with deliberately different
     * values. What must never happen is one of them silently carrying the
     * source's value through.
     */
    it(`${testCase.table}: no excluded column inherits the source's value`, () => {
      const row = sampleRow(testCase.columns);
      const clone = testCase.clone(row) as Record<string, unknown>;
      const inherited = testCase.excluded.filter(
        (name) => name in clone && clone[name] === row[name],
      );
      expect(inherited).toEqual([]);
    });
  }
});

describe("what the copy actually carries", () => {
  it("carries the sheet's custom columns and their formulas — the point of the feature", () => {
    const source = {
      id: 7,
      projectId: 3,
      quoteNumber: "Q-00007",
      customColumns: JSON.stringify([
        { key: "c1", label: "Fixture cost" },
        { key: "c2", label: "Extended", formula: "qty * c1" },
      ]),
      summaryOptions: '{"version":2,"options":{"showLabor":false}}',
      headerFields: '{"version":2,"fields":[]}',
      createdAt: new Date(),
      updatedAt: new Date(),
      sentAt: new Date(),
      status: "sent",
    };
    const clone = cloneQuoteRow(source, { projectId: 9, quoteNumber: "Q-9" });
    expect(clone.customColumns).toBe(source.customColumns);
    expect(clone.summaryOptions).toBe(source.summaryOptions);
    expect(clone.headerFields).toBe(source.headerFields);
  });

  it("carries every job-cost intake field a rebuilt sheet needs", () => {
    const source: Record<string, unknown> = {
      id: 1,
      referenceCode: "IL-1",
      name: "Original",
      customer: "ASA",
      internalLaborRate: "68.00",
      materialSupplyMode: "mix",
      incentivesEnabled: true,
      incentiveAmount: "1200",
      incentiveProgramName: "ComEd",
      equipmentBudget: "800",
      equipmentBudgetNotes: "Lift",
      dumpsterBudget: "300",
      dumpsterBudgetNotes: "20yd",
      sampleBudget: "150",
      sampleBudgetNotes: "Two samples",
      miscCostsBudget: "90",
      miscCostsNotes: "Parking",
      additionalItems: '[{"label":"Permit","amount":250}]',
      intakeSnapshot: '{"rows":[{"description":"2x4 troffer"}]}',
      intakeSnapshotVersion: 3,
      marginTargetPct: "0.2200",
      postalCode: "60630",
      buildingUnit: "Suite 200",
      country: "United States",
      status: "sent",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const clone = cloneProjectRow(source, {
      referenceCode: "IL-1-COPY",
      name: "Original-COPY",
    }) as Record<string, unknown>;

    for (const field of [
      "internalLaborRate",
      "materialSupplyMode",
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
      "additionalItems",
      "intakeSnapshot",
      "intakeSnapshotVersion",
      "marginTargetPct",
      "postalCode",
      "buildingUnit",
      "country",
    ]) {
      expect(clone[field], `${field} must come across`).toEqual(source[field]);
    }
  });

  it("carries a line item's custom sheet values", () => {
    const source = {
      id: 5,
      quoteId: 2,
      description: "2x4 troffer",
      qty: 212,
      customFields: '{"c1":"48.50","c2":"10282.00"}',
      laborMinutesPerFixture: 25,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const clone = cloneLineItemRow(source, 9);
    expect(clone.customFields).toBe(source.customFields);
    expect(clone.laborMinutesPerFixture).toBe(25);
    expect(clone.quoteId).toBe(9);
  });
});

describe("what the copy deliberately resets", () => {
  it("starts a copied project as a draft with a new identity", () => {
    const clone = cloneProjectRow(
      {
        id: 4,
        referenceCode: "IL-4",
        name: "Original",
        status: "sent",
        createdAt: new Date("2020-01-01"),
        updatedAt: new Date("2020-01-02"),
      },
      { referenceCode: "IL-4-COPY", name: "Original-COPY" },
    ) as Record<string, unknown>;

    expect(clone.status).toBe("draft");
    expect(clone.referenceCode).toBe("IL-4-COPY");
    expect(clone.name).toBe("Original-COPY");
    expect("id" in clone).toBe(false);
    expect("createdAt" in clone).toBe(false);
    expect("updatedAt" in clone).toBe(false);
  });

  it("never carries a sent date or a sent status onto the copy", () => {
    const clone = cloneQuoteRow(
      {
        id: 4,
        projectId: 1,
        quoteNumber: "Q-4",
        status: "sent",
        sentAt: new Date("2026-09-04"),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      { projectId: 9, quoteNumber: "Q-9" },
    ) as Record<string, unknown>;

    expect(clone.status).toBe("draft");
    expect(clone.sentAt).toBeNull();
    expect(clone.quoteNumber).toBe("Q-9");
    expect(clone.projectId).toBe(9);
    expect("id" in clone).toBe(false);
  });

  it("re-parents line items and forgets their own identity", () => {
    const clone = cloneLineItemRow(
      {
        id: 11,
        quoteId: 4,
        description: "Strip fixture",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      9,
    ) as Record<string, unknown>;
    expect(clone.quoteId).toBe(9);
    expect("id" in clone).toBe(false);
    expect("createdAt" in clone).toBe(false);
    expect("updatedAt" in clone).toBe(false);
  });
});
