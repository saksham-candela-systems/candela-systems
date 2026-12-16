/**
 * src/lib/fieldHelp.ts
 *
 * Plain-English explanations for the terms used around the app.
 *
 * Several headings on the intake form and the quote are estimating jargon
 * ("Grid Subtotal", "Material Sell", "Simple Payback") or are calculated from
 * other fields in a way that isn't visible on screen. Each one gets a short
 * sentence here saying what it means and, where it's a calculated number, the
 * arithmetic behind it.
 *
 * Kept in one file on purpose: the same term shows up on the form, on the
 * costing sheet and on the quote, and it must read the same way in all three.
 * Wording changes are a one-line edit here, not a hunt through the routes.
 */

import {
  CALCULATED_COLUMN_NOTE,
  isCalculatedColumn,
  type SheetColumn,
  type SheetColumnRole,
} from "@/lib/sheetColumns";

// ---------------------------------------------------------------------------
// Project intake form
// ---------------------------------------------------------------------------

export const FIELD_HELP = {
  // ── Pricing setup ──────────────────────────────────────────────────────
  internalLaborRate:
    "What an hour of your own crew's time costs you, all-in. The sheet uses it to turn each fixture's labor minutes into dollars: minutes ÷ 60 × this rate.",
  materialMode:
    "Who supplies the materials on this job. Material Supply + Labor prices both; Labor Only prices your crew's time and ignores every material cost and markup; Mix is for jobs where you supply some of it.",
  incentivesEnabled:
    "Turn on when a utility rebate or efficiency program will pay part of this job. It reveals the rebate fields below and adds an Incentive/fixture column to the costing sheet.",
  incentiveAmount:
    "What the programme is expected to pay on this job as a whole. Saved with the project, carried into a copy, and available to Lumen in chat.\n\nIT DOES NOT CHANGE THE TOTAL YET. Whether a whole-job figure should stand in for the per-watt rebate, replace it or cap it hasn't been decided, and each answer gives a different quote — so nothing deducts it until it has.\n\nFor a rebate that does reach the quote today, set this project's $/watt rate below, or use the sheet's Incentive/fixture column.",
  incentiveProgramName:
    "Which rebate programme this job is going through, e.g. \u201cComEd DI&T Custom\u201d. Saved with the project and available to Lumen in chat.\n\nIt is not printed on the quote yet: the intention is that it names the incentive row in place of the standard \u201cComEd Incentive\u201d label, once the whole-job amount above is part of the pricing.",

  // ── Customer-facing details printed on the quote ───────────────────────
  contactPerson:
    "Who at the customer this quote is addressed to. Printed in the Project Information block.",
  contactEmail:
    "The CUSTOMER's email, printed on the quote. Not the same as the estimator email in the letterhead — that one is whoever wrote the estimate.",
  buildingType:
    "What kind of building this is (office, warehouse, retail…). Printed on the quote, and it's what makes one job comparable with another later.",
  utilityCompany:
    "The utility serving this site. Printed on the quote; it's the programme any rebate would be claimed through.",
  scopeLine:
    "One line describing the job, printed under Project Information. Separate from the Scope of Work narrative on the quote itself.",

  // ── This project's own energy and incentive rates ──────────────────────
  projectRates:
    "Energy and incentive rates for THIS job. Rates belong to the site and its utility rather than to the company, so a different tariff, shift pattern or rebate programme can be set here without touching any other quote. Leave a field blank to use the workspace default from Settings.",
  energyRatePerKwh:
    "What this site pays for electricity, in dollars per kWh. Drives the annual bill saving and the simple payback. Blank uses the workspace default.",
  annualOperatingHours:
    "How many hours a year these lights are actually on. A two-shift warehouse and a nine-to-five office produce very different savings from the same fixtures. Blank uses the workspace default.",
  incentivePerWatt:
    "What this site's utility pays per watt reduced. Drives the rebate credited on the quote and the Made-in-Illinois bonus. Blank uses the workspace default.\n\nLike the per-fixture rebate, it changes no unit price and no line total: it is subtracted from the project subtotal (net = subtotal − incentives − bonus). It is zero on a labor-only job.",

  // ── Sales tax ──────────────────────────────────────────────────────────
  salesTaxPct:
    "Optional sales tax on this job, as a percentage — enter 10.5 for 10.5%. Leave blank (or 0) and the quote prints exactly as it does today, with no tax row at all.\n\nCharged on the investment AFTER incentives and the Made-in-Illinois bonus: tax = (subtotal − incentives − bonus) × rate. The quote then shows Investment before tax, Sales tax and Total investment including tax, and the deposit is taken from the tax-inclusive total.\n\nIt is a job-level charge, so it never touches a fixture price, an operating cost or the margin. There is no automatic rate lookup — this is the rate you enter.",

  itemSalesTax:
    "Item-level sales tax: each row's material selling amount × its own rate (project default, custom or none), plus budgets and extra items at the default rate. Each amount is rounded to the cent and the total is their sum. Worked out before incentives and the bonus, which are deducted afterwards on the quote.",

  // ── Overall budgets ────────────────────────────────────────────────────
  budgets:
    "Job-wide costs that aren't tied to any one fixture. Each becomes its own line on the quote and is added on top of the costing sheet's subtotal.",
  equipmentBudget:
    "Lifts, scaffolding, boom rental and the like — anything hired for the job as a whole rather than per fixture. Delivery, pickup and fuel belong here too.",
  dumpsterBudget:
    "Skip/dumpster hire and disposal for the old fixtures and packaging pulled off this job.",
  sampleBudget:
    "Cost of the sample fixtures supplied for the customer to approve before the full order — spent whether or not the job goes ahead.",
  miscCostsBudget:
    "Anything job-wide that doesn't fit the other three: permits, parking, storage, deliveries. Use the note to say what it covers.",
  additionalItems:
    "Any other job-wide cost you want on the quote as its own line. Each one becomes a separate charge, so name it the way the customer should read it.",

  // ── File upload / notes ────────────────────────────────────────────────
  fileUpload:
    "Audits, spreadsheets, photos or supplier quotes for this job. They stay attached to the project and appear under Audits & Files — customers never see them.",

  // ── Totals bar ─────────────────────────────────────────────────────────
  fixtureQty:
    "How many individual fixtures this job covers — the Qty column of every row on the costing sheet added together.",
  totalLabour:
    "Install time for the whole job: each row's Labor Min/fixture multiplied by its Qty, added up.\n\nShown here rather than at the foot of the Labor Min/fixture column, because that column is per fixture and this figure is not — hover it for the exact number of minutes.",
  gridSubtotal:
    "Everything priced on the costing sheet: each row's Subtotal added together. Job-wide budgets are NOT in this figure.",
  budgetsTotal:
    "The four overall budgets (equipment, dumpster, sample, misc.) plus every additional item, added together.",
  estimatedTotal:
    "What the job comes to before any rebate: Grid Subtotal + Budgets & Items. Incentives are credited against it on the quote itself.",

  // ── Costing sheet footer ───────────────────────────────────────────────
  columnTotals:
    "Totals for every line on the sheet.\n\nColumns holding a per-fixture amount of money (labor, material, misc., recycling) are multiplied by that line's Qty first, so these are what the job costs — not the sum of the rates typed in.\n\nSome columns have no total, because the sum would not mean what the heading says: Markup % (adding percentages is meaningless), Labor Min/fixture (the job's total minutes are not minutes per fixture — see Total labour below the sheet) and Unit Price (its total is the fixture subtotal, which the Subtotal column already shows).",
} as const satisfies Record<string, string>;

// ---------------------------------------------------------------------------
// Job Costing sheet columns
// ---------------------------------------------------------------------------

/**
 * Keyed by the column's ROLE, not its label — a column can be renamed to
 * anything and must keep the right explanation.
 */
export const ROLE_HELP: Record<SheetColumnRole, string> = {
  description:
    "What is up there today — the fixture being replaced or worked on. This is the description the customer reads on the quote.",
  ledRetrofit:
    "What is going up in its place: the lamp, kit or fixture you're proposing. Shown next to the existing fixture on the quote.",
  notes:
    "The audit note for this line — the detail that decides how it is priced, such as whether it takes an LED kit or just an LED lamp.\n\nThis is the Notes column of an audit spreadsheet: paste it in with the rest of the sheet. It is internal — it appears on the detailed quote and PDF, never on the customer's one-page summary.\n\nThe note icon at the end of the row edits the same note in a bigger box.",
  qty: "How many of this fixture the job covers. Every money column on the row is per fixture, so this is what multiplies them into the line total.",
  wattsBefore:
    "What one existing fixture draws today, in watts.\n\nThis and Watts After are what the quote's load reduction, annual energy saving and per-watt incentive are worked out from.\n\nLeave it blank if nobody has measured it — blank means unknown, and the quote says the wattage is missing rather than claiming there is no saving.",
  wattsAfter:
    "What one fixture will draw after the retrofit, in watts.\n\nEnter 0 for a fixture being removed or delamped — that is a real answer and counts as a full reduction. Leave it blank only if the figure isn't known yet.",
  recyclingCost:
    "What it costs to take away and recycle one fixture's lamps and ballasts. Added into the unit price, and shown on the quote as part of Equipment & Recycling.",
  laborMinutes:
    "How long one fixture takes a technician, in minutes — access, removal, install and clean-up. Priced at the project's internal labor rate.",
  laborCost:
    "What the labor on one fixture costs you: Labor Min/fixture ÷ 60 × the project's Internal Labor Rate.",
  materialCost:
    "What you pay your supplier for one fixture's materials — before any markup. Ignored on Labor Only jobs.\n\nNot the price you are charging for it. The sheet works that out in the Material Sell column, and the quote charges that figure. Pasting an already-marked-up price in here applies the markup a second time, and both the sheet and the quote will agree on the wrong number.",
  markupPct:
    'How much is added to this row\'s material cost to reach the price charged. 15 means the material is sold at 115% of what it cost you.\n\n0 means no markup at all — the material is charged at cost. There is no way to type "use the workspace default" here; whatever this cell says is what the quote charges.',
  materialSell:
    "What one fixture's materials are sold to the customer for: the material cost × (1 + Markup % ÷ 100). Calculated, not typed — and this is the figure the quote's Materials total is built from. The difference between it and the material cost is your margin.",
  miscCost:
    "Any extra cost carried by each individual fixture — a mounting kit, a sensor, a small part. Added straight into the unit price.",
  incentivePerFixture:
    "The rebate expected for one fixture, multiplied by Qty.\n\nIt does NOT come off this row's unit price or line total — those stay the full price of the work. It is subtracted from the project subtotal at the bottom of the quote, alongside the $/watt rebate (net = subtotal − incentives − bonus), so the fixture schedule keeps showing what the job costs and the rebates are shown as credits against it.\n\nUnlike the $/watt rate, this applies on a labor-only job too.",
  unitPrice:
    "The full price of a single fixture, installed: Labor $/fixture + Material Sell + Recycling/ea + Misc/fixture.",
  subtotal:
    "What this row comes to in total, BEFORE sales tax: Unit Price × Qty. Every row's subtotal added together is the Grid Subtotal at the bottom of the page.",
  taxRate:
    "How this row is taxed: Default uses the project's Default sales tax %, a custom rate (type 5 or 8.25) applies only to this row, and No tax applies 0%. Type, paste or fill-drag values, or right-click selected rows to set several at once.\n\nOnly the row's material selling amount (material cost × (1 + markup) × qty) is taxed — labor, misc and recycling are not.",
  taxAmount:
    "Sales tax on this row: material selling amount × the row's rate, rounded to the cent. The row taxes add up exactly to the sales tax total. Incentives are deducted after tax.",
};

/** The explanation shown on a column heading, whatever the column is. */
export function columnHelpText(column: SheetColumn): string {
  // A calculated column leads with the fact that it cannot be typed into.
  // Taken from the registry (`isCalculatedColumn`), never from a list kept
  // in a component, so a renamed or user-made formula column says it too.
  const prefix = isCalculatedColumn(column)
    ? `${CALCULATED_COLUMN_NOTE}\n\n`
    : "";
  if (column.role) {
    const base = ROLE_HELP[column.role];
    // A rewritten formula overrides the standard arithmetic, so say what is
    // actually being calculated rather than what normally would be.
    if (column.type === "formula" && column.formula) {
      return `${prefix}${base}\n\nCalculated as: ${column.formula}`;
    }
    return `${prefix}${base}`;
  }
  if (column.type === "formula") {
    return column.formula
      ? `${prefix}Your own calculated column. Worked out as: ${column.formula}`
      : `${prefix}Your own calculated column. No formula set yet — open the gear to add one.`;
  }
  return "Your own column. It is kept with the project and listed on the quote's internal detail sheet.";
}

// ---------------------------------------------------------------------------
// Quote document
// ---------------------------------------------------------------------------

export const QUOTE_HELP = {
  materials:
    "What all the materials on this job are being sold for — every fixture's material price after markup, added together.",
  labor:
    "The total cost of your crew's time across every fixture: each row's labor minutes priced at the internal labor rate.",
  equipmentAndRecycling:
    "Job-wide costs charged on top of the fixtures: lift/dumpster/sample and other budgets, plus any recycling or disposal, net of credits and returns.",
  subtotal:
    "The whole job before any rebate is taken off: materials + labor + per-fixture extras + equipment and recycling.",
  incentive:
    "The utility rebate earned from the load this job takes off the building: watts reduced × the rate per watt. Rebates typed per fixture on the costing grid are a separate row — this one is only the watt-based part, which is also the only part the Made-in-IL bonus is calculated from.",
  perFixtureIncentive:
    "Rebates entered per fixture on the costing grid, multiplied by each line's quantity. Credited on top of the watt-based utility rebate, and unlike that one it still applies on a labor-only job.",
  bonus:
    "An extra credit for using qualifying Illinois-made product, calculated as a percentage of the watt-based utility rebate only — not of the per-fixture rebates.",
  preTaxNet:
    "The subtotal with every incentive and bonus taken off, before sales tax. This is the figure the sales tax is charged on, and it only appears when a rate has been entered.",
  net: "What the customer actually pays: the subtotal with every incentive and bonus taken off, plus sales tax where a rate has been entered. This is the headline number on the quote, and the deposit is a percentage of it.",
  deposit:
    "The share of the net figure due up front, before work is scheduled. The percentage comes from Settings.",
  materialMargin:
    "The dollars you keep on materials: what they were sold for, less what they cost you. Internal only — never shown to the customer.",
  markupPct:
    "Those dollars as a percentage of what the materials COST you — the markup, the same figure as the Markup % on the costing sheet.\n\nNot the margin on the sale price, which is always the smaller number: a 15% markup keeps 13.0% of the material price. Compared against the markup target beside it; it turns red when it falls short.",
  markupTarget:
    "The lowest material markup this job should be written at — a percentage of cost, so it compares directly with the Markup % on the costing sheet. Set per project; anything under it is flagged in red.",
  fixtureCount:
    "How many individual fixtures this quote covers, across every line.",
  loadReduction:
    "How much electrical load the building stops drawing once the work is done: the old fixtures' wattage less the new, across every fixture.",
  projectModel:
    "How the job is being sold. Turnkey means you supply materials and labor and the rebate is claimed through you; Labor Only prices your crew's time alone.",
  connectedLoadReduced:
    "The drop in electrical demand once every fixture is changed — old watts less new watts, added up. It's what the utility rebate is calculated from.",
  energySavedPerYear:
    "The electricity the building stops using in a year: the load reduction multiplied by the annual operating hours set in Settings.",
  billSavingsPerYear:
    "What that saved electricity is worth in a year, at the cost per kWh in Settings.",
  simplePayback:
    "How long the job takes to pay for itself: what the customer pays after incentives, divided by the yearly bill saving. It ignores interest and future price rises — hence \u201csimple\u201d.",
} as const satisfies Record<string, string>;
