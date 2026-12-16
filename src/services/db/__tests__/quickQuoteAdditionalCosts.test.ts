/**
 * Quick Quote: additional costs kept apart from fixture lines, cost units read
 * before and after amounts, and photo/scan uploads applied without
 * overwriting reviewed values.
 *
 * Regression case: the CBRE / Harold Washington Library request. The model's
 * output is mocked (these are NOT live AI runs) — what is under test is the
 * grounding, merge, pricing and generation code the model's reading flows
 * through.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeQuote } from "@/lib/pricing";
import {
  type AiExtraction,
  type QuickQuoteIntake,
  type QuickQuotePayload,
  detectUnit,
  mergeIntake,
  missingInfo,
  pruneResolvedQuestions,
  suggestProjectName,
} from "@/lib/quickQuote";
import { readExtraction } from "@/lib/quickQuoteInstructions";
import {
  additionalCostTotal,
  buildProposalSheet,
  proposalBlockers,
  quickQuotePriceSummary,
} from "@/lib/quickQuoteProposal";
import {
  type UploadReading,
  applyUpload,
  planUpload,
  readingFromAudit,
  uploadTypeError,
} from "@/lib/quickQuoteUpload";
import { projectLineItems } from "@/lib/sheetModel";
import * as schema from "@/server/db/schema";
import {
  ownsQuickQuoteKey,
  quickQuoteFolder,
  quickQuoteKey,
} from "@/server/quickQuoteAttachments";
import { fixtureColumnsFor } from "@/services/db/sheetScanService";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown, created: 0 }));
vi.mock("@/lib/db", () => ({ getDb: async () => holder.db }));
vi.mock("@/server/researchOwner", () => ({
  requireResearchOwner: async () => ({
    ownerKey: "dana@example.com",
    ownerName: "Dana",
  }),
}));
vi.mock("@/server/viewer", () => ({
  requireViewer: async () => ({
    authenticated: true,
    name: "Dana",
    email: "dana@example.com",
  }),
  getViewerIdentity: async () => ({
    authenticated: true,
    name: "Dana",
    email: "dana@example.com",
  }),
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  ...(await import("./fakeSql")),
}));
vi.mock("@/services/ai/quickQuoteWording", () => ({
  generateScopeWording: async () => ({
    text: "Standard scope.",
    source: "standard",
  }),
}));
vi.mock("@/services/db/projectService", () => ({
  deleteProject: vi.fn(async () => ({})),
}));
vi.mock("@/services/db/projectIntakeService", () => ({
  createProjectFromIntake: async ({
    data,
  }: {
    data: { intakeSnapshot: never; customer: string; name: string };
  }) => {
    holder.created++;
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
      .values({
        projectId: p.id,
        quoteNumber: `Q-${p.id}`,
        status: "draft",
        sentAt: null,
      })
      .returning();
    await db.insert(schema.lineItems).values(
      projectLineItems(data.intakeSnapshot).map((li) => ({
        ...li,
        quoteId: q.id,
      })),
    );
    return {
      projectId: p.id as number,
      quoteId: q.id as number,
      referenceCode: "X",
    };
  },
}));

import { generateQuickQuoteProposal } from "@/services/db/quickQuoteProposalService";

export const CBRE_REQUEST =
  "make me a one page quick proposal to retrofit and upgrade 100 light fixtures from fluorescent to LED lamps and drivers, material cost per fixture is $30, labor is $50 and misc. materials/recycling is $5 per fixture. Customer name is CBRE, location is Harold Washington Library in Chicago. Let me know what other information you need to develop this price and quote";

const NO_RATES = {
  materialMarkupPct: "0",
  depositPct: "0",
  incentivePerWatt: "0.8",
  energyRatePerKwh: "0.12",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1",
};

const cost = (
  amount: number | null,
  unit: AiExtraction["lines"][number]["labor"]["unit"] = null,
) => ({
  amount,
  unit,
});

/** A realistic model reading, including the mistakes grounding must undo. */
function cbreModel(over: Partial<AiExtraction> = {}): AiExtraction {
  return {
    customer: "CBRE",
    projectName: "Harold Washington Library", // a building, not a stated project name
    location: "Harold Washington Library in Chicago",
    scope: "turnkey",
    lines: [
      {
        existingFixture: "fluorescent",
        product: "LED lamps and drivers",
        quantity: 100,
        material: cost(30, "per_fixture"),
        labor: cost(50, "per_fixture"), // a guess: the text gives no unit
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
    requirements: [],
    exclusions: [],
    questions: [],
    ...over,
  };
}

const read = (ai: AiExtraction, clarifications: string[] = []) =>
  readExtraction({ request: CBRE_REQUEST, clarifications, context: [], ai });

describe("CBRE regression: extraction", () => {
  const i = read(cbreModel());

  it("reads customer and location, leaves project name missing", () => {
    expect(i.customer).toMatchObject({ value: "CBRE", source: "user" });
    expect(i.location.value).toBe("Harold Washington Library in Chicago");
    expect(i.projectName.value).toBeNull();
    expect(missingInfo(i)).toContain("Project name");
  });

  it("offers a clearly-labelled project-name suggestion without applying it", () => {
    expect(suggestProjectName(i)).toBe(
      "CBRE – Harold Washington Library LED lighting retrofit",
    );
    expect(i.projectName.value).toBeNull();
  });

  it("keeps exactly one fixture line: fluorescent → LED lamps and drivers, 100 fixtures, $30/fixture", () => {
    expect(i.lines).toHaveLength(1);
    expect(i.lines[0]).toMatchObject({
      existingFixture: "fluorescent",
      product: "LED lamps and drivers",
      quantity: 100,
      material: { amount: 30, unit: "per_fixture" },
    });
  });

  it("does not guess the labor unit and asks one focused question", () => {
    expect(i.lines[0].labor).toMatchObject({ amount: 50, unit: "unknown" });
    const q = i.questions.filter((x) => x.field === "lines.0.labor");
    expect(q).toHaveLength(1);
    expect(q[0].question).toMatch(/\$50.*per fixture, per hour, or a total/);
  });

  it("keeps misc. materials/recycling as ONE misc charge on the fixture line ($5/fixture)", () => {
    expect(i.additionalCosts).toBeUndefined();
    expect(i.lines[0].misc).toMatchObject({
      amount: 5,
      unit: "per_fixture",
    });
    expect(i.lines[0].misc?.label?.toLowerCase()).toBe(
      "misc. materials/recycling",
    );
    expect(i.lines[0].recycling).toBeUndefined();
  });

  it("preserves the one-page request", () => {
    expect(i.proposalFormat).toBe("one_page");
  });

  it("still finds the charge when the model folds it into a fixture line", () => {
    const folded = read(
      cbreModel({
        additionalCosts: undefined,
        lines: [
          ...cbreModel().lines,
          {
            existingFixture: null,
            product: "misc. materials/recycling",
            quantity: 100,
            material: cost(5, "per_fixture"),
            labor: cost(null),
          },
        ],
      }),
    );
    expect(folded.lines).toHaveLength(1);
    expect(folded.lines.reduce((n, l) => n + (l.quantity ?? 0), 0)).toBe(100);
    expect(folded.additionalCosts).toBeUndefined();
    expect(folded.lines[0].misc).toMatchObject({
      amount: 5,
      unit: "per_fixture",
      label: "Misc. materials/recycling",
    });
  });

  it("never lets the $5 charge become a material cost", () => {
    const wrong = read(
      cbreModel({
        lines: [{ ...cbreModel().lines[0], material: cost(5, "per_fixture") }],
      }),
    );
    expect(wrong.lines[0].material.amount).toBeNull();
  });
});

describe("cost units before and after amounts", () => {
  it.each([
    ["material cost per fixture is $30", 30, "material", "per_fixture"],
    ["$30 per fixture for material", 30, "material", "per_fixture"],
    ["labor is $50 per fixture", 50, "labor", "per_fixture"],
    ["labor is $50", 50, "labor", "unknown"],
    ["recycling is $500 total", 500, "extra", "total"],
    ["lift rental is a lump sum of $900", 900, "extra", "total"],
  ] as const)("%s → %s", (text, amount, field, unit) => {
    expect(detectUnit(text, amount, field)).toBe(unit);
  });

  it("keeps the units of equal amounts in different fields", () => {
    const t =
      "material is $50 per fixture, labor is $50 per hour, recycling is $50 total";
    expect(detectUnit(t, 50, "material")).toBe("per_fixture");
    expect(detectUnit(t, 50, "labor")).toBe("per_hour");
    expect(detectUnit(t, 50, "extra")).toBe("total");
  });

  it("does not lend an additional cost's unit to labor in the CBRE request", () => {
    expect(detectUnit(CBRE_REQUEST, 50, "labor")).toBe("unknown");
    expect(detectUnit(CBRE_REQUEST, 30, "material")).toBe("per_fixture");
    expect(detectUnit(CBRE_REQUEST, 5, "extra")).toBe("per_fixture");
  });
});

/** The reviewed CBRE intake after the user answers, with explicit zero markup/tax. */
function answered(): QuickQuoteIntake {
  const first = read(cbreModel());
  // A reviewed edit made before answering: must survive the re-read.
  const edited: QuickQuoteIntake = {
    ...first,
    projectName: { value: "HWL LED retrofit", source: "user", edited: true },
  };
  const clar = [
    "Labor is $50 per fixture",
    "Zero markup, no tax, no incentives",
  ];
  const fresh = read(cbreModel(), clar);
  return mergeIntake(edited, fresh, clar[clar.length - 1]);
}

describe("answering the labor question", () => {
  it("updates labor to per fixture and keeps every other reviewed value", () => {
    const first = read(cbreModel());
    const edited: QuickQuoteIntake = {
      ...first,
      customer: { value: "CBRE Inc.", source: "user", edited: true },
      lines: first.lines.map((l) => ({
        ...l,
        misc: l.misc && { ...l.misc, label: "Recycling + misc", edited: true },
      })),
    };
    const clar = "Labor is $50 per fixture";
    const merged = mergeIntake(edited, read(cbreModel(), [clar]), clar);
    expect(merged.lines).toHaveLength(1);
    expect(merged.lines[0].labor).toMatchObject({
      amount: 50,
      unit: "per_fixture",
    });
    expect(merged.lines[0].material).toMatchObject({
      amount: 30,
      unit: "per_fixture",
    });
    expect(merged.customer.value).toBe("CBRE Inc.");
    expect(merged.additionalCosts).toBeUndefined();
    expect(merged.lines[0].misc).toMatchObject({
      label: "Recycling + misc",
      amount: 5,
    });
    expect(merged.questions.some((q) => q.field === "lines.0.labor")).toBe(
      false,
    );
  });

  it("keeps a hand-edited material cost unless the newest message changes it", () => {
    const first = read(cbreModel());
    const edited = {
      ...first,
      lines: [
        {
          ...first.lines[0],
          material: {
            amount: 32,
            unit: "per_fixture" as const,
            source: "user" as const,
            edited: true,
          },
        },
      ],
    };
    const kept = mergeIntake(
      edited,
      read(cbreModel(), ["Labor is $50 per fixture"]),
      "Labor is $50 per fixture",
    );
    expect(kept.lines[0].material.amount).toBe(32);
  });
});

describe("pricing and generation", () => {
  it("reaches $8,500 through the standard pricing engine with zero markup/tax", () => {
    const i = answered();
    expect(i.pricing).toMatchObject({
      markupPct: 0,
      markupSource: "user",
      salesTaxPct: 0,
      taxSource: "user",
      incentives: "none",
    });
    expect(i.projectName.value).toBe("HWL LED retrofit");
    expect(proposalBlockers(i)).toEqual([]);
    const built = buildProposalSheet(i, {
      estimatorName: "",
      estimatorEmail: "",
      quickQuoteRef: "t",
      request: CBRE_REQUEST,
    });
    const s = quickQuotePriceSummary(i, built);
    expect(s).toMatchObject({
      fixtures: 100,
      materialCost: 3000,
      labor: 5000,
      misc: 500,
      recycling: 0,
      additionalCosts: 0,
      baseCost: 8500,
      total: 8500,
      confirmed: true,
    });
    // One fixture row; the charge rides on it, not as a product or extra fixture.
    expect(built.sheet.rows).toHaveLength(1);
    expect(built.sheet.rows[0]).toMatchObject({
      qty: 100,
      materialCost: 30,
      recyclingCost: 0,
      miscCost: 5,
    });
    expect(built.sheet.additionalItems).toEqual([]);
    const q = computeQuote(projectLineItems(built.sheet), NO_RATES, "turnkey");
    expect(q.materialCost).toBeCloseTo(3000, 6);
    expect(q.labor).toBeCloseTo(5000, 6);
    expect(q.misc).toBeCloseTo(500, 6);
    expect(q.recycling).toBe(0);
    expect(q.net).toBeCloseTo(8500, 6);
  });

  it("before markup/tax are confirmed, shows base cost apart from the selling price", () => {
    const first = read(cbreModel(), ["Labor is $50 per fixture"]);
    const i: QuickQuoteIntake = {
      ...first,
      projectName: { value: "HWL", source: "user" },
      pricing: { markupPct: 15, markupSource: "default", salesTaxPct: null },
    };
    expect(proposalBlockers(i)).toEqual([]);
    const s = quickQuotePriceSummary(
      i,
      buildProposalSheet(i, {
        estimatorName: "",
        estimatorEmail: "",
        quickQuoteRef: "t",
        request: CBRE_REQUEST,
      }),
    );
    expect(s.baseCost).toBe(8500);
    expect(s.confirmed).toBe(false);
    // Markup applies to material only — never to the additional cost.
    expect(s.materialSell).toBeCloseTo(3450, 6);
    expect(s.total).toBeCloseTo(8950, 6);
  });

  it("charges a lump sum once and does not add it to the fixture count", () => {
    const req =
      "Retrofit 40 2x4 troffers to Product A at $80 per fixture, labor $30 per fixture, lift rental is $500 total.";
    const i = readExtraction({
      request: req,
      clarifications: [],
      context: [],
      ai: {
        customer: null,
        projectName: null,
        location: null,
        scope: "turnkey",
        lines: [
          {
            existingFixture: "2x4 troffers",
            product: "Product A",
            quantity: 40,
            material: cost(80),
            labor: cost(30),
          },
        ],
        additionalCosts: [
          {
            description: "lift rental",
            amount: 500,
            basis: "lump_sum",
            appliesTo: null,
          },
        ],
        requirements: [],
        exclusions: [],
        questions: [],
      },
    });
    // A flat lift rental is an equipment charge: the existing budget field.
    expect(i.additionalCosts).toBeUndefined();
    expect(i.budgets?.equipment).toMatchObject({
      amount: 500,
      notes: "lift rental",
    });
    const ready: QuickQuoteIntake = {
      ...i,
      customer: { value: "Acme", source: "user" },
      projectName: { value: "P", source: "user" },
      location: { value: "Chicago, IL", source: "user" },
      pricing: {
        markupPct: 0,
        markupSource: "user",
        salesTaxPct: 0,
        taxSource: "user",
      },
    };
    expect(proposalBlockers(ready)).toEqual([]);
    const built = buildProposalSheet(ready, {
      estimatorName: "",
      estimatorEmail: "",
      quickQuoteRef: "t",
      request: req,
    });
    expect(built.sheet.rows[0]).toMatchObject({
      qty: 40,
      miscCost: 0,
      recyclingCost: 0,
    });
    expect(built.sheet.additionalItems).toHaveLength(0);
    expect(built.sheet.equipmentBudget).toBe(500);
    const q = computeQuote(projectLineItems(built.sheet), NO_RATES, "turnkey");
    expect(q.net).toBeCloseTo(40 * 110 + 500, 6);
    expect(quickQuotePriceSummary(ready, built).fixtures).toBe(40);
  });

  it("asks which lines a per-fixture charge covers when there are several", () => {
    const req =
      "40 Product A at $80 each and 25 Product B at $150 each, labor $30 per fixture, recycling $5 per fixture.";
    const i = readExtraction({
      request: req,
      clarifications: [],
      context: [],
      ai: {
        customer: null,
        projectName: null,
        location: null,
        scope: "turnkey",
        lines: [
          {
            existingFixture: null,
            product: "Product A",
            quantity: 40,
            material: cost(80),
            labor: cost(30),
          },
          {
            existingFixture: null,
            product: "Product B",
            quantity: 25,
            material: cost(150),
            labor: cost(30),
          },
        ],
        additionalCosts: [
          {
            description: "recycling",
            amount: 5,
            basis: "per_fixture",
            appliesTo: "all",
          },
        ],
        requirements: [],
        exclusions: [],
        questions: [],
      },
    });
    const c = i.additionalCosts?.[0];
    if (!c) throw new Error("missing");
    expect(c.appliesTo).toBeNull(); // "all" isn't stated in the text
    expect(
      i.questions.some((q) => q.field === `additionalCosts.${c.id}.appliesTo`),
    ).toBe(true);
    expect(missingInfo(i)).toContain(
      "recycling: which fixture lines it applies to",
    );
    // Choosing "all fixture lines" resolves it and prices both lines.
    const chosen = pruneResolvedQuestions({
      ...i,
      additionalCosts: [{ ...c, appliesTo: "all" }],
    });
    expect(
      chosen.questions.some((q) => q.field.startsWith("additionalCosts.")),
    ).toBe(false);
    expect(additionalCostTotal({ ...c, appliesTo: "all" }, i.lines)).toEqual({
      quantity: 65,
      total: 325,
    });
    // Only Product B.
    expect(
      additionalCostTotal({ ...c, appliesTo: [i.lines[1].id] }, i.lines),
    ).toEqual({ quantity: 25, total: 125 });
  });

  describe("save, reopen, generate", () => {
    let db: FakeDb;
    beforeEach(() => {
      holder.created = 0;
      db = new FakeDb({
        projects: schema.projects,
        quotes: schema.quotes,
        lineItems: schema.lineItems,
        quickQuoteDrafts: schema.quickQuoteDrafts,
      });
      holder.db = db;
    });

    it("generates one draft with the charge counted once, and reopening keeps it", async () => {
      const intake = answered();
      const attachment = {
        id: "att_1",
        s3Key: `${quickQuoteFolder("dana@example.com")}1-count.jpg`,
        filename: "count.jpg",
        mimeType: "image/jpeg",
        size: 10,
        uploadedAt: new Date().toISOString(),
        status: "uploaded" as const,
      };
      const foreign = {
        ...attachment,
        id: "att_2",
        s3Key: `${quickQuoteFolder("eve@example.com")}1-x.jpg`,
      };
      const payload: QuickQuotePayload = {
        version: 1,
        request: CBRE_REQUEST,
        clarifications: [
          "Labor is $50 per fixture",
          "Zero markup, no tax, no incentives",
        ],
        intake,
        defaults: [],
        attachments: [attachment, foreign],
      };
      const key = "client-request-cbre-0001";
      db.seed(schema.quickQuoteDrafts, [
        {
          id: 7,
          ownerKey: "dana@example.com",
          ownerName: "Dana",
          clientRequestId: key,
          title: "t",
          status: "ready_for_proposal",
          request: CBRE_REQUEST,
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
      // Nothing exists until Generate is explicitly called.
      expect(db.all(schema.projects)).toHaveLength(0);
      const res = await generateQuickQuoteProposal({
        data: { id: 7, clientRequestId: key, payload },
      });
      const again = await generateQuickQuoteProposal({
        data: { id: res.draft.id, clientRequestId: key, payload },
      });
      expect(holder.created).toBe(1);
      expect(again.alreadyGenerated).toBe(true);
      expect(db.one(schema.quotes)).toMatchObject({
        status: "draft",
        sentAt: null,
      });

      const lines = db.all(schema.lineItems);
      expect(lines.filter((l) => l.kind === "fixture")).toHaveLength(1);
      expect(lines.filter((l) => l.kind === "equipment")).toHaveLength(0);
      const q = computeQuote(lines as never, NO_RATES, "turnkey");
      expect(q.net).toBeCloseTo(8500, 6);
      expect(q.materials).toBeCloseTo(3000, 6);

      const reopened = JSON.parse(
        String(db.one(schema.quickQuoteDrafts).payload),
      ) as QuickQuotePayload;
      expect(reopened.intake.additionalCosts).toBeUndefined();
      expect(reopened.intake.lines[0].misc).toMatchObject({
        amount: 5,
        unit: "per_fixture",
      });
      expect(reopened.intake.proposalFormat).toBe("one_page");
      // Only the owner's own upload is kept as an attachment.
      expect(reopened.attachments?.map((a) => a.id)).toEqual(["att_1"]);
      const rebuilt = buildProposalSheet(reopened.intake, {
        estimatorName: "",
        estimatorEmail: "",
        quickQuoteRef: "t",
        request: CBRE_REQUEST,
      });
      expect(quickQuotePriceSummary(reopened.intake, rebuilt).total).toBe(8500);
    });
  });
});

describe("photo/scan uploads", () => {
  const origin = { attachmentId: "att_1", filename: "takeoff.jpg" };
  const reading = (over: Partial<UploadReading> = {}): UploadReading => ({
    documentType: "Hand-written takeoff",
    notes: null,
    questions: [],
    failed: false,
    failureReason: null,
    customer: "CBRE",
    location: null,
    scope: null,
    lines: [
      {
        key: "l0",
        existingFixture: "fluorescent",
        product: "LED lamps and drivers",
        quantity: 120,
        materialPerFixture: 30,
        laborPerFixture: 50,
        laborMinutesPerFixture: null,
        recyclingPerFixture: null,
      },
    ],
    costs: [
      { key: "e0", description: "Lift rental", amount: 450, basis: "lump_sum" },
    ],
    unclear: [],
    ...over,
  });

  it("shows conflicts instead of overwriting, and keeps current values by default", () => {
    const i = answered();
    const plan = planUpload(i, reading(), origin);
    expect(plan.lines).toHaveLength(1);
    expect(plan.lines[0]).toMatchObject({
      kind: "update",
      targetId: i.lines[0].id,
    });
    expect(plan.lines[0].conflicts.map((c) => c.key)).toEqual([
      "line:l0:quantity",
    ]);
    expect(plan.costs[0]).toMatchObject({ kind: "add" });

    const kept = applyUpload(i, reading(), origin, { conflicts: {}, skip: [] });
    expect(kept.lines).toHaveLength(1);
    expect(kept.lines[0].quantity).toBe(100);
    expect(kept.customer.value).toBe("CBRE");
    expect(kept.projectName.value).toBe("HWL LED retrofit");
    // Misc stays on the line; the flat lift rental goes to the equipment budget.
    expect(kept.lines[0].misc?.amount).toBe(5);
    expect(kept.additionalCosts).toBeUndefined();
    expect(kept.budgets?.equipment).toMatchObject({
      amount: 450,
      notes: "Lift rental",
      source: "upload",
    });

    const taken = applyUpload(i, reading(), origin, {
      conflicts: { "line:l0:quantity": "document" },
      skip: [],
    });
    expect(taken.lines[0]).toMatchObject({
      quantity: 120,
      quantitySource: "upload",
    });
  });

  it("re-applying or reprocessing the same document never duplicates rows or charges", () => {
    const i = answered();
    const once = applyUpload(i, reading(), origin, { conflicts: {}, skip: [] });
    const twice = applyUpload(once, reading(), origin, {
      conflicts: {},
      skip: [],
    });
    const reprocessed = applyUpload(
      twice,
      reading({
        costs: [
          {
            key: "e0",
            description: "Lift rental",
            amount: 450,
            basis: "lump_sum",
          },
        ],
      }),
      origin,
      { conflicts: {}, skip: [] },
    );
    expect(reprocessed.lines).toHaveLength(1);
    expect(reprocessed.additionalCosts).toBeUndefined();
    expect(reprocessed.budgets?.equipment?.amount).toBe(450);
    expect(reprocessed.lines[0].misc?.amount).toBe(5);
  });

  it("adds a new line from the document when nothing matches, marked as from the upload", () => {
    const blank = applyUpload(
      { ...answered(), lines: [], additionalCosts: [] },
      reading(),
      origin,
      { conflicts: {}, skip: ["e0"] },
    );
    expect(blank.lines).toHaveLength(1);
    expect(blank.lines[0]).toMatchObject({
      quantity: 120,
      material: { amount: 30, unit: "per_fixture", source: "upload" },
    });
    expect(blank.additionalCosts).toBeUndefined();
  });

  it("leaves unreadable values empty and lists them — never invents a 0", () => {
    const r = readingFromAudit(
      {
        isDemo: false,
        demoReason: null,
        notes: "Some figures are smudged.",
        documentType: "Photo",
        isQuoteSource: true,
        questions: [],
        customer: null,
        address: null,
        city: null,
        state: null,
        suggestedModel: null,
        fixtures: [
          {
            description: "2x4 troffer",
            existingLamp: null,
            ledRetrofit: "LED panel",
            qty: 12,
            laborCostPer: 0,
            materialCostPer: 0,
            recyclingCostPer: 3,
            laborMinutesPerFixture: null,
          },
        ],
        equipmentLines: [],
      },
      fixtureColumnsFor,
    );
    expect(r.lines[0]).toMatchObject({
      quantity: 12,
      materialPerFixture: null,
      laborPerFixture: null,
    });
    expect(r.unclear).toEqual([
      "LED panel: material cost",
      "LED panel: labor cost",
    ]);
    expect(r.costs).toEqual([
      {
        key: "recycling-3",
        description: "Recycling",
        amount: 3,
        basis: "per_fixture",
        lineKeys: ["l0"],
      },
    ]);
  });

  it("refuses demo data as a reading and says scanning isn't available", () => {
    const r = readingFromAudit(
      {
        isDemo: true,
        demoReason: "no_key",
        notes: null,
        documentType: null,
        isQuoteSource: true,
        customer: "Sample Customer Inc.",
        address: null,
        city: null,
        state: null,
        suggestedModel: null,
        fixtures: [
          {
            description: "x",
            existingLamp: null,
            ledRetrofit: "y",
            qty: 48,
            laborCostPer: 1,
            materialCostPer: 1,
            recyclingCostPer: 0,
            laborMinutesPerFixture: null,
          },
        ],
      },
      fixtureColumnsFor,
    );
    expect(r.failed).toBe(true);
    expect(r.lines).toEqual([]);
    expect(r.failureReason).toMatch(/isn't available/);
  });

  it("accepts photos and PDF scans only, up to 10 MB", () => {
    expect(uploadTypeError("count.jpg", 1000)).toBeNull();
    expect(uploadTypeError("scan.pdf", 1000)).toBeNull();
    expect(uploadTypeError("notes.docx", 1000)).toMatch(/isn't a supported/);
    expect(uploadTypeError("huge.png", 11 * 1024 * 1024)).toMatch(
      /limit is 10 MB/,
    );
  });

  it("scopes attachment storage to its owner", () => {
    const k = quickQuoteKey("dana@example.com", "my count.jpg");
    expect(k.startsWith(quickQuoteFolder("dana@example.com"))).toBe(true);
    expect(k).not.toContain("dana@example.com");
    expect(ownsQuickQuoteKey("dana@example.com", k)).toBe(true);
    expect(ownsQuickQuoteKey("eve@example.com", k)).toBe(false);
    expect(
      ownsQuickQuoteKey(
        "dana@example.com",
        `${quickQuoteFolder("dana@example.com")}../x`,
      ),
    ).toBe(false);
    expect(ownsQuickQuoteKey("dana@example.com", "uploads/1/x.jpg")).toBe(
      false,
    );
  });
});

describe("older drafts: per-fixture additional costs", () => {
  it("ride on the Misc column, are not marked up and are counted once", () => {
    const base = answered();
    const i: QuickQuoteIntake = {
      ...base,
      additionalCosts: [
        {
          id: "x1",
          description: "Misc. hardware",
          amount: 2,
          basis: "per_fixture",
          appliesTo: "all",
          source: "user",
        },
      ],
      pricing: {
        salesTaxPct: 0,
        ...base.pricing,
        markupPct: 10,
        markupSource: "user",
      },
    };
    const built = buildProposalSheet(i, {
      estimatorName: "",
      estimatorEmail: "",
      quickQuoteRef: "t",
      request: CBRE_REQUEST,
    });
    // The line's own $5 misc plus the older draft's $2 hardware charge.
    expect(built.sheet.rows[0]).toMatchObject({
      miscCost: 7,
      recyclingCost: 0,
    });
    const s = quickQuotePriceSummary(i, built);
    expect(s.additionalCosts).toBe(200);
    expect(s.misc).toBe(700);
    expect(s.baseCost).toBe(8700);
    // 3000 × 1.10 + 5000 + 700, no markup on the charges.
    expect(s.total).toBeCloseTo(9000, 6);
    expect(s.fixtures).toBe(100);
  });
});
