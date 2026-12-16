import { describe, expect, it } from "vitest";
import {
  type AiExtraction,
  aiExtractionSchema,
  mergeIntake,
  QQ_AI_LIMITS,
  type QuickQuoteIntake,
} from "@/lib/quickQuote";
import {
  type ChatMessage,
  classifyReply,
  correctiveFeedback,
  EXTRACTION_FAILURE_MESSAGE,
  expectedLineCount,
  MAX_OUTPUT_BUDGET,
  type ModelReply,
  outputBudget,
  runExtraction,
} from "@/lib/quickQuoteExtraction";
import { readExtraction } from "@/lib/quickQuoteInstructions";
import {
  buildProposalSheet,
  quickQuotePriceSummary,
} from "@/lib/quickQuoteProposal";
import { QUICK_QUOTE_SYSTEM_PROMPT } from "@/server/quickQuoteExtractCore";
import { extractJsonObjects } from "@/services/ai/lumenProposer";

const REQUEST = `Customer: CBRE.
Project: Harold Washington Library – LED Lighting Retrofit.
Location: Harold Washington Library in Chicago.
Scope: Turnkey supply and installation.
Requested format: One-page draft proposal.

Row 1: 50 fluorescent 2 × 4 ft troffers, upgraded to LED lamps and compatible drivers.
Row 2: 30 fluorescent 2 × 2 ft troffers, upgraded to LED lamps and compatible drivers.
Row 3: 20 linear fluorescent strip fixtures, upgraded to LED lamps and compatible drivers.

For EACH row:
Material cost: $30 per fixture.
Labor cost: $50 per fixture.
Combined miscellaneous materials/recycling: $5 per fixture.

Material markup: 0%.
Sales tax: Not yet confirmed.`;

const pf = (amount: number) => ({ amount, unit: "per_fixture" as const });
const row = (existingFixture: string, quantity: number) => ({
  ref: null,
  existingFixture,
  product: "LED lamps and compatible drivers",
  quantity,
  material: pf(30),
  labor: pf(50),
  laborHours: null,
  misc: pf(5),
  recycling: null,
  incentive: null,
  wattsBefore: null,
  wattsAfter: null,
  markupPct: null,
  notes: null,
  clear: [],
});

/** The shape the model actually returned for REQUEST (captured live). */
const GOOD: AiExtraction = {
  customer: "CBRE",
  projectName: "Harold Washington Library – LED Lighting Retrofit",
  location: "Harold Washington Library in Chicago",
  scope: "turnkey",
  project: { siteName: "Harold Washington Library", city: "Chicago" },
  lines: [
    row("fluorescent 2 × 4 ft troffers", 50),
    row("fluorescent 2 × 2 ft troffers", 30),
    row("linear fluorescent strip fixtures", 20),
  ],
  additionalCosts: [],
  pricing: { markupPct: 0, salesTaxPct: null },
  budgets: null,
  proposalFormat: "one_page",
  notes: [],
  clear: [],
  requirements: [],
  exclusions: [],
  questions: [],
};

const ok = (data: unknown): ModelReply => ({
  text: JSON.stringify(data),
  stopReason: "end_turn",
  usage: { input_tokens: 3000, output_tokens: 1100 },
});

function fakeModel(replies: (ModelReply | Error)[]) {
  const calls: { messages: ChatMessage[]; maxTokens: number }[] = [];
  return {
    calls,
    call: async (messages: ChatMessage[], maxTokens: number) => {
      calls.push({ messages, maxTokens });
      const r = replies[calls.length - 1];
      if (!r) throw new Error("no more replies");
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

const run = (replies: (ModelReply | Error)[]) => {
  const m = fakeModel(replies);
  return {
    m,
    result: runExtraction({
      call: m.call,
      userContent: `Original request:\n${REQUEST}`,
      schema: aiExtractionSchema,
      extractObjects: extractJsonObjects,
      expectedLines: expectedLineCount(REQUEST, 0),
    }),
  };
};

const ctx = {
  estimatorName: "",
  estimatorEmail: "",
  quickQuoteRef: "qq:1:x",
  request: REQUEST,
};

const read = (ai: AiExtraction) =>
  readExtraction({ request: REQUEST, clarifications: [], context: [], ai });

describe("Quick Quote extraction — the CBRE three-row request", () => {
  it("reads exactly three rows and prices them without duplicates", async () => {
    const { result, m } = run([ok(GOOD)]);
    const r = await result;
    expect(r.ok).toBe(true);
    expect(m.calls).toHaveLength(1);
    if (!r.ok) return;
    const intake = read(r.data);

    expect(intake.lines).toHaveLength(3);
    expect(intake.lines.reduce((n, l) => n + (l.quantity ?? 0), 0)).toBe(100);
    for (const l of intake.lines) {
      expect(l.material).toMatchObject({ amount: 30, unit: "per_fixture" });
      expect(l.labor).toMatchObject({ amount: 50, unit: "per_fixture" });
      expect(l.misc).toMatchObject({ amount: 5, unit: "per_fixture" });
      expect(l.recycling?.amount ?? null).toBeNull();
    }
    expect(intake.additionalCosts ?? []).toEqual([]);
    expect(intake.proposalFormat).toBe("one_page");
    expect(intake.pricing).toMatchObject({ markupPct: 0, salesTaxPct: null });
    expect(intake.pricing?.taxSource).not.toBe("user");

    // Save → reopen is a JSON round trip of the payload.
    const reopened = JSON.parse(JSON.stringify(intake)) as QuickQuoteIntake;
    const built = buildProposalSheet(reopened, ctx);
    const sum = quickQuotePriceSummary(reopened, built);
    expect(sum.fixtures).toBe(100);
    expect(sum.materialCost).toBe(3000);
    expect(sum.labor).toBe(5000);
    expect(sum.misc).toBe(500);
    expect(sum.recycling).toBe(0);
    expect(sum.projectCharges).toBe(0);
    expect(sum.baseCost).toBe(8500);
    expect(sum.salesTax).toBe(0);

    // Existing fixture → Description, proposed solution → LED Retrofit.
    expect(built.sheet.rows.map((r) => [r.description, r.ledRetrofit])).toEqual(
      [
        ["fluorescent 2 × 4 ft troffers", "LED lamps and compatible drivers"],
        ["fluorescent 2 × 2 ft troffers", "LED lamps and compatible drivers"],
        [
          "linear fluorescent strip fixtures",
          "LED lamps and compatible drivers",
        ],
      ].map(([d, p]) => [
        expect.stringContaining(d.replace(/s$/, "")),
        expect.stringContaining(p),
      ]),
    );
    for (const r of built.sheet.rows) {
      expect(r.miscCost).toBe(5);
      expect(r.recyclingCost).toBe(0);
      expect(r.materialCost).toBe(30);
      expect(r.markupPct).toBe(0);
      expect(r.notes).toMatch(/recycling is included/i);
    }
    expect(built.sheet.additionalItems).toEqual([]);
    expect(built.sheet.customer).toBe("CBRE");
    expect(built.sheet.city).toBe("Chicago");
    expect(built.sheet.salesTaxPct).toBeNull();

    // Unconfirmed tax is never called an exemption.
    const all = [...built.notes, built.sheet.note].join("\n");
    expect(all).toMatch(/sales tax: not yet confirmed/i);
    expect(all).not.toMatch(/tax[- ]exempt\b(?! )/i);
    expect(all).toMatch(/not a tax exemption/i);
  });

  it("sizes the first output budget for the request's rows", () => {
    const lines = expectedLineCount(REQUEST, 0);
    expect(lines).toBeGreaterThanOrEqual(3);
    expect(outputBudget(lines)).toBeGreaterThanOrEqual(3000);
    expect(outputBudget(QQ_AI_LIMITS.lines)).toBeLessThanOrEqual(
      MAX_OUTPUT_BUDGET,
    );
  });
});

describe("Quick Quote extraction — failure handling", () => {
  it("detects a truncated reply and retries with a larger bounded budget", async () => {
    const cut = JSON.stringify(GOOD).slice(0, 400);
    const { result, m } = run([
      { text: cut, stopReason: "max_tokens", usage: { output_tokens: 3000 } },
      ok(GOOD),
    ]);
    const r = await result;
    expect(r.ok).toBe(true);
    expect(m.calls).toHaveLength(2);
    expect(m.calls[1].maxTokens).toBeGreaterThan(m.calls[0].maxTokens);
    expect(m.calls[1].maxTokens).toBeLessThanOrEqual(MAX_OUTPUT_BUDGET);
    // Same request, not a replay of the cut-off text.
    expect(m.calls[1].messages).toEqual(m.calls[0].messages);
    expect(r.attempts[0]).toMatchObject({
      outcome: "truncated",
      stopReason: "max_tokens",
      outputTokens: 3000,
    });
  });

  it("classifies truncation even if a prefix parses, and stops at the cap", async () => {
    expect(
      classifyReply(
        { text: JSON.stringify(GOOD), stopReason: "max_tokens" },
        aiExtractionSchema,
      ).kind,
    ).toBe("truncated");
    const cut: ModelReply = { text: "{", stopReason: "max_tokens" };
    const { result, m } = run([cut, cut, cut]);
    const r = await result;
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe("truncated");
    expect(r.message).toBe(EXTRACTION_FAILURE_MESSAGE.truncated);
    expect(Math.max(...m.calls.map((c) => c.maxTokens))).toBeLessThanOrEqual(
      MAX_OUTPUT_BUDGET,
    );
  });

  it("tells empty, invalid JSON and schema errors apart", () => {
    const k = (text: string) =>
      classifyReply(
        { text, stopReason: "end_turn" },
        aiExtractionSchema,
        extractJsonObjects,
      );
    expect(k("").kind).toBe("empty");
    expect(k("   ").kind).toBe("empty");
    expect(k("Sorry, I can't").kind).toBe("invalid_json");
    expect(k('{"customer": "CBRE",').kind).toBe("invalid_json");
    expect(k(JSON.stringify(GOOD)).kind).toBe("ok");
  });

  it("reports missing and extra fields by path", () => {
    const { requirements: _r, ...missing } = GOOD;
    const m = classifyReply(ok(missing), aiExtractionSchema);
    expect(m.kind).toBe("schema");
    if (m.kind === "schema")
      expect(m.issues.map((i) => i.path)).toContain("requirements");

    const extra = { ...GOOD, lines: [{ ...GOOD.lines[0], color: "4000K" }] };
    const e = classifyReply(ok(extra), aiExtractionSchema);
    expect(e.kind).toBe("schema");
    if (e.kind === "schema") {
      expect(e.issues[0].path).toBe("lines.0");
      expect(e.issues[0].message).toMatch(/color/);
    }

    // Malformed amounts are rejected, never zero-filled.
    const bad = {
      ...GOOD,
      lines: [{ ...GOOD.lines[0], material: { amount: "$30", unit: "x" } }],
    };
    const b = classifyReply(ok(bad), aiExtractionSchema);
    expect(b.kind).toBe("schema");
  });

  it("the confirmed cause: too many questions is retried with focused feedback", async () => {
    const tooMany = {
      ...GOOD,
      questions: Array.from({ length: 15 }, (_, i) => ({
        field: "project.address",
        question: `Q${i}?`,
      })),
    };
    const { result, m } = run([ok(tooMany), ok(GOOD)]);
    const r = await result;
    expect(r.ok).toBe(true);
    expect(m.calls).toHaveLength(2);
    expect(r.attempts[0].outcome).toBe("schema");
    expect(r.attempts[0].issues?.[0].path).toBe("questions");
    // Not the identical request: the reply and a focused correction follow.
    const second = m.calls[1].messages;
    expect(second).toHaveLength(3);
    expect(second[1].role).toBe("assistant");
    expect(second[2].content).toMatch(/- questions: /);
    expect(second[2].content).toMatch(/never replace a stated amount with 0/);
  });

  it("corrects invalid JSON with feedback, then fails clearly if it persists", async () => {
    const { result, m } = run([
      { text: "not json", stopReason: "end_turn" },
      { text: "still not json", stopReason: "end_turn" },
      { text: "nope", stopReason: "end_turn" },
    ]);
    const r = await result;
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe("invalid_json");
    expect(m.calls[1].messages[2].content).toMatch(/not valid JSON/);
  });

  it("stops on account errors and reports API failures", async () => {
    const billing = Object.assign(new Error("credit balance too low"), {
      status: 400,
    });
    const a = await run([billing]).result;
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.kind).toBe("api");
      expect(a.message).toMatch(/out of credit/);
      expect(a.attempts).toHaveLength(1);
    }
    const down = new Error("fetch failed");
    const b = await run([down, down, down]).result;
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.kind).toBe("api");
  });

  it("diagnostics never contain the request or the reply text", async () => {
    const { result } = run([
      ok({ ...GOOD, extra: "secret customer text" }),
      ok(GOOD),
    ]);
    const r = await result;
    const logged = JSON.stringify(r.attempts);
    expect(logged).not.toContain("CBRE");
    expect(logged).not.toContain("secret customer text");
    expect(logged).toContain("stopReason");
  });

  it("feedback lists issues, not content", () => {
    const f = correctiveFeedback({
      kind: "schema",
      issues: [{ path: "lines.2.labor.unit", message: "Invalid option" }],
    });
    expect(f).toContain("lines.2.labor.unit: Invalid option");
  });
});

describe("Quick Quote extraction — prompt and schema stay in sync", () => {
  it("names every schema key and states the schema's limits", () => {
    const shape = aiExtractionSchema.shape;
    for (const k of Object.keys(shape))
      expect(QUICK_QUOTE_SYSTEM_PROMPT).toContain(`"${k}"`);
    const line = shape.lines.element.shape;
    for (const k of Object.keys(line))
      expect(QUICK_QUOTE_SYSTEM_PROMPT).toContain(`"${k}"`);
    expect(QUICK_QUOTE_SYSTEM_PROMPT).toContain(
      `${QQ_AI_LIMITS.questions} questions`,
    );
    expect(QUICK_QUOTE_SYSTEM_PROMPT).toContain(`${QQ_AI_LIMITS.lines} lines`);
  });
});

describe("Quick Quote extraction — corrections keep the draft", () => {
  it("updates the existing row by id and keeps manual edits", () => {
    const first = read(GOOD);
    // Manual edits in review.
    const edited: QuickQuoteIntake = {
      ...first,
      customer: { value: "CBRE Group", source: "user", edited: true },
      lines: first.lines.map((l, i) =>
        i === 2
          ? { ...l, notes: "Ceiling access by lift", quantityEdited: true }
          : l,
      ),
    };
    const ids = edited.lines.map((l) => l.id);

    // Follow-up: row 2 renamed, labor amount and unit changed.
    const correction =
      "Row 2 product is LED troffer retrofit kit, and its labor is $55 per fixture.";
    const ai: AiExtraction = {
      ...GOOD,
      customer: "CBRE",
      lines: GOOD.lines.map((l, i) => ({
        ...l,
        ref: ids[i],
        ...(i === 1
          ? {
              product: "LED troffer retrofit kit",
              labor: pf(55),
            }
          : {}),
      })),
    };
    const fresh = readExtraction({
      request: REQUEST,
      clarifications: [correction],
      context: [],
      ai,
    });
    const merged = mergeIntake(edited, fresh, correction);

    expect(merged.lines).toHaveLength(3);
    expect(merged.lines.map((l) => l.id)).toEqual(ids);
    expect(merged.lines[1].product).toBe("LED troffer retrofit kit");
    expect(merged.lines[1].labor).toMatchObject({
      amount: 55,
      unit: "per_fixture",
    });
    expect(merged.lines[1].existingFixture).toMatch(/2 × 2/);
    expect(merged.customer.value).toBe("CBRE Group");
    expect(merged.lines[2].notes).toBe("Ceiling access by lift");
    expect(merged.lines.every((l) => l.misc?.amount === 5)).toBe(true);
    expect(merged.additionalCosts ?? []).toEqual([]);
  });

  it("a separately stated recycling charge goes to recyclingCost", () => {
    const req =
      "Customer: CBRE. Project: Harold Washington Library – LED Lighting Retrofit. Location: Harold Washington Library in Chicago. Turnkey supply and installation. Material markup: 0%. Row 1: 10 troffers to LED kits. Material $30 per fixture, labor $50 per fixture, misc materials $3 per fixture, recycling $2 per fixture.";
    const intake = readExtraction({
      request: req,
      clarifications: [],
      context: [],
      ai: {
        ...GOOD,
        lines: [
          {
            ...row("troffers", 10),
            product: "LED kits",
            misc: pf(3),
            recycling: pf(2),
          },
        ],
      },
    });
    const built = buildProposalSheet(intake, { ...ctx, request: req });
    expect(built.sheet.rows[0]).toMatchObject({
      miscCost: 3,
      recyclingCost: 2,
    });
    expect(built.miscTotal).toBe(30);
    expect(built.recyclingTotal).toBe(20);
  });
});
