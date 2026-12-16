import { describe, it, expect } from "vitest";
import {
  DEFAULT_SUMMARY_OPTIONS,
  MAX_CUSTOM_ROWS,
  describePresentation,
  isDefaultPresentation,
  parseProposalPresentation,
  serializeProposalPresentation,
  summaryLabel,
  SUMMARY_OPTION_GROUPS,
  SUMMARY_PRESETS,
  countHiddenSummaryOptions,
  isDefaultSummaryOptions,
  matchingPresetId,
  parseSummaryOptions,
  serializeSummaryOptions,
  summaryNetLabel,
  type SummaryOptionKey,
} from "@/lib/summaryOptions";

const ALL_KEYS = Object.keys(DEFAULT_SUMMARY_OPTIONS) as SummaryOptionKey[];

describe("parseSummaryOptions", () => {
  it("shows everything for a quote saved before this feature existed", () => {
    expect(parseSummaryOptions(null)).toEqual(DEFAULT_SUMMARY_OPTIONS);
    expect(parseSummaryOptions(undefined)).toEqual(DEFAULT_SUMMARY_OPTIONS);
    expect(parseSummaryOptions("")).toEqual(DEFAULT_SUMMARY_OPTIONS);
  });

  it("never throws on malformed stored JSON", () => {
    expect(parseSummaryOptions("{not json")).toEqual(DEFAULT_SUMMARY_OPTIONS);
    expect(parseSummaryOptions("[]")).toEqual(DEFAULT_SUMMARY_OPTIONS);
    expect(parseSummaryOptions("null")).toEqual(DEFAULT_SUMMARY_OPTIONS);
    expect(parseSummaryOptions('"a string"')).toEqual(DEFAULT_SUMMARY_OPTIONS);
  });

  it("keeps the stored flags it recognises", () => {
    const parsed = parseSummaryOptions(
      JSON.stringify({ showDeposit: false, showLoadReduction: false }),
    );
    expect(parsed.showDeposit).toBe(false);
    expect(parsed.showLoadReduction).toBe(false);
    expect(parsed.showLabor).toBe(true);
  });

  it("defaults a row added in a later release to visible, not hidden", () => {
    // A row stored before a new flag existed must not silently disappear from
    // a document the customer reads.
    const stored = JSON.stringify({ showDeposit: false });
    const parsed = parseSummaryOptions(stored);
    for (const key of ALL_KEYS) {
      if (key !== "showDeposit") expect(parsed[key]).toBe(true);
    }
  });

  it("ignores non-boolean and unknown values", () => {
    const parsed = parseSummaryOptions(
      JSON.stringify({ showDeposit: "no", showLabor: 0, madeUpKey: false }),
    );
    expect(parsed.showDeposit).toBe(true);
    expect(parsed.showLabor).toBe(true);
    expect("madeUpKey" in parsed).toBe(false);
  });

  it("round-trips through serialize", () => {
    const options = { ...DEFAULT_SUMMARY_OPTIONS, showSubtotal: false };
    expect(parseSummaryOptions(serializeSummaryOptions(options))).toEqual(
      options,
    );
  });
});

describe("counting and presets", () => {
  it("counts hidden rows", () => {
    expect(countHiddenSummaryOptions(DEFAULT_SUMMARY_OPTIONS)).toBe(0);
    expect(
      countHiddenSummaryOptions({
        ...DEFAULT_SUMMARY_OPTIONS,
        showDeposit: false,
        showEquipmentRecycling: false,
      }),
    ).toBe(2);
  });

  it("recognises the default set", () => {
    expect(isDefaultSummaryOptions(DEFAULT_SUMMARY_OPTIONS)).toBe(true);
    expect(
      isDefaultSummaryOptions({
        ...DEFAULT_SUMMARY_OPTIONS,
        showDeposit: false,
      }),
    ).toBe(false);
  });

  it("matches a preset only on an exact match", () => {
    expect(matchingPresetId(DEFAULT_SUMMARY_OPTIONS)).toBe("full");
    const totalOnly = SUMMARY_PRESETS.find((p) => p.id === "total-only");
    expect(matchingPresetId(totalOnly!.options)).toBe("total-only");
    expect(
      matchingPresetId({ ...totalOnly!.options, showEmail: true }),
    ).toBeNull();
  });

  it("keeps every cost line off in the total-only preset", () => {
    const totalOnly = SUMMARY_PRESETS.find((p) => p.id === "total-only")!;
    for (const key of [
      "showMaterials",
      "showLabor",
      "showEquipmentRecycling",
      "showSubtotal",
      "showIncentive",
      "showBonus",
      "showDeposit",
    ] as SummaryOptionKey[]) {
      expect(totalOnly.options[key]).toBe(false);
    }
  });

  it("gives every preset a value for every flag", () => {
    for (const preset of SUMMARY_PRESETS) {
      for (const key of ALL_KEYS) {
        expect(typeof preset.options[key]).toBe("boolean");
      }
    }
  });
});

describe("summaryNetLabel", () => {
  it("reads as a plain Total when nothing is broken out above it", () => {
    expect(summaryNetLabel(0)).toBe("Total");
  });

  it("stays 'Net Project Investment' when a breakdown is shown", () => {
    expect(summaryNetLabel(1)).toBe("Net Project Investment");
    expect(summaryNetLabel(6)).toBe("Net Project Investment");
  });
});

describe("UI metadata", () => {
  it("offers a switch for every flag exactly once", () => {
    const keys = SUMMARY_OPTION_GROUPS.flatMap((g) =>
      g.items.map((i) => i.key),
    );
    expect(new Set(keys).size).toBe(keys.length);
    // Materials, Labor and Equipment & Recycling are never printed any more,
    // so they have no switch.
    const retired = ["showMaterials", "showLabor", "showEquipmentRecycling"];
    expect(new Set(keys)).toEqual(
      new Set(ALL_KEYS.filter((k) => !retired.includes(k))),
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Renaming rows and adding one-off rows
// ─────────────────────────────────────────────────────────────────────────────

describe("parseProposalPresentation", () => {
  it("gives a quote saved before this feature the standard proposal", () => {
    const p = parseProposalPresentation(null);
    expect(p.options).toEqual(DEFAULT_SUMMARY_OPTIONS);
    expect(p.labels).toEqual({});
    expect(p.customRows).toEqual([]);
    expect(isDefaultPresentation(p)).toBe(true);
  });

  it("still reads the old flags-only shape, so existing quotes are unchanged", () => {
    const legacy = JSON.stringify({
      ...DEFAULT_SUMMARY_OPTIONS,
      showDeposit: false,
      showLoadReduction: false,
    });
    const p = parseProposalPresentation(legacy);
    expect(p.options.showDeposit).toBe(false);
    expect(p.options.showLoadReduction).toBe(false);
    expect(p.options.showLabor).toBe(true);
    // And the old reader still understands the new shape.
    expect(parseSummaryOptions(serializeProposalPresentation(p))).toEqual(
      p.options,
    );
  });

  it("round-trips renames and extra rows", () => {
    const p = parseProposalPresentation(
      serializeProposalPresentation({
        options: { ...DEFAULT_SUMMARY_OPTIONS, showDeposit: false },
        labels: { showEquipmentRecycling: "Site services", net: "Total due" },
        customRows: [
          {
            id: "r1",
            label: "Permit fee",
            value: "$450",
            position: "before_total",
          },
        ],
      }),
    );
    expect(p.options.showDeposit).toBe(false);
    expect(p.labels.showEquipmentRecycling).toBe("Site services");
    expect(p.customRows).toHaveLength(1);
    expect(p.customRows[0].label).toBe("Permit fee");
  });

  it("drops a rename that just restates the standard wording", () => {
    const p = parseProposalPresentation(
      JSON.stringify({ labels: { showLabor: "Labor" } }),
    );
    expect(p.labels.showLabor).toBeUndefined();
  });

  it("ignores unknown label keys and nameless extra rows", () => {
    const p = parseProposalPresentation(
      JSON.stringify({
        labels: { notARow: "Nope", showLabor: "Installation" },
        customRows: [{ label: "  " }, { label: "Real row", value: 12 }],
      }),
    );
    expect(p.labels).toEqual({ showLabor: "Installation" });
    expect(p.customRows).toHaveLength(1);
    expect(p.customRows[0].label).toBe("Real row");
  });

  it("never throws on malformed JSON", () => {
    expect(parseProposalPresentation("{oops").options).toEqual(
      DEFAULT_SUMMARY_OPTIONS,
    );
    expect(parseProposalPresentation("[]").customRows).toEqual([]);
  });

  it("caps how many extra rows one proposal can carry", () => {
    const many = Array.from({ length: MAX_CUSTOM_ROWS + 5 }, (_, i) => ({
      id: `r${i}`,
      label: `Row ${i}`,
      value: "x",
      position: "before_total",
    }));
    const p = parseProposalPresentation(JSON.stringify({ customRows: many }));
    expect(p.customRows).toHaveLength(MAX_CUSTOM_ROWS);
  });
});

describe("summaryLabel", () => {
  it("uses the quote's own wording when there is one", () => {
    const p = parseProposalPresentation(
      JSON.stringify({ labels: { showDeposit: "Down payment" } }),
    );
    expect(summaryLabel(p, "showDeposit")).toBe("Down payment");
    expect(summaryLabel(p, "showLabor")).toBe("Labor");
  });

  it("takes the caller's fallback over the standard default", () => {
    const p = parseProposalPresentation(null);
    expect(summaryLabel(p, "net", "Total")).toBe("Total");
  });
});

describe("describePresentation", () => {
  it("says nothing for an untouched proposal", () => {
    expect(describePresentation(parseProposalPresentation(null))).toBeNull();
  });

  it("counts hidden, renamed and added rows", () => {
    const p = parseProposalPresentation(
      JSON.stringify({
        options: { ...DEFAULT_SUMMARY_OPTIONS, showDeposit: false },
        labels: { showLabor: "Installation" },
        customRows: [{ id: "r1", label: "Permit", value: "$450" }],
      }),
    );
    expect(describePresentation(p)).toBe("1 hidden · 1 renamed · 1 added");
  });
});
