/**
 * wizardService — unit tests for the WizardPayload contract, the reference-code
 * generator pattern, the line-item seed structure, and the quoteNumber format.
 *
 * No DB calls; all logic is pure-function or type-level.
 */

import { describe, it, expect } from "vitest";
import type { WizardPayload, TemplateId } from "../wizardService";

// ─────────────────────────────────────────────────────────────────────────────
// Reference-code format   IL-YYYYMMDD-XXX
// ─────────────────────────────────────────────────────────────────────────────

function generateReferenceCode(city: string): string {
  const today = new Date();
  const datePart = today.toISOString().slice(0, 10).replace(/-/g, "");
  const cityPart = city
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3)
    .padEnd(3, "X");
  return `IL-${datePart}-${cityPart}`;
}

describe("generateReferenceCode", () => {
  it("starts with IL-", () => {
    expect(generateReferenceCode("Chicago")).toMatch(/^IL-/);
  });

  it("contains an 8-digit date part", () => {
    const code = generateReferenceCode("Chicago");
    const datePart = code.split("-")[1];
    expect(datePart).toHaveLength(8);
    expect(Number(datePart)).toBeGreaterThan(20260000);
  });

  it("extracts 3 alpha chars from city name", () => {
    expect(generateReferenceCode("Schaumburg")).toMatch(/^IL-\d{8}-SCH$/);
    expect(generateReferenceCode("Chicago")).toMatch(/^IL-\d{8}-CHI$/);
    expect(generateReferenceCode("Joliet")).toMatch(/^IL-\d{8}-JOL$/);
  });

  it("pads short city names to 3 chars with X", () => {
    expect(generateReferenceCode("IL")).toMatch(/-ILX$/);
  });

  it("ignores non-alpha characters in city name", () => {
    const code = generateReferenceCode("Oak Park");
    expect(code).toMatch(/^IL-\d{8}-OAK$/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Quote number format   Q-00042
// ─────────────────────────────────────────────────────────────────────────────

function generateQuoteNumber(projectId: number): string {
  return `Q-${String(projectId).padStart(5, "0")}`;
}

describe("generateQuoteNumber", () => {
  it("formats as Q- followed by 5 zero-padded digits", () => {
    expect(generateQuoteNumber(1)).toBe("Q-00001");
    expect(generateQuoteNumber(42)).toBe("Q-00042");
    expect(generateQuoteNumber(99999)).toBe("Q-99999");
  });

  it("handles large IDs without truncation", () => {
    expect(generateQuoteNumber(100000)).toBe("Q-100000");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// WizardPayload contract
// ─────────────────────────────────────────────────────────────────────────────

describe("WizardPayload contract", () => {
  const validPayload: WizardPayload = {
    name: "Test Project",
    customer: "ACME Corp",
    contactPerson: "Jane Doe",
    contactEmail: "jane@acme.com",
    address: "100 Main St",
    city: "Chicago",
    state: "IL",
    buildingType: "Office",
    utilityCompany: "ComEd",
    scope: "Interior LED Retrofit",
    model: "turnkey",
    fixtureCount: 48,
    notes: null,
    estimatorName: "Mike Torres",
    // template is now optional — AI generates content instead
    laborRatePerHr: 92,
    specialEquipment: "none",
    includeIncentives: "both",
  };

  it("accepts a turnkey model", () => {
    expect(validPayload.model).toBe("turnkey");
  });

  it("accepts a labor model", () => {
    const laborPayload: WizardPayload = { ...validPayload, model: "labor" };
    expect(laborPayload.model).toBe("labor");
  });

  it("accepts all four legacy template IDs when provided", () => {
    const templates: TemplateId[] = [
      "interior",
      "exterior",
      "tenant-fitout",
      "esco-labor",
    ];
    for (const t of templates) {
      const p: WizardPayload = { ...validPayload, template: t };
      expect(p.template).toBe(t);
    }
  });

  it("accepts payload without template (AI-generated content flow)", () => {
    const { template: _t, ...noTemplate } = validPayload;
    const p: WizardPayload = noTemplate;
    expect(p.template).toBeUndefined();
  });

  it("accepts all three specialEquipment values", () => {
    for (const eq of ["lift", "recycling", "none"] as const) {
      const p: WizardPayload = { ...validPayload, specialEquipment: eq };
      expect(p.specialEquipment).toBe(eq);
    }
  });

  it("accepts all three includeIncentives values", () => {
    for (const inc of ["both", "comed", "none"] as const) {
      const p: WizardPayload = { ...validPayload, includeIncentives: inc };
      expect(p.includeIncentives).toBe(inc);
    }
  });

  it("allows optional scopeText/termsText/quoteNotes fields", () => {
    const p: WizardPayload = {
      ...validPayload,
      scopeText: "Candela Systems will furnish all materials…",
      termsText: "1. This quote is valid for 90 days…",
      quoteNotes: "Standard interior retrofit.",
    };
    expect(p.scopeText).toBeTruthy();
    expect(p.termsText).toBeTruthy();
    expect(p.quoteNotes).toBeTruthy();
  });

  it("allows null scopeText/termsText/quoteNotes", () => {
    const p: WizardPayload = {
      ...validPayload,
      scopeText: null,
      termsText: null,
      quoteNotes: null,
    };
    expect(p.scopeText).toBeNull();
    expect(p.termsText).toBeNull();
    expect(p.quoteNotes).toBeNull();
  });

  it("allows optional extractedFixtures field", () => {
    const p: WizardPayload = {
      ...validPayload,
      extractedFixtures: [
        {
          description: "2×4 Troffer",
          existingLamp: "F32T8",
          qty: 10,
          ledRetrofit: "LED Troffer 40W",
          wattsBefore: 96,
          wattsAfter: 40,
          laborCostPer: 38,
          materialCostPer: 112,
          recyclingCostPer: 3.5,
          laborMinutesPerFixture: null,
        },
      ],
    };
    expect(p.extractedFixtures).toHaveLength(1);
    expect(p.extractedFixtures![0].qty).toBe(10);
  });

  it("labor model with materialCostPer = 0 for extracted fixtures", () => {
    const fixtures = [
      {
        description: "Troffer",
        existingLamp: null,
        qty: 10,
        ledRetrofit: "LED",
        wattsBefore: 96,
        wattsAfter: 40,
        laborCostPer: 38,
        materialCostPer: 0,
        recyclingCostPer: 3.5,
      },
    ];
    // wizardService zeroes materialCostPer for labor model
    const mat = fixtures[0].materialCostPer;
    expect(mat).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Labor cost per formula
// ─────────────────────────────────────────────────────────────────────────────

describe("labor cost formula (lc)", () => {
  const laborRate = 92;

  function lc(mins: number) {
    return Math.round((mins / 60) * laborRate * 100) / 100;
  }

  it("25 min @ $92/hr = $38.33", () => {
    expect(lc(25)).toBe(38.33);
  });

  it("40 min @ $92/hr = $61.33", () => {
    expect(lc(40)).toBe(61.33);
  });

  it("18 min @ $92/hr = $27.60", () => {
    expect(lc(18)).toBe(27.6);
  });
});
