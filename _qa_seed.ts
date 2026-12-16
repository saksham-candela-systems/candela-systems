// Temporary QA seed for browser verification (removed after use).
import { getDb } from "@/lib/db";
import * as S from "@/server/db/schema";
import { PAGE_ANALYSIS_VERSION } from "@/lib/takeoff/lighting/pageAnalysis";
import type { PageRecord, ScheduleRow } from "@/lib/takeoff/lighting/types";

const db = await getDb();
const [project] = await db
  .insert(S.projects)
  .values({
    referenceCode: "QA-PART1B",
    name: "QA Part 1B synthetic (delete me)",
    customer: "QA",
    address: "1 Test St",
    city: "Testville",
  } as typeof S.projects.$inferInsert)
  .returning();

const row = (tag: string, d: string, model: string): ScheduleRow => ({
  tag,
  description: d,
  manufacturer: "ACME",
  model,
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});
function rec(p: {
  sha: string;
  page: number;
  sheet: string;
  building: string;
  kind: PageRecord["kind"];
  title: string;
  tokens?: [string, number, number][];
  schedule?: ScheduleRow[];
  legend?: { tag: string; description: string; condition: string }[];
  items?: [string, number, number][];
}): PageRecord {
  return {
    version: PAGE_ANALYSIS_VERSION,
    fileSha: p.sha,
    fileName: `${p.sha}.pdf`,
    fileKind: "drawings",
    addendumNo: null,
    page: p.page,
    hasText: true,
    sheet: p.sheet,
    building: p.building,
    titleBlock: "09-02-2025 BID",
    title: p.title,
    kind: p.kind,
    indexSource: "text",
    tokens: (p.tokens ?? []).map(([str, x, y]) => ({
      str,
      box: { x, y, w: 0.01, h: 0.01 },
    })),
    excludedRegions: [],
    markers: [],
    schedule: p.schedule ?? null,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
    textItems: (p.items ?? []).map(([s, x, y]) => [s, x, y, 0.01, 0.008]),
    legendSymbols: p.legend,
  } as PageRecord;
}
const pages = [
  rec({ sha: "qa-ams", page: 1, sheet: "E002", building: "AMS", kind: "fixture_schedule", title: "LIGHTING FIXTURE SCHEDULE", schedule: [row("F1", "LED TROFFER 2X4", "MODEL-A")] }),
  rec({ sha: "qa-ams", page: 2, sheet: "E101", building: "AMS", kind: "lighting_plan", title: "LIGHTING PLAN", tokens: [["F1", 0.1, 0.1]] }),
  rec({ sha: "qa-ams-copy", page: 7, sheet: "E101", building: "AMS", kind: "lighting_plan", title: "LIGHTING PLAN", tokens: [["F1", 0.1, 0.1], ["F1", 0.6, 0.6]] }),
  rec({ sha: "qa-cres", page: 1, sheet: "E002", building: "CRES", kind: "fixture_schedule", title: "LIGHTING FIXTURE SCHEDULE", schedule: [row("F1", "LED DOWNLIGHT 6IN", "MODEL-B")] }),
  rec({ sha: "qa-cres", page: 2, sheet: "E101", building: "CRES", kind: "lighting_plan", title: "LIGHTING PLAN", tokens: [["F1", 0.1, 0.1]] }),
  rec({ sha: "qa-ams", page: 3, sheet: "E001", building: "AMS", kind: "legend", title: "ELECTRICAL LEGEND AND SYMBOLS", legend: [{ tag: "D1", description: "DUPLEX RECEPTACLE MODEL A", condition: "new" }] }),
  rec({ sha: "qa-ams", page: 4, sheet: "E201", building: "AMS", kind: "other", title: "FIRST FLOOR POWER PLAN", items: [["D1", 0.3, 0.3]] }),
  rec({ sha: "qa-cres", page: 3, sheet: "E001", building: "CRES", kind: "legend", title: "ELECTRICAL LEGEND AND SYMBOLS", legend: [{ tag: "D1", description: "QUAD RECEPTACLE MODEL B", condition: "new" }] }),
  rec({ sha: "qa-cres", page: 4, sheet: "E201", building: "CRES", kind: "other", title: "FIRST FLOOR POWER PLAN", items: [["D1", 0.3, 0.3]] }),
];
const [lt] = await db
  .insert(S.lightingTakeoffs)
  .values({
    projectId: project.id,
    status: "ready",
    files: "[]",
    // Legacy shape with a conflict: form says 25 % overhead, old estimate 30 %.
    settings: JSON.stringify({
      includeNewFixtures: true,
      laborRatePerHour: 111.63,
      overheadPct: 0.25,
      profitPct: 0.2,
      profitBase: "total",
      glWorkersCompPct: 0,
      pmFeesPct: 0,
      bondingPct: 0.0365,
      estimate: { overhead: 30 },
    }),
    decisions: "[]",
    useVision: false,
  })
  .returning();
await db.insert(S.lightingTakeoffPages).values(
  pages.map((p) => ({
    takeoffId: lt.id,
    fileSha: p.fileSha,
    page: p.page,
    record: JSON.stringify(p),
  })) as (typeof S.lightingTakeoffPages.$inferInsert)[],
);

// General takeoff run.
const [file] = await db
  .insert(S.files)
  .values({ projectId: project.id, filename: "qa-drawings.pdf", type: "audit", purpose: "drawing" })
  .returning();
const [run] = await db
  .insert(S.takeoffRuns)
  .values({
    projectId: project.id,
    status: "ready",
    disciplines: JSON.stringify(["electrical"]),
    drawingFileIds: JSON.stringify([file.id]),
    rateSource: "none",
    parserVersion: "takeoff-1",
    laborRate: 90,
    adjustments: "[]",
    decisions: "[]",
    ownerKey: "qa",
    createdBy: "qa",
  })
  .returning();
const sym = (description: string, model: string) =>
  JSON.stringify({
    symbols: [{ tag: "D1", variant: null, description, discipline: "electrical", category: "receptacle", manufacturer: "Acme", model, rating: null, mounting: null, condition: "new", notes: null, sourceKind: "legend" }],
    scopeNotes: [], feeders: [], references: [],
  });
const plan = (qty: number) =>
  JSON.stringify({
    counts: [{ tag: "D1", variant: null, discipline: "electrical", condition: "new", region: "Wing A", qty, context: "plan", ambiguous: false, note: null, box: null }],
    feeders: [], unreadRegions: [], complete: true,
  });
const sh = (page: number, label: string, building: string, hash: string, kind: string, extra: Record<string, unknown>) => ({
  runId: run.id, fileId: file.id, fileHash: hash, pageNumber: page, sheetLabel: label,
  sheetKey: label, kind, discipline: "electrical", floor: "Level 1", building,
  buildingEvidence: `drawing-number cell "${building} ${label}"`, identityVersion: 1,
  issueBlockText: "09-02-2025 BID", indexStatus: "done" as const,
  legendStatus: (extra.legendResult ? "done" : "skipped") as "done" | "skipped",
  planStatus: (extra.planResult ? "done" : "skipped") as "done" | "skipped",
  ...extra,
});
await db.insert(S.takeoffSheets).values([
  sh(1, "E001", "AMS", "g-ams", "legend", { legendResult: sym("Duplex receptacle", "MODEL-A") }),
  sh(2, "E101", "AMS", "g-ams", "plan", { planResult: plan(2) }),
  sh(3, "E101", "AMS", "g-ams-rev", "plan", { planResult: plan(5) }),
  sh(4, "E001", "CRES", "g-cres", "legend", { legendResult: sym("Quad receptacle", "MODEL-B") }),
  sh(5, "E101", "CRES", "g-cres", "plan", { planResult: plan(1) }),
] as (typeof S.takeoffSheets.$inferInsert)[]);
const { buildRows } = await import("@/server/takeoff/pipeline");
const [fresh] = await db.select().from(S.takeoffRuns).where((await import("drizzle-orm")).eq(S.takeoffRuns.id, run.id));
await buildRows(fresh);
console.log(JSON.stringify({ projectId: project.id, lightingId: lt.id, runId: run.id }));
