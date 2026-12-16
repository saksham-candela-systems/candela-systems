/**
 * SYNTHETIC test fixture — NOT the customer's Summit Manufacturing request.
 * Test-only; never imported by application code.
 *
 * The original Summit attachment was not available in the workspace or the
 * chat for Step 1 or Step 2. This stand-in reproduces its reported shape: a
 * 25-row fixture table whose separators were lost (header and every row on
 * one line), with labor-minute, misc and wattage columns, category markups
 * including a misc "0% markup" clause, and project-level freight / permit /
 * equipment / contingency charges.
 *
 * Two collapsed variants of the SAME rows:
 *   - SYNTHETIC_SUMMIT_REQUEST: bare numbers ("…10$4020$30$260202…"). Digit
 *     runs from adjacent numeric columns touch, so several fields genuinely
 *     have more than one reading.
 *   - SYNTHETIC_SUMMIT_REQUEST_UNAMBIGUOUS: cells carry cents and units
 *     ("…10$40.0020 min$30.00$2.0060W20W…"), so each cell has exactly one
 *     reading.
 *
 * When the verbatim customer prompt is provided, add it unchanged as its own
 * fixture; do not edit these to stand in for it.
 */
import type { AiExtraction } from "@/lib/quickQuote";

export type SummitRow = {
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

const NAMES: [string, string][] = [
  ["Troffer A", "LED Panel A"],
  ["Troffer B", "LED Panel B"],
  ["Strip Light", "LED Strip"],
  ["Wraparound", "LED Wrap"],
  ["CFL Downlight", "LED Downlight"],
  ["Metal Halide High Bay", "LED High Bay"],
  ["HID Wall Pack", "LED Wall Pack"],
  ["Floodlight", "LED Flood"],
  ["Canopy Light", "LED Canopy"],
  ["Exit Sign", "LED Exit"],
  ["Vapor Tight", "LED Vapor Tight"],
  ["Pendant", "LED Pendant"],
  ["Stairwell Light", "LED Stair"],
  ["Corridor Linear", "LED Linear"],
  ["Emergency Unit", "LED Emergency"],
  ["Pole Light", "LED Area"],
  ["Garage Light", "LED Garage"],
  ["Dock Light", "LED Dock"],
  ["Sconce", "LED Sconce"],
  ["Track Head", "LED Track"],
  ["Cove Strip", "LED Cove"],
  ["Bollard", "LED Bollard"],
  ["Low Bay", "LED Low Bay"],
  ["Shop Light", "LED Shop"],
  ["Task Light", "LED Task"],
];

/** Labor per fixture = minutes at $90/hr on every row. */
export const SUMMIT_ROWS: SummitRow[] = NAMES.map(([existing, product], i) => {
  const laborMin = 20 + (i % 5) * 10;
  return {
    existing,
    product,
    qty: 10 + i * 3,
    material: 40 + i * 7,
    laborMin,
    labor: laborMin * 1.5,
    misc: 2 + (i % 4),
    oldW: 60 + i * 10,
    newW: 20 + i * 3,
  };
});

const HEADER =
  "#Existing FixtureReplacementQtyMaterial/FixtureLabor MinLabor/FixtureMisc/FixtureOld WNew W";

export const SUMMIT_COLLAPSED_TABLE = `${HEADER}${SUMMIT_ROWS.map(
  (r, i) =>
    `${i + 1}${r.existing}${r.product}${r.qty}$${r.material}${r.laborMin}$${r.labor}$${r.misc}${r.oldW}${r.newW}`,
).join("")}`;

const c2 = (n: number) => n.toFixed(2);
export const SUMMIT_COLLAPSED_UNAMBIGUOUS = `${HEADER}${SUMMIT_ROWS.map(
  (r, i) =>
    `${i + 1}${r.existing}${r.product}${r.qty}$${c2(r.material)}${r.laborMin} min$${c2(r.labor)}$${c2(r.misc)}${r.oldW}W${r.newW}W`,
).join("")}`;

const PRICING = `Pricing:
- Material markup: 12%
- Labor markup: 5%
- Miscellaneous charges: 0% markup
- Freight: $1,250 for the whole project
- Permit: $450 lump sum for the project
- Equipment rental: $1,800 lump sum for the project
- Contingency: $2,000 for the project
- Sales tax: 0%`;

const HEAD = `Create a draft turnkey quote for Summit Manufacturing for "Plant 2 LED Retrofit" at 400 Industrial Way, Dayton, OH.`;

export const SYNTHETIC_SUMMIT_REQUEST = `${HEAD}

Fixture lines (25 rows):
${SUMMIT_COLLAPSED_TABLE}

${PRICING}`;

export const SYNTHETIC_SUMMIT_REQUEST_UNAMBIGUOUS = `${HEAD}

Fixture lines (25 rows):
${SUMMIT_COLLAPSED_UNAMBIGUOUS}

${PRICING}`;

/** A correctly structured reading of every row — what a perfect AI returns. */
export function summitReading(): AiExtraction {
  return {
    customer: "Summit Manufacturing",
    projectName: "Plant 2 LED Retrofit",
    location: "400 Industrial Way, Dayton, OH",
    scope: "turnkey",
    lines: SUMMIT_ROWS.map((r, i) => ({
      ref: String(i + 1),
      existingFixture: r.existing,
      product: r.product,
      quantity: r.qty,
      material: { amount: r.material, unit: "per_fixture" },
      labor: { amount: r.labor, unit: "per_fixture" },
      laborHours: { value: r.laborMin, basis: "per_fixture", unit: "minutes" },
      misc: { amount: r.misc, unit: "per_fixture" },
      wattsBefore: r.oldW,
      wattsAfter: r.newW,
    })),
    additionalCosts: [
      { description: "Freight", amount: 1250, basis: "lump_sum" },
      { description: "Permit", amount: 450, basis: "lump_sum" },
      { description: "Equipment rental", amount: 1800, basis: "lump_sum" },
      { description: "Contingency", amount: 2000, basis: "lump_sum" },
    ],
    pricing: { markupPct: 12, salesTaxPct: 0 },
    requirements: [],
    exclusions: [],
    questions: [],
  };
}
