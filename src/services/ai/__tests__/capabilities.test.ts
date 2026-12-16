/**
 * The capability registry: what the model may do, and what it may not.
 *
 * Two jobs here. The first is the REJECTION cases — every new capability's
 * malformed and out-of-whitelist input must be dropped with a warning rather
 * than reaching a quote. The second is the anti-drift guard: the capability
 * list in the system prompt is generated from this registry, and a test proves
 * the two cannot diverge. That is the specific failure being fixed — we told
 * Todd the assistant couldn't remove a line from chat when it had been able to
 * all along, because the list in our heads was not the list in the code.
 */
import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  capabilitiesForSurface,
  capabilityForOp,
  capabilityIds,
  capabilityPromptDoc,
  getCapability,
  summarizeOp,
} from "@/services/ai/capabilities";
import { CAPABILITY_SURFACES } from "@/services/ai/capabilities/types";
import {
  hasLegacyCapabilitySections,
  stripLegacyCapabilitySections,
} from "@/services/ai/capabilities/promptSections";
import { LOOKUP_IDS } from "@/services/ai/capabilities/lookupTypes";
import { validateAndRepairOps } from "@/services/ai/lumenProposer";
import { describePendingOp, type PendingOp } from "@/lib/pendingOps";

const FIXTURES = [
  {
    id: 24,
    description: "2x4 3-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 40W",
    kind: "fixture",
    qty: 212,
    wattsBefore: 96,
    wattsAfter: 40,
  },
  {
    id: 25,
    description: "2x4 4-Lamp Fluorescent Troffer",
    ledRetrofit: "LED Retrofit Kit, 50W",
    kind: "fixture",
    qty: 40,
    wattsBefore: 128,
    wattsAfter: 50,
  },
  {
    id: 26,
    description: "Scissor Lift Rental",
    ledRetrofit: null,
    kind: "equipment",
    qty: 1,
  },
];

const CURRENT = {
  incentivePerWatt: 0.8,
  incentivesEnabled: false,
  incentiveAmount: null,
  incentiveProgramName: null,
  marginTargetPct: 20,
  internalLaborRate: 68,
};

const run = (raw: unknown[]) =>
  validateAndRepairOps(raw, FIXTURES, false, undefined, CURRENT);

// ─────────────────────────────────────────────────────────────────────────────
// The registry itself
// ─────────────────────────────────────────────────────────────────────────────

describe("the registry is the one list", () => {
  it("has a unique id, a target and a prompt doc for every capability", () => {
    const ids = capabilityIds();
    expect(new Set(ids).size).toBe(ids.length);
    for (const capability of CAPABILITIES) {
      expect(capability.id, "id").toBeTruthy();
      expect(capability.promptDoc.trim().length, capability.id).toBeGreaterThan(
        20,
      );
      expect(capability.stages.length, capability.id).toBeGreaterThan(0);
    }
  });

  it("still includes the capability we told the customer we didn't have", () => {
    expect(capabilityIds()).toContain("remove_line");
  });

  it("names every capability in the generated prompt list", () => {
    const doc = capabilityPromptDoc();
    for (const id of capabilityIds()) {
      expect(doc, `${id} must appear in the prompt`).toContain(id);
    }
    // And the count it announces matches the registry.
    expect(doc).toContain(`(${CAPABILITIES.length} capabilities)`);
  });

  it("mentions no op id that isn't in the registry", () => {
    const doc = capabilityPromptDoc();
    // Every `"type":"..."` in the generated doc must be a real capability.
    const mentioned = [...doc.matchAll(/"type":"([a-z_]+)"/g)].map((m) => m[1]);
    expect(mentioned.length).toBeGreaterThan(5);
    for (const id of mentioned) {
      expect(
        capabilityIds(),
        `${id} is documented but not implemented`,
      ).toContain(id);
    }
  });

  it("keeps the write and read registries disjoint", () => {
    // An id that both reads and writes would be exactly the confusion the
    // two separate registries exist to prevent.
    for (const id of capabilityIds()) {
      expect(LOOKUP_IDS as readonly string[], id).not.toContain(id);
    }
    expect(LOOKUP_IDS.length).toBeGreaterThan(0);
  });

  it("says that the workspace-wide setting is workspace-wide", () => {
    const doc = capabilityPromptDoc();
    expect(doc).toMatch(/EVERY quote/i);
    expect(
      summarizeOp({ type: "set_incentive_rate", oldRate: 0.8, newRate: 0.9 }),
    ).toMatch(/workspace-wide/i);
  });

  it("routes every staged op type to a capability that can apply it", () => {
    const samples: PendingOp[] = [
      {
        type: "update_line_field",
        lineItemId: 24,
        lineDescription: "x",
        field: "qty",
        oldValue: 1,
        newValue: 2,
      },
      {
        type: "set_line_field",
        lineItemId: 24,
        lineDescription: "x",
        field: "wattsAfter",
        oldValue: 96,
        newValue: 40,
      },
      {
        type: "add_line",
        tempId: "new-1",
        kind: "fixture",
        description: "x",
        ledRetrofit: null,
        qty: 1,
        laborCostPer: null,
        laborMinutesPerFixture: null,
        materialCostPer: null,
        recyclingCostPer: null,
        unitPrice: null,
        wattsBefore: null,
        wattsAfter: null,
      },
      { type: "remove_line", lineItemId: 24, lineDescription: "x" },
      {
        type: "set_project_field",
        field: "incentivesEnabled",
        label: "incentives",
        oldValue: false,
        newValue: true,
      },
      { type: "set_incentive_rate", oldRate: null, newRate: 0.8 },
    ];
    for (const op of samples) {
      expect(capabilityForOp(op), op.type).toBeDefined();
      // And the banner can describe it without a switch of its own.
      expect(describePendingOp(op).length, op.type).toBeGreaterThan(5);
    }
  });

  it("rejects an id it doesn't have, and says so", () => {
    expect(getCapability("delete_the_customer")).toBeUndefined();
    const { ops, warnings } = run([{ type: "delete_the_customer" }]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("can't do");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Two surfaces, one registry
//
// The form's chat and the quote's chat are the same engine pointed at
// different jobs, and the registry is what tells them apart. These are the
// tests that stop that distinction eroding: the prompt each surface is given
// must list exactly what that surface can do, and asking for something the
// other surface owns must be refused in the same way an invented capability
// is — with a warning and no op, never by staging it quietly.
// ─────────────────────────────────────────────────────────────────────────────

describe("surfaces", () => {
  const onSheet = (raw: unknown[]) =>
    validateAndRepairOps(raw, FIXTURES, false, undefined, CURRENT, "sheet");

  it("gives every capability at least one surface", () => {
    for (const capability of CAPABILITIES) {
      expect(capability.surfaces.length, capability.id).toBeGreaterThan(0);
      for (const surface of capability.surfaces) {
        expect(CAPABILITY_SURFACES as readonly string[]).toContain(surface);
      }
    }
  });

  it("puts pricing on both surfaces and presentation on the quote only", () => {
    // The whole point of P2: the sheet owns pricing, so a price can be
    // changed from either chat. How the proposal READS belongs to the quote.
    for (const capability of CAPABILITIES) {
      if (capability.target === "line" || capability.target === "project") {
        expect(capability.surfaces, capability.id).toEqual([
          "sheet",
          "proposal",
        ]);
      } else {
        // Proposal wording, and the workspace-wide incentive rate.
        expect(capability.surfaces, capability.id).toEqual(["proposal"]);
      }
    }
  });

  it("lists only that surface's capabilities in its prompt", () => {
    const sheetDoc = capabilityPromptDoc("sheet");
    const proposalDoc = capabilityPromptDoc("proposal");

    for (const capability of CAPABILITIES) {
      const inSheet = capability.surfaces.includes("sheet");
      expect(
        sheetDoc.includes(capability.id),
        `${capability.id} on sheet`,
      ).toBe(inSheet);
      expect(
        proposalDoc.includes(capability.id),
        `${capability.id} on proposal`,
      ).toBe(capability.surfaces.includes("proposal"));
    }

    // And each announces the count it actually documents.
    expect(sheetDoc).toContain(
      `(${capabilitiesForSurface("sheet").length} capabilities)`,
    );
    expect(proposalDoc).toContain(
      `(${capabilitiesForSurface("proposal").length} capabilities)`,
    );
    expect(capabilitiesForSurface("sheet").length).toBeLessThan(
      CAPABILITIES.length,
    );
  });

  it("frames each surface as the job it is for", () => {
    const sheetDoc = capabilityPromptDoc("sheet");
    expect(sheetDoc).toMatch(/project form/i);
    // It must be told what it CANNOT do, or it will try and be refused.
    expect(sheetDoc).toMatch(/cannot change how the proposal (looks|reads)/i);

    const proposalDoc = capabilityPromptDoc("proposal");
    expect(proposalDoc).toMatch(/quote/i);
    // Scenario 4 from the call: a price changed here lands on the form.
    expect(proposalDoc).toMatch(/project form/i);
  });

  it("refuses a proposal op asked for on the sheet surface", () => {
    // "hide the deposit row", typed into the form's chat.
    const { ops, warnings } = onSheet([
      { type: "set_summary_option", key: "showDeposit", visible: false },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    // Same shape of refusal as an unknown id — and it says where to go.
    expect(warnings[0]).toContain("can't do");
    expect(warnings[0]).toMatch(/quote/i);
  });

  it("refuses every proposal-only capability on the sheet", () => {
    for (const capability of CAPABILITIES) {
      if (capability.surfaces.includes("sheet")) continue;
      const { ops, warnings } = onSheet([{ type: capability.id }]);
      expect(ops, capability.id).toHaveLength(0);
      expect(warnings[0], capability.id).toContain("can't do");
    }
  });

  it("still allows a pricing change from the form's chat", () => {
    // Scenario 2: "set watts before to 64 and after to 29 on all the 2x4
    // troffers" has to work from the form, or the surface is decoration.
    const { ops, warnings } = onSheet([
      {
        type: "set_line_field",
        lineItemId: 24,
        field: "wattsAfter",
        newValue: 29,
      },
    ]);
    expect(warnings).toHaveLength(0);
    expect(ops).toHaveLength(1);
    expect(ops[0].type).toBe("set_line_field");
  });

  it("still allows a project-level rate from the form's chat", () => {
    // Scenario 3: the energy rate for THIS project, not the workspace.
    const { ops, warnings } = onSheet([
      { type: "set_project_field", field: "energyRatePerKwh", newValue: 0.11 },
    ]);
    expect(warnings).toHaveLength(0);
    expect(ops).toHaveLength(1);
  });

  it("sends the workspace-wide rate to the quote's chat instead", () => {
    // It changes every quote, so it is not a per-project decision made on
    // the form. The refusal has to say so rather than look like a bug.
    const { ops, warnings } = onSheet([
      { type: "set_incentive_rate", newRate: 0.8 },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toMatch(/workspace-wide/i);
  });

  it("defaults to the quote's surface when none is given", () => {
    // Every pre-existing caller omits the argument, and the quote is where
    // this engine started — so the default must not narrow anything.
    expect(capabilityPromptDoc()).toBe(capabilityPromptDoc("proposal"));
    const { ops } = validateAndRepairOps(
      [{ type: "set_summary_option", key: "showDeposit", visible: false }],
      FIXTURES,
      false,
      undefined,
      CURRENT,
    );
    expect(ops).toHaveLength(1);
  });

  it("lets a lookup be asked for from either surface", () => {
    // A lookup is not a capability and has no surfaces — it reads history,
    // which is equally useful when costing and when presenting.
    for (const surface of CAPABILITY_SURFACES) {
      const { ops, warnings } = validateAndRepairOps(
        [{ type: "price_history", description: "2x4 T8" }],
        FIXTURES,
        false,
        undefined,
        CURRENT,
        surface,
      );
      expect(ops, surface).toHaveLength(0);
      // Refused as an OP, and told it is a lookup — not "I can't do that".
      expect(warnings[0], surface).toMatch(/look up/i);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// add_line — the forgotten exit signs
// ─────────────────────────────────────────────────────────────────────────────

describe("add_line", () => {
  it("carries install time in minutes when that is how it was asked for", () => {
    // "add 12 LED exit sign retrofits, 20 minutes labour, $35 material each".
    // The sheet stores minutes; going through dollars and back at the labour
    // rate turns 20 into 19.998, and 19.998 is what the estimator then reads
    // in the grid. Found in a browser, not by a unit test.
    const { ops, warnings } = run([
      {
        type: "add_line",
        kind: "fixture",
        description: "LED Exit Sign Retrofit",
        qty: 12,
        laborMinutesPerFixture: 20,
        materialCostPer: 35,
      },
    ]);
    expect(warnings).toEqual([]);
    expect(ops).toHaveLength(1);
    const op = ops[0];
    expect(op.type).toBe("add_line");
    if (op.type !== "add_line") return;
    expect(op.laborMinutesPerFixture).toBe(20);
    expect(op.qty).toBe(12);
    expect(op.materialCostPer).toBe(35);
  });

  it("still accepts labour as dollars per fixture, which is how the quote talks", () => {
    const { ops } = run([
      {
        type: "add_line",
        kind: "fixture",
        description: "Wall Pack",
        qty: 4,
        laborCostPer: 42,
      },
    ]);
    const op = ops[0];
    if (op.type !== "add_line") throw new Error("expected an add_line");
    expect(op.laborCostPer).toBe(42);
    expect(op.laborMinutesPerFixture).toBeNull();
  });

  it("tells the model which of the two to send", () => {
    // Left to guess, it converts — and the rounding is what lands in the
    // grid. The instruction is the fix; this keeps it from being dropped.
    const doc = capabilityPromptDoc("sheet");
    expect(doc).toContain("laborMinutesPerFixture");
    expect(doc).toMatch(/minutes/i);
    expect(doc).toMatch(/Do not convert/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// set_line_field — Todd's wattages
// ─────────────────────────────────────────────────────────────────────────────

describe("set_line_field", () => {
  it("sets the wattages he asked about", () => {
    const { ops } = run([
      {
        type: "set_line_field",
        lineItemId: 24,
        lineDescription: "2x4 3-Lamp Fluorescent Troffer",
        field: "wattsAfter",
        newValue: 35,
      },
    ]);
    expect(ops).toEqual([
      {
        type: "set_line_field",
        lineItemId: 24,
        lineDescription: "2x4 3-Lamp Fluorescent Troffer",
        field: "wattsAfter",
        oldValue: 40,
        newValue: 35,
      },
    ]);
  });

  /**
   * Found by asking the real model Todd's question: told "the troffers go
   * from 96W to 40W" on a schedule that already said 96 and 40, it proposed
   * setting each value to itself — four staged edits and four audit rows
   * reading "96 → 96".
   */
  it("drops a change to the value a line already has, and says why", () => {
    const { ops, warnings } = run([
      {
        type: "set_line_field",
        lineItemId: 24,
        lineDescription: "2x4 3-Lamp Fluorescent Troffer",
        field: "wattsBefore",
        newValue: 96,
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("already has");
    expect(warnings[0]).toContain("96");
  });

  it("refuses a field outside its whitelist", () => {
    const { ops, warnings } = run([
      {
        type: "set_line_field",
        lineItemId: 24,
        field: "unitPrice",
        newValue: 1,
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("I can only set");
  });

  it("refuses a negative or unreadable wattage", () => {
    for (const newValue of [-10, "many", null]) {
      const { ops, warnings } = run([
        {
          type: "set_line_field",
          lineItemId: 24,
          field: "wattsBefore",
          newValue,
        },
      ]);
      expect(ops).toHaveLength(0);
      expect(warnings.length).toBeGreaterThan(0);
    }
  });

  it("refuses a line that isn't on this quote", () => {
    const { ops, warnings } = run([
      {
        type: "set_line_field",
        lineItemId: 9999,
        lineDescription: "Hovercraft",
        field: "wattsAfter",
        newValue: 40,
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("couldn't find");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// bulk_update_lines — expands, never hides
// ─────────────────────────────────────────────────────────────────────────────

describe("bulk_update_lines", () => {
  it("expands into one op per matching row, so every row is previewed", () => {
    const { ops } = run([
      {
        type: "bulk_update_lines",
        field: "wattsAfter",
        newValue: 38,
        descriptionContains: "2x4 troffer",
      },
    ]);
    // Both troffers, not the lift.
    expect(ops.map((o) => (o as { lineItemId: number }).lineItemId)).toEqual([
      24, 25,
    ]);
    expect(ops.every((o) => o.type === "set_line_field")).toBe(true);
    // Each one describes itself, so the preview lists real rows.
    expect(describePendingOp(ops[0])).toContain(
      "2x4 3-Lamp Fluorescent Troffer",
    );
    expect(describePendingOp(ops[1])).toContain(
      "2x4 4-Lamp Fluorescent Troffer",
    );
  });

  it("matches punctuation- and case-insensitively", () => {
    const { ops } = run([
      {
        type: "bulk_update_lines",
        field: "wattsBefore",
        newValue: 100,
        descriptionContains: "FLUORESCENT  troffer!",
      },
    ]);
    expect(ops).toHaveLength(2);
  });

  it("accepts explicit ids instead of a description", () => {
    const { ops } = run([
      {
        type: "bulk_update_lines",
        field: "laborMinutesPerFixture",
        newValue: 25,
        lineItemIds: [25],
      },
    ]);
    expect(ops).toHaveLength(1);
    expect((ops[0] as { lineItemId: number }).lineItemId).toBe(25);
  });

  it("routes a pricing field to the capability that owns it", () => {
    const { ops } = run([
      {
        type: "bulk_update_lines",
        field: "materialCostPer",
        newValue: 52,
        descriptionContains: "troffer",
      },
    ]);
    // materialCostPer belongs to update_line_field, so that is what is staged.
    expect(ops.every((o) => o.type === "update_line_field")).toBe(true);
  });

  it("refuses a field outside its whitelist", () => {
    const { ops, warnings } = run([
      {
        type: "bulk_update_lines",
        field: "unitPrice",
        newValue: 10,
        descriptionContains: "troffer",
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("I can only bulk-set");
  });

  it("says nothing matched rather than applying nothing silently", () => {
    const { ops, warnings } = run([
      {
        type: "bulk_update_lines",
        field: "wattsAfter",
        newValue: 40,
        descriptionContains: "hovercraft",
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("no lines on this quote match");
  });

  it("refuses a bulk material change on a labor-only quote", () => {
    const { ops, warnings } = validateAndRepairOps(
      [
        {
          type: "bulk_update_lines",
          field: "materialCostPer",
          newValue: 52,
          descriptionContains: "troffer",
        },
      ],
      FIXTURES,
      true,
      undefined,
      CURRENT,
    );
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("labor-only");
  });

  it("refuses a value it can't read", () => {
    const { ops, warnings } = run([
      {
        type: "bulk_update_lines",
        field: "wattsAfter",
        newValue: "forty",
        descriptionContains: "troffer",
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("no usable value");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// set_project_field
// ─────────────────────────────────────────────────────────────────────────────

describe("set_project_field", () => {
  it("turns incentives on, recording what it was", () => {
    const { ops } = run([
      { type: "set_project_field", field: "incentivesEnabled", newValue: true },
    ]);
    expect(ops[0]).toEqual({
      type: "set_project_field",
      field: "incentivesEnabled",
      label: "incentives",
      oldValue: false,
      newValue: true,
    });
    expect(describePendingOp(ops[0])).toBe(
      "Turn incentives on for this project",
    );
  });

  it("accepts a stringified switch, because models emit those", () => {
    const { ops } = run([
      {
        type: "set_project_field",
        field: "incentivesEnabled",
        newValue: "false",
      },
    ]);
    expect((ops[0] as { newValue: unknown }).newValue).toBe(false);
  });

  it("refuses a column outside the whitelist", () => {
    for (const field of ["customer", "status", "referenceCode", "grandTotal"]) {
      const { ops, warnings } = run([
        { type: "set_project_field", field, newValue: "anything" },
      ]);
      expect(ops, field).toHaveLength(0);
      expect(warnings[0]).toContain("I can't change");
    }
  });

  it("refuses a number it can't read, and an empty programme name", () => {
    expect(
      run([
        {
          type: "set_project_field",
          field: "internalLaborRate",
          newValue: "lots",
        },
      ]).ops,
    ).toHaveLength(0);
    expect(
      run([
        {
          type: "set_project_field",
          field: "incentiveProgramName",
          newValue: "   ",
        },
      ]).ops,
    ).toHaveLength(0);
  });

  it("refuses an incentives change that is neither on nor off", () => {
    const { ops, warnings } = run([
      {
        type: "set_project_field",
        field: "incentivesEnabled",
        newValue: "maybe",
      },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("on or off");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// set_incentive_rate
// ─────────────────────────────────────────────────────────────────────────────

describe("set_incentive_rate", () => {
  it("sets the $/watt rate Todd quoted, recording the old one", () => {
    const { ops } = run([{ type: "set_incentive_rate", newRate: 0.8 }]);
    expect(ops[0]).toEqual({
      type: "set_incentive_rate",
      oldRate: 0.8,
      newRate: 0.8,
    });
  });

  it("warns that it is workspace-wide wherever it is described", () => {
    const { ops } = run([{ type: "set_incentive_rate", newRate: 0.9 }]);
    expect(describePendingOp(ops[0])).toMatch(/every quote/i);
  });

  it("refuses a rate that is obviously a total, not a rate", () => {
    const { ops, warnings } = run([
      { type: "set_incentive_rate", newRate: 9500 },
    ]);
    expect(ops).toHaveLength(0);
    expect(warnings[0]).toContain("outside the plausible range");
  });

  it("refuses zero, negative and unreadable rates", () => {
    for (const newRate of [0, -1, "eighty cents", null]) {
      const { ops } = run([{ type: "set_incentive_rate", newRate }]);
      expect(ops, String(newRate)).toHaveLength(0);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Stale hand-written capability lists
// ─────────────────────────────────────────────────────────────────────────────

describe("legacy prompt sections", () => {
  const legacy = `You are Lumen.

## Op object schemas — ONLY valid nested inside "ops":[...]

{"type":"update_line_field",...}

## Proposal-summary ops — what the CUSTOMER sees

{"type":"set_summary_option",...}

## Edit rules
- Keep the house style.`;

  it("recognises a prompt that still lists ops by hand", () => {
    expect(hasLegacyCapabilitySections(legacy)).toBe(true);
  });

  it("strips those sections and keeps everything else", () => {
    const stripped = stripLegacyCapabilitySections(legacy);
    expect(stripped).toContain("You are Lumen.");
    expect(stripped).toContain("## Edit rules");
    expect(stripped).toContain("Keep the house style.");
    expect(stripped).not.toContain("Op object schemas");
    expect(stripped).not.toContain("set_summary_option");
    expect(hasLegacyCapabilitySections(stripped)).toBe(false);
  });

  it("leaves a prompt with no such sections alone", () => {
    const clean = "You are Lumen.\n\n## Edit rules\n- Be brief.";
    expect(stripLegacyCapabilitySections(clean)).toBe(clean);
  });
});
