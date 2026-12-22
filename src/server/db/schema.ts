import {
  pgTable,
  text,
  integer,
  numeric,
  boolean,
  timestamp,
  date,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// ─── Projects ──────────────────────────────────────────────────────────────

export const projects = pgTable("projects", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  referenceCode: text("reference_code").notNull(),
  name: text("name").notNull(),
  customer: text("customer").notNull(),
  contactPerson: text("contact_person"),
  contactEmail: text("contact_email"),
  /** Street address line (street name + number). */
  address: text("address").notNull(),
  /** Optional building name, suite, floor or unit. */
  buildingUnit: text("building_unit"),
  city: text("city").notNull(),
  state: text("state").notNull().default("IL"),
  postalCode: text("postal_code"),
  country: text("country").default("United States"),
  buildingType: text("building_type"),
  utilityCompany: text("utility_company"),
  scope: text("scope"),
  model: text("model")
    .$type<"turnkey" | "labor">()
    .notNull()
    .default("turnkey"),
  status: text("status")
    .$type<"new" | "draft" | "flagged" | "in_progress" | "sent">()
    .notNull()
    .default("new"),
  fixtureCount: integer("fixture_count"),
  notes: text("notes"),
  /**
   * The lowest material MARKUP this job should be written at, as a decimal
   * of cost (0.20 = cost × 1.20). Null = no target set.
   *
   * The name says margin and the figure is a markup. That is deliberate and
   * documented rather than renamed: it has always been compared against
   * `QuoteSummary.markupPct` (see `@/lib/pricing`), the analyser prices the
   * gap off COST and tells people to raise `materialMarkupPct` to close it,
   * and every stored value was entered meaning a markup. Renaming reaches
   * the column, the `set_project_field` op whitelist and any staged op
   * already sitting in `quote_pending_changes` — churn and a migration, to
   * fix a name no customer sees. The UI says "Markup target".
   */
  marginTargetPct: numeric("margin_target_pct"),
  createdBy: text("created_by"),

  // ── Job-cost intake fields (New Project form) ──────────────────────────
  /** $/hr internal labor rate used to price labor-minutes-per-fixture rows. */
  internalLaborRate: numeric("internal_labor_rate"),
  /**
   * JSON `EstimateMarkup[]` — the Estimate grid's per-tab markup lines
   * (overhead, profit, tax, bond, contingency) with an explicit basis.
   * Empty by default: no markup is seeded.
   */
  estimateMarkups: text("estimate_markups").notNull().default("[]"),
  materialSupplyMode: text("material_supply_mode").$type<
    "material_supply" | "labor_only" | "mix"
  >(),
  incentivesEnabled: boolean("incentives_enabled").notNull().default(false),
  incentiveAmount: numeric("incentive_amount"),
  incentiveProgramName: text("incentive_program_name"),

  /**
   * This project's own energy and incentive rates. **Null means "use the
   * workspace default"** in `pricing_settings`, which is what every existing
   * project has, so no total moves when these arrive.
   *
   * They exist because rates are a property of the SITE and its utility, not
   * of the company: a warehouse on a different tariff, running two shifts,
   * under a different incentive programme, is a different calculation. Until
   * now the only way to change one was `pricing_settings`, which changes
   * every quote in the workspace — which is exactly what Lumen's
   * `set_incentive_rate` does, and why it has to announce itself so loudly.
   *
   * Resolved in exactly one place, `effectivePricingSettings` in
   * `@/lib/pricing`. Nothing may read these columns directly and hand them to
   * `computeQuote`, or two screens will show two totals for one job.
   */
  energyRatePerKwh: numeric("energy_rate_per_kwh"),
  annualOperatingHours: integer("annual_operating_hours"),
  incentivePerWatt: numeric("incentive_per_watt"),
  /**
   * Optional sales tax on this job, as a PERCENTAGE — `10.5` is 10.5%, not
   * 1050% and not 0.105.
   *
   * Stored as a percentage rather than a decimal fraction because that is the
   * number the estimator types and the number the proposal prints
   * ("Sales tax (10.5%)"); converting at the edges is how a rate ends up
   * divided by a hundred twice. Every other percentage in `pricing_settings`
   * is a decimal, so the unit is stated here, in `CalcSettings.salesTaxPct`
   * and at every boundary that reads it.
   *
   * **Null means no sales tax**, which is what every existing project has —
   * so no stored total moves when this column arrives. An explicit `0` means
   * the same thing arithmetically; the distinction that matters is between
   * "the user cleared the field" (null) and "the caller didn't mention the
   * field" (leave the stored value alone).
   *
   * Resolved like the three rates above: only `effectivePricingSettings` in
   * `@/lib/pricing` may turn this column into a number `computeQuote` sees.
   */
  salesTaxPct: numeric("sales_tax_pct"),
  /**
   * How this project's sales tax is calculated.
   *
   * - `"project"` (legacy, the default for every existing row): one rate,
   *   `salesTaxPct`, on the whole investment AFTER incentives and bonus.
   * - `"item"`: each fixture row's material selling amount is taxed at its own
   *   choice (project default / custom / none); project-level charges are
   *   taxed at `salesTaxPct`; incentives and bonus come off after tax.
   *
   * Only an explicit conversion moves a project from "project" to "item", so
   * opening or saving an old quote never changes its total.
   */
  taxMode: text("tax_mode")
    .$type<"project" | "item">()
    .notNull()
    .default("project"),
  equipmentBudget: numeric("equipment_budget"),
  equipmentBudgetNotes: text("equipment_budget_notes"),
  dumpsterBudget: numeric("dumpster_budget"),
  dumpsterBudgetNotes: text("dumpster_budget_notes"),
  sampleBudget: numeric("sample_budget"),
  sampleBudgetNotes: text("sample_budget_notes"),
  miscCostsBudget: numeric("misc_costs_budget"),
  miscCostsNotes: text("misc_costs_notes"),
  /** JSON-stringified `{ label: string; amount: number; notes?: string }[]` — ad-hoc overall cost items added on the fly. */
  additionalItems: text("additional_items").notNull().default("[]"),

  /**
   * JSON-stringified snapshot of the New Project intake form that produced (or
   * last rebuilt) this project — same shape as a draft's payload, see
   * `IntakeSnapshot` in `src/services/db/projectIntakeService.ts`.
   *
   * Line items are a lossy projection of that form (labor minutes collapse into
   * a $ rate, budgets flatten into equipment descriptions), so without this the
   * form could never be reopened exactly as it was typed. Null for projects
   * created before this existed — those are reconstructed from their columns
   * and line items instead, which is close but not byte-identical.
   */
  intakeSnapshot: text("intake_snapshot"),
  /** Bumped when the snapshot shape changes, so old snapshots can be handled. */
  intakeSnapshotVersion: integer("intake_snapshot_version"),

  /**
   * How many times this project's sheet has been written.
   *
   * The sheet is the source of truth for pricing and `line_items` are its
   * projection, so these two counters are how a torn write is detected and
   * repaired. `applySheetOpsToProject` saves the snapshot with
   * `sheet_revision + 1` FIRST, then projects, then sets
   * `projected_revision = sheet_revision`. If the process dies in between,
   * `projected_revision < sheet_revision` and `ensureSheetIdentity` re-projects
   * on the next access — safe to repeat, because the projection is a pure
   * function of the snapshot.
   *
   * It is also the concurrency guard: the intake form is handed the revision
   * it loaded and sends it back as `baseRevision`, so a save built on a sheet
   * somebody has since changed is refused instead of silently reverting them.
   */
  sheetRevision: integer("sheet_revision").notNull().default(0),
  /**
   * Request id of the sheet write that produced `sheet_revision`. The
   * change-history insert in the same transaction is conditional on it, so
   * history is written only by the writer that actually won the swap.
   */
  lastWriteId: text("last_write_id"),
  /** The revision `line_items` were last projected from. See `sheetRevision`. */
  projectedRevision: integer("projected_revision").notNull().default(0),
  /**
   * When this project's sheet was rebuilt to match its quote.
   *
   * Set once, for a project whose quote was edited before the sheet owned
   * pricing: the quote won (it is what the customer may have been sent), so
   * the form shows a one-time banner saying it was updated to match. Null for
   * every project that never diverged.
   */
  sheetReconciledAt: timestamp("sheet_reconciled_at"),

  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;

// ─── Quotes ────────────────────────────────────────────────────────────────

export const quotes = pgTable(
  "quotes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id),
    quoteNumber: text("quote_number").notNull(),
    status: text("status")
      .$type<"draft" | "flagged" | "sent">()
      .notNull()
      .default("draft"),
    estimatorName: text("estimator_name"),
    /**
     * Email of the person who created this estimate, captured once at intake.
     *
     * It prints in the quote's letterhead, so it has to travel with the quote
     * rather than being read from whoever happens to be signed in — a quote
     * opened next month by someone else must still show its author. Nullable:
     * quotes created before this existed fall back to the company email in
     * `pricing_settings`.
     */
    estimatorEmail: text("estimator_email"),
    validUntil: date("valid_until"),
    materialTotal: numeric("material_total").notNull().default("0"),
    laborTotal: numeric("labor_total").notNull().default("0"),
    recyclingTotal: numeric("recycling_total").notNull().default("0"),
    equipmentTotal: numeric("equipment_total").notNull().default("0"),
    grandTotal: numeric("grand_total").notNull().default("0"),
    notes: text("notes"),
    scopeText: text("scope_text"),
    termsText: text("terms_text"),
    /** JSON-stringified `{ key: string; label: string }[]` — extra pricing-grid columns added on the fly for this quote's line items. */
    customColumns: text("custom_columns").notNull().default("[]"),
    /**
     * JSON-stringified `SummaryOptions` (see `src/lib/summaryOptions.ts`) — which
     * rows appear on the one-page client-facing Proposal Summary for THIS quote.
     *
     * Per quote rather than global because customer preferences vary: a simple
     * relamp may need to show nothing but a total, while a full retrofit wants
     * every cost line broken out. Null = show everything (the original behaviour),
     * so existing quotes are untouched. Affects only the summary — the full
     * internal quote PDF and the on-screen document always show everything.
     */
    summaryOptions: text("summary_options"),
    /**
     * JSON-stringified `HeaderField[]` (see `src/lib/documentHeader.ts`) — the
     * block printed in the top-left of THIS quote's documents.
     *
     * Null means "use the workspace default" in `pricing_settings.header_fields`,
     * which is what every existing quote does. A quote gets its own copy only
     * when someone deliberately customises it — "whoever's sending the quote
     * should probably put their email down", so one quote is allowed to differ
     * from the workspace without changing it for everybody.
     */
    headerFields: text("header_fields"),
    sentAt: timestamp("sent_at"),

    /**
     * What the customer did — the half of a quote's life the app used to
     * lose entirely.
     *
     * **Deliberately NOT a value on `status`.** `status` is where the quote
     * is in OUR process (draft → flagged → sent); this is what happened to
     * it once it left. They answer different questions and move at
     * different times — a sent quote stays sent forever while its outcome
     * arrives weeks later — so collapsing them would make both unqueryable.
     * "Sent and still undecided" is the single most common state a quote is
     * in, and one column cannot express it.
     *
     * Null means undecided, which is the honest default and what every
     * quote written before this shipped reads as. `"no_decision"` is
     * different, and is a REAL outcome: somebody looked, and the customer
     * went quiet. A system offering only won/lost forces that case to be
     * recorded as a loss, which is exactly what makes loss reasons useless.
     *
     * Text, never `pgEnum` — a fourth outcome should be a value, not a
     * migration.
     */
    outcome: text("outcome").$type<"won" | "lost" | "no_decision">(),
    /**
     * Why, in the estimator's own words.
     *
     * Free text on purpose: a fixed list written by us is a guess at
     * Candela's sales vocabulary, and the wrong list produces worse data
     * than no list, because people pick the nearest option and the real
     * reason goes unrecorded. The Lost dialog offers the five reasons we
     * are reasonably confident about and stores the chosen one as its
     * label, so the Manager View can group them — the convention is
     * `"<Label>"` or `"<Label> — <note>"`, owned by `normaliseLossReason`
     * in `@/lib/managerReport`. Anything typed instead lands in "Other"
     * with its words kept.
     */
    outcomeReason: text("outcome_reason"),
    /**
     * When we found out — NOT when the customer decided, which nobody knows.
     *
     * Set when an outcome is first recorded, and left alone when only the
     * reason is corrected afterwards: fixing a typo is not a new decision,
     * and moving this would quietly change which reporting period the win
     * falls in.
     */
    decidedAt: timestamp("decided_at"),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    /**
     * The Manager View's date filters, which are the only queries in the app
     * that range-scan these two columns.
     *
     * `sent_at` drives "sent in range" and the median days-to-sent series;
     * `valid_until` drives "expiring in 14 days" and "expired". Both are
     * nullable and mostly null (a draft has neither), so these are partial
     * indexes — a full one would be mostly dead entries, and Postgres would
     * rather seq-scan than use it.
     */
    index("quotes_sent_at_idx").on(t.sentAt).where(sql`sent_at is not null`),
    index("quotes_valid_until_idx")
      .on(t.validUntil)
      .where(sql`valid_until is not null`),
    /**
     * The win-rate tile and the sent-to-decision median both range-scan
     * `decided_at`. Partial for the same reason as the two above: most
     * quotes have no decision recorded, so a full index would be mostly
     * dead entries.
     */
    index("quotes_decided_at_idx")
      .on(t.decidedAt)
      .where(sql`decided_at is not null`),
  ],
);

export type Quote = typeof quotes.$inferSelect;
export type NewQuote = typeof quotes.$inferInsert;

// ─── Line Items ────────────────────────────────────────────────────────────

export const lineItems = pgTable("line_items", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  quoteId: integer("quote_id")
    .notNull()
    .references(() => quotes.id),
  kind: text("kind").$type<"fixture" | "equipment">().notNull(),
  /**
   * Which sheet row this line is the projection of.
   *
   * This is what makes a line item's id stable. The projection UPSERTs on this
   * key — updating a matching row in place, inserting what is new, deleting
   * what has gone — instead of the delete-and-reinsert it used to do, which
   * gave every line a new id on every form save and orphaned any pending
   * Lumen op, audit row or approval pointing at it.
   *
   * A fixture uses its `DraftGridRow.id`; an additional item
   * `additional:<id>`; a budget `budget:equipment|dumpster|sample|misc`.
   * Nullable only for rows written before this existed —
   * `ensureSheetIdentity` stamps those on first access.
   */
  sheetRowId: text("sheet_row_id"),
  sortOrder: integer("sort_order").notNull().default(0),
  description: text("description").notNull(),
  /**
   * Decimal since drawing takeoff: a measured run (e.g. 1,600.5 LF of
   * conductor) has to survive the projection. Whole-fixture rows still store
   * whole numbers. `mode: "number"` keeps the TypeScript type a number.
   */
  qty: numeric("qty", { precision: 14, scale: 4, mode: "number" })
    .notNull()
    .default(1),
  /**
   * Unit of measure (EA, LF, SF, CY, LS). Null means EA — every row written
   * before units existed. Only EA rows count toward the fixture count.
   */
  unit: text("unit"),
  ledRetrofit: text("led_retrofit"),
  laborCostPer: numeric("labor_cost_per"),
  materialCostPer: numeric("material_cost_per"),
  recyclingCostPer: numeric("recycling_cost_per"),
  wattsBefore: integer("watts_before"),
  wattsAfter: integer("watts_after"),
  unitPrice: numeric("unit_price"),
  /**
   * Optional itemized cost breakdown for an equipment/rental line — JSON string
   * of `{ label: string; amount: number }[]` (e.g. Week/Delivery/Pickup/Fuel/
   * Floor Protection/Misc for a lift rental). When present, unitPrice should
   * equal the sum of these amounts (qty is typically 1). Null for ordinary
   * fixture rows and simple flat-price equipment rows.
   */
  equipmentBreakdown: text("equipment_breakdown"),

  // ── Job-cost pricing grid fields (New Project form) ─────────────────────
  /**
   * Minutes of labor per fixture — combined with the project's internal labor
   * rate to derive laborCostPer.
   *
   * Fractional, not an integer: the quote's line editor shows labour as
   * $/fixture and that edit is converted back to minutes, so $104/ea at
   * $100/hr has to survive as 62.4 minutes. Rounded to 62 it would hand back
   * $103.33 and the estimator's typed figure would visibly change on save.
   *
   * FOUR decimal places, not two. Two is enough at $100/hr and demonstrably
   * is not at others: $50/ea at $85/hr is 35.294… minutes, which rounds to
   * 35.29 and comes back as $49.99. A penny, but it is the estimator's typed
   * figure changing by itself on save, which is the class of bug this whole
   * change exists to remove. At four places every rate tried round-trips
   * exactly. Widening is safe for every existing row.
   */
  laborMinutesPerFixture: numeric("labor_minutes_per_fixture", {
    precision: 12,
    scale: 4,
  }),
  /** Misc $ per fixture (added into pricePerFixture alongside labor/material/recycling). */
  miscCostPer: numeric("misc_cost_per"),
  /** Per-line markup override, stored as a decimal (0.25 = 25%). Falls back to the global pricing setting when null. */
  materialMarkupPct: numeric("material_markup_pct"),
  /** Manual $ incentive credited per fixture (independent of the watt-based incentive calc). */
  incentivePerFixture: numeric("incentive_per_fixture"),
  /**
   * Price per fixture calculated by the intake sheet, used instead of
   * labor + material sell + recycling + misc.
   *
   * Written only when someone rewrote one of the sheet's pricing formulas, so
   * the quote charges what the form showed. Cleared whenever the line is
   * edited by hand on the quote page, handing control back to the standard
   * calculation. Null on every ordinary line.
   */
  unitPriceOverride: numeric("unit_price_override"),
  /**
   * Item-level sales tax choice (only read when the project's `taxMode` is
   * "item"). Null = inherit the project default — kept distinct from
   * `"none"` (explicit 0%) and from `"custom"` with rate 0.
   */
  taxChoice: text("tax_choice").$type<"default" | "custom" | "none">(),
  /** Custom sales tax rate as a PERCENTAGE (8.25 = 8.25%); only used when taxChoice = "custom". 0 is a valid explicit rate. */
  taxRatePct: numeric("tax_rate_pct"),
  /** JSON-stringified `Record<string, string>` keyed by the quote's customColumns keys. */
  customFields: text("custom_fields").notNull().default("{}"),
  /** Free-form internal note for this specific line. Never shown on the client-facing summary PDF. */
  notes: text("notes"),

  // ── Contractor estimate layout ──────────────────────────────────────────
  // Set on every line written by the Estimate grid. A line with `tab` null
  // was written by the retired retrofit layout and keeps its stored pricing
  // (labor + material sell + recycling + misc − incentive) until edited.
  csi: text("csi"),
  dwg: text("dwg"),
  details: text("details"),
  calcText: text("calc_text"),
  /** HOURS per unit — never dollars. Labor $ = qty × unit hours × labour rate. */
  unitHours: numeric("unit_hours", { precision: 14, scale: 4 }),
  rateSource: text("rate_source"),
  rateStatus: text("rate_status").$type<
    "matched" | "ambiguous" | "unmatched" | "manual" | "placeholder"
  >(),
  tab: text("tab").$type<"electrical" | "fire_alarm" | "communications">(),
  /** "26 00 00 > 26 24 00 Panelboards > sub-group" — the grid's header rows. */
  sectionPath: text("section_path"),

  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type LineItem = typeof lineItems.$inferSelect;
export type NewLineItem = typeof lineItems.$inferInsert;

// ─── Pricing Settings ──────────────────────────────────────────────────────

export const pricingSettings = pgTable("pricing_settings", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  materialMarkupPct: numeric("material_markup_pct").notNull().default("0.1500"),
  laborBilledRate: numeric("labor_billed_rate").notNull().default("92.00"),
  laborLoadedCost: numeric("labor_loaded_cost").notNull().default("38.00"),
  depositPct: numeric("deposit_pct").notNull().default("0.3000"),
  minutesPerFixture: integer("minutes_per_fixture").notNull().default(25),
  crewProductivity: integer("crew_productivity").notNull().default(19),
  incentivePerWatt: numeric("incentive_per_watt").notNull().default("0.8000"),
  energyRatePerKwh: numeric("energy_rate_per_kwh").notNull().default("0.12300"),
  annualOperatingHours: integer("annual_operating_hours")
    .notNull()
    .default(4160),
  madeInIllinoisBonusPct: numeric("made_in_illinois_bonus_pct")
    .notNull()
    .default("0.1000"),
  // Company identity fields (used in quote header)
  companyName: text("company_name").notNull().default("Candela Systems"),
  /**
   * `companyTagline` and `companyArea`/`companyLicense` are no longer printed
   * on the quote letterhead (the customer asked for a plain postal-style
   * block instead) and their inputs were removed from Settings. The columns
   * stay so no existing row loses data.
   */
  companyTagline: text("company_tagline")
    .notNull()
    .default("Commercial LED Retrofit Specialists"),
  companyArea: text("company_area")
    .notNull()
    .default("Chicago Metropolitan Area"),
  companyLicense: text("company_license").notNull().default("EC.0001234"),
  companyAddressLine1: text("company_address_line1")
    .notNull()
    .default("4555 N. Elston Avenue"),
  companyAddressLine2: text("company_address_line2")
    .notNull()
    .default("Chicago, IL 60630"),
  companyPhone: text("company_phone").notNull().default("(773) 794-1150"),
  companyEmail: text("company_email")
    .notNull()
    .default("estimating@candelasystems.com"),
  companyWebsite: text("company_website")
    .notNull()
    .default("www.candelasystems.com"),
  /**
   * The compliance sentence appended to a GENERATED Scope of Work — see
   * `@/lib/quoteBoilerplate`. It was hardcoded into both scope templates,
   * which asserted Illinois-licensed electricians and NEC 2023 for every job
   * regardless of where the site was. The default is the wording that
   * shipped, so no workspace reads differently until it is edited, and a
   * quote with its own stored `scopeText` is never affected.
   */
  scopeJurisdictionClause: text("scope_jurisdiction_clause")
    .notNull()
    .default(
      "All electrical work will be performed by Illinois-licensed electricians in accordance with NFPA 70 (NEC 2023) and local jurisdiction requirements.",
    ),
  /**
   * JSON-stringified `HeaderField[]` (see `src/lib/documentHeader.ts`) — the
   * workspace's document header, as an ordered list of lines the customer
   * edits themselves.
   *
   * This is what the quote, the Proposal Summary and both PDFs render from.
   * The `company_*` columns above are its seed (the migration builds the first
   * list from them) and its fallback (null/malformed here reads as the
   * standard block) — they are no longer the source. Nullable so a row saved
   * before this column existed still prints.
   */
  headerFields: text("header_fields"),
  /**
   * AI document reading, declared in `@/lib/documentSettings` — that registry
   * is the source of truth for what each switch means and what it depends on;
   * these columns only store the answers.
   *
   * Master switch. Off means no Analyse or Scan buttons anywhere, nothing
   * queued and nothing read.
   */
  documentAiEnabled: boolean("document_ai_enabled").notNull().default(true),
  /** Show the on-demand Analyse / Scan buttons. */
  manualAnalysisEnabled: boolean("manual_analysis_enabled")
    .notNull()
    .default(true),
  /**
   * Queue an uploaded document for reading as soon as it lands.
   *
   * Off by default on purpose: every read is a paid AI call, so turning it on
   * has to be a deliberate choice rather than something a workspace discovers
   * on its bill.
   */
  autoAnalyzeDocuments: boolean("auto_analyze_documents")
    .notNull()
    .default(false),
  /**
   * Whether the Manager View is available in this workspace.
   *
   * Workspace-wide, not per person: this build has no roles, so turning it off
   * hides the page from everyone including whoever flipped it. The decision is
   * read through `canSeeManagerView` in `@/lib/managerReport` and enforced in
   * three places — the sidebar, the route's `beforeLoad`, and
   * `getManagerReport` itself, which refuses before it runs a single query.
   *
   * Defaults to true so upgrading an existing workspace changes nothing. It
   * hides a view and nothing else: outcomes, the audit log and the insights
   * keep being recorded while it is off.
   */
  managerViewEnabled: boolean("manager_view_enabled").notNull().default(true),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type PricingSettings = typeof pricingSettings.$inferSelect;
export type NewPricingSettings = typeof pricingSettings.$inferInsert;

// ─── Approvals ─────────────────────────────────────────────────────────────

export const approvals = pgTable(
  "approvals",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => quotes.id),
    flaggedBy: text("flagged_by").notNull(),
    note: text("note"),
    status: text("status")
      .$type<"pending" | "approved" | "changes">()
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at"),
  },
  (t) => [
    /**
     * "Awaiting approval, and how old is the oldest" — status filter plus an
     * ordering on the same index, so the tile is one index scan rather than a
     * scan-and-sort.
     */
    index("approvals_status_created_at_idx").on(t.status, t.createdAt),
  ],
);

export type Approval = typeof approvals.$inferSelect;
export type NewApproval = typeof approvals.$inferInsert;

// ─── Files ─────────────────────────────────────────────────────────────────

export const files = pgTable("files", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  projectId: integer("project_id").references(() => projects.id),
  filename: text("filename").notNull(),
  type: text("type").$type<"audit" | "esco">().notNull(),
  /**
   * What the document is FOR in a drawing takeoff. Null for every document
   * uploaded through the lighting workflows — they never set it.
   */
  purpose: text("purpose").$type<
    "drawing" | "estimate_template" | "rate_source" | "specification"
  >(),
  size: integer("size").notNull().default(0),
  s3Key: text("s3_key"),
  /**
   * Set while a drawing PDF belongs to an unfinished new-project form, so it
   * can be read before the project exists. Cleared when the project adopts it.
   */
  draftId: integer("draft_id").references(() => projectDrafts.id, {
    onDelete: "set null",
  }),
  uploadedAt: timestamp("uploaded_at").notNull().defaultNow(),
});

export type File = typeof files.$inferSelect;
export type NewFile = typeof files.$inferInsert;

// ─── Relations ─────────────────────────────────────────────────────────────

export const projectsRelations = relations(projects, ({ many }) => ({
  quotes: many(quotes),
  files: many(files),
  rateCrosswalks: many(rateCrosswalk),
}));

export const quotesRelations = relations(quotes, ({ one, many }) => ({
  project: one(projects, {
    fields: [quotes.projectId],
    references: [projects.id],
  }),
  lineItems: many(lineItems),
  approvals: many(approvals),
}));

export const lineItemsRelations = relations(lineItems, ({ one }) => ({
  quote: one(quotes, { fields: [lineItems.quoteId], references: [quotes.id] }),
}));

export const approvalsRelations = relations(approvals, ({ one }) => ({
  quote: one(quotes, { fields: [approvals.quoteId], references: [quotes.id] }),
}));

export const filesRelations = relations(files, ({ one }) => ({
  project: one(projects, {
    fields: [files.projectId],
    references: [projects.id],
  }),
}));

// ─── Quote Snapshots (versioning) ─────────────────────────────────────────

export const quoteSnapshots = pgTable("quote_snapshots", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  quoteId: integer("quote_id")
    .notNull()
    .references(() => quotes.id),
  version: integer("version").notNull(),
  label: text("label"), // e.g. "v1 – sent 2026-07-16"
  // Snapshot of totals at save time
  materialTotal: numeric("material_total").notNull().default("0"),
  laborTotal: numeric("labor_total").notNull().default("0"),
  recyclingTotal: numeric("recycling_total").notNull().default("0"),
  equipmentTotal: numeric("equipment_total").notNull().default("0"),
  grandTotal: numeric("grand_total").notNull().default("0"),
  net: numeric("net").notNull().default("0"),
  deposit: numeric("deposit").notNull().default("0"),
  // Full line items snapshot as JSON
  lineItemsJson: text("line_items_json").notNull().default("[]"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type QuoteSnapshot = typeof quoteSnapshots.$inferSelect;
export type NewQuoteSnapshot = typeof quoteSnapshots.$inferInsert;

export const quoteSnapshotsRelations = relations(quoteSnapshots, ({ one }) => ({
  quote: one(quotes, {
    fields: [quoteSnapshots.quoteId],
    references: [quotes.id],
  }),
}));

// ─── Lumen Chat Messages ───────────────────────────────────────────────────

export const lumenMessages = pgTable("lumen_messages", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /**
   * Which chat this belongs to.
   *
   * "proposal" is the quote's — the presentation side. "sheet" is the New
   * Project form's — the underwriting side. One engine, two surfaces, so
   * one table with a discriminator rather than a second history to keep in
   * step. Defaults to "proposal" so every row written before the form had a
   * chat reads as what it was.
   */
  surface: text("surface")
    .$type<"sheet" | "proposal">()
    .notNull()
    .default("proposal"),
  /**
   * Nullable since the form's chat arrived: a sheet conversation can start
   * on a project that has never been saved, so there is no quote to hang it
   * on. The proposal surface always has one.
   */
  quoteId: integer("quote_id").references(() => quotes.id),
  /**
   * Set for a sheet conversation on a saved project.
   *
   * ON DELETE CASCADE, and it has to be. These rows have a `project_id` and a
   * null `quote_id`, so a delete that cleans up chat history by quote misses
   * them entirely — and with NO ACTION the final `DELETE FROM projects` then
   * failed, *after* the quotes, line items, approvals and snapshots had
   * already gone. The result was a project row with no quote, which will not
   * open. `deleteProject` deletes these rows explicitly as well; the cascade
   * is what makes any other path safe too.
   */
  projectId: integer("project_id").references(() => projects.id, {
    onDelete: "cascade",
  }),
  /**
   * Set for a sheet conversation on an unfinished form.
   *
   * When `createProjectFromIntake` turns that draft into a project the rows
   * are re-keyed onto it, so the conversation carries over instead of
   * vanishing at the moment the work becomes real.
   */
  draftId: integer("draft_id"),
  role: text("role").$type<"user" | "assistant">().notNull(),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type LumenMessage = typeof lumenMessages.$inferSelect;
export type NewLumenMessage = typeof lumenMessages.$inferInsert;

export const lumenMessagesRelations = relations(lumenMessages, ({ one }) => ({
  quote: one(quotes, {
    fields: [lumenMessages.quoteId],
    references: [quotes.id],
  }),
}));

// extend quotesRelations to include lumenMessages
export const quotesLumenRelations = relations(quotes, ({ many }) => ({
  lumenMessages: many(lumenMessages),
}));

// ─── Quote Pending Changes (AI staging layer) ─────────────────────────────

export const quotePendingChanges = pgTable("quote_pending_changes", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  quoteId: integer("quote_id")
    .notNull()
    .references(() => quotes.id, { onDelete: "cascade" }),
  /** The user's original chat instruction */
  instruction: text("instruction").notNull(),
  /** Lumen's natural-language summary of what it's proposing */
  summary: text("summary").notNull(),
  /** JSON-stringified PendingOp[] */
  ops: text("ops").notNull().default("[]"),
  /**
   * JSON-stringified `string[]`, one stable id per entry in `ops`, in the
   * same order.
   *
   * Every op in this table is reviewed, accepted and discarded on its own, so
   * each one needs a name that does not move when the list around it changes.
   * A position would do neither: discard the second of four and the third
   * becomes the second, so a click queued against "op 3" would resolve to a
   * change the person never looked at.
   *
   * Nullable because batches staged before this column existed have no ids.
   * They are given derived ones on read (`legacy:<rowId>:<index>`) and real
   * ones the first time anything writes to the row — see
   * `normalizePendingOpIds` in `@/lib/pendingOps`.
   */
  opIds: text("op_ids"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  createdBy: text("created_by"),
});

export type QuotePendingChange = typeof quotePendingChanges.$inferSelect;

export const quotePendingChangesRelations = relations(
  quotePendingChanges,
  ({ one }) => ({
    quote: one(quotes, {
      fields: [quotePendingChanges.quoteId],
      references: [quotes.id],
    }),
  }),
);

// ─── Quote Audit Log ──────────────────────────────────────────────────────

export const quoteAuditLog = pgTable(
  "quote_audit_log",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    /** UUID grouping all ops applied in the same approval action */
    changeSetId: text("change_set_id").notNull(),
    /**
     * Where the change came from.
     *
     * "form" is distinct from "manual" on purpose: both are a person, but a
     * form save replaces the whole costing sheet while a manual edit changes
     * one line on the quote, and telling them apart is the difference between
     * a readable history and a wall of identical entries.
     *
     * "system" is the app acting on its own — reconciling a legacy sheet
     * against its quote on first access, or restoring a line that removed. It
     * has no user name, and must not borrow one.
     */
    source: text("source")
      .$type<"lumen" | "manual" | "form" | "system">()
      .notNull()
      .default("lumen"),
    /** The chat instruction that triggered this change (lumen only) */
    instruction: text("instruction"),
    userName: text("user_name"),
    opType: text("op_type").notNull(), // update_line_field | add_line | remove_line | manual_save
    /** Line item id affected (null for quote/project-level ops) */
    targetId: integer("target_id"),
    field: text("field"),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    /** Human-readable one-liner, e.g. "Changed laborCostPer on '2×4 Troffer': $38.00 → $42.00" */
    description: text("description").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    /**
     * The activity histogram buckets by week over a date range, and the
     * estimator table wants the latest entry per quote. This is the largest
     * table in the workspace by row count — one row per field changed — so it
     * is the one place the report would visibly slow down without an index.
     */
    index("quote_audit_log_created_at_idx").on(t.createdAt),
    index("quote_audit_log_quote_created_idx").on(t.quoteId, t.createdAt),
  ],
);

export type QuoteAuditLogEntry = typeof quoteAuditLog.$inferSelect;

export const quoteAuditLogRelations = relations(quoteAuditLog, ({ one }) => ({
  quote: one(quotes, {
    fields: [quoteAuditLog.quoteId],
    references: [quotes.id],
  }),
}));

// ─── Prompt Configs ────────────────────────────────────────────────────────

export const promptConfigs = pgTable("prompt_configs", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /** Stable machine key — never changes (used by AI services to look up the prompt) */
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  /** The full prompt text shown in the editor */
  content: text("content").notNull(),
  /** Claude model identifier */
  model: text("model").notNull().default("claude-haiku-4-5"),
  /** Max tokens for this prompt's API call */
  maxTokens: integer("max_tokens").notNull().default(1600),
  /** Whether this prompt is currently active (false = fall back to hardcoded default) */
  isActive: boolean("is_active").notNull().default(true),
  /**
   * true  → a human explicitly edited this prompt's content/model/maxTokens via the
   *         /prompt-configs editor (`updatePromptConfig`) — always respected as-is.
   * false → this row is just a seed/copy of the hardcoded default (never manually
   *         edited) — safe for `loadPrompt()` to keep fully in sync with the current
   *         `PROMPT_DEFAULTS` (content, model, AND maxTokens) on every load, so tuning
   *         changes shipped in code (e.g. raising a token limit) take effect immediately
   *         instead of being silently stuck on whatever was seeded long ago.
   */
  isCustomized: boolean("is_customized").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type PromptConfig = typeof promptConfigs.$inferSelect;
export type NewPromptConfig = typeof promptConfigs.$inferInsert;

// ─── Project drafts ────────────────────────────────────────────────────────
// An unfinished New Project intake form. Deliberately NOT a `projects` row with
// status "draft": `projects.customer/address/city` are NOT NULL and the intake
// form must be savable at any point (even completely blank), so a draft stores
// the raw form state as JSON and materialises into real projects/quotes/line
// items only when the user actually clicks "Create Project".

export const projectDrafts = pgTable("project_drafts", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /**
   * Owner scope. The signed-in user's email when the platform can resolve it,
   * otherwise the literal "unknown" — drafts are listed by exact match on this
   * value so one person never sees another's unfinished work.
   */
  ownerKey: text("owner_key").notNull(),
  /** Display name of the owner at save time, for support/debugging only. */
  ownerName: text("owner_name"),
  /** Derived label: project name → customer → "Untitled draft". */
  title: text("title").notNull().default("Untitled draft"),
  /** Denormalised for the drafts list, so it needn't parse `payload`. */
  customer: text("customer"),
  /** Fixture rows with a description — shown as progress in the drafts list. */
  lineItemCount: integer("line_item_count").notNull().default(0),
  /** JSON-stringified intake form state (see `DraftPayload` in draftService.ts). */
  payload: text("payload").notNull(),
  /** Bumped when the payload shape changes, so old drafts can be handled/skipped. */
  payloadVersion: integer("payload_version").notNull().default(1),
  /**
   * Set only on drafts created by dashboard Lumen: a hash of (owner,
   * creation request id). Unique, so retries and crashed workers of the same
   * confirmed request always land on this one draft and never create a
   * second editable copy. Null for every hand-started draft.
   */
  lumenRequestKey: text("lumen_request_key").unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type ProjectDraft = typeof projectDrafts.$inferSelect;
export type NewProjectDraft = typeof projectDrafts.$inferInsert;

// ─── Quick Quote drafts ────────────────────────────────────────────────────
/**
 * Quick Quote intake (step 1): the original plain-language request, the
 * reviewed extraction and its open questions, as JSON (`QuickQuotePayload`
 * in `@/lib/quickQuote`).
 *
 * Separate from `project_drafts` because the payload is a different shape —
 * the New Project form must never try to open one. Private to its owner
 * (`requireResearchOwner`): unlike New Project drafts, a Quick Quote contains
 * the requester's own free text, so it is scoped like dashboard research.
 *
 * `clientRequestId` is generated once per Quick Quote panel session; the
 * unique index makes repeated "Save" clicks update one row, never create two.
 */
export const quickQuoteDrafts = pgTable(
  "quick_quote_drafts",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ownerKey: text("owner_key").notNull(),
    ownerName: text("owner_name"),
    clientRequestId: text("client_request_id").notNull(),
    title: text("title").notNull().default("Untitled Quick Quote"),
    status: text("status")
      .$type<"incomplete" | "ready_for_proposal" | "proposal_generated">()
      .notNull()
      .default("incomplete"),
    request: text("request").notNull(),
    /**
     * The normal project/quote generated from this intake (step 2). Set once;
     * a set value makes generation return the existing project instead of
     * creating another. `set null` so deleting the project from the
     * dashboard is never blocked by an intake pointing at it.
     */
    projectId: integer("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    quoteId: integer("quote_id").references(() => quotes.id, {
      onDelete: "set null",
    }),
    /** Claim used to stop two clicks generating at the same time. */
    generationStatus: text("generation_status")
      .$type<"idle" | "generating" | "done" | "failed">()
      .notNull()
      .default("idle"),
    generationStartedAt: timestamp("generation_started_at"),
    /** Where the scope wording came from: AI (validated) or the standard workspace text. */
    wordingSource: text("wording_source").$type<"ai" | "standard">(),
    generatedAt: timestamp("generated_at"),
    /**
     * Lumen draft creation (dashboard → draft quote). The processing stage a
     * resumable run reached, its last error, and a claim revision that is
     * bumped on every claim so a stale worker can never finish a newer run.
     * Null on intakes made through the manual Quick Quote editor.
     */
    stage: text("stage").$type<
      "received" | "reading" | "extracting" | "creating" | "done" | "failed"
    >(),
    lastError: text("last_error"),
    claimRevision: integer("claim_revision").notNull().default(0),
    payload: text("payload").notNull(),
    payloadVersion: integer("payload_version").notNull().default(1),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("quick_quote_drafts_owner_client_idx").on(
      t.ownerKey,
      t.clientRequestId,
    ),
    index("quick_quote_drafts_owner_updated_idx").on(t.ownerKey, t.updatedAt),
  ],
);

export type QuickQuoteDraft = typeof quickQuoteDrafts.$inferSelect;

// ─── AI suggestions (training data) ────────────────────────────────────────
// Every AI-drafted costing sheet, the questions it asked, what the estimator
// answered, and what they actually ended up using. The point is the PAIR: a
// suggestion on its own says nothing, but "the AI proposed 25 min/fixture and
// the estimator changed it to 40 for this customer" is exactly the signal
// needed to make future drafts match how Candela Systems really prices work.
//
// Deliberately append-only and free-form JSON: the shape of a suggestion will
// keep changing, and losing history to a migration would defeat the purpose.

export const aiSuggestions = pgTable("ai_suggestions", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /** Set once a project is actually created from this suggestion. */
  projectId: integer("project_id").references(() => projects.id),
  source: text("source")
    .$type<"intake_documents" | "lumen_proposal">()
    .notNull()
    .default("intake_documents"),
  /** The AI's own free-text label for the document(s) it read. */
  documentType: text("document_type"),
  /** JSON-stringified `string[]` of the filenames it read. */
  sourceFiles: text("source_files").notNull().default("[]"),
  /** JSON-stringified draft exactly as the AI produced it, before any edit. */
  suggestion: text("suggestion").notNull(),
  /** JSON-stringified `{ question: string; answer: string }[]`. */
  clarifications: text("clarifications").notNull().default("[]"),
  /**
   * pending   → drafted, estimator hasn't decided yet
   * applied   → pulled into the costing sheet
   * discarded → rejected
   */
  decision: text("decision")
    .$type<"pending" | "applied" | "discarded">()
    .notNull()
    .default("pending"),
  /**
   * JSON-stringified snapshot of what the estimator actually submitted, written
   * when the project is created. Compared against `suggestion` this is the
   * accepted/edited/rejected signal.
   */
  finalValue: text("final_value"),
  userName: text("user_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  decidedAt: timestamp("decided_at"),
});

export type AiSuggestion = typeof aiSuggestions.$inferSelect;
export type NewAiSuggestion = typeof aiSuggestions.$inferInsert;

export const aiSuggestionsRelations = relations(aiSuggestions, ({ one }) => ({
  project: one(projects, {
    fields: [aiSuggestions.projectId],
    references: [projects.id],
  }),
}));

// ─── Document analysis queue ───────────────────────────────────────────────

/**
 * One row per document waiting to be, or being, read by the AI.
 *
 * Why a table and not just a spinner: reading a real audit workbook is a
 * 20-60 second AI call. Holding that in a component's state means a refresh, a
 * navigation or a closed laptop loses the work with no trace, and two open tabs
 * happily read the same file twice and pay for it twice. Putting the work in
 * the database instead makes it survivable, inspectable and de-duplicated —
 * and gives the UI something concrete to report ("what is happening, and why").
 *
 * The unit of work is an **S3 key**, not a `files.id`: a document attached to
 * an unfinished intake form lives in a draft's payload and has no `files` row
 * yet, and those are exactly the documents someone most wants read.
 *
 * There is no background worker process on this stack, so jobs are drained by
 * whichever browser has the app open (see `useAnalysisQueueRunner`). That is
 * why `heartbeatAt` exists: a job whose runner vanished mid-read must be
 * reclaimable rather than stuck on "running" forever.
 */
export const analysisJobs = pgTable("analysis_jobs", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /** Set once the document belongs to a project; null while it's still a draft. */
  projectId: integer("project_id").references(() => projects.id),
  /** Set when the document has a `files` row. Null for draft attachments. */
  fileId: integer("file_id").references(() => files.id),
  /** The unit of work. Unique among unfinished jobs, so a double-click is a no-op. */
  s3Key: text("s3_key").notNull(),
  filename: text("filename").notNull(),
  status: text("status")
    .$type<"queued" | "running" | "succeeded" | "failed" | "cancelled">()
    .notNull()
    .default("queued"),
  /** 0-100. Coarse by design — the honest granularity is "which phase". */
  progress: integer("progress").notNull().default(0),
  /** Machine name of the current phase; the UI maps it to wording. */
  step: text("step")
    .$type<
      | "queued"
      | "fetching"
      | "reading"
      | "analysing"
      | "translating"
      | "done"
      | "failed"
    >()
    .notNull()
    .default("queued"),
  /** JSON `AnalysisStepEntry[]` — the timeline shown under "What's happening". */
  steps: text("steps").notNull().default("[]"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  /** JSON `SheetScanResult` for this one document, once it succeeds. */
  result: text("result"),
  /** Plain-English failure reason, shown to the estimator verbatim. */
  error: text("error"),
  /** True once someone has pulled the result into a sheet, so it stops nagging. */
  reviewedAt: timestamp("reviewed_at"),
  /** Who queued it (platform email), for owner-scoping draft documents. */
  ownerKey: text("owner_key"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  startedAt: timestamp("started_at"),
  finishedAt: timestamp("finished_at"),
  /** Refreshed while running; a stale one means the runner died. */
  heartbeatAt: timestamp("heartbeat_at"),
});

export type AnalysisJob = typeof analysisJobs.$inferSelect;
export type NewAnalysisJob = typeof analysisJobs.$inferInsert;

export const analysisJobsRelations = relations(analysisJobs, ({ one }) => ({
  project: one(projects, {
    fields: [analysisJobs.projectId],
    references: [projects.id],
  }),
  file: one(files, {
    fields: [analysisJobs.fileId],
    references: [files.id],
  }),
}));

// ─── Branding assets ───────────────────────────────────────────────────────

/**
 * Images the documents carry — the logo in the middle of the header today,
 * and whatever is asked for next.
 *
 * `role` is what the image IS ("header_logo"), and it is plain text on
 * purpose: a footer logo, a signature image or a certification badge must be
 * a new VALUE here plus a slot binding in `pricing_settings.header_fields`,
 * never a migration and never a new column. That is also why there is no
 * column describing where the image goes — position is layout configuration
 * (see `src/lib/documentHeader.ts`), not a property of the file.
 *
 * One current row per role: uploading again replaces the row and deletes the
 * object it pointed at, so a workspace can't accumulate invisible artwork.
 *
 * `width`/`height` are the artwork's intrinsic pixel size, read from the bytes
 * at upload. The PDF builder needs the real aspect ratio to fit the image into
 * its box, and a renderer must never have to guess it.
 */
export const brandingAssets = pgTable("branding_assets", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  role: text("role").notNull(),
  s3Key: text("s3_key").notNull(),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  width: integer("width").notNull().default(0),
  height: integer("height").notNull().default(0),
  uploadedAt: timestamp("uploaded_at").notNull().defaultNow(),
});

export type BrandingAsset = typeof brandingAssets.$inferSelect;
export type NewBrandingAsset = typeof brandingAssets.$inferInsert;

// ─── Demo seed runs ────────────────────────────────────────────────────────

/**
 * What one run of "Seed demo data" created, so it can be taken out again.
 *
 * ## Why a side table rather than a mark on the rows
 *
 * The obvious design is a `DEMO-` prefix on the reference code or an
 * `is_demo` column. Both are wrong here. The reference code prints at the top
 * of the customer-facing quote, and a demo whose quotes say DEMO across them
 * is a demo of the wrong product; an `is_demo` column is a field on every
 * project forever, read by nothing, that the next person has to decide about
 * when they write a query. The demo rows must be indistinguishable from real
 * ones — that is the entire point of seeding through the real intake path —
 * so the knowledge of which ones they are lives outside them.
 *
 * ## What it holds
 *
 * Just the ids, as JSON arrays. Deliberately no foreign keys: a project
 * deleted by hand from the projects list must not make this row
 * undeletable, and `removeDemoData` already tolerates an id that has gone.
 * The run row is removed once its contents are.
 */
export const demoSeedRuns = pgTable("demo_seed_runs", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  /** JSON-stringified `number[]` of `projects.id` created by this run. */
  projectIds: text("project_ids").notNull().default("[]"),
  /** JSON-stringified `number[]` of `project_drafts.id` created by this run. */
  draftIds: text("draft_ids").notNull().default("[]"),
});

export type DemoSeedRun = typeof demoSeedRuns.$inferSelect;
export type NewDemoSeedRun = typeof demoSeedRuns.$inferInsert;

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard research conversations
//
// The dashboard's Lumen chat is general research first, and its history is
// deliberately NOT `lumen_messages`: that table is the quote's and the form's
// conversations, keyed to a quote/project/draft. A research conversation may
// have no project at all, and attaching one for a while must never write into
// (or read from) those project histories.
//
// `owner_key` scopes a conversation to one person: their workspace email, or
// — when the platform can't name them — a hash of their session token, so two
// unnamed people never share a bucket. `project_id` is the CURRENT optional
// context and is set null when that project is deleted, so deleting a project
// never fails on a research conversation that once mentioned it.
// ─────────────────────────────────────────────────────────────────────────────

export const researchConversations = pgTable("research_conversations", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  ownerKey: text("owner_key").notNull(),
  ownerName: text("owner_name"),
  title: text("title"),
  projectId: integer("project_id").references(() => projects.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const researchMessages = pgTable("research_messages", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  conversationId: integer("conversation_id")
    .notNull()
    .references(() => researchConversations.id, { onDelete: "cascade" }),
  role: text("role").$type<"user" | "assistant">().notNull(),
  content: text("content").notNull(),
  /** JSON `{title, url}[]` — only links a real search actually returned. */
  sources: text("sources").notNull().default("[]"),
  /** JSON `{id, name, customer, quoteNumber}[]` when Lumen asked "which one?". */
  candidates: text("candidates").notNull().default("[]"),
  /**
   * JSON `ResearchAction` (see `@/services/ai/lumenResearch`) when this reply
   * hands off to Quick Quote, or offers to. Written by application logic
   * (`classifyQuoteIntent`), never by the model. Null for ordinary replies.
   */
  action: text("action"),
  /** The project context in force when this message was written, if any. */
  projectId: integer("project_id").references(() => projects.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const researchConversationsRelations = relations(
  researchConversations,
  ({ many, one }) => ({
    messages: many(researchMessages),
    project: one(projects, {
      fields: [researchConversations.projectId],
      references: [projects.id],
    }),
  }),
);

export const researchMessagesRelations = relations(
  researchMessages,
  ({ one }) => ({
    conversation: one(researchConversations, {
      fields: [researchMessages.conversationId],
      references: [researchConversations.id],
    }),
  }),
);

export type ResearchConversation = typeof researchConversations.$inferSelect;
export type ResearchMessage = typeof researchMessages.$inferSelect;

// ─── HTTP logs ─────────────────────────────────────────────────────────────
// One row per OUTGOING call to an external API (Claude, the AiSquared
// platform). Written only by `@/server/httpLog`, after redaction — nothing in
// here is ever a raw credential. Read only by `@/services/db/httpLogService`,
// behind the same staff gate as Prompt Config.
//
// `workspace_id` scopes every row to the workspace this app runs for; reads
// filter on it. `log_date` is the UTC date of `started_at`, stored so a day
// filter is an equality on an indexed column rather than a cast per row.
// Rows older than 30 days are pruned by the logger itself.
// ─────────────────────────────────────────────────────────────────────────────

export const httpLogs = pgTable(
  "http_logs",
  {
    id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
    workspaceId: text("workspace_id").notNull().default(""),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    logDate: date("log_date").notNull(),
    method: text("method").notNull(),
    url: text("url").notNull(),
    requestHeaders: text("request_headers").notNull().default("{}"),
    requestBody: text("request_body"),
    requestBodyTruncated: boolean("request_body_truncated")
      .notNull()
      .default(false),
    responseStatus: integer("response_status"),
    responseHeaders: text("response_headers"),
    responseBody: text("response_body"),
    responseBodyTruncated: boolean("response_body_truncated")
      .notNull()
      .default(false),
    durationMs: integer("duration_ms").notNull(),
    errorType: text("error_type"),
    errorMessage: text("error_message"),
    refId: text("ref_id"),
    module: text("module"),
    correlationId: text("correlation_id"),
  },
  (t) => [
    index("http_logs_started_at_idx").on(t.startedAt.desc(), t.id.desc()),
    index("http_logs_ref_started_idx").on(t.refId, t.startedAt.desc()),
    index("http_logs_module_started_idx").on(t.module, t.startedAt.desc()),
  ],
);

export type HttpLog = typeof httpLogs.$inferSelect;
export type NewHttpLog = typeof httpLogs.$inferInsert;

// ─── Lumen draft quotes: attachments and completeness ─────────────────────
/**
 * Files a supervisor attached in the dashboard Lumen "Create a draft quote?"
 * modal. Owner-scoped (the same hashed `uploads/quick-quote/<owner>/` folder
 * as Quick Quote photos), private, and NOT `files` rows — so they never appear
 * in workspace-wide unassigned-file listings. `projectId` is set once the
 * draft quote exists, which is what lets people who can see that quote open
 * the source documents.
 *
 * `reading` caches the parser's output keyed by (owner, sha256, parser
 * version): re-submitting the same file reuses it instead of paying for — and
 * possibly getting a different — second reading.
 */
export const lumenDraftAttachments = pgTable(
  "lumen_draft_attachments",
  {
    id: text("id").primaryKey(),
    ownerKey: text("owner_key").notNull(),
    creationRequestId: text("creation_request_id").notNull(),
    intakeId: integer("intake_id").references(() => quickQuoteDrafts.id, {
      onDelete: "set null",
    }),
    projectId: integer("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    /** The New Project form draft this file feeds, before a project exists. */
    draftId: integer("draft_id").references(() => projectDrafts.id, {
      onDelete: "set null",
    }),
    s3Key: text("s3_key").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status")
      .$type<"uploaded" | "reading" | "read" | "partial" | "failed">()
      .notNull()
      .default("uploaded"),
    error: text("error"),
    parserVersion: text("parser_version"),
    /** JSON `UploadReading` plus omissions; null until read. */
    reading: text("reading"),
    removedAt: timestamp("removed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lumen_draft_attachments_s3_key_idx").on(t.s3Key),
    index("lumen_draft_attachments_owner_request_idx").on(
      t.ownerKey,
      t.creationRequestId,
    ),
    index("lumen_draft_attachments_cache_idx").on(
      t.ownerKey,
      t.sha256,
      t.parserVersion,
    ),
    index("lumen_draft_attachments_project_idx").on(t.projectId),
    index("lumen_draft_attachments_draft_idx").on(t.draftId),
  ],
);

export type LumenDraftAttachment = typeof lumenDraftAttachments.$inferSelect;

/**
 * Completeness of a draft quote, separate from `quotes.status` (which stays
 * "draft"). One row per quote created by the Lumen draft flow; quotes
 * without a row are treated as complete, so existing quotes never become
 * incomplete because they lack this metadata.
 *
 * `issues` (JSON `DraftIssue[]`, `@/lib/draftIntake`) is the durable record of
 * missing fields, conflicts, invalid values and unread sources. Open
 * "missing" issues that target a sheet cell are the authoritative
 * unknown-value marker: the sheet must store a number there, and every reader
 * (page, totals, readiness, Lumen) treats that cell as "Not provided".
 *
 * `intakeId` is unique: one intake can produce exactly one draft quote, which
 * is the database-level guarantee against duplicate creation.
 */
export const quoteDraftStates = pgTable(
  "quote_draft_states",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /**
     * What this completeness record is about:
     *   form_draft — a New Project form draft (`draftId`), before any project;
     *   quote      — a real project + quote (`projectId`, `quoteId`).
     * Create Project moves a record from the first to the second, clearing
     * `draftId`, so deleting the spent draft never takes the record with it.
     */
    targetKind: text("target_kind")
      .$type<"form_draft" | "quote">()
      .notNull()
      .default("quote"),
    draftId: integer("draft_id").references(() => projectDrafts.id, {
      onDelete: "cascade",
    }),
    /**
     * The form draft this record started on, kept after Create Project
     * (plain integer: the draft row is deleted then). Lets a retried Create
     * Project return the project already made instead of a second one.
     */
    sourceDraftId: integer("source_draft_id"),
    projectId: integer("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    quoteId: integer("quote_id").references(() => quotes.id, {
      onDelete: "cascade",
    }),
    intakeId: integer("intake_id").references(() => quickQuoteDrafts.id, {
      onDelete: "set null",
    }),
    creationRequestId: text("creation_request_id").notNull(),
    ownerKey: text("owner_key").notNull(),
    originalRequest: text("original_request").notNull(),
    /** JSON string[]: the earlier statements the supervisor kept ticked. */
    context: text("context").notNull().default("[]"),
    issues: text("issues").notNull().default("[]"),
    /** JSON `AttachmentOutcome[]` from the creation run. */
    attachmentOutcomes: text("attachment_outcomes").notNull().default("[]"),
    /** Issue ids Lumen asked about most recently — how a reply is matched. */
    askedIssueIds: text("asked_issue_ids").notNull().default("[]"),
    revision: integer("revision").notNull().default(0),
    introSeededAt: timestamp("intro_seeded_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("quote_draft_states_project_idx").on(t.projectId),
    uniqueIndex("quote_draft_states_quote_idx").on(t.quoteId),
    uniqueIndex("quote_draft_states_intake_idx").on(t.intakeId),
    uniqueIndex("quote_draft_states_draft_idx").on(t.draftId),
    check(
      "quote_draft_states_target_check",
      sql`(${t.targetKind} = 'form_draft' AND ${t.draftId} IS NOT NULL) OR (${t.targetKind} = 'quote' AND ${t.projectId} IS NOT NULL AND ${t.quoteId} IS NOT NULL)`,
    ),
  ],
);

export type QuoteDraftState = typeof quoteDraftStates.$inferSelect;

// ─── Drawing takeoff ───────────────────────────────────────────────────────
//
// A takeoff run reads engineering drawings into PROPOSED estimate rows. Nothing
// here is priced by the app: accepted rows reach the costing sheet only through
// `applySheetOpsToProject`, and the sheet stays the owner of pricing. Every
// numeric quantity/rate column is nullable on purpose — null means UNKNOWN and
// must never be read as zero.

export type TakeoffRunStatus =
  | "queued"
  | "indexing"
  | "reading_legends"
  | "analysing_plans"
  | "building"
  | "checking"
  | "ready"
  | "partial"
  | "failed"
  /** Stopped by a configuration error (key, access, retired model). */
  | "blocked"
  | "cancelled";

export const takeoffRuns = pgTable("takeoff_runs", {
  /** Idempotency key for the integrated document reader; legacy runs stay null. */
  documentReadKey: text("document_read_key").unique(),
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /** Null while the read belongs to an unfinished draft (see `draftId`). */
  projectId: integer("project_id").references(() => projects.id),
  /** Set for reads made on a new-project form; moved to `projectId` on create. */
  draftId: integer("draft_id").references(() => projectDrafts.id, {
    onDelete: "cascade",
  }),
  /** The run this one revises; its corrections are carried forward. */
  baseRunId: integer("base_run_id"),
  status: text("status").$type<TakeoffRunStatus>().notNull().default("queued"),
  /** JSON `("electrical"|"fire_alarm"|"communications")[]`. */
  disciplines: text("disciplines").notNull().default("[]"),
  /** JSON number[] — `files.id` of the drawing PDFs. */
  drawingFileIds: text("drawing_file_ids").notNull().default("[]"),
  templateFileId: integer("template_file_id").references(() => files.id),
  rateSource: text("rate_source")
    .$type<"template" | "catalogue" | "none">()
    .notNull()
    .default("none"),
  /** JSON `TemplateImport` — tabs, column mapping, markups found. */
  templateSummary: text("template_summary"),
  parserVersion: text("parser_version").notNull(),
  model: text("model"),
  /** Labour $/hr used for labour cost; null = unknown (not priced). */
  laborRate: numeric("labor_rate", { mode: "number" }),
  /** JSON `TakeoffAdjustment[]` — markups with an explicit basis. */
  adjustments: text("adjustments").notNull().default("[]"),
  error: text("error"),
  /** JSON `TakeoffErrorInfo` for the current run-wide error (safe fields only). */
  errorDetail: text("error_detail"),
  /** JSON `TakeoffErrorInfo[]` — history of run-wide errors, newest first, capped. */
  diagnostics: text("diagnostics").notNull().default("[]"),
  /** Bumped by every review edit; an export records the revision it saw. */
  revision: integer("revision").notNull().default(0),
  /** JSON `IssueDecision[]` — estimator sheet-issue choices (reason, actor, time). */
  decisions: text("decisions").notNull().default("[]"),
  appliedAt: timestamp("applied_at"),
  appliedSheetRevision: integer("applied_sheet_revision"),
  ownerKey: text("owner_key"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  heartbeatAt: timestamp("heartbeat_at"),
});
export type TakeoffRun = typeof takeoffRuns.$inferSelect;

export const takeoffSheets = pgTable(
  "takeoff_sheets",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    runId: integer("run_id")
      .notNull()
      .references(() => takeoffRuns.id, { onDelete: "cascade" }),
    fileId: integer("file_id")
      .notNull()
      .references(() => files.id),
    fileHash: text("file_hash").notNull(),
    pageNumber: integer("page_number").notNull(),
    sheetLabel: text("sheet_label"),
    sheetKey: text("sheet_key"),
    title: text("title"),
    discipline: text("discipline"),
    kind: text("kind"),
    floor: text("floor"),
    revision: text("revision"),
    revisionDate: text("revision_date"),
    /** Building from the sheet's own drawing-number cell; null = unknown. */
    building: text("building"),
    /** Why `building` was (or was not) assigned. */
    buildingEvidence: text("building_evidence"),
    /** Verbatim drawing-number cell text as read. */
    drawingNumberField: text("drawing_number_field"),
    /** Verbatim issue/revision block lines — validated in code, not trusted. */
    issueBlockText: text("issue_block_text"),
    /** null = indexed before building/issue identity was captured (legacy). */
    identityVersion: integer("identity_version"),
    scaleText: text("scale_text"),
    scaleNone: boolean("scale_none").notNull().default(false),
    widthPt: numeric("width_pt", { mode: "number" }),
    heightPt: numeric("height_pt", { mode: "number" }),
    orientation: text("orientation"),
    /** JSON string[] — legends/schedules/notes/details seen on the sheet. */
    contents: text("contents").notNull().default("[]"),
    /** JSON string[] — other sheet labels this sheet refers to. */
    references: text("references").notNull().default("[]"),
    indexStatus: text("index_status")
      .$type<"pending" | "done" | "failed">()
      .notNull()
      .default("pending"),
    legendStatus: text("legend_status")
      .$type<"pending" | "done" | "failed" | "skipped" | "blocked">()
      .notNull()
      .default("pending"),
    planStatus: text("plan_status")
      .$type<"pending" | "done" | "failed" | "skipped" | "blocked">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    /** JSON `TakeoffErrorInfo` behind `error` (category, model, request id…). */
    errorDetail: text("error_detail"),
    /**
     * JSON `{ index?, legend?, plan? }` — for each stage that produced its
     * checkpoint: model, prompt hash, time and whether it came from cache.
     */
    provenance: text("provenance").notNull().default("{}"),
    fromCache: boolean("from_cache").notNull().default(false),
    /** Validated stage outputs — the resumable checkpoints. */
    legendResult: text("legend_result"),
    planResult: text("plan_result"),
  },
  (t) => [
    uniqueIndex("takeoff_sheets_page_idx").on(t.runId, t.fileId, t.pageNumber),
  ],
);
export type TakeoffSheet = typeof takeoffSheets.$inferSelect;

export const takeoffSymbols = pgTable("takeoff_symbols", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  sheetId: integer("sheet_id").references(() => takeoffSheets.id),
  /** Symbol or tag exactly as the drawing writes it ("F1", "SD", "HS"). */
  tag: text("tag").notNull(),
  /** Normalised tag + variant — the join key for detections. */
  symbolKey: text("symbol_key").notNull(),
  description: text("description").notNull(),
  discipline: text("discipline").notNull(),
  category: text("category"),
  manufacturer: text("manufacturer"),
  model: text("model"),
  rating: text("rating"),
  mounting: text("mounting"),
  condition: text("condition").notNull().default("new"),
  variant: text("variant"),
  notes: text("notes"),
  sourceKind: text("source_kind"),
});
export type TakeoffSymbol = typeof takeoffSymbols.$inferSelect;

export const takeoffDetections = pgTable("takeoff_detections", {
  id: text("id").primaryKey(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  sheetId: integer("sheet_id")
    .notNull()
    .references(() => takeoffSheets.id),
  symbolKey: text("symbol_key").notNull(),
  tag: text("tag"),
  discipline: text("discipline").notNull(),
  region: text("region"),
  qty: numeric("qty", { precision: 14, scale: 4, mode: "number" }),
  unit: text("unit").notNull().default("EA"),
  basis: text("basis").notNull(),
  /** JSON `{x,y,w,h}` normalised to the page, or null = page-level only. */
  locator: text("locator"),
  note: text("note"),
  reviewReason: text("review_reason"),
  /** Set when the detection was dropped (legend/detail/duplicate…). */
  excludedReason: text("excluded_reason"),
  rowId: text("row_id"),
});
export type TakeoffDetection = typeof takeoffDetections.$inferSelect;

export const takeoffRows = pgTable("takeoff_rows", {
  fixtureType: text("fixture_type"),
  itemKind: text("item_kind")
    .$type<"fixture" | "equipment">()
    .notNull()
    .default("equipment"),
  id: text("id").primaryKey(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  /** Aggregation key — [building|]discipline|symbolKey|condition (or feeder id). */
  rowKey: text("row_key").notNull(),
  /** Building of the contributing sheets; null = unknown / legacy. */
  building: text("building"),
  tab: text("tab")
    .$type<"electrical" | "fire_alarm" | "communications">()
    .notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  csi: text("csi"),
  dwg: text("dwg"),
  details: text("details"),
  description: text("description").notNull(),
  manufacturer: text("manufacturer"),
  model: text("model"),
  spec: text("spec"),
  floor: text("floor"),
  unit: text("unit").notNull().default("EA"),
  qty: numeric("qty", { precision: 14, scale: 4, mode: "number" }),
  qtyBasis: text("qty_basis").notNull(),
  /** JSON `QuantityCalc` — typed inputs; never an expression to evaluate. */
  calc: text("calc"),
  calcText: text("calc_text"),
  materialRate: numeric("material_rate", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  laborHours: numeric("labor_hours", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  rateSource: text("rate_source"),
  rateStatus: text("rate_status")
    .$type<"matched" | "ambiguous" | "unmatched" | "manual" | "placeholder">()
    .notNull()
    .default("unmatched"),
  /** JSON `RateCandidate[]` for the reviewer to choose from. */
  rateCandidates: text("rate_candidates").notNull().default("[]"),
  referenceQty: numeric("reference_qty", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  assumptions: text("assumptions"),
  /** JSON `ReviewReason[]`. */
  reviewReasons: text("review_reasons").notNull().default("[]"),
  reviewStatus: text("review_status")
    .$type<"proposed" | "accepted" | "edited" | "rejected" | "merged">()
    .notNull()
    .default("proposed"),
  mergedInto: text("merged_into"),
  /** JSON snapshot of the row as extracted — never overwritten. */
  original: text("original").notNull(),
  /** Costing-sheet row id once applied. */
  sheetRowId: text("sheet_row_id"),
  changeKind: text("change_kind").$type<
    "new" | "changed" | "unchanged" | "removed"
  >(),
  /** observed (counted/read) · calculated · assumed — never blended. */
  qtyKind: text("qty_kind")
    .$type<"observed" | "calculated" | "assumed">()
    .notNull()
    .default("observed"),
  workStatus: text("work_status")
    .$type<"new" | "existing" | "relocated" | "demolish">()
    .notNull()
    .default("new"),
  groupId: text("group_id"),
  sourceOrder: integer("source_order"),
  /** JSON `CatalogueSelection` — the reviewed library snapshot for this row. */
  catalogueMatch: text("catalogue_match"),
  csiRaw: text("csi_raw"),
  materialNotation: text("material_notation"),
  task: text("task"),
  sourceRef: text("source_ref"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type TakeoffRow = typeof takeoffRows.$inferSelect;

export const takeoffIssues = pgTable("takeoff_issues", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  severity: text("severity").$type<"blocker" | "review" | "info">().notNull(),
  message: text("message").notNull(),
  sheetId: integer("sheet_id"),
  rowId: text("row_id"),
  resolved: boolean("resolved").notNull().default(false),
});
export type TakeoffIssue = typeof takeoffIssues.$inferSelect;

export const takeoffCorrections = pgTable("takeoff_corrections", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  rowId: text("row_id").notNull(),
  action: text("action").notNull(),
  field: text("field"),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  userName: text("user_name"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type TakeoffCorrection = typeof takeoffCorrections.$inferSelect;

export const takeoffRates = pgTable("takeoff_rates", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  tab: text("tab"),
  sourceRow: integer("source_row"),
  csi: text("csi"),
  dwg: text("dwg"),
  description: text("description").notNull(),
  unit: text("unit"),
  materialRate: numeric("material_rate", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  laborHours: numeric("labor_hours", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  referenceQty: numeric("reference_qty", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  isPlaceholder: boolean("is_placeholder").notNull().default(false),
  sourceLabel: text("source_label").notNull(),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});
export type TakeoffRate = typeof takeoffRates.$inferSelect;

export const takeoffExports = pgTable("takeoff_exports", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  runRevision: integer("run_revision").notNull(),
  s3Key: text("s3_key").notNull(),
  filename: text("filename").notNull(),
  unresolvedCount: integer("unresolved_count").notNull().default(0),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type TakeoffExport = typeof takeoffExports.$inferSelect;

/** Reusable AI output, scoped to owner + project + exact bytes + config. */
export const takeoffCache = pgTable(
  "takeoff_cache",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    cacheKey: text("cache_key").notNull(),
    ownerKey: text("owner_key"),
    projectId: integer("project_id"),
    payload: text("payload").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("takeoff_cache_key_idx").on(t.cacheKey)],
);

export const takeoffRunsRelations = relations(takeoffRuns, ({ one, many }) => ({
  project: one(projects, {
    fields: [takeoffRuns.projectId],
    references: [projects.id],
  }),
  sheets: many(takeoffSheets),
  rows: many(takeoffRows),
}));
export const takeoffSheetsRelations = relations(takeoffSheets, ({ one }) => ({
  run: one(takeoffRuns, {
    fields: [takeoffSheets.runId],
    references: [takeoffRuns.id],
  }),
}));
export const takeoffRowsRelations = relations(takeoffRows, ({ one }) => ({
  run: one(takeoffRuns, {
    fields: [takeoffRows.runId],
    references: [takeoffRuns.id],
  }),
}));

export const takeoffGroups = pgTable("takeoff_groups", {
  id: text("id").primaryKey(),
  runId: integer("run_id")
    .notNull()
    .references(() => takeoffRuns.id, { onDelete: "cascade" }),
  parentId: text("parent_id"),
  tab: text("tab").notNull(),
  level: text("level").notNull(),
  kind: text("kind").notNull().default("heading"),
  code: text("code"),
  name: text("name").notNull(),
  rawText: text("raw_text"),
  sourceSheet: text("source_sheet"),
  sourceRow: integer("source_row"),
  feederFrom: text("feeder_from"),
  feederTo: text("feeder_to"),
  detail: text("detail"),
  confidence: text("confidence").notNull().default("certain"),
  origin: text("origin").notNull().default("workbook"),
  userEdited: boolean("user_edited").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─── Shared equipment & materials library ─────────────────────────────────
//
// Workspace-wide (the app has one access level). Prices and installation
// standards are separate, dated, sourced records linked to an item, so one
// item can carry several of each. A null cost / hours value means UNKNOWN —
// never zero. Projects SNAPSHOT what they use (`takeoff_rows.catalogue_match`,
// costing-sheet rows); editing the library never reprices an estimate.

export const CATALOGUE_CATEGORIES = [
  "fixture",
  "electrical_equipment",
  "fire_alarm",
  "communications",
  "wire",
  "cable",
  "conduit",
  "fitting",
  "other",
] as const;
export type CatalogueCategory = (typeof CATALOGUE_CATEGORIES)[number];

export const catalogueItems = pgTable(
  "catalogue_items",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** Stable human id, e.g. EQ-000042. Never reused. */
    code: text("code").notNull(),
    description: text("description").notNull(),
    category: text("category").$type<CatalogueCategory>().notNull(),
    discipline: text("discipline").$type<
      "electrical" | "fire_alarm" | "communications"
    >(),
    manufacturer: text("manufacturer"),
    model: text("model"),
    material: text("material"),
    size: text("size"),
    ratings: text("ratings"),
    unit: text("unit").notNull().default("EA"),
    /** JSON string[]. */
    aliases: text("aliases").notNull().default("[]"),
    active: boolean("active").notNull().default(true),
    notes: text("notes"),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("catalogue_items_code_idx").on(t.code)],
);
export type CatalogueItem = typeof catalogueItems.$inferSelect;

export type CataloguePriceStatus =
  | "approved"
  | "provisional"
  | "quote_required";

export const cataloguePrices = pgTable("catalogue_prices", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  itemId: integer("item_id")
    .notNull()
    .references(() => catalogueItems.id, { onDelete: "cascade" }),
  unit: text("unit").notNull(),
  unitCost: numeric("unit_cost", { precision: 14, scale: 4, mode: "number" }),
  currency: text("currency").notNull().default("USD"),
  supplier: text("supplier"),
  effectiveDate: date("effective_date"),
  source: text("source"),
  /** "workbook.ods › Electrical › row 34" or similar. */
  sourceRef: text("source_ref"),
  status: text("status").$type<CataloguePriceStatus>().notNull(),
  archived: boolean("archived").notNull().default(false),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type CataloguePrice = typeof cataloguePrices.$inferSelect;

export type CatalogueLaborStatus = "approved" | "provisional";

export const catalogueLabor = pgTable("catalogue_labor", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  itemId: integer("item_id")
    .notNull()
    .references(() => catalogueItems.id, { onDelete: "cascade" }),
  task: text("task").notNull().default("Install"),
  method: text("method"),
  unit: text("unit").notNull(),
  /** Labour-HOURS per unit (workbook "UNIT LAB"). Fractions kept exactly. */
  hoursPerUnit: numeric("hours_per_unit", {
    precision: 14,
    scale: 6,
    mode: "number",
  }),
  source: text("source"),
  sourceRef: text("source_ref"),
  effectiveDate: date("effective_date"),
  status: text("status").$type<CatalogueLaborStatus>().notNull(),
  archived: boolean("archived").notNull().default(false),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type CatalogueLabor = typeof catalogueLabor.$inferSelect;

export const catalogueImports = pgTable("catalogue_imports", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  /** The source workbook, kept in storage for provenance. */
  fileId: integer("file_id").references(() => files.id),
  filename: text("filename").notNull(),
  status: text("status")
    .$type<"review" | "applied" | "discarded">()
    .notNull()
    .default("review"),
  /** JSON — sheets, mapping, labour rates and markups found. */
  summary: text("summary").notNull().default("[]"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  appliedAt: timestamp("applied_at"),
});
export type CatalogueImport = typeof catalogueImports.$inferSelect;

export type ImportLineFlag =
  | "quote_placeholder"
  | "missing_price"
  | "missing_labor"
  | "missing_unit"
  | "duplicate_in_file"
  | "duplicate_in_library"
  | "uncertain_price"
  | "assumption";

export const catalogueImportLines = pgTable("catalogue_import_lines", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  importId: integer("import_id")
    .notNull()
    .references(() => catalogueImports.id, { onDelete: "cascade" }),
  sheet: text("sheet").notNull(),
  sourceRow: integer("source_row").notNull(),
  discipline: text("discipline").$type<
    "electrical" | "fire_alarm" | "communications"
  >(),
  description: text("description").notNull(),
  unit: text("unit"),
  unitCost: numeric("unit_cost", { precision: 14, scale: 4, mode: "number" }),
  hoursPerUnit: numeric("hours_per_unit", {
    precision: 14,
    scale: 6,
    mode: "number",
  }),
  /** Comparison only — never a quantity for a new takeoff. */
  historicalQty: numeric("historical_qty", {
    precision: 14,
    scale: 4,
    mode: "number",
  }),
  /** JSON ImportLineFlag[]. */
  flags: text("flags").notNull().default("[]"),
  matchItemId: integer("match_item_id").references(() => catalogueItems.id),
  decision: text("decision")
    .$type<"pending" | "create" | "link" | "skip">()
    .notNull()
    .default("pending"),
  category: text("category").$type<CatalogueCategory>(),
  appliedItemId: integer("applied_item_id"),
  sourceKey: text("source_key"),
  sortOrder: integer("sort_order"),
  divisionCode: text("division_code"),
  divisionName: text("division_name"),
  sectionCode: text("section_code"),
  sectionName: text("section_name"),
  subgroup: text("subgroup"),
  feederFrom: text("feeder_from"),
  feederTo: text("feeder_to"),
  csiRaw: text("csi_raw"),
  materialNotation: text("material_notation"),
  task: text("task"),
  notes: text("notes"),
});
export type CatalogueImportLine = typeof catalogueImportLines.$inferSelect;

/** Hourly labour rate per discipline. `projectId` null = workspace default. */
export const laborRates = pgTable(
  "labor_rates",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    discipline: text("discipline")
      .$type<"electrical" | "fire_alarm" | "communications">()
      .notNull(),
    hourlyRate: numeric("hourly_rate", {
      precision: 10,
      scale: 2,
      mode: "number",
    }).notNull(),
    source: text("source"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("labor_rates_scope_idx").on(t.projectId, t.discipline)],
);
export type LaborRate = typeof laborRates.$inferSelect;

export const catalogueItemsRelations = relations(
  catalogueItems,
  ({ many }) => ({
    prices: many(cataloguePrices),
    labor: many(catalogueLabor),
  }),
);
export const cataloguePricesRelations = relations(
  cataloguePrices,
  ({ one }) => ({
    item: one(catalogueItems, {
      fields: [cataloguePrices.itemId],
      references: [catalogueItems.id],
    }),
  }),
);
export const catalogueLaborRelations = relations(catalogueLabor, ({ one }) => ({
  item: one(catalogueItems, {
    fields: [catalogueLabor.itemId],
    references: [catalogueItems.id],
  }),
}));

// ─── Rate catalogue ────────────────────────────────────────────────────────
//
// Workspace-wide reference rates from estimating books. Read-only reference
// data (seeded once by `importRateCatalogue`); every signed-in workspace
// member sees all of it — no ownerKey. Rates are ALREADY per one unit: never
// divide by `unitsInBasis` again. Historical/sample inputs, not supplier quotes.

export type RateSourceType = "published" | "preview" | "sample";

export const rateSources = pgTable("rate_sources", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  code: text("code").notNull().unique(),
  title: text("title").notNull(),
  editionYear: integer("edition_year"),
  rateType: text("rate_type")
    .$type<RateSourceType>()
    .notNull()
    .default("sample"),
  fileName: text("file_name"),
  notes: text("notes"),
});
export type RateSource = typeof rateSources.$inferSelect;

export const rateCatalogue = pgTable(
  "rate_catalogue",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    itemCode: text("item_code").notNull().unique(),
    sourceId: integer("source_id")
      .notNull()
      .references(() => rateSources.id),
    section: text("section"),
    description: text("description").notNull(),
    unit: text("unit"),
    originalUnit: text("original_unit"),
    unitsInBasis: numeric("units_in_basis", { mode: "number" }),
    /** $ per ONE unit (already divided by unitsInBasis). */
    materialRate: numeric("material_rate", { mode: "number" }),
    /** Hours per ONE unit (already divided by unitsInBasis). */
    laborHours: numeric("labor_hours", { mode: "number" }),
    laborDollars: numeric("labor_dollars", { mode: "number" }),
    directRate: numeric("direct_rate", { mode: "number" }),
    editionYear: integer("edition_year"),
    rateType: text("rate_type").$type<RateSourceType>(),
    rateClass: text("rate_class"),
    crewCode: text("crew_code"),
    pageRef: text("page_ref"),
    assumptions: text("assumptions"),
    /** JSON of the `source_*` audit columns from the seed file. */
    sourceAudit: text("source_audit"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("rate_catalogue_source_idx").on(t.sourceId),
    index("rate_catalogue_section_idx").on(t.section),
    index("rate_catalogue_description_fts_idx").using(
      "gin",
      sql`to_tsvector('english', ${t.description})`,
    ),
  ],
);
export type RateCatalogueItem = typeof rateCatalogue.$inferSelect;

export type CrosswalkMatchClass =
  | "close"
  | "conditional"
  | "none"
  | "unreviewed";

export const rateCrosswalk = pgTable("rate_crosswalk", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  projectId: integer("project_id").references(() => projects.id, {
    onDelete: "set null",
  }),
  takeoffRowId: text("takeoff_row_id"),
  sampleDescription: text("sample_description"),
  catalogueItemId: integer("catalogue_item_id")
    .notNull()
    .references(() => rateCatalogue.id),
  matchClass: text("match_class")
    .$type<CrosswalkMatchClass>()
    .notNull()
    .default("unreviewed"),
  note: text("note"),
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at"),
});
export type RateCrosswalk = typeof rateCrosswalk.$inferSelect;

export const rateSourcesRelations = relations(rateSources, ({ many }) => ({
  items: many(rateCatalogue),
}));
export const rateCatalogueRelations = relations(
  rateCatalogue,
  ({ one, many }) => ({
    source: one(rateSources, {
      fields: [rateCatalogue.sourceId],
      references: [rateSources.id],
    }),
    crosswalks: many(rateCrosswalk),
  }),
);
export const rateCrosswalkRelations = relations(rateCrosswalk, ({ one }) => ({
  project: one(projects, {
    fields: [rateCrosswalk.projectId],
    references: [projects.id],
  }),
  item: one(rateCatalogue, {
    fields: [rateCrosswalk.catalogueItemId],
    references: [rateCatalogue.id],
  }),
}));

// ─── Lighting-fixture package takeoff ─────────────────────────────────────
// A whole bid package (folder or zip) read for LIGHTING FIXTURES only. Page
// records are the resumable checkpoints; `result` is rebuilt from them.

export type LightingTakeoffStatus =
  | "uploading"
  | "extracting"
  | "vision"
  | "trades"
  | "building"
  | "ready"
  | "failed"
  /** Reading stopped (failed/blocked/cancelled job); `resumeStatus` is the checkpoint stage. */
  | "stopped";

export const lightingTakeoffs = pgTable("lighting_takeoffs", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  status: text("status")
    .$type<LightingTakeoffStatus>()
    .notNull()
    .default("uploading"),
  /** JSON `PackageFile[]` — classification, hashes, ignored list. */
  files: text("files").notNull().default("[]"),
  /** JSON settings: versioned `TakeoffSettings` (v2) or a legacy shape, read via `adaptSettings`. */
  settings: text("settings").notNull(),
  /** JSON `TakeoffDecision[]` — estimator decisions (issue selection), with reason/actor/time. */
  decisions: text("decisions").notNull().default("[]"),
  /** Use the picture reader for pages the text layer cannot cover. */
  useVision: boolean("use_vision").notNull().default(true),
  /** JSON `LightingResult`. */
  result: text("result"),
  /** JSON string[] — intake messages (unzip, duplicates). */
  intakeLog: text("intake_log").notNull().default("[]"),
  error: text("error"),
  /** Stage to continue from when status is "stopped". */
  resumeStatus: text("resume_status").$type<LightingTakeoffStatus>(),
  /** JSON `ReadingProgress` — stage, planned/done tasks, timings. */
  progress: text("progress"),
  /** Run-level AI budget: provider attempts reserved/used so far. */
  aiCalls: integer("ai_calls").notNull().default(0),
  /** Automatic-pass attempt limit; "Continue reading" raises it. */
  aiCallLimit: integer("ai_call_limit").notNull().default(30),
  /** AI-processing deadline per pass (ms from the pass's first AI call). */
  aiDeadlineMs: integer("ai_deadline_ms").notNull().default(300000),
  aiStartedAt: timestamp("ai_started_at"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type LightingTakeoff = typeof lightingTakeoffs.$inferSelect;

export const lightingTakeoffPages = pgTable(
  "lighting_takeoff_pages",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    takeoffId: integer("takeoff_id")
      .notNull()
      .references(() => lightingTakeoffs.id, { onDelete: "cascade" }),
    fileSha: text("file_sha").notNull(),
    page: integer("page").notNull(),
    sheet: text("sheet"),
    kind: text("kind"),
    /** JSON `PageRecord`. */
    record: text("record").notNull(),
  },
  (t) => [
    uniqueIndex("lighting_takeoff_pages_idx").on(
      t.takeoffId,
      t.fileSha,
      t.page,
    ),
  ],
);
export type LightingTakeoffPage = typeof lightingTakeoffPages.$inferSelect;

export const lightingTakeoffsRelations = relations(
  lightingTakeoffs,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [lightingTakeoffs.projectId],
      references: [projects.id],
    }),
    pages: many(lightingTakeoffPages),
  }),
);
export const lightingTakeoffPagesRelations = relations(
  lightingTakeoffPages,
  ({ one }) => ({
    takeoff: one(lightingTakeoffs, {
      fields: [lightingTakeoffPages.takeoffId],
      references: [lightingTakeoffs.id],
    }),
  }),
);

// ─── Cost books (named, versioned rate sets) ─────────────────────────────
// Historical starter data such as the Lumen book: material $/unit, labour
// HOURS PER UNIT and provisional package budgets. Seed rows are immutable;
// company changes are new `cost_book_company_rates` versions.

export const costBookSets = pgTable("cost_book_sets", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  code: text("code").notNull().unique(),
  title: text("title").notNull(),
  label: text("label").notNull(),
  version: integer("version").notNull().default(1),
  sourceFileName: text("source_file_name"),
  sourceSha256: text("source_sha256"),
  rowCount: integer("row_count").notNull().default(0),
  importedBy: text("imported_by"),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
});
export type CostBookSetRow = typeof costBookSets.$inferSelect;

export const costBookEntries = pgTable(
  "cost_book_entries",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    setId: integer("set_id")
      .notNull()
      .references(() => costBookSets.id),
    key: text("key").notNull(),
    family: text("family").notNull(),
    trade: text("trade").notNull(),
    csi: text("csi"),
    description: text("description").notNull(),
    unit: text("unit").notNull(),
    unitNormalized: text("unit_normalized")
      .$type<"EA" | "FT" | "LS">()
      .notNull(),
    material: numeric("material", { mode: "number" }),
    laborHours: numeric("labor_hours", { mode: "number" }),
    package: text("package"),
    budgetEquipment: numeric("budget_equipment", { mode: "number" }),
    source: text("source"),
    notes: text("notes"),
    system: text("system").notNull(),
    action: text("action").notNull(),
    sizeLabel: text("size_label"),
    sizeKind: text("size_kind"),
    sizeOrder: numeric("size_order", { mode: "number" }),
    sourceRow: integer("source_row").notNull(),
    /** JSON of the verbatim source cells. */
    raw: text("raw").notNull(),
  },
  (t) => [uniqueIndex("cost_book_entries_set_key_idx").on(t.setId, t.key)],
);
export type CostBookEntryRow = typeof costBookEntries.$inferSelect;

export const costBookCompanyRates = pgTable(
  "cost_book_company_rates",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    setId: integer("set_id")
      .notNull()
      .references(() => costBookSets.id),
    /** Stable id across versions ("co:<seedKey>" or "custom:<slug>"). */
    rateKey: text("rate_key").notNull(),
    version: integer("version").notNull(),
    /** Seed entry this overrides; null for a custom entry. */
    seedEntryId: integer("seed_entry_id").references(() => costBookEntries.id),
    seedKey: text("seed_key"),
    description: text("description").notNull(),
    unitNormalized: text("unit_normalized")
      .$type<"EA" | "FT" | "LS">()
      .notNull(),
    system: text("system").notNull(),
    action: text("action").notNull(),
    family: text("family").notNull(),
    sizeLabel: text("size_label"),
    sizeKind: text("size_kind"),
    sizeOrder: numeric("size_order", { mode: "number" }),
    material: numeric("material", { mode: "number" }),
    laborHours: numeric("labor_hours", { mode: "number" }),
    projectId: integer("project_id").references(() => projects.id),
    author: text("author").notNull(),
    effectiveDate: text("effective_date").notNull(),
    reason: text("reason").notNull(),
    /** Estimate line it was saved from, if any. */
    fromLine: text("from_line"),
    supersededAt: timestamp("superseded_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cost_book_company_rates_key_version_idx").on(
      t.setId,
      t.rateKey,
      t.version,
    ),
  ],
);
export type CostBookCompanyRateRow = typeof costBookCompanyRates.$inferSelect;

export const projectCostBooks = pgTable("project_cost_books", {
  projectId: integer("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  setId: integer("set_id")
    .notNull()
    .references(() => costBookSets.id),
  wagePerHour: numeric("wage_per_hour", { mode: "number" }),
  selectedBy: text("selected_by"),
  selectedAt: timestamp("selected_at").notNull().defaultNow(),
});

export const costBookSetsRelations = relations(costBookSets, ({ many }) => ({
  entries: many(costBookEntries),
  companyRates: many(costBookCompanyRates),
}));
export const costBookEntriesRelations = relations(
  costBookEntries,
  ({ one }) => ({
    set: one(costBookSets, {
      fields: [costBookEntries.setId],
      references: [costBookSets.id],
    }),
  }),
);
export const costBookCompanyRatesRelations = relations(
  costBookCompanyRates,
  ({ one }) => ({
    set: one(costBookSets, {
      fields: [costBookCompanyRates.setId],
      references: [costBookSets.id],
    }),
  }),
);

// ─── Durable background jobs ─────────────────────────────────────────────
// Server-side processing that continues after the browser closes. One row
// per accepted job; steps are claimed with a lease so two workers or clients
// never run the same step at once.

export const backgroundJobs = pgTable(
  "background_jobs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind").$type<"lighting" | "general">().notNull(),
    targetId: integer("target_id").notNull(),
    projectId: integer("project_id"),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status")
      .$type<
        | "queued"
        | "running"
        | "done"
        | "partial"
        | "failed"
        | "blocked"
        | "cancelled"
      >()
      .notNull()
      .default("queued"),
    leaseOwner: text("lease_owner"),
    leaseUntil: timestamp("lease_until"),
    heartbeatAt: timestamp("heartbeat_at"),
    /** Last time a step committed progress (no-progress detection). */
    progressAt: timestamp("progress_at"),
    stepsDone: integer("steps_done").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    nextRunAt: timestamp("next_run_at").notNull().defaultNow(),
    lastMessage: text("last_message"),
    lastError: text("last_error"),
    errorKind: text("error_kind").$type<
      "transient" | "configuration" | "fatal"
    >(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("background_jobs_ready_idx").on(t.status, t.nextRunAt)],
);
export type BackgroundJob = typeof backgroundJobs.$inferSelect;

// ─── Project system scope ────────────────────────────────────────────────
// Which systems (electrical, lighting, fire alarm, communications, security,
// AV, theatrical, rigging) the estimate covers. An excluded system needs a
// recorded reason; a selected system that was not read blocks the final bid.

export const projectSystemScopes = pgTable(
  "project_system_scopes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    system: text("system").notNull(),
    included: boolean("included").notNull(),
    reason: text("reason"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("project_system_scopes_project_system_idx").on(
      t.projectId,
      t.system,
    ),
  ],
);

// ─── Editable cell inputs + change history ────────────────────────────────

/**
 * Raw user entry for an expression-enabled numeric cell. The domain column
 * (e.g. takeoff_rows.qty) keeps the evaluated NUMBER; this keeps what the
 * user typed ("1+1") so the cell can show it again. One row per cell.
 */
export const cellInputs = pgTable(
  "cell_inputs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id"),
    entityTable: text("entity_table").notNull(),
    rowId: text("row_id").notNull(),
    field: text("field").notNull(),
    rawText: text("raw_text").notNull(),
    /** Evaluated value in the STORAGE contract (0.15 for 15%). */
    evaluatedValue: numeric("evaluated_value", { mode: "number" }),
    unit: text("unit").notNull(),
    langVersion: integer("lang_version").notNull(),
    updatedByKey: text("updated_by_key"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cell_inputs_cell_uq").on(t.entityTable, t.rowId, t.field),
  ],
);

/** Optimistic-concurrency revision per editable row. */
export const editRevisions = pgTable(
  "edit_revisions",
  {
    entityTable: text("entity_table").notNull(),
    rowId: text("row_id").notNull(),
    revision: integer("revision").notNull().default(0),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("edit_revisions_row_uq").on(t.entityTable, t.rowId)],
);

/**
 * Append-only change history for editable tables. Written in the same
 * transaction as the data change. Actor is resolved from the server session
 * (or names the system/job/import source) — never from the request body.
 */
export const changeEvents = pgTable(
  "change_events",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id"),
    /** Table context, e.g. "takeoff_rows:run:12" or "cost_book:set:3". */
    scopeKey: text("scope_key").notNull(),
    entityTable: text("entity_table").notNull(),
    rowId: text("row_id").notNull(),
    /** Human row label at the time (kept for deleted rows). */
    rowLabel: text("row_label"),
    field: text("field"),
    operation: text("operation")
      .$type<"update" | "create" | "delete" | "status" | "bulk_update">()
      .notNull(),
    beforeRaw: text("before_raw"),
    afterRaw: text("after_raw"),
    /** JSON-typed values: {"n":2} / {"s":"EA"} / null (blank). */
    beforeValue: text("before_value"),
    afterValue: text("after_value"),
    unit: text("unit"),
    actorKind: text("actor_kind")
      .$type<"user" | "system" | "ai" | "import" | "rebuild">()
      .notNull(),
    /** Stable account identifier (lower-cased email) or source id. */
    actorId: text("actor_id"),
    actorName: text("actor_name"),
    actorEmail: text("actor_email"),
    /** Job / import id for non-human sources. */
    sourceRef: text("source_ref"),
    sourceRevision: integer("source_revision"),
    batchId: text("batch_id").notNull(),
    requestId: text("request_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("change_events_scope_idx").on(t.scopeKey, t.createdAt),
    index("change_events_row_idx").on(t.entityTable, t.rowId, t.createdAt),
    uniqueIndex("change_events_request_uq").on(
      t.requestId,
      t.entityTable,
      t.rowId,
      t.field,
    ),
  ],
);

export type ChangeEvent = typeof changeEvents.$inferSelect;

/**
 * Issued estimate snapshots: the fully prepared lines, settings (with the
 * selected pricing policy, rule/assembly versions and overrides) and trace,
 * frozen at issue. Later company-default or rate edits never change them;
 * the export of a snapshot rebuilds the workbook from these stored values.
 */
export const estimateSnapshots = pgTable(
  "estimate_snapshots",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    takeoffId: integer("takeoff_id").notNull(),
    label: text("label").notNull(),
    lines: text("lines").notNull(),
    settings: text("settings").notNull(),
    config: text("config").notNull(),
    trace: text("trace"),
    vendor: text("vendor"),
    requestId: text("request_id"),
    calcVersion: text("calc_version").notNull(),
    costBookRef: text("cost_book_ref"),
    baseBid: numeric("base_bid", { mode: "number" }),
    createdByKey: text("created_by_key"),
    createdByName: text("created_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("estimate_snapshots_project_idx").on(t.projectId, t.createdAt),
    uniqueIndex("estimate_snapshots_request_idx").on(t.requestId),
  ],
);
export type EstimateSnapshot = typeof estimateSnapshots.$inferSelect;

// ─── Vendor packages, suppliers, quotes, RFQs (Part 4) ────────────────────
// Additive. Quote amounts are numbers (never strings); JSON columns hold the
// reviewed coverage/normalization/allocation records. Accepted coverage is
// locked per (project, lock key) so two concurrent acceptances cannot both
// hold the same line/component or building/scope bucket.

export const vendorSuppliers = pgTable(
  "vendor_suppliers",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    workspaceKey: text("workspace_key").notNull().default("default"),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    packageTypes: text("package_types").notNull().default("[]"),
    contacts: text("contacts").notNull().default("[]"),
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    notes: text("notes"),
    preferredRank: integer("preferred_rank"),
    fictional: boolean("fictional").notNull().default(false),
    /** user | seed — seeded historical source records are never test fixtures. */
    origin: text("origin").$type<"user" | "seed">().notNull().default("user"),
    externalId: text("external_id"),
    sourceRaw: text("source_raw"),
    active: boolean("active").notNull().default(true),
    revision: integer("revision").notNull().default(1),
    createdByKey: text("created_by_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("vendor_suppliers_name_idx").on(
      t.workspaceKey,
      t.normalizedName,
    ),
  ],
);

export const vendorPackages = pgTable(
  "vendor_packages",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    packageType: text("package_type").notNull(),
    label: text("label").notNull(),
    csi: text("csi").notNull(),
    csiTitle: text("csi_title"),
    csiSource: text("csi_source").notNull().default("suggested"),
    buildings: text("buildings").notNull().default("[]"),
    scopes: text("scopes").notNull().default("[]"),
    lineIds: text("line_ids").notNull().default("[]"),
    responsibility: text("responsibility").notNull().default("{}"),
    requirements: text("requirements"),
    lifecycle: text("lifecycle")
      .$type<
        | "not_required"
        | "needs_quote"
        | "rfq_prepared"
        | "requested"
        | "received"
        | "under_review"
        | "accepted"
      >()
      .notNull()
      .default("needs_quote"),
    budget: text("budget"),
    budgetException: text("budget_exception"),
    smallFa: text("small_fa"),
    resolutions: text("resolutions").notNull().default("[]"),
    /** JSON {kind:"not_required", reason, by, at} — reviewed disposition. */
    disposition: text("disposition"),
    fictional: boolean("fictional").notNull().default(false),
    revision: integer("revision").notNull().default(1),
    createdByKey: text("created_by_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("vendor_packages_project_idx").on(t.projectId)],
);

export const vendorPackageSuppliers = pgTable(
  "vendor_package_suppliers",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    packageId: integer("package_id")
      .notNull()
      .references(() => vendorPackages.id, { onDelete: "cascade" }),
    supplierId: integer("supplier_id").references(() => vendorSuppliers.id),
    customName: text("custom_name"),
    role: text("role").$type<"preferred" | "alternate">().notNull(),
    createdByKey: text("created_by_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("vendor_package_suppliers_pkg_idx").on(t.packageId)],
);

export const vendorQuotes = pgTable(
  "vendor_quotes",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    packageId: integer("package_id")
      .notNull()
      .references(() => vendorPackages.id, { onDelete: "cascade" }),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    supplierId: integer("supplier_id").references(() => vendorSuppliers.id),
    supplierName: text("supplier_name").notNull(),
    contact: text("contact"),
    quoteGroup: text("quote_group").notNull(),
    revisionNo: integer("revision_no").notNull().default(1),
    status: text("status")
      .$type<
        | "rfq_prepared"
        | "requested"
        | "received"
        | "under_review"
        | "accepted"
        | "superseded"
        | "declined"
      >()
      .notNull()
      .default("received"),
    quoteNumber: text("quote_number"),
    quoteDate: text("quote_date"),
    validUntil: text("valid_until"),
    currency: text("currency").notNull().default("USD"),
    amount: numeric("amount", { mode: "number" }),
    amountRaw: text("amount_raw"),
    firm: boolean("firm").notNull().default(true),
    normalization: text("normalization").notNull().default("{}"),
    coverage: text("coverage").notNull().default("[]"),
    allocations: text("allocations").notNull().default("[]"),
    included: text("included"),
    excluded: text("excluded"),
    alternatives: text("alternatives"),
    vendorItems: text("vendor_items").notNull().default("[]"),
    evidence: text("evidence").notNull().default("[]"),
    subcontractTreatment: text("subcontract_treatment"),
    /** JSON ScopeFingerprint[] frozen at acceptance (null = not frozen). */
    scopeFingerprints: text("scope_fingerprints"),
    /** JSON {reason, by, at, takeoffId} of the last scope re-confirmation. */
    scopeConfirmation: text("scope_confirmation"),
    reviewerKey: text("reviewer_key"),
    decisionReason: text("decision_reason"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(1),
    createdByKey: text("created_by_key"),
    createdByName: text("created_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("vendor_quotes_pkg_idx").on(t.packageId),
    uniqueIndex("vendor_quotes_group_rev_idx").on(t.quoteGroup, t.revisionNo),
  ],
);

export const vendorCoverageLocks = pgTable(
  "vendor_coverage_locks",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    lockKey: text("lock_key").notNull(),
    quoteId: integer("quote_id")
      .notNull()
      .references(() => vendorQuotes.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("vendor_coverage_locks_key_idx").on(t.projectId, t.lockKey),
  ],
);

export const vendorEvents = pgTable(
  "vendor_events",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    requestId: text("request_id").notNull(),
    projectId: integer("project_id"),
    packageId: integer("package_id"),
    quoteId: integer("quote_id"),
    supplierId: integer("supplier_id"),
    action: text("action").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    reason: text("reason"),
    payload: text("payload"),
    actorKey: text("actor_key"),
    actorName: text("actor_name"),
    /** JSON result returned to the original request (idempotent retry). */
    result: text("result"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("vendor_events_request_idx").on(t.requestId),
    index("vendor_events_project_idx").on(t.projectId, t.createdAt),
  ],
);

export const vendorProjectSettings = pgTable("vendor_project_settings", {
  projectId: integer("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  legacySubcontracts: text("legacy_subcontracts"),
  alternateSharedCosts: text("alternate_shared_costs"),
  revision: integer("revision").notNull().default(1),
  decidedByKey: text("decided_by_key"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});

export const vendorRfqs = pgTable(
  "vendor_rfqs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    takeoffId: integer("takeoff_id"),
    packageIds: text("package_ids").notNull(),
    version: integer("version").notNull(),
    draft: boolean("draft").notNull(),
    scopeHash: text("scope_hash").notNull(),
    fileSha256: text("file_sha256").notNull(),
    rows: text("rows").notNull(),
    requestId: text("request_id"),
    fileName: text("file_name"),
    fileBase64: text("file_base64"),
    generatedAt: text("generated_at"),
    createdByKey: text("created_by_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("vendor_rfqs_project_idx").on(t.projectId),
    uniqueIndex("vendor_rfqs_project_version_idx").on(t.projectId, t.version),
  ],
);

export const vendorPackagesRelations = relations(
  vendorPackages,
  ({ many }) => ({ quotes: many(vendorQuotes) }),
);
export const vendorQuotesRelations = relations(vendorQuotes, ({ one }) => ({
  package: one(vendorPackages, {
    fields: [vendorQuotes.packageId],
    references: [vendorPackages.id],
  }),
}));
export type VendorSupplier = typeof vendorSuppliers.$inferSelect;
export type VendorPackage = typeof vendorPackages.$inferSelect;
export type VendorQuote = typeof vendorQuotes.$inferSelect;

// ─── Part 5: company knowledge, supplier preferences, company defaults ─────

/** Immutable versioned source imports (learnings.json, suppliers.json, defaults.json). */
export const companySourceImports = pgTable(
  "company_source_imports",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind")
      .$type<"learnings" | "suppliers" | "defaults">()
      .notNull(),
    sourceName: text("source_name").notNull(),
    sha256: text("sha256").notNull(),
    byteLength: integer("byte_length").notNull(),
    raw: text("raw").notNull(),
    result: text("result").notNull().default("{}"),
    actorKey: text("actor_key"),
    actorName: text("actor_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("company_source_imports_sha_idx").on(t.kind, t.sha256)],
);

/** One immutable row per historical learning record. */
export const companyKnowledgeItems = pgTable(
  "company_knowledge_items",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    importId: integer("import_id")
      .notNull()
      .references(() => companySourceImports.id),
    externalId: text("external_id").notNull(),
    position: integer("position").notNull(),
    sectionId: text("section_id").notNull(),
    sectionTitle: text("section_title").notNull(),
    sectionIntro: text("section_intro").notNull(),
    title: text("title").notNull(),
    learned: text("learned").notNull(),
    quote: text("quote").notNull(),
    source: text("source").notNull(),
    callDate: text("call_date"),
    timecode: text("timecode"),
    settingsKeys: text("settings_keys").notNull().default("[]"),
    lumenWhere: text("lumen_where"),
    lumenStatus: text("lumen_status").notNull(),
    lumenUsed: text("lumen_used").notNull(),
    raw: text("raw").notNull(),
  },
  (t) => [
    uniqueIndex("company_knowledge_items_ext_idx").on(t.importId, t.externalId),
  ],
);

/** Append-only current Candela practice versions mapped to a knowledge record. */
export const companyPractices = pgTable(
  "company_practices",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    knowledgeExternalId: text("knowledge_external_id").notNull(),
    version: integer("version").notNull(),
    status: text("status")
      .$type<"implemented" | "partial" | "not_implemented" | "background">()
      .notNull(),
    verificationScope: text("verification_scope").notNull(),
    location: text("location").notNull(),
    explanation: text("explanation").notNull(),
    linkPath: text("link_path"),
    effectiveDate: text("effective_date").notNull(),
    owner: text("owner"),
    reviewer: text("reviewer"),
    reason: text("reason").notNull(),
    requestId: text("request_id").notNull(),
    actorKey: text("actor_key"),
    actorName: text("actor_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("company_practices_ver_idx").on(
      t.knowledgeExternalId,
      t.version,
    ),
    uniqueIndex("company_practices_req_idx").on(t.requestId),
  ],
);

/** Company per-package supplier preference (distinct from project assignment). */
export const vendorSupplierPreferences = pgTable(
  "vendor_supplier_preferences",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    workspaceKey: text("workspace_key").notNull().default("default"),
    supplierId: integer("supplier_id")
      .notNull()
      .references(() => vendorSuppliers.id),
    packageType: text("package_type").notNull(),
    rank: integer("rank").notNull(),
    note: text("note"),
    origin: text("origin").$type<"user" | "seed">().notNull().default("user"),
    externalId: text("external_id"),
    sourceRaw: text("source_raw"),
    userEdited: boolean("user_edited").notNull().default(false),
    revision: integer("revision").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("vendor_supplier_prefs_idx").on(
      t.workspaceKey,
      t.packageType,
      t.supplierId,
    ),
  ],
);

/** Versioned company estimating defaults (policy / adjustments / assemblies). */
export const companyDefaultVersions = pgTable(
  "company_default_versions",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    workspaceKey: text("workspace_key").notNull().default("default"),
    version: integer("version").notNull(),
    values: text("values").notNull(),
    source: text("source").notNull(),
    reason: text("reason").notNull(),
    requestId: text("request_id").notNull(),
    actorKey: text("actor_key"),
    actorName: text("actor_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("company_default_versions_ver_idx").on(
      t.workspaceKey,
      t.version,
    ),
    uniqueIndex("company_default_versions_req_idx").on(t.requestId),
  ],
);
export type CompanyKnowledgeItem = typeof companyKnowledgeItems.$inferSelect;
export type CompanyPractice = typeof companyPractices.$inferSelect;

// ─── Workbook cell edits on a takeoff estimate (quantity / rate history) ────

/**
 * One saved edit of an estimate line's quantity or rate in the workbook.
 * Append-only: the latest row per (takeoff, line, field) applies; earlier
 * rows are the cell history (who, when, old → new expression and value).
 */
export const takeoffLineEdits = pgTable(
  "takeoff_line_edits",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    takeoffId: integer("takeoff_id")
      .notNull()
      .references(() => lightingTakeoffs.id, { onDelete: "cascade" }),
    lineId: text("line_id").notNull(),
    field: text("field")
      .$type<"qty" | "materialRate" | "hoursPerUnit">()
      .notNull(),
    /** Exactly what was typed ("1+1"); "" = cleared back to the reader value. */
    expression: text("expression").notNull(),
    /** Evaluated value (numeric text, exact); null = blank / reverted. */
    value: numeric("value"),
    prevExpression: text("prev_expression"),
    prevValue: numeric("prev_value"),
    actor: text("actor"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("takeoff_line_edits_takeoff_idx").on(t.takeoffId, t.lineId)],
);
export type TakeoffLineEdit = typeof takeoffLineEdits.$inferSelect;
