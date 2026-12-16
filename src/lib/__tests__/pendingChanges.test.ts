/**
 * src/lib/__tests__/pendingChanges.test.ts
 *
 * One staged request, several reviewable changes.
 *
 * A chat message like "drop the troffer qty to 40, add a dumpster line,
 * rename the subtotal row and set the incentive to $0.90" is ONE batch of
 * FOUR ops. It used to be one indivisible approval, so an estimator who
 * wanted three of them had to take all four. The model under that split is
 * here: stable ids, the flattening, and which changes cannot be decided on
 * their own.
 *
 * The ids are the part worth guarding. A position is not an identity: discard
 * the second of four and the third becomes the second, so a click queued
 * against "op 3" would land on a change nobody looked at.
 */

import { describe, expect, it } from "vitest";
import {
  describeDependencyBlock,
  flattenPendingChanges,
  newPendingOpId,
  normalizePendingOpIds,
  type PendingChangeBatch,
  type PendingOp,
  pendingChangeDependencies,
} from "@/lib/pendingOps";

const qtyOp = (lineItemId: number, newValue: number): PendingOp => ({
  type: "update_line_field",
  lineItemId,
  lineDescription: `Line ${lineItemId}`,
  field: "qty",
  oldValue: 100,
  newValue,
});

const addOp = (tempId: string): PendingOp => ({
  type: "add_line",
  tempId,
  kind: "equipment",
  description: "Dumpster",
  ledRetrofit: null,
  qty: 1,
  laborCostPer: null,
  laborMinutesPerFixture: null,
  materialCostPer: null,
  recyclingCostPer: null,
  unitPrice: 600,
  wattsBefore: null,
  wattsAfter: null,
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

const batch = (
  id: number,
  ops: PendingOp[],
  opIds?: string[],
): PendingChangeBatch => ({
  id,
  quoteId: 1,
  instruction: "do four things",
  summary: "Four changes.",
  ops,
  opIds: opIds ?? ops.map((_, i) => `op-${id}-${i}`),
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "Dana",
});

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

describe("normalizePendingOpIds", () => {
  it("uses the saved ids when there is one per op and they are distinct", () => {
    expect(normalizePendingOpIds(7, 3, '["a","b","c"]')).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("derives ids for a batch staged before the column existed", () => {
    expect(normalizePendingOpIds(7, 2, null)).toEqual([
      "legacy:7:0",
      "legacy:7:1",
    ]);
  });

  it("derives ids rather than trusting a list that has drifted", () => {
    // Two ops, three ids: something wrote one of them without the other, and
    // pairing them by index would now be pairing the wrong things.
    expect(normalizePendingOpIds(7, 2, '["a","b","c"]')).toEqual([
      "legacy:7:0",
      "legacy:7:1",
    ]);
    // Duplicates are no better: two changes with one name is one change the
    // user cannot address.
    expect(normalizePendingOpIds(7, 2, '["a","a"]')).toEqual([
      "legacy:7:0",
      "legacy:7:1",
    ]);
    expect(normalizePendingOpIds(7, 2, "not json")).toEqual([
      "legacy:7:0",
      "legacy:7:1",
    ]);
  });

  it("gives a fresh id that is not any other fresh id", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newPendingOpId()));
    expect(ids.size).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// Flattening
// ---------------------------------------------------------------------------

describe("flattenPendingChanges", () => {
  it("turns one four-op request into four reviewable changes", () => {
    const changes = flattenPendingChanges([
      batch(1, [qtyOp(10, 40), addOp("new-a"), labelOp, rateOp]),
    ]);
    expect(changes).toHaveLength(4);
    expect(changes.map((c) => c.op.type)).toEqual([
      "update_line_field",
      "add_line",
      "set_summary_label",
      "set_incentive_rate",
    ]);
  });

  it("keeps the request, the summary and the author on every one of them", () => {
    const changes = flattenPendingChanges([batch(1, [qtyOp(10, 40), rateOp])]);
    for (const change of changes) {
      expect(change.instruction).toBe("do four things");
      expect(change.summary).toBe("Four changes.");
      expect(change.createdBy).toBe("Dana");
      expect(change.batchId).toBe(1);
      expect(change.batchSize).toBe(2);
    }
  });

  it("keeps proposal order across batches, oldest first", () => {
    const changes = flattenPendingChanges([
      batch(1, [qtyOp(10, 40)]),
      batch(2, [qtyOp(11, 50)]),
    ]);
    expect(changes.map((c) => c.batchId)).toEqual([1, 2]);
  });

  it("gives each change the id its op was stored under", () => {
    const changes = flattenPendingChanges([
      batch(1, [qtyOp(10, 40), rateOp], ["x", "y"]),
    ]);
    expect(changes.map((c) => c.id)).toEqual(["x", "y"]);
  });

  it("does not pair op 2 with id 1 when a batch arrives mismatched", () => {
    const changes = flattenPendingChanges([
      { ...batch(1, [qtyOp(10, 40), rateOp]), opIds: ["only-one"] },
    ]);
    expect(changes.map((c) => c.id)).toEqual(["legacy:1:0", "legacy:1:1"]);
  });

  it("an id survives its neighbours being resolved", () => {
    const all = batch(1, [qtyOp(10, 40), addOp("new-a"), rateOp]);
    const before = flattenPendingChanges([all]);
    const targetId = before[2].id;

    // The first op is accepted: the row is rewritten with the rest.
    const after = flattenPendingChanges([
      {
        ...all,
        ops: all.ops.slice(1),
        opIds: all.opIds.slice(1),
      },
    ]);
    expect(after.map((c) => c.id)).toContain(targetId);
    expect(after.find((c) => c.id === targetId)?.op).toEqual(rateOp);
  });
});

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

describe("pendingChangeDependencies", () => {
  it("finds nothing between four changes to four different things", () => {
    const changes = flattenPendingChanges([
      batch(1, [qtyOp(10, 40), addOp("new-a"), labelOp, rateOp]),
    ]);
    const deps = pendingChangeDependencies(changes);
    for (const change of changes) {
      expect(deps.get(change.id)?.requires).toEqual([]);
      expect(deps.get(change.id)?.requiredBy).toEqual([]);
    }
  });

  it("ties two changes to the same field together, later onto earlier", () => {
    const changes = flattenPendingChanges([
      batch(1, [qtyOp(10, 40), qtyOp(10, 60)]),
    ]);
    const deps = pendingChangeDependencies(changes);
    expect(deps.get(changes[1].id)?.requires).toEqual([changes[0].id]);
    expect(deps.get(changes[0].id)?.requiredBy).toEqual([changes[1].id]);
  });

  it("treats removing a line as covering every change to that line", () => {
    const remove: PendingOp = {
      type: "remove_line",
      lineItemId: 10,
      lineDescription: "Line 10",
    };
    const changes = flattenPendingChanges([batch(1, [remove, qtyOp(10, 40)])]);
    const deps = pendingChangeDependencies(changes);
    expect(deps.get(changes[1].id)?.requires).toEqual([changes[0].id]);
  });

  it("ties removing a proposal row to the change that adds it", () => {
    const add: PendingOp = {
      type: "add_summary_row",
      tempId: "row-1",
      label: "Sales Tax",
      value: "$1,050.00",
      position: "before_total",
    };
    const remove: PendingOp = {
      type: "remove_summary_row",
      rowId: "row-1",
      label: "Sales Tax",
    };
    const changes = flattenPendingChanges([batch(1, [add, remove])]);
    const deps = pendingChangeDependencies(changes);
    expect(deps.get(changes[1].id)?.requires).toEqual([changes[0].id]);
  });

  it("leaves two changes to two different lines independent", () => {
    const changes = flattenPendingChanges([
      batch(1, [qtyOp(10, 40), qtyOp(11, 40)]),
    ]);
    const deps = pendingChangeDependencies(changes);
    expect(deps.get(changes[1].id)?.requires).toEqual([]);
  });
});

describe("describeDependencyBlock", () => {
  const changes = flattenPendingChanges([
    batch(1, [qtyOp(10, 40), qtyOp(10, 60)]),
  ]);
  const deps = pendingChangeDependencies(changes);
  const byId = new Map(changes.map((c) => [c.id, c]));

  it("says nothing about a change nothing else touches", () => {
    const free = flattenPendingChanges([batch(2, [rateOp])]);
    expect(
      describeDependencyBlock(
        "accept",
        free[0],
        pendingChangeDependencies(free),
        new Map(free.map((c) => [c.id, c])),
      ),
    ).toBeNull();
  });

  it("explains why the later change cannot be accepted alone", () => {
    const msg = describeDependencyBlock("accept", changes[1], deps, byId);
    expect(msg).toContain("still pending");
    expect(msg).toContain("Accept all");
  });

  it("explains why the earlier change cannot be discarded alone", () => {
    const msg = describeDependencyBlock("discard", changes[0], deps, byId);
    expect(msg).toContain("builds on this change");
    expect(msg).toContain("Discard all");
  });

  it("lets the earlier one be accepted and the later one discarded", () => {
    expect(
      describeDependencyBlock("accept", changes[0], deps, byId),
    ).toBeNull();
    expect(
      describeDependencyBlock("discard", changes[1], deps, byId),
    ).toBeNull();
  });
});
