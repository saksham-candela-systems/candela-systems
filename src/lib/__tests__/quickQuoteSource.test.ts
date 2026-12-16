import { describe, expect, it } from "vitest";
import { computeQuote } from "@/lib/pricing";
import {
  type QuickQuoteIntake,
  type QuickQuoteLine,
  emptyIntake,
} from "@/lib/quickQuote";
import { buildProposalSheet, proposalBlockers } from "@/lib/quickQuoteProposal";
import {
  SEPARATE,
  type SourceQuoteRow,
  applySourcePlan,
  buildSourcePlan,
  choiceProblems,
  defaultChoices,
  rankSourceQuotes,
} from "@/lib/quickQuoteSource";
import { projectLineItems } from "@/lib/sheetModel";

const row = (over: Partial<SourceQuoteRow>): SourceQuoteRow => ({
  quoteId: 1,
  projectId: 1,
  quoteNumber: "Q-00018",
  projectName: "ABC Plant relamp",
  customer: "ABC Manufacturing",
  model: "turnkey",
  scope: "Turnkey (material and installation)",
  date: "2026-03-02T00:00:00.000Z",
  dateLabel: "sent",
  lines: [
    {
      key: "r1",
      description: "Product X 2x4 troffer",
      ledRetrofit: null,
      qty: 120,
      materialCostPer: 110,
      laborCostPer: 40,
    },
    {
      key: "r2",
      description: "High bay 150W",
      ledRetrofit: null,
      qty: 30,
      materialCostPer: 210,
      laborCostPer: 75,
    },
  ],
  notInherited: ["Sales tax 10.25%", "Incentives", "Material markup 20%"],
  ...over,
});

const ROWS: SourceQuoteRow[] = [
  row({}),
  row({
    quoteId: 2,
    projectId: 2,
    quoteNumber: "Q-00022",
    projectName: "ABC Warehouse",
    date: "2026-05-10T00:00:00.000Z",
    lines: [
      {
        key: "w1",
        description: "Vapor tight 4ft",
        ledRetrofit: null,
        qty: 60,
        materialCostPer: 95,
        laborCostPer: 35,
      },
    ],
  }),
  row({
    quoteId: 3,
    projectId: 3,
    quoteNumber: "Q-00030",
    projectName: "Globex office",
    customer: "Globex",
    model: "labor",
    lines: [
      {
        key: "g1",
        description: "Wall pack",
        ledRetrofit: null,
        qty: 12,
        materialCostPer: null,
        laborCostPer: 55,
      },
    ],
    notInherited: [],
  }),
];

const missing = { amount: null, unit: null, source: "missing" as const };
const line = (over: Partial<QuickQuoteLine>): QuickQuoteLine => ({
  id: `l-${Math.random().toString(36).slice(2)}`,
  product: null,
  quantity: null,
  material: missing,
  labor: missing,
  ...over,
});
const intakeWith = (
  lines: QuickQuoteLine[],
  over: Partial<QuickQuoteIntake> = {},
): QuickQuoteIntake => ({
  ...emptyIntake(),
  lines,
  ...over,
});

describe("finding previous quotes", () => {
  it("finds an explicit quote number (with or without leading zeros) but never auto-applies", () => {
    const r = rankSourceQuotes(emptyIntake(), "Use Q-00018", ROWS);
    expect(r.candidates.map((c) => c.quoteNumber)).toEqual(["Q-00018"]);
    expect(r.candidates[0].reasons[0]).toBe("Quote number Q-00018");
    expect(
      rankSourceQuotes(emptyIntake(), "q-18", ROWS).candidates[0].quoteNumber,
    ).toBe("Q-00018");
  });

  it("reports a quote number that doesn't exist", () => {
    const r = rankSourceQuotes(emptyIntake(), "Q-00999", ROWS);
    expect(r.candidates).toEqual([]);
    expect(r.message).toBe("No quote numbered Q-00999 was found.");
  });

  it("flags an ambiguous name instead of choosing", () => {
    const r = rankSourceQuotes(emptyIntake(), "ABC", ROWS);
    expect(r.candidates.map((c) => c.quoteNumber).sort()).toEqual([
      "Q-00018",
      "Q-00022",
    ]);
    expect(r.ambiguous).toBe(true);
    expect(r.message).toMatch(/Several quotes match/);
  });

  it("ranks by similarity with reasons and differences", () => {
    const intake = intakeWith(
      [line({ product: "Product X troffer", quantity: 100 })],
      {
        scope: { value: "turnkey", source: "user" },
      },
    );
    const r = rankSourceQuotes(intake, "", ROWS);
    expect(r.candidates[0].quoteNumber).toBe("Q-00018");
    expect(r.candidates[0].reasons.join(" ")).toMatch(
      /similar line: “Product X 2x4 troffer”/,
    );
    expect(r.candidates[0].differences.join(" ")).toMatch(
      /100 requested vs 120/,
    );
    expect(r.candidates[0].differences.join(" ")).toMatch(/High bay 150W/);
  });

  it("returns nothing (so 'Continue from scratch' is the way on) when nothing matches", () => {
    const r = rankSourceQuotes(emptyIntake(), "Initech", ROWS);
    expect(r.candidates).toEqual([]);
    expect(r.message).toBe("No previous quotes match “Initech”.");
  });
});

describe("previewing and applying a source", () => {
  it("requires choosing a source line when the intake line can't be tied to one", () => {
    const intake = intakeWith([line({ quantity: 100 })]);
    const plan = buildSourcePlan(intake, ROWS[0]);
    const choices = defaultChoices(plan);
    expect(plan.mappings[0].needsChoice).toBe(true);
    expect(choiceProblems(plan, choices)[0]).toMatch(
      /Choose which source line/,
    );
    expect(() => applySourcePlan(intake, ROWS[0], plan, choices)).toThrow(
      /Choose which source line/,
    );

    const chosen = { ...choices, mappings: { [intake.lines[0].id]: "r1" } };
    const next = applySourcePlan(intake, ROWS[0], plan, chosen);
    expect(next.lines[0]).toMatchObject({
      product: "Product X 2x4 troffer",
      productSource: "previous_quote",
      quantity: 100, // the user's quantity overrides the source's 120
      quantitySource: "user",
    });
    // "keep as its own line" is also an explicit, valid choice
    const sep = { ...choices, mappings: { [intake.lines[0].id]: SEPARATE } };
    expect(choiceProblems(plan, sep)).toEqual([]);
    expect(
      applySourcePlan(intake, ROWS[0], plan, sep).lines[0].basedOn,
    ).toBeUndefined();
  });

  it("only uses historical prices after explicit confirmation, with source and date", () => {
    const intake = intakeWith([
      line({ product: "Product X troffer", quantity: 100 }),
    ]);
    const plan = buildSourcePlan(intake, ROWS[0]);
    const noPrices = applySourcePlan(
      intake,
      ROWS[0],
      plan,
      defaultChoices(plan),
    );
    expect(noPrices.lines[0].material).toEqual(missing);
    expect(noPrices.sourceQuote).toMatchObject({
      status: "applied",
      quoteNumber: "Q-00018",
      pricesConfirmed: false,
    });

    const withPrices = applySourcePlan(intake, ROWS[0], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(withPrices.lines[0].material).toEqual({
      amount: 110,
      unit: "per_fixture",
      source: "previous_quote",
      origin: expect.objectContaining({
        quoteNumber: "Q-00018",
        date: "2026-03-02T00:00:00.000Z",
        dateLabel: "sent",
      }),
    });
  });

  it("keeps the user's labor and its unit (hourly, per fixture, total)", () => {
    const hourly = line({
      product: "Product X troffer",
      quantity: 100,
      labor: { amount: 45, unit: "per_hour", source: "user" },
      laborHours: { value: 0.5, basis: "per_fixture" },
    });
    const total = line({
      product: "High bay",
      quantity: 30,
      labor: { amount: 900, unit: "total", source: "user" },
    });
    const intake = intakeWith([hourly, total]);
    const plan = buildSourcePlan(intake, ROWS[0]);
    const next = applySourcePlan(intake, ROWS[0], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(next.lines[0].labor).toEqual({
      amount: 45,
      unit: "per_hour",
      source: "user",
    });
    expect(next.lines[0].laborHours).toEqual({
      value: 0.5,
      basis: "per_fixture",
    });
    expect(next.lines[1].labor).toEqual({
      amount: 900,
      unit: "total",
      source: "user",
    });
    // Missing material was filled from history, per fixture.
    expect(next.lines[1].material).toMatchObject({
      amount: 210,
      unit: "per_fixture",
      source: "previous_quote",
    });
  });

  it("never copies customer, address or old pricing assumptions", () => {
    const intake = intakeWith([], {
      pricing: { markupPct: 15, markupSource: "default", salesTaxPct: null },
    });
    const plan = buildSourcePlan(intake, ROWS[0]);
    expect(plan.includeExtrasByDefault).toBe(true);
    const next = applySourcePlan(intake, ROWS[0], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(next.customer.value).toBeNull();
    expect(next.location.value).toBeNull();
    expect(next.pricing).toEqual({
      markupPct: 15,
      markupSource: "default",
      salesTaxPct: null,
    });
    expect(next.lines).toHaveLength(2);
    expect(next.scope).toMatchObject({
      value: "turnkey",
      source: "previous_quote",
    });
    expect(plan.notInherited).toContain("Sales tax 10.25%");
  });

  it("a labor-only source contributes no material prices", () => {
    const intake = intakeWith([]);
    const plan = buildSourcePlan(intake, ROWS[2]);
    const next = applySourcePlan(intake, ROWS[2], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(next.scope.value).toBe("labor_only");
    expect(next.lines[0].material.amount).toBeNull();
    expect(next.lines[0].labor).toMatchObject({
      amount: 55,
      unit: "per_fixture",
    });
  });

  it("cancelling leaves the intake untouched (apply never mutates its input)", () => {
    const intake = intakeWith(
      [line({ product: "Product X troffer", quantity: 100 })],
      {
        sourceQuote: { status: "pending_selection", ref: "Q-00018" },
      },
    );
    const before = structuredClone(intake);
    const plan = buildSourcePlan(intake, ROWS[0]);
    applySourcePlan(intake, ROWS[0], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(intake).toEqual(before);
    expect(proposalBlockers(intake).join(" ")).toMatch(
      /preview and select a source quote, or continue from scratch/,
    );
  });
});

describe("generating from a merged intake", () => {
  it("prices historical values through the normal engine and records provenance", () => {
    const base = intakeWith(
      [
        line({
          product: "Product X troffer",
          quantity: 100,
          labor: { amount: 45, unit: "per_fixture", source: "user" },
        }),
      ],
      {
        customer: { value: "New Co", source: "user" },
        projectName: { value: "New Co retrofit", source: "user" },
        location: { value: "Joliet, IL", source: "user" },
        scope: { value: "turnkey", source: "user" },
        pricing: { markupPct: 0, markupSource: "user", salesTaxPct: null },
        sourceQuote: { status: "pending_selection", ref: "Q-00018" },
      },
    );
    const plan = buildSourcePlan(base, ROWS[0]);
    const merged = applySourcePlan(base, ROWS[0], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(proposalBlockers(merged)).toEqual([]);
    const built = buildProposalSheet(merged, {
      estimatorName: "",
      estimatorEmail: "",
      quickQuoteRef: "t",
      request: "r",
    });
    const q = computeQuote(projectLineItems(built.sheet), {
      materialMarkupPct: "0.15",
      depositPct: "0.3",
      incentivePerWatt: "0.8",
      energyRatePerKwh: "0.12",
      annualOperatingHours: 4160,
      madeInIllinoisBonusPct: "0.1",
    });
    expect(q.materialCost).toBeCloseTo(100 * 110, 6); // historical cost × the user's quantity
    expect(q.labor).toBeCloseTo(100 * 45, 6); // the user's labor, not the source's $40
    expect(q.incentive).toBe(0);
    expect(built.sheet.salesTaxPct).toBeNull();
    expect(built.sheet.customer).toBe("New Co");
    expect(built.sheet.rows[0].notes).toMatch(
      /historical price from Q-00018 \(sent 2026-03-02\)/,
    );
    expect(built.sheet.note).toMatch(/Based on previous quote Q-00018/);
  });
});

describe("additional costs survive previous-quote review", () => {
  it("keeps a per-fixture charge, its line association and its total after applying a source", () => {
    const l = line({ product: "Product X troffer", quantity: 100 });
    const intake = intakeWith([l], {
      additionalCosts: [
        {
          id: "c1",
          description: "Misc. materials/recycling",
          amount: 5,
          basis: "per_fixture",
          appliesTo: [l.id],
          source: "user",
        },
        {
          id: "c2",
          description: "Permit",
          amount: 250,
          basis: "lump_sum",
          appliesTo: null,
          source: "user",
        },
      ],
    });
    const plan = buildSourcePlan(intake, ROWS[0]);
    const next = applySourcePlan(intake, ROWS[0], plan, {
      ...defaultChoices(plan),
      usePrices: true,
    });
    expect(next.additionalCosts).toEqual(intake.additionalCosts);
    expect(next.lines).toHaveLength(1);
    expect(next.lines[0].id).toBe(l.id);
    expect(next.lines[0].quantity).toBe(100);
  });
});
