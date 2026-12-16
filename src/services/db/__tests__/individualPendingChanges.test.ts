/**
 * src/services/db/__tests__/individualPendingChanges.test.ts
 *
 * Accepting or discarding ONE staged change, against a real relational store.
 *
 * The defects this guards are all about what happens to the OTHER changes:
 *
 *  - discarding the second of four must leave the first, third and fourth
 *    exactly where they were, under the ids they were reviewed under;
 *  - accepting one must clear only that one out of the staging table — the
 *    blanket `delete where quote_id = ?` that whole-batch approval used would
 *    silently throw away three changes nobody decided;
 *  - clicking twice must not apply anything twice, and must not land on
 *    whatever moved into the clicked one's place;
 *  - a change written on top of another pending change must be refused
 *    rather than quietly dragging its prerequisite along.
 *
 * None of that is observable against a mocked `db.update()` returning a
 * canned value, so `FakeDb` keeps the rows and evaluates the clauses — same
 * harness as the sheet-write concurrency tests, for the same reason.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingOp } from "@/lib/pendingOps";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  /** Ops the capability layer was asked to apply, in order. */
  applied: [] as PendingOp[],
  snapshots: [] as number[],
}));

vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana Reyes",
    email: "d@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  const stubs = await import("./fakeSql");
  return { ...actual, ...stubs };
});

/**
 * The capability registry, reduced to a recorder.
 *
 * What is under test here is WHICH ops reach it and what happens to the
 * staging table afterwards — the ops' own writes have their own tests, and
 * letting them run would drag in the whole sheet projection.
 */
vi.mock("@/services/ai/capabilities", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/ai/capabilities")>();
  return {
    ...actual,
    // `summarizeOp` is kept real: the refusal messages below quote an op in
    // plain English, and a stubbed summary would make them pass for the
    // wrong reason.
    capabilityForOp: (op: PendingOp) => ({
      apply: async () => {
        holder.applied.push(op);
      },
    }),
  };
});
vi.mock("@/services/db/sheetWriteService", () => ({
  applySheetOpsToProject: async () => {},
  ensureSheetIdentity: async () => {},
}));
vi.mock("@/services/db/snapshotService", () => ({
  saveQuoteSnapshot: async ({ data }: { data: number }) => {
    holder.snapshots.push(data);
  },
}));

const { FakeDb } = await import("./fakeDb");
const schema = await import("@/server/db/schema");
const { applyAllProposals, applyPendingChange } = await import(
  "@/services/db/applyProposalService"
);
const { discardPendingChange, getPendingChanges } = await import(
  "@/services/db/pendingChangesService"
);

const QUOTE_ID = 1;
const PROJECT_ID = 1;

const qtyOp = (lineItemId: number, newValue: number): PendingOp => ({
  type: "update_line_field",
  lineItemId,
  lineDescription: `Line ${lineItemId}`,
  field: "qty",
  oldValue: 10,
  newValue,
});

const labelOp: PendingOp = {
  type: "set_summary_label",
  key: "showSubtotal",
  label: "Project total",
  oldLabel: "Subtotal",
};

const rateOp: PendingOp = {
  type: "set_incentive_rate",
  oldRate: 0.8,
  newRate: 0.9,
};

/** The four distinct changes from one request. */
const FOUR: PendingOp[] = [qtyOp(101, 40), qtyOp(102, 22), labelOp, rateOp];

function seed(ops: PendingOp[], opIds: string[] | null) {
  const db = new FakeDb({
    projects: schema.projects,
    quotes: schema.quotes,
    lineItems: schema.lineItems,
    pricingSettings: schema.pricingSettings,
    quotePendingChanges: schema.quotePendingChanges,
    quoteAuditLog: schema.quoteAuditLog,
  });
  db.seed(schema.projects, [
    { id: PROJECT_ID, name: "Wacker Dr", model: "turnkey", fixtureCount: 0 },
  ]);
  db.seed(schema.quotes, [
    {
      id: QUOTE_ID,
      projectId: PROJECT_ID,
      quoteNumber: "Q-00001",
      summaryOptions: null,
    },
  ]);
  db.seed(schema.pricingSettings, [
    {
      id: 1,
      materialMarkupPct: "0.1500",
      depositPct: "0.3000",
      incentivePerWatt: "0.8000",
      energyRatePerKwh: "0.12300",
      annualOperatingHours: 4160,
      madeInIllinoisBonusPct: "0.1000",
    },
  ]);
  db.seed(schema.quotePendingChanges, [
    {
      id: 1,
      quoteId: QUOTE_ID,
      instruction: "do four things",
      summary: "Four changes.",
      ops: JSON.stringify(ops),
      opIds: opIds ? JSON.stringify(opIds) : null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      createdBy: "Dana Reyes",
    },
  ]);
  holder.db = db;
  return db;
}

const staged = () => getPendingChanges({ data: QUOTE_ID });

beforeEach(() => {
  holder.applied = [];
  holder.snapshots = [];
});

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

describe("one request, four reviewable changes", () => {
  it("hands back an id for every op", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    const [batch] = await staged();
    expect(batch.ops).toHaveLength(4);
    expect(batch.opIds).toEqual(["a", "b", "c", "d"]);
  });

  it("gives a batch staged before the column existed derived ids", async () => {
    seed(FOUR, null);
    const [batch] = await staged();
    expect(batch.opIds).toEqual([
      "legacy:1:0",
      "legacy:1:1",
      "legacy:1:2",
      "legacy:1:3",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Discarding one
// ---------------------------------------------------------------------------

describe("discardPendingChange", () => {
  it("removes only the one change and keeps the other three", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    const result = await discardPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "b" },
    });
    expect(result).toEqual({ discarded: true, remaining: 3 });

    const [batch] = await staged();
    expect(batch.opIds).toEqual(["a", "c", "d"]);
    expect(batch.ops).toEqual([FOUR[0], FOUR[2], FOUR[3]]);
  });

  it("leaves the surviving changes under the ids they were reviewed under", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    await discardPendingChange({ data: { quoteId: QUOTE_ID, changeId: "a" } });
    await discardPendingChange({ data: { quoteId: QUOTE_ID, changeId: "c" } });
    const [batch] = await staged();
    expect(batch.opIds).toEqual(["b", "d"]);
    expect(batch.ops).toEqual([FOUR[1], FOUR[3]]);
  });

  it("gives a legacy row real ids the first time it is rewritten", async () => {
    seed(FOUR, null);
    await discardPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "legacy:1:1" },
    });
    const [batch] = await staged();
    expect(batch.opIds).toEqual(["legacy:1:0", "legacy:1:2", "legacy:1:3"]);
    // Still three ops, and still the right three — the index-shaped names
    // survive only as labels, never as positions.
    expect(batch.ops).toEqual([FOUR[0], FOUR[2], FOUR[3]]);
  });

  it("deletes the row once its last change is gone", async () => {
    seed([rateOp], ["only"]);
    await discardPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "only" },
    });
    expect(await staged()).toEqual([]);
  });

  it("is a no-op the second time the same button is clicked", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    await discardPendingChange({ data: { quoteId: QUOTE_ID, changeId: "b" } });
    const second = await discardPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "b" },
    });
    expect(second).toEqual({ discarded: false, remaining: 3 });
    const [batch] = await staged();
    // Crucially, "c" — which moved into b's old position — is untouched.
    expect(batch.opIds).toEqual(["a", "c", "d"]);
  });

  it("refuses to strand a change that was written on top of this one", async () => {
    seed([qtyOp(101, 40), qtyOp(101, 60)], ["first", "second"]);
    await expect(
      discardPendingChange({ data: { quoteId: QUOTE_ID, changeId: "first" } }),
    ).rejects.toThrow(/builds on this change/);
    expect((await staged())[0].opIds).toEqual(["first", "second"]);
  });
});

// ---------------------------------------------------------------------------
// Accepting one
// ---------------------------------------------------------------------------

describe("applyPendingChange", () => {
  it("applies only the selected change", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    const result = await applyPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "c" },
    });
    expect(result.applied).toBe(1);
    expect(holder.applied).toEqual([labelOp]);
  });

  it("leaves the other three staged, under their own ids", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    const result = await applyPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "c" },
    });
    expect(result.remaining).toBe(3);
    const [batch] = await staged();
    expect(batch.opIds).toEqual(["a", "b", "d"]);
    expect(batch.ops).toEqual([FOUR[0], FOUR[1], FOUR[3]]);
  });

  it("still takes a version snapshot for a single approval", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    await applyPendingChange({ data: { quoteId: QUOTE_ID, changeId: "a" } });
    expect(holder.snapshots).toEqual([QUOTE_ID]);
  });

  it("applies nothing the second time the same button is clicked", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    await applyPendingChange({ data: { quoteId: QUOTE_ID, changeId: "a" } });
    holder.applied = [];
    const second = await applyPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "a" },
    });
    expect(second).toEqual({ applied: 0, remaining: 3 });
    expect(holder.applied).toEqual([]);
    expect((await staged())[0].opIds).toEqual(["b", "c", "d"]);
  });

  it("refuses a change that depends on another still-pending one", async () => {
    seed([qtyOp(101, 40), qtyOp(101, 60)], ["first", "second"]);
    await expect(
      applyPendingChange({ data: { quoteId: QUOTE_ID, changeId: "second" } }),
    ).rejects.toThrow(/still pending/);
    // And nothing was applied on the way to refusing.
    expect(holder.applied).toEqual([]);
    expect((await staged())[0].opIds).toEqual(["first", "second"]);
  });

  it("lets the prerequisite itself be accepted alone", async () => {
    seed([qtyOp(101, 40), qtyOp(101, 60)], ["first", "second"]);
    const result = await applyPendingChange({
      data: { quoteId: QUOTE_ID, changeId: "first" },
    });
    expect(result).toEqual({ applied: 1, remaining: 1 });
    expect((await staged())[0].opIds).toEqual(["second"]);
  });
});

// ---------------------------------------------------------------------------
// Accept all still means all
// ---------------------------------------------------------------------------

describe("applyAllProposals", () => {
  it("applies every remaining change, in proposal order", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    const result = await applyAllProposals({ data: { quoteId: QUOTE_ID } });
    expect(result).toEqual({ applied: 4, remaining: 0 });
    expect(holder.applied).toEqual(FOUR);
    expect(await staged()).toEqual([]);
  });

  it("acts on what is left after an individual decision", async () => {
    seed(FOUR, ["a", "b", "c", "d"]);
    await applyPendingChange({ data: { quoteId: QUOTE_ID, changeId: "a" } });
    await discardPendingChange({ data: { quoteId: QUOTE_ID, changeId: "b" } });
    holder.applied = [];

    const result = await applyAllProposals({ data: { quoteId: QUOTE_ID } });
    expect(result).toEqual({ applied: 2, remaining: 0 });
    expect(holder.applied).toEqual([FOUR[2], FOUR[3]]);
    expect(await staged()).toEqual([]);
  });

  it("never refuses a dependency — everything is being approved together", async () => {
    seed([qtyOp(101, 40), qtyOp(101, 60)], ["first", "second"]);
    const result = await applyAllProposals({ data: { quoteId: QUOTE_ID } });
    expect(result.applied).toBe(2);
    expect(holder.applied).toEqual([qtyOp(101, 40), qtyOp(101, 60)]);
  });

  it("does nothing at all when there is nothing staged", async () => {
    seed([], []);
    const result = await applyAllProposals({ data: { quoteId: QUOTE_ID } });
    expect(result.applied).toBe(0);
    expect(holder.snapshots).toEqual([]);
  });
});
