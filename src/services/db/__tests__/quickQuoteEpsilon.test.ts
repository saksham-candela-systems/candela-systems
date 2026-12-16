/**
 * Regression for the ten-line Test Epsilon request: routing, extraction
 * grounding (pairs, header units, totals ignored), totals through the real
 * pricing engine, and generate → reopen through the Step 2 path.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeQuote } from "@/lib/pricing";
import { resolveProjectMention } from "@/lib/projectMention";
import {
  type AiExtraction,
  type QuickQuoteIntake,
  type QuickQuotePayload,
  detectUnit,
  annotateTableUnits,
  groundExtraction,
  mergeIntake,
} from "@/lib/quickQuote";
import { buildProposalSheet, proposalBlockers } from "@/lib/quickQuoteProposal";
import { classifyQuoteIntent } from "@/lib/quoteIntent";
import { projectLineItems } from "@/lib/sheetModel";
import * as schema from "@/server/db/schema";
import {
  TEST_EPSILON_REQUEST as REQ,
  TEST_EPSILON_ROWS as ROWS,
} from "@/test/testEpsilon";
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
        quoteNumber: `Q-${String(p.id).padStart(5, "0")}`,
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

const SETTINGS = {
  materialMarkupPct: "0.15",
  depositPct: "0.3",
  incentivePerWatt: "0.8",
  energyRatePerKwh: "0.12",
  annualOperatingHours: 4160,
  madeInIllinoisBonusPct: "0.1",
};

/** What the model returns for Test Epsilon — including the decoy it must not keep. */
function modelOutput(): AiExtraction {
  return {
    customer: "Test Epsilon Logistics",
    projectName: "Test Epsilon",
    location: "1200 Commerce Drive, Joliet, IL",
    scope: "turnkey",
    lines: [
      ...ROWS.map((r) => ({
        existingFixture: r.existing,
        product: r.product,
        quantity: r.qty,
        // the model often can't see the header's unit from a bare cell
        material: { amount: r.material, unit: "unknown" as const },
        labor: { amount: r.labor, unit: null },
      })),
      // the "Expected totals" section misread as a line
      {
        existingFixture: null,
        product: null,
        quantity: 97,
        material: { amount: 10090, unit: "total" as const },
        labor: { amount: 4005, unit: "total" as const },
      },
    ],
    requirements: [],
    exclusions: ["Disposal of existing fixtures", "Rewiring", "Lift rental"],
    questions: [],
  };
}

function reviewed(): QuickQuoteIntake {
  return {
    ...groundExtraction(REQ, modelOutput()),
    pricing: { markupPct: 0, markupSource: "user", salesTaxPct: null },
  };
}

describe("Test Epsilon routing", () => {
  it("routes the full pasted request to Quick Quote despite headings and checklist wording", () => {
    expect(classifyQuoteIntent(REQ)).toEqual({
      kind: "create",
      sourceQuoteRef: null,
    });
  });

  it("would otherwise be captured by an existing project named like it — so creation is decided first", () => {
    const projects = [
      {
        id: 5,
        name: "Quick Quote Test",
        customer: "Internal",
        quoteNumber: "Q-00005",
      },
    ];
    expect(resolveProjectMention(REQ, projects).kind).not.toBe("none");
  });

  it("still leaves research questions and edits of existing quotes alone", () => {
    for (const m of [
      "What should a lighting proposal include?",
      "How do I review the proposal before sending it?",
      "Update the quote Q-00012 to add 10 fixtures",
      "Make quote Q-00012 cheaper",
      "## Notes\n- Review the proposal total\n- Add the lift rental line",
    ]) {
      expect(classifyQuoteIntent(m).kind, m).toBe("none");
    }
  });
});

describe("Test Epsilon extraction", () => {
  it("reads per-fixture units from the table header", () => {
    const annotated = annotateTableUnits(REQ);
    expect(detectUnit(annotated, 110)).toBe("per_fixture");
    expect(detectUnit(annotated, 45)).toBe("per_fixture");
    expect(detectUnit(REQ, 110)).toBe("unknown"); // unannotated: why it failed before
  });

  it("keeps exactly ten independent lines, paired, and drops the totals decoy", () => {
    const i = reviewed();
    expect(i.lines).toHaveLength(10);
    expect(i.lines.reduce((n, l) => n + (l.quantity ?? 0), 0)).toBe(97);
    i.lines.forEach((l, k) => {
      expect(l).toMatchObject({
        existingFixture: ROWS[k].existing,
        product: ROWS[k].product,
        quantity: ROWS[k].qty,
        material: {
          amount: ROWS[k].material,
          unit: "per_fixture",
          source: "user",
        },
        labor: { amount: ROWS[k].labor, unit: "per_fixture", source: "user" },
      });
    });
    expect(i.questions).toEqual([]);
    expect(i.exclusions).toEqual([
      "Disposal of existing fixtures",
      "Rewiring",
      "Lift rental",
    ]);
    expect(proposalBlockers(i)).toEqual([]);
  });

  it("a correction to one row keeps every other row and its pairing", () => {
    const i = reviewed();
    const fix = groundExtraction(`${REQ}\nProduct C is 11 fixtures`, {
      ...modelOutput(),
      lines: [
        {
          existingFixture: null,
          product: "Product C",
          quantity: 11,
          material: { amount: null, unit: null },
          labor: { amount: null, unit: null },
        },
      ],
    });
    const merged = mergeIntake(i, fix);
    expect(merged.lines).toHaveLength(10);
    expect(merged.lines[2]).toMatchObject({
      product: "Product C",
      existingFixture: "1x4 2-lamp T8 strip",
      quantity: 11,
    });
    expect(merged.lines[3]).toMatchObject({
      product: "Product D",
      existingFixture: "400W metal halide high bay",
      quantity: 8,
    });
  });
});

describe("Test Epsilon totals and generation", () => {
  it("prices to $10,090 + $4,005 = $14,095 with no markup, tax, incentives or extras", () => {
    const built = buildProposalSheet(reviewed(), {
      estimatorName: "",
      estimatorEmail: "",
      quickQuoteRef: "t",
      request: REQ,
    });
    const items = projectLineItems(built.sheet);
    expect(
      items
        .filter((x) => x.kind === "fixture")
        .map((x) => [x.description, x.ledRetrofit, x.qty]),
    ).toEqual(ROWS.map((r) => [r.existing, r.product, r.qty]));
    expect(items.filter((x) => x.kind === "equipment")).toEqual([]);
    const q = computeQuote(items, SETTINGS, "turnkey");
    expect(q.materialCost).toBeCloseTo(10090, 6);
    expect(q.materials).toBeCloseTo(10090, 6); // 0% markup
    expect(q.labor).toBeCloseTo(4005, 6);
    expect(q.subtotal).toBeCloseTo(14095, 6);
    expect(q.incentive).toBe(0);
    expect(q.net).toBeCloseTo(14095, 6);
  });

  it("an older draft without existing fixtures still generates as before", () => {
    const old = reviewed();
    const legacy: QuickQuoteIntake = JSON.parse(
      JSON.stringify({
        ...old,
        lines: old.lines.map(({ existingFixture: _e, ...rest }) => rest),
      }),
    );
    const built = buildProposalSheet(legacy, {
      estimatorName: "",
      estimatorEmail: "",
      quickQuoteRef: "t",
      request: REQ,
    });
    expect(built.sheet.rows[0]).toMatchObject({
      description: "Product A",
      ledRetrofit: "",
    });
  });

  describe("through the Step 2 path", () => {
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

    it("generates one editable unsent draft, and the reopened intake rebuilds the same totals", async () => {
      const payload: QuickQuotePayload = {
        version: 1,
        request: REQ,
        clarifications: [],
        intake: reviewed(),
        defaults: [],
        origin: "lumen",
      };
      const key = "lumen-0123456789abcdef0123456789abcdef01234567";
      db.seed(schema.quickQuoteDrafts, [
        {
          id: 3,
          ownerKey: "dana@example.com",
          ownerName: "Dana",
          clientRequestId: key,
          title: "t",
          status: "ready_for_proposal",
          request: REQ,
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
        data: { id: 3, clientRequestId: key, payload },
      });
      await generateQuickQuoteProposal({
        data: { id: 3, clientRequestId: key, payload },
      });
      expect(holder.created).toBe(1);

      const quote = db.one(schema.quotes);
      expect(quote).toMatchObject({
        id: res.quoteId,
        status: "draft",
        sentAt: null,
      });
      const lines = db
        .all(schema.lineItems)
        .filter((li) => li.kind === "fixture");
      expect(lines).toHaveLength(10);
      expect(lines.map((li) => [li.description, li.ledRetrofit])).toEqual(
        ROWS.map((r) => [r.existing, r.product]),
      );
      const q = computeQuote(lines as never, SETTINGS, "turnkey");
      expect(q.net).toBeCloseTo(14095, 6);

      // Reopen after refresh: the stored payload alone reproduces everything.
      const reopened = JSON.parse(
        String(db.one(schema.quickQuoteDrafts).payload),
      ) as QuickQuotePayload;
      expect(reopened.request).toBe(REQ);
      expect(
        reopened.intake.lines.map((l) => [
          l.existingFixture,
          l.product,
          l.quantity,
        ]),
      ).toEqual(ROWS.map((r) => [r.existing, r.product, r.qty]));
      expect(reopened.intake.exclusions).toEqual([
        "Disposal of existing fixtures",
        "Rewiring",
        "Lift rental",
      ]);
      const rebuilt = buildProposalSheet(reopened.intake, {
        estimatorName: "",
        estimatorEmail: "",
        quickQuoteRef: "t",
        request: REQ,
      });
      expect(
        computeQuote(projectLineItems(rebuilt.sheet), SETTINGS, "turnkey").net,
      ).toBeCloseTo(14095, 6);
    });
  });
});
