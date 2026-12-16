/**
 * Quick Quote complete field mapping: every supported field travels
 * extraction → review/merge → save/reopen → costing sheet → project args,
 * bound by stable keys to the existing DraftPayload / DraftGridRow contract.
 *
 * The model's output is mocked (NOT live AI runs): what is under test is the
 * grounding, merge, routing, pricing and generation code it flows through.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeQuote } from "@/lib/pricing";
import {
  type AiExtraction,
  type QuickQuoteIntake,
  type QuickQuotePayload,
  mergeIntake,
  splitLocation,
  suggestProjectName,
} from "@/lib/quickQuote";
import { readExtraction } from "@/lib/quickQuoteInstructions";
import {
  buildProposalSheet,
  intakeArgsFromSheet,
  proposalBlockers,
  quickQuotePriceSummary,
  quickQuoteReady,
} from "@/lib/quickQuoteProposal";
import { projectLineItems } from "@/lib/sheetModel";
import * as schema from "@/server/db/schema";
import {
  normalizeIntake,
  parseQuickQuotePayload,
} from "@/server/quickQuoteDrafts";
import { toAiShape } from "@/server/quickQuoteExtractCore";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({
  db: null as unknown,
  args: [] as Record<string, unknown>[],
}));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/researchOwner", () => ({
  requireResearchOwner: async () => ({
    ownerKey: "dana@example.com",
    ownerName: "Dana",
  }),
}));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({ authenticated: true }),
  getViewerIdentity: async () => ({
    authenticated: true,
    name: "Dana Estimator",
    email: "dana@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  ...(await import("./fakeSql")),
}));
vi.mock("@/services/ai/quickQuoteWording", () => ({
  generateScopeWording: async () => ({ text: "Scope.", source: "standard" }),
}));
vi.mock("@/services/db/projectService", () => ({
  deleteProject: vi.fn(async () => ({})),
}));
vi.mock("@/services/db/projectIntakeService", () => ({
  createProjectFromIntake: async ({
    data,
  }: {
    data: Record<string, unknown> & { intakeSnapshot: never };
  }) => {
    holder.args.push(data);
    const db = holder.db as FakeDb;
    const [p] = await db
      .insert(schema.projects)
      .values({
        name: data.name,
        customer: data.customer,
        model: "turnkey",
        intakeSnapshot: JSON.stringify(data.intakeSnapshot),
      })
      .returning();
    const [q] = await db
      .insert(schema.quotes)
      .values({ projectId: p.id, quoteNumber: `Q-${p.id}`, status: "draft" })
      .returning();
    await db.insert(schema.lineItems).values(
      projectLineItems(data.intakeSnapshot).map((li) => ({
        ...li,
        quoteId: q.id,
      })),
    );
    return { projectId: p.id as number, quoteId: q.id as number };
  },
}));

import { generateQuickQuoteProposal } from "@/services/db/quickQuoteProposalService";

const CBRE =
  "Make me a one-page quick proposal to retrofit and upgrade 100 light fixtures from fluorescent to LED lamps and drivers. Material cost per fixture is $30, labor is $50, and misc. materials/recycling is $5 per fixture. Customer name is CBRE, location is Harold Washington Library in Chicago.";

const c = (
  amount: number | null,
  unit: "per_fixture" | "per_hour" | "total" | "unknown" | null = null,
) => ({ amount, unit });

function ai(over: Partial<AiExtraction> = {}): AiExtraction {
  return {
    customer: null,
    projectName: null,
    location: null,
    scope: null,
    lines: [],
    requirements: [],
    exclusions: [],
    questions: [],
    ...over,
  };
}

/** The model's CBRE reading, including the duplicate it must not keep. */
const cbreAi = (over: Partial<AiExtraction> = {}) =>
  ai({
    customer: "CBRE",
    projectName: null,
    location: "Harold Washington Library in Chicago",
    scope: "turnkey",
    project: { siteName: "Harold Washington Library", city: "Chicago" },
    lines: [
      {
        existingFixture: "fluorescent",
        product: "LED lamps and drivers",
        quantity: 100,
        material: c(30, "per_fixture"),
        labor: c(50, "unknown"),
        misc: c(5, "per_fixture"),
        // Wrong: the combined charge must not also be charged as recycling.
        recycling: c(5, "per_fixture"),
      },
    ],
    additionalCosts: [
      {
        description: "misc. materials/recycling",
        amount: 5,
        basis: "per_fixture",
        appliesTo: null,
      },
    ],
    proposalFormat: "one_page",
    ...over,
  });

const read = (
  request: string,
  model: AiExtraction,
  clarifications: string[] = [],
) => readExtraction({ request, clarifications, context: [], ai: model });

/** Re-read with a clarification and merge, as the server does. */
function correct(
  prev: QuickQuoteIntake,
  request: string,
  clarifications: string[],
  model: AiExtraction,
) {
  const fresh = read(request, model, clarifications);
  return mergeIntake(prev, fresh, clarifications[clarifications.length - 1]);
}

const ctx = {
  estimatorName: "Dana Estimator",
  estimatorEmail: "dana@example.com",
  quickQuoteRef: "t",
  request: CBRE,
};

const withPricing = (
  i: QuickQuoteIntake,
  markupPct: number,
): QuickQuoteIntake => ({
  ...i,
  pricing: {
    ...i.pricing,
    markupPct,
    markupSource: "user",
    salesTaxPct: 0,
    taxSource: "user",
  },
});

describe("CBRE example, end to end", () => {
  const first = read(CBRE, cbreAi());
  const answered = correct(first, CBRE, ["labor is per fixture"], {
    ...cbreAi(),
    lines: [
      {
        ...cbreAi().lines[0],
        ref: first.lines[0].id,
        labor: c(50, "per_fixture"),
      },
    ],
  });
  const named: QuickQuoteIntake = {
    ...answered,
    projectName: {
      value: suggestProjectName(answered) as string,
      source: "user",
      edited: true,
    },
  };

  it("reads customer, site and city — no invented street address or ZIP", () => {
    expect(first.customer.value).toBe("CBRE");
    expect(first.location.value).toBe("Harold Washington Library in Chicago");
    expect(first.project?.siteName?.value).toBe("Harold Washington Library");
    expect(first.project?.city?.value).toBe("Chicago");
    expect(first.project?.address).toBeUndefined();
    expect(first.project?.postalCode).toBeUndefined();
  });

  it("keeps one fixture line with misc $5 (recycling included), no duplicate recycling or additional cost", () => {
    expect(first.lines).toHaveLength(1);
    const l = first.lines[0];
    expect(l).toMatchObject({
      existingFixture: "fluorescent",
      product: "LED lamps and drivers",
      quantity: 100,
      material: { amount: 30, unit: "per_fixture" },
      misc: { amount: 5, unit: "per_fixture" },
    });
    expect(l.misc?.label).toMatch(/misc\. materials\/recycling/i);
    expect(l.recycling).toBeUndefined();
    expect(first.additionalCosts).toBeUndefined();
    expect(first.budgets).toBeUndefined();
    expect(first.proposalFormat).toBe("one_page");
  });

  it("asks once about the labor unit, then resolves it on the same line", () => {
    expect(
      first.questions.filter((q) => q.field === "lines.0.labor"),
    ).toHaveLength(1);
    expect(answered.lines).toHaveLength(1);
    expect(answered.lines[0].id).toBe(first.lines[0].id);
    expect(answered.lines[0].labor).toMatchObject({
      amount: 50,
      unit: "per_fixture",
    });
    expect(answered.questions).toEqual([]);
    expect(answered.additionalCosts).toBeUndefined();
    expect(answered.lines[0].recycling).toBeUndefined();
  });

  it("totals $8,500 base cost; $8,500 at 0% and $8,950 at 15% material-only markup", () => {
    const zero = withPricing(named, 0);
    expect(proposalBlockers(zero)).toEqual([]);
    const b0 = buildProposalSheet(zero, ctx);
    const s0 = quickQuotePriceSummary(zero, b0);
    expect(s0).toMatchObject({
      materialCost: 3000,
      labor: 5000,
      misc: 500,
      recycling: 0,
      projectCharges: 0,
      baseCost: 8500,
      total: 8500,
    });
    const fifteen = withPricing(named, 15);
    const s15 = quickQuotePriceSummary(
      fifteen,
      buildProposalSheet(fifteen, ctx),
    );
    expect(s15.baseCost).toBe(8500); // base cost is not the selling price
    expect(s15.materialSell).toBeCloseTo(3450, 6);
    expect(s15.total).toBe(8950);
  });

  it("maps to the costing sheet by field, with honest labor-minute and format notes", () => {
    const b = buildProposalSheet(withPricing(named, 15), ctx);
    expect(b.sheet).toMatchObject({
      customer: "CBRE",
      city: "Chicago",
      address: "",
      postalCode: "",
      materialMode: "material_supply",
      estimatorName: "Dana Estimator",
      additionalItems: [],
      equipmentBudget: 0,
    });
    expect(b.sheet.rows).toHaveLength(1);
    expect(b.sheet.rows[0]).toMatchObject({
      description: "fluorescent",
      ledRetrofit: "LED lamps and drivers",
      qty: 100,
      materialCost: 30,
      markupPct: 15,
      miscCost: 5,
      recyclingCost: 0,
      wattsBefore: null,
      wattsAfter: null,
      laborMinutes: 30, // $50 at the $100/hr carrier rate
    });
    expect(b.sheet.rows[0].notes).toMatch(/not a measured installation time/);
    expect(b.sheet.rows[0].notes).toMatch(/recycling is included/);
    expect(b.sheet.note).toMatch(/Site: Harold Washington Library/);
    expect(b.format).toEqual({
      requested: "one_page",
      delivered: "standard_with_one_page_summary",
    });
    expect(b.notes.join(" ")).toMatch(/not limited to one page/);
    expect(b.notes.join(" ")).toMatch(/signed-in user/);
  });
});

describe("misc and recycling charges", () => {
  const req = (t: string) =>
    `Retrofit 40 2x4 troffers to Product A, material $80 per fixture, labor $30 per fixture, ${t}. Customer Acme, location Chicago, IL.`;
  const base = (t: string, over: Partial<AiExtraction["lines"][number]>) =>
    read(
      req(t),
      ai({
        customer: "Acme",
        location: "Chicago, IL",
        scope: "turnkey",
        lines: [
          {
            existingFixture: "2x4 troffers",
            product: "Product A",
            quantity: 40,
            material: c(80),
            labor: c(30),
            ...over,
          },
        ],
      }),
    );

  it("separately stated misc and recycling populate their own fields", () => {
    const i = base(
      "misc materials $3 per fixture and recycling $2 per fixture",
      {
        misc: c(3, "per_fixture"),
        recycling: c(2, "per_fixture"),
      },
    );
    expect(i.lines[0].misc).toMatchObject({ amount: 3, unit: "per_fixture" });
    expect(i.lines[0].recycling).toMatchObject({
      amount: 2,
      unit: "per_fixture",
    });
    expect(i.additionalCosts).toBeUndefined();
  });

  it("recycling alone goes to the recycling field, even when the model files it as an additional cost", () => {
    const i = read(
      req("recycling $5 per fixture"),
      ai({
        customer: "Acme",
        location: "Chicago, IL",
        scope: "turnkey",
        lines: [
          {
            existingFixture: "2x4 troffers",
            product: "Product A",
            quantity: 40,
            material: c(80),
            labor: c(30),
          },
        ],
        additionalCosts: [
          {
            description: "recycling",
            amount: 5,
            basis: "per_fixture",
            appliesTo: null,
          },
        ],
      }),
    );
    expect(i.lines[0].recycling).toMatchObject({ amount: 5 });
    expect(i.lines[0].misc).toBeUndefined();
    expect(i.additionalCosts).toBeUndefined();
  });

  it("a line total divides exactly or is charged once — never rounded or multiplied", () => {
    const ok = base("misc total $300", { misc: c(300, "total") });
    expect(ok.lines[0].misc).toMatchObject({ amount: 300, unit: "total" });
    const p = withPricing(
      { ...ok, projectName: { value: "P", source: "user" } },
      0,
    );
    expect(buildProposalSheet(p, ctx).sheet.rows[0].miscCost).toBe(7.5);

    const odd: QuickQuoteIntake = {
      ...p,
      lines: [
        {
          ...p.lines[0],
          quantity: 3,
          misc: { amount: 100, unit: "total", source: "user" },
        },
      ],
    };
    const b = buildProposalSheet(odd, ctx);
    expect(b.sheet.rows[0].miscCost).toBe(0);
    expect(b.sheet.additionalItems).toEqual([
      expect.objectContaining({ amount: 100 }),
    ]);
    expect(b.notes.join(" ")).toMatch(/doesn't divide evenly.*not rounded/);
    expect(quickQuotePriceSummary(odd, b).baseCost).toBe(3 * 80 + 3 * 30 + 100);
  });

  it("flat equipment, dumpster, sample and misc charges fill the project budgets, not additional costs", () => {
    const text =
      "100 Product A at $30 per fixture, labor $50 per fixture. Lift rental $750 total, dumpster $400, samples $150, project misc $200, permit fee $300 total.";
    const i = read(
      text,
      ai({
        scope: "turnkey",
        lines: [
          {
            existingFixture: null,
            product: "Product A",
            quantity: 100,
            material: c(30),
            labor: c(50),
          },
        ],
        budgets: {
          equipment: { amount: 750, notes: "Lift rental" },
          dumpster: { amount: 400, notes: null },
          sample: { amount: 150, notes: null },
          misc: { amount: 200, notes: "project misc" },
        },
        additionalCosts: [
          {
            description: "permit fee",
            amount: 300,
            basis: "lump_sum",
            appliesTo: null,
          },
        ],
      }),
    );
    expect(i.budgets?.equipment?.amount).toBe(750);
    expect(i.budgets?.dumpster?.amount).toBe(400);
    expect(i.budgets?.sample?.amount).toBe(150);
    expect(i.budgets?.misc?.amount).toBe(200);
    expect(i.additionalCosts?.map((x) => x.description)).toEqual([
      "permit fee",
    ]);
    const ready = withPricing(
      {
        ...i,
        customer: { value: "Acme", source: "user" },
        projectName: { value: "P", source: "user" },
        location: { value: "Chicago, IL", source: "user" },
      },
      0,
    );
    const b = buildProposalSheet(ready, ctx);
    expect(b.sheet).toMatchObject({
      equipmentBudget: 750,
      dumpsterBudget: 400,
      sampleBudget: 150,
      miscCostsBudget: 200,
    });
    expect(b.sheet.additionalItems).toHaveLength(1);
    // Each charge counted exactly once.
    expect(quickQuotePriceSummary(ready, b).baseCost).toBe(
      3000 + 5000 + 750 + 400 + 150 + 200 + 300,
    );
  });

  it("a per-fixture charge across several lines asks which lines, then lands on them", () => {
    const text =
      "40 Product A at $80 each and 25 Product B at $150 each, labor $30 per fixture, misc materials $2 per fixture.";
    const model = ai({
      scope: "turnkey",
      lines: [
        {
          existingFixture: null,
          product: "Product A",
          quantity: 40,
          material: c(80),
          labor: c(30),
        },
        {
          existingFixture: null,
          product: "Product B",
          quantity: 25,
          material: c(150),
          labor: c(30),
        },
      ],
      additionalCosts: [
        {
          description: "misc materials",
          amount: 2,
          basis: "per_fixture",
          appliesTo: null,
        },
      ],
    });
    const i = read(text, model);
    expect(i.additionalCosts).toHaveLength(1);
    expect(i.questions.some((q) => q.field.endsWith(".appliesTo"))).toBe(true);
    const clar = ["misc applies to all fixtures"];
    const after = correct(i, text, clar, {
      ...model,
      additionalCosts: [{ ...model.additionalCosts![0], appliesTo: "all" }],
    });
    expect(after.additionalCosts).toBeUndefined();
    expect(after.lines.map((l) => l.misc?.amount)).toEqual([2, 2]);
    expect(after.lines).toHaveLength(2);
  });
});

describe("every supported field survives extraction → save/reopen → sheet → project", () => {
  const REQ = [
    "Quote for Acme Corp, project name is Riverside Library Retrofit.",
    "Location: 123 Main St, Springfield, IL 62701. Building/unit Suite 4, country USA.",
    "Contact Jane Doe, jane@acme.com. Building type library, utility company ComEd.",
    "Estimator is Sam Lee, sam@lumen.test. Turnkey.",
    "Scope: retrofit troffers to LED.",
    "Line: 20 2x4 T8 troffers to LED panel kits, existing 64 watts per fixture, proposed 0 watts per fixture after delamping,",
    "material $90 per fixture, markup on this line 20%, labor $40 per fixture, about 30 minutes per fixture,",
    "misc materials $4 per fixture, recycling $3 per fixture, incentive $10 per fixture, line note: ceiling grid is fragile.",
    "Material markup 15%. Sales tax 10.25%. Internal labor rate $85 per hour.",
    "Incentives through ComEd Energy Efficiency Program: project incentive $1,000, incentive $0.50 per watt.",
    "Electricity rate $0.12 per kWh, 4,000 annual operating hours.",
    "Equipment: lift rental $750 total. Dumpster $400. Samples $150. Project misc $200. Permit fee $300 total.",
    "Note: work after hours only. Requirement: union labor. Exclusion: ceiling repairs. One page proposal please.",
  ].join("\n");
  const model = ai({
    customer: "Acme Corp",
    projectName: "Riverside Library Retrofit",
    location: "123 Main St, Springfield, IL 62701",
    scope: "turnkey",
    project: {
      address: "123 Main St",
      buildingUnit: "Suite 4",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
      country: "USA",
      contactPerson: "Jane Doe",
      contactEmail: "jane@acme.com",
      buildingType: "library",
      utilityCompany: "ComEd",
      scopeSummary: "retrofit troffers to LED",
      estimatorName: "Sam Lee",
      estimatorEmail: "sam@lumen.test",
      siteName: "Made Up Site", // not in the text: dropped
    },
    lines: [
      {
        existingFixture: "2x4 T8 troffers",
        product: "LED panel kits",
        quantity: 20,
        material: c(90, "per_fixture"),
        labor: c(40, "per_fixture"),
        laborHours: { value: 30, basis: "per_fixture", unit: "minutes" },
        misc: c(4, "per_fixture"),
        recycling: c(3, "per_fixture"),
        incentive: c(10, "per_fixture"),
        wattsBefore: 64,
        wattsAfter: 0,
        markupPct: 20,
        notes: "ceiling grid is fragile",
      },
    ],
    pricing: {
      markupPct: 15,
      salesTaxPct: 10.25,
      internalLaborRate: 85,
      incentivesEnabled: true,
      incentiveProgramName: "ComEd Energy Efficiency Program",
      incentiveAmount: 1000,
      incentivePerWatt: 0.5,
      energyRatePerKwh: 0.12,
      annualOperatingHours: 4000,
    },
    budgets: {
      equipment: { amount: 750, notes: "lift rental" },
      dumpster: { amount: 400, notes: null },
      sample: { amount: 150, notes: null },
      misc: { amount: 200, notes: null },
    },
    additionalCosts: [
      {
        description: "Permit fee",
        amount: 300,
        basis: "lump_sum",
        appliesTo: null,
      },
    ],
    proposalFormat: "one_page",
    notes: ["work after hours only"],
    requirements: ["union labor"],
    exclusions: ["ceiling repairs"],
  });

  const extracted = read(REQ, model);

  it("grounds every field in the user's words", () => {
    expect(extracted.questions).toEqual([]);
    expect(extracted.project?.siteName).toBeUndefined();
    const p = extracted.project ?? {};
    expect(
      Object.fromEntries(Object.entries(p).map(([k, f]) => [k, f?.value])),
    ).toEqual({
      address: "123 Main St",
      buildingUnit: "Suite 4",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
      country: "USA",
      contactPerson: "Jane Doe",
      contactEmail: "jane@acme.com",
      buildingType: "library",
      utilityCompany: "ComEd",
      scopeSummary: "retrofit troffers to LED",
      estimatorName: "Sam Lee",
      estimatorEmail: "sam@lumen.test",
    });
    const l = extracted.lines[0];
    expect(l.wattsBefore?.value).toBe(64);
    expect(l.wattsAfter?.value).toBe(0); // explicit zero kept
    expect(l.markupPct?.value).toBe(20);
    expect(l.laborHours).toMatchObject({ value: 30, unit: "minutes" });
    expect(l.notes).toBe("ceiling grid is fragile");
    expect(l.incentive?.amount).toBe(10);
    expect(extracted.pricing).toMatchObject({
      markupPct: 15,
      markupSource: "user",
      salesTaxPct: 10.25,
      taxSource: "user",
      incentivesEnabled: true,
      incentiveProgramName: { value: "ComEd Energy Efficiency Program" },
    });
    expect(extracted.pricing?.rates).toMatchObject({
      internalLaborRate: { value: 85 },
      incentiveAmount: { value: 1000 },
      incentivePerWatt: { value: 0.5 },
      energyRatePerKwh: { value: 0.12 },
      annualOperatingHours: { value: 4000 },
    });
    expect(extracted.generalNotes).toEqual(["work after hours only"]);
  });

  it("round-trips through save/reopen and the AI shape without losing anything", () => {
    const payload: QuickQuotePayload = {
      version: 1,
      request: REQ,
      clarifications: [],
      intake: extracted,
      defaults: [],
    };
    const reopened = parseQuickQuotePayload(JSON.stringify(payload));
    expect(reopened?.intake).toEqual(normalizeIntake(extracted));
    const shape = toAiShape(extracted);
    expect(shape.lines[0]).toMatchObject({
      ref: extracted.lines[0].id,
      misc: { amount: 4 },
      recycling: { amount: 3 },
      wattsAfter: 0,
    });
    expect(shape.pricing.internalLaborRate).toBe(85);
    expect(shape.project.city).toBe("Springfield");
  });

  it("builds the sheet and the createProjectFromIntake arguments from every reviewed value", () => {
    expect(quickQuoteReady(extracted)).toBe(true);
    const b = buildProposalSheet(extracted, ctx);
    const s = b.sheet;
    expect(s).toMatchObject({
      projectName: "Riverside Library Retrofit",
      customer: "Acme Corp",
      estimatorName: "Sam Lee",
      estimatorEmail: "sam@lumen.test",
      address: "123 Main St",
      buildingUnit: "Suite 4",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
      country: "USA",
      contactPerson: "Jane Doe",
      contactEmail: "jane@acme.com",
      buildingType: "library",
      utilityCompany: "ComEd",
      scope: "retrofit troffers to LED",
      internalLaborRate: 85,
      materialMode: "material_supply",
      incentivesEnabled: true,
      incentiveAmount: 1000,
      incentiveProgramName: "ComEd Energy Efficiency Program",
      energyRatePerKwh: 0.12,
      annualOperatingHours: 4000,
      incentivePerWatt: 0.5,
      salesTaxPct: 10.25,
      equipmentBudget: 750,
      dumpsterBudget: 400,
      sampleBudget: 150,
      miscCostsBudget: 200,
    });
    expect(s.additionalItems).toEqual([
      expect.objectContaining({ label: "Permit fee", amount: 300 }),
    ]);
    expect(s.rows[0]).toMatchObject({
      description: "2x4 T8 troffers",
      ledRetrofit: "LED panel kits",
      qty: 20,
      wattsBefore: 64,
      wattsAfter: 0,
      materialCost: 90,
      markupPct: 20,
      miscCost: 4,
      recyclingCost: 3,
      incentivePerFixture: 10,
    });
    // $40 at $85/hr carried exactly, not the stated 30 minutes.
    expect((s.rows[0].laborMinutes / 60) * 85).toBeCloseTo(40, 3);
    expect(s.rows[0].notes).toMatch(/ceiling grid is fragile/);
    expect(s.rows[0].notes).toMatch(/Stated installation time: 30 minutes/);
    expect(s.note).toMatch(/work after hours only/);
    expect(s.note).toMatch(/union labor/);
    expect(s.note).toMatch(/ceiling repairs/);

    const args = intakeArgsFromSheet(s);
    expect(args).toMatchObject({
      buildingUnit: "Suite 4",
      postalCode: "62701",
      country: "USA",
      contactPerson: "Jane Doe",
      contactEmail: "jane@acme.com",
      buildingType: "library",
      utilityCompany: "ComEd",
      incentivesEnabled: true,
      incentiveAmount: 1000,
      incentiveProgramName: "ComEd Energy Efficiency Program",
      equipmentBudget: 750,
      dumpsterBudget: 400,
      sampleBudget: 150,
      miscCostsBudget: 200,
    });

    // The costing sheet projection prices it with the same engine.
    const items = projectLineItems(s);
    const fixture = items.find((x) => x.kind === "fixture");
    expect(fixture).toMatchObject({ wattsBefore: 64, wattsAfter: 0 });
    const q = computeQuote(
      items,
      {
        materialMarkupPct: 0,
        depositPct: 0,
        incentivePerWatt: 0.5,
        energyRatePerKwh: 0.12,
        annualOperatingHours: 4000,
        madeInIllinoisBonusPct: 0,
        salesTaxPct: 10.25,
      },
      "turnkey",
    );
    expect(q.materials).toBeCloseTo(20 * 90 * 1.2, 6);
    expect(q.misc).toBeCloseTo(80, 6);
    expect(q.recycling).toBeCloseTo(60, 6);
  });
});

describe("follow-up corrections", () => {
  const first = read(CBRE, cbreAi());
  const line0 = () => cbreAi().lines[0];

  it("repeated corrections: the latest amount wins and the settled unit is kept", () => {
    let i = correct(first, CBRE, ["labor is $50 per fixture"], {
      ...cbreAi(),
      lines: [
        { ...line0(), ref: first.lines[0].id, labor: c(50, "per_fixture") },
      ],
    });
    const clar1 = ["labor is $50 per fixture", "make labor $60 per fixture"];
    i = correct(i, CBRE, clar1, {
      ...cbreAi(),
      lines: [
        { ...line0(), ref: first.lines[0].id, labor: c(60, "per_fixture") },
      ],
    });
    const clar2 = [...clar1, "actually labor is $55"];
    i = correct(i, CBRE, clar2, {
      ...cbreAi(),
      lines: [{ ...line0(), ref: first.lines[0].id, labor: c(55, "unknown") }],
    });
    expect(i.lines).toHaveLength(1);
    expect(i.lines[0].labor).toMatchObject({ amount: 55, unit: "per_fixture" });
    expect(i.questions).toEqual([]);
    expect(i.lines[0].misc?.amount).toBe(5);
  });

  it("renaming the product updates the same line, keeping quantity and costs", () => {
    const clar = ["change the product to Philips LED retrofit kit"];
    const i = correct(first, CBRE, clar, {
      ...cbreAi(),
      lines: [
        {
          ...line0(),
          ref: first.lines[0].id,
          product: "Philips LED retrofit kit",
          quantity: null,
          material: c(null),
          labor: c(null),
          misc: null,
        },
      ],
    });
    expect(i.lines).toHaveLength(1);
    expect(i.lines[0]).toMatchObject({
      id: first.lines[0].id,
      product: "Philips LED retrofit kit",
      quantity: 100,
      material: { amount: 30 },
      misc: { amount: 5 },
    });
  });

  it("adds a line only when another fixture scope is requested", () => {
    const text = `${CBRE}\nAlso add 10 exit signs to LED exit signs, material $40 per fixture, labor $20 per fixture.`;
    const i = correct(first, text, ["add 10 exit signs"], {
      ...cbreAi(),
      lines: [
        { ...line0(), ref: first.lines[0].id },
        {
          existingFixture: "exit signs",
          product: "LED exit signs",
          quantity: 10,
          material: c(40),
          labor: c(20),
        },
      ],
    });
    expect(i.lines).toHaveLength(2);
    expect(i.lines[0].id).toBe(first.lines[0].id);
    expect(i.lines[1]).toMatchObject({
      quantity: 10,
      product: "LED exit signs",
    });
  });

  it("keeps unrelated manual edits, and allows a deliberate clear", () => {
    const edited: QuickQuoteIntake = {
      ...first,
      project: {
        ...first.project,
        contactPerson: { value: "Pat", source: "user", edited: true },
      },
    };
    const clar = ["remove the misc charge"];
    const i = correct(edited, CBRE, clar, {
      ...cbreAi(),
      lines: [{ ...line0(), ref: first.lines[0].id, clear: ["misc"] }],
    });
    expect(i.project?.contactPerson?.value).toBe("Pat");
    expect(i.lines[0].misc).toMatchObject({ amount: null, edited: true });
    expect(i.additionalCosts).toBeUndefined();
    // A later unrelated re-read does not bring it back.
    const again = correct(i, CBRE, [...clar, "customer is CBRE"], cbreAi());
    expect(again.lines[0].misc?.amount ?? null).toBeNull();
  });

  it("pricing corrections in natural language: the latest statement wins", () => {
    const r = read(CBRE, cbreAi(), [
      "material markup 15%",
      "tax 8%",
      "change it: material markup 20%",
      "no tax",
    ]);
    expect(r.pricing).toMatchObject({
      markupPct: 20,
      markupSource: "user",
      salesTaxPct: 0,
      taxSource: "user",
    });
  });
});

describe("units, hours and missing values", () => {
  const text =
    "30 Product A, material is $50 per fixture, labor is $50 per hour, 2 hours per fixture. Customer Acme, location Chicago, IL. Project name is P.";
  const model = ai({
    customer: "Acme",
    projectName: "P",
    location: "Chicago, IL",
    scope: "turnkey",
    lines: [
      {
        existingFixture: null,
        product: "Product A",
        quantity: 30,
        material: c(50),
        labor: c(50),
        laborHours: { value: 2, basis: "per_fixture" },
        wattsBefore: 32, // not in the text: stays unknown
      },
    ],
  });

  it("identical amounts with different units stay apart; hourly labor uses the stated time", () => {
    const i = withPricing(read(text, model), 0);
    expect(i.lines[0].material.unit).toBe("per_fixture");
    expect(i.lines[0].labor.unit).toBe("per_hour");
    expect(i.lines[0].wattsBefore).toBeUndefined();
    const b = buildProposalSheet(i, ctx);
    expect(b.laborTotal).toBe(3000);
    expect(b.sheet.rows[0].wattsBefore).toBeNull();
    expect(b.sheet.internalLaborRate).toBe(50);
    expect(b.sheet.rows[0].laborMinutes).toBe(120);
  });

  it("hourly labor without time blocks generation; minutes work too", () => {
    const noTime = withPricing(
      read(text.replace(", 2 hours per fixture", ""), {
        ...model,
        lines: [{ ...model.lines[0], laborHours: null }],
      }),
      0,
    );
    expect(quickQuoteReady(noTime)).toBe(false);
    expect(proposalBlockers(noTime).join(" ")).toMatch(/no labor time/);
    const minutes = withPricing(
      read(text.replace("2 hours per fixture", "30 minutes per fixture"), {
        ...model,
        lines: [
          {
            ...model.lines[0],
            laborHours: { value: 30, basis: "per_fixture", unit: "minutes" },
          },
        ],
      }),
      0,
    );
    expect(buildProposalSheet(minutes, ctx).laborTotal).toBe(30 * 25);
  });

  it("a labor total is not multiplied by quantity", () => {
    const t =
      "100 Product A, material $30 per fixture, labor total $5,000. Customer Acme, location Chicago, IL. Project name is P.";
    const i = withPricing(
      read(t, {
        ...model,
        lines: [
          {
            existingFixture: null,
            product: "Product A",
            quantity: 100,
            material: c(30),
            labor: c(5000),
          },
        ],
      }),
      0,
    );
    expect(i.lines[0].labor.unit).toBe("total");
    expect(buildProposalSheet(i, ctx).laborTotal).toBe(5000);
  });

  it("splits a location into parts without inventing any", () => {
    expect(splitLocation("Harold Washington Library in Chicago")).toEqual({
      siteName: "Harold Washington Library",
      city: "Chicago",
    });
    expect(splitLocation("123 Main St, Springfield, IL 62701")).toEqual({
      address: "123 Main St",
      city: "Springfield",
      state: "IL",
      postalCode: "62701",
    });
    expect(splitLocation("Chicago")).toEqual({});
  });
});

describe("older drafts and historical prices", () => {
  /** A draft saved before line charges, project details or budgets existed. */
  const legacy: QuickQuotePayload = JSON.parse(
    JSON.stringify({
      version: 1,
      request: CBRE,
      clarifications: ["labor is per fixture"],
      defaults: [],
      intake: {
        customer: { value: "CBRE", source: "user" },
        projectName: { value: "HWL", source: "user" },
        location: {
          value: "Harold Washington Library in Chicago",
          source: "user",
        },
        scope: { value: "turnkey", source: "user" },
        lines: [
          {
            id: "line_old",
            product: "LED lamps and drivers",
            existingFixture: "fluorescent",
            quantity: 100,
            material: { amount: 30, unit: "per_fixture", source: "user" },
            labor: { amount: 50, unit: "per_fixture", source: "user" },
          },
        ],
        additionalCosts: [
          {
            id: "cost_old",
            description: "misc. materials/recycling",
            amount: 5,
            basis: "per_fixture",
            appliesTo: null,
            source: "user",
          },
        ],
        requirements: [],
        exclusions: [],
        questions: [],
        pricing: {
          markupPct: 0,
          markupSource: "user",
          salesTaxPct: 0,
          taxSource: "user",
        },
      },
    }),
  );

  it("loads unchanged and prices the combined charge once, in Misc", () => {
    const p = parseQuickQuotePayload(JSON.stringify(legacy));
    expect(p?.intake.additionalCosts).toHaveLength(1); // not rewritten on load
    const i = p?.intake as QuickQuoteIntake;
    expect(quickQuoteReady(i)).toBe(true);
    const b = buildProposalSheet(i, ctx);
    expect(b.sheet.rows[0]).toMatchObject({ miscCost: 5, recyclingCost: 0 });
    expect(b.sheet.city).toBe("Chicago");
    expect(b.sheet.address).toBe("");
    expect(quickQuotePriceSummary(i, b).total).toBe(8500);
  });

  it("folds the legacy charge onto the line at the next correction, counted once", () => {
    const i = parseQuickQuotePayload(JSON.stringify(legacy))
      ?.intake as QuickQuoteIntake;
    const next = correct(i, CBRE, ["customer is CBRE"], {
      ...cbreAi(),
      lines: [{ ...cbreAi().lines[0], ref: "line_old", labor: c(50) }],
    });
    expect(next.additionalCosts).toBeUndefined();
    expect(next.lines[0].misc?.amount).toBe(5);
    const b = buildProposalSheet(next, ctx);
    expect(quickQuotePriceSummary(next, b).baseCost).toBe(8500);
  });

  it("confirmed historical prices keep their provenance through a re-read and into the sheet", () => {
    const origin = {
      quoteId: 9,
      quoteNumber: "Q-00009",
      date: "2026-03-02T00:00:00.000Z",
      dateLabel: "sent" as const,
      lineDescription: "LED kit",
    };
    const hist: QuickQuoteIntake = withPricing(
      {
        ...(parseQuickQuotePayload(JSON.stringify(legacy))
          ?.intake as QuickQuoteIntake),
        additionalCosts: undefined,
        lines: [
          {
            id: "line_old",
            product: "LED lamps and drivers",
            existingFixture: "fluorescent",
            quantity: 100,
            material: {
              amount: 28,
              unit: "per_fixture",
              source: "previous_quote",
              origin,
            },
            labor: { amount: 50, unit: "per_fixture", source: "user" },
            basedOn: origin,
          },
        ],
        sourceQuote: {
          status: "applied",
          ref: null,
          quoteId: 9,
          projectId: 9,
          quoteNumber: "Q-00009",
          projectName: "Old job",
          date: origin.date,
          dateLabel: "sent",
          pricesConfirmed: true,
        },
      },
      0,
    );
    const reread = mergeIntake(
      hist,
      read(
        CBRE,
        cbreAi({ lines: [{ ...cbreAi().lines[0], material: c(null) }] }),
      ),
      "customer is CBRE",
    );
    expect(reread.lines[0].material).toMatchObject({
      amount: 28,
      source: "previous_quote",
    });
    const b = buildProposalSheet(reread, ctx);
    expect(b.sheet.rows[0].notes).toMatch(/historical price from Q-00009/);
    expect(b.sheet.note).toMatch(/confirmed by the estimator/);
  });
});

describe("generation carries the reviewed values to the project", () => {
  let db: FakeDb;
  beforeEach(() => {
    holder.args = [];
    db = new FakeDb({
      projects: schema.projects,
      quotes: schema.quotes,
      lineItems: schema.lineItems,
      quickQuoteDrafts: schema.quickQuoteDrafts,
    });
    holder.db = db;
  });

  it("passes city, site note, budgets and line charges — no hardcoded blanks — and retries safely", async () => {
    const first = read(CBRE, cbreAi());
    const intake = withPricing(
      {
        ...correct(first, CBRE, ["labor is per fixture"], {
          ...cbreAi(),
          lines: [
            {
              ...cbreAi().lines[0],
              ref: first.lines[0].id,
              labor: c(50, "per_fixture"),
            },
          ],
        }),
        projectName: { value: "HWL LED retrofit", source: "user" },
        project: {
          ...first.project,
          contactPerson: { value: "Pat Lee", source: "user", edited: true },
        },
      },
      15,
    );
    const payload: QuickQuotePayload = {
      version: 1,
      request: CBRE,
      clarifications: ["labor is per fixture"],
      intake,
      defaults: [],
    };
    const key = "client-request-map-0001";
    db.seed(schema.quickQuoteDrafts, [
      {
        id: 3,
        ownerKey: "dana@example.com",
        ownerName: "Dana",
        clientRequestId: key,
        title: "t",
        status: "incomplete",
        request: CBRE,
        payload: JSON.stringify(payload),
        payloadVersion: 1,
        projectId: null,
        quoteId: null,
        generationStatus: "idle",
        generationStartedAt: null,
        wordingSource: null,
        generatedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    const res = await generateQuickQuoteProposal({
      data: { id: 3, clientRequestId: key, payload },
    });
    await generateQuickQuoteProposal({
      data: { id: res.draft.id, clientRequestId: key, payload },
    });
    expect(holder.args).toHaveLength(1);
    const a = holder.args[0];
    expect(a).toMatchObject({
      customer: "CBRE",
      city: "Chicago",
      address: "",
      contactPerson: "Pat Lee",
      estimatorName: "Dana Estimator",
      materialSupplyMode: "material_supply",
      incentivesEnabled: false,
    });
    expect(String(a.notes)).toMatch(/Site: Harold Washington Library/);
    const lines = db.all(schema.lineItems);
    expect(lines.filter((l) => l.kind === "fixture")).toHaveLength(1);
    expect(lines.filter((l) => l.kind === "equipment")).toHaveLength(0);
    const q = computeQuote(
      lines as never,
      {
        materialMarkupPct: 0,
        depositPct: 0,
        incentivePerWatt: 0,
        energyRatePerKwh: 0,
        annualOperatingHours: 0,
        madeInIllinoisBonusPct: 0,
      },
      "turnkey",
    );
    expect(q.net).toBeCloseTo(8950, 6);
    expect(db.one(schema.quickQuoteDrafts).status).toBe("proposal_generated");
  });
});
