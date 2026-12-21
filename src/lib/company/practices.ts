/**
 * Initial CURRENT Candela practice record for each historical learning
 * (version 1, seeded once per item). Written from an inspection of this
 * app's code on 2026-12-18 — a historical Lumen "built" label never implies
 * current verification. Free text here never changes a calculation.
 */

export type PracticeStatus =
  | "implemented"
  | "partial"
  | "not_implemented"
  | "background";

export const PRACTICE_STATUS_LABEL: Record<PracticeStatus, string> = {
  implemented: "Implemented",
  partial: "Partial",
  not_implemented: "Not implemented",
  background: "Background only",
};

export type PracticeSeed = {
  status: PracticeStatus;
  verificationScope: string;
  location: string;
  explanation: string;
  linkPath: string | null;
};

const CODE =
  "Code inspection of this app on 2026-12-18; not re-verified against a live bid";

export const INITIAL_PRACTICE_DATE = "2026-12-18";
export const INITIAL_PRACTICE_REASON =
  "Initial mapping of the historical Lumen learning to the current Candela app (code inspection).";

export const INITIAL_PRACTICES: Record<string, PracticeSeed> = {
  "labor-rate": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/estimating/policy.ts (PRESETS.candela wage, wage.confirmed); Takeoff → Estimating policy panel",
    explanation:
      "The Candela preset carries the historical $111.63/h wage, but it is used only after the estimator confirms the wage for this job; an unconfirmed wage blocks the complete total. Company defaults keep the wage marked 'requires project confirmation'.",
    linkPath: "/settings#company-defaults",
  },
  overhead: {
    status: "implemented",
    verificationScope: CODE,
    location: "src/lib/estimating/policy.ts (overhead rate 0.2848, base labor)",
    explanation:
      "Overhead is a rate on labor cost only (28.48% in the Candela preset), shown as its own step in the pricing trace.",
    linkPath: "/settings#company-defaults",
  },
  profit: {
    status: "implemented",
    verificationScope: CODE,
    location: "src/lib/estimating/policy.ts (profit rate 0.20, base direct)",
    explanation:
      "Profit is 20% of direct cost (material + labor) in the Candela preset and is editable per project. The app does not enforce that profit is the only negotiable number.",
    linkPath: "/settings#company-defaults",
  },
  "pm-on-labor": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/estimating/policy.ts (candela: pm base labor; shaker: pm base direct)",
    explanation:
      "The Candela preset puts PM at 10% of labor only; the North Colonie/Shaker comparison preset keeps the older whole-job basis for comparison.",
    linkPath: "/settings#company-defaults",
  },
  bond: {
    status: "implemented",
    verificationScope: CODE,
    location: "src/lib/estimating/policy.ts (bond.rate 0.0365, bond.required)",
    explanation:
      "Bond rate 3.65% applies only after the estimator records that the bid requires a bond; undecided blocks the complete total. Never auto-confirmed.",
    linkPath: "/settings#company-defaults",
  },
  placeholders: {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/estimating/policy.ts (newburgh/ardsley presets labelled historical comparison)",
    explanation:
      "Outside estimators' configurations exist only as labelled historical comparison presets; their wages require confirmation like any preset.",
    linkPath: null,
  },
  "min-hour": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/estimating/adjustments.ts (rule small_qty_min: max qty 2, 1 h minimum)",
    explanation:
      "EA lines with quantity ≤ 2 get at least 1 hour per item when the rule is enabled for the project (rules start disabled).",
    linkPath: "/settings#company-defaults",
  },
  "no-padding": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/estimating/adjustments.ts (small_qty_min applies only to qty ≤ max qty)",
    explanation:
      "The minimum-hour rule is limited to small quantities, so lines with many units are not padded.",
    linkPath: null,
  },
  "temp-power": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/estimating/adjustments.ts (rule temp_power: 3% of hours, 35 h minimum per building)",
    explanation:
      "Temporary power/lighting (install + removal) is max(3% of baseline field hours, 35 h) per building when enabled for the project.",
    linkPath: "/settings#company-defaults",
  },
  "small-fa": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/vendor/budgets.ts (DEFAULT_SMALL_FA maxDevices 3; panel/compatibility/programming must be confirmed)",
    explanation:
      "A fire alarm scope of up to 3 devices can be priced in-house in the vendor package panel, but only after new-panel, compatibility and programming questions are answered and a supply rate is reviewed.",
    linkPath: "/vendors",
  },
  breakers: {
    status: "partial",
    verificationScope: CODE,
    location: "src/lib/takeoff/est/workbook.ts (BREAKERS section); cost books",
    explanation:
      "The estimate has a breakers section and breakers can be priced from the cost book; large breakers are not automatically detected or forced to a quote.",
    linkPath: "/price-book",
  },
  "red-quote": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/takeoff/est/readiness.ts (blocker kind 'quote'); vendor packages/RFQ",
    explanation:
      "Lines that need a quote are listed as readiness blockers and the complete total is withheld until a quote is entered; RFQs are prepared per vendor package.",
    linkPath: "/vendors",
  },
  "custom-fixture": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/vendor/budgets.ts (specialOrderReview: custom/special-order, ring ≥ 3 FT)",
    explanation:
      "Custom/special-order fixtures and ring fixtures of 3 FT or more get no generic budget and are flagged for firm quote review.",
    linkPath: "/vendors",
  },
  "generic-fixture": {
    status: "implemented",
    verificationScope: CODE,
    location:
      "src/lib/vendor/budgets.ts (specialOrderReview kind missing_model)",
    explanation:
      "Fixture lines without a manufacturer/model are flagged for specification review instead of silently using a budget.",
    linkPath: "/vendors",
  },
  "ceiling-height": {
    status: "partial",
    verificationScope: CODE,
    location: "src/lib/estimating/adjustments.ts (rule lift: months × $/month)",
    explanation:
      "Lift rental can be added as its own line (default $3,200/month, 0 months). There is no universal ceiling-height labor multiplier; extra hours for high ceilings are not applied automatically.",
    linkPath: "/settings#company-defaults",
  },
  addenda: {
    status: "partial",
    verificationScope: CODE,
    location:
      "src/lib/takeoff/issueEvidence.ts; src/lib/takeoff/lighting/intake.ts (addendum classification); src/lib/takeoff/bid/build.ts (supersededBy)",
    explanation:
      "The historical record says the newest sheet title selects the current sheet — the app does NOT do that, and a title alone is unsafe. A sheet supersedes another only when a valid issue/revision-block date with an issue label (and consistent REV/ADDENDUM numbers) proves it; file order, upload order, filenames and title order are never evidence. Addenda files are classified on intake. Unresolved evidence is left for the estimator.",
    linkPath: null,
  },
  "project-manual": {
    status: "partial",
    verificationScope: CODE,
    location:
      "src/lib/takeoff/evidence/responsibility.ts; src/lib/takeoff/lighting/intake.ts",
    explanation:
      "Specification/project-manual text is read for responsibility and coverage evidence where it is uploaded; there is no complete scope extraction from the whole project manual.",
    linkPath: null,
  },
  "vendor-takeoffs": {
    status: "partial",
    verificationScope: CODE,
    location:
      "src/services/db/vendorService.ts (packages, RFQ, quotes); /vendors",
    explanation:
      "Vendor packages, RFQ preparation and quote entry exist; the app does not send email. Vendors' own takeoffs are compared only as entered quotes.",
    linkPath: "/vendors",
  },
  "four-tabs": {
    status: "partial",
    verificationScope: CODE,
    location:
      "src/lib/takeoff/est/workbook.ts (THEATRE section; one tab per building)",
    explanation:
      "The Excel export is a five-sheet estimate (recap plus detail and material tabs per building) with a THEATRE section; theatrical work is not split into four dedicated tabs.",
    linkPath: null,
  },
  "vendor-installs": {
    status: "partial",
    verificationScope: CODE,
    location:
      "src/lib/vendor/packages.ts (Responsibility); src/lib/takeoff/evidence/responsibility.ts",
    explanation:
      "A package responsibility model (who supplies / installs) exists and is being completed; vendor-installed AV is not yet fully reflected end to end.",
    linkPath: "/vendors",
  },
  "scope-sheet": {
    status: "implemented",
    verificationScope: `${CODE}; unit tests in src/lib/takeoff/est/__tests__/customerScope.test.ts`,
    location:
      "src/lib/takeoff/est/customerScope.ts; download route src/routes/api.scope-export.$id.tsx",
    explanation:
      "A customer scope sheet is built from the prepared estimate lines by whitelist: item, drawing, CSI, description, quantity, unit and an inclusion phrase. Rates, hours, wages, markups, suppliers and generated allowance rows are never included.",
    linkPath: null,
  },
  deducts: {
    status: "partial",
    verificationScope: CODE,
    location:
      "src/lib/takeoff/bid/build.ts (alternatesOf: ADD/DEDUCT alternates, allowances); src/lib/estimating/policy.ts (materialTax/laborTax rates)",
    explanation:
      "ADD/DEDUCT alternates and allowances are read from the drawings and kept as separate lines, and material/labor tax rates can be set; pricing the same bid both with and without tax side by side is not built.",
    linkPath: null,
  },
  loss: {
    status: "background",
    verificationScope: "Background context; no app behaviour",
    location: "—",
    explanation:
      "Context for why estimates are reviewed; no calculation depends on it.",
    linkPath: null,
  },
  "north-colonie": {
    status: "background",
    verificationScope: "Background context; no app behaviour",
    location: "src/lib/estimating/policy.ts (shaker comparison preset)",
    explanation:
      "Kept as a historical comparison preset only; it does not change current Candela defaults.",
    linkPath: null,
  },
  "actual-hours": {
    status: "not_implemented",
    verificationScope: CODE,
    location: "—",
    explanation:
      "Historical gap: actual hours from Foundation payroll are not imported; cost-book labor units are not corrected from finished jobs.",
    linkPath: null,
  },
};
