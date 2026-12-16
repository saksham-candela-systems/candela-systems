/**
 * src/test/northBridge.ts
 *
 * Test-only fixtures: the two NorthBridge Healthcare requests exactly as
 * supplied (the Markdown table request still carries the notes an earlier
 * build appended after it), and an independent model reading used to stand
 * in for the AI. Nothing here is imported by application code.
 *
 * For these regression fixtures, material amounts are per fixture. The
 * requests themselves don't state that unit, so `withMaterialPerFixture`
 * adds the assumption to the test input explicitly — the app must not
 * assume it on its own.
 */

import type { AiExtraction } from "@/lib/quickQuote";

/** The first attached file, verbatim — including the generated notes after it. */
export const NORTHBRIDGE_MARKDOWN = `Quick Quote request:
Create a new **draft turnkey quote for NorthBridge Healthcare** for **"Regional Medical Center — Interior & Exterior LED Modernization"** at **1800 Meridian Parkway, Indianapolis, IN 46204, United States**.

Open the **quote-creation confirmation modal first**. After I confirm, populate the existing **New Project** form, save it as a draft, and reopen it with **Lumen visible**.

### Project Details

- Customer: NorthBridge Healthcare
- Contractor: Candela Systems
- Building Type: Hospital / Medical Facility
- Building/Unit: Main Hospital & Parking Areas
- Currency: USD
- Use my signed-in profile for estimator name/email
- Leave optional customer contact name/email blank

### Add Exactly These 20 Fixture Lines

| # | Existing Fixture | Replacement | Qty | Material Cost | Labor Min | Labor/Fixture | Misc./Fixture | Old W | New W |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 2×4 3-Lamp T8 Troffer | 2×4 LED Panel | 120 | $54 | 30 | $48 | $4 | 96 | 36 |
| 2 | 2×2 2-Lamp T8 Troffer | 2×2 LED Panel | 80 | $42 | 25 | $40 | $3 | 64 | 28 |
| 3 | 4-Lamp T8 Troffer | LED Retrofit Kit | 65 | $66 | 35 | $56 | $5 | 128 | 45 |
| 4 | 4ft Fluorescent Strip | 4ft LED Strip | 90 | $39 | 20 | $32 | $3 | 64 | 25 |
| 5 | 8ft Fluorescent Strip | 8ft LED Strip | 40 | $76 | 40 | $64 | $5 | 110 | 48 |
| 6 | Fluorescent Wraparound | LED Wraparound | 55 | $62 | 30 | $48 | $4 | 80 | 32 |
| 7 | CFL Recessed Downlight | LED Downlight | 100 | $29 | 15 | $24 | $2 | 42 | 14 |
| 8 | Incandescent Downlight | LED Downlight Retrofit | 70 | $21 | 15 | $24 | $2 | 65 | 10 |
| 9 | Decorative Pendant Fixture | LED Pendant Retrofit | 30 | $88 | 35 | $56 | $5 | 90 | 30 |
| 10 | 250W Metal Halide High Bay | 100W LED High Bay | 36 | $148 | 50 | $80 | $8 | 290 | 100 |
| 11 | 400W Metal Halide High Bay | 150W LED High Bay | 24 | $205 | 60 | $96 | $10 | 455 | 150 |
| 12 | HID Wall Pack | LED Wall Pack | 32 | $94 | 35 | $56 | $5 | 175 | 55 |
| 13 | Metal Halide Floodlight | LED Floodlight | 20 | $169 | 45 | $72 | $7 | 250 | 80 |
| 14 | Parking Garage Fixture | LED Garage Fixture | 48 | $118 | 45 | $72 | $6 | 150 | 50 |
| 15 | Exterior Canopy Fixture | LED Canopy Fixture | 26 | $112 | 40 | $64 | $5 | 175 | 55 |
| 16 | Stairwell Fluorescent Fixture | LED Stairwell Fixture | 34 | $79 | 35 | $56 | $4 | 64 | 22 |
| 17 | Corridor Linear Fixture | LED Linear Fixture | 60 | $73 | 30 | $48 | $4 | 80 | 30 |
| 18 | Existing Exit Sign | LED Exit Sign | 40 | $46 | 20 | $32 | $3 | 25 | 4 |
| 19 | Emergency Twin-Head Unit | LED Emergency Unit | 28 | $96 | 40 | $64 | $5 | 40 | 12 |
| 20 | Exterior Pole-Mounted Fixture | LED Area Light | 18 | $235 | 75 | $120 | $12 | 400 | 140 |

Create **20 separate fixture rows**. Do not merge, duplicate, omit, or reorder them.

### Pricing Rules

Use:

- Material markup: **10% on cost**
- Labor rate: **$96/hour**
- Labor markup: **0%**
- Miscellaneous markup: **0%**
- Sales tax: **0%**
- Discount: **$0**
- Incentives/Rebates: **$0**
- Freight: **$500**
- Permit allowance: **$250**
- Equipment allowance: **$350**
- Contingency: **$0**
- Separate recycling charge: **$0**

Calculate material selling price as:

**Material Cost × 1.10**

Labor minutes and Labor/Fixture represent the **same labor charge**. Use the labor minutes and $96/hour rate to validate the labor/fixture amount and **count labor only once**.

The Misc./Fixture amount includes small materials and recycling. Count it once with no markup.

If Miscellaneous and Recycling are separate fields:
- Put the full stated amount under **Miscellaneous**
- Set **Recycling = $0**

### Energy Rates

Use these project-specific values:

- Electricity Rate: **$0.13/kWh**
- Annual Operating Hours: **5,200 hrs/year**
- Incentive Rate: **$0.00/W**

Calculate:
- Existing connected load
- Proposed connected load
- kW reduction
- Estimated annual kWh savings
- Estimated annual electricity cost savings

Do not apply any incentive deduction.

### Scope

Include:

- Removal of existing lamps and lighting components
- Removal of ballasts/HID components where required
- Installation of LED fixtures or retrofit kits
- Fixture-level electrical connections
- Mounting and securing equipment
- Functional testing
- Cleanup
- Recycling of removed lamps/components

Treat all fixture specifications and wattages as **test assumptions** pending field verification.

Leave manufacturer and model unspecified.

### Exclusions

Exclude:

- After-hours premiums
- Major electrical service upgrades
- New branch circuits
- Lighting controls upgrades
- Networked lighting controls
- Ceiling repairs
- Painting
- Structural modifications
- Hazardous-material remediation
- Repairs to damaged existing wiring
- Emergency system upgrades beyond the listed fixtures

### Commercial Terms

- Proposal type: **Budgetary**
- Work hours: Standard weekday hours
- Schedule: By mutual agreement after acceptance and material availability
- Proposal validity: **30 days**
- Payment terms: **Net 30 after completion and invoice**
- Warranty: Manufacturer's standard product warranty
- Do not send the proposal automatically

### Required Calculations

Automatically calculate:

- Total fixture quantity
- Material cost
- Material selling price
- Material markup
- Labor hours
- Labor total
- Miscellaneous total
- Existing connected load
- Proposed connected load
- kW reduction
- Annual kWh savings
- Annual electricity savings
- Freight
- Permit
- Equipment allowance
- Tax
- Final proposal total

Do not inherit tax, incentives, pricing, or other defaults from previous quotes.

Location as given: 1800 Meridian Parkway, Indianapolis, IN 46204, United States
Site: Regional Medical Center

Additional costs:
- Freight: $500.00 per fixture
- Permit allowance: $250.00 per fixture
- Equipment allowance: $350.00 per fixture
- - Separate recycling charge: **: $0.00 per fixture

Requirements:
- Create 20 separate fixture rows without merging, duplication, omission, or reordering
- Material selling price = Material Cost × 1.10
- Labor minutes and Labor/Fixture represent the same labor charge; use labor minutes and $96/hour rate to validate and count labor only once
- Miscellaneous/Fixture amount includes small materials and recycling; count once with no markup
- Calculate existing connected load, proposed connected load, kW reduction, estimated annual kWh savings, and estimated annual electricity cost savings
- Do not apply any incentive deduction
- Use signed-in profile for estimator name/email
- Leave optional customer contact name/email blank

Exclusions:
- After-hours premiums
- Major electrical service upgrades
- New branch circuits
- Lighting controls upgrades
- Networked lighting controls
- Ceiling repairs
- Painting
- Structural modifications
- Hazardous-material remediation
- Repairs to damaged existing wiring
- Emergency system upgrades beyond the listed fixtures

Notes:
- Removal of existing lamps and lighting components
- Removal of ballasts/HID components where required
- Installation of LED fixtures or retrofit kits
- Fixture-level electrical connections
- Mounting and securing equipment
- Functional testing
- Cleanup
- Recycling of removed lamps/components
- Manufacturer and model unspecified
- Work hours: Standard weekday hours
- Schedule: By mutual agreement after acceptance and material availability`;

/** The second attached request (paragraph form), verbatim. */
export const NORTHBRIDGE_PARAGRAPH = `Create a new draft turnkey quote for NorthBridge Healthcare for "Regional Medical Center — Interior & Exterior LED Modernization" at 1800 Meridian Parkway, Indianapolis, IN 46204, United States. Open the quote-creation confirmation modal first. After I confirm, populate the existing New Project form, save it as a draft, and reopen it with Lumen visible. Set the customer to NorthBridge Healthcare, contractor to Candela Systems, building type to Hospital / Medical Facility, building/unit to Main Hospital & Parking Areas, and currency to USD. Use my signed-in profile for the estimator name and email, and leave the optional customer contact name and email blank.
Create exactly 20 separate fixture rows without merging, duplicating, omitting, or reordering them. Add 120 2×4 3-Lamp T8 Troffers replaced with 2×4 LED Panels at $54 material cost, 30 labor minutes, $48 labor per fixture, $4 miscellaneous per fixture, 96W existing and 36W proposed; 80 2×2 2-Lamp T8 Troffers replaced with 2×2 LED Panels at $42 material, 25 minutes, $40 labor, $3 miscellaneous, 64W to 28W; 65 4-Lamp T8 Troffers replaced with LED Retrofit Kits at $66 material, 35 minutes, $56 labor, $5 miscellaneous, 128W to 45W; 90 4ft Fluorescent Strips replaced with 4ft LED Strips at $39 material, 20 minutes, $32 labor, $3 miscellaneous, 64W to 25W; 40 8ft Fluorescent Strips replaced with 8ft LED Strips at $76 material, 40 minutes, $64 labor, $5 miscellaneous, 110W to 48W; 55 Fluorescent Wraparounds replaced with LED Wraparounds at $62 material, 30 minutes, $48 labor, $4 miscellaneous, 80W to 32W; 100 CFL Recessed Downlights replaced with LED Downlights at $29 material, 15 minutes, $24 labor, $2 miscellaneous, 42W to 14W; 70 Incandescent Downlights replaced with LED Downlight Retrofits at $21 material, 15 minutes, $24 labor, $2 miscellaneous, 65W to 10W; 30 Decorative Pendant Fixtures replaced with LED Pendant Retrofits at $88 material, 35 minutes, $56 labor, $5 miscellaneous, 90W to 30W; 36 250W Metal Halide High Bays replaced with 100W LED High Bays at $148 material, 50 minutes, $80 labor, $8 miscellaneous, 290W to 100W; 24 400W Metal Halide High Bays replaced with 150W LED High Bays at $205 material, 60 minutes, $96 labor, $10 miscellaneous, 455W to 150W; 32 HID Wall Packs replaced with LED Wall Packs at $94 material, 35 minutes, $56 labor, $5 miscellaneous, 175W to 55W; 20 Metal Halide Floodlights replaced with LED Floodlights at $169 material, 45 minutes, $72 labor, $7 miscellaneous, 250W to 80W; 48 Parking Garage Fixtures replaced with LED Garage Fixtures at $118 material, 45 minutes, $72 labor, $6 miscellaneous, 150W to 50W; 26 Exterior Canopy Fixtures replaced with LED Canopy Fixtures at $112 material, 40 minutes, $64 labor, $5 miscellaneous, 175W to 55W; 34 Stairwell Fluorescent Fixtures replaced with LED Stairwell Fixtures at $79 material, 35 minutes, $56 labor, $4 miscellaneous, 64W to 22W; 60 Corridor Linear Fixtures replaced with LED Linear Fixtures at $73 material, 30 minutes, $48 labor, $4 miscellaneous, 80W to 30W; 40 Existing Exit Signs replaced with LED Exit Signs at $46 material, 20 minutes, $32 labor, $3 miscellaneous, 25W to 4W; 28 Emergency Twin-Head Units replaced with LED Emergency Units at $96 material, 40 minutes, $64 labor, $5 miscellaneous, 40W to 12W; and 18 Exterior Pole-Mounted Fixtures replaced with LED Area Lights at $235 material, 75 minutes, $120 labor, $12 miscellaneous, 400W to 140W.
Apply a 10% material markup on cost and calculate material selling price as Material Cost × 1.10. Use a labor rate of $96/hour, with 0% labor markup, 0% miscellaneous markup, 0% sales tax, $0 discount, and $0 incentives or rebates. Set Freight to $500, Permit Allowance to $250, Equipment Allowance to $350, Contingency to $0, and Separate Recycling Charge to $0. Labor minutes and Labor/Fixture represent the same labor charge, so use the labor minutes and $96/hour rate to validate the labor-per-fixture amount and count labor only once. The Misc./Fixture amount includes small materials and recycling and must also be counted only once with no markup. If Miscellaneous and Recycling are separate fields, enter the full amount under Miscellaneous and set Recycling to $0.
Use project-specific energy values of $0.13/kWh electricity rate, 5,200 annual operating hours, and $0.00/W incentive rate. Calculate the existing connected load, proposed connected load, total kW reduction, estimated annual kWh savings, and estimated annual electricity cost savings. Do not apply any incentive deduction.
Include removal of existing lamps and lighting components, removal of ballasts or HID components where required, installation of LED fixtures or retrofit kits, fixture-level electrical connections, mounting and securing equipment, functional testing, cleanup, and recycling of removed lamps/components. Treat all fixture specifications and wattages as test assumptions pending field verification, and leave manufacturer and model unspecified.
Exclude after-hours premiums, major electrical service upgrades, new branch circuits, lighting controls upgrades, networked lighting controls, ceiling repairs, painting, structural modifications, hazardous-material remediation, repairs to damaged existing wiring, and emergency system upgrades beyond the listed fixtures. Treat the proposal as budgetary, assume standard weekday working hours, schedule the work by mutual agreement after acceptance and material availability, make the proposal valid for 30 days, use Net 30 after completion and invoice as the payment terms, and reference the manufacturer's standard product warranty. Do not send the proposal automatically.
Automatically calculate the total fixture quantity, material cost, material selling price, material markup, labor hours, labor total, miscellaneous total, existing connected load, proposed connected load, kW reduction, annual kWh savings, annual electricity savings, freight, permit allowance, equipment allowance, tax, and final proposal total. Do not inherit tax, incentives, pricing, markups, or other defaults from previous quotes.`;

/** The explicit test assumption: material amounts are per fixture. */
export const MATERIAL_PER_FIXTURE_ASSUMPTION =
  "Test assumption: Material Cost amounts are per fixture.";

export function withMaterialPerFixture(request: string): string {
  // Inside the user's own request — before any previously generated notes,
  // which are (correctly) not read as instructions.
  const at = request.indexOf("\n\nLocation as given:");
  return at < 0
    ? `${request}\n\n${MATERIAL_PER_FIXTURE_ASSUMPTION}`
    : `${request.slice(0, at)}\n\n${MATERIAL_PER_FIXTURE_ASSUMPTION}${request.slice(at)}`;
}

/** The 20 rows, as an independent test oracle for every field. */
export type NorthBridgeRow = {
  existing: string;
  replacement: string;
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
  replacement: string,
  qty: number,
  material: number,
  laborMin: number,
  labor: number,
  misc: number,
  oldW: number,
  newW: number,
): NorthBridgeRow => ({
  existing,
  replacement,
  qty,
  material,
  laborMin,
  labor,
  misc,
  oldW,
  newW,
});

export const NORTHBRIDGE_ROWS: NorthBridgeRow[] = [
  R("2×4 3-Lamp T8 Troffer", "2×4 LED Panel", 120, 54, 30, 48, 4, 96, 36),
  R("2×2 2-Lamp T8 Troffer", "2×2 LED Panel", 80, 42, 25, 40, 3, 64, 28),
  R("4-Lamp T8 Troffer", "LED Retrofit Kit", 65, 66, 35, 56, 5, 128, 45),
  R("4ft Fluorescent Strip", "4ft LED Strip", 90, 39, 20, 32, 3, 64, 25),
  R("8ft Fluorescent Strip", "8ft LED Strip", 40, 76, 40, 64, 5, 110, 48),
  R("Fluorescent Wraparound", "LED Wraparound", 55, 62, 30, 48, 4, 80, 32),
  R("CFL Recessed Downlight", "LED Downlight", 100, 29, 15, 24, 2, 42, 14),
  R(
    "Incandescent Downlight",
    "LED Downlight Retrofit",
    70,
    21,
    15,
    24,
    2,
    65,
    10,
  ),
  R(
    "Decorative Pendant Fixture",
    "LED Pendant Retrofit",
    30,
    88,
    35,
    56,
    5,
    90,
    30,
  ),
  R(
    "250W Metal Halide High Bay",
    "100W LED High Bay",
    36,
    148,
    50,
    80,
    8,
    290,
    100,
  ),
  R(
    "400W Metal Halide High Bay",
    "150W LED High Bay",
    24,
    205,
    60,
    96,
    10,
    455,
    150,
  ),
  R("HID Wall Pack", "LED Wall Pack", 32, 94, 35, 56, 5, 175, 55),
  R("Metal Halide Floodlight", "LED Floodlight", 20, 169, 45, 72, 7, 250, 80),
  R(
    "Parking Garage Fixture",
    "LED Garage Fixture",
    48,
    118,
    45,
    72,
    6,
    150,
    50,
  ),
  R(
    "Exterior Canopy Fixture",
    "LED Canopy Fixture",
    26,
    112,
    40,
    64,
    5,
    175,
    55,
  ),
  R(
    "Stairwell Fluorescent Fixture",
    "LED Stairwell Fixture",
    34,
    79,
    35,
    56,
    4,
    64,
    22,
  ),
  R("Corridor Linear Fixture", "LED Linear Fixture", 60, 73, 30, 48, 4, 80, 30),
  R("Existing Exit Sign", "LED Exit Sign", 40, 46, 20, 32, 3, 25, 4),
  R(
    "Emergency Twin-Head Unit",
    "LED Emergency Unit",
    28,
    96,
    40,
    64,
    5,
    40,
    12,
  ),
  R(
    "Exterior Pole-Mounted Fixture",
    "LED Area Light",
    18,
    235,
    75,
    120,
    12,
    400,
    140,
  ),
];

type AiLine = AiExtraction["lines"][number];

/**
 * A structurally valid model reading of either request. By default every
 * value is right but units are what a model might guess; `override` lets a
 * test inject wrong quantities, swapped fields, omitted or duplicate rows.
 */
export function northBridgeReading(
  override: (lines: AiLine[]) => AiLine[] = (l) => l,
): AiExtraction {
  const lines: AiLine[] = NORTHBRIDGE_ROWS.map((r) => ({
    existingFixture: r.existing,
    product: r.replacement,
    quantity: r.qty,
    material: { amount: r.material, unit: "per_fixture" },
    labor: { amount: r.labor, unit: "per_fixture" },
    laborHours: { value: r.laborMin, basis: "per_fixture", unit: "minutes" },
    misc: { amount: r.misc, unit: "per_fixture" },
    recycling: { amount: 0, unit: "per_fixture" },
    wattsBefore: r.oldW,
    wattsAfter: r.newW,
  }));
  return {
    customer: "NorthBridge Healthcare",
    projectName:
      "Regional Medical Center — Interior & Exterior LED Modernization",
    location: "1800 Meridian Parkway, Indianapolis, IN 46204, United States",
    scope: "turnkey",
    project: {
      address: "1800 Meridian Parkway",
      city: "Indianapolis",
      state: "IN",
      postalCode: "46204",
      country: "United States",
      buildingType: "Hospital / Medical Facility",
      buildingUnit: "Main Hospital & Parking Areas",
    },
    lines: override(lines),
    additionalCosts: [
      {
        description: "Freight",
        amount: 500,
        basis: "lump_sum",
        appliesTo: null,
      },
      {
        description: "Permit allowance",
        amount: 250,
        basis: "lump_sum",
        appliesTo: null,
      },
    ],
    pricing: {
      markupPct: 10,
      salesTaxPct: 0,
      internalLaborRate: 96,
      energyRatePerKwh: 0.13,
      annualOperatingHours: 5200,
      incentivePerWatt: 0,
    },
    budgets: { equipment: { amount: 350, notes: "Equipment allowance" } },
    requirements: ["Create 20 separate fixture rows"],
    exclusions: ["After-hours premiums", "Painting"],
    questions: [],
  };
}
