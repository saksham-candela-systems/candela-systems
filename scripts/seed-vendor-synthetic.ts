/**
 * Creates (or removes with --delete) ONE clearly synthetic project with a
 * bid takeoff for exercising the Part 4 vendor workflow in the browser.
 * Never touches real projects. Usage:
 *   bun run scripts/seed-vendor-synthetic.ts [--delete]
 */
import { neon } from "@neondatabase/serverless";
import { config } from "dotenv";
import { defaultEstimating } from "../src/lib/estimating/config";
import { policyFromPreset } from "../src/lib/estimating/policy";

config({ path: ".env.local", quiet: true });
const sql = neon(process.env.DATABASE_URL as string);
const NAME = "SYNTHETIC P4 Vendor Test School (test fixture)";

const existing = await sql`SELECT id FROM projects WHERE name = ${NAME}`;
if (process.argv.includes("--delete")) {
  for (const r of existing) {
    const id = r.id as number;
    await sql`DELETE FROM vendor_events WHERE project_id = ${id}`;
    await sql`DELETE FROM estimate_snapshots WHERE project_id = ${id}`;
    await sql`DELETE FROM projects WHERE id = ${id}`;
  }
  await sql`DELETE FROM vendor_suppliers WHERE fictional = true AND name LIKE 'Fictional%(test)'`;
  console.log(`deleted ${existing.length} synthetic project(s)`);
  process.exit(0);
}
if (existing.length) {
  console.log(`exists: project ${existing[0].id}`);
  process.exit(0);
}

const line = (o: Record<string, unknown>) => ({
  trade: "electrical",
  csi: "260000",
  csiTitle: "Electrical",
  csiFromSpecs: false,
  scope: "new",
  code: null,
  unit: "EA",
  perSheet: {},
  scheduleSource: null,
  scheduleQty: null,
  details: "",
  notes: [],
  rateSource: "synthetic test rate",
  ...o,
});
const fx = (id: string, building: string, qty: number, viewScope = "BASE") =>
  line({
    id,
    building,
    viewScope,
    qty,
    dwg: `${building}-E201`,
    description: "Type A 2x4 LED troffer",
    category: "lighting_fixture",
    system: "lighting_fixture",
    csi: "265100",
    materialRate: 5,
    laborHours: 1,
    definition: {
      key: `${building}|sched|A|0`,
      manufacturer: "Fictional Lighting Co",
      model: "FL-24-40K",
    },
    awaitingQuote: { package: "lighting", budgetPerUnit: 70 },
  });
const bid = {
  builtAt: new Date().toISOString(),
  header: {
    projectName: NAME,
    client: "Synthetic",
    bidDate: null,
    addendaReviewed: "Addendum 1 (synthetic)",
    preparedDate: new Date().toISOString().slice(0, 10),
    sources: {},
  },
  prefixesFound: ["E"],
  index: ["AMS", "CRES"].map((b) => ({
    sheet: `${b}-E201`,
    building: b,
    title: "Lighting plan",
    discipline: "E",
    trade: "electrical",
    issue: "Addendum 1",
    fileName: "synthetic.pdf",
    page: 1,
    status: "current",
    supersededBy: null,
  })),
  unreadable: [],
  specSections: [],
  lines: [
    line({ id: "dev1", building: "AMS", viewScope: "BASE", qty: 1, dwg: "AMS-E101", description: "Duplex receptacle (synthetic control line)", category: "wiring_device", materialRate: 1000, laborHours: 10 }),
    fx("fxA-ams", "AMS", 10),
    fx("fxA-cres", "CRES", 4),
    fx("fxA-ec1", "AMS", 2, "EC-1"),
    line({ id: "ring1", building: "AMS", viewScope: "BASE", qty: 1, dwg: "AMS-E202", description: "Custom ring pendant 4' diameter", category: "lighting_fixture", system: "lighting_fixture", materialRate: 5, laborHours: 2, awaitingQuote: { package: "lighting", budgetPerUnit: null } }),
    line({ id: "gen1", building: "AMS", viewScope: "BASE", qty: 1, dwg: "AMS-E601", description: "Generator 150KW 480V diesel", category: "generator", materialRate: 0, laborHours: 16, awaitingQuote: { package: "generator", budgetPerUnit: null } }),
    line({ id: "pnl1", building: "AMS", viewScope: "BASE", qty: 1, dwg: "AMS-E601", description: "Panelboard 225A 208V", category: "panelboard", materialRate: 0, laborHours: 8, awaitingQuote: { package: "gear", budgetPerUnit: null } }),
  ],
  alternates: [{ label: "EC-1", kind: "add", description: "Synthetic add alternate", source: "synthetic" }],
  allowances: [],
  checks: [],
  openItems: [],
  mismatches: [],
  blockers: [],
};
const p = policyFromPreset("candela");
p.wage = { ...p.wage, value: 100, confirmed: true, source: "synthetic test wage $100/h", confirmedBy: "seed", confirmedAt: new Date().toISOString() };
p.bond.required = true;
const settings = { estimating: { ...defaultEstimating(), policy: p } };

const [proj] = await sql`INSERT INTO projects (reference_code, name, customer, address, city, state, notes)
  VALUES ('SYN-P4', ${NAME}, 'Synthetic', '1 Test Way', 'Testville', 'NY', 'Synthetic Part 4 test fixture — safe to delete') RETURNING id`;
const [run] = await sql`INSERT INTO lighting_takeoffs (project_id, status, settings, result)
  VALUES (${proj.id}, 'ready', ${JSON.stringify(settings)}, ${JSON.stringify({
    builtAt: bid.builtAt,
    header: { projectName: NAME, owner: "Synthetic", architect: null, bidDate: null, projectId: null, address: null, city: null, state: null, postalCode: null, sources: {} },
    sheets: [],
    fixtureTypes: [],
    groups: [],
    counts: [],
    lines: [],
    flags: [],
    log: ["synthetic Part 4 fixture"],
    bid,
  })}) RETURNING id`;
console.log(`project ${proj.id} takeoff ${run.id}`);
