/**
 * src/services/ai/capabilities/types.ts
 *
 * The contract every Lumen edit capability implements.
 *
 * Why this exists: the op types used to be a `Set` of strings on one line, a
 * hand-written block of schemas in the system prompt, a bespoke branch in the
 * validator, another branch in the applier, and a third description in the
 * review banner — five places, none of which knew about the others. On one
 * call we told Todd that Lumen couldn't remove a line from chat when it had
 * been able to since `remove_line` shipped: the capability list in our heads
 * had drifted from the code. Worse, this workspace's SAVED prompt override
 * still lists only three ops, so the model was being told less than the code
 * supports.
 *
 * One declaration per capability now answers all five questions, and the
 * prompt's capability list is generated from it. What the model is told it can
 * do is, by construction, what is implemented.
 */

import type { z } from "zod";
import type { PendingOp } from "@/lib/pendingOps";
import type { SheetOp } from "@/lib/sheetModel";
import type { ProposalPresentation } from "@/lib/summaryOptions";

/** What a capability changes. Purely descriptive — used for grouping and docs. */
export type CapabilityTarget = "line" | "project" | "settings" | "proposal";

/**
 * Which chat a capability is offered in.
 *
 * There are two now, deliberately not two chats but two SURFACES of one
 * engine, because the customer asked for "the underwriting side" on the New
 * Project form and "the proposal presentation side" on the quote:
 *
 *   "sheet"     the form's chat — pricing, quantities, labour, material,
 *               wattage, energy and incentives, missing line items. It works
 *               on a project that has not been saved yet.
 *   "proposal"  the quote's chat — what the customer reads, plus every
 *               pricing edit, which since P2 lands on the sheet and is
 *               therefore visible in the form.
 *
 * Pricing capabilities are on BOTH: the split is about what each chat is
 * FOR, not a permission boundary. What is genuinely one-sided is the other
 * direction — the proposal's wording has no meaning on the costing sheet,
 * and a workspace-wide setting is not a per-job decision.
 */
export type CapabilitySurface = "sheet" | "proposal";

export const CAPABILITY_SURFACES: readonly CapabilitySurface[] = [
  "sheet",
  "proposal",
] as const;

/** A line item as the validator sees it — enough to resolve and describe a row. */
export type CapabilityLineRef = {
  id: number;
  description: string;
  ledRetrofit: string | null;
  kind?: string;
  qty?: number;
  wattsBefore?: number | null;
  wattsAfter?: number | null;
  /** Item-level sales tax choice on this line (null = project default). */
  taxChoice?: string | null;
  taxRatePct?: string | number | null;
};

/**
 * Everything a capability may consult while validating a model-produced op.
 *
 * Deliberately narrow: a capability can read the quote's current state but
 * cannot reach the database. Validation happens on untrusted input and must
 * stay pure and cheap.
 */
export type CapabilityValidateContext = {
  items: CapabilityLineRef[];
  isLaborOnly: boolean;
  presentation?: ProposalPresentation;
  /** Current workspace + project values, for recording what a change is FROM. */
  current?: {
    incentivePerWatt?: number | null;
    incentivesEnabled?: boolean | null;
    incentiveAmount?: number | null;
    incentiveProgramName?: string | null;
    marginTargetPct?: number | null;
    internalLaborRate?: number | null;
    /** This job's sales tax, as a percentage. Null means none is set. */
    salesTaxPct?: number | null;
    /** "item" when the project uses item-level sales tax. */
    taxMode?: string | null;
  };
  /** Collects the reason an op was dropped, shown to the user verbatim. */
  warn: (message: string) => void;
};

/** What `apply` may do. No capability writes totals — the applier recomputes. */
export type CapabilityApplyContext = {
  /**
   * Drizzle handle from `getDb()`. Typed loosely to keep this module pure.
   *
   * Deliberately hostile to use, and now needed by almost nothing: every
   * capability that touches a line USED to write `line_items` through this,
   * which is how a Lumen change became invisible to the project form and was
   * reverted by its next save. Those four emit sheet operations instead — see
   * `emitSheetOp`. What is left here is the handful of writes that genuinely
   * are not part of the costing sheet.
   */
  db: {
    insert: (table: unknown) => never;
  } & Record<string, unknown>;
  quoteId: number;
  projectId: number;
  /**
   * Describes a change to the costing sheet.
   *
   * Collected across the whole approved batch and applied in ONE call to
   * `applySheetOpsToProject`, so approving fifteen edits is one revision and
   * one audit change-set rather than fifteen of each.
   */
  emitSheetOp: (op: SheetOp) => void;
  /**
   * The sheet row a line item is the projection of.
   *
   * Lumen names lines by their `line_items.id`, which is what the estimator
   * saw in the proposal; sheet operations address rows by `sheet_row_id`.
   * Returns null for a line that has no sheet row, so a capability can refuse
   * rather than silently doing nothing.
   */
  sheetRowIdFor: (lineItemId: number) => string | null;
  /** A fresh, unique row id for a line being added. */
  newRowId: () => string;
  /**
   * The project's internal labour rate, in $/hr.
   *
   * Needed because the quote talks about labour in dollars per fixture while
   * the sheet stores minutes. Zero means nobody has set one, and the
   * conversion refuses rather than guessing.
   */
  laborRate: number;
  /** One audit row per applied op — the same shape the applier writes today. */
  audit: (row: {
    opType: string;
    targetId: number | null;
    field: string | null;
    oldValue: string | null;
    newValue: string | null;
    description: string;
  }) => void;
  /**
   * Presentation ops are folded together and written once, so they hand
   * themselves to the applier rather than writing per-op.
   */
  stagePresentationOp: (op: PendingOp) => void;
  /** Next sort order for an inserted line, so added rows keep their order. */
  nextSortOrder: () => number;
};

export type Capability<T extends PendingOp = PendingOp> = {
  /**
   * The id the model uses, and the key the validator dispatches on.
   *
   * Usually the same as the staged op's `type`. `bulk_update_lines` is the
   * exception on purpose: it is a REQUEST that expands into per-line ops, so
   * what gets staged (and previewed, and audited) is several ordinary line
   * edits rather than one opaque bulk record. `stages` documents that.
   */
  id: string;
  /** Op types this capability can put into a batch. */
  stages: readonly PendingOp["type"][];
  target: CapabilityTarget;
  /**
   * The chats this capability is offered in.
   *
   * `validateRawOp` refuses an op whose capability is not on the current
   * surface exactly as it refuses an unknown id — with a warning naming
   * where it CAN be done, because silently dropping it is how somebody
   * concludes the assistant "couldn't do it" with no idea why.
   */
  surfaces: readonly CapabilitySurface[];
  /**
   * The shape of the VALIDATED op — what goes into a pending batch.
   *
   * Parsing model output is `repair`'s job (ids get resolved, aliases mapped,
   * numbers coerced); this schema is the gate that output has to pass before
   * it can be staged, so a malformed op can never reach a quote.
   */
  schema: z.ZodType<T>;
  /**
   * Fields this capability may touch. Anything outside it is rejected exactly
   * as an unknown op id is — the whitelist is the security boundary, not a
   * suggestion.
   */
  fieldWhitelist: readonly string[];
  /**
   * Turns one raw, untrusted object from the model into zero or more staged
   * ops. Zero means "dropped" — it must call `ctx.warn` to say why.
   *
   * Returning MANY is what lets a bulk request expand into per-line ops, so
   * the estimator previews every row that will change.
   */
  repair: (raw: Record<string, unknown>, ctx: CapabilityValidateContext) => T[];
  /** One line of plain English, used by the chat, the banner and the log. */
  summarize: (op: T) => string;
  /** Performs the change. Called only after the estimator approves. */
  apply: (op: T, ctx: CapabilityApplyContext) => Promise<void>;
  /**
   * What the model is told about this capability, verbatim, in the system
   * prompt. Includes the JSON shape and when to use it.
   */
  promptDoc: string;
};
