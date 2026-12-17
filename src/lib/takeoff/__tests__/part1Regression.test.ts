/**
 * Part 1 regressions on synthetic page records: building-specific product
 * identity, relocation correspondence, duplicate sheet issues, the settings
 * contract and system classification. No original PDF is used.
 */
import { describe, expect, it } from "vitest";
import { buildBid } from "../bid/build";
import type { BidLine } from "../bid/types";
import {
  classifyLine,
  estimateLinesFromBid,
  estimateSettingsFromBid,
} from "../est/fromBid";
import { recap } from "../est/pricing";
import {
  adaptSettings,
  applySettingsPatch,
  defaultTakeoffSettings,
} from "../est/settingsContract";
import {
  type EstimateLine,
  type EstimateSettings,
  summarizeEstimate,
  writeEstimateWorkbook,
} from "../est/workbook";
import { buildLightingResult } from "../lighting/build";
import {
  DEFAULT_LIGHTING_SETTINGS,
  type PackageFile,
  type PageRecord,
  type ScheduleRow,
  type SheetKind,
  type TakeoffDecision,
} from "../lighting/types";

const box = (x: number, y: number) => ({ x, y, w: 0.01, h: 0.01 });

function page(p: {
  sha: string;
  page: number;
  sheet: string;
  building: string | null;
  kind: SheetKind;
  title: string;
  tokens?: [string, number, number][];
  schedule?: ScheduleRow[];
  titleBlock?: string;
}): PageRecord {
  return {
    fileSha: p.sha,
    fileName: `${p.sha}.pdf`,
    fileKind: "drawings",
    addendumNo: null,
    page: p.page,
    hasText: true,
    sheet: p.sheet,
    building: p.building,
    titleBlock: p.titleBlock ?? "09-02-2025 BID",
    title: p.title,
    kind: p.kind,
    indexSource: "text",
    tokens: (p.tokens ?? []).map(([str, x, y]) => ({ str, box: box(x, y) })),
    excludedRegions: [],
    markers: [],
    schedule: p.schedule ?? null,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
  };
}

const row = (tag: string, description: string, model: string): ScheduleRow => ({
  tag,
  description,
  manufacturer: "ACME",
  model,
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});

const files: PackageFile[] = [];
const build = (pages: PageRecord[], decisions: TakeoffDecision[] = []) =>
  buildLightingResult({ files, pages, projectName: "Test", decisions });

function twoSchools(extra: PageRecord[] = []) {
  return [
    page({
      sha: "a",
      page: 1,
      sheet: "E002",
      building: "AMS",
      kind: "fixture_schedule",
      title: "LIGHTING FIXTURE SCHEDULE",
      schedule: [
        row("F1", "LED TROFFER 2X4", "MODEL-A"),
        row("F2", "LED STRIP", "MODEL-S"),
      ],
    }),
    page({
      sha: "a",
      page: 2,
      sheet: "E101",
      building: "AMS",
      kind: "lighting_plan",
      title: "LIGHTING PLAN",
      tokens: [["F1", 0.1, 0.1]],
    }),
    page({
      sha: "c",
      page: 1,
      sheet: "E002",
      building: "CRES",
      kind: "fixture_schedule",
      title: "LIGHTING FIXTURE SCHEDULE",
      schedule: [
        row("F1", "LED DOWNLIGHT 6IN", "MODEL-B"),
        row("F2", "LED STRIP", "MODEL-S"),
      ],
    }),
    page({
      sha: "c",
      page: 2,
      sheet: "E101",
      building: "CRES",
      kind: "lighting_plan",
      title: "LIGHTING PLAN",
      tokens: [["F1", 0.1, 0.1]],
    }),
    ...extra,
  ];
}

describe("A. building-specific definitions", () => {
  it("AMS F1 troffer and CRES F1 downlight stay two products, one each", () => {
    const r = build(twoSchools());
    const f1 = r.fixtureTypes.filter((t) => t.tag === "F1");
    expect(f1).toHaveLength(2);
    const news = r.lines.filter(
      (l) => l.kind === "new" && l.definition?.tag === "F1",
    );
    expect(news).toHaveLength(2);
    const ams = news.find((l) => l.building === "AMS");
    const cres = news.find((l) => l.building === "CRES");
    expect(ams?.qty).toBe(1);
    expect(cres?.qty).toBe(1);
    expect(ams?.definition?.model).toBe("MODEL-A");
    expect(ams?.description).toMatch(/troffer/i);
    expect(cres?.definition?.model).toBe("MODEL-B");
    expect(cres?.description).toMatch(/downlight/i);
  });

  it("keeps different rates attached to the right product through bid, estimate and export", () => {
    const pages = twoSchools();
    const lighting = build(pages);
    const bid = buildBid({ files, pages, lighting });
    const f1 = bid.lines.filter((l) => l.definition?.tag === "F1");
    expect(f1).toHaveLength(2);
    for (const l of f1) {
      l.materialRate = l.definition?.model === "MODEL-A" ? 111 : 222;
      l.laborHours = 1;
    }
    const est = estimateLinesFromBid(bid).filter((l) =>
      l.definitionKey?.includes("|F1|"),
    );
    expect(est).toHaveLength(2);
    expect(est.find((l) => l.building === "AMS")).toMatchObject({
      model: "MODEL-A",
      materialRate: 111,
      qty: 1,
    });
    expect(est.find((l) => l.building === "CRES")).toMatchObject({
      model: "MODEL-B",
      materialRate: 222,
      qty: 1,
    });
    const { sheets } = writeEstimateWorkbook(
      est,
      estimateSettingsFromBid(bid, {}, []),
    );
    const rowWith = (tab: string, text: RegExp) =>
      sheets
        .find((s) => s.name === tab)
        ?.rows.find((r) =>
          r.some((c) => c?.t === "s" && text.test(String(c.v))),
        );
    const amsRow = rowWith("Electrical - AMS", /troffer/i);
    const cresRow = rowWith("Electrical - Cres", /downlight/i);
    expect(amsRow?.some((c) => c?.t === "n" && c.v === 111)).toBe(true);
    expect(cresRow?.some((c) => c?.t === "n" && c.v === 222)).toBe(true);
    expect(rowWith("Electrical - AMS", /downlight/i)).toBeUndefined();
  });

  it("an unknown-building plan does not borrow a building's definition", () => {
    const r = build(
      twoSchools([
        page({
          sha: "u",
          page: 1,
          sheet: "E103",
          building: null,
          kind: "lighting_plan",
          title: "LIGHTING PLAN",
          tokens: [["F1", 0.2, 0.2]],
        }),
      ]),
    );
    const g = r.groups.find((x) => x.sheet === "E103");
    expect(g?.definitionKey).toBeNull();
    expect(r.flags.some((f) => f.topic === "Definition unresolved")).toBe(true);
    const unresolvedLine = r.lines.find(
      (l) => l.kind === "new" && l.building === null,
    );
    expect(unresolvedLine?.definition).toBeNull();
  });
});

describe("B. relocation correspondence", () => {
  const erl = (x: number, y: number): [string, number, number][] => [
    ["F2", x, y],
    ["ERL", x + 0.012, y],
  ];
  it("an AMS removal/reinstall does not suppress a separate CRES reinstall", () => {
    const r = build(
      twoSchools([
        page({
          sha: "a",
          page: 3,
          sheet: "ED101",
          building: "AMS",
          kind: "removal_plan",
          title: "REMOVALS PLAN",
          tokens: erl(0.3, 0.3),
        }),
        page({
          sha: "c",
          page: 3,
          sheet: "E102",
          building: "CRES",
          kind: "lighting_plan",
          title: "LIGHTING PLAN",
          tokens: erl(0.3, 0.3),
        }),
      ]),
    );
    const re = r.lines.filter((l) => l.kind === "reinstall");
    expect(re.find((l) => l.building === "AMS")?.qty).toBe(1);
    expect(re.find((l) => l.building === "CRES")?.qty).toBe(1);
  });

  it("two linked views of one operation in one building count once, with source and destination", () => {
    const r = build(
      twoSchools([
        page({
          sha: "a",
          page: 3,
          sheet: "ED101",
          building: "AMS",
          kind: "removal_plan",
          title: "REMOVALS PLAN",
          tokens: erl(0.3, 0.3),
        }),
        page({
          sha: "a",
          page: 4,
          sheet: "E102",
          building: "AMS",
          kind: "lighting_plan",
          title: "LIGHTING PLAN",
          tokens: erl(0.3, 0.3),
        }),
      ]),
    );
    expect(
      r.lines.find((l) => l.kind === "reinstall" && l.building === "AMS")?.qty,
    ).toBe(1);
    const op = r.operations?.find((o) => o.decision === "merged");
    expect(op?.source?.sheet).toBe("AMS-ED101");
    expect(op?.destination?.sheet).toBe("AMS-E102");
    expect(op?.evidence).toMatch(/position/);
  });

  it("uncertain correspondence keeps both and asks for review", () => {
    const r = build(
      twoSchools([
        page({
          sha: "a",
          page: 3,
          sheet: "ED101",
          building: "AMS",
          kind: "removal_plan",
          title: "REMOVALS PLAN",
          tokens: erl(0.3, 0.3),
        }),
        page({
          sha: "a",
          page: 4,
          sheet: "E102",
          building: "AMS",
          kind: "lighting_plan",
          title: "LIGHTING PLAN",
          tokens: erl(0.7, 0.7),
        }),
      ]),
    );
    expect(
      r.lines.find((l) => l.kind === "reinstall" && l.building === "AMS")?.qty,
    ).toBe(2);
    expect(
      r.operations?.some((o) => o.decision === "kept_both_uncertain"),
    ).toBe(true);
    expect(
      r.flags.some((f) => f.topic === "Possible duplicate relocation"),
    ).toBe(true);
  });
});

describe("C. duplicate sheet issues", () => {
  const dupes = () =>
    twoSchools([
      page({
        sha: "x",
        page: 9,
        sheet: "E101",
        building: "AMS",
        kind: "lighting_plan",
        title: "LIGHTING PLAN",
        tokens: [
          ["F1", 0.1, 0.1],
          ["F9", 0.5, 0.5],
        ],
        titleBlock: "09-02-2025 BID\nLICENSE EXP. DATE: 02/28/2027",
      }),
    ]);

  it("two unresolved copies never produce a confirmed quantity of two", () => {
    const r = build(dupes());
    const ams = r.sheets.filter((s) => s.sheet === "AMS-E101");
    expect(ams.map((s) => s.status).sort()).toEqual([
      "unresolved",
      "unresolved",
    ]);
    const line = r.lines.find(
      (l) =>
        l.kind === "new" && l.building === "AMS" && l.definition?.tag === "F1",
    );
    expect(line?.qty).toBeNull();
    expect(line?.flag).toMatch(/unknown/i);
    // CRES-E101 is a different drawing and stays counted.
    expect(r.sheets.find((s) => s.sheet === "CRES-E101")?.status).toBe(
      "current",
    );
    expect(
      r.lines.find(
        (l) =>
          l.kind === "new" &&
          l.building === "CRES" &&
          l.definition?.tag === "F1",
      )?.qty,
    ).toBe(1);
  });

  it("a persisted selection survives reload/rebuild and gives one count; changed evidence makes it stale", () => {
    const first = build(dupes());
    const target = first.sheets.find(
      (s) => s.sheet === "AMS-E101" && s.fileSha === "a",
    );
    if (!target?.issueKey || !target.candidateSet)
      throw new Error("no candidate");
    const decision: TakeoffDecision = {
      id: "d1",
      kind: "select_sheet_issue",
      subject: target.issueKey,
      choice: { fileSha: "a", page: 2 },
      candidateSet: target.candidateSet,
      reason: "Confirmed with architect",
      actor: "QA",
      at: "2026-12-16T00:00:00.000Z",
    };
    const stored = JSON.parse(JSON.stringify([decision])) as TakeoffDecision[];
    for (let i = 0; i < 2; i++) {
      const r = build(dupes(), stored);
      const line = r.lines.find(
        (l) =>
          l.kind === "new" &&
          l.building === "AMS" &&
          l.definition?.tag === "F1",
      );
      expect(line?.qty).toBe(1);
      expect(r.decisions?.applied).toHaveLength(1);
      expect(
        r.sheets.find((s) => s.sheet === "AMS-E101" && s.fileSha === "x")
          ?.status,
      ).toBe("superseded");
    }
    const changed = [
      ...dupes(),
      page({
        sha: "y",
        page: 1,
        sheet: "E101",
        building: "AMS",
        kind: "lighting_plan",
        title: "LIGHTING PLAN",
        tokens: [["F2", 0.4, 0.4]],
      }),
    ];
    const r = build(changed, stored);
    expect(r.decisions?.stale).toHaveLength(1);
    expect(r.flags.some((f) => f.topic === "Stale decision")).toBe(true);
  });

  it("the same source page supplied twice is reconciled with recorded evidence", () => {
    const r = build(
      twoSchools([
        page({
          sha: "a",
          page: 2,
          sheet: "E101",
          building: "AMS",
          kind: "lighting_plan",
          title: "LIGHTING PLAN",
          tokens: [["F1", 0.1, 0.1]],
        }),
      ]),
    );
    const current = r.sheets.filter(
      (s) => s.sheet === "AMS-E101" && s.status === "current",
    );
    expect(current).toHaveLength(1);
    expect(current[0].revisionReason).toMatch(/same source page/);
    expect(
      r.lines.find((l) => l.building === "AMS" && l.definition?.tag === "F1")
        ?.qty,
    ).toBe(1);
  });
});

describe("D. one settings contract", () => {
  it("saves 25% / 20% / 3.65% once, reads them back after reload, rebuild and export", () => {
    const saved = applySettingsPatch(
      defaultTakeoffSettings(),
      {
        values: {
          overhead: 0.25,
          profit: 0.2,
          bond: 0.0365,
          materialTax: 0,
          laborRate: 95,
        },
        profitBase: "direct",
        confirm: [
          "overhead",
          "profit",
          "bond",
          "materialTax",
          "laborRate",
          "profitBase",
        ],
      },
      "Estimator QA",
      "2026-12-16T10:00:00.000Z",
    );
    const reloaded = adaptSettings(JSON.parse(JSON.stringify(saved)));
    expect(reloaded.values.overhead).toMatchObject({
      value: 0.25,
      source: "estimator_confirmed",
      actor: "Estimator QA",
    });
    expect(reloaded.values.materialTax.value).toBe(0);
    expect(reloaded.values.laborTax.value).toBeNull();
    const bid = buildBid({
      files,
      pages: twoSchools(),
      lighting: build(twoSchools()),
    });
    const st = estimateSettingsFromBid(
      bid,
      JSON.parse(JSON.stringify(reloaded)),
      [],
    );
    expect(st.overhead.value).toBe(0.25);
    expect(st.profit.value).toBe(0.2);
    expect(st.bond.value).toBe(0.0365);
    expect(st.materialTax.value).toBe(0);
    expect(st.profitBase).toBe("direct");
    expect(st.overhead.source).toMatch(/estimator confirmed \(Estimator QA/);
  });

  it("stored defaults are proposals, never confirmed, and not used as estimator values", () => {
    const fresh = adaptSettings(
      JSON.parse(JSON.stringify(defaultTakeoffSettings())),
    );
    expect(fresh.values.overhead.source).toBe("proposed_default");
    const legacy = adaptSettings(DEFAULT_LIGHTING_SETTINGS);
    expect(legacy.values.overhead.source).toBe("proposed_default");
    const bid = buildBid({
      files,
      pages: twoSchools(),
      lighting: build(twoSchools()),
    });
    const st = estimateSettingsFromBid(bid, DEFAULT_LIGHTING_SETTINGS, []);
    expect(st.overhead.value).toBeNull();
    expect(st.overhead.source).toMatch(/not confirmed/);
    expect(st.overhead.source).not.toMatch(/estimator confirmed/);
  });

  it("legacy conflicts are visible and unknown provenance says so", () => {
    const conflict = adaptSettings({
      overheadPct: 0.25,
      estimate: { overhead: 30 },
    });
    expect(conflict.values.overhead.value).toBeNull();
    expect(conflict.conflicts.find((c) => c.key === "overhead")?.note).toMatch(
      /25%.*30%/,
    );
    const unknown = adaptSettings({ overheadPct: 0.3, profitBase: "total" });
    expect(unknown.values.overhead).toMatchObject({
      value: 0.3,
      source: "legacy_unknown",
    });
    expect(unknown.values.overhead.note).toMatch(/source unknown/);
    expect(unknown.profitBase.value).toBe("direct");
    const merged = adaptSettings({ estimate: { overhead: 25, bond: 3.65 } });
    expect(merged.values.overhead.value).toBeCloseTo(0.25, 12);
    expect(merged.values.bond.value).toBeCloseTo(0.0365, 12);
  });

  it("refuses unknown keys and out-of-range percents server-side", () => {
    expect(() =>
      applySettingsPatch(
        defaultTakeoffSettings(),
        { values: { nope: 1 } as never },
        null,
      ),
    ).toThrow(/Unknown/);
    expect(() =>
      applySettingsPatch(
        defaultTakeoffSettings(),
        { values: { overhead: 25 } },
        null,
      ),
    ).toThrow(/500%/);
  });
});

describe("E. profit bases: screen, server and workbook agree", () => {
  const line: EstimateLine = {
    building: "AMS",
    scope: "BASE",
    section: "LIGHTING FIXTURES",
    dwg: "AMS-E101",
    detail: "",
    csi: "265100",
    description: "Test fixture",
    qty: 10,
    unit: "EA",
    waste: 0,
    materialRate: 100,
    hoursPerUnit: 1,
    responsibility: "included",
    status: "priced",
    source: "test",
  };
  const v = (value: number | null) => ({ value, source: "test" });
  const settings = (
    profitBase: "direct" | "direct_plus_overhead",
    bond: number | null,
  ): EstimateSettings => ({
    projectName: "T",
    addenda: "none",
    date: "2026-12-16",
    scopeLabel: "E",
    laborRate: v(100),
    materialTax: v(0),
    laborTax: v(0),
    overhead: v(0.25),
    profit: v(0.2),
    profitBase,
    bond: v(bond),
    allowance: v(0),
    mobilization: v(0),
    subcontracts: v(0),
    bidSecurity: v(0),
    supervisionPct: v(0),
    manLoad: v(1),
    prevailingWage: v(null),
    buildings: [
      {
        code: "AMS",
        tab: "Electrical - AMS",
        materialTab: "Material List - AMS",
        name: "AMS",
        address: "x",
        area: v(null),
      },
    ],
    alternates: [],
  });
  const policy = (profitBase: "direct" | "direct_plus_overhead") => ({
    materialTax: 0,
    laborTax: 0,
    overhead: 0.25,
    profit: 0.2,
    profitBase,
    bond: 0.0365,
    allowance: 0,
    mobilization: 0,
    subcontracts: 0,
    bidSecurity: 0,
    sources: {},
  });
  it.each([
    ["direct", 2900, 3005.85],
    ["direct_plus_overhead", 3000, 3109.5],
  ] as const)("profit on %s", (base, withOhp, baseBid) => {
    const s = summarizeEstimate([line], settings(base, 0.0365));
    const server = recap(1000, 1000, policy(base));
    expect(server.withOhp).toBeCloseTo(withOhp, 6);
    expect(server.baseBid).toBeCloseTo(baseBid, 6);
    expect(
      s.rows.find((r) => r.label === "TOTAL COST WITH OVERHEADS + PROFIT")
        ?.value,
    ).toBeCloseTo(withOhp, 6);
    expect(s.baseBid).toBeCloseTo(baseBid, 6);
  });
  it("a missing bond leaves the base bid incomplete and shows the priced portion", () => {
    const s = summarizeEstimate([line], settings("direct", null));
    expect(s.baseBid).toBeNull();
    expect(s.pricedPortion).toBe(2000);
    expect(s.missingInputs).toContain("bond");
  });
  it("an unpriced line blanks the totals but the priced portion matches the workbook's priced-portion cells", () => {
    const unpriced: EstimateLine = {
      ...line,
      description: "Unpriced fixture",
      materialRate: null,
      hoursPerUnit: null,
      status: "NO RATE",
    };
    const st = settings("direct", 0.0365);
    const s = summarizeEstimate([line, unpriced], st);
    expect(s.baseBid).toBeNull();
    expect(
      s.rows.find((r) => r.label === "TOTAL MATERIAL COST")?.value,
    ).toBeNull();
    expect(s.pricedPortion).toBe(2000);
    const { sheets } = writeEstimateWorkbook([line, unpriced], st);
    let mat = 0;
    let lab = 0;
    for (const sh of sheets.slice(1))
      for (const r of sh.rows) {
        const lbl = r[4];
        if (lbl?.t !== "s") continue;
        const cell = (i: number) => {
          const c = r[i];
          return c?.t === "f" && typeof c.cached === "number" ? c.cached : 0;
        };
        if (lbl.v === "TOTAL MATERIAL COST (priced portion)") mat += cell(10);
        if (lbl.v === "TOTAL LABOR COST (priced portion)") lab += cell(14);
      }
    expect(mat + lab).toBeCloseTo(s.pricedPortion ?? -1, 6);
  });
});

describe("F. classification", () => {
  const c = (description: string, extra: Partial<BidLine> = {}) =>
    classifyLine({
      trade: "electrical",
      scope: "new",
      unit: "EA",
      description,
      ...extra,
    });
  it("discriminates systems and leaves ambiguity unresolved", () => {
    expect(c("CAT6 Wireless Access Point").section).toBe("LOW VOLTAGE SYSTEM");
    expect(c("Card access reader").section).toBe("SECURITY SYSTEM");
    expect(c("150 kW diesel generator with ATS").section).toBe("EQUIPMENT");
    expect(c("Temporary generator rental for phasing").section).toBe(
      "TEMPORARY POWER ALLOWANCES",
    );
    expect(c("Occupancy sensor, ceiling").section).toBe("LIGHTING CONTROLS");
    expect(c("Single pole switch 20A").section).toBe("WIRING DEVICES");
    expect(c("Switch").resolved).toBe(false);
    expect(c("Access panel").resolved).toBe(false);
    expect(c("Wireless access point", { system: "data_network" }).basis).toBe(
      "system",
    );
    expect(c("Reader", { csi: "28 13 00", csiFromSpecs: true }).section).toBe(
      "SECURITY SYSTEM",
    );
  });
});
