/**
 * Collapsed-table regression (Steps 1–2), on the SYNTHETIC Summit-shaped
 * fixture in src/test/summitDiag.ts. The customer's original Summit request
 * was not available, so nothing here claims that request passes.
 *
 * Every test feeds a model reading through the same path the server uses
 * (`readExtraction` → sheet builder → price summary), so a value lost or
 * invented below is the application's doing, not the AI's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AiExtraction,
  QuickQuoteIntake,
  QuickQuotePayload,
} from "@/lib/quickQuote";
import { readExtraction } from "@/lib/quickQuoteInstructions";
import {
  buildProposalSheet,
  quickQuotePriceSummary,
} from "@/lib/quickQuoteProposal";
import { parseCollapsedRows } from "@/lib/quickQuoteTables";
import * as schema from "@/server/db/schema";
import {
  SUMMIT_ROWS,
  SYNTHETIC_SUMMIT_REQUEST as AMBIGUOUS,
  SYNTHETIC_SUMMIT_REQUEST_UNAMBIGUOUS as CLEAR,
  summitReading,
} from "@/test/summitDiag";
import { FakeDb } from "./fakeDb";

const holder = vi.hoisted(() => ({ db: null as unknown }));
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

const CTX = {
  estimatorName: "Dana",
  estimatorEmail: "dana@example.com",
  quickQuoteRef: "t",
  request: "r",
};
const read = (request: string, ai: AiExtraction = summitReading()) =>
  readExtraction({ request, clarifications: [], context: [], ai });
const price = (i: QuickQuoteIntake) =>
  quickQuotePriceSummary(i, buildProposalSheet(i, CTX, { incomplete: true }));
const sum = (f: (r: (typeof SUMMIT_ROWS)[number]) => number) =>
  SUMMIT_ROWS.reduce((s, r) => s + f(r), 0);

/** A two-row unambiguous collapsed table built for a specific test. */
const tiny = (rows: string) =>
  `Quote for Acme.\n#Existing FixtureReplacementQtyMaterial/FixtureLabor MinLabor/FixtureMisc/FixtureOld WNew W${rows}\nSales tax: 0%. Material markup 10%.`;

describe("unambiguous collapsed table: every column read from its own row", () => {
  it("reads all 25 rows with every field, unit and row identity", () => {
    const i = read(CLEAR);
    expect(i.lines).toHaveLength(25);
    SUMMIT_ROWS.forEach((r, k) => {
      const l = i.lines[k];
      expect(l.existingFixture).toBe(r.existing);
      expect(l.product).toBe(r.product);
      expect(l.quantity).toBe(r.qty);
      expect(l.material).toMatchObject({
        amount: r.material,
        unit: "per_fixture",
      });
      expect(l.labor).toMatchObject({ amount: r.labor, unit: "per_fixture" });
      expect(l.laborHours).toMatchObject({
        value: r.laborMin,
        unit: "minutes",
        basis: "per_fixture",
      });
      expect(l.misc).toMatchObject({ amount: r.misc, unit: "per_fixture" });
      expect(l.wattsBefore?.value).toBe(r.oldW);
      expect(l.wattsAfter?.value).toBe(r.newW);
      expect(l.evidence?.material?.ref).toBe(`table row ${k + 1}`);
    });
    expect(i.questions.filter((q) => q.field.startsWith("lines."))).toEqual([]);
  });

  it("keeps stated labor minutes, misc and wattage on the draft sheet", () => {
    const { sheet } = buildProposalSheet(read(CLEAR), CTX, {
      incomplete: true,
    });
    SUMMIT_ROWS.forEach((r, k) => {
      const row = sheet.rows[k];
      expect(row.laborMinutes).toBe(r.laborMin); // not derived from a default rate
      expect(Number(row.miscCost)).toBe(r.misc);
      expect(row.wattsBefore).toBe(r.oldW);
      expect(row.wattsAfter).toBe(r.newW);
      expect(Number(row.materialCost)).toBe(r.material);
    });
  });

  it("prices every row; only the unsupported 5% labor markup keeps it provisional", () => {
    const p = price(read(CLEAR));
    expect(p.materialCost).toBe(sum((r) => r.qty * r.material));
    expect(p.labor).toBe(sum((r) => r.qty * r.labor));
    expect(p.misc).toBe(sum((r) => r.qty * r.misc));
    expect(p.unresolvedPricing).toHaveLength(1);
    expect(p.unresolvedPricing[0]).toMatch(/5% labor markup/);
    expect(p.complete).toBe(false);
    // Without that request, the same table prices complete.
    const plain = price(read(CLEAR.replace("- Labor markup: 5%\n", "")));
    expect(plain.unresolvedPricing).toEqual([]);
    expect(plain.complete).toBe(true);
  });

  it("keeps freight, permit, contingency as lump sums and equipment as its budget", () => {
    const { sheet } = buildProposalSheet(read(CLEAR), CTX, {
      incomplete: true,
    });
    expect(
      sheet.additionalItems.map((a) => [a.label, Number(a.amount)]),
    ).toEqual([
      ["Freight", 1250],
      ["Permit", 450],
      ["Contingency", 2000],
    ]);
    expect(Number(sheet.equipmentBudget)).toBe(1800);
  });

  it("repeated numbers keep their own field meaning and unit", () => {
    // 30 is the quantity, the labor minutes, the labor $ and the new wattage.
    const req = tiny(
      "1Troffer XLED X30$12.0030 min$30.00$1.0090W30W2Troffer YLED Y5$30.0020 min$20.00$3.0030W10W",
    );
    const ai = summitReading();
    ai.lines = ai.lines.slice(0, 2);
    ai.lines[0] = {
      ...ai.lines[0],
      existingFixture: "Troffer X",
      product: "LED X",
    };
    ai.lines[1] = {
      ...ai.lines[1],
      existingFixture: "Troffer Y",
      product: "LED Y",
    };
    const [x, y] = read(req, ai).lines;
    expect(x.quantity).toBe(30);
    expect(x.material).toMatchObject({ amount: 12, unit: "per_fixture" });
    expect(x.laborHours).toMatchObject({ value: 30, unit: "minutes" });
    expect(x.labor).toMatchObject({ amount: 30, unit: "per_fixture" });
    expect(x.wattsBefore?.value).toBe(90);
    expect(x.wattsAfter?.value).toBe(30);
    expect(y.quantity).toBe(5);
    expect(y.material).toMatchObject({ amount: 30, unit: "per_fixture" });
    expect(y.wattsBefore?.value).toBe(30);
  });
});

describe("cross-row leakage", () => {
  it("rejects quantities and prices the model took from other rows", () => {
    const ai = summitReading();
    ai.lines[1].quantity = SUMMIT_ROWS[0].qty;
    ai.lines[1].material = {
      amount: SUMMIT_ROWS[0].material,
      unit: "per_fixture",
    };
    ai.lines[1].labor = { amount: SUMMIT_ROWS[2].labor, unit: "per_fixture" };
    ai.lines[1].wattsBefore = SUMMIT_ROWS[3].oldW;
    const i = read(CLEAR, ai);
    const l = i.lines[1];
    expect(l.quantity).toBe(SUMMIT_ROWS[1].qty);
    expect(l.material.amount).toBe(SUMMIT_ROWS[1].material);
    expect(l.labor.amount).toBe(SUMMIT_ROWS[1].labor);
    expect(l.wattsBefore?.value).toBe(SUMMIT_ROWS[1].oldW);
    expect(i.notices?.join(" ")).toMatch(/table row 2 quantity: read as 10/);
  });

  it("never borrows another row's number for an ambiguous field", () => {
    const ai = summitReading();
    // Row 1's material is ambiguous ($40 or $402); the model offers $47 (row 2's).
    ai.lines[0].material = {
      amount: SUMMIT_ROWS[1].material,
      unit: "per_fixture",
    };
    const l = read(AMBIGUOUS, ai).lines[0];
    expect(l.material).toEqual({ amount: null, unit: null, source: "missing" });
    expect(l.evidence?.material?.candidates).toEqual([40, 402]);
  });
});

describe("ambiguous collapsed table: unresolved, never guessed", () => {
  it("accounts for all 25 row positions, in order, with verified fields kept", () => {
    const i = read(AMBIGUOUS);
    expect(i.lines).toHaveLength(25);
    SUMMIT_ROWS.forEach((r, k) => {
      const l = i.lines[k];
      expect(l.existingFixture).toBe(r.existing);
      expect(l.quantity).toBe(r.qty); // name ends in a letter: unambiguous
      // "$30" is followed directly by misc's "$": only one reading.
      expect(l.labor).toMatchObject({ amount: r.labor, unit: "per_fixture" });
    });
  });

  it("asks a targeted question per row, naming fields and their possible values", () => {
    const i = read(AMBIGUOUS);
    const row1 = i.questions.find((q) => q.question.startsWith("table row 1 "));
    expect(row1?.field).toBe("lines.0.material");
    expect(row1?.question).toContain("material cost $40.00 or $402.00");
    expect(row1?.question).toContain("labor minutes 20 or 0");
    expect(row1?.question).toContain("“1Troffer ALED Panel A10$4020$30$26020”");
    expect(i.questions[0].field).toBe("table");
    const l = i.lines[0];
    expect(l.material.amount).toBeNull();
    expect(l.misc).toBeUndefined();
    expect(l.wattsBefore).toBeUndefined();
    expect(l.evidence?.wattsBefore?.candidates).toContain(60);
  });

  it("the user's answer for a row settles only the readings it states", () => {
    const i = readExtraction({
      request: AMBIGUOUS,
      clarifications: ["Troffer A: material is $40 per fixture."],
      context: [],
      ai: summitReading(),
    });
    expect(i.lines[0].material).toMatchObject({
      amount: 40,
      unit: "per_fixture",
    });
    expect(i.lines[0].laborHours?.value ?? null).toBeNull(); // still open
    expect(i.lines[1].material.amount).toBeNull(); // other rows untouched
  });

  it("a row the model skipped is still a row, and the neighbour that absorbs it is unresolved", () => {
    const ai = summitReading();
    ai.lines.splice(6, 1); // drop row 7
    const s = parseCollapsedRows(CLEAR, ai.lines);
    expect(s?.rows.map((r) => r.index)).toEqual(
      Array.from({ length: 25 }, (_, k) => k + 1),
    );
    expect(s?.rows[5].unresolved).toBeDefined(); // row 6 now spans row 7's text
    expect(s?.rows[6].unresolved).toMatch(/couldn't be located/);
    const i = read(CLEAR, ai);
    expect(i.lines).toHaveLength(25);
    expect(i.lines[5].material.amount).toBeNull();
    expect(i.questions.some((q) => q.question.startsWith("table row 7 "))).toBe(
      true,
    );
  });

  it("an unreadable header leaves every row unresolved rather than searching the request", () => {
    const req = CLEAR.replace("Old W", "Zzz");
    const i = read(req);
    expect(i.lines).toHaveLength(25);
    expect(i.lines.every((l) => l.material.amount === null)).toBe(true);
    expect(i.lines.every((l) => l.quantity === null)).toBe(true);
    expect(price(i).complete).toBe(false);
  });
});

describe("unknown pricing is never a confirmed zero or a complete total", () => {
  it("ambiguous material stays unresolved and keeps the total provisional", () => {
    const p = price(read(AMBIGUOUS));
    expect(p.complete).toBe(false);
    expect(
      p.unresolvedPricing.filter((x) => /material cost/.test(x)),
    ).toHaveLength(25);
    expect(
      p.unresolvedPricing.filter((x) => /miscellaneous/.test(x)),
    ).toHaveLength(25);
  });

  it("a material amount without a stated basis is not complete", () => {
    const req = CLEAR.replace("Material/Fixture", "Material");
    const i = read(req);
    expect(i.lines[0].material).toMatchObject({ amount: 40, unit: "unknown" });
    const p = price(i);
    expect(p.complete).toBe(false);
    expect(p.unresolvedPricing.some((s) => /material cost/.test(s))).toBe(true);
  });
});

describe("persistence: verified values and unresolved state survive save → reopen", () => {
  let db: FakeDb;
  beforeEach(() => {
    db = new FakeDb({ quickQuoteDrafts: schema.quickQuoteDrafts });
    holder.db = db;
  });

  it.each([
    ["unambiguous", CLEAR],
    ["ambiguous", AMBIGUOUS],
  ])("%s table round-trips through storage", async (_n, request) => {
    const intake = read(request);
    const payload: QuickQuotePayload = {
      version: 1,
      request,
      clarifications: [],
      intake,
      defaults: [],
      origin: "lumen",
    };
    db.seed(schema.quickQuoteDrafts, [
      {
        id: 9,
        ownerKey: "dana@example.com",
        ownerName: "Dana",
        clientRequestId: "summit-synthetic",
        title: "t",
        status: "incomplete",
        request,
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
    const { getQuickQuoteDraft, saveQuickQuoteDraft } = await import(
      "@/services/db/quickQuoteService"
    );
    const first = (await getQuickQuoteDraft({ data: 9 })) as {
      payload: QuickQuotePayload;
    };
    await saveQuickQuoteDraft({
      data: { id: 9, payload: first.payload, title: "t" } as never,
    });
    const reopened = (
      (await getQuickQuoteDraft({ data: 9 })) as { payload: QuickQuotePayload }
    ).payload;
    expect(reopened.request).toBe(request); // original text kept unchanged
    const again = reopened.intake;
    expect(
      again.lines.map((l) => [l.quantity, l.material.amount, l.labor.amount]),
    ).toEqual(
      intake.lines.map((l) => [l.quantity, l.material.amount, l.labor.amount]),
    );
    expect(again.lines.map((l) => l.evidence)).toEqual(
      intake.lines.map((l) => l.evidence),
    );
    expect(again.questions.map((q) => q.question)).toEqual(
      intake.questions.map((q) => q.question),
    );
    expect(price(again).complete).toBe(price(intake).complete);
    // The sheet the New Project form loads, serialized as the draft stores it.
    const sheet = JSON.parse(
      JSON.stringify(
        buildProposalSheet(again, CTX, { incomplete: true }).sheet,
      ),
    );
    expect(sheet.rows).toHaveLength(25);
    if (request === CLEAR) {
      expect(sheet.rows[4].laborMinutes).toBe(SUMMIT_ROWS[4].laborMin);
      expect(sheet.rows[4].wattsAfter).toBe(SUMMIT_ROWS[4].newW);
    } else {
      expect(sheet.rows[4].wattsAfter).toBeNull(); // unknown stays unknown
    }
  });
});
