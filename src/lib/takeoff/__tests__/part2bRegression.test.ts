// @vitest-environment node
/**
 * Part 2B regressions — the exact counterexamples from review, run through
 * the active builders (bid build, cost-book pricing, estimate workbook with
 * the real Recalc evaluator, lighting build, page accounting).
 */
import { describe, expect, it } from "vitest";
import csv from "@/lib/costBook/data/lumen-historical-v1.csv?raw";
import { LUMEN_SET, parseCostBookCsv } from "@/lib/costBook/parse";
import * as resolver from "@/lib/costBook/resolve";
import type { CompanyRate } from "@/lib/costBook/resolve";
import { buildBid } from "../bid/build";
import { applyCostBookRates } from "../bid/pricing";
import type { BidLine } from "../bid/types";
import { Recalc } from "../bid/recalc";
import { estimateLinesFromBid } from "../est/fromBid";
import {
  buildEstimateSheets,
  type EstimateLine,
  type EstimateSettings,
  summarizeEstimate,
} from "../est/workbook";
import { packageCoverage } from "../evidence/coverage";
import { buildLightingResult } from "../lighting/build";
import type {
  CompactItem,
  PackageFile,
  PageRecord,
  ScheduleRow,
  TakeoffDecision,
} from "../lighting/types";

const entries = parseCostBookCsv(csv).entries.map((e, i) => ({
  ...e,
  id: i + 1,
  setCode: LUMEN_SET.code,
}));
const book = (
  company: CompanyRate[] = [],
  asOf = "2026-12-17",
  projectId = 1,
) => ({
  entries,
  company,
  setCode: LUMEN_SET.code,
  projectId,
  asOf,
});

function bidLine(p: Partial<BidLine>): BidLine {
  return {
    id: "l1",
    trade: "electrical",
    csi: "262726",
    csiTitle: "",
    csiFromSpecs: false,
    scope: "new",
    code: "D1",
    description: "Furnish & Install Duplex Receptacle",
    unit: "EA",
    perSheet: { "AMS-E101": 1 },
    qty: 1,
    dwg: "AMS-E101",
    details: "",
    scheduleQty: null,
    scheduleSource: null,
    materialRate: null,
    laborHours: null,
    rateSource: null,
    notes: [],
    building: "AMS",
    definition: {
      key: "electrical|E|D1|",
      building: "AMS",
      tag: "D1",
      description: "DUPLEX RECEPTACLE",
      manufacturer: null,
      model: null,
      sourceSheet: "AMS-E001",
      sourceIssue: "",
      emergency: false,
    },
    ...p,
  };
}

function rec(
  p: Partial<PageRecord> & { fileSha: string; page: number },
): PageRecord {
  return {
    fileName: `${p.fileSha}.pdf`,
    fileKind: "drawings",
    addendumNo: null,
    hasText: true,
    sheet: null,
    building: null,
    titleBlock: "09-02-2025 BID",
    title: null,
    kind: "unknown",
    indexSource: "text",
    tokens: [],
    excludedRegions: [],
    markers: [],
    schedule: null,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
    ...p,
  };
}
const tok = (str: string, x: number, y: number) => ({
  str,
  box: { x, y, w: 0.01, h: 0.01 },
});
const row = (tag: string, description: string): ScheduleRow => ({
  tag,
  description,
  manufacturer: "ACME",
  model: "M",
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});
const ci = (str: string, x: number, y: number, w = 0.01): CompactItem => [
  str,
  x,
  y,
  w,
  0.01,
];

// ─── 1. category, not "has a definition" ────────────────────────────────

describe("2B-1. electrical definitions are priced by their own category", () => {
  it("defined duplex receptacle → receptacle_duplex $24 / 0.4 h, no lighting package", () => {
    const [l] = applyCostBookRates([bidLine({})], book(), resolver);
    expect(l.costRef?.ref).toBe("lumen-historical-v1:receptacle_duplex");
    expect(l.materialRate).toBe(24);
    expect(l.laborHours).toBe(0.4);
    expect(l.awaitingQuote ?? null).toBeNull();
  });

  it("removal of the same device → demo_wiring_device $1 / 0.25 h", () => {
    const [l] = applyCostBookRates(
      [
        bidLine({
          scope: "remove",
          description: "Remove Existing Duplex Receptacle",
        }),
      ],
      book(),
      resolver,
    );
    expect(l.costRef?.ref).toBe("lumen-historical-v1:demo_wiring_device");
    expect(l.materialRate).toBe(1);
    expect(l.laborHours).toBe(0.25);
  });

  const pages = () => {
    const sha = "a".repeat(64);
    const legend = rec({
      fileSha: sha,
      page: 1,
      sheet: "E001",
      building: "AMS",
      title: "ELECTRICAL LEGEND AND SYMBOLS",
      kind: "legend",
      textItems: [],
      legendSymbols: [
        { tag: "D1", description: "DUPLEX RECEPTACLE", condition: "new" },
        {
          tag: "OS",
          description: "CEILING OCCUPANCY SENSOR",
          condition: "new",
        },
        {
          tag: "SD",
          description: "SMOKE DETECTOR (FIRE ALARM)",
          condition: "new",
        },
      ],
    });
    const plan = rec({
      fileSha: sha,
      page: 2,
      sheet: "E301",
      building: "AMS",
      title: "FIRST FLOOR POWER PLAN",
      kind: "other_electrical",
      textItems: [
        ci("D1", 0.3, 0.3),
        ci("OS", 0.4, 0.3),
        ci("SD", 0.5, 0.3),
        ci("FIRST FLOOR POWER PLAN", 0.4, 0.95, 0.2),
      ],
    });
    const sched = rec({
      fileSha: sha,
      page: 3,
      sheet: "E002",
      building: "AMS",
      title: "LIGHTING FIXTURE SCHEDULE",
      kind: "fixture_schedule",
      schedule: [row("F1", "LED TROFFER 2X4")],
    });
    const light = rec({
      fileSha: sha,
      page: 4,
      sheet: "E201",
      building: "AMS",
      title: "LIGHTING PLAN",
      kind: "lighting_plan",
      tokens: [tok("F1", 0.2, 0.2)],
      textItems: [ci("F1", 0.2, 0.2), ci("LIGHTING PLAN", 0.4, 0.95, 0.2)],
    });
    return [legend, plan, sched, light];
  };

  it("active bid builder → pricing: device, control, FA, fixture each get their own family", () => {
    const pg = pages();
    const lighting = buildLightingResult({
      files: [],
      pages: pg,
      projectName: "T",
    });
    const bid = buildBid({ files: [], pages: pg, lighting });
    const priced = applyCostBookRates(bid.lines, book(), resolver);
    const by = (re: RegExp) => priced.find((l) => re.test(l.description));
    expect(by(/Duplex Receptacle/)?.category).toBe("wiring_device");
    expect(by(/Duplex Receptacle/)?.costRef?.ref).toBe(
      "lumen-historical-v1:receptacle_duplex",
    );
    expect(by(/Occupancy Sensor/)?.costRef?.ref).toBe(
      "lumen-historical-v1:occupancy_sensor_ceiling",
    );
    expect(by(/Smoke Detector/)?.category).toBe("fire_alarm");
    expect(by(/Smoke Detector/)?.costRef?.ref).toBe(
      "lumen-historical-v1:fa_device",
    );
    const fixture = priced.find((l) => l.code === "F1");
    expect(fixture?.costRef?.ref).toBe("lumen-historical-v1:light_fixture");
    expect(fixture?.awaitingQuote?.package).toBe("lighting");
  });

  it("panel gear and genuine fixture removal keep compatible rates", () => {
    const [p, f] = applyCostBookRates(
      [
        bidLine({
          description: "Panelboard LP-1 225A",
          category: "gear",
          definition: null,
        }),
        bidLine({
          scope: "remove",
          description: "Remove Existing LED Troffer",
          category: "lighting_fixture",
        }),
      ],
      book(),
      resolver,
    );
    expect(p.costRef?.ref).toBe("lumen-historical-v1:panelboard@225");
    expect(f.costRef?.ref).toBe("lumen-historical-v1:demo_light_fixture");
  });
});

// ─── 2. custom company rates and versions ───────────────────────────────

const robot = (p: Partial<CompanyRate> = {}): CompanyRate => ({
  id: 77,
  rateKey: "custom:robot_controller",
  version: 1,
  seedKey: null,
  setCode: "lumen-historical-v1",
  description: "Robot Controller Installation",
  unitNormalized: "EA",
  system: "electrical",
  action: "install",
  family: "robot_controller",
  size: null,
  material: 123,
  laborHours: 2,
  author: "Estimator",
  effectiveDate: "2026-01-01",
  reason: "reviewed",
  supersededAt: null,
  projectId: null,
  ...p,
});
const req = (p: Partial<resolver.RateRequest> = {}): resolver.RateRequest => ({
  unit: "EA",
  system: "electrical",
  action: "install",
  family: "robot_controller",
  description: "Robot Controller Installation",
  asOf: "2026-12-17",
  projectId: 1,
  ...p,
});

describe("2B-2. custom company rates, dates and precedence", () => {
  it("an applicable custom entry is matchable with full provenance", () => {
    const r = resolver.resolveRate(req(), entries, [robot()]);
    expect(r.status).toBe("matched");
    expect(r.material).toBe(123);
    expect(r.laborHours).toBe(2);
    expect(r.ref).toBe("lumen-historical-v1:custom:robot_controller@v1");
    expect(r.reasons.join(" ")).toMatch(
      /company custom entry custom:robot_controller v1 by Estimator/,
    );
    expect(entries).toHaveLength(156);
  });

  it("description match also finds it; incompatible unit/action does not", () => {
    expect(
      resolver.resolveRate(req({ family: null }), entries, [robot()]).status,
    ).toBe("matched");
    expect(
      resolver.resolveRate(req({ unit: "FT" }), entries, [robot()]).status,
    ).toBe("missing");
    expect(
      resolver.resolveRate(req({ action: "remove" }), entries, [robot()])
        .status,
    ).toBe("missing");
  });

  it("a saved future replacement does not hide today's version; history picks the right one", () => {
    const v1 = robot({ supersededAt: "2026-12-10T00:00:00Z" });
    const v2 = robot({
      id: 78,
      version: 2,
      material: 150,
      effectiveDate: "2027-03-01",
    });
    expect(resolver.resolveRate(req(), entries, [v1, v2]).material).toBe(123);
    expect(
      resolver.resolveRate(req({ asOf: "2027-04-01" }), entries, [v1, v2])
        .material,
    ).toBe(150);
    expect(
      resolver.resolveRate(req({ asOf: "2025-06-01" }), entries, [v1, v2])
        .status,
    ).toBe("missing");
  });

  it("project-specific beats company-wide only for that project; explicit zero kept", () => {
    const co = robot();
    const proj = robot({
      id: 79,
      rateKey: "custom:robot_controller#p1",
      version: 1,
      material: 0,
      projectId: 1,
    });
    // Distinct identities for the same family → ambiguity is resolved by precedence of the seed override path;
    // for seed overrides project precedence is explicit:
    const seedCo: CompanyRate = {
      ...robot(),
      id: 80,
      rateKey: "co:receptacle_duplex",
      seedKey: "receptacle_duplex",
      family: "receptacle_duplex",
      material: 20,
      laborHours: 0.35,
    };
    const seedProj: CompanyRate = {
      ...seedCo,
      id: 81,
      rateKey: "co:receptacle_duplex#p1",
      material: 0,
      projectId: 1,
    };
    const dreq = req({
      family: "receptacle_duplex",
      description: "Duplex Receptacle",
    });
    expect(
      resolver.resolveRate(dreq, entries, [seedCo, seedProj]).material,
    ).toBe(0);
    expect(
      resolver.resolveRate({ ...dreq, projectId: 2 }, entries, [
        seedCo,
        seedProj,
      ]).material,
    ).toBe(20);
    expect(resolver.resolveRate(dreq, entries, []).material).toBe(24);
    void co;
    void proj;
  });
});

// ─── 3. readiness gates the complete bid ────────────────────────────────

const zero = (source = "explicit zero") => ({ value: 0, source });
const settings = (): EstimateSettings => ({
  projectName: "Synthetic 2B",
  addenda: "none",
  date: "2026-12-17",
  scopeLabel: "ELECTRICAL",
  laborRate: { value: 100, source: "test wage" },
  prevailingWage: { value: null, source: "n/a" },
  materialTax: zero(),
  laborTax: zero(),
  overhead: zero(),
  profit: zero(),
  profitBase: "direct",
  bond: zero(),
  allowance: zero(),
  mobilization: zero(),
  subcontracts: zero(),
  bidSecurity: zero(),
  supervisionPct: zero(),
  manLoad: { value: 1, source: "crew 1" },
  buildings: [
    {
      code: "AMS",
      tab: "Electrical - AMS",
      materialTab: "Material List - AMS",
      name: "AMS",
      address: "x",
      area: { value: 100, source: "test" },
    },
  ],
  alternates: [],
});
const eline = (p: Partial<EstimateLine>): EstimateLine => ({
  building: "AMS",
  scope: "BASE",
  section: "LIGHTING FIXTURES",
  dwg: "AMS-E201",
  detail: "",
  csi: "265100",
  description: "LED troffer install",
  qty: 1,
  unit: "EA",
  waste: 0,
  materialRate: 15,
  hoursPerUnit: 2,
  responsibility: "included",
  status: "priced",
  source: "test",
  ...p,
});
function baseBid(lines: EstimateLine[], st = settings()) {
  const sheets = buildEstimateSheets(lines, st);
  const rc = new Recalc(sheets);
  const recap = sheets[0];
  const r = recap.rows.findIndex(
    (x) => x[2]?.t === "s" && x[2].v === "BASE BID PRICE",
  );
  return { value: rc.value(recap.name, 4, r + 1), sheets };
}

describe("2B-3. missing quotes and unresolved scope block the final bid", () => {
  it("positive control: fully known BASE line gives $215", () => {
    expect(baseBid([eline({})]).value).toBe(215);
  });

  it("awaiting a lighting quote → final bid blank, priced portion $215 visible", () => {
    const lines = [
      eline({ awaitingQuote: { package: "lighting", budgetPerUnit: null } }),
    ];
    expect(baseBid(lines).value).toBe("");
    const sum = summarizeEstimate(lines, settings());
    expect(sum.baseBid).toBeNull();
    expect(sum.complete).toBe(false);
    expect(sum.pricedPortion).toBe(215);
    expect(sum.blockers.map((b) => b.kind)).toEqual(["quote"]);
    const rd = baseBid(lines).sheets.find((s) => s.name === "Readiness");
    expect(JSON.stringify(rd?.rows)).toMatch(
      /lighting package supply has no accepted vendor quote/,
    );
  });

  it("an unresolved-scope line blocks the complete bid; known BASE stays visible", () => {
    const lines = [
      eline({}),
      eline({
        scope: "UNRESOLVED",
        description: "Card reader",
        materialRate: 30,
        hoursPerUnit: 1,
      }),
    ];
    expect(baseBid(lines).value).toBe("");
    const sum = summarizeEstimate(lines, settings());
    expect(sum.pricedPortion).toBe(215);
    expect(sum.blockers.some((b) => b.kind === "scope")).toBe(true);
  });

  it("result blockers (coverage/system) from the bid also blank the final bid", () => {
    const st = {
      ...settings(),
      blockers: [
        {
          kind: "system" as const,
          building: null,
          message: "fire alarm not counted",
          source: null,
        },
      ],
    };
    expect(baseBid([eline({})], st).value).toBe("");
  });

  it("a QUOTE substring in notes no longer changes responsibility", () => {
    const [e] = estimateLinesFromBid({
      lines: [bidLine({ notes: ["Contractor to QUOTE separately"] })],
    } as never);
    expect(e.responsibility).toBe("included");
  });
});

// ─── 4. enlarged instances ──────────────────────────────────────────────

function enlargedPkg(decisions: TakeoffDecision[] = []) {
  const sha = "f".repeat(64);
  return buildLightingResult({
    files: [],
    projectName: "T",
    decisions,
    pages: [
      rec({
        fileSha: sha,
        page: 1,
        sheet: "E002",
        building: "AMS",
        title: "LIGHTING FIXTURE SCHEDULE",
        kind: "fixture_schedule",
        schedule: [row("F1", "LED TROFFER"), row("F2", "DOWNLIGHT")],
      }),
      rec({
        fileSha: sha,
        page: 2,
        sheet: "E201",
        building: "AMS",
        title: "LIGHTING PLAN AREA A",
        kind: "lighting_plan",
        tokens: [tok("F1", 0.2, 0.2)],
      }),
      rec({
        fileSha: sha,
        page: 3,
        sheet: "E701",
        building: "AMS",
        title: "ENLARGED LIGHTING PLAN AREA A",
        kind: "enlarged_plan",
        tokens: [tok("F1", 0.3, 0.3), tok("F1", 0.6, 0.6), tok("F2", 0.7, 0.3)],
      }),
    ],
  });
}
const qtyOf = (r: ReturnType<typeof buildLightingResult>, tag: string) =>
  r.lines.find((l) => l.kind === "new" && l.definition?.tag === tag)?.qty;

describe("2B-4. enlarged views are matched instance by instance", () => {
  it("before: region+type said 1; now unproven overlap is ambiguous, never confirmed 1", () => {
    const r = enlargedPkg();
    expect(qtyOf(r, "F1")).toBeNull();
    expect(
      r.observations?.find((o) => o.kind === "ambiguous_view")?.why,
    ).toMatch(/between 2 and 3/);
    expect(qtyOf(r, "F2")).toBe(1); // different type, enlarged only
  });

  it("with a saved view link: one repeated + one additional instance = 2", () => {
    // Enlarged (0.2..0.8) → main (0.17875..0.32875): the enlarged F1 at 0.305 lands on the main F1 at 0.205.
    const link: TakeoffDecision = {
      id: "v1",
      kind: "link_view",
      subject: "E701",
      choice: { fileSha: "f".repeat(64), page: 3 },
      candidateSet: "",
      reason: "key plan",
      actor: "QA",
      at: "2026-12-17T00:00:00Z",
      link: {
        enlargedSheet: "AMS-E701",
        mainSheet: "AMS-E201",
        enlargedRect: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
        mainRect: { x: 0.17875, y: 0.17875, w: 0.15, h: 0.15 },
        enlargedSource: src(3, "AMS-E701"),
        mainSource: src(2, "AMS-E201"),
        geometryVersion: 1,
      },
    };
    const r = enlargedPkg([link]);
    expect(qtyOf(r, "F1")).toBe(2);
    expect(
      r.observations?.some(
        (o) => o.kind === "duplicate_view" && o.tag === "F1" && o.qty === 1,
      ),
    ).toBe(true);
    expect(
      r.observations?.some((o) => o.kind === "linked_extra" && o.qty === 1),
    ).toBe(true);
    expect(r.decisions?.applied.map((d) => d.id)).toEqual(["v1"]);
  });

  const src = (page: number, sheet: string, fileSha = "f".repeat(64)) => ({
    fileSha,
    page,
    building: "AMS",
    sheet,
    version: null,
  });
  const linkTo = (
    enlargedSource: ReturnType<typeof src>,
    mainSource: ReturnType<typeof src>,
    extra: Partial<NonNullable<TakeoffDecision["link"]>> = {},
  ): TakeoffDecision => ({
    id: "v2",
    kind: "link_view",
    subject: "E701",
    choice: { fileSha: enlargedSource.fileSha, page: enlargedSource.page },
    candidateSet: "",
    reason: "key plan",
    actor: "QA",
    at: "2026-12-17T00:00:00Z",
    link: {
      enlargedSheet: "AMS-E701",
      mainSheet: "AMS-E201",
      enlargedRect: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
      mainRect: { x: 0.17875, y: 0.17875, w: 0.15, h: 0.15 },
      enlargedSource,
      mainSource,
      geometryVersion: 1,
      ...extra,
    },
  });

  it("a link to a replaced enlarged page (same label, other source) is stale and confirms nothing", () => {
    const r = enlargedPkg([
      linkTo(src(3, "AMS-E701", "9".repeat(64)), src(2, "AMS-E201")),
    ]);
    expect(qtyOf(r, "F1")).toBeNull();
    expect(r.decisions?.stale).toHaveLength(1);
    expect(
      r.flags.some(
        (f) => f.topic === "Stale view link" && f.severity === "blocker",
      ),
    ).toBe(true);
  });

  it("a link to a replaced main page is stale too", () => {
    const r = enlargedPkg([linkTo(src(3, "AMS-E701"), src(9, "AMS-E201"))]);
    expect(qtyOf(r, "F1")).toBeNull();
    expect(r.decisions?.stale).toHaveLength(1);
  });

  it("a legacy label-only link requires reconfirmation", () => {
    const d = linkTo(src(3, "AMS-E701"), src(2, "AMS-E201"));
    if (d.link) {
      d.link.enlargedSource = undefined;
      d.link.mainSource = undefined;
    }
    const r = enlargedPkg([d]);
    expect(qtyOf(r, "F1")).toBeNull();
    expect(r.flags.find((f) => f.topic === "Stale view link")?.message).toMatch(
      /exact source/,
    );
  });

  it("a newer link supersedes an older one; both stay recorded", () => {
    const old = linkTo(src(3, "AMS-E701", "9".repeat(64)), src(2, "AMS-E201"));
    old.id = "old";
    const r = enlargedPkg([
      old,
      linkTo(src(3, "AMS-E701"), src(2, "AMS-E201")),
    ]);
    expect(qtyOf(r, "F1")).toBe(2);
  });
});

// ─── 5. view scope on regular counts ────────────────────────────────────

describe("2B-5. counted fixtures carry their view's BASE/alternate scope", () => {
  const sha = "c".repeat(64);
  const sched = rec({
    fileSha: sha,
    page: 1,
    sheet: "E002",
    building: "AMS",
    title: "LIGHTING FIXTURE SCHEDULE",
    kind: "fixture_schedule",
    schedule: [row("F1", "LED TROFFER")],
  });

  it("a lighting page titled ALT EC-1 gives an EC-1 line, not BASE", () => {
    const pg = [
      sched,
      rec({
        fileSha: sha,
        page: 2,
        sheet: "E202",
        building: "AMS",
        title: "LIGHTING PLAN - ALT EC-1",
        kind: "lighting_plan",
        tokens: [tok("F1", 0.3, 0.3)],
        textItems: [
          ci("F1", 0.3, 0.3),
          ci("LIGHTING PLAN - ALT EC-1", 0.25, 0.6, 0.2),
        ],
      }),
    ];
    const lighting = buildLightingResult({
      files: [],
      pages: pg,
      projectName: "T",
    });
    const est = estimateLinesFromBid(
      buildBid({ files: [], pages: pg, lighting }),
    );
    const f1 = est.filter((e) => /troffer/i.test(e.description));
    expect(f1.map((e) => e.scope)).toEqual(["EC-1"]);
  });

  it("mixed BASE / EC-1 / EC-2 views with repeated tags stay separate lines", () => {
    const pg = [
      sched,
      rec({
        fileSha: sha,
        page: 2,
        sheet: "E203",
        building: "AMS",
        title: "LIGHTING PLAN",
        kind: "lighting_plan",
        tokens: [
          tok("F1", 0.1, 0.2),
          tok("F1", 0.15, 0.2),
          tok("F1", 0.45, 0.2),
          tok("F1", 0.8, 0.2),
        ],
        textItems: [
          ci("F1", 0.1, 0.2),
          ci("F1", 0.15, 0.2),
          ci("F1", 0.45, 0.2),
          ci("F1", 0.8, 0.2),
          ci("LIGHTING PLAN - BASE BID", 0.05, 0.4, 0.2),
          ci("ENLARGED PLAN - ALT EC-1", 0.4, 0.4, 0.2),
          ci("ENLARGED PLAN - ALT EC-2", 0.75, 0.4, 0.2),
        ],
      }),
    ];
    const lighting = buildLightingResult({
      files: [],
      pages: pg,
      projectName: "T",
    });
    const bid = buildBid({ files: [], pages: pg, lighting });
    const est = estimateLinesFromBid(bid).filter((e) =>
      /troffer/i.test(e.description),
    );
    const byScope = Object.fromEntries(est.map((e) => [e.scope, e.qty]));
    expect(byScope).toEqual({ BASE: 2, "EC-1": 1, "EC-2": 1 });
    const ids = bid.lines.filter((l) => l.code === "F1").map((l) => l.id);
    expect(new Set(ids).size).toBe(3);
  });
});

// ─── 6. accounting vs reading ───────────────────────────────────────────

describe("2B-6. an unread page is accounted for but not adequately read", () => {
  it("vision timeout + unread area → accounted, but not complete, with a problem", () => {
    const sha = "d".repeat(64);
    const f: PackageFile = {
      path: "x.pdf",
      name: "x.pdf",
      sha256: sha,
      size: 1,
      kind: "drawings",
      reason: null,
      addendumNo: null,
      pageCount: 1,
      pagesDone: 1,
      storageKey: "",
      chunks: 1,
      duplicates: [],
    };
    const p = rec({
      fileSha: sha,
      page: 1,
      sheet: "E101",
      building: "AMS",
      kind: "lighting_plan",
      title: "LIGHTING PLAN",
      visionComplete: false,
      visionUnread: ["East side not legible"],
      visionError: "timeout",
    });
    const cov = packageCoverage([f], [p], []);
    expect(cov.accountingComplete).toBe(true);
    expect(cov.complete).toBe(false);
    expect(cov.extraction.pages[0].status).toBe("failed");
    expect(cov.extraction.problems.join(" ")).toMatch(/timeout/);
  });

  it("scanned or unclassified pages that may hold scope are unread, not complete", () => {
    const sha = "e".repeat(64);
    const f: PackageFile = {
      path: "y.pdf",
      name: "y.pdf",
      sha256: sha,
      size: 1,
      kind: "drawings",
      reason: null,
      addendumNo: null,
      pageCount: 2,
      pagesDone: 2,
      storageKey: "",
      chunks: 1,
      duplicates: [],
    };
    const cov = packageCoverage(
      [f],
      [
        rec({ fileSha: sha, page: 1, hasText: false }),
        rec({
          fileSha: sha,
          page: 2,
          sheet: "FA101",
          building: "AMS",
          kind: "other_electrical",
          coverage: {
            grid: 6,
            cells: "",
            graphicOnly: 4,
            visionNeeded: true,
            reasons: [],
          },
        }),
      ],
      [],
    );
    expect(cov.complete).toBe(false);
    expect(cov.extraction.pages.map((x) => x.status)).toEqual([
      "unread",
      "unread",
    ]);
  });
});

describe("2B-6b. selected systems: dedicated FA sheets are read; exclusions need reasons", () => {
  const sha = "9".repeat(64);
  const pg = () => [
    rec({
      fileSha: sha,
      page: 1,
      sheet: "E001",
      building: "AMS",
      title: "ELECTRICAL LEGEND AND SYMBOLS",
      kind: "legend",
      textItems: [],
      legendSymbols: [
        {
          tag: "SD",
          description: "SMOKE DETECTOR (FIRE ALARM)",
          condition: "new",
        },
      ],
    }),
    rec({
      fileSha: sha,
      page: 2,
      sheet: "FA101",
      building: "AMS",
      title: "FIRE ALARM PLAN",
      kind: "other_electrical",
      textItems: [
        ci("SD", 0.3, 0.3),
        ci("SD", 0.5, 0.3),
        ci("FIRE ALARM PLAN", 0.4, 0.95, 0.2),
      ],
    }),
    rec({
      fileSha: sha,
      page: 3,
      sheet: "E-SEC-1",
      building: "AMS",
      title: "SECURITY PLAN",
      kind: "other_electrical",
      textItems: [
        ci("CARD READER", 0.3, 0.3, 0.1),
        ci("SECURITY PLAN", 0.4, 0.95, 0.2),
      ],
    }),
  ];

  it("a dedicated FA sheet is counted and the fire-alarm system is processed", () => {
    const pages = pg();
    const lighting = buildLightingResult({
      files: [],
      pages,
      projectName: "T",
    });
    const bid = buildBid({ files: [], pages, lighting });
    const sd = bid.lines.find((l) => /Smoke Detector/.test(l.description));
    expect(sd?.qty).toBe(2);
    expect(sd?.category).toBe("fire_alarm");
    expect(bid.systems?.find((s) => s.system === "fire_alarm")?.status).toBe(
      "processed",
    );
    // Security content with no counted devices stays incomplete → blocker.
    expect(bid.systems?.find((s) => s.system === "security")?.status).toBe(
      "incomplete",
    );
    expect(
      bid.blockers?.some(
        (b) => b.kind === "system" && /security/.test(b.message),
      ),
    ).toBe(true);
  });

  it("an explicit exclusion with a reason is recorded and does not block", () => {
    const pages = pg();
    const lighting = buildLightingResult({
      files: [],
      pages,
      projectName: "T",
    });
    const bid = buildBid({
      files: [],
      pages,
      lighting,
      systemScope: [
        { system: "electrical", included: true, reason: null },
        { system: "fire_alarm", included: true, reason: null },
        {
          system: "security",
          included: false,
          reason: "Security by owner's vendor (Spec 281000)",
        },
      ],
    });
    const sec = bid.systems?.find((s) => s.system === "security");
    expect(sec?.status).toBe("excluded");
    expect(sec?.why).toMatch(/owner's vendor/);
    expect(bid.blockers?.some((b) => b.kind === "system")).toBe(false);
  });
});
