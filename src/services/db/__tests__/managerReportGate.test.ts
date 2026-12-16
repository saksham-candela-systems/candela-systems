/**
 * src/services/db/__tests__/managerReportGate.test.ts
 *
 * `getManagerReport` refuses when the Manager View is switched off — and
 * refuses BEFORE it computes anything.
 *
 * The sidebar hides a link and the route redirects, but both of those run in
 * the browser and neither stops a direct call to this server function. So
 * this is the enforcement point, and "refuses" is only half of what has to
 * be true: computing the report and then withholding it would still read
 * every project, quote, approval, draft and line item in the workspace to
 * build an answer nobody may have.
 *
 * ## Why the fake database counts the tables it was asked for
 *
 * "Refused before any query runs" is a statement about ORDER, which no
 * assertion on the thrown error can see. The fake below records every table
 * reached through `.from(...)`, so the test can say exactly what was read:
 * the settings row that IS the gate, and nothing else.
 */

import { describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  settings: undefined as Record<string, unknown> | undefined,
  tables: [] as unknown[],
}));

vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana Reyes",
    email: "d@example.com",
  }),
}));

vi.mock("@/lib/db", () => ({ getDb: async () => fakeDb }));

const schema = await import("@/server/db/schema");
const { getManagerReport, MANAGER_VIEW_OFF_MESSAGE } = await import(
  "@/services/db/managerReportService"
);

/**
 * The slice of the query builder this handler uses: pick a table, chain some
 * clauses, await the rows. Only `pricing_settings` has anything in it — every
 * other table answers empty, which is enough to prove the gate let the run
 * continue without needing a whole workspace's worth of fixtures.
 */
const fakeDb = {
  select() {
    let table: unknown = null;
    const builder: Record<string, unknown> = {
      from(t: unknown) {
        table = t;
        holder.tables.push(t);
        return builder;
      },
      // biome-ignore lint/suspicious/noThenProperty: drizzle's query builder IS a thenable — awaiting the chain is how the real one returns rows, so a fake standing in for it has to be one too.
      then(resolve: (rows: unknown[]) => void) {
        resolve(
          table === schema.pricingSettings && holder.settings
            ? [holder.settings]
            : [],
        );
      },
    };
    for (const method of [
      "leftJoin",
      "innerJoin",
      "where",
      "orderBy",
      "groupBy",
      "having",
      "limit",
      "offset",
    ]) {
      builder[method] = () => builder;
    }
    return builder;
  },
};

const range = { from: "2026-01-01", to: "2026-03-31" };

function run() {
  return getManagerReport({ data: range });
}

function withSettings(settings: Record<string, unknown> | undefined) {
  holder.settings = settings;
  holder.tables = [];
}

describe("getManagerReport — the workspace switch", () => {
  it("refuses when the Manager View is switched off", async () => {
    withSettings({ managerViewEnabled: false });

    await expect(run()).rejects.toThrow(MANAGER_VIEW_OFF_MESSAGE);
  });

  it("refuses before it runs a single aggregate", async () => {
    withSettings({ managerViewEnabled: false });

    await expect(run()).rejects.toThrow();

    // The settings row is the gate itself. Nothing else was read — not the
    // projects, not the quotes, not the line items.
    expect(holder.tables).toEqual([schema.pricingSettings]);
  });

  it("refuses when there are no settings to read", async () => {
    // Fails closed: an unreadable workspace is not an open one.
    withSettings(undefined);

    await expect(run()).rejects.toThrow(MANAGER_VIEW_OFF_MESSAGE);
    expect(holder.tables).toEqual([schema.pricingSettings]);
  });

  it("builds the report when the Manager View is switched on", async () => {
    withSettings({ managerViewEnabled: true });

    const report = await run();

    expect(report.projectsInRange).toBe(0);
    // It got past the gate and went on to read the workspace.
    expect(holder.tables.length).toBeGreaterThan(1);
    expect(holder.tables).toContain(schema.projects);
  });
});
