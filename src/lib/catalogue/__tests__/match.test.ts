import { describe, expect, it } from "vitest";
import {
  type LibraryItem,
  hoursToMinutes,
  lineCost,
  matchCatalogue,
  specAttributes,
  specConflicts,
} from "../match";

function item(
  id: number,
  description: string,
  extra: Partial<LibraryItem> = {},
): LibraryItem {
  return {
    id,
    code: `EQ-${String(id).padStart(6, "0")}`,
    description,
    discipline: "electrical",
    manufacturer: null,
    model: null,
    material: null,
    size: null,
    ratings: null,
    unit: "EA",
    aliases: [],
    prices: [
      {
        id: id * 10,
        unit: extra.unit ?? "EA",
        unitCost: 10,
        status: "approved",
        supplier: null,
        effectiveDate: "2026-01-01",
        source: null,
        sourceRef: null,
      },
    ],
    labor: [
      {
        id: id * 10,
        task: "Install",
        method: null,
        unit: extra.unit ?? "EA",
        hoursPerUnit: 0.5,
        status: "approved",
        effectiveDate: null,
        source: null,
        sourceRef: null,
      },
    ],
    ...extra,
  };
}

describe("unit conversion and arithmetic", () => {
  it("converts 0.029 hours/unit to exactly 1.74 minutes/unit", () => {
    expect(hoursToMinutes(0.029)).toBe(1.74);
    expect(hoursToMinutes(0.008)).toBe(0.48);
  });

  it("calculates with different discipline rates", () => {
    expect(lineCost(100, 0.87, 0.029, 81)).toEqual({
      materialTotal: 87,
      laborHours: 2.9,
      laborCost: 234.9,
    });
    expect(lineCost(10, 150, 1.5, 77.67)).toEqual({
      materialTotal: 1500,
      laborHours: 15,
      laborCost: 1165.05,
    });
  });

  it("keeps unknown prices unknown, but an intentional zero is a value", () => {
    expect(lineCost(5, null, 1, 81).materialTotal).toBeNull();
    expect(lineCost(5, 0, 1, 81).materialTotal).toBe(0);
    expect(lineCost(5, 10, 1, null).laborCost).toBeNull();
  });
});

describe("specification compatibility", () => {
  const conflict = (a: string, b: string) =>
    specConflicts(specAttributes(a), specAttributes(b));
  it("never treats copper and aluminium as the same", () => {
    expect(conflict("4#500 KCMIL CU", "4#500 KCMIL AL")).not.toEqual([]);
  });
  it("rejects different sizes and ratings", () => {
    expect(conflict("#12 AWG THHN", "#10 AWG THHN")).not.toEqual([]);
    expect(conflict("100A 2P breaker", "200A 2P breaker")).not.toEqual([]);
  });
  it("rejects weatherproof vs indoor and emergency vs standard", () => {
    expect(
      conflict("Duplex receptacle WP", "Duplex receptacle indoor"),
    ).not.toEqual([]);
    expect(
      conflict("2x4 LED troffer EM battery", "2x4 LED troffer"),
    ).not.toEqual([]);
    expect(
      conflict("2x4 LED troffer", "2x4 LED troffer emergency"),
    ).not.toEqual([]);
  });
  it("accepts matching specs", () => {
    expect(conflict('3/4" EMT conduit', '3/4" EMT')).toEqual([]);
  });
});

describe("matchCatalogue", () => {
  const lib = [
    item(1, "2#12 AWG MC Cable", { unit: "LF" }),
    item(2, "2x4 LED Troffer"),
    item(3, "2x4 LED Troffer Emergency Battery"),
    item(4, "Smoke Detector", { model: "SD-355", discipline: "fire_alarm" }),
  ];

  it("auto-matches an exact model and fills price and labour independently", () => {
    const m = matchCatalogue(
      { description: "Photo smoke", model: "SD-355", unit: "EA" },
      lib,
    );
    expect(m.status).toBe("auto");
    expect(m.item?.itemId).toBe(4);
    expect(m.price?.unitCost).toBe(10);
    expect(m.labor?.hoursPerUnit).toBe(0.5);
  });

  it("does not auto-match an emergency fixture to a standard one", () => {
    const m = matchCatalogue(
      { description: "2x4 LED Troffer EM", unit: "EA" },
      lib,
    );
    expect(m.item?.itemId ?? null).not.toBe(2);
  });

  it("requires a compatible unit", () => {
    const m = matchCatalogue(
      { description: "2#12 AWG MC Cable", unit: "EA" },
      lib,
    );
    expect(m.status).not.toBe("auto");
  });

  it("keeps provisional and quote-required prices out of the estimate", () => {
    const q = item(9, "Lighting control panel", {
      prices: [
        {
          id: 1,
          unit: "EA",
          unitCost: null,
          status: "quote_required",
          supplier: null,
          effectiveDate: null,
          source: null,
          sourceRef: null,
        },
      ],
    });
    const m = matchCatalogue(
      { description: "Lighting control panel", unit: "EA" },
      [q],
    );
    expect(m.status).toBe("auto");
    expect(m.price).toBeNull();
    expect(m.priceIssue).toBe("Quote required");
    expect(m.labor?.hoursPerUnit).toBe(0.5);
  });

  it("matches a fixture tag to the workbook's Type mark, keeping A and A1 apart", () => {
    const fx = [
      item(20, "Type 'A' lighting fixture - LED surface disk"),
      item(21, "Type 'A1' lighting fixture - LED surface disk"),
    ];
    expect(
      matchCatalogue({ tag: "A", description: "LED disk", unit: "EA" }, fx).item
        ?.itemId,
    ).toBe(20);
    expect(
      matchCatalogue({ tag: "A1", description: "LED disk", unit: "EA" }, fx)
        .item?.itemId,
    ).toBe(21);
  });

  it("offers a same-size conductor as a candidate but never auto-selects it", () => {
    const wire = [
      item(30, "#600KCMIL (4 sets of 4#600KCMIL - 100 LF)", { unit: "LF" }),
    ];
    const m = matchCatalogue(
      { description: "Feeder conductor 600 kcmil CU", unit: "LF" },
      wire,
    );
    expect(m.status).toBe("ambiguous");
    expect(m.candidates[0]?.itemId).toBe(30);
    expect(
      matchCatalogue(
        { description: "Feeder conductor 500 kcmil CU", unit: "LF" },
        wire,
      ).status,
    ).not.toBe("auto");
  });

  it("reports nothing when the item is not in the library", () => {
    expect(
      matchCatalogue({ description: "Generator 500 kW", unit: "EA" }, lib)
        .status,
    ).toBe("none");
  });
});
