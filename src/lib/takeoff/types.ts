/**
 * Shared vocabulary for drawing takeoff.
 *
 * Five ideas are kept deliberately separate (see routes/AGENTS.md → "Drawing
 * takeoff"):
 *   - evidence basis        → `QtyBasis`         (how a quantity was established)
 *   - extraction uncertainty → `ReviewReason[]`  (why a human must look)
 *   - human review status   → `RowReviewStatus`
 *   - pricing completeness  → `RateStatus` + null rates
 *   - processing completeness → sheet/run statuses
 *
 * `null` quantities and rates mean UNKNOWN. Nothing in this module turns an
 * unknown into a zero.
 */

export const DISCIPLINES = [
  "electrical",
  "fire_alarm",
  "communications",
] as const;
export type Discipline = (typeof DISCIPLINES)[number];

export const DISCIPLINE_LABEL: Record<Discipline, string> = {
  electrical: "Electrical",
  fire_alarm: "FA",
  communications: "Communications",
};

export const TAKEOFF_UNITS = ["EA", "LF", "SF", "CY", "LS"] as const;
export type TakeoffUnit = (typeof TAKEOFF_UNITS)[number];

export const QTY_BASES = [
  "counted",
  "stated",
  "measured",
  "calculated",
  "assumed",
  "manual",
  "reference",
  "unknown",
] as const;
export type QtyBasis = (typeof QTY_BASES)[number];

export const QTY_BASIS_LABEL: Record<QtyBasis, string> = {
  counted: "Counted from plan",
  stated: "Read from schedule/note",
  measured: "Measured from calibrated plan",
  calculated: "Calculated from documented inputs",
  assumed: "Assumed",
  manual: "Manually entered",
  reference: "Assumed from reference estimate",
  unknown: "Unknown — requires quantity",
};

export const REVIEW_REASONS = [
  "ambiguous_symbol",
  "unmapped_symbol",
  "partial_sheet",
  "assumed_length",
  "missing_quantity",
  "missing_rate",
  "ambiguous_rate",
  "unit_mismatch",
  "quote_placeholder",
  "source_drawing_missing",
  "possible_duplicate",
  "existing_or_demo",
  "differs_from_reference",
  "changed_since_base",
  "correction_conflict",
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

export const REVIEW_REASON_LABEL: Record<ReviewReason, string> = {
  ambiguous_symbol: "Symbol could not be read with certainty",
  unmapped_symbol: "Symbol not found in any legend/schedule",
  partial_sheet: "Some source sheets were not fully read",
  assumed_length: "Length is an assumption, not measured",
  missing_quantity: "Quantity unknown",
  missing_rate: "No rate",
  ambiguous_rate: "More than one plausible rate",
  unit_mismatch: "Rate unit differs from quantity unit",
  quote_placeholder: "Supply priced by a quotation that is not in hand",
  source_drawing_missing: "Referenced drawing not supplied",
  possible_duplicate: "May duplicate another row",
  existing_or_demo: "Existing / relocated / demolition item",
  differs_from_reference: "Differs from reference estimate",
  changed_since_base: "Changed since the previous drawing revision",
  correction_conflict: "New drawings disagree with an earlier correction",
};

export type RowReviewStatus =
  | "proposed"
  | "accepted"
  | "edited"
  | "rejected"
  | "merged";

export type RateStatus =
  | "matched"
  | "ambiguous"
  | "unmatched"
  | "manual"
  | "placeholder";

export type DeviceCondition = "new" | "existing" | "relocated" | "demolish";

export type SheetKind =
  | "cover"
  | "legend"
  | "schedule"
  | "plan"
  | "riser"
  | "detail"
  | "notes"
  | "other";

/** Page-relative rectangle, 0–1 on each axis. Only when the model gave one. */
export type Locator = { x: number; y: number; w: number; h: number };

/** Bump when the extraction contract or aggregation rules change. */
export const TAKEOFF_PARSER_VERSION = "takeoff-1";
