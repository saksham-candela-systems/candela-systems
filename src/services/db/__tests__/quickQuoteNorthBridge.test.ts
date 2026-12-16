/**
 * NorthBridge Healthcare regression: the 20-row Markdown table request and the
 * equivalent paragraph request must produce the same accurate draft.
 *
 * Runs the SAME read path the server uses (`readExtraction`) on model
 * readings — correct ones and wrong ones — then the real sheet builder and
 * pricing engine, then save → reopen through the real draft services.
 *
 * The expected figures below are assertions only. They are never passed to
 * extraction; every value is computed from the request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeQuote, effectivePricingSettings } from "@/lib/pricing";
import {
  type AiExtraction,
  type QuickQuoteIntake,
  type QuickQuotePayload,
  laborHoursValue,
} from "@/lib/quickQuote";
import {
  financialInstructions,
  markupByCategory,
  readExtraction,
  splitValidationNotes,
  stripGeneratedNotes,
} from "@/lib/quickQuoteInstructions";
import {
  additionalCostLabel,
  buildProposalSheet,
  quickQuotePriceSummary,
} from "@/lib/quickQuoteProposal";
import {
  mapHeading,
  parseParagraphRows,
  parseSourceRows,
  parseTableRows,
  verifyCollapsedRows,
} from "@/lib/quickQuoteTables";
import { projectLineItems } from "@/lib/sheetModel";
import * as schema from "@/server/db/schema";
import {
  NORTHBRIDGE_MARKDOWN,
  NORTHBRIDGE_PARAGRAPH,
  NORTHBRIDGE_ROWS as ROWS,
  northBridgeReading,
  withMaterialPerFixture,
} from "@/test/northBridge";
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

const MD = withMaterialPerFixture(NORTHBRIDGE_MARKDOWN);
const PARA = withMaterialPerFixture(NORTHBRIDGE_PARAGRAPH);
const BOTH = [
  { name: "Markdown table", request: MD },
  { name: "paragraph", request: PARA },
];

const read = (request: string, ai: AiExtraction = northBridgeReading()) =>
  readExtraction({ request, clarifications: [], context: [], ai });

const CTX = {
  estimatorName: "Dana",
  estimatorEmail: "dana@example.com",
  quickQuoteRef: "t",
  request: "r",
};

function summary(i: QuickQuoteIntake) {
  const build = buildProposalSheet(i, CTX, { incomplete: true });
  const price = quickQuotePriceSummary(i, build);
  const q = computeQuote(
    projectLineItems(build.sheet),
    effectivePricingSettings(
      {
        materialMarkupPct: 0.15, // workspace default that must NOT apply
        depositPct: 0,
        incentivePerWatt: 0.8,
        energyRatePerKwh: 0.12,
        annualOperatingHours: 4160,
        madeInIllinoisBonusPct: 0,
      },
      {
        salesTaxPct: build.sheet.salesTaxPct,
        incentivePerWatt: build.sheet.incentivePerWatt,
        energyRatePerKwh: build.sheet.energyRatePerKwh,
        annualOperatingHours: build.sheet.annualOperatingHours,
      },
    ),
    "turnkey",
  );
  return { build, price, q };
}

/** Every field of every row, against the independent oracle. */
function expectAllRows(i: QuickQuoteIntake) {
  expect(i.lines).toHaveLength(20);
  i.lines.forEach((l, k) => {
    const r = ROWS[k];
    const ctx = `row ${k + 1}`;
    // Paragraph descriptions are plural as written ("Troffers").
    expect(l.existingFixture?.replace(/s$/, ""), ctx).toBe(
      r.existing.replace(/s$/, ""),
    );
    expect(l.product?.replace(/s$/, ""), ctx).toBe(
      r.replacement.replace(/s$/, ""),
    );
    expect(l.quantity, ctx).toBe(r.qty);
    expect(l.material, ctx).toMatchObject({
      amount: r.material,
      unit: "per_fixture",
      source: "user",
    });
    expect(l.labor, ctx).toMatchObject({
      amount: r.labor,
      unit: "per_fixture",
    });
    expect(l.laborHours, ctx).toMatchObject({
      value: r.laborMin,
      unit: "minutes",
      basis: "per_fixture",
    });
    expect(l.misc, ctx).toMatchObject({ amount: r.misc, unit: "per_fixture" });
    expect(l.recycling?.amount ?? 0, ctx).toBe(0);
    expect(l.wattsBefore?.value, ctx).toBe(r.oldW);
    expect(l.wattsAfter?.value, ctx).toBe(r.newW);
    // Each value keeps the row it was read from.
    expect(l.evidence?.quantity?.ref, ctx).toMatch(
      new RegExp(`(table row|list item) ${k + 1}$`),
    );
  });
}

function expectTotals(i: QuickQuoteIntake) {
  const { build, price, q } = summary(i);
  expect(price.fixtures).toBe(1016);
  expect(q.materialCost).toBeCloseTo(72136, 6);
  expect(q.materials - q.materialCost).toBeCloseTo(7213.6, 6);
  expect(q.labor).toBeCloseTo(49992, 6);
  const hours = i.lines.reduce(
    (n, l) => n + (laborHoursValue(l.laborHours) ?? 0) * (l.quantity ?? 0),
    0,
  );
  expect(hours).toBeCloseTo(520.75, 6);
  const sheetHours = build.sheet.rows.reduce(
    (n, r) => n + (r.laborMinutes / 60) * r.qty,
    0,
  );
  expect(sheetHours).toBeCloseTo(520.75, 6);
  expect(q.misc + q.recycling).toBeCloseTo(4323, 6);
  expect(q.recycling).toBe(0);
  expect(q.equipment).toBeCloseTo(1100, 6);
  expect(q.salesTax).toBe(0);
  expect(q.incentive).toBe(0);
  expect(q.net).toBeCloseTo(134764.6, 6);
  expect(price.total).toBeCloseTo(134764.6, 6);
  expect(price.complete).toBe(true);
  expect(q.totalWattsBefore).toBe(110976);
  expect(q.totalWattsAfter).toBe(38369);
  expect(q.wattsReduced / 1000).toBeCloseTo(72.607, 6);
  expect(q.kwhPerYear).toBeCloseTo(377556.4, 4);
  expect(Math.round(q.billSavingsPerYear * 100) / 100).toBe(49082.33);
  return { build, price, q };
}

describe("structured parsing", () => {
  it("maps headings with spelling and formatting variations", () => {
    expect(mapHeading("Existing Fixture")).toBe("existingFixture");
    expect(mapHeading("Replacement")).toBe("product");
    expect(mapHeading("Qty")).toBe("quantity");
    expect(mapHeading("Quantity")).toBe("quantity");
    expect(mapHeading("Material Cost")).toBe("material");
    expect(mapHeading("Labor Min")).toBe("laborMinutes");
    expect(mapHeading("Labour Minutes")).toBe("laborMinutes");
    expect(mapHeading("Labor/Fixture")).toBe("labor");
    expect(mapHeading("Misc./Fixture")).toBe("misc");
    expect(mapHeading("**Miscellaneous / Fixture**")).toBe("misc");
    expect(mapHeading("Old W")).toBe("wattsBefore");
    expect(mapHeading("Existing Watts")).toBe("wattsBefore");
    expect(mapHeading("New W")).toBe("wattsAfter");
    expect(mapHeading("Proposed Wattage")).toBe("wattsAfter");
    expect(mapHeading("#")).toBe("index");
  });

  it("reads the Markdown table into 20 rows with heading, unit and row identity", () => {
    const t = parseTableRows(MD);
    expect(t?.kind).toBe("table");
    expect(t?.rows).toHaveLength(20);
    t?.rows.forEach((row, k) => {
      const r = ROWS[k];
      expect(row.ref).toBe(`table row ${k + 1}`);
      expect(row.cells.existingFixture?.value).toBe(r.existing);
      expect(row.cells.product?.value).toBe(r.replacement);
      expect(row.cells.quantity?.value).toBe(r.qty);
      expect(row.cells.material).toMatchObject({
        value: r.material,
        heading: "Material Cost",
        unit: null, // the heading states no unit
      });
      expect(row.cells.laborMinutes?.value).toBe(r.laborMin);
      expect(row.cells.labor).toMatchObject({
        value: r.labor,
        unit: "per_fixture",
      });
      expect(row.cells.misc).toMatchObject({
        value: r.misc,
        unit: "per_fixture",
      });
      expect(row.cells.wattsBefore?.value).toBe(r.oldW);
      expect(row.cells.wattsAfter?.value).toBe(r.newW);
    });
  });

  it("reads tab- and pipe-separated tables, skipping totals and row numbers", () => {
    const tabs = [
      "Row\tExisting\tReplacement\tQuantity\tMaterial each\tLabour minutes",
      "1\t2x4 Troffer\tLED Panel\t12\t$50\t30",
      "2\tWall Pack\tLED Wall Pack\t4\t$90\t45",
      "Total\t\t\t16\t\t",
    ].join("\n");
    const t = parseTableRows(tabs);
    expect(t?.rows.map((r) => r.cells.quantity?.value)).toEqual([12, 4]);
    expect(t?.rows[0].cells.material?.unit).toBe("per_fixture");
    expect(t?.rows[1].cells.laborMinutes?.value).toBe(45);
    const pipes =
      "Fixture | Replacement | Qty\nTroffer | Panel | 10\nStrip | LED Strip | 5";
    expect(parseTableRows(pipes)?.rows).toHaveLength(2);
  });

  it("reads the paragraph's semicolon-separated rows with the same values", () => {
    const p = parseParagraphRows(PARA);
    expect(p?.kind).toBe("paragraph");
    expect(p?.rows).toHaveLength(20);
    p?.rows.forEach((row, k) => {
      const r = ROWS[k];
      expect(row.cells.quantity?.value).toBe(r.qty);
      expect(row.cells.material?.value).toBe(r.material);
      expect(row.cells.laborMinutes?.value).toBe(r.laborMin);
      expect(row.cells.labor?.value).toBe(r.labor);
      expect(row.cells.misc?.value).toBe(r.misc);
      expect(row.cells.wattsBefore?.value).toBe(r.oldW);
      expect(row.cells.wattsAfter?.value).toBe(r.newW);
    });
    // Numbers inside descriptions are never quantities or prices.
    expect(p?.rows[9].cells.existingFixture?.value).toBe(
      "250W Metal Halide High Bays",
    );
    expect(p?.rows[0].cells.existingFixture?.value).toBe(
      "2×4 3-Lamp T8 Troffers",
    );
  });

  it("does not treat ordinary prose with 4ft, 96W and dollar amounts as a collapsed table", () => {
    expect(verifyCollapsedRows(PARA, northBridgeReading().lines)).toEqual({
      collapsed: false,
    });
    const prose =
      "Replace 4ft strips: $39 material, $32 labor, $3 misc and 96W to 25W, freight $500.";
    expect(verifyCollapsedRows(prose, []).collapsed).toBe(false);
    expect(parseSourceRows(prose)).toBeNull();
  });
});

describe("instructions", () => {
  it("ignores the generated notes appended to the first request", () => {
    const stripped = stripGeneratedNotes(NORTHBRIDGE_MARKDOWN);
    expect(stripped).not.toMatch(/per fixture/);
    expect(stripped).not.toMatch(/Location as given/);
    expect(stripped.startsWith("Create a new")).toBe(true);
    expect(stripped).toMatch(/Do not inherit tax/);
    expect(splitValidationNotes(NORTHBRIDGE_MARKDOWN).inputs).toBe(stripped);
    // A normal request is unchanged.
    expect(stripGeneratedNotes(NORTHBRIDGE_PARAGRAPH)).toBe(
      NORTHBRIDGE_PARAGRAPH,
    );
  });

  it.each(
    BOTH,
  )("$name: 10% material, 0% labor, 0% misc markup; project inputs explicit", ({
    request: text,
  }) => {
    const f = financialInstructions(splitValidationNotes(text).inputs);
    expect(f.unsupported).toEqual([]);
    expect(f.pricing).toMatchObject({
      markupPct: 10,
      markupSource: "user",
      laborMarkupPct: 0,
      miscMarkupPct: 0,
      salesTaxPct: 0,
      taxSource: "user",
      incentives: "none",
    });
    expect(f.pricing.rates).toEqual({
      internalLaborRate: { value: 96, source: "user" },
      energyRatePerKwh: { value: 0.13, source: "user" },
      annualOperatingHours: { value: 5200, source: "user" },
      incentivePerWatt: { value: 0, source: "user" },
    });
  });

  it("keeps markup restrictions scoped to their category", () => {
    // The original bug: a misc "no markup" zeroed the material markup.
    expect(
      markupByCategory(
        "Material markup: 10%\nMiscellaneous includes recycling; count once with no markup",
      ),
    ).toEqual({ material: 10, misc: 0, conflicts: [] });
    expect(
      markupByCategory(
        "- **Material markup:** 12%\n- Labor markup: 0%\n- Misc. markup: none",
      ),
    ).toEqual({ material: 12, labor: 0, misc: 0, conflicts: [] });
    expect(
      markupByCategory("Use 10% material markup and 0% labor markup."),
    ).toEqual({ material: 10, labor: 0, conflicts: [] });
    // Explicit zero is a value; a general instruction fills unstated categories.
    expect(markupByCategory("No markup.")).toEqual({
      material: 0,
      labor: 0,
      conflicts: [],
    });
    expect(markupByCategory("Material markup 0%")).toEqual({
      material: 0,
      conflicts: [],
    });
  });

  it("flags genuine markup conflicts instead of choosing one", () => {
    const m = markupByCategory("Material markup 10%.\nMaterial markup 15%.");
    expect(m.material).toBeUndefined();
    expect(m.conflicts[0]).toMatch(
      /different material markups \(10% and 15%\)/,
    );
  });
});

describe.each(BOTH)("$name request", ({ request }) => {
  it("with a correct AI reading: all 20 rows, every field, exact totals", () => {
    const i = read(request);
    expectAllRows(i);
    expect(i.notices ?? []).toEqual([]);
    expect(i.questions).toEqual([]);
    expect(i.pricing).toMatchObject({
      markupPct: 10,
      laborMarkupPct: 0,
      miscMarkupPct: 0,
      salesTaxPct: 0,
      incentives: "none",
    });
    expect(i.pricing?.rates?.energyRatePerKwh?.value).toBe(0.13);
    expect(i.pricing?.rates?.annualOperatingHours?.value).toBe(5200);
    expect(i.pricing?.rates?.incentivePerWatt?.value).toBe(0);
    expect(i.pricing?.rates?.internalLaborRate?.value).toBe(96);
    expectTotals(i);
  });

  it("charges freight, permit and equipment allowances once, each in one place", () => {
    const i = read(request);
    const costs = (i.additionalCosts ?? []).map((c) => ({
      d: c.description.toLowerCase(),
      amount: c.amount,
      basis: c.basis,
    }));
    expect(costs).toEqual([
      { d: "freight", amount: 500, basis: "lump_sum" },
      { d: "permit allowance", amount: 250, basis: "lump_sum" },
    ]);
    expect(i.budgets?.equipment?.amount).toBe(350);
    // The equipment allowance is not also an additional cost or material.
    expect(costs.some((c) => /equipment/.test(c.d))).toBe(false);
    const { build } = summary(i);
    expect(build.sheet.equipmentBudget).toBe(350);
    expect(build.sheet.additionalItems.map((a) => a.amount)).toEqual([
      500, 250,
    ]);
    expect(build.sheet.note).not.toMatch(
      /\$500\.00 per fixture|\$250\.00 per fixture/,
    );
    expect(build.sheet.note).toMatch(
      /Freight: \$500\.00 lump sum, charged once/,
    );
    // Generated notes never nest an earlier generated section.
    const again = buildProposalSheet(
      i,
      { ...CTX, request: NORTHBRIDGE_MARKDOWN },
      { incomplete: true },
    );
    expect(again.sheet.note.match(/Location as given/g)).toHaveLength(1);
  });

  it("finds the allowances from the text even when the AI omits them", () => {
    const ai = northBridgeReading();
    ai.additionalCosts = [];
    ai.budgets = null;
    const i = read(request, ai);
    expect((i.additionalCosts ?? []).map((c) => [c.amount, c.basis])).toEqual([
      [500, "lump_sum"],
      [250, "lump_sum"],
    ]);
    expect(i.budgets?.equipment?.amount).toBe(350);
    expectTotals(i);
  });

  it("corrects wrong quantities, swapped fields, omitted, duplicate and reordered rows from their own rows", () => {
    const ai = northBridgeReading((lines) => {
      const out = lines.map((l) => ({ ...l }));
      out[0] = { ...out[0], quantity: 96 }; // borrowed from row 1's wattage
      out[2] = {
        ...out[2],
        material: out[2].labor, // swapped
        labor: out[2].material,
      };
      out[18] = {
        ...out[18],
        material: { amount: 96, unit: "per_hour" }, // $96/hour unit leak
      };
      out[10] = { ...out[10], wattsBefore: 150, wattsAfter: 455 }; // swapped
      const dup = { ...out[6] };
      const [moved] = out.splice(12, 1);
      out.splice(4, 1); // omit row 5
      out.splice(1, 0, moved); // reorder
      out.push(dup); // duplicate row 7
      return out;
    });
    const i = read(request, ai);
    expectAllRows(i);
    expect(i.lines[18].material).toMatchObject({
      amount: 96,
      unit: "per_fixture",
    });
    const notices = (i.notices ?? []).join("\n");
    expect(notices).toMatch(
      /(row|item) 1 quantity: read as 96, your (table|list) says 120/,
    );
    expect(notices).toMatch(
      /(row|item) 3 material cost: read as 56, your (table|list) says 66/,
    );
    expect(notices).toMatch(/(row|item) 11 existing watts: read as 150/);
    expect(notices).toMatch(/missing from Lumen's reading.*(row|item) 5/);
    expect(notices).toMatch(/duplicates or extras/);
    expect(notices).toMatch(/put back in the order/);
    expectTotals(i);
  });

  it("repeated numbers keep their own meaning", () => {
    const i = read(request);
    // 96 appears as a wattage, a labor amount, a material cost and the rate.
    expect(i.lines[0].quantity).toBe(120);
    expect(i.lines[0].wattsBefore?.value).toBe(96);
    expect(i.lines[10].labor.amount).toBe(96);
    expect(i.lines[10].labor.unit).toBe("per_fixture");
    expect(i.lines[18].material).toMatchObject({
      amount: 96,
      unit: "per_fixture",
    });
    // 250 is row 13's old wattage and part of row 10's description.
    expect(i.lines[12].wattsBefore?.value).toBe(250);
    expect(i.lines[9].quantity).toBe(36);
  });
});

describe("unresolved values stay visible", () => {
  it("without the per-fixture assumption, material units are left unresolved and asked", () => {
    const ai = northBridgeReading();
    for (const req of [NORTHBRIDGE_MARKDOWN, NORTHBRIDGE_PARAGRAPH]) {
      const i = read(req, ai);
      expect(i.lines).toHaveLength(20);
      expect(i.lines.every((l) => l.material.unit === "unknown")).toBe(true);
      expect(i.lines.every((l) => l.material.amount !== null)).toBe(true);
      expect(
        i.questions.filter((q) => /material cost/.test(q.question)),
      ).toHaveLength(20);
      // Labor and misc units are stated, so they stay resolved.
      expect(i.lines.every((l) => l.labor.unit === "per_fixture")).toBe(true);
    }
  });

  it("flags labor minutes that disagree with labor per fixture beyond a cent, keeping both", () => {
    const req = MD.replace(
      "| 30 | $48 | $4 | 96 | 36 |",
      "| 30 | $50 | $4 | 96 | 36 |",
    );
    const ai = northBridgeReading((l) => {
      l[0] = { ...l[0], labor: { amount: 50, unit: "per_fixture" } };
      return l;
    });
    const i = read(req, ai);
    expect(i.lines[0].labor.amount).toBe(50);
    expect(i.lines[0].laborHours?.value).toBe(30);
    const q = i.questions.find((x) => x.field === "lines.0.laborCheck");
    expect(q?.question).toMatch(
      /30 minutes at \$96\.00\/hr is \$48\.00, but the labor per fixture is \$50\.00/,
    );
    // Labor counted once: from the dollar amount, not dollars + minutes.
    const { q: quote } = summary(i);
    expect(quote.labor).toBeCloseTo(49992 + 2 * 120, 6);
  });

  it("an unknown basis is labelled honestly and keeps the amount out of a 'complete' total", () => {
    const req = `${PARA}\nRecycling surcharge: $75`;
    const i = read(req);
    const c = (i.additionalCosts ?? []).find((x) => x.amount === 75);
    expect(c?.basis).toBeNull();
    expect(additionalCostLabel(c as never, i.lines)).toMatch(
      /\$75\.00 — basis needs confirmation/,
    );
    const { build, price } = summary(i);
    expect(build.sheet.note).toMatch(/basis needs confirmation/);
    expect(build.sheet.note).not.toMatch(/\$75\.00 per fixture/);
    expect(price.complete).toBe(false);
    expect(price.unresolvedCharges).toEqual([
      { description: c?.description, amount: 75 },
    ]);
  });

  it("an unreadable cell is kept with its source and asked, never zero-filled", () => {
    const req = MD.replace("| 80 | $42 |", "| 80 | TBD |");
    const i = read(req);
    expect(i.lines[1].material.amount).toBeNull();
    expect(i.lines[1].evidence?.material).toMatchObject({
      ref: "table row 2",
      heading: "Material Cost",
      raw: "TBD",
    });
    expect(
      i.questions.some((q) =>
        /table row 2.*material cost “TBD”/.test(q.question),
      ),
    ).toBe(true);
  });
});

describe("persistence: save → refresh/reopen keeps every row and value", () => {
  let db: FakeDb;
  beforeEach(() => {
    db = new FakeDb({ quickQuoteDrafts: schema.quickQuoteDrafts });
    holder.db = db;
  });

  it.each(BOTH)("$name: the draft round-trips through storage", async ({
    request,
  }) => {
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
        id: 7,
        ownerKey: "dana@example.com",
        ownerName: "Dana",
        clientRequestId: "northbridge-1",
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
    const first = await getQuickQuoteDraft({ data: 7 });
    expect(first).toBeTruthy();
    const reopened = (first as { payload: QuickQuotePayload }).payload;
    expectAllRows(reopened.intake);
    expectTotals(reopened.intake);
    // Autosave of the reopened draft, then another refresh.
    await saveQuickQuoteDraft({
      data: { id: 7, payload: reopened, title: "t" } as never,
    });
    const again = (
      (await getQuickQuoteDraft({ data: 7 })) as { payload: QuickQuotePayload }
    ).payload;
    expectAllRows(again.intake);
    expect(again.intake.pricing?.markupPct).toBe(10);
    expect(again.intake.pricing?.miscMarkupPct).toBe(0);
    expectTotals(again.intake);
  });
});
