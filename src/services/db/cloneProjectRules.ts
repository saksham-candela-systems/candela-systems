/**
 * src/services/db/cloneProjectRules.ts
 *
 * What a copied project keeps, and the short list of things it must not.
 *
 * Copying EVERYTHING is the correct default, and this file is deliberately
 * written the other way up from the code it replaces. The old
 * `duplicateQuote` named the fields to copy, one at a time — so every column
 * added afterwards was silently left behind, including `customColumns`, the
 * sheet's columns and their formulas, which is the whole reason the customer
 * asked to copy a project at all ("at least it would have the columns and the
 * formulas behind it"). A copy that quietly loses data is worse than no copy.
 *
 * So: spread the source row, then override an explicit exclusion list. The
 * interesting information is what must NOT come across, and each exclusion
 * says why. `cloneProject.test.ts` reads the Drizzle definitions and fails if
 * any column is neither cloned nor listed here, so the next column added is
 * classified deliberately instead of disappearing.
 *
 * NOT cloned at all, by design — a copy is a fresh draft, not a history:
 *   - approvals            a new draft has not been reviewed
 *   - quote_audit_log      the original's edit history belongs to the original
 *   - files                uploaded audits/ESCO documents are that job's paperwork
 *   - lumen_messages       chat history is a conversation, not project data
 *   - quote_pending_changes  un-applied AI suggestions are mid-decision
 *   - quote_snapshots      version history starts fresh
 *
 * Pure functions with no imports beyond types: the guard test has to be able
 * to run them without a database.
 *
 * Note the two lists per table. The IMPLEMENTATION spreads, so behaviour is
 * always "copy everything new"; the `CLONE_COPIED_*` lists exist purely so the
 * guard test can insist that a newly added column was looked at by a person.
 * Without them a new column would be copied silently — which is usually right,
 * but `sent_at` and `status` prove it is sometimes exactly wrong, and that
 * decision should not be made by whoever happens to add a column.
 */

import type { NewLineItem, NewProject, NewQuote } from "@/server/db/schema";

/**
 * Columns a copied PROJECT does not inherit.
 *
 * Every entry is here because copying it would be wrong, not because copying
 * it was forgotten.
 */
export const CLONE_EXCLUDED_PROJECT_FIELDS = [
  /** Identity — the database assigns it. */
  "id",
  /** The copy was created now, not when the original was. */
  "createdAt",
  /** Same. */
  "updatedAt",
  /** Regenerated with a free `-COPY` suffix; two projects cannot share a code. */
  "referenceCode",
  /** Suffixed, so the copy is distinguishable in a list of projects. */
  "name",
  /** A copy is always a fresh draft, however far the original got. */
  "status",
  /**
   * The copy's sheet has been written once — by the copy itself. Inheriting
   * the original's count would make the intake form's version guard compare
   * against a number that never described this project, so a first save
   * could be refused as "stale" against edits made to a different project.
   */
  "sheetRevision",
  /** Same, and it must equal `sheetRevision` or the copy re-projects on open. */
  "projectedRevision",
  /** Names the original's last sheet write (history guard); not the copy's. */
  "lastWriteId",
  /**
   * Whether the ORIGINAL's sheet had to be rebuilt to match its quote. The
   * copy is being created from a sheet that is already correct, so it has
   * nothing to announce and must not show the one-time banner.
   */
  "sheetReconciledAt",
] as const;

/** Columns a copied QUOTE does not inherit. */
export const CLONE_EXCLUDED_QUOTE_FIELDS = [
  /** Identity — the database assigns it. */
  "id",
  /** Points at the new project, not the one it was copied from. */
  "projectId",
  /** Regenerated alongside the project's reference code. */
  "quoteNumber",
  /** The copy was created now. */
  "createdAt",
  /** Same. */
  "updatedAt",
  /** Nobody has sent the copy to anybody yet. */
  "sentAt",
  /** A copy is a fresh draft even if the original was sent or flagged. */
  "status",
  /**
   * What the customer did about the ORIGINAL quote.
   *
   * All three reset. A copy has not been sent, so it cannot have been won,
   * lost or gone quiet — and inheriting an outcome would be the worst kind
   * of wrong: it would count the same win twice in the Manager View's win
   * rate and won value, every time somebody started the next job from the
   * last one. Which, for a job you won, is exactly when they would.
   */
  "outcome",
  "outcomeReason",
  "decidedAt",
] as const;

/**
 * Columns a copied LINE ITEM does not inherit.
 *
 * Everything else carries over, `customFields` included — that is where the
 * values behind the custom sheet columns live, so dropping it would copy the
 * columns and lose their contents.
 */
export const CLONE_EXCLUDED_LINE_ITEM_FIELDS = [
  /** Identity — the database assigns it. */
  "id",
  /** Re-parented to the copy's quote. */
  "quoteId",
  /** The copy was created now. */
  "createdAt",
  /** Same. */
  "updatedAt",
] as const;

/**
 * Columns a copied PROJECT inherits as-is.
 *
 * Adding a column to `projects` makes `cloneProject.test.ts` fail until its
 * name appears here or in the exclusion list above. That failure is the
 * feature: it is a thirty-second decision, taken once, instead of a field
 * that quietly stops being copied.
 */
export const CLONE_COPIED_PROJECT_FIELDS = [
  /** The estimate's markup lines and labour rate travel with the copy. */
  "estimateMarkups",
  "customer",
  "contactPerson",
  "contactEmail",
  "address",
  "buildingUnit",
  "city",
  "state",
  "postalCode",
  "country",
  "buildingType",
  "utilityCompany",
  "scope",
  "model",
  "fixtureCount",
  "notes",
  "marginTargetPct",
  "createdBy",
  // The job-cost intake block — this is the structure the customer wants to
  // inherit, and every one of these was missing from the old allow-list.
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
  /**
   * This project's own energy and incentive rates.
   *
   * Copied, because a copy is "the next one like this" and the rates belong
   * to the kind of job: the same customer's second warehouse is on the same
   * tariff, running the same hours, under the same incentive programme.
   * Dropping them would silently re-price the copy at the workspace defaults
   * and the estimator would have no reason to look.
   *
   * Null on both sides means "use the workspace default", so a copy of a
   * project with no overrides still has none.
   */
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  /**
   * Sales tax, for the same reason and more plainly: the copy is "the next
   * one like this", and the next one like this is in the same jurisdiction.
   * Null on both sides means no tax, so a copy of an untaxed project is
   * still untaxed.
   */
  "salesTaxPct",
  /** Item-level vs legacy tax calculation — a copy is priced the same way. */
  "taxMode",
  // Without the snapshot the copy's New Project form could not reopen on the
  // same sheet, which is most of what "start the next one from this" means.
  "intakeSnapshot",
  "intakeSnapshotVersion",
] as const;

/** Columns a copied QUOTE inherits as-is. */
export const CLONE_COPIED_QUOTE_FIELDS = [
  "estimatorName",
  "estimatorEmail",
  "validUntil",
  "materialTotal",
  "laborTotal",
  "recyclingTotal",
  "equipmentTotal",
  "grandTotal",
  "notes",
  "scopeText",
  "termsText",
  /**
   * The sheet's own columns and the formulas behind them. THE reason this
   * feature exists, and the field the old allow-list forgot.
   */
  "customColumns",
  /** How the one-page summary reads — part of how this quote is presented. */
  "summaryOptions",
  /** A header customised for this quote travels with a copy of that quote. */
  "headerFields",
] as const;

/** Columns a copied LINE ITEM inherits as-is. */
export const CLONE_COPIED_LINE_ITEM_FIELDS = [
  "kind",
  "sortOrder",
  "description",
  "qty",
  /** A measured row's unit travels with its quantity. */
  "unit",
  "ledRetrofit",
  "laborCostPer",
  "materialCostPer",
  "recyclingCostPer",
  "wattsBefore",
  "wattsAfter",
  "unitPrice",
  "equipmentBreakdown",
  "laborMinutesPerFixture",
  "miscCostPer",
  "materialMarkupPct",
  "incentivePerFixture",
  /**
   * A price the intake sheet's own formula produced. It has to travel with
   * the line, or a copied quote would silently re-price itself with the
   * standard calculation instead of what the form showed.
   */
  "unitPriceOverride",
  /** Item-level sales tax choice and custom rate — each row keeps its treatment. */
  "taxChoice",
  "taxRatePct",
  /** The values behind the custom sheet columns — copy the columns, keep the numbers. */
  "customFields",
  "notes",
  /**
   * Which sheet row this line projects from.
   *
   * Copied, and it has to be: the intake snapshot is copied too, so the
   * copy's rows carry the same ids. Dropping this would leave every line
   * unmatched, and the first projection would delete and reinsert the lot —
   * the renumbering that `sheet_row_id` exists to prevent.
   */
  "sheetRowId",
  /** Estimate-layout fields: placement, drawing reference and rate provenance. */
  "csi",
  "dwg",
  "details",
  "calcText",
  "unitHours",
  "rateSource",
  "rateStatus",
  "tab",
  "sectionPath",
] as const;

/**
 * The copy's project row.
 *
 * `rest` is everything the source had minus the excluded columns, so a column
 * added to `projects` tomorrow is copied without anybody editing this file —
 * which is the behaviour the old allow-list got wrong.
 */
export function cloneProjectRow(
  source: Record<string, unknown>,
  overrides: { referenceCode: string; name: string },
): NewProject {
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    referenceCode: _referenceCode,
    name: _name,
    status: _status,
    sheetRevision: _sheetRevision,
    projectedRevision: _projectedRevision,
    lastWriteId: _lastWriteId,
    sheetReconciledAt: _sheetReconciledAt,
    ...rest
  } = source;

  return {
    ...rest,
    referenceCode: overrides.referenceCode,
    name: overrides.name,
    status: "draft",
    /**
     * The copy's sheet counts from zero, and the two counters MUST match: the
     * snapshot and the line items are both copied from a consistent original,
     * so the copy is born consistent and `ensureSheetIdentity` has nothing to
     * repair. Leaving them unequal would make the copy re-project — and
     * renumber every line item — the first time anybody opened it.
     */
    sheetRevision: 0,
    projectedRevision: 0,
    /** The copy has nothing to announce; it was never reconciled. */
    sheetReconciledAt: null,
  } as NewProject;
}

export function cloneQuoteRow(
  source: Record<string, unknown>,
  overrides: { projectId: number; quoteNumber: string },
): NewQuote {
  const {
    id: _id,
    projectId: _projectId,
    quoteNumber: _quoteNumber,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    sentAt: _sentAt,
    status: _status,
    outcome: _outcome,
    outcomeReason: _outcomeReason,
    decidedAt: _decidedAt,
    ...rest
  } = source;

  return {
    ...rest,
    projectId: overrides.projectId,
    quoteNumber: overrides.quoteNumber,
    status: "draft",
    sentAt: null,
    /**
     * Explicitly null rather than merely absent from `rest`: the guard test
     * asserts an excluded column does not inherit the source's value, and
     * "undefined" and "null" are different things to Drizzle's insert.
     */
    outcome: null,
    outcomeReason: null,
    decidedAt: null,
  } as NewQuote;
}

export function cloneLineItemRow(
  source: Record<string, unknown>,
  quoteId: number,
): NewLineItem {
  const {
    id: _id,
    quoteId: _quoteId,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...rest
  } = source;

  return { ...rest, quoteId } as NewLineItem;
}
