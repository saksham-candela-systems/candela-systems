/**
 * src/lib/demoWorkspace.ts
 *
 * The demo workspace, written out by hand.
 *
 * ## Why these are fixtures and not a generator
 *
 * A demo has to look identical every time it is shown. Randomised data means
 * the number somebody pointed at last week is a different number today, the
 * charts change shape between rehearsal and the meeting, and a screenshot
 * stops matching the app. It also means a reviewer who wants to change one
 * price has to read a generator first. So: twelve projects, three drafts and
 * one settings block, typed out, with the arithmetic left to the app.
 *
 * ## Sheet-first authoring
 *
 * Each project is authored as the COSTING SHEET the estimator would have
 * filled in, and `intakePayloadFor` derives the `ProjectIntakePayload` from
 * it. One definition of the rows, so the payload's `lineItems` (which is what
 * `fixtureCount` is counted from) and the `intakeSnapshot` (which is what the
 * line items are actually projected from) can never disagree. The payload is
 * exposed on every fixture as a real `ProjectIntakePayload`, so the compiler
 * is the first reviewer: a field added to the intake form breaks this file.
 *
 * ## Dates are offsets, never absolute
 *
 * Every date here is "N days ago" or "N days from now", resolved at seed
 * time. A workspace seeded in March and demoed in June still has a five-month
 * trend line, a quote expiring next week and an undecided one that has been
 * sitting for forty days. Absolute dates rot the moment the demo is not given
 * on the day it was written.
 *
 * ## Money is chosen so the charts read
 *
 * Roughly $9k to $180k of stored grand total, and deliberately no outlier. A
 * single $2m project makes every other bar in the estimator chart one pixel
 * tall, which is a worse demo than slightly implausible numbers would be. The
 * wattage reductions and the per-project `$/W` overrides are set together for
 * the same reason: at the workspace default of $0.80/W a big industrial watt
 * reduction earns an incentive larger than the job, so the large jobs carry
 * the lower program rates they would really be quoted at.
 *
 * ## Every identity in here is invented
 *
 * This file is seeded into real workspaces and the app emails quotes, so a
 * fixture that carried a real address could put a demo quote in a stranger's
 * inbox. Nothing here belongs to anybody: email domains are the reserved
 * `example.com` / `.example` names from RFC 2606, which can never be
 * registered; phone numbers are in the 555-0100 to 555-0199 range reserved
 * for fiction; the companies, people and streets are made up. Cities and
 * postcodes are real, because a city is a place rather than an identity and
 * the demo reads better for it.
 *
 * `src/lib/__tests__/demoWorkspace.test.ts` enforces all of that, denylist
 * included. Read it before putting a name in this file.
 *
 * Pure. No database, no React, no dates resolved at import time.
 */

import type { SheetColumn, SheetColumnRole } from "@/lib/sheetColumns";
import { defaultSheetColumns } from "@/lib/sheetColumns";
import type {
  DraftAdditionalItem,
  DraftCustomColumn,
  DraftGridRow,
  DraftPayload,
} from "@/services/db/draftService";
import type { ProjectIntakePayload } from "@/services/db/projectIntakeService";
import type {
  AuditSource,
  ProjectStatus,
  QuoteOutcome,
} from "@/lib/managerReport";

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export type DemoEstimator = { name: string; email: string };

/**
 * The three estimators, with deliberately uneven workloads.
 *
 * Dana carries five jobs, Marcus and Avery three each, and one project is
 * left with nobody on it. That last one is not an oversight: the Manager View
 * reports "Unassigned" as a real row, and a demo where every project has an
 * owner never shows that the app can tell you when one doesn't.
 *
 * Invented people on the demo company's own reserved domain. Not staff, not
 * customers, not anybody.
 */
export const DEMO_ESTIMATORS = {
  dana: {
    name: "Dana Whitfield",
    email: "dana.whitfield@example.com",
  },
  marcus: {
    name: "Marcus Hale",
    email: "marcus.hale@example.com",
  },
  avery: {
    name: "Avery Sandoval",
    email: "avery.sandoval@example.com",
  },
} as const satisfies Record<string, DemoEstimator>;

// ---------------------------------------------------------------------------
// The utility and its incentive programme
// ---------------------------------------------------------------------------

/**
 * The utility the demo buys power from, and the programme its incentives are
 * quoted under.
 *
 * Both are deliberately generic. Naming a real utility in a demo shown to
 * other prospects implies a relationship with one, and the quote prints the
 * programme name on the customer's copy. Set these two strings to run the
 * demo against whatever a particular audience expects to see.
 */
export const DEMO_UTILITY = "State Electric Utility";
export const DEMO_INCENTIVE_PROGRAM = {
  standard: "State Utility Rebate — Standard Lighting",
  custom: "State Utility Rebate — Custom Lighting",
  customCapped: "State Utility Rebate — Custom, capped",
  smallBusiness: "State Utility Rebate — Small Business",
} as const;

// ---------------------------------------------------------------------------
// Workspace settings
// ---------------------------------------------------------------------------

/**
 * The `pricing_settings` singleton the demo runs on.
 *
 * An invented contractor and the rates it quotes at. Every part of the
 * letterhead is unreachable on purpose — a reserved `example.com` address and
 * website, and a 555-01xx phone number — because this block overwrites the
 * workspace's real company details and then prints at the top of every demo
 * quote. A fake business on a real phone line is worse than no demo at all.
 *
 * `headerFields` is left to the seeder, which serialises the standard header
 * list through `@/lib/documentHeader` rather than duplicating its JSON shape
 * here.
 *
 * The branding logo is deliberately absent. It needs an object in S3, and a
 * header with a broken image in it is a worse demo than a header with no
 * image — the card says so, and says where to upload one afterwards.
 */
export const DEMO_SETTINGS = {
  materialMarkupPct: "0.1500",
  laborBilledRate: "98.00",
  laborLoadedCost: "41.00",
  depositPct: "0.3000",
  minutesPerFixture: 25,
  crewProductivity: 19,
  incentivePerWatt: "0.8000",
  energyRatePerKwh: "0.12300",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1000",
  companyName: "Steller Lighting",
  companyAddressLine1: "2200 Carlisle Avenue",
  companyAddressLine2: "Chicago, IL 60630",
  companyPhone: "(312) 555-0142",
  companyEmail: "estimating@example.com",
  companyWebsite: "www.example.com",
} as const;

// ---------------------------------------------------------------------------
// The authoring shapes
// ---------------------------------------------------------------------------

/**
 * One row of a costing sheet, with the fields nobody fills in most of the
 * time left optional.
 *
 * `wattsBefore` / `wattsAfter` are required and nullable rather than
 * optional, because on this sheet a missing wattage is a statement — the
 * quote prices its incentive at zero and the Manager View counts it — and a
 * fixture that just wasn't typed out must look different from one nobody
 * measured. Westbrook Fieldhouse has a null pair on purpose.
 */
export type DemoRow = {
  description: string;
  ledRetrofit: string;
  qty: number;
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutes: number;
  materialCost: number;
  markupPct: number;
  miscCost?: number;
  recyclingCost?: number;
  incentivePerFixture?: number;
  customFields?: Record<string, string>;
  notes?: string;
};

export type DemoBudget = { amount: number; notes: string };

/** A rate this job quotes at instead of the workspace default. */
export type DemoRateOverrides = {
  energyRatePerKwh?: number;
  annualOperatingHours?: number;
  incentivePerWatt?: number;
};

/** A version of the quote to take once it has been created. */
export type DemoSnapshot = { label: string };

export type DemoChatMessage = {
  role: "user" | "assistant";
  content: string;
  daysAgo: number;
};

/**
 * A staged AI change, expressed against the sheet rather than the database.
 *
 * `rowIndex` is 1-based into this project's `rows`. The seeder resolves it to
 * the real `line_items.id` after the project exists, because a fixture cannot
 * know an id that the intake path has not handed out yet.
 */
export type DemoPendingOp = {
  rowIndex: number;
  field: "qty" | "laborCostPer" | "materialCostPer" | "recyclingCostPer";
  oldValue: number;
  newValue: number;
};

export type DemoPendingProposal = {
  instruction: string;
  summary: string;
  createdBy: string;
  daysAgo: number;
  ops: DemoPendingOp[];
};

export type DemoApproval = {
  resolution: "pending" | "approved" | "changes";
  flaggedBy: string;
  note: string;
  createdDaysAgo: number;
  /** Only for a resolved one. */
  resolvedDaysAgo?: number;
};

export type DemoOutcome = {
  outcome: QuoteOutcome;
  /** An id from `LOSS_REASONS`, or null when the outcome isn't a loss. */
  reasonId: string | null;
  note: string;
  decidedDaysAgo: number;
};

/** One line of the audit log — a change somebody made, and when. */
export type DemoAuditEntry = {
  daysAgo: number;
  source: AuditSource;
  by: DemoEstimator;
  opType: string;
  description: string;
  instruction?: string;
  field?: string;
  oldValue?: string;
  newValue?: string;
};

export type DemoProjectSpec = {
  /** Stable key, used for row ids and by the tests. Never shown to anyone. */
  key: string;
  /** What this project is in the demo FOR. Read by the card and the tests. */
  purpose: string;

  projectName: string;
  customer: string;
  address: string;
  buildingUnit?: string;
  city: string;
  postalCode: string;
  contactPerson: string;
  contactEmail: string;
  buildingType: string;
  utilityCompany: string;
  scope: string;
  note: string;

  /** Null leaves the project unassigned — exactly one does. */
  estimator: DemoEstimator | null;
  internalLaborRate: number;
  materialMode: "material_supply" | "labor_only" | "mix";
  incentives: { amount: number; programName: string } | null;
  rates?: DemoRateOverrides;
  /** Markup this job is supposed to hit, as a decimal. */
  marginTargetPct?: string;

  budgets?: Partial<
    Record<"equipment" | "dumpster" | "sample" | "misc", DemoBudget>
  >;
  additionalItems?: { label: string; amount: number; notes?: string }[];
  /** Columns beyond the standard fifteen. */
  extraColumns?: DraftCustomColumn[];
  /** A seeded formula this sheet rewrote. */
  formulaOverrides?: { role: SheetColumnRole; formula: string }[];
  rows: DemoRow[];

  // ── Everything the intake path cannot express ──────────────────────────
  createdDaysAgo: number;
  projectStatus: ProjectStatus;
  quoteStatus: "draft" | "flagged" | "sent";
  sentDaysAgo?: number;
  /** Quote expiry. Positive = in the future, negative = already expired. */
  validUntilInDays: number;
  outcome?: DemoOutcome;
  approval?: DemoApproval;
  snapshots?: DemoSnapshot[];
  chat?: DemoChatMessage[];
  pendingProposal?: DemoPendingProposal;
  audit: DemoAuditEntry[];
};

/** A spec plus the payload derived from it. */
export type DemoProject = DemoProjectSpec & {
  /** The sheet, exactly as the intake form would have saved it. */
  sheet: DraftPayload;
  /** What gets handed to `createProjectFromIntake`. */
  payload: ProjectIntakePayload;
};

// ---------------------------------------------------------------------------
// Deriving the sheet and the payload
// ---------------------------------------------------------------------------

/**
 * The sheet's columns: the standard fifteen, with this project's own
 * rewrites and additions applied.
 *
 * Built from `defaultSheetColumns()` rather than listed here so a column
 * added to the app arrives in every demo sheet automatically — the
 * alternative is a fixture file that silently seeds last release's sheet.
 */
function columnsFor(spec: DemoProjectSpec): DraftCustomColumn[] {
  const base: SheetColumn[] = defaultSheetColumns().map((col) => {
    const rewrite = spec.formulaOverrides?.find((f) => f.role === col.role);
    return rewrite ? { ...col, formula: rewrite.formula } : { ...col };
  });
  const all = [...base, ...(spec.extraColumns ?? [])];
  return all.map((col) => ({
    key: col.key,
    label: col.label,
    type: col.type,
    formula: col.formula,
    format: col.format,
    ...(col.role ? { role: col.role } : {}),
    ...(col.width ? { width: col.width } : {}),
  }));
}

/** Row ids are derived from the project key, so they are stable across seeds. */
export function demoRowId(projectKey: string, index: number): string {
  return `row-${projectKey}-${index + 1}`;
}

export function demoItemId(projectKey: string, index: number): string {
  return `item-${projectKey}-${index + 1}`;
}

function gridRows(spec: DemoProjectSpec): DraftGridRow[] {
  return spec.rows.map((row, i) => ({
    id: demoRowId(spec.key, i),
    description: row.description,
    ledRetrofit: row.ledRetrofit,
    qty: row.qty,
    wattsBefore: row.wattsBefore,
    wattsAfter: row.wattsAfter,
    laborMinutes: row.laborMinutes,
    materialCost: row.materialCost,
    markupPct: row.markupPct,
    miscCost: row.miscCost ?? 0,
    recyclingCost: row.recyclingCost ?? 0,
    incentivePerFixture: row.incentivePerFixture ?? 0,
    customFields: row.customFields ?? {},
    notes: row.notes ?? "",
  }));
}

function additionalItems(spec: DemoProjectSpec): DraftAdditionalItem[] {
  return (spec.additionalItems ?? []).map((item, i) => ({
    id: demoItemId(spec.key, i),
    label: item.label,
    amount: item.amount,
    notes: item.notes ?? "",
  }));
}

/** The form state this project would have been created from. */
export function sheetFor(spec: DemoProjectSpec): DraftPayload {
  const budgets = spec.budgets ?? {};
  return {
    projectName: spec.projectName,
    customer: spec.customer,
    estimatorName: spec.estimator?.name ?? "",
    estimatorEmail: spec.estimator?.email ?? "",
    address: spec.address,
    buildingUnit: spec.buildingUnit ?? "",
    city: spec.city,
    state: "IL",
    postalCode: spec.postalCode,
    country: "United States",
    contactPerson: spec.contactPerson,
    contactEmail: spec.contactEmail,
    buildingType: spec.buildingType,
    utilityCompany: spec.utilityCompany,
    scope: spec.scope,
    internalLaborRate: spec.internalLaborRate,
    materialMode: spec.materialMode,
    incentivesEnabled: spec.incentives !== null,
    incentiveAmount: spec.incentives?.amount ?? 0,
    incentiveProgramName: spec.incentives?.programName ?? "",
    energyRatePerKwh: spec.rates?.energyRatePerKwh ?? null,
    annualOperatingHours: spec.rates?.annualOperatingHours ?? null,
    incentivePerWatt: spec.rates?.incentivePerWatt ?? null,
    equipmentBudget: budgets.equipment?.amount ?? 0,
    equipmentBudgetNotes: budgets.equipment?.notes ?? "",
    dumpsterBudget: budgets.dumpster?.amount ?? 0,
    dumpsterBudgetNotes: budgets.dumpster?.notes ?? "",
    sampleBudget: budgets.sample?.amount ?? 0,
    sampleBudgetNotes: budgets.sample?.notes ?? "",
    miscCostsBudget: budgets.misc?.amount ?? 0,
    miscCostsNotes: budgets.misc?.notes ?? "",
    additionalItems: additionalItems(spec),
    note: spec.note,
    columns: columnsFor(spec),
    rows: gridRows(spec),
    attachedFiles: [],
  };
}

/**
 * The payload `createProjectFromIntake` is called with.
 *
 * `intakeSnapshot` carries the sheet, which is what the projection actually
 * reads; the flat `lineItems` mirror it so `fixtureCount` and the AI-training
 * record see the same job. Derived rather than written twice, because two
 * hand-written copies of forty rows would disagree within a week.
 */
export function intakePayloadFor(spec: DemoProjectSpec): ProjectIntakePayload {
  const sheet = sheetFor(spec);
  return {
    name: spec.projectName,
    customer: spec.customer,
    address: spec.address,
    buildingUnit: spec.buildingUnit ?? null,
    city: spec.city,
    state: "IL",
    postalCode: spec.postalCode,
    country: "United States",
    estimatorName: spec.estimator?.name ?? null,
    estimatorEmail: spec.estimator?.email ?? null,
    notes: spec.note,
    contactPerson: spec.contactPerson,
    contactEmail: spec.contactEmail,
    buildingType: spec.buildingType,
    utilityCompany: spec.utilityCompany,
    scope: spec.scope,
    internalLaborRate: spec.internalLaborRate,
    materialSupplyMode: spec.materialMode,
    incentivesEnabled: spec.incentives !== null,
    incentiveAmount: spec.incentives?.amount ?? null,
    incentiveProgramName: spec.incentives?.programName ?? null,
    equipmentBudget: spec.budgets?.equipment?.amount ?? null,
    equipmentBudgetNotes: spec.budgets?.equipment?.notes ?? null,
    dumpsterBudget: spec.budgets?.dumpster?.amount ?? null,
    dumpsterBudgetNotes: spec.budgets?.dumpster?.notes ?? null,
    sampleBudget: spec.budgets?.sample?.amount ?? null,
    sampleBudgetNotes: spec.budgets?.sample?.notes ?? null,
    miscCostsBudget: spec.budgets?.misc?.amount ?? null,
    miscCostsNotes: spec.budgets?.misc?.notes ?? null,
    additionalItems: sheet.additionalItems.map((item) => ({
      id: item.id,
      label: item.label,
      amount: item.amount,
      notes: item.notes,
    })),
    customColumns: sheet.columns,
    lineItems: sheet.rows.map((row) => ({
      description: row.description,
      ledRetrofit: row.ledRetrofit,
      qty: row.qty,
      wattsBefore: row.wattsBefore,
      wattsAfter: row.wattsAfter,
      laborMinutesPerFixture: row.laborMinutes,
      materialCostPer: row.materialCost,
      materialMarkupPct: row.markupPct,
      miscCostPer: row.miscCost,
      recyclingCostPer: row.recyclingCost,
      incentivePerFixture: row.incentivePerFixture,
      customFields: row.customFields,
      notes: row.notes,
    })),
    intakeSnapshot: sheet,
  };
}

function demoProject(spec: DemoProjectSpec): DemoProject {
  return { ...spec, sheet: sheetFor(spec), payload: intakePayloadFor(spec) };
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** N days before `now`, at the same time of day. */
export function daysAgo(days: number, now: Date = new Date()): Date {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() - days);
  return d;
}

/** `YYYY-MM-DD`, N days from `now`. Negative is in the past. */
export function dateInDays(days: number, now: Date = new Date()): string {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// 1. Riverbend Community Center — the hero quote
// ---------------------------------------------------------------------------

const riverbendCenter = demoProject({
  key: "riverbend-center",
  purpose:
    "The hero quote: full wattage on every line, a real incentive, a strong payback and a healthy markup.",
  projectName: "Riverbend Community Center — Full LED Retrofit",
  customer: "Westbrook Recreation Trust",
  address: "1400 Foundry Road",
  city: "Chicago",
  postalCode: "60625",
  contactPerson: "Rosa Herrera",
  contactEmail: "rherrera@westbrookrec.example",
  buildingType: "Community center",
  utilityCompany: DEMO_UTILITY,
  scope:
    "Turnkey LED retrofit of gymnasium, classrooms, corridors and exterior",
  note: "Work to be performed outside programme hours. Gym floor to be covered before lift access.",
  estimator: DEMO_ESTIMATORS.dana,
  internalLaborRate: 98,
  materialMode: "material_supply",
  incentives: {
    amount: 20760,
    programName: DEMO_INCENTIVE_PROGRAM.standard,
  },
  marginTargetPct: "0.1500",
  budgets: {
    equipment: { amount: 2400, notes: "Scissor lift rental, two weeks" },
    dumpster: { amount: 950, notes: "30-yard, two pulls" },
    sample: { amount: 350, notes: "Troffer and high bay mock-up" },
  },
  additionalItems: [
    { label: "Electrical permit", amount: 1250, notes: "City permit office" },
  ],
  rows: [
    {
      description: "2x4 Recessed Troffer, 3-Lamp T8",
      ledRetrofit: "LED Troffer 38W 5000K, 0-10V dimming",
      qty: 148,
      wattsBefore: 89,
      wattsAfter: 32,
      laborMinutes: 38,
      materialCost: 96,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Classrooms and meeting rooms, levels 1-2",
    },
    {
      description: "400W Metal Halide High Bay",
      ledRetrofit: "LED High Bay 150W 5000K",
      qty: 34,
      wattsBefore: 458,
      wattsAfter: 150,
      laborMinutes: 55,
      materialCost: 215,
      markupPct: 15,
      recyclingCost: 3.5,
      notes: "Gymnasium — wire guards included",
    },
    {
      description: "2-Lamp T8 Strip Fixture",
      ledRetrofit: "4ft LED Strip 40W",
      qty: 96,
      wattsBefore: 59,
      wattsAfter: 40,
      laborMinutes: 26,
      materialCost: 58,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Corridors, storage and back of house",
    },
    {
      description: "175W Metal Halide Wall Pack",
      ledRetrofit: "LED Wall Pack 40W with photocell",
      qty: 26,
      wattsBefore: 208,
      wattsAfter: 40,
      laborMinutes: 45,
      materialCost: 145,
      markupPct: 15,
      recyclingCost: 2,
    },
    {
      description: "Incandescent Exit Sign",
      ledRetrofit: "LED Exit / Emergency Combo",
      qty: 23,
      wattsBefore: 40,
      wattsAfter: 3,
      laborMinutes: 25,
      materialCost: 68,
      markupPct: 15,
    },
  ],
  createdDaysAgo: 118,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 96,
  validUntilInDays: -6,
  outcome: {
    outcome: "won",
    reasonId: null,
    note: "Purchase order issued, work scheduled for the winter break.",
    decidedDaysAgo: 74,
  },
  approval: {
    resolution: "approved",
    flaggedBy: DEMO_ESTIMATORS.dana.name,
    note: "Over $35k — needs a second read before it goes out.",
    createdDaysAgo: 99,
    resolvedDaysAgo: 96,
  },
  snapshots: [
    { label: "Before the gym high bay count was corrected" },
    { label: "As sent to the recreation trust" },
  ],
  chat: [
    {
      role: "user",
      content: "What's the payback on this one if the gym runs 12 hours a day?",
      daysAgo: 100,
    },
    {
      role: "assistant",
      content:
        "At the workspace default of 4,160 hours a year this quote pays back in about 2.9 years. Raising just the gymnasium to 12 hours a day would pull the whole-building figure closer to 2.3 years, because the 34 high bays are where most of the 26 kW reduction sits. You can set the hours on this project specifically if you want the quote to print that.",
      daysAgo: 100,
    },
    {
      role: "user",
      content: "Leave it at the default. Does the incentive look right?",
      daysAgo: 100,
    },
    {
      role: "assistant",
      content:
        "It does. 25,951 watts reduced at $0.80/W is $20,760.80, plus the 10% Made in Illinois bonus. That is the Standard programme's prescriptive rate for this equipment, and the fixtures on lines 1 through 4 all carry before and after wattage, so nothing is being estimated.",
      daysAgo: 100,
    },
  ],
  audit: [
    {
      daysAgo: 118,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description: "Created the costing sheet from the site audit",
    },
    {
      daysAgo: 110,
      source: "manual",
      by: DEMO_ESTIMATORS.dana,
      opType: "manual_save",
      field: "qty",
      oldValue: "28",
      newValue: "34",
      description: "Gymnasium high bay count corrected after the walk-through",
    },
    {
      daysAgo: 104,
      source: "form",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      field: "materialCost",
      oldValue: "188.00",
      newValue: "215.00",
      description: "High bay material updated to the current distributor price",
    },
    {
      daysAgo: 99,
      source: "manual",
      by: DEMO_ESTIMATORS.dana,
      opType: "manual_save",
      description: "Permit line added and the quote flagged for approval",
    },
  ],
});

// ---------------------------------------------------------------------------
// 2. Union Street Parking — the rate-override example
// ---------------------------------------------------------------------------

const unionStreetParking = demoProject({
  key: "union-street-parking",
  purpose:
    "A high-wattage job priced at its own energy rate, operating hours and $/W — an excellent payback because the garage never goes dark.",
  projectName: "Union Street Parking — Levels P1-P4",
  customer: "Union Street Parking LLC",
  address: "2340 N Union Street",
  city: "Chicago",
  postalCode: "60614",
  contactPerson: "Owen Castellano",
  contactEmail: "ocastellano@unionstparking.example",
  buildingType: "Parking structure",
  utilityCompany: DEMO_UTILITY,
  scope:
    "Turnkey LED retrofit of four parking levels, stairwells and perimeter",
  note: "Garage operates 24/7 — hours and energy rate set on this project rather than the workspace default. Incentive quoted at the custom-project rate.",
  estimator: DEMO_ESTIMATORS.avery,
  internalLaborRate: 112,
  materialMode: "material_supply",
  incentives: { amount: 23467, programName: DEMO_INCENTIVE_PROGRAM.custom },
  rates: {
    energyRatePerKwh: 0.1385,
    annualOperatingHours: 8760,
    incentivePerWatt: 0.65,
  },
  budgets: {
    equipment: { amount: 4200, notes: "Boom lift, three weeks" },
    dumpster: { amount: 1150, notes: "20-yard, weekly pull" },
  },
  additionalItems: [
    {
      label: "Traffic control and lane closure permits",
      amount: 2800,
      notes: "Level-by-level phasing",
    },
  ],
  rows: [
    {
      description: "175W Metal Halide Garage Fixture",
      ledRetrofit: "LED Garage Luminaire 60W, wet location",
      qty: 186,
      wattsBefore: 208,
      wattsAfter: 60,
      laborMinutes: 40,
      materialCost: 178,
      markupPct: 15,
      recyclingCost: 2.5,
      notes: "Levels P1-P4, surface mounted to deck",
    },
    {
      description: "400W Metal Halide Perimeter Flood",
      ledRetrofit: "LED Flood 150W with shield",
      qty: 24,
      wattsBefore: 458,
      wattsAfter: 150,
      laborMinutes: 55,
      materialCost: 268,
      markupPct: 15,
      recyclingCost: 4,
    },
    {
      description: "Stairwell 2-Lamp T8",
      ledRetrofit: "LED Stairwell Fixture 22W with occupancy sensor",
      qty: 32,
      wattsBefore: 59,
      wattsAfter: 22,
      laborMinutes: 35,
      materialCost: 132,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Bi-level output, 10-minute hold",
    },
  ],
  createdDaysAgo: 92,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 78,
  validUntilInDays: 12,
  outcome: {
    outcome: "won",
    reasonId: null,
    note: "Signed at the quoted price. Phasing agreed level by level.",
    decidedDaysAgo: 55,
  },
  chat: [
    {
      role: "user",
      content: "Why is the payback on this so much better than Riverbend?",
      daysAgo: 80,
    },
    {
      role: "assistant",
      content:
        "Two reasons, both on this project's own rates. The garage is lit 8,760 hours a year against the workspace default of 4,160, and it buys power at $0.1385/kWh against $0.123. The same 36.1 kW reduction therefore saves about $43,800 a year here, which pays the net price back in roughly 1.2 years.",
      daysAgo: 80,
    },
    {
      role: "user",
      content: "And the $0.65 a watt — that's the custom program rate?",
      daysAgo: 79,
    },
    {
      role: "assistant",
      content:
        "Yes. The workspace default is $0.80/W, which is the Standard prescriptive rate. This job is going through the Custom programme, so it is set to $0.65/W on the project and the quote prices and prints that figure.",
      daysAgo: 79,
    },
  ],
  audit: [
    {
      daysAgo: 92,
      source: "form",
      by: DEMO_ESTIMATORS.avery,
      opType: "sheet_write",
      description: "Created the costing sheet from the garage audit",
    },
    {
      daysAgo: 88,
      source: "form",
      by: DEMO_ESTIMATORS.avery,
      opType: "sheet_write",
      field: "annualOperatingHours",
      oldValue: "",
      newValue: "8760",
      description: "Operating hours set to 24/7 for this project",
    },
    {
      daysAgo: 85,
      source: "lumen",
      by: DEMO_ESTIMATORS.avery,
      opType: "sheet_write",
      instruction: "Set the incentive on this job to 65 cents a watt",
      field: "incentivePerWatt",
      oldValue: "",
      newValue: "0.6500",
      description: "Incentive rate set to the Custom programme rate",
    },
    {
      daysAgo: 79,
      source: "manual",
      by: DEMO_ESTIMATORS.avery,
      opType: "manual_save",
      description: "Traffic control line added before sending",
    },
  ],
});

// ---------------------------------------------------------------------------
// 3. Clearmont Food Manufacturing — the stale undecided
// ---------------------------------------------------------------------------

const clearmontFoods = demoProject({
  key: "clearmont-foods",
  purpose:
    "The largest job in the workspace, sent forty days ago with no answer — the 'chase this' tile.",
  projectName: "Clearmont Food Manufacturing — Production and Warehouse",
  customer: "Clearmont Food Manufacturing, Inc.",
  address: "7401 S Millwright Avenue",
  city: "Chicago",
  postalCode: "60629",
  contactPerson: "Edith Karlsen",
  contactEmail: "ekarlsen@clearmontfoods.example",
  buildingType: "Manufacturing",
  utilityCompany: DEMO_UTILITY,
  scope:
    "Turnkey LED retrofit of production floor, warehouse, offices and exterior",
  note: "Incentive capped by the program at the custom-project rate. Production shutdown windows are weekends only.",
  estimator: DEMO_ESTIMATORS.dana,
  internalLaborRate: 104,
  materialMode: "material_supply",
  incentives: {
    amount: 23206,
    programName: DEMO_INCENTIVE_PROGRAM.customCapped,
  },
  rates: { incentivePerWatt: 0.15 },
  budgets: {
    equipment: {
      amount: 8500,
      notes: "Two scissor lifts and a boom, six weeks",
    },
    dumpster: { amount: 2400, notes: "30-yard, weekly pull" },
    sample: { amount: 850, notes: "High bay mock-up over line 3" },
  },
  additionalItems: [
    {
      label: "After-hours production shutdown coordination",
      amount: 6500,
      notes: "Weekend crews, six weekends",
    },
  ],
  rows: [
    {
      description: "400W Metal Halide High Bay",
      ledRetrofit: "LED High Bay 150W 5000K, IP65",
      qty: 412,
      wattsBefore: 458,
      wattsAfter: 150,
      laborMinutes: 42,
      materialCost: 198,
      markupPct: 15,
      recyclingCost: 3.5,
      notes: "Production floor, lines 1-6",
    },
    {
      description: "8ft 2-Lamp T12 Strip",
      ledRetrofit: "8ft LED Strip 72W",
      qty: 168,
      wattsBefore: 158,
      wattsAfter: 72,
      laborMinutes: 30,
      materialCost: 94,
      markupPct: 15,
      recyclingCost: 2,
      notes: "Warehouse racking aisles — ballast disposal included",
    },
    {
      description: "2x4 Recessed Troffer",
      ledRetrofit: "LED Troffer 40W",
      qty: 96,
      wattsBefore: 89,
      wattsAfter: 40,
      laborMinutes: 32,
      materialCost: 92,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Front offices and QA lab",
    },
    {
      description: "250W Metal Halide Wall Pack",
      ledRetrofit: "LED Wall Pack 60W with photocell",
      qty: 38,
      wattsBefore: 288,
      wattsAfter: 60,
      laborMinutes: 45,
      materialCost: 152,
      markupPct: 15,
      recyclingCost: 2,
    },
  ],
  createdDaysAgo: 68,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 40,
  validUntilInDays: 50,
  audit: [
    {
      daysAgo: 68,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description: "Created the costing sheet from the ESCO audit spreadsheet",
    },
    {
      daysAgo: 61,
      source: "lumen",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      instruction: "Add recycling at $3.50 a fixture on the high bays",
      field: "recyclingCost",
      oldValue: "0.00",
      newValue: "3.50",
      description: "Recycling added to the production floor high bays",
    },
    {
      daysAgo: 54,
      source: "lumen",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      instruction: "The warehouse strips should be 168, not 152",
      field: "qty",
      oldValue: "152",
      newValue: "168",
      description: "Warehouse strip count corrected",
    },
    {
      daysAgo: 43,
      source: "manual",
      by: DEMO_ESTIMATORS.dana,
      opType: "manual_save",
      description: "Shutdown coordination line added at the customer's request",
    },
  ],
});

// ---------------------------------------------------------------------------
// 4. Northgate Logistics Warehouse — expiring in nine days
// ---------------------------------------------------------------------------

const northgateLogistics = demoProject({
  key: "northgate-logistics",
  purpose:
    "Priced but not yet sent, and the pricing goes stale in nine days — the Expiring tile and the value at risk.",
  projectName: "Northgate Logistics Warehouse — High Bay Replacement",
  customer: "Northgate Logistics Group",
  address: "5601 W Dockside Drive",
  city: "Bedford Park",
  postalCode: "60638",
  contactPerson: "Tanya Okoro",
  contactEmail: "tokoro@northgatelogistics.example",
  buildingType: "Warehouse / distribution",
  utilityCompany: DEMO_UTILITY,
  scope: "Turnkey high bay replacement, dock lighting and office troffers",
  /**
   * Not sent, deliberately.
   *
   * The Expiring tile counts quotes that have NOT gone out — `classifyExpiry`
   * returns "sent" for anything that has, on the stated grounds that a sent
   * quote's validity is the customer's problem rather than the desk's. So a
   * demo of that tile has to be a job sitting on an estimator's desk with its
   * pricing about to lapse, which is what this one is.
   */
  note: "Dock doors must stay in service. Work runs second shift. Distributor pricing holds for another nine days — needs to go out this week or be re-quoted.",
  estimator: DEMO_ESTIMATORS.dana,
  internalLaborRate: 96,
  materialMode: "material_supply",
  incentives: { amount: 15269, programName: DEMO_INCENTIVE_PROGRAM.custom },
  rates: { incentivePerWatt: 0.22 },
  budgets: {
    equipment: { amount: 3600, notes: "Scissor lift, four weeks" },
    dumpster: { amount: 1450, notes: "30-yard, two pulls" },
  },
  rows: [
    {
      description: "400W Metal Halide High Bay",
      ledRetrofit: "LED High Bay 165W 5000K",
      qty: 214,
      wattsBefore: 458,
      wattsAfter: 165,
      laborMinutes: 40,
      materialCost: 189,
      markupPct: 15,
      recyclingCost: 3.5,
      notes: "Racking aisles and pick faces",
    },
    {
      description: "150W Incandescent Dock Door Light",
      ledRetrofit: "LED Dock Light 30W, articulating arm",
      qty: 42,
      wattsBefore: 150,
      wattsAfter: 30,
      laborMinutes: 28,
      materialCost: 118,
      markupPct: 15,
      recyclingCost: 1.5,
    },
    {
      description: "2x4 Recessed Troffer",
      ledRetrofit: "LED Troffer 40W",
      qty: 34,
      wattsBefore: 89,
      wattsAfter: 40,
      laborMinutes: 30,
      materialCost: 92,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Front office and dispatch",
    },
  ],
  createdDaysAgo: 54,
  projectStatus: "in_progress",
  quoteStatus: "draft",
  validUntilInDays: 9,
  audit: [
    {
      daysAgo: 54,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description: "Created the costing sheet",
    },
    {
      daysAgo: 47,
      source: "lumen",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      instruction:
        "Drop the high bays to 165 watts, they picked the other fixture",
      field: "wattsAfter",
      oldValue: "150",
      newValue: "165",
      description: "High bay changed to the 165W model the customer selected",
    },
    {
      daysAgo: 38,
      source: "manual",
      by: DEMO_ESTIMATORS.marcus,
      opType: "manual_save",
      description:
        "Second-shift premium reviewed and left in the labour minutes",
    },
  ],
});

// ---------------------------------------------------------------------------
// 5. Fairview Retail Plaza — expired six days ago, no outcome
// ---------------------------------------------------------------------------

const fairviewRetail = demoProject({
  key: "fairview-retail",
  purpose:
    "Expired six days ago with nobody having recorded what happened — the expired count and the reason the outcome nudge exists. Also quoted below its own markup target.",
  projectName: "Fairview Retail Plaza — Common Areas and Lot",
  customer: "Fairview Plaza Partners",
  address: "3232 W Kestrel Avenue",
  city: "Chicago",
  postalCode: "60618",
  contactPerson: "Nadia Serrano",
  contactEmail: "nserrano@fairviewplaza.example",
  buildingType: "Retail plaza",
  utilityCompany: DEMO_UTILITY,
  scope: "Turnkey retrofit of common areas, storefront track and parking lot",
  note: "Landlord scope only — tenant spaces excluded.",
  estimator: DEMO_ESTIMATORS.dana,
  internalLaborRate: 94,
  materialMode: "material_supply",
  incentives: {
    amount: 8281,
    programName: DEMO_INCENTIVE_PROGRAM.standard,
  },
  // Quoted at 15% against a 20% target, so this one lands in "below markup
  // target" — a finding that is about pricing discipline, not a mistake.
  marginTargetPct: "0.2000",
  budgets: {
    equipment: { amount: 1850, notes: "Bucket truck, three days" },
    dumpster: { amount: 650, notes: "10-yard" },
  },
  rows: [
    {
      description: "2x2 Troffer, 2-Lamp",
      ledRetrofit: "LED 2x2 Troffer 30W",
      qty: 88,
      wattsBefore: 62,
      wattsAfter: 30,
      laborMinutes: 28,
      materialCost: 78,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Mall corridor and restrooms",
    },
    {
      description: "75W Halogen Track Head",
      ledRetrofit: "LED Track Head 15W, 3000K",
      qty: 64,
      wattsBefore: 75,
      wattsAfter: 15,
      laborMinutes: 15,
      materialCost: 52,
      markupPct: 15,
      recyclingCost: 0.75,
      notes: "Storefront display track, common areas only",
    },
    {
      description: "400W Metal Halide Pole Head",
      ledRetrofit: "LED Area Light 150W, Type III",
      qty: 12,
      wattsBefore: 458,
      wattsAfter: 150,
      laborMinutes: 75,
      materialCost: 425,
      markupPct: 15,
      recyclingCost: 5,
      notes: "Parking lot poles — existing poles reused",
    },
  ],
  createdDaysAgo: 103,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 96,
  validUntilInDays: -6,
  audit: [
    {
      daysAgo: 103,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description: "Created the costing sheet",
    },
    {
      daysAgo: 98,
      source: "manual",
      by: DEMO_ESTIMATORS.dana,
      opType: "manual_save",
      field: "materialCostPer",
      oldValue: "465.00",
      newValue: "425.00",
      description: "Pole head price matched to the distributor quote",
    },
  ],
});

// ---------------------------------------------------------------------------
// 6. Grove Street Meeting House — ordinary work in progress, staged AI proposal
// ---------------------------------------------------------------------------

const groveStreet = demoProject({
  key: "grove-street",
  purpose:
    "An ordinary working quote, returned once for changes, carrying a staged AI proposal — and now past its validity date without ever going out, which is the Expired count.",
  projectName: "Grove Street Meeting House — Sanctuary and Hall",
  customer: "Grove Street Meeting House",
  address: "1200 W Grove Street",
  city: "Chicago",
  postalCode: "60620",
  contactPerson: "Rev. Dale Hartman",
  contactEmail: "office@grovestreethouse.example",
  buildingType: "Place of worship",
  utilityCompany: DEMO_UTILITY,
  scope: "Turnkey retrofit of sanctuary, fellowship hall and exterior",
  /**
   * Expired without ever being sent.
   *
   * The other half of the Expiring tile: `classifyExpiry` calls an unsent
   * quote past its date "expired", and the point of counting those
   * separately is that they cannot simply be chased — they have to be
   * re-priced first. Which is exactly what happened here, since it went back
   * for changes and then sat.
   */
  note: "Sanctuary pendants are original fittings — retrofit lamps only, no fixture replacement. Pricing has lapsed; re-quote before sending.",
  estimator: DEMO_ESTIMATORS.marcus,
  internalLaborRate: 92,
  materialMode: "material_supply",
  incentives: {
    amount: 1967,
    programName: DEMO_INCENTIVE_PROGRAM.smallBusiness,
  },
  rates: { incentivePerWatt: 0.25 },
  budgets: {
    dumpster: { amount: 450, notes: "10-yard" },
    sample: { amount: 275, notes: "Two sanctuary lamps for colour approval" },
  },
  rows: [
    {
      description: "100W Incandescent Sanctuary Pendant",
      ledRetrofit: "LED Retrofit Lamp 15W, 2700K dimmable",
      qty: 58,
      wattsBefore: 100,
      wattsAfter: 15,
      laborMinutes: 12,
      materialCost: 28,
      markupPct: 15,
      recyclingCost: 0.5,
      notes: "Lamp only — original fittings retained",
    },
    {
      description: "2x4 Recessed Troffer, Fellowship Hall",
      ledRetrofit: "LED Troffer 40W",
      qty: 42,
      wattsBefore: 89,
      wattsAfter: 40,
      laborMinutes: 30,
      materialCost: 92,
      markupPct: 15,
      recyclingCost: 1.25,
    },
    {
      description: "100W Metal Halide Wall Pack",
      ledRetrofit: "LED Wall Pack 30W with photocell",
      qty: 10,
      wattsBefore: 118,
      wattsAfter: 30,
      laborMinutes: 40,
      materialCost: 128,
      markupPct: 15,
      recyclingCost: 2,
    },
  ],
  createdDaysAgo: 31,
  projectStatus: "in_progress",
  quoteStatus: "draft",
  validUntilInDays: -6,
  approval: {
    resolution: "changes",
    flaggedBy: DEMO_ESTIMATORS.marcus.name,
    note: "Can somebody check the lamp-only approach on the pendants before this goes out?",
    createdDaysAgo: 18,
    resolvedDaysAgo: 15,
  },
  pendingProposal: {
    instruction:
      "The hall troffers went up to 46 and the pendant lamps are $31.50 now",
    summary:
      "Two changes staged: the fellowship hall troffer count and the sanctuary lamp price.",
    createdBy: DEMO_ESTIMATORS.marcus.name,
    daysAgo: 2,
    ops: [
      { rowIndex: 2, field: "qty", oldValue: 42, newValue: 46 },
      {
        rowIndex: 1,
        field: "materialCostPer",
        oldValue: 28,
        newValue: 31.5,
      },
    ],
  },
  audit: [
    {
      daysAgo: 31,
      source: "form",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      description: "Created the costing sheet from the walk-through notes",
    },
    {
      daysAgo: 22,
      source: "lumen",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      instruction: "Set the incentive on this to 25 cents a watt",
      field: "incentivePerWatt",
      oldValue: "",
      newValue: "0.2500",
      description: "Incentive set to the Small Business Offering rate",
    },
    {
      daysAgo: 15,
      source: "manual",
      by: DEMO_ESTIMATORS.avery,
      opType: "manual_save",
      description: "Returned for changes — pendant approach queried",
    },
    {
      daysAgo: 9,
      source: "lumen",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      instruction: "Add a note that the fittings are retained",
      field: "notes",
      oldValue: "",
      newValue: "Lamp only — original fittings retained",
      description: "Note added to the sanctuary pendant line",
    },
  ],
});

// ---------------------------------------------------------------------------
// 7. Westpark Apartments — flagged, approval pending
// ---------------------------------------------------------------------------

const westparkApartments = demoProject({
  key: "westpark-apartments",
  purpose:
    "Flagged and sitting in the approvals queue for four days — the approvals page and the manager's pending tile.",
  projectName: "Westpark Apartments — Buildings A-D",
  customer: "Westpark Residential Group",
  address: "1002 S Westpark Avenue",
  city: "Chicago",
  postalCode: "60607",
  contactPerson: "Bianca Foley",
  contactEmail: "bfoley@westparkliving.example",
  buildingType: "Multifamily residential",
  utilityCompany: DEMO_UTILITY,
  scope:
    "Turnkey retrofit of corridors, stairwells, unit entries and site lighting",
  note: "Occupied buildings. Resident notification required 72 hours before each floor.",
  estimator: DEMO_ESTIMATORS.marcus,
  internalLaborRate: 96,
  materialMode: "material_supply",
  incentives: {
    amount: 16512,
    programName: DEMO_INCENTIVE_PROGRAM.standard,
  },
  budgets: {
    equipment: { amount: 2900, notes: "Scissor lift and ladders, four weeks" },
    dumpster: { amount: 1250, notes: "20-yard, weekly pull" },
    misc: {
      amount: 1600,
      notes: "Resident notification and unit access coordination",
    },
  },
  rows: [
    {
      description: "Corridor Wrap, 2-Lamp T8",
      ledRetrofit: "LED Wrap 32W",
      qty: 168,
      wattsBefore: 59,
      wattsAfter: 32,
      laborMinutes: 24,
      materialCost: 68,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Buildings A-D, floors 1-6",
    },
    {
      description: "Stairwell Fixture, 2-Lamp",
      ledRetrofit: "LED Stairwell 20W with occupancy sensor",
      qty: 48,
      wattsBefore: 72,
      wattsAfter: 20,
      laborMinutes: 32,
      materialCost: 124,
      markupPct: 15,
      recyclingCost: 1.25,
    },
    {
      description: "60W Incandescent Unit Entry Sconce",
      ledRetrofit: "LED Sconce 11W, 3000K",
      qty: 224,
      wattsBefore: 60,
      wattsAfter: 11,
      laborMinutes: 18,
      materialCost: 42,
      markupPct: 15,
      recyclingCost: 0.5,
      notes: "One per unit door — access by appointment",
    },
    {
      description: "250W Metal Halide Pole Head",
      ledRetrofit: "LED Area Light 100W, Type III",
      qty: 14,
      wattsBefore: 288,
      wattsAfter: 100,
      laborMinutes: 70,
      materialCost: 385,
      markupPct: 15,
      recyclingCost: 5,
    },
  ],
  createdDaysAgo: 26,
  projectStatus: "flagged",
  quoteStatus: "flagged",
  validUntilInDays: 64,
  approval: {
    resolution: "pending",
    flaggedBy: DEMO_ESTIMATORS.marcus.name,
    note: "Over $40k and the unit-entry access assumption is mine, not the customer's. Please read before it goes.",
    createdDaysAgo: 4,
  },
  audit: [
    {
      daysAgo: 26,
      source: "form",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      description:
        "Created the costing sheet from the property manager's schedule",
    },
    {
      daysAgo: 19,
      source: "lumen",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      instruction:
        "Put the resident coordination cost in as a misc budget of 1600",
      field: "miscCostsBudget",
      oldValue: "0.00",
      newValue: "1600.00",
      description: "Resident coordination added as a job-wide cost",
    },
    {
      daysAgo: 11,
      source: "lumen",
      by: DEMO_ESTIMATORS.avery,
      opType: "sheet_write",
      instruction: "Add occupancy sensors to the stairwell line",
      field: "materialCost",
      oldValue: "96.00",
      newValue: "124.00",
      description: "Stairwell fixtures changed to the sensor version",
    },
    {
      daysAgo: 4,
      source: "manual",
      by: DEMO_ESTIMATORS.marcus,
      opType: "manual_save",
      description: "Flagged for approval",
    },
  ],
});

// ---------------------------------------------------------------------------
// 8. Granite Falls High School — the sheet formula
// ---------------------------------------------------------------------------

const graniteFallsHigh = demoProject({
  key: "granite-falls",
  purpose:
    "A sheet with a custom formula column and a rewritten Unit Price formula, so every line carries a sheet-supplied price — the 'priced by a sheet formula' finding and the adjustment row on the quote.",
  projectName: "Granite Falls High School — Classrooms, Gym and Auditorium",
  customer: "Granite Falls School District",
  address: "5501 N Quarry Road",
  city: "Chicago",
  postalCode: "60625",
  contactPerson: "Harold Beasley",
  contactEmail: "hbeasley@granitefallsschools.example",
  buildingType: "School",
  utilityCompany: DEMO_UTILITY,
  scope: "Turnkey LED retrofit, summer shutdown",
  note: "District prevailing wage. Unit Price formula carries the 8% PLA uplift agreed with the district, so the sheet prices every line rather than the standard calculation.",
  estimator: DEMO_ESTIMATORS.dana,
  internalLaborRate: 118,
  materialMode: "material_supply",
  incentives: {
    amount: 25537,
    programName: DEMO_INCENTIVE_PROGRAM.standard,
  },
  budgets: {
    equipment: { amount: 5200, notes: "Two scissor lifts, five weeks" },
    dumpster: { amount: 1850, notes: "30-yard, three pulls" },
    sample: { amount: 650, notes: "Classroom mock-up for the district" },
  },
  extraColumns: [
    {
      key: "col_demo_kwh_saved",
      label: "kWh Saved/yr",
      type: "formula",
      formula: "(watts_before - watts_after) * qty * 4160 / 1000",
      format: "number",
      width: 130,
    },
  ],
  formulaOverrides: [
    {
      role: "unitPrice",
      formula:
        "(labor_cost + material_sell + recycling_cost + misc_cost) * 1.08",
    },
  ],
  rows: [
    {
      description: "2x4 Recessed Troffer, 3-Lamp T8",
      ledRetrofit: "LED Troffer 38W dimmable, 4000K",
      qty: 246,
      wattsBefore: 89,
      wattsAfter: 38,
      laborMinutes: 34,
      materialCost: 104,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Classrooms, levels 1-3",
    },
    {
      description: "400W Metal Halide High Bay",
      ledRetrofit: "LED High Bay 150W with wire guard",
      qty: 28,
      wattsBefore: 458,
      wattsAfter: 150,
      laborMinutes: 55,
      materialCost: 228,
      markupPct: 15,
      recyclingCost: 3.5,
      notes: "Gymnasium",
    },
    {
      description: "2x2 Troffer, 2-Lamp",
      ledRetrofit: "LED 2x2 Troffer 30W",
      qty: 88,
      wattsBefore: 62,
      wattsAfter: 30,
      laborMinutes: 26,
      materialCost: 86,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Corridors and administration",
    },
    {
      description: "150W Auditorium Downlight",
      ledRetrofit: "LED Downlight 26W, 0-10V dimming",
      qty: 64,
      wattsBefore: 150,
      wattsAfter: 26,
      laborMinutes: 28,
      materialCost: 96,
      markupPct: 15,
      recyclingCost: 1,
    },
  ],
  createdDaysAgo: 140,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 124,
  validUntilInDays: -34,
  outcome: {
    outcome: "won",
    reasonId: null,
    note: "Awarded through the district's summer capital programme.",
    decidedDaysAgo: 101,
  },
  audit: [
    {
      daysAgo: 140,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description:
        "Created the costing sheet from the district fixture schedule",
    },
    {
      daysAgo: 136,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      field: "unit_price",
      oldValue: "labor_cost + material_sell + recycling_cost + misc_cost",
      newValue:
        "(labor_cost + material_sell + recycling_cost + misc_cost) * 1.08",
      description: "Unit Price formula rewritten to carry the 8% PLA uplift",
    },
    {
      daysAgo: 132,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description: "kWh Saved/yr column added for the district's own reporting",
    },
    {
      daysAgo: 126,
      source: "manual",
      by: DEMO_ESTIMATORS.marcus,
      opType: "manual_save",
      description: "Reviewed the uplift against the PLA before sending",
    },
  ],
});

// ---------------------------------------------------------------------------
// 9. Harbor Point 2nd Floor Downlights — labor only
// ---------------------------------------------------------------------------

const harborPointDownlights = demoProject({
  key: "harbor-point-downlights",
  purpose:
    "Labor only, material by others — the quote drops the material column entirely and earns no wattage incentive. Sent, and the customer never decided.",
  projectName: "Harbor Point Advisors — 2nd Floor Downlight Changeover",
  customer: "Harbor Point Advisors",
  address: "225 W Commerce Parkway",
  buildingUnit: "Suite 200",
  city: "Chicago",
  postalCode: "60606",
  contactPerson: "Wendy Alcott",
  contactEmail: "walcott@harborpointadvisors.example",
  buildingType: "Office",
  utilityCompany: DEMO_UTILITY,
  scope: "Installation labour only — LED modules supplied by the owner",
  note: "Material by others. Owner's distributor delivers to the loading dock; we install and dispose.",
  estimator: DEMO_ESTIMATORS.avery,
  internalLaborRate: 105,
  materialMode: "labor_only",
  incentives: null,
  budgets: {
    equipment: { amount: 1400, notes: "Baker scaffold and ladders" },
    dumpster: { amount: 450, notes: "10-yard" },
    misc: { amount: 850, notes: "Tenant-occupied floor: after-hours access" },
  },
  rows: [
    {
      description: '6" Recessed Can, 65W BR30',
      ledRetrofit: "LED Retrofit Module (supplied by owner)",
      qty: 198,
      wattsBefore: 65,
      wattsAfter: 12,
      laborMinutes: 14,
      materialCost: 0,
      markupPct: 0,
      recyclingCost: 0.75,
      notes: "Open plan and perimeter offices",
    },
    {
      description: "2x2 Troffer, 2-Lamp",
      ledRetrofit: "LED Panel (supplied by owner)",
      qty: 44,
      wattsBefore: 62,
      wattsAfter: 30,
      laborMinutes: 22,
      materialCost: 0,
      markupPct: 0,
      recyclingCost: 1.25,
      notes: "Conference rooms and reception",
    },
  ],
  createdDaysAgo: 82,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 71,
  validUntilInDays: 19,
  outcome: {
    outcome: "no_decision",
    reasonId: null,
    note: "Tenant deferred the fit-out to next year's budget. Not a loss — nothing was decided.",
    decidedDaysAgo: 34,
  },
  audit: [
    {
      daysAgo: 82,
      source: "form",
      by: DEMO_ESTIMATORS.avery,
      opType: "sheet_write",
      description: "Created the costing sheet as labour only",
    },
    {
      daysAgo: 75,
      source: "manual",
      by: DEMO_ESTIMATORS.avery,
      opType: "manual_save",
      field: "miscCostsBudget",
      oldValue: "0.00",
      newValue: "850.00",
      description: "After-hours access allowance added",
    },
  ],
});

// ---------------------------------------------------------------------------
// 10. Parkside Auto Service Bays — lost on price
// ---------------------------------------------------------------------------

const parksideServiceBays = demoProject({
  key: "parkside-service-bays",
  purpose:
    "A labour-only job lost on price — the first bar of the loss-reasons chart.",
  projectName: "Parkside Auto Service — Service Bays and Parts",
  customer: "Parkside Auto Service Center",
  address: "3340 Beacon Street",
  city: "Skokie",
  postalCode: "60076",
  contactPerson: "Carl Dunphy",
  contactEmail: "cdunphy@parksideauto.example",
  buildingType: "Automotive service",
  utilityCompany: DEMO_UTILITY,
  scope: "Installation labour only — fixtures supplied by the dealership group",
  note: "Bay-by-bay phasing agreed: no more than two bays out of service at a time.",
  estimator: DEMO_ESTIMATORS.avery,
  internalLaborRate: 102,
  materialMode: "labor_only",
  incentives: null,
  budgets: {
    equipment: { amount: 2200, notes: "Scissor lift, two weeks" },
    dumpster: { amount: 750, notes: "10-yard" },
    misc: { amount: 1200, notes: "Bay-by-bay phasing, no full shutdown" },
  },
  rows: [
    {
      description: "8ft 2-Lamp T8 Strip",
      ledRetrofit: "8ft LED Strip (customer supplied)",
      qty: 86,
      wattsBefore: 118,
      wattsAfter: 72,
      laborMinutes: 26,
      materialCost: 0,
      markupPct: 0,
      recyclingCost: 1.5,
      notes: "Service bays 1-14",
    },
    {
      description: "2x4 Recessed Troffer",
      ledRetrofit: "LED Troffer (customer supplied)",
      qty: 38,
      wattsBefore: 89,
      wattsAfter: 40,
      laborMinutes: 24,
      materialCost: 0,
      markupPct: 0,
      recyclingCost: 1.25,
      notes: "Parts room and write-up desks",
    },
    {
      description: "175W Metal Halide Wall Pack",
      ledRetrofit: "LED Wall Pack (customer supplied)",
      qty: 16,
      wattsBefore: 208,
      wattsAfter: 60,
      laborMinutes: 42,
      materialCost: 0,
      markupPct: 0,
      recyclingCost: 2,
    },
  ],
  createdDaysAgo: 128,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 113,
  validUntilInDays: -23,
  outcome: {
    outcome: "lost",
    reasonId: "price",
    note: "Their in-house maintenance crew quoted the labour at roughly half.",
    decidedDaysAgo: 88,
  },
  audit: [
    {
      daysAgo: 128,
      source: "form",
      by: DEMO_ESTIMATORS.avery,
      opType: "sheet_write",
      description: "Created the costing sheet as labour only",
    },
    {
      daysAgo: 120,
      source: "manual",
      by: DEMO_ESTIMATORS.avery,
      opType: "manual_save",
      field: "laborMinutes",
      oldValue: "30",
      newValue: "26",
      description:
        "Bay strip install time reduced after the first bay was timed",
    },
    {
      daysAgo: 88,
      source: "manual",
      by: DEMO_ESTIMATORS.avery,
      opType: "record_outcome",
      field: "outcome",
      oldValue: "",
      newValue: "lost",
      description: "Recorded as lost on price",
    },
  ],
});

// ---------------------------------------------------------------------------
// 11. Harborview Dental — lost to a competitor
// ---------------------------------------------------------------------------

const harborviewDental = demoProject({
  key: "harborview-dental",
  purpose:
    "A small job lost to a competitor — the second reason on the loss chart, so it has shape rather than one bar.",
  projectName: "Harborview Dental — Operatories and Reception",
  customer: "Harborview Dental",
  address: "1443 N Juniper Avenue",
  city: "Chicago",
  postalCode: "60622",
  contactPerson: "Dr. Lena Ashford",
  contactEmail: "lashford@harborviewdental.example",
  buildingType: "Medical / dental",
  utilityCompany: DEMO_UTILITY,
  scope: "Turnkey retrofit of operatories, reception and sterilisation",
  note: "Colour temperature matters here — 4000K minimum CRI 90 in the operatories.",
  estimator: DEMO_ESTIMATORS.marcus,
  internalLaborRate: 95,
  materialMode: "material_supply",
  incentives: {
    amount: 2545,
    programName: DEMO_INCENTIVE_PROGRAM.smallBusiness,
  },
  budgets: {
    dumpster: { amount: 350, notes: "10-yard" },
    sample: { amount: 325, notes: "Operatory colour sample" },
  },
  rows: [
    {
      description: "2x2 Troffer, 2-Lamp",
      ledRetrofit: "LED 2x2 Troffer 30W, 4000K CRI 90",
      qty: 28,
      wattsBefore: 62,
      wattsAfter: 30,
      laborMinutes: 30,
      materialCost: 128,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Operatories 1-7, tunable white",
    },
    {
      description: "75W Reception Downlight",
      ledRetrofit: "LED Downlight 12W, 3000K",
      qty: 32,
      wattsBefore: 75,
      wattsAfter: 12,
      laborMinutes: 22,
      materialCost: 86,
      markupPct: 15,
      recyclingCost: 1,
    },
    {
      description: "Sterilisation Room Strip",
      ledRetrofit: "LED Strip 32W, cleanable lens",
      qty: 10,
      wattsBefore: 59,
      wattsAfter: 32,
      laborMinutes: 20,
      materialCost: 58,
      markupPct: 15,
      recyclingCost: 1.25,
    },
  ],
  createdDaysAgo: 75,
  projectStatus: "sent",
  quoteStatus: "sent",
  sentDaysAgo: 64,
  validUntilInDays: 26,
  outcome: {
    outcome: "lost",
    reasonId: "competitor",
    note: "Went with the contractor who did their build-out in 2023.",
    decidedDaysAgo: 47,
  },
  audit: [
    {
      daysAgo: 75,
      source: "form",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      description: "Created the costing sheet",
    },
    {
      daysAgo: 70,
      source: "lumen",
      by: DEMO_ESTIMATORS.marcus,
      opType: "sheet_write",
      instruction: "Change the operatory troffers to the CRI 90 tunable ones",
      field: "materialCost",
      oldValue: "96.00",
      newValue: "128.00",
      description: "Operatory fixtures upgraded to CRI 90 tunable white",
    },
    {
      daysAgo: 47,
      source: "manual",
      by: DEMO_ESTIMATORS.marcus,
      opType: "record_outcome",
      field: "outcome",
      oldValue: "",
      newValue: "lost",
      description: "Recorded as lost to a competitor",
    },
  ],
});

// ---------------------------------------------------------------------------
// 12. Westbrook Fieldhouse — the quality checks, on purpose
// ---------------------------------------------------------------------------

const westbrookFieldhouse = demoProject({
  key: "westbrook-fieldhouse",
  purpose:
    "Brand new, unassigned, with one line nobody measured and a job-wide charge that restates the grid's material cost — the two quality checks firing deliberately.",
  projectName: "Westbrook Fieldhouse — Gym and Locker Rooms",
  customer: "Westbrook Recreation Trust",
  address: "1440 N Westbrook Avenue",
  city: "Chicago",
  postalCode: "60622",
  contactPerson: "Rosa Herrera",
  contactEmail: "rherrera@westbrookrec.example",
  buildingType: "Fieldhouse",
  utilityCompany: DEMO_UTILITY,
  scope: "Turnkey retrofit of gymnasium, locker rooms and corridors",
  note: "Locker room wattage still to be confirmed — the audit sheet had the column blank.",
  // The one project with nobody on it, so Manager View's "Unassigned" row is
  // a real number rather than a zero nobody ever sees.
  estimator: null,
  internalLaborRate: 98,
  materialMode: "material_supply",
  incentives: {
    amount: 11760,
    programName: DEMO_INCENTIVE_PROGRAM.standard,
  },
  budgets: {
    equipment: { amount: 1850, notes: "Scissor lift, one week" },
    dumpster: { amount: 600, notes: "10-yard" },
  },
  additionalItems: [
    {
      // Exactly Σ(material cost × qty) across the grid: 215×42 + 118×24 +
      // 92×36 = $15,174. The material is already priced per fixture above,
      // so this charges the customer for it a second time — which is what
      // "Material possibly billed twice" is for.
      label: "Fixture material — high bays, vapor tights and troffers",
      amount: 15174,
      notes: "Per the distributor quote",
    },
  ],
  rows: [
    {
      description: "400W Metal Halide High Bay",
      ledRetrofit: "LED High Bay 150W",
      qty: 42,
      wattsBefore: 458,
      wattsAfter: 150,
      laborMinutes: 50,
      materialCost: 215,
      markupPct: 15,
      recyclingCost: 3.5,
      notes: "Gymnasium",
    },
    {
      description: "Locker Room Vapor Tight",
      ledRetrofit: "LED Vapor Tight 40W",
      qty: 24,
      // Nobody measured these. Null, not zero: a zero would earn the full
      // reduction and quietly inflate the incentive.
      wattsBefore: null,
      wattsAfter: null,
      laborMinutes: 30,
      materialCost: 118,
      markupPct: 15,
      recyclingCost: 1.5,
      notes: "Wattage not recorded on the audit sheet",
    },
    {
      description: "2x4 Recessed Troffer",
      ledRetrofit: "LED Troffer 40W",
      qty: 36,
      wattsBefore: 89,
      wattsAfter: 40,
      laborMinutes: 28,
      materialCost: 92,
      markupPct: 15,
      recyclingCost: 1.25,
      notes: "Corridors and offices",
    },
  ],
  createdDaysAgo: 6,
  projectStatus: "new",
  quoteStatus: "draft",
  validUntilInDays: 84,
  audit: [
    {
      daysAgo: 6,
      source: "form",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      description: "Created the costing sheet from the fieldhouse audit",
    },
    {
      daysAgo: 3,
      source: "lumen",
      by: DEMO_ESTIMATORS.dana,
      opType: "sheet_write",
      instruction: "Add the distributor material quote as an overall item",
      field: "additionalItems",
      oldValue: "",
      newValue: "15174.00",
      description: "Distributor material quote added as a job-wide charge",
    },
  ],
});

// ---------------------------------------------------------------------------
// The twelve
// ---------------------------------------------------------------------------

/**
 * Ordered oldest first, so the projects list and the activity chart both read
 * left to right the way the business actually ran.
 */
export const DEMO_PROJECTS: DemoProject[] = [
  graniteFallsHigh,
  parksideServiceBays,
  riverbendCenter,
  fairviewRetail,
  unionStreetParking,
  harborPointDownlights,
  harborviewDental,
  clearmontFoods,
  northgateLogistics,
  groveStreet,
  westparkApartments,
  westbrookFieldhouse,
];

// ---------------------------------------------------------------------------
// Drafts — the backlog
// ---------------------------------------------------------------------------

export type DemoDraft = {
  key: string;
  purpose: string;
  owner: DemoEstimator;
  updatedDaysAgo: number;
  spec: DemoProjectSpec;
};

/**
 * A draft is just a sheet nobody has turned into a project yet, so each one
 * is authored with exactly the same spec shape and only its sheet is used.
 * The post-intake fields are filled with the neutral values a never-created
 * project would have.
 */
function draftSpec(
  spec: Omit<
    DemoProjectSpec,
    | "createdDaysAgo"
    | "projectStatus"
    | "quoteStatus"
    | "validUntilInDays"
    | "audit"
  >,
): DemoProjectSpec {
  return {
    ...spec,
    createdDaysAgo: 0,
    projectStatus: "new",
    quoteStatus: "draft",
    validUntilInDays: 90,
    audit: [],
  };
}

export const DEMO_DRAFTS: DemoDraft[] = [
  {
    key: "draft-crosstown-storage",
    purpose:
      "Yesterday's work in progress — the draft somebody is coming back to.",
    owner: DEMO_ESTIMATORS.dana,
    updatedDaysAgo: 1,
    spec: draftSpec({
      key: "draft-crosstown-storage",
      purpose: "",
      projectName: "Crosstown Self Storage — Corridors and Exterior",
      customer: "Crosstown Storage Holdings",
      address: "4640 W Ridgeline Avenue",
      city: "Chicago",
      postalCode: "60641",
      contactPerson: "Victor Amaya",
      contactEmail: "vamaya@crosstownstorage.example",
      buildingType: "Self storage",
      utilityCompany: DEMO_UTILITY,
      scope: "Turnkey retrofit of interior corridors and exterior wall packs",
      note: "Waiting on the exterior count from the site manager.",
      estimator: DEMO_ESTIMATORS.dana,
      internalLaborRate: 96,
      materialMode: "material_supply",
      incentives: {
        amount: 0,
        programName: DEMO_INCENTIVE_PROGRAM.standard,
      },
      budgets: { dumpster: { amount: 600, notes: "10-yard" } },
      rows: [
        {
          description: "4ft 2-Lamp T8 Strip",
          ledRetrofit: "4ft LED Strip 32W",
          qty: 164,
          wattsBefore: 59,
          wattsAfter: 32,
          laborMinutes: 22,
          materialCost: 54,
          markupPct: 15,
          recyclingCost: 1.25,
          notes: "Corridors, buildings 1-3",
        },
        {
          description: "Motion Sensor Corridor Fixture",
          ledRetrofit: "LED Wrap 25W with integral sensor",
          qty: 48,
          wattsBefore: 59,
          wattsAfter: 25,
          laborMinutes: 26,
          materialCost: 88,
          markupPct: 15,
          recyclingCost: 1.25,
        },
        {
          description: "175W Metal Halide Wall Pack",
          ledRetrofit: "LED Wall Pack 40W",
          qty: 0,
          wattsBefore: 208,
          wattsAfter: 40,
          laborMinutes: 40,
          materialCost: 145,
          markupPct: 15,
          recyclingCost: 2,
          notes: "Count to be confirmed by the site manager",
        },
      ],
    }),
  },
  {
    key: "draft-cedar-grove-carwash",
    purpose: "Abandoned three months ago — the backlog the drafts page is for.",
    owner: DEMO_ESTIMATORS.marcus,
    updatedDaysAgo: 94,
    spec: draftSpec({
      key: "draft-cedar-grove-carwash",
      purpose: "",
      projectName: "Cedar Grove Car Wash — Tunnel and Vacuum Bays",
      customer: "Cedar Grove Auto Spa",
      address: "5127 S Cedar Grove Road",
      city: "Chicago",
      postalCode: "60632",
      contactPerson: "Reyna Castillo",
      contactEmail: "rcastillo@cedargroveautospa.example",
      buildingType: "Car wash",
      utilityCompany: DEMO_UTILITY,
      scope: "Wet-location retrofit of the tunnel and vacuum canopy",
      note: "Never heard back after the site visit.",
      estimator: DEMO_ESTIMATORS.marcus,
      internalLaborRate: 98,
      materialMode: "material_supply",
      incentives: null,
      rows: [
        {
          description: "Tunnel Vapor Tight, 2-Lamp T8",
          ledRetrofit: "LED Vapor Tight 40W, IP66",
          qty: 34,
          wattsBefore: 59,
          wattsAfter: 40,
          laborMinutes: 35,
          materialCost: 138,
          markupPct: 15,
          recyclingCost: 1.5,
        },
        {
          description: "Vacuum Canopy 150W MH",
          ledRetrofit: "LED Canopy 45W",
          qty: 12,
          wattsBefore: 178,
          wattsAfter: 45,
          laborMinutes: 45,
          materialCost: 165,
          markupPct: 15,
          recyclingCost: 2,
        },
      ],
    }),
  },
  {
    key: "draft-westbrook-conservatory",
    purpose: "Abandoned five months ago — the oldest thing in the backlog.",
    owner: DEMO_ESTIMATORS.avery,
    updatedDaysAgo: 151,
    spec: draftSpec({
      key: "draft-westbrook-conservatory",
      purpose: "",
      projectName: "Westbrook Conservatory — Palm House",
      customer: "Westbrook Recreation Trust",
      address: "300 N Meridian Park Road",
      city: "Chicago",
      postalCode: "60624",
      contactPerson: "Rosa Herrera",
      contactEmail: "rherrera@westbrookrec.example",
      buildingType: "Conservatory",
      utilityCompany: DEMO_UTILITY,
      scope: "Horticultural and display lighting in the Palm House",
      note: "Parked pending the conservatory's own capital review.",
      estimator: DEMO_ESTIMATORS.avery,
      internalLaborRate: 108,
      materialMode: "material_supply",
      incentives: null,
      budgets: {
        equipment: {
          amount: 3200,
          notes: "Narrow-track lift, glasshouse floor",
        },
      },
      rows: [
        {
          description: "400W Metal Halide Display Flood",
          ledRetrofit: "LED Flood 120W, 3000K",
          qty: 26,
          wattsBefore: 458,
          wattsAfter: 120,
          laborMinutes: 65,
          materialCost: 298,
          markupPct: 15,
          recyclingCost: 4,
          notes: "Palm House upper gallery",
        },
        {
          description: "Path Bollard, 70W MH",
          ledRetrofit: "LED Bollard 18W",
          qty: 18,
          wattsBefore: 88,
          wattsAfter: 18,
          laborMinutes: 40,
          materialCost: 214,
          markupPct: 15,
          recyclingCost: 2,
        },
        {
          description: "Propagation House Strip",
          ledRetrofit: "LED Grow-spec Strip 54W",
          qty: 44,
          wattsBefore: 118,
          wattsAfter: 54,
          laborMinutes: 28,
          materialCost: 124,
          markupPct: 15,
          recyclingCost: 1.5,
        },
        {
          description: "Entry Pendant, 100W Incandescent",
          ledRetrofit: "LED Retrofit Lamp 15W",
          qty: 12,
          wattsBefore: 100,
          wattsAfter: 15,
          laborMinutes: 15,
          materialCost: 32,
          markupPct: 15,
          recyclingCost: 0.5,
        },
      ],
    }),
  },
];

// ---------------------------------------------------------------------------
// What the card promises
// ---------------------------------------------------------------------------

/**
 * The counts the Settings card states before anybody presses anything.
 *
 * Derived from the fixtures rather than typed out, so the card cannot promise
 * eleven projects and create twelve.
 */
export const DEMO_COUNTS = {
  projects: DEMO_PROJECTS.length,
  drafts: DEMO_DRAFTS.length,
  lineItems: DEMO_PROJECTS.reduce((sum, p) => sum + p.rows.length, 0),
  fixtures: DEMO_PROJECTS.reduce(
    (sum, p) => sum + p.rows.reduce((q, r) => q + r.qty, 0),
    0,
  ),
  approvals: DEMO_PROJECTS.filter((p) => p.approval).length,
  chats: DEMO_PROJECTS.filter((p) => p.chat?.length).length,
  auditEntries: DEMO_PROJECTS.reduce((sum, p) => sum + p.audit.length, 0),
  snapshots: DEMO_PROJECTS.reduce(
    (sum, p) => sum + (p.snapshots?.length ?? 0),
    0,
  ),
  estimators: Object.keys(DEMO_ESTIMATORS).length,
} as const;

// ---------------------------------------------------------------------------
// What can be seeded, one piece at a time
// ---------------------------------------------------------------------------

/**
 * The pieces of the demo, each independently switchable.
 *
 * Seeding used to be all-or-nothing, which is wrong for the two things people
 * actually do with it: filling an empty copy for a walkthrough (everything),
 * and topping up a workspace that is missing one screen's worth of data —
 * somebody who only wants the approvals queue populated should not have to
 * accept twelve projects' worth of chat transcripts as well.
 *
 * The keys are the switches; `DEMO_SEED_PART_OPTIONS` below is how they are
 * described to a human. Both live here, beside the fixtures they count, so a
 * fixture that stops producing chat cannot leave a "2 conversations" label
 * behind on the dialog.
 */
export type DemoSeedParts = {
  settings: boolean;
  projects: boolean;
  approvals: boolean;
  snapshots: boolean;
  chats: boolean;
  pendingChanges: boolean;
  audit: boolean;
  drafts: boolean;
};

export type DemoSeedPartKey = keyof DemoSeedParts;

export type DemoSeedPartOption = {
  key: DemoSeedPartKey;
  label: string;
  /** One line, in the words a person choosing would use. */
  description: string;
  /** How many rows this piece writes, or null when it is not countable. */
  count: number | null;
  /**
   * True for the pieces that hang off a project and cannot exist without one
   * — approvals, versions, chat, staged changes and the audit trail are all
   * keyed by quote.
   */
  needsProjects: boolean;
};

/** Ordered the way the dialog lists them: the big things first. */
export const DEMO_SEED_PART_OPTIONS: readonly DemoSeedPartOption[] = [
  {
    key: "projects",
    label: "Projects and quotes",
    description: `${DEMO_COUNTS.projects} jobs across every status, ${DEMO_COUNTS.lineItems} costed lines, won and lost outcomes over five months`,
    count: DEMO_COUNTS.projects,
    needsProjects: false,
  },
  {
    key: "settings",
    label: "Company details and rates",
    description:
      "The demo company's address, phone, markup, labour rates and incentive figures. Overwrites the workspace's current pricing settings.",
    count: null,
    needsProjects: false,
  },
  {
    key: "drafts",
    label: "Unfinished drafts",
    description:
      "Half-finished sheets in three estimators' names, for the drafts list",
    count: DEMO_COUNTS.drafts,
    needsProjects: false,
  },
  {
    key: "approvals",
    label: "Approvals",
    description: "One waiting on a manager, one approved, one sent back",
    count: DEMO_COUNTS.approvals,
    needsProjects: true,
  },
  {
    key: "audit",
    label: "Change history",
    description:
      "Logged edits by three estimators across ten weeks, for the history panel and the manager report",
    count: DEMO_COUNTS.auditEntries,
    needsProjects: true,
  },
  {
    key: "chats",
    label: "Lumen conversations",
    description:
      "Projects that open the assistant with a conversation already in it",
    count: DEMO_COUNTS.chats,
    needsProjects: true,
  },
  {
    key: "snapshots",
    label: "Saved quote versions",
    description: "Earlier versions to compare a quote against",
    count: DEMO_COUNTS.snapshots,
    needsProjects: true,
  },
  {
    key: "pendingChanges",
    label: "Staged AI changes",
    description: "A batch of proposed edits waiting to be accepted or rejected",
    count: 1,
    needsProjects: true,
  },
];

/** Everything on — what the dialog opens with. */
export const ALL_DEMO_SEED_PARTS: DemoSeedParts = {
  settings: true,
  projects: true,
  approvals: true,
  snapshots: true,
  chats: true,
  pendingChanges: true,
  audit: true,
  drafts: true,
};

/**
 * Fills in what was not asked for and drops what cannot be honoured.
 *
 * Two rules, applied in one place so the server and the dialog cannot
 * disagree: a missing key means that piece is ON (an older client that sends
 * no selection gets the whole demo, as before), and every project-dependent
 * piece is forced OFF when the projects themselves are not being created —
 * otherwise a run asking for "approvals only" would quietly do nothing and
 * report success.
 */
export function normaliseDemoSeedParts(
  input?: Partial<DemoSeedParts> | null,
): DemoSeedParts {
  const merged: DemoSeedParts = { ...ALL_DEMO_SEED_PARTS, ...(input ?? {}) };
  if (merged.projects) return merged;
  for (const option of DEMO_SEED_PART_OPTIONS) {
    if (option.needsProjects) merged[option.key] = false;
  }
  return merged;
}

/** Whether a selection would write anything at all. */
export function anyDemoSeedPart(parts: DemoSeedParts): boolean {
  return Object.values(parts).some(Boolean);
}
