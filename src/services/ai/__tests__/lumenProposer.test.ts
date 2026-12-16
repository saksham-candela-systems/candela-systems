/**
 * lumenProposer — unit tests for the pure JSON-recovery / op-validation
 * helpers that classify Claude's raw response into an "answer" or a
 * "proposal". These functions never touch the network or the DB.
 *
 * Regression coverage for the reported bug: chat editing showed raw JSON
 * instead of applying the edit, because a bare op object (e.g.
 * {"type":"remove_line",...}) wasn't recognized as an edit proposal.
 */

import { describe, it, expect } from "vitest";
import {
  extractJsonObjects,
  collapseIfDuplicated,
  findBestMatchingItem,
  resolveLineItemId,
  autoSummary,
  answerFromUnparsedReply,
  salvageAnswerText,
  validateAndRepairOps,
  resolveSummaryOptionKey,
  type FixtureLineRef,
} from "../lumenProposer";
import {
  DEFAULT_SUMMARY_OPTIONS,
  type ProposalPresentation,
} from "@/lib/summaryOptions";

const FIXTURES: FixtureLineRef[] = [
  {
    id: 24,
    description: "FLUORESCENT COVE LIGHT",
    ledRetrofit: "RP-T5HO-4FT-1L-8XX-10V-C-G2",
  },
  { id: 25, description: "2x4 T8 TROFFER", ledRetrofit: "2x4 LED TROFFER 40W" },
  {
    id: 26,
    description: "HID HIGH BAY 400W",
    ledRetrofit: "LED HIGH BAY 150W",
  },
];

describe("extractJsonObjects", () => {
  it("extracts a single clean object", () => {
    const out = extractJsonObjects('{"type":"answer","text":"hi"}');
    expect(out).toEqual(['{"type":"answer","text":"hi"}']);
  });

  it("extracts an object wrapped in stray prose", () => {
    const out = extractJsonObjects(
      'Sure thing! {"type":"answer","text":"hi"} Let me know if you need more.',
    );
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0])).toEqual({ type: "answer", text: "hi" });
  });

  it("extracts nested objects (proposal envelope with ops array) as ONE candidate", () => {
    const raw =
      '{"type":"proposal","summary":"x","ops":[{"type":"remove_line","lineItemId":24,"lineDescription":"Cove"}]}';
    const out = extractJsonObjects(raw);
    expect(out).toHaveLength(1);
    const parsed = JSON.parse(out[0]);
    expect(parsed.type).toBe("proposal");
    expect(parsed.ops).toHaveLength(1);
  });

  it("extracts TWO separate bare op objects emitted back-to-back (the reported bug)", () => {
    const raw =
      '{"type":"remove_line","lineItemId":24,"lineDescription":"COVE LIGHT"}\n\n' +
      '{"type":"remove_line","lineItemId":24,"lineDescription":"COVE LIGHT"}';
    const out = extractJsonObjects(raw);
    // Two balanced objects recovered, never concatenated into invalid JSON
    expect(out).toHaveLength(2);
    for (const c of out) expect(() => JSON.parse(c)).not.toThrow();
  });

  it("does not get confused by braces inside string values", () => {
    const raw = '{"type":"answer","text":"use format { like this }"}';
    const out = extractJsonObjects(raw);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]).text).toBe("use format { like this }");
  });

  it("returns an empty array for pure prose with no JSON", () => {
    expect(
      extractJsonObjects("Just a plain sentence, no braces here."),
    ).toEqual([]);
  });
});

describe("collapseIfDuplicated", () => {
  it("collapses a whole response that was emitted twice", () => {
    const half = "Here are the details of the change you requested.";
    expect(collapseIfDuplicated(half + half)).toBe(half);
  });

  it("leaves normal, non-duplicated text untouched", () => {
    const text = "This is a perfectly normal single response.";
    expect(collapseIfDuplicated(text)).toBe(text);
  });

  it("leaves short strings untouched (avoids false positives)", () => {
    expect(collapseIfDuplicated("ok")).toBe("ok");
  });
});

describe("findBestMatchingItem / resolveLineItemId (fuzzy description fallback)", () => {
  it("matches a close-but-not-exact description to the right line item", () => {
    const best = findBestMatchingItem("Fluor Cove light", FIXTURES);
    expect(best?.id).toBe(24);
  });

  it("resolveLineItemId trusts a real id from the model without needing fuzzy match", () => {
    const warnings: string[] = [];
    const id = resolveLineItemId(25, "anything", FIXTURES, warnings);
    expect(id).toBe(25);
    expect(warnings).toHaveLength(0);
  });

  it("resolveLineItemId recovers a hallucinated/stale id via description fuzzy match", () => {
    const warnings: string[] = [];
    // id 999 does not exist on this quote — description should recover it
    const id = resolveLineItemId(999, "Fluor Cove light", FIXTURES, warnings);
    expect(id).toBe(24);
  });

  it("resolveLineItemId gives up (with a warning) when nothing matches", () => {
    const warnings: string[] = [];
    const id = resolveLineItemId(
      999,
      "completely unrelated widget",
      FIXTURES,
      warnings,
    );
    expect(id).toBeNull();
    expect(warnings.length).toBeGreaterThan(0);
  });
});

describe("validateAndRepairOps — corner cases", () => {
  it("accepts a valid remove_line op", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "remove_line",
          lineItemId: 24,
          lineDescription: "FLUORESCENT COVE LIGHT",
        },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: "remove_line", lineItemId: 24 });
    expect(warnings).toHaveLength(0);
  });

  it("repairs a remove_line op with a hallucinated id via fuzzy description match", () => {
    const { ops } = validateAndRepairOps(
      [
        {
          type: "remove_line",
          lineItemId: 12345,
          lineDescription: "Fluor Cove light",
        },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: "remove_line", lineItemId: 24 });
  });

  it("drops an op whose id and description both fail to match anything", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "remove_line",
          lineItemId: 999,
          lineDescription: "nonexistent widget",
        },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("deduplicates identical ops (e.g. the model repeated the same op twice)", () => {
    const { ops } = validateAndRepairOps(
      [
        { type: "remove_line", lineItemId: 24, lineDescription: "COVE LIGHT" },
        { type: "remove_line", lineItemId: 24, lineDescription: "COVE LIGHT" },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(1);
  });

  it("handles multiple distinct ops in one instruction (e.g. remove two different rows)", () => {
    const { ops } = validateAndRepairOps(
      [
        { type: "remove_line", lineItemId: 24, lineDescription: "COVE LIGHT" },
        { type: "remove_line", lineItemId: 25, lineDescription: "TROFFER" },
      ],
      FIXTURES,
      false,
    );
    expect(
      ops
        .filter((o) => o.type === "remove_line")
        .map((o) => o.lineItemId)
        .sort(),
    ).toEqual([24, 25]);
  });

  it("coerces stringified numbers on update_line_field (model sometimes quotes numbers)", () => {
    const { ops } = validateAndRepairOps(
      [
        {
          type: "update_line_field",
          lineItemId: 25,
          lineDescription: "2x4 T8 TROFFER",
          field: "qty",
          oldValue: "10",
          newValue: "12",
        },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ oldValue: 10, newValue: 12 });
  });

  it("rejects an update_line_field with an unrecognized field", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "update_line_field",
          lineItemId: 25,
          lineDescription: "x",
          field: "notAField",
          oldValue: 1,
          newValue: 2,
        },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("blocks materialCostPer edits on labor-only quotes", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "update_line_field",
          lineItemId: 25,
          lineDescription: "x",
          field: "materialCostPer",
          oldValue: 0,
          newValue: 50,
        },
      ],
      FIXTURES,
      true, // isLaborOnly
    );
    expect(ops).toHaveLength(0);
    expect(warnings.some((w) => w.includes("labor-only"))).toBe(true);
  });

  it("accepts add_line with defaults filled in for missing optional fields", () => {
    const { ops } = validateAndRepairOps(
      [
        {
          type: "add_line",
          description: "Scissor lift rental",
          kind: "equipment",
        },
      ],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      type: "add_line",
      kind: "equipment",
      qty: 1,
    });
    expect((ops[0] as { tempId: string }).tempId).toMatch(/^new-/);
  });

  it("drops add_line with no description", () => {
    const { ops, warnings } = validateAndRepairOps(
      [{ type: "add_line", kind: "fixture" }],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("ignores unrecognized op types entirely", () => {
    const { ops } = validateAndRepairOps(
      [{ type: "delete_everything" }],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(0);
  });

  it("skips non-object entries without throwing", () => {
    const { ops } = validateAndRepairOps(
      [null, 42, "oops", undefined],
      FIXTURES,
      false,
    );
    expect(ops).toHaveLength(0);
  });
});

describe("autoSummary", () => {
  it("describes a single remove", () => {
    expect(
      autoSummary([
        { type: "remove_line", lineItemId: 24, lineDescription: "Cove light" },
      ]),
    ).toContain("remove 1 line item");
  });

  it("describes a mix of ops", () => {
    const summary = autoSummary([
      { type: "remove_line", lineItemId: 24, lineDescription: "a" },
      {
        type: "update_line_field",
        lineItemId: 25,
        lineDescription: "b",
        field: "qty",
        oldValue: 1,
        newValue: 2,
      },
    ]);
    expect(summary).toContain("remove 1 line item");
    expect(summary).toContain("update 1 field");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Proposal-summary ops — changing what the CUSTOMER sees, not what the job costs
// ─────────────────────────────────────────────────────────────────────────────

const PRESENTATION: ProposalPresentation = {
  options: { ...DEFAULT_SUMMARY_OPTIONS },
  labels: {},
  customRows: [
    {
      id: "row-1",
      label: "Permit fee",
      value: "$450",
      position: "before_total",
    },
  ],
};

describe("resolveSummaryOptionKey", () => {
  it("takes the exact key", () => {
    expect(resolveSummaryOptionKey("showLoadReduction")).toBe(
      "showLoadReduction",
    );
  });

  it("understands how people actually name a row", () => {
    expect(resolveSummaryOptionKey("load reduction")).toBe("showLoadReduction");
    expect(resolveSummaryOptionKey("Energy savings")).toBe("showLoadReduction");
    expect(resolveSummaryOptionKey("deposit")).toBe("showDeposit");
    expect(resolveSummaryOptionKey("Equipment & Recycling")).toBe(
      "showEquipmentRecycling",
    );
    expect(resolveSummaryOptionKey("down payment")).toBe("showDeposit");
  });

  it("refuses a row that can't be hidden, and anything unknown", () => {
    // The final total and the customer name always print.
    expect(resolveSummaryOptionKey("net")).toBeNull();
    expect(resolveSummaryOptionKey("customer")).toBeNull();
    expect(resolveSummaryOptionKey("sales tax")).toBeNull();
    expect(resolveSummaryOptionKey(undefined)).toBeNull();
  });
});

describe("validateAndRepairOps — proposal summary", () => {
  it("hides a row, recording what it changed from", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "set_summary_option",
          key: "showLoadReduction",
          visible: false,
        },
      ],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(warnings).toEqual([]);
    expect(ops).toEqual([
      {
        type: "set_summary_option",
        key: "showLoadReduction",
        rowLabel: "Load reduction",
        visible: false,
        oldVisible: true,
      },
    ]);
  });

  it("accepts a row named the way a person would say it", () => {
    const { ops } = validateAndRepairOps(
      [{ type: "set_summary_option", key: "the deposit", visible: false }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops[0]).toMatchObject({
      type: "set_summary_option",
      key: "showDeposit",
    });
  });

  it("explains a row it doesn't have instead of dropping the request", () => {
    const { ops, warnings } = validateAndRepairOps(
      [{ type: "set_summary_option", key: "sales tax", visible: false }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops).toEqual([]);
    expect(warnings[0]).toContain("sales tax");
  });

  it("renames a row and rejects a rename with no new wording", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "set_summary_label",
          key: "showDeposit",
          label: "Down payment",
        },
        { type: "set_summary_label", key: "showLabor", label: "   " },
      ],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops).toEqual([
      {
        type: "set_summary_label",
        key: "showDeposit",
        label: "Down payment",
        oldLabel: "Deposit",
      },
    ]);
    expect(warnings.join(" ")).toContain("no new wording");
  });

  it("adds a one-off row, coercing a numeric value to text", () => {
    const { ops } = validateAndRepairOps(
      [{ type: "add_summary_row", label: "Permit", value: 450 }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops[0]).toMatchObject({
      type: "add_summary_row",
      label: "Permit",
      value: "450",
      position: "before_total",
    });
  });

  it("removes an existing extra row by name, and says so when there isn't one", () => {
    const { ops } = validateAndRepairOps(
      [{ type: "remove_summary_row", label: "permit fee" }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops).toEqual([
      { type: "remove_summary_row", rowId: "row-1", label: "Permit fee" },
    ]);

    const missing = validateAndRepairOps(
      [{ type: "remove_summary_row", label: "Crane hire" }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(missing.ops).toEqual([]);
    expect(missing.warnings[0]).toContain("Crane hire");
  });

  it("doesn't repeat the same row twice in one batch", () => {
    const { ops } = validateAndRepairOps(
      [
        { type: "set_summary_option", key: "showDeposit", visible: false },
        { type: "set_summary_option", key: "deposit", visible: false },
      ],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops).toHaveLength(1);
  });

  it("stages proposal changes alongside price changes in one batch", () => {
    const { ops } = validateAndRepairOps(
      [
        {
          type: "remove_line",
          lineItemId: 24,
          lineDescription: "FLUORESCENT COVE LIGHT",
        },
        { type: "set_summary_option", key: "showDeposit", visible: false },
      ],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops.map((o) => o.type)).toEqual([
      "remove_line",
      "set_summary_option",
    ]);
  });
});

describe("validateAndRepairOps — unsupported requests", () => {
  it("says what it can't do instead of dropping it in silence", () => {
    const { ops, warnings } = validateAndRepairOps(
      [{ type: "set_tax_rate", rate: 0.1 }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("set tax rate");
  });
});

/**
 * The form's chat validates against the sheet it was handed, not the quote —
 * and it must refuse the things the quote's chat owns. These cover the
 * proposer's half of that: same helper, same fixtures, one extra argument.
 */
describe("validateAndRepairOps — the sheet surface", () => {
  const onSheet = (raw: unknown[]) =>
    validateAndRepairOps(
      raw,
      FIXTURES,
      false,
      PRESENTATION,
      undefined,
      "sheet",
    );

  it("refuses a proposal op and says which chat owns it", () => {
    // Scenario 5 from the call: "hide the deposit row", typed into the form.
    const { ops, warnings } = onSheet([
      {
        type: "set_summary_option",
        key: "showDeposit",
        visible: false,
      },
    ]);
    expect(ops).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("can't do");
    expect(warnings[0]).toMatch(/quote/i);
  });

  it("refuses renaming and adding proposal rows too", () => {
    for (const raw of [
      { type: "set_summary_label", key: "showDeposit", label: "Down payment" },
      { type: "add_summary_row", label: "Permit fee", value: "$450.00" },
      { type: "remove_summary_row", rowId: "custom-1" },
    ]) {
      const { ops, warnings } = onSheet([raw]);
      expect(ops, String(raw.type)).toEqual([]);
      expect(warnings[0], String(raw.type)).toContain("can't do");
    }
  });

  it("accepts the pricing edit the form exists for", () => {
    // Scenario 1: the forgotten line. Added against the SUPPLIED sheet, so
    // this works on a project nobody has saved.
    const { ops, warnings } = onSheet([
      {
        type: "add_line",
        kind: "fixture",
        description: "LED Exit Sign Retrofit",
        qty: 12,
        laborCostPer: 0,
        materialCostPer: 35,
      },
    ]);
    expect(warnings).toEqual([]);
    expect(ops).toHaveLength(1);
    expect(ops[0].type).toBe("add_line");
  });

  it("accepts a bulk wattage change from the form", () => {
    // Scenario 2, and the reason bulk matters here: every affected row has
    // to be previewed, so it expands into one op per line.
    const { ops, warnings } = onSheet([
      {
        type: "bulk_update_lines",
        match: "troffer",
        field: "wattsBefore",
        newValue: 64,
      },
    ]);
    expect(warnings).toEqual([]);
    expect(ops.length).toBeGreaterThan(0);
    for (const op of ops) expect(op.type).toBe("set_line_field");
  });

  it("does not narrow anything when no surface is given", () => {
    // Every caller that predates the two surfaces omits the argument.
    const { ops } = validateAndRepairOps(
      [{ type: "set_summary_option", key: "showDeposit", visible: false }],
      FIXTURES,
      false,
      PRESENTATION,
    );
    expect(ops).toHaveLength(1);
  });
});

describe("autoSummary — proposal ops", () => {
  it("describes proposal changes in the sentence shown to the user", () => {
    const summary = autoSummary([
      {
        type: "set_summary_option",
        key: "showLoadReduction",
        rowLabel: "Load reduction",
        visible: false,
        oldVisible: true,
      },
      {
        type: "set_summary_label",
        key: "showDeposit",
        label: "Down payment",
        oldLabel: "Deposit",
      },
    ]);
    expect(summary).toContain("hide 1 row on the proposal");
    expect(summary).toContain("rename 1 row");
  });
});

describe("salvageAnswerText — replies whose JSON envelope never closed", () => {
  it("returns ordinary prose untouched", () => {
    expect(salvageAnswerText("The 2x4 troffers are priced at $200 each.")).toBe(
      "The 2x4 troffers are priced at $200 each.",
    );
  });

  it("rescues the answer from a truncated envelope", () => {
    // The exact shape seen on screen: cut off mid-sentence, no closing brace.
    const raw = '{"type":"answer","text":"There are 3 fixture rows on this';
    expect(salvageAnswerText(raw)).toBe("There are 3 fixture rows on this");
  });

  it("unwraps a complete envelope too", () => {
    const raw = '{"type":"answer","text":"All set."}';
    expect(salvageAnswerText(raw)).toBe("All set.");
  });

  it("honours escaped quotes and newlines inside the value", () => {
    const raw =
      '{"type":"answer","text":"Row \\"A\\" changed.\\nRow B unchanged.';
    expect(salvageAnswerText(raw)).toBe('Row "A" changed.\nRow B unchanged.');
  });

  it("falls back to summary when there is no text field", () => {
    const raw = '{"type":"proposal","summary":"Relabel row 1","ops":[{"type"';
    expect(salvageAnswerText(raw)).toBe("Relabel row 1");
  });

  it("returns null when an envelope carries nothing readable", () => {
    expect(
      salvageAnswerText('{"type":"proposal","ops":[{"type":"remo'),
    ).toBeNull();
    expect(salvageAnswerText('{"type":"answer","text":"')).toBeNull();
    expect(salvageAnswerText("   ")).toBeNull();
  });
});

describe("answerFromUnparsedReply — never shows raw JSON", () => {
  const looksLikeJson = (s: string) =>
    s.trimStart().startsWith("{") || /"type"\s*:/.test(s);

  it("shows the rescued prose, flagged as cut off", () => {
    const raw = '{"type":"answer","text":"There are 3 fixture rows on this';
    const out = answerFromUnparsedReply(raw, true);
    expect(out).toContain("There are 3 fixture rows on this");
    expect(out).toContain("cut off");
    expect(looksLikeJson(out)).toBe(false);
  });

  it("does not flag a complete reply as cut off", () => {
    const out = answerFromUnparsedReply(
      '{"type":"answer","text":"All set."}',
      false,
    );
    expect(out).toBe("All set.");
    expect(out).not.toContain("cut off");
  });

  it("explains itself when nothing readable survived", () => {
    const out = answerFromUnparsedReply('{"type":"proposal","ops":[{"ty', true);
    expect(out).toContain("cut off");
    expect(looksLikeJson(out)).toBe(false);
  });

  it("leaves plain prose answers alone", () => {
    const out = answerFromUnparsedReply("Nothing is priced yet.", false);
    expect(out).toBe("Nothing is priced yet.");
  });
});
