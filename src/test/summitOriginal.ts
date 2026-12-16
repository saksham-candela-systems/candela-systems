/**
 * The ORIGINAL Summit Manufacturing Group request, verbatim (Step 2.1), and a
 * controlled model reading of it. Test-only; never imported by app code.
 *
 * The request text lives unchanged in `fixtures/summitOriginal.txt` (no
 * edits, no trailing newline). `SUMMIT_SOURCE_ROWS` is this test's own
 * reading of the 25 rows — used ONLY as (a) the controlled AI output and (b)
 * the expected values for fields the app can verify. The app never sees it
 * as evidence.
 */
import type { AiExtraction } from "@/lib/quickQuote";
import raw from "./fixtures/summitOriginal.txt?raw";

export const SUMMIT_ORIGINAL_REQUEST: string = raw;

export type SourceRow = {
  existing: string;
  product: string;
  qty: number;
  material: number;
  laborMin: number;
  labor: number;
  misc: number;
  oldW: number;
  newW: number;
};

const R = (
  existing: string,
  product: string,
  qty: number,
  material: number,
  laborMin: number,
  labor: number,
  misc: number,
  oldW: number,
  newW: number,
): SourceRow => ({
  existing,
  product,
  qty,
  material,
  laborMin,
  labor,
  misc,
  oldW,
  newW,
});

export const SUMMIT_SOURCE_ROWS: SourceRow[] = [
  R("2×4 3-Lamp T8 Troffer", "2×4 LED Panel", 140, 52, 30, 45, 4, 96, 36),
  R("2×2 2-Lamp T8 Troffer", "2×2 LED Panel", 85, 41, 25, 37.5, 3, 64, 28),
  R("4-Lamp T8 Troffer", "LED Retrofit Kit", 70, 64, 35, 52.5, 5, 128, 44),
  R("4ft T8 Strip Fixture", "4ft LED Strip", 110, 37, 20, 30, 3, 64, 25),
  R("8ft T8 Strip Fixture", "8ft LED Strip", 45, 74, 40, 60, 5, 110, 48),
  R("Fluorescent Wraparound", "LED Wraparound", 60, 60, 30, 45, 4, 80, 32),
  R("6-Lamp T8 High Bay", "LED Linear High Bay", 55, 128, 45, 67.5, 8, 192, 90),
  R("4-Lamp T5HO High Bay", "LED High Bay", 50, 115, 45, 67.5, 7, 234, 110),
  R(
    "250W Metal Halide High Bay",
    "100W LED High Bay",
    44,
    152,
    50,
    75,
    8,
    290,
    100,
  ),
  R(
    "400W Metal Halide High Bay",
    "150W LED High Bay",
    32,
    208,
    60,
    90,
    10,
    455,
    150,
  ),
  R(
    "1000W Metal Halide High Bay",
    "320W LED High Bay",
    12,
    385,
    90,
    135,
    15,
    1080,
    320,
  ),
  R("HID Wall Pack", "LED Wall Pack", 36, 91, 35, 52.5, 5, 175, 55),
  R(
    "Exterior Metal Halide Floodlight",
    "LED Floodlight",
    22,
    164,
    45,
    67.5,
    7,
    250,
    85,
  ),
  R(
    "Parking Lot Pole Fixture",
    "LED Area Light",
    28,
    238,
    75,
    112.5,
    12,
    400,
    140,
  ),
  R(
    "Parking Garage Fixture",
    "LED Garage Fixture",
    54,
    116,
    45,
    67.5,
    6,
    150,
    50,
  ),
  R(
    "Exterior Canopy Fixture",
    "LED Canopy Fixture",
    30,
    109,
    40,
    60,
    5,
    175,
    55,
  ),
  R("CFL Recessed Downlight", "LED Downlight", 90, 27, 15, 22.5, 2, 42, 14),
  R(
    "Incandescent Downlight",
    "LED Downlight Retrofit",
    65,
    19,
    15,
    22.5,
    2,
    65,
    10,
  ),
  R(
    "Decorative Pendant Fixture",
    "LED Pendant Retrofit",
    24,
    84,
    35,
    52.5,
    5,
    90,
    30,
  ),
  R(
    "Stairwell Fluorescent Fixture",
    "LED Stairwell Fixture",
    38,
    77,
    35,
    52.5,
    4,
    64,
    22,
  ),
  R("Corridor Linear Fixture", "LED Linear Fixture", 72, 69, 30, 45, 4, 80, 30),
  R("Machine Task Light", "LED Task Light", 42, 58, 25, 37.5, 3, 60, 20),
  R("Existing Exit Sign", "LED Exit Sign", 48, 44, 20, 30, 3, 25, 4),
  R(
    "Emergency Twin-Head Unit",
    "LED Emergency Unit",
    34,
    93,
    40,
    60,
    5,
    40,
    12,
  ),
  R("Loading Dock Fixture", "LED Dock Light", 26, 126, 50, 75, 6, 175, 60),
];

/** Controlled model output: a correct, fully structured reading. */
export function summitOriginalReading(
  rows: SourceRow[] = SUMMIT_SOURCE_ROWS,
): AiExtraction {
  return {
    customer: "Summit Manufacturing Group",
    projectName: "Dallas Production Campus — Full LED Lighting Conversion",
    location: "2450 Innovation Drive, Dallas, TX 75207, United States",
    scope: "turnkey",
    lines: rows.map((r, i) => ({
      ref: String(i + 1),
      existingFixture: r.existing,
      product: r.product,
      quantity: r.qty,
      material: { amount: r.material, unit: "per_fixture" },
      labor: { amount: r.labor, unit: "per_fixture" },
      laborHours: { value: r.laborMin, basis: "per_fixture", unit: "minutes" },
      misc: { amount: r.misc, unit: "per_fixture" },
      recycling: { amount: 0, unit: "per_fixture" },
      wattsBefore: r.oldW,
      wattsAfter: r.newW,
    })),
    additionalCosts: [
      { description: "Freight", amount: 750, basis: "lump_sum" },
      { description: "Permit allowance", amount: 300, basis: "lump_sum" },
      { description: "Contingency", amount: 250, basis: "lump_sum" },
    ],
    budgets: { equipment: { amount: 500, notes: "Equipment allowance" } },
    pricing: {
      markupPct: 12,
      salesTaxPct: 0,
      internalLaborRate: 90,
      energyRatePerKwh: 0.12,
      annualOperatingHours: 4800,
      incentivePerWatt: 0,
    },
    requirements: [],
    exclusions: [],
    questions: [],
  };
}
