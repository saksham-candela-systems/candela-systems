import { describe, it, expect } from "vitest";
import {
  applyPresentationOps,
  describePendingOp,
  isPresentationOp,
  type PendingOp,
} from "@/lib/pendingOps";
import {
  DEFAULT_SUMMARY_OPTIONS,
  MAX_CUSTOM_ROWS,
  type ProposalPresentation,
} from "@/lib/summaryOptions";

const base: ProposalPresentation = {
  options: { ...DEFAULT_SUMMARY_OPTIONS },
  labels: {},
  customRows: [],
};

describe("isPresentationOp", () => {
  it("separates proposal wording from quote pricing", () => {
    expect(
      isPresentationOp({
        type: "set_summary_option",
        key: "showDeposit",
        rowLabel: "Deposit",
        visible: false,
        oldVisible: true,
      }),
    ).toBe(true);
    expect(
      isPresentationOp({
        type: "remove_line",
        lineItemId: 1,
        lineDescription: "T8",
      }),
    ).toBe(false);
  });
});

describe("applyPresentationOps", () => {
  it("hides a row without touching anything else", () => {
    const next = applyPresentationOps(base, [
      {
        type: "set_summary_option",
        key: "showLoadReduction",
        rowLabel: "Load reduction",
        visible: false,
        oldVisible: true,
      },
    ]);
    expect(next.options.showLoadReduction).toBe(false);
    expect(next.options.showLabor).toBe(true);
    expect(base.options.showLoadReduction).toBe(true); // input not mutated
  });

  it("renames a row, and treats the standard wording as no rename", () => {
    const renamed = applyPresentationOps(base, [
      {
        type: "set_summary_label",
        key: "showDeposit",
        label: "Down payment",
        oldLabel: "Deposit",
      },
    ]);
    expect(renamed.labels.showDeposit).toBe("Down payment");

    const reverted = applyPresentationOps(renamed, [
      {
        type: "set_summary_label",
        key: "showDeposit",
        label: "Deposit",
        oldLabel: "Down payment",
      },
    ]);
    expect(reverted.labels.showDeposit).toBeUndefined();
  });

  it("adds and removes a one-off row", () => {
    const added = applyPresentationOps(base, [
      {
        type: "add_summary_row",
        tempId: "row-1",
        label: "Permit fee",
        value: "$450",
        position: "before_total",
      },
    ]);
    expect(added.customRows).toHaveLength(1);

    const removed = applyPresentationOps(added, [
      { type: "remove_summary_row", rowId: "row-1", label: "Permit fee" },
    ]);
    expect(removed.customRows).toHaveLength(0);
  });

  it("ignores line-item ops — those go through applyOpsToItems", () => {
    const next = applyPresentationOps(base, [
      { type: "remove_line", lineItemId: 4, lineDescription: "T8 troffer" },
    ]);
    expect(next).toEqual(base);
  });

  it("lets a later op win, so the preview matches what gets saved", () => {
    const ops: PendingOp[] = [
      {
        type: "set_summary_option",
        key: "showDeposit",
        rowLabel: "Deposit",
        visible: false,
        oldVisible: true,
      },
      {
        type: "set_summary_option",
        key: "showDeposit",
        rowLabel: "Deposit",
        visible: true,
        oldVisible: false,
      },
    ];
    expect(applyPresentationOps(base, ops).options.showDeposit).toBe(true);
  });

  it("won't let a runaway batch pile on unlimited rows", () => {
    const ops: PendingOp[] = Array.from(
      { length: MAX_CUSTOM_ROWS + 4 },
      (_, i) => ({
        type: "add_summary_row" as const,
        tempId: `row-${i}`,
        label: `Row ${i}`,
        value: "x",
        position: "before_total" as const,
      }),
    );
    expect(applyPresentationOps(base, ops).customRows).toHaveLength(
      MAX_CUSTOM_ROWS,
    );
  });
});

describe("describePendingOp", () => {
  it("describes every op in plain English", () => {
    expect(
      describePendingOp({
        type: "set_summary_option",
        key: "showDeposit",
        rowLabel: "Deposit",
        visible: false,
        oldVisible: true,
      }),
    ).toBe('Hide "Deposit" on the proposal');
    expect(
      describePendingOp({
        type: "add_summary_row",
        tempId: "r",
        label: "Permit fee",
        value: "$450",
        position: "before_total",
      }),
    ).toBe('Add "Permit fee: $450" to the proposal');
    expect(
      describePendingOp({
        type: "remove_line",
        lineItemId: 3,
        lineDescription: "Cove light",
      }),
    ).toBe('Remove line "Cove light"');
  });
});
