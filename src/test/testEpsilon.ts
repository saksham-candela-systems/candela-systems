/**
 * The "Test Epsilon" Quick Quote request: ten fixture rows, Markdown
 * headings, a table whose header carries the per-fixture units, expected
 * totals, exclusions and a validation checklist whose wording ("Review",
 * "Add", "the proposal") used to defeat creation-intent routing.
 *
 * Totals: 97 fixtures, material $10,090, labor $4,005, proposal $14,095.
 */

export const TEST_EPSILON_REQUEST = `# Test Epsilon — Quick Quote

Create a draft turnkey proposal for Test Epsilon Logistics at 1200 Commerce Drive, Joliet, IL.

## Fixture schedule

| Qty | Existing fixture | Replacement product | Material cost per fixture | Labor per fixture |
|---:|---|---|---:|---:|
| 12 | 2x4 3-lamp T8 troffer | Product A | $110 | $45 |
| 12 | 2x2 2-lamp U-tube troffer | Product B | $95 | $40 |
| 10 | 1x4 2-lamp T8 strip | Product C | $60 | $39 |
| 8 | 400W metal halide high bay | Product D | $210 | $75 |
| 10 | 4ft vapor tight | Product E | $85 | $40 |
| 6 | 175W metal halide wall pack | Product F | $140 | $55 |
| 10 | Incandescent exit sign | Product G | $63 | $20 |
| 12 | 6in CFL downlight | Product H | $55 | $30 |
| 4 | 250W metal halide pole head | Product I | $300 | $95 |
| 13 | 8ft 2-lamp T12 strip | Product J | $90 | $25 |

## Exclusions

- Disposal of existing fixtures
- Rewiring
- Lift rental

## Expected totals

- 97 fixtures
- Material: $10,090
- Labor: $4,005
- Proposal total: $14,095 (no markup, tax, incentives or additional costs)

## Validation checklist

- [ ] Review that the proposal has exactly 10 lines
- [ ] Add no markup, tax or incentives
- [ ] Check the proposal total is $14,095
- [ ] Confirm the proposal stays an editable, unsent draft
`;

export const TEST_EPSILON_ROWS = [
  {
    qty: 12,
    existing: "2x4 3-lamp T8 troffer",
    product: "Product A",
    material: 110,
    labor: 45,
  },
  {
    qty: 12,
    existing: "2x2 2-lamp U-tube troffer",
    product: "Product B",
    material: 95,
    labor: 40,
  },
  {
    qty: 10,
    existing: "1x4 2-lamp T8 strip",
    product: "Product C",
    material: 60,
    labor: 39,
  },
  {
    qty: 8,
    existing: "400W metal halide high bay",
    product: "Product D",
    material: 210,
    labor: 75,
  },
  {
    qty: 10,
    existing: "4ft vapor tight",
    product: "Product E",
    material: 85,
    labor: 40,
  },
  {
    qty: 6,
    existing: "175W metal halide wall pack",
    product: "Product F",
    material: 140,
    labor: 55,
  },
  {
    qty: 10,
    existing: "Incandescent exit sign",
    product: "Product G",
    material: 63,
    labor: 20,
  },
  {
    qty: 12,
    existing: "6in CFL downlight",
    product: "Product H",
    material: 55,
    labor: 30,
  },
  {
    qty: 4,
    existing: "250W metal halide pole head",
    product: "Product I",
    material: 300,
    labor: 95,
  },
  {
    qty: 13,
    existing: "8ft 2-lamp T12 strip",
    product: "Product J",
    material: 90,
    labor: 25,
  },
] as const;

/**
 * The exact request stored for the failing run (quick_quote_drafts, Test
 * Epsilon): the table was pasted with every separator collapsed into one
 * line — "…Retrofit10$120$4522x2 Fluorescent…".
 */
export const TEST_EPSILON_COLLAPSED =
  "Multiple Existing Fixture Types → 10 Line Items\nCreate a draft turnkey proposal for Test Epsilon, project “Facility Lighting Upgrade,” at 789 Industrial Drive, Chicago, Illinois.\nAdd the following 10 Existing Fixture Type items:\n#Existing Fixture TypeReplacement ProductQtyMaterial Cost / FixtureInstallation Labor / Fixture12x4 3-Lamp T8 Fluorescent TrofferProduct A – 2x4 LED Retrofit10$120$4522x2 Fluorescent PanelProduct B – 2x2 LED Panel8$95$4034-Lamp T8 Fluorescent TrofferProduct C – LED Retrofit Kit12$135$504Metal Halide High BayProduct D – LED High Bay6$220$755T8 Strip FixtureProduct E – LED Strip Retrofit15$80$356CFL DownlightProduct F – LED Downlight20$55$257Fluorescent Wraparound FixtureProduct G – LED Wraparound7$110$408HID Wall PackProduct H – LED Wall Pack5$150$6098ft Fluorescent Strip FixtureProduct I – 8ft LED Strip4$180$7010Incandescent Exit FixtureProduct J – LED Exit Fixture10$65$30\nUse:\n\nZero material markup\nZero labor markup\nNo tax\nNo incentives\nNo additional costs\nExclude disposal, rewiring, and lift rental\nDo not send the proposal.\nExpected\n\nQuick Quote opens with all 10 Existing Fixture Type rows.\nEach Existing Fixture Type remains mapped to its correct replacement product.\nQuantities, material costs, and labor costs remain associated with the correct row.\nNo rows are merged, duplicated, skipped, or overwritten.\nTotal fixture quantity is 97.\nExpected Cost Calculation\nMaterial Total:\n\nProduct A: $1,200\nProduct B: $760\nProduct C: $1,620\nProduct D: $1,320\nProduct E: $1,200\nProduct F: $1,100\nProduct G: $770\nProduct H: $750\nProduct I: $720\nProduct J: $650\nTotal Material: $10,090\nLabor Total:\n\nProduct A: $450\nProduct B: $320\nProduct C: $600\nProduct D: $450\nProduct E: $525\nProduct F: $500\nProduct G: $280\nProduct H: $300\nProduct I: $280\nProduct J: $300\nTotal Labor: $4,005\nExpected Proposal Total: $14,095\nAdditional Validation\n\nReview shows exactly 10 fixture line items.\nMaterial markup remains 0% on every line.\nLabor markup remains 0%.\nTax remains $0.\nIncentive remains $0.\nAdditional costs remain $0.\nExclusions show disposal, rewiring, and lift rental.\nProposal generation happens only after clicking Generate draft proposal.\nGenerated proposal remains editable and unsent.\nRefresh keeps the same quote open with all 10 Existing Fixture Type items and the same values.\nReopening the draft preserves all 10 fixture lines and the $14,095 total.";

/** The clearly structured version of the same dataset. */
export const TEST_EPSILON_STRUCTURED = `Create a draft turnkey proposal.

Each row below is:
Existing fixture | Replacement | Qty | Material per fixture | Labor per fixture

2x4 3-Lamp T8 Fluorescent Troffer | Product A – 2x4 LED Retrofit | 10 | 120 | 45
2x2 Fluorescent Panel | Product B – 2x2 LED Panel | 8 | 95 | 40
4-Lamp T8 Fluorescent Troffer | Product C – LED Retrofit Kit | 12 | 135 | 50
Metal Halide High Bay | Product D – LED High Bay | 6 | 220 | 75
T8 Strip Fixture | Product E – LED Strip Retrofit | 15 | 80 | 35
CFL Downlight | Product F – LED Downlight | 20 | 55 | 25
Fluorescent Wraparound Fixture | Product G – LED Wraparound | 7 | 110 | 40
HID Wall Pack | Product H – LED Wall Pack | 5 | 150 | 60
8ft Fluorescent Strip Fixture | Product I – 8ft LED Strip | 4 | 180 | 70
Incandescent Exit Fixture | Product J – LED Exit Fixture | 10 | 65 | 30

Customer: Test Epsilon
Project: Facility Lighting Upgrade
Address: 789 Industrial Drive, Chicago, Illinois
Type: turnkey
Zero material and labor markup; no tax, incentives, or additional costs.
Exclude disposal, rewiring, and lift rental. Do not send.

Expected:
- 10 correctly paired rows, 97 fixtures.
- Material $10,090; labor $4,005; total $14,095.
`;

export const TEST_EPSILON_DATASET = [
  {
    existing: "2x4 3-Lamp T8 Fluorescent Troffer",
    product: "Product A – 2x4 LED Retrofit",
    qty: 10,
    material: 120,
    labor: 45,
  },
  {
    existing: "2x2 Fluorescent Panel",
    product: "Product B – 2x2 LED Panel",
    qty: 8,
    material: 95,
    labor: 40,
  },
  {
    existing: "4-Lamp T8 Fluorescent Troffer",
    product: "Product C – LED Retrofit Kit",
    qty: 12,
    material: 135,
    labor: 50,
  },
  {
    existing: "Metal Halide High Bay",
    product: "Product D – LED High Bay",
    qty: 6,
    material: 220,
    labor: 75,
  },
  {
    existing: "T8 Strip Fixture",
    product: "Product E – LED Strip Retrofit",
    qty: 15,
    material: 80,
    labor: 35,
  },
  {
    existing: "CFL Downlight",
    product: "Product F – LED Downlight",
    qty: 20,
    material: 55,
    labor: 25,
  },
  {
    existing: "Fluorescent Wraparound Fixture",
    product: "Product G – LED Wraparound",
    qty: 7,
    material: 110,
    labor: 40,
  },
  {
    existing: "HID Wall Pack",
    product: "Product H – LED Wall Pack",
    qty: 5,
    material: 150,
    labor: 60,
  },
  {
    existing: "8ft Fluorescent Strip Fixture",
    product: "Product I – 8ft LED Strip",
    qty: 4,
    material: 180,
    labor: 70,
  },
  {
    existing: "Incandescent Exit Fixture",
    product: "Product J – LED Exit Fixture",
    qty: 10,
    material: 65,
    labor: 30,
  },
] as const;
