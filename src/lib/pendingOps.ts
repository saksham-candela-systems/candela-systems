/**
 * src/lib/pendingOps.ts
 *
 * Shared types and helpers for the AI-proposed / staged-changes system.
 * Pure — no React, no DB imports. Safe on both client and server.
 */

import {
  dependenciesByTarget,
  describeBlockedAction,
} from "@/lib/changeDependencies";
import type { LineItem } from "@/server/db/schema";
import { summarizeOp } from "@/services/ai/capabilities";
import {
  DEFAULT_SUMMARY_LABELS,
  MAX_CUSTOM_ROWS,
  type ProposalPresentation,
  type SummaryCustomRow,
  type SummaryLabelKey,
  type SummaryOptionKey,
} from "@/lib/summaryOptions";

// ─────────────────────────────────────────────────────────────────────────────
// Op types — the structured edit operations Lumen can propose
// ─────────────────────────────────────────────────────────────────────────────

export type PendingOp =
  | {
      type: "update_line_field";
      lineItemId: number;
      /** Human-readable row label (for display + audit) */
      lineDescription: string;
      field:
        | "qty"
        | "laborCostPer"
        | "materialCostPer"
        | "recyclingCostPer"
        | "unitPrice";
      oldValue: number;
      newValue: number;
    }
  | {
      type: "add_line";
      /** Client-side stable id, e.g. "new-abc123" */
      tempId: string;
      kind: "fixture" | "equipment";
      description: string;
      ledRetrofit: string | null;
      qty: number;
      laborCostPer: number | null;
      /**
       * Install time per fixture, when that is how it was given.
       *
       * The sheet stores minutes and the quote shows dollars, so an addition
       * used to be expressed only as `laborCostPer` and converted back at the
       * project's labour rate. That conversion is lossy in the direction it
       * was being used: "20 minutes" becomes $33.33 becomes 19.998 minutes,
       * which is then what the estimator reads in the grid. When the request
       * names minutes, they are carried as minutes and nothing is converted.
       */
      laborMinutesPerFixture: number | null;
      materialCostPer: number | null;
      recyclingCostPer: number | null;
      unitPrice: number | null;
      wattsBefore: number | null;
      wattsAfter: number | null;
    }
  | {
      type: "remove_line";
      lineItemId: number;
      lineDescription: string;
    }
  /**
   * A non-pricing field on one line — the wattages and the install minutes.
   *
   * Separate from `update_line_field` so each field has exactly ONE owning op
   * (that one owns the pricing fields), which is what keeps the capability
   * registry's whitelists unambiguous. This is also what a bulk request
   * expands into, one op per matched row.
   */
  | {
      type: "set_line_field";
      lineItemId: number;
      lineDescription: string;
      field: "wattsBefore" | "wattsAfter" | "laborMinutesPerFixture";
      oldValue: number | null;
      newValue: number;
      /** Set when this op came from a bulk request, for the summary only. */
      fromBulk?: boolean;
    }
  /**
   * Item-level sales tax on one fixture line: inherit the project default,
   * a custom rate (percentage; 0 is an explicit 0%), or no tax. Only valid on
   * a project in item-level tax mode. Labels are for the banner and audit.
   */
  | {
      type: "set_line_tax";
      lineItemId: number;
      lineDescription: string;
      taxChoice: "default" | "custom" | "none";
      /** Required when taxChoice is "custom"; null otherwise. */
      taxRatePct: number | null;
      oldLabel: string;
      fromBulk?: boolean;
    }
  /**
   * A field on the PROJECT rather than a line — the incentive switch, the
   * incentive amount and programme, the margin target, the internal labor
   * rate. Whitelisted in the capability module; nothing else is reachable.
   */
  | {
      type: "set_project_field";
      field:
        | "incentivesEnabled"
        | "incentiveAmount"
        | "incentiveProgramName"
        | "marginTargetPct"
        | "internalLaborRate"
        /**
         * This project's own energy and incentive rates. Null clears the
         * override and hands the project back to the workspace default.
         */
        | "energyRatePerKwh"
        | "annualOperatingHours"
        | "incentivePerWatt"
        /**
         * This job's optional sales tax, as a PERCENTAGE (10.5 = 10.5%).
         * Null clears it, which is the same as no sales tax at all.
         */
        | "salesTaxPct";
      /** What the field is called in plain English, for the banner and log. */
      label: string;
      oldValue: string | number | boolean | null;
      newValue: string | number | boolean | null;
    }
  /**
   * The $/watt-reduced incentive rate, which lives in `pricing_settings` and
   * is therefore WORKSPACE-WIDE. Its own op type rather than a project field
   * precisely so it can say so everywhere it is described.
   */
  | {
      type: "set_incentive_rate";
      oldRate: number | null;
      newRate: number;
    }
  // ── Proposal presentation ────────────────────────────────────────────────
  // These change how the one-page client-facing summary READS. They never
  // touch a line item, a cost or the total — "don't show load reduction on
  // this proposal" must not quietly reprice the job.
  | {
      type: "set_summary_option";
      key: SummaryOptionKey;
      /** Human-readable row name, for the review banner and the audit log. */
      rowLabel: string;
      visible: boolean;
      oldVisible: boolean;
    }
  | {
      type: "set_summary_label";
      key: SummaryLabelKey;
      label: string;
      oldLabel: string;
    }
  | {
      type: "add_summary_row";
      tempId: string;
      label: string;
      value: string;
      position: "before_total" | "after_total";
    }
  | {
      type: "remove_summary_row";
      rowId: string;
      label: string;
    };

/** True for the ops that change the proposal's wording/visibility, not its numbers. */
export function isPresentationOp(op: PendingOp): boolean {
  return (
    op.type === "set_summary_option" ||
    op.type === "set_summary_label" ||
    op.type === "add_summary_row" ||
    op.type === "remove_summary_row"
  );
}

/**
 * One staged change, in plain English.
 *
 * Delegates to the capability that owns the op (`@/services/ai/capabilities`),
 * so the chat bubble, the review banner and the audit log describe a change
 * with the same words — and a new capability needs no case added here. This
 * used to be a switch, which is one more list that could drift from the code.
 */
export function describePendingOp(op: PendingOp): string {
  return summarizeOp(op);
}

/**
 * Folds presentation ops onto a proposal's current settings.
 *
 * Pure and order-dependent: later ops win, exactly as they will when applied
 * for real, so the review banner's preview matches the saved result.
 */
export function applyPresentationOps(
  presentation: ProposalPresentation,
  ops: PendingOp[],
): ProposalPresentation {
  const next: ProposalPresentation = {
    options: { ...presentation.options },
    labels: { ...presentation.labels },
    customRows: presentation.customRows.map((r) => ({ ...r })),
  };

  for (const op of ops) {
    if (op.type === "set_summary_option") {
      next.options[op.key] = op.visible;
    } else if (op.type === "set_summary_label") {
      const trimmed = op.label.trim();
      if (!trimmed || trimmed === DEFAULT_SUMMARY_LABELS[op.key])
        delete next.labels[op.key];
      else next.labels[op.key] = trimmed;
    } else if (op.type === "add_summary_row") {
      if (next.customRows.length >= MAX_CUSTOM_ROWS) continue;
      const row: SummaryCustomRow = {
        id: op.tempId,
        label: op.label,
        value: op.value,
        position: op.position,
      };
      next.customRows.push(row);
    } else if (op.type === "remove_summary_row") {
      next.customRows = next.customRows.filter((r) => r.id !== op.rowId);
    }
  }

  return next;
}

// ─────────────────────────────────────────────────────────────────────────────
// A batch = one chat instruction → one or more ops
// ─────────────────────────────────────────────────────────────────────────────

export type PendingChangeBatch = {
  id: number;
  quoteId: number;
  instruction: string;
  summary: string;
  ops: PendingOp[];
  /**
   * One stable id per entry in `ops`, same order, same length.
   *
   * Guaranteed by `normalizePendingOpIds`, which is the only thing that
   * builds this — never index into `ops` and `opIds` from two different
   * places without it.
   */
  opIds: string[];
  createdAt: string;
  createdBy: string | null;
};

// ─────────────────────────────────────────────────────────────────────────────
// One change = one op, reviewed on its own
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single staged operation, with everything needed to review it alone.
 *
 * A request like "drop the qty on the 2x4 troffers, add a dumpster line,
 * rename the subtotal row and set the incentive to $0.90" is ONE batch of
 * FOUR ops, and an estimator wanting three of them had to take all four or
 * none. The batch is still what Lumen was asked and still carries the shared
 * context (`instruction`, `summary`, `createdBy`); the unit of APPROVAL is
 * this.
 */
export type PendingChange = {
  /** Stable within the quote. See `quote_pending_changes.op_ids`. */
  id: string;
  /** The row this op is stored in. */
  batchId: number;
  /** The estimator's original words, shared by every change in the batch. */
  instruction: string;
  /** Lumen's summary of the whole request, shared by the batch. */
  summary: string;
  createdAt: string;
  createdBy: string | null;
  op: PendingOp;
  /** How many ops the batch this came from holds, for "1 of 4" context. */
  batchSize: number;
};

/**
 * The ids for one stored row's ops — the saved ones when they are usable, a
 * derived set when they are not.
 *
 * Rows staged before `op_ids` existed have none, and a row whose saved list
 * has drifted out of step with its ops (hand-edited, half-written) is no
 * better than having none. Both fall back to `legacy:<rowId>:<index>`, which
 * is stable for as long as the row is not rewritten — and the first write
 * that touches such a row replaces them with real ids, so the derived form is
 * never what a second action resolves against.
 */
export function normalizePendingOpIds(
  rowId: number,
  opCount: number,
  raw: string | null | undefined,
): string[] {
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.length === opCount &&
        parsed.every((v) => typeof v === "string" && v.length > 0) &&
        new Set(parsed).size === parsed.length
      ) {
        return parsed as string[];
      }
    } catch {
      /* fall through to the derived ids */
    }
  }
  return Array.from({ length: opCount }, (_, i) => `legacy:${rowId}:${i}`);
}

/** A fresh id for a newly staged op. */
export function newPendingOpId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Every staged op as its own reviewable change, oldest batch first and in op
 * order within a batch.
 *
 * Order is meaningful: it is the order they were proposed in and the order
 * they are applied in, which is what makes "this one needs that one first"
 * answerable at all.
 */
export function flattenPendingChanges(
  batches: PendingChangeBatch[],
): PendingChange[] {
  const changes: PendingChange[] = [];
  for (const batch of batches) {
    // Belt and braces: the service normalises before it hands a batch over,
    // but a batch assembled anywhere else must not be able to pair op 2 with
    // id 1.
    const ids =
      batch.opIds?.length === batch.ops.length
        ? batch.opIds
        : normalizePendingOpIds(batch.id, batch.ops.length, null);
    batch.ops.forEach((op, i) => {
      changes.push({
        id: ids[i],
        batchId: batch.id,
        instruction: batch.instruction,
        summary: batch.summary,
        createdAt: batch.createdAt,
        createdBy: batch.createdBy,
        op,
        batchSize: batch.ops.length,
      });
    });
  }
  return changes;
}

// ─────────────────────────────────────────────────────────────────────────────
// Which changes depend on which
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What an op writes to, as a comparable key.
 *
 * Two ops with a key in common are two answers to the same question, and the
 * later one was written knowing the earlier one was there — so applying the
 * later alone would record a before-value that never existed, and discarding
 * the earlier alone would leave the later resting on nothing.
 *
 * A removal is keyed by the LINE, not a field on it, and
 * `targetsConflict` treats `line:7` as covering `line:7:qty` — "delete this
 * row" and "change this row's quantity" are plainly about the same thing even
 * though their keys are not equal.
 */
function opTargetKey(op: PendingOp): string {
  switch (op.type) {
    case "update_line_field":
    case "set_line_field":
      return `line:${op.lineItemId}:${op.field}`;
    case "set_line_tax":
      return `line:${op.lineItemId}:tax`;
    case "remove_line":
      return `line:${op.lineItemId}`;
    case "add_line":
      return `newline:${op.tempId}`;
    case "set_project_field":
      return `project:${op.field}`;
    case "set_incentive_rate":
      return "workspace:incentivePerWatt";
    case "set_summary_option":
      return `summary:option:${op.key}`;
    case "set_summary_label":
      return `summary:label:${op.key}`;
    case "add_summary_row":
      return `summary:row:${op.tempId}`;
    case "remove_summary_row":
      return `summary:row:${op.rowId}`;
  }
}

export type PendingChangeDependency = {
  /** Ids of earlier pending changes that must be applied before this one. */
  requires: string[];
  /** Ids of later pending changes that rely on this one still being here. */
  requiredBy: string[];
};

/**
 * The ordering constraints between the changes currently pending.
 *
 * Pure, and the SAME function the server runs before it applies anything —
 * the UI disables an action for exactly the reason the server would refuse
 * it, rather than guessing and letting the two drift apart.
 */
export function pendingChangeDependencies(
  changes: PendingChange[],
): Map<string, PendingChangeDependency> {
  const links = dependenciesByTarget(changes.map((c) => opTargetKey(c.op)));
  const result = new Map<string, PendingChangeDependency>();
  changes.forEach((change, i) => {
    result.set(change.id, {
      requires: links[i].requires.map((j) => changes[j].id),
      requiredBy: links[i].requiredBy.map((j) => changes[j].id),
    });
  });
  return result;
}

/**
 * Why an individual action is unavailable, in words the estimator can act on,
 * or null when it is available.
 *
 * Built here rather than in the banner so the refusal the server sends and
 * the tooltip the button shows are one sentence, not two that drift.
 */
export function describeDependencyBlock(
  action: "accept" | "discard",
  change: PendingChange,
  dependencies: Map<string, PendingChangeDependency>,
  byId: Map<string, PendingChange>,
): string | null {
  const dep = dependencies.get(change.id);
  if (!dep) return null;
  const blocking = (action === "accept" ? dep.requires : dep.requiredBy)
    .map((id) => byId.get(id))
    .filter((c): c is PendingChange => !!c);
  return describeBlockedAction(
    action,
    blocking.map((c) => describePendingOp(c.op)),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// VirtualLineItem — a line item that may not be persisted yet
// ─────────────────────────────────────────────────────────────────────────────

export type VirtualLineItem = LineItem & {
  /** Set for pending-add rows (negative fake id) */
  _tempId?: string;
  /** Diff status for UI rendering */
  _pendingStatus?: "added" | "removed" | "modified";
};

// ─────────────────────────────────────────────────────────────────────────────
// PendingCtx — passed to section components to drive diff rendering
// ─────────────────────────────────────────────────────────────────────────────

export type PendingCtx = {
  /** "lineItemId.fieldName" → { old, new } numeric pair */
  updatedFields: Map<string, { old: number; new: number }>;
  addedTempIds: Set<string>;
  removedIds: Set<number>;
  hasPending: boolean;
};

// ─────────────────────────────────────────────────────────────────────────────
// applyOpsToItems
// Returns:
//   items — full list including "removed" items (for rendering the diff);
//           items for computation should exclude those with _pendingStatus="removed"
//   ctx   — the PendingCtx passed to UI components
// ─────────────────────────────────────────────────────────────────────────────

export function applyOpsToItems(
  savedItems: LineItem[],
  batches: PendingChangeBatch[],
): { items: VirtualLineItem[]; ctx: PendingCtx } {
  const allOps = batches.flatMap((b) => b.ops);

  const items: VirtualLineItem[] = savedItems.map((i) => ({ ...i }));
  const updatedFields = new Map<string, { old: number; new: number }>();
  const addedTempIds = new Set<string>();
  const removedIds = new Set<number>();

  for (const op of allOps) {
    if (op.type === "remove_line") {
      const idx = items.findIndex((i) => i.id === op.lineItemId);
      if (idx >= 0) {
        items[idx] = { ...items[idx], _pendingStatus: "removed" };
        removedIds.add(op.lineItemId);
      }
    } else if (op.type === "add_line") {
      // Stable negative id derived from tempId so it doesn't change across renders
      const fakeId = -(
        [...op.tempId].reduce(
          (a, c) => (a * 31 + c.charCodeAt(0)) & 0x7fffffff,
          0,
        ) || 1
      );
      const quoteId = savedItems[0]?.quoteId ?? 0;
      const now = new Date();
      const newItem: VirtualLineItem = {
        id: fakeId,
        _tempId: op.tempId,
        quoteId,
        kind: op.kind,
        sortOrder: items.length + 1,
        description: op.description,
        qty: op.qty,
        unit: null,
        ledRetrofit: op.ledRetrofit,
        laborCostPer: op.laborCostPer != null ? String(op.laborCostPer) : null,
        /**
         * Carried through as minutes when that is how the addition was
         * expressed — dropping it here made the preview fall back to the
         * dollar figure and lose the estimator's stated install time.
         */
        laborMinutesPerFixture:
          op.laborMinutesPerFixture != null
            ? String(op.laborMinutesPerFixture)
            : null,
        materialCostPer:
          op.materialCostPer != null ? String(op.materialCostPer) : null,
        recyclingCostPer:
          op.recyclingCostPer != null ? String(op.recyclingCostPer) : null,
        miscCostPer: null,
        materialMarkupPct: null,
        incentivePerFixture: null,
        unitPriceOverride: null,
        taxChoice: null,
        taxRatePct: null,
        wattsBefore: op.wattsBefore,
        wattsAfter: op.wattsAfter,
        unitPrice: op.unitPrice != null ? String(op.unitPrice) : null,
        equipmentBreakdown: null,
        customFields: "{}",
        notes: null,
        csi: null,
        dwg: null,
        details: null,
        calcText: null,
        unitHours: null,
        rateSource: null,
        rateStatus: null,
        tab: null,
        sectionPath: null,
        // A proposed row has no sheet row yet — it only gets one when the
        // batch is approved and the op becomes an `add_row` on the sheet. The
        // preview is a view, so null is the honest value here.
        sheetRowId: null,
        createdAt: now,
        updatedAt: now,
        _pendingStatus: "added",
      };
      items.push(newItem);
      addedTempIds.add(op.tempId);
    } else if (op.type === "set_line_field") {
      /**
       * Wattages and install minutes on a pending row. Recorded in
       * `updatedFields` like any other change so the sheet can show the diff,
       * and marked "modified" so the row is visibly part of the proposal.
       */
      const idx = items.findIndex((i) => i.id === op.lineItemId);
      if (idx >= 0) {
        const key = `${op.lineItemId}.${op.field}`;
        const previous = updatedFields.get(key);
        updatedFields.set(key, {
          old: previous?.old ?? op.oldValue ?? 0,
          new: op.newValue,
        });
        const item = items[idx];
        items[idx] = {
          ...item,
          [op.field]: op.newValue,
          _pendingStatus:
            item._pendingStatus === "added" ? "added" : "modified",
        } as VirtualLineItem;
      }
    } else if (op.type === "set_line_tax") {
      // Preview the new choice on the virtual line so totals reflect it.
      const idx = items.findIndex((i) => i.id === op.lineItemId);
      if (idx >= 0) {
        const item = items[idx];
        items[idx] = {
          ...item,
          taxChoice: op.taxChoice === "default" ? null : op.taxChoice,
          taxRatePct:
            op.taxChoice === "custom" && op.taxRatePct != null
              ? String(op.taxRatePct)
              : null,
          _pendingStatus:
            item._pendingStatus === "added" ? "added" : "modified",
        } as VirtualLineItem;
      }
    } else if (op.type === "update_line_field") {
      const idx = items.findIndex((i) => i.id === op.lineItemId);
      if (idx >= 0) {
        const key = `${op.lineItemId}.${op.field}`;
        // Keep the original old value; let subsequent ops update only newValue
        if (!updatedFields.has(key)) {
          updatedFields.set(key, { old: op.oldValue, new: op.newValue });
        } else {
          updatedFields.set(key, {
            old: updatedFields.get(key)!.old,
            new: op.newValue,
          });
        }
        const item = items[idx];
        const updated: VirtualLineItem = {
          ...item,
          _pendingStatus:
            item._pendingStatus === "added" ? "added" : "modified",
        };
        if (op.field === "qty") {
          updated.qty = op.newValue;
        } else {
          (updated as Record<string, unknown>)[op.field] = String(op.newValue);
        }
        items[idx] = updated;
      }
    }
  }

  return {
    items,
    ctx: {
      updatedFields,
      addedTempIds,
      removedIds,
      hasPending: allOps.length > 0,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// itemsForCompute — excludes pending-removed rows so computeQuote is correct
// ─────────────────────────────────────────────────────────────────────────────

export function itemsForCompute(items: VirtualLineItem[]): VirtualLineItem[] {
  return items.filter((i) => i._pendingStatus !== "removed");
}
