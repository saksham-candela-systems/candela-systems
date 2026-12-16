import { describe, expect, it } from "vitest";
import {
  collectDraftIssues,
  combineEvidence,
  type DraftIssue,
  evaluateReadiness,
  interpretAnswer,
  introMessage,
  opsForAnswer,
  pickIssueForReply,
  readinessError,
  resolveByEdit,
  sourcePreference,
  unknownCells,
} from "@/lib/draftIntake";
import {
  emptyIntake,
  emptyLine,
  type QuickQuoteIntake,
} from "@/lib/quickQuote";
import { buildProposalSheet } from "@/lib/quickQuoteProposal";
import type { UploadReading } from "@/lib/quickQuoteUpload";

const ctxBase = {
  conflicts: [],
  attachments: [],
  aiConfigured: true,
  extractionError: null,
  laborRate: 100,
};

function intake(over: Partial<QuickQuoteIntake> = {}): QuickQuoteIntake {
  return { ...emptyIntake(), ...over };
}

function completeIntake(): QuickQuoteIntake {
  const l = emptyLine();
  return intake({
    customer: { value: "ABC Warehouse", source: "user" },
    projectName: { value: "ABC Retrofit", source: "user" },
    location: { value: "12 Dock Rd, Joliet, IL", source: "user" },
    scope: { value: "turnkey", source: "user" },
    project: { address: { value: "12 Dock Rd", source: "user" } },
    lines: [
      {
        ...l,
        product: "Product A",
        quantity: 48,
        material: { amount: 120, unit: "per_fixture", source: "user" },
        labor: { amount: 45, unit: "per_fixture", source: "user" },
      },
    ],
    pricing: {
      markupPct: 20,
      markupSource: "user",
      salesTaxPct: 0,
      taxSource: "user",
    },
  });
}

const sheetCtx = {
  estimatorName: "Dana",
  estimatorEmail: "d@x.com",
  quickQuoteRef: "qq:1:x",
  request: "Make a quote",
};

function reading(over: Partial<UploadReading> = {}): UploadReading {
  return {
    documentType: null,
    notes: null,
    questions: [],
    failed: false,
    failureReason: null,
    customer: null,
    location: null,
    scope: null,
    lines: [],
    costs: [],
    unclear: [],
    ...over,
  };
}

describe("safe-to-create vs ready-to-send", () => {
  it("a complete request has no blocking issues", () => {
    const issues = collectDraftIssues({ ...ctxBase, intake: completeIntake() });
    const r = evaluateReadiness(issues);
    expect(r.ready).toBe(true);
    expect(r.priceComplete).toBe(true);
    expect(
      introMessage(
        { customer: "ABC Warehouse", fixtures: 48, lines: 1, files: 0 },
        issues,
      ).text,
    ).toBe(
      "Your draft is ready for review. I've included the details and documents you provided.",
    );
  });

  it("an incomplete request still builds a sheet, and records what is missing", () => {
    const i = completeIntake();
    i.customer = { value: null, source: "missing" };
    i.project = {};
    i.location = { value: null, source: "missing" };
    i.lines[0].material = { amount: null, unit: null, source: "missing" };
    i.pricing = { markupPct: null, markupSource: "missing", salesTaxPct: null };
    // The strict generator refuses; the draft mode does not.
    expect(() => buildProposalSheet(i, sheetCtx)).toThrow();
    const built = buildProposalSheet(i, sheetCtx, { incomplete: true });
    expect(built.sheet.rows).toHaveLength(1);
    const issues = collectDraftIssues({
      ...ctxBase,
      intake: i,
      laborRate: built.laborRate,
    });
    const ids = issues.map((x) => x.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "field:customer",
        "field:address",
        "row:qq-row-0:materialCost",
        "pricing:markup",
      ]),
    );
    const r = evaluateReadiness(issues);
    expect(r.ready).toBe(false);
    expect(r.priceComplete).toBe(false);
    expect(readinessError(r)).toMatch(/needs details/);
    // The stored 0 is marked unknown — never a confirmed zero.
    expect(built.sheet.rows[0].materialCost).toBe(0);
    expect(unknownCells(issues).has("qq-row-0:materialCost")).toBe(true);
  });

  it("an empty request creates an empty draft — no fabricated rows", () => {
    const built = buildProposalSheet(emptyIntake(), sheetCtx, {
      incomplete: true,
    });
    expect(built.sheet.rows).toHaveLength(0);
    const issues = collectDraftIssues({ ...ctxBase, intake: emptyIntake() });
    expect(issues.map((i) => i.id)).toContain("lines:none");
  });

  it("an unknown quantity keeps a per-fixture price per fixture", () => {
    const i = completeIntake();
    i.lines[0].quantity = null;
    const built = buildProposalSheet(i, sheetCtx, { incomplete: true });
    expect(built.sheet.rows[0].qty).toBe(0);
    expect(built.sheet.rows[0].materialCost).toBe(120);
    expect(built.sheet.rows[0].laborMinutes).toBeCloseTo(27, 4); // $45 at $100/hr
    const issues = collectDraftIssues({ ...ctxBase, intake: i });
    expect(issues.find((x) => x.id === "row:qq-row-0:qty")?.severity).toBe(
      "blocking",
    );
  });

  it("explicit zero is a value; unknown is not", () => {
    const i = completeIntake();
    i.lines[0].labor = { amount: 0, unit: "per_fixture", source: "user" };
    expect(
      collectDraftIssues({ ...ctxBase, intake: i }).some(
        (x) => x.id === "row:qq-row-0:labor",
      ),
    ).toBe(false);
    i.lines[0].labor = { amount: null, unit: null, source: "missing" };
    expect(
      collectDraftIssues({ ...ctxBase, intake: i }).some(
        (x) => x.id === "row:qq-row-0:labor",
      ),
    ).toBe(true);
  });

  it("existing calculation semantics are unchanged in draft mode for complete input", () => {
    const i = completeIntake();
    i.additionalCosts = [
      {
        id: "c1",
        description: "Lift rental",
        amount: 650,
        basis: "lump_sum",
        appliesTo: null,
        source: "user",
      },
    ];
    i.lines.push({
      ...emptyLine(),
      product: "Product B",
      quantity: 10,
      material: { amount: 900, unit: "total", source: "user" },
      labor: { amount: 80, unit: "per_hour", source: "user" },
      laborHours: { value: 0.5, basis: "per_fixture", unit: "hours" },
    });
    const strict = buildProposalSheet(i, sheetCtx);
    const draft = buildProposalSheet(i, sheetCtx, { incomplete: true });
    expect(draft.sheet).toEqual(strict.sheet);
    expect(draft.materialCostTotal).toBe(48 * 120 + 900);
    expect(draft.laborTotal).toBe(48 * 45 + 80 * 0.5 * 10);
    expect(
      draft.sheet.additionalItems.find((x) => x.label === "Lift rental")
        ?.amount,
    ).toBe(650);
  });
});

describe("combining prompt and document evidence", () => {
  const promptIntake = () => {
    const i = intake();
    i.lines = [
      {
        ...emptyLine(),
        product: "Product A",
        quantity: 48,
        quantitySource: "user",
        labor: { amount: 45, unit: "per_fixture", source: "user" },
      },
    ];
    return i;
  };
  const photo = {
    attachmentId: "att-photo",
    filename: "counts.jpg",
    reading: reading({
      customer: "ABC Warehouse",
      lines: [
        {
          key: "l0",
          existingFixture: null,
          product: "Product A",
          quantity: 40,
          materialPerFixture: null,
          laborPerFixture: null,
          laborMinutesPerFixture: null,
          recyclingPerFixture: null,
        },
      ],
    }),
  };
  const sheet = {
    attachmentId: "att-xlsx",
    filename: "supplier.xlsx",
    reading: reading({
      lines: [
        {
          key: "l0",
          existingFixture: null,
          product: "Product A",
          quantity: null,
          materialPerFixture: 120,
          laborPerFixture: null,
          laborMinutesPerFixture: null,
          recyclingPerFixture: null,
        },
      ],
    }),
  };

  it("fills unknowns from documents and keeps contradictions as conflicts", () => {
    const { intake: out, conflicts } = combineEvidence(
      promptIntake(),
      [photo, sheet],
      "Make a quote",
    );
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0].quantity).toBe(48); // the prompt's value stays until chosen
    expect(out.lines[0].material.amount).toBe(120);
    expect(out.lines[0].material.upload?.filename).toBe("supplier.xlsx");
    expect(out.customer.value).toBe("ABC Warehouse");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].field).toBe("quantity");
    const issues = collectDraftIssues({ ...ctxBase, intake: out, conflicts });
    const c = issues.find((i) => i.kind === "conflict");
    expect(c?.choices?.map((x) => x.value)).toEqual([48, 40]);
    expect(c?.question).toMatch(/counts\.jpg/);
    expect(c?.target).toEqual({ type: "row", rowId: "qq-row-0", field: "qty" });
    // Draft creation is not blocked by the conflict; sending is.
    expect(evaluateReadiness(issues).ready).toBe(false);
  });

  it("an explicit instruction about which source to use wins", () => {
    expect(
      sourcePreference(
        "Use the attached supplier prices and handwritten counts",
      ),
    ).toEqual({
      prices: "document",
      quantities: "document",
    });
    const { intake: out, conflicts } = combineEvidence(
      promptIntake(),
      [photo],
      "Use the handwritten counts",
    );
    expect(out.lines[0].quantity).toBe(40);
    expect(conflicts).toHaveLength(0);
  });

  it("a failed reading contributes nothing and nothing is invented", () => {
    const { intake: out } = combineEvidence(
      promptIntake(),
      [
        {
          attachmentId: "x",
          filename: "bad.pdf",
          reading: reading({ failed: true, customer: "Sample Customer Inc." }),
        },
      ],
      "",
    );
    expect(out.customer.value).toBeNull();
    expect(out.lines[0].material.amount).toBeNull();
  });

  it("the same charge in two documents is not counted twice", () => {
    const cost = reading({
      costs: [
        {
          key: "e0",
          description: "Lift rental",
          amount: 650,
          basis: "lump_sum",
        },
      ],
    });
    const { intake: out } = combineEvidence(
      intake(),
      [
        { attachmentId: "a", filename: "a.pdf", reading: cost },
        { attachmentId: "b", filename: "b.pdf", reading: cost },
      ],
      "",
    );
    const lifts = [
      ...(out.additionalCosts ?? []).filter((c) => /lift/i.test(c.description)),
      ...(out.budgets?.equipment?.amount === 650 ? [1] : []),
    ];
    expect(lifts).toHaveLength(1);
  });

  it("failed and partial files become issues with provenance", () => {
    const issues = collectDraftIssues({
      ...ctxBase,
      intake: completeIntake(),
      attachments: [
        {
          id: "a",
          filename: "locked.pdf",
          status: "failed",
          error: "password-protected",
        },
        {
          id: "b",
          filename: "big.csv",
          status: "partial",
          omitted: ["the last 20% of the content"],
        },
        {
          id: "c",
          filename: "mail.msg",
          status: "read",
          unreadEmailAttachments: ["plan.pdf"],
        },
      ],
    });
    expect(issues.find((i) => i.id === "attachment:a")?.severity).toBe(
      "blocking",
    );
    expect(issues.find((i) => i.id === "attachment:b:partial")?.severity).toBe(
      "advisory",
    );
    expect(
      issues.find((i) => i.id.startsWith("attachment:c:email"))?.message,
    ).toMatch(/plan\.pdf/);
  });
});

describe("answers to Lumen's own questions", () => {
  const issues = (): DraftIssue[] => {
    const i = completeIntake();
    i.project = {};
    i.location = { value: null, source: "missing" };
    i.lines[0].labor = { amount: 45, unit: "unknown", source: "user" };
    return collectDraftIssues({ ...ctxBase, intake: i });
  };

  it("maps a clear answer to one asked question", () => {
    const list = issues();
    const labor = list.find((x) => x.id === "row:qq-row-0:labor") as DraftIssue;
    expect(labor.question).toBe(
      "Is $45.00 labor for Product A per fixture or the total for the line?",
    );
    const pick = pickIssueForReply(list, [labor.id], "per fixture");
    expect(pick?.value).toBe(45);
    const total = pickIssueForReply(list, [labor.id], "that's the total");
    expect(total?.value).toBeCloseTo(45 / 48, 2);
    const address = pickIssueForReply(
      list,
      ["field:address"],
      "123 Main St, Joliet IL",
    );
    expect(address?.value).toBe("123 Main St, Joliet IL");
  });

  it("questions, uncertainty and ambiguity fall through to normal Lumen", () => {
    const list = issues();
    expect(
      pickIssueForReply(list, ["field:address"], "What address do you have?"),
    ).toBeNull();
    expect(
      pickIssueForReply(list, ["field:address"], "not sure yet"),
    ).toBeNull();
    expect(pickIssueForReply(list, [], "123 Main St")).toBeNull();
    const money = (id: string): DraftIssue => ({
      id,
      kind: "missing",
      severity: "blocking",
      affectsPrice: true,
      label: id,
      message: id,
      question: id,
      target: { type: "row", rowId: "qq-row-0", field: "materialCost" },
      answer: "money",
      status: "open",
    });
    expect(
      pickIssueForReply([money("a"), money("b")], ["a", "b"], "$45"),
    ).toBeNull();
    expect(interpretAnswer(money("a"), "$45 per hour").ok).toBe(false);
  });

  it("produces validated sheet operations", () => {
    const sheet = {
      rows: [{ id: "qq-row-0" }],
      internalLaborRate: 90,
    } as never;
    const labor: DraftIssue = {
      id: "x",
      kind: "missing",
      severity: "blocking",
      affectsPrice: true,
      label: "",
      message: "",
      question: "",
      target: { type: "row", rowId: "qq-row-0", field: "laborPerFixture" },
      answer: "money",
      status: "open",
    };
    expect(opsForAnswer(labor, 45, sheet)).toEqual([
      {
        type: "set_row_field",
        rowId: "qq-row-0",
        field: "laborMinutes",
        value: 30,
      },
    ]);
    expect(() =>
      opsForAnswer(
        { ...labor, target: { type: "row", rowId: "gone", field: "qty" } },
        4,
        sheet,
      ),
    ).toThrow();
    expect(
      opsForAnswer({ ...labor, target: { type: "markup" } }, 25, sheet),
    ).toEqual([
      {
        type: "set_row_field",
        rowId: "qq-row-0",
        field: "markupPct",
        value: 25,
      },
    ]);
  });

  it("manual edits resolve the issues they answer, so Lumen won't ask again", () => {
    const list = collectDraftIssues({
      ...ctxBase,
      intake: {
        ...completeIntake(),
        lines: [{ ...completeIntake().lines[0], quantity: null }],
      },
    });
    const before = {
      rows: [{ id: "qq-row-0", qty: 0 }],
      customer: "ABC Warehouse",
    };
    const after = {
      rows: [{ id: "qq-row-0", qty: 52 }],
      customer: "ABC Warehouse",
    };
    const next = resolveByEdit(list, before as never, after as never);
    expect(next.find((i) => i.id === "row:qq-row-0:qty")?.status).toBe(
      "resolved",
    );
    expect(pickIssueForReply(next, ["row:qq-row-0:qty"], "52")).toBeNull();
    expect(unknownCells(next).size).toBe(0);
  });

  it("the introduction names facts and the highest-priority gaps", () => {
    const i = completeIntake();
    i.project = {};
    i.location = { value: null, source: "missing" };
    const list = collectDraftIssues({ ...ctxBase, intake: i });
    const intro = introMessage(
      { customer: "ABC Warehouse", fixtures: 48, lines: 1, files: 0 },
      list,
    );
    expect(intro.text).toBe(
      "I've created your draft with 48 fixtures for ABC Warehouse. I still need the project address.",
    );
    expect(intro.asked).toEqual(["field:address"]);
  });
});

describe("form-draft wording and explicit cell answers", () => {
  it("the form introduction says the form was filled and names the gaps", async () => {
    const { resolveTouchedCells, unknownSheetCells } = await import(
      "@/lib/draftIntake"
    );
    const i = completeIntake();
    i.project = {};
    i.location = { value: null, source: "missing" };
    i.lines[0].labor = { amount: null, unit: null, source: "missing" };
    const list = collectDraftIssues({ ...ctxBase, intake: i });
    const intro = introMessage(
      { customer: "ABC Warehouse", fixtures: 48, lines: 1, files: 2 },
      list,
      "form",
    );
    expect(intro.text).toMatch(
      /^I've filled in the form with the details you provided\. Included: 48 fixtures across 1 line, the customer \(ABC Warehouse\) and 2 attached documents\. I still need /,
    );
    expect(intro.text).toMatch(/installation labor for Product A/);
    expect(unknownSheetCells(list).has("qq-row-0:laborMinutes")).toBe(true);
    // Typing (even 0) into the "Not provided" labor cell answers it.
    const next = resolveTouchedCells(list, ["qq-row-0:laborMinutes"]);
    expect(next.find((x) => x.id === "row:qq-row-0:labor")?.status).toBe(
      "resolved",
    );
    expect(resolveTouchedCells(list, [])).toBe(list);
  });
});
