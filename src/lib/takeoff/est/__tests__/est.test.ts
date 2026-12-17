import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { Recalc } from "../../bid/recalc";
import { indexSheets } from "../../lighting/build";
import { analyzePage } from "../../lighting/pageAnalysis";
import type { PageRecord } from "../../lighting/types";
import type { BidLine } from "../../bid/types";
import { splitByBuilding, sectionOf } from "../fromBid";
import {
  chooseRevisions,
  issuesFromText,
  normalizeSheetCode,
  resolveSheetIdentity,
} from "../identity";
import {
  dedupeDetections,
  pageBatches,
  subsetPdf,
  tileGrid,
  tileToPage,
  verifyCoverage,
} from "../pages";
import { priceLine, recap, sumKnown } from "../pricing";
import {
  cableQuantity,
  calibrateFromScale,
  feederQuantities,
  normalizeUnit,
  parseFeeder,
  polylineFeet,
  purchasePieces,
} from "../quantities";
import {
  parseProvideNotes,
  parseQuantityTable,
  reconcile,
  scopeOf,
} from "../stated";
import {
  ARDSLEY_REFERENCE,
  hoursToMinutes,
  mapHeaders,
  parseReferenceCsv,
  selectReferenceSet,
} from "../template";
import {
  buildEstimateSheets,
  type EstimateLine,
  type EstimateSettings,
  writeEstimateWorkbook,
} from "../workbook";

const BUILDINGS = [
  { code: "AMS", names: /\bAMS\b|ARDSLEY MIDDLE/ },
  { code: "CRES", names: /\bCRES\b|CONCORD ROAD/ },
];

// ─── 1. ingestion & bounded requests ───────────────────────────────────────

describe("bounded requests over a 239-page set", () => {
  it("covers every page once with a complete original-page map", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 239; i++) doc.addPage([3024 / 10, 2160 / 10]);
    const bytes = await doc.save();
    const batches = pageBatches(239, 8);
    expect(verifyCoverage(239, batches)).toEqual({
      ok: true,
      missing: [],
      duplicated: [],
    });
    expect(batches.at(-1)?.pages.at(-1)).toBe(239);
    // no silent first-100 truncation
    expect(batches.flatMap((b) => b.pages)).toContain(204);
    const sub = await subsetPdf(bytes, [204, 237, 239]);
    const back = await PDFDocument.load(sub.bytes);
    expect(back.getPageCount()).toBe(3);
    expect(sub.map).toEqual({ 1: 204, 2: 237, 3: 239 });
    await expect(subsetPdf(bytes, [240])).rejects.toThrow(/outside 1–239/);
  });

  it("upload limits accept a ~102 MiB, 239-page set", async () => {
    const { MAX_PDF_BYTES, MAX_PDF_PAGES } = await import(
      "../../../../server/takeoff/ai"
    );
    expect(MAX_PDF_BYTES).toBeGreaterThan(106_955_376);
    expect(MAX_PDF_PAGES).toBeGreaterThanOrEqual(239);
  });
});

// ─── 2. identity & revisions ───────────────────────────────────────────────

describe("sheet identity", () => {
  it("keeps AMS-E101 and CRES-E101 distinct and matches punctuation within a building", () => {
    const a = resolveSheetIdentity({
      drawingNoField: "AMS E101",
      buildings: BUILDINGS,
    });
    const c = resolveSheetIdentity({
      drawingNoField: "CRES | E-101",
      buildings: BUILDINGS,
    });
    const a2 = resolveSheetIdentity({
      drawingNoField: "AMS  E-101.",
      buildings: BUILDINGS,
    });
    expect(a?.key).toBe("AMS-E101");
    expect(c?.key).toBe("CRES-E101");
    expect(a2?.key).toBe(a?.key);
    expect(normalizeSheetCode("E-SEC-1")).toBe("E-SEC-1");
    expect(
      resolveSheetIdentity({
        drawingNoField: "AMS E-SEC-2",
        buildings: BUILDINGS,
      })?.key,
    ).toBe("AMS-E-SEC-2");
  });

  it("a shared title block naming both buildings is not evidence", () => {
    const x = resolveSheetIdentity({
      drawingNoField: "E101",
      title: "ARDSLEY MIDDLE SCHOOL / CONCORD ROAD ELEMENTARY",
      buildings: BUILDINGS,
    });
    expect(x?.building).toBeNull();
    expect(x?.evidence).toMatch(/ambiguous/);
  });

  it("later issue supersedes only the same building/sheet; licence dates are ignored", () => {
    const issuesOld = issuesFromText(
      "09-02-2025 BID\nLICENSE EXP. DATE: 02/28/2026",
    );
    const issuesNew = issuesFromText("09-02-2025 BID\n10-06-2025 BID ADDENDUM");
    expect(issuesOld.map((i) => i.date)).toEqual(["2025-09-02"]);
    const id = (f: string) =>
      resolveSheetIdentity({ drawingNoField: f, buildings: BUILDINGS });
    const d = chooseRevisions([
      { page: 10, identity: id("AMS E301"), issues: issuesOld },
      { page: 211, identity: id("AMS E301"), issues: issuesNew },
      { page: 227, identity: id("CRES E301"), issues: issuesOld },
    ]);
    expect(d.find((x) => x.page === 10)?.status).toBe("superseded");
    expect(d.find((x) => x.page === 211)?.status).toBe("current");
    expect(d.find((x) => x.page === 227)?.status).toBe("current");
  });

  it("same-issue duplicates are a review item, not 'Base set replaced by Base set'", () => {
    const rec = (page: number, building: string): PageRecord => ({
      ...analyzePage({
        fileSha: "x",
        fileName: "set.pdf",
        fileKind: "drawings",
        addendumNo: null,
        page,
        items: [],
      }),
      sheet: "A101",
      building,
      titleBlock: "09-02-2025 BID",
      hasText: true,
    });
    const flags: never[] = [];
    const out = indexSheets(
      [rec(56, "AMS"), rec(107, "CRES")],
      flags as never,
      [],
    );
    expect(out.every((s) => !s.superseded)).toBe(true);
    expect(out.map((s) => s.sheet).sort()).toEqual(["AMS-A101", "CRES-A101"]);
    const dup = indexSheets(
      [rec(56, "AMS"), rec(57, "AMS")],
      flags as never,
      [],
    );
    expect(dup.every((s) => !s.superseded)).toBe(true);
    expect(
      (flags as { topic: string }[]).some((f) => f.topic === "Duplicate sheet"),
    ).toBe(true);
  });
});

// ─── 4. tiles & coordinates ────────────────────────────────────────────────

describe("tiles and coordinates", () => {
  it("overlapping tiles cover the view and boundary symbols count once", () => {
    const tiles = tileGrid({ x: 0, y: 0, w: 3024, h: 2160 }, 600, 60);
    expect(tiles.length).toBe(24); // grid follows the sheet size, not a 4×3 cap
    const right = Math.max(...tiles.map((t) => t.x + t.w));
    expect(right).toBeCloseTo(3024);
    // a receptacle at x=870 (inside the overlap of r0c0 and r0c1)
    const raw = [
      { type: "receptacle", view: "V1", x: 870, y: 100, tileId: "r0c0" },
      { type: "receptacle", view: "V1", x: 871, y: 101, tileId: "r0c1" },
      // identical device in another room
      { type: "receptacle", view: "V1", x: 1500, y: 100, tileId: "r0c1" },
    ];
    const kept = dedupeDetections(raw, 6);
    expect(kept).toHaveLength(2);
    expect(kept[0].seenIn).toEqual(["r0c0", "r0c1"]);
  });

  it("maps tile points through CropBox offset and rotation", () => {
    const tile = { x: 100, y: 50, w: 200, h: 100 };
    const crop = { x: 36, y: 18, w: 3024, h: 2160 };
    expect(tileToPage(tile, { u: 0.5, v: 0.5 }, { crop, rotate: 0 })).toEqual({
      x: 36 + 200,
      y: 18 + 100,
    });
    const p180 = tileToPage(tile, { u: 0, v: 0 }, { crop, rotate: 180 });
    expect(p180).toEqual({ x: 36 + 3024 - 100, y: 18 + 2160 - 50 });
    const p90 = tileToPage(
      { x: 0, y: 0, w: 10, h: 10 },
      { u: 0, v: 0 },
      { crop, rotate: 90 },
    );
    expect(p90).toEqual({ x: 36, y: 18 + 2160 });
  });
});

// ─── 5–7. stated quantities, scope, reconciliation ────────────────────────

const ESEC1 = [
  "Description Quantity Unit Description Quantity Unit",
  "Cat 6 x 2 16 Count Access Control Card Reader 3 Count",
  "Interactive Display 3 Count Door Contact 6 Count",
  "Mobile Display 2 Count Outdoor 180 Degree Multi Sensor Networked Camera 2 Count",
  "Single Cat 6 6 Count Outdoor 270 Degree Multi Sensor Networked Camera 2 Count",
  "Tel/Data Cat 6 x 2 15 Count PIR Passive Infrared Sensor 3 Count",
  "WAP Wireless Access Point Cat 6 x2 7 Count 90 Vandal Resistant Indoor Dome Network Camera 6 Count",
];

describe("stated quantities", () => {
  it("parses the AMS-E-SEC-1 tables (page 237) with building and scope", () => {
    const obs = parseQuantityTable(ESEC1, {
      sheetKey: "AMS-E-SEC-1",
      page: 237,
      view: "tables",
      scope: { kind: "base" },
    });
    const q = Object.fromEntries(obs.map((o) => [o.type, o.quantity]));
    expect(q).toMatchObject({
      cat6x2: 16,
      interactive_display: 3,
      mobile_display: 2,
      cat6_single: 6,
      tel_data_cat6x2: 15,
      wap: 7,
      card_reader: 3,
      door_contact: 6,
      camera_180: 2,
      camera_270: 2,
      pir: 3,
      camera_90: 6,
    });
    expect(
      obs.every(
        (o) => o.basis === "stated_table" && o.sheetKey === "AMS-E-SEC-1",
      ),
    ).toBe(true);
  });

  it("E-SEC-2 (page 238) is Alternate No.1 scope", () => {
    const scope = scopeOf("PARTIAL FIRST FLOOR PLAN - ALTERNATE NO.1");
    expect(scope).toEqual({
      kind: "alternate",
      id: "ALT-1",
      semantics: "unknown",
    });
    const obs = parseQuantityTable(
      [
        "Tel/Data Cat 6 x 2 3 Count Access Control Card Reader 2 Count",
        "Television outlet 2 Count Ceiling Mounted Motion Detector 4 Count",
        "Wireless Access Point Cat 6 x2 2 Count Door Contact 8 Count",
        "PIM Door Access Node 1 Count",
        "Vandal Resistant Indoor Dome Network Camera 2 Count",
        "Video Intercomm - Cat 6 1 Count",
      ],
      { sheetKey: "AMS-E-SEC-2", page: 238, view: "tables", scope },
    );
    expect(obs.find((o) => o.type === "door_contact")?.quantity).toBe(8);
    expect(obs.find((o) => o.type === "pim_node")?.quantity).toBe(1);
    expect(obs.every((o) => o.scope.kind === "alternate")).toBe(true);
  });

  it("parses the page-209 theatrical PROVIDE notes and keeps them in EC-3", () => {
    const text =
      '5.) REPLACE EXISTING THEATRICAL STAGE LIGHTING FIXTURES WITH LIKE REPLACEMENT PROVIDE (13) CHROMA Q COLOR FORCE 72" FIXTURES @720W PROVIDE (6) ETC FOS4 FRESNE @220W PROVIDE (20) ETC SOURCE4 LED2LS 36DEG @171W PROVIDE (10) ETC SOURCE4 LED2LS 26DEG @171W';
    const scope = scopeOf(
      "SCOPE OF WORK WITHIN AREA INDICATED SHALL BE PRICED AS ALT #EC-3.",
    );
    const obs = parseProvideNotes(text, {
      sheetKey: "AMS-E201",
      page: 209,
      view: "THEATRICAL LIGHTING NOTES",
      scope,
      system: "theatrical",
    });
    expect(obs.map((o) => o.quantity)).toEqual([13, 6, 20, 10]);
    expect(obs[0].description).toMatch(/CHROMA Q COLOR FORCE 72/);
    expect(
      obs.every((o) => o.scope.kind === "alternate" && o.scope.id === "EC-3"),
    ).toBe(true);
    // E-sheet notes are found without a TL prefix
    expect(
      sectionOf({
        trade: "electrical",
        scope: "new",
        description: obs[0].description,
        unit: "EA",
      }),
    ).toBe("THEATRE");
    expect(
      sectionOf({
        trade: "electrical",
        scope: "new",
        description: "SMOKE DETECTOR",
        unit: "EA",
      }),
    ).toBe("FIRE ALARM SYSTEM");
    expect(
      sectionOf({
        trade: "electrical",
        scope: "new",
        description: "CARD READER",
        unit: "EA",
      }),
    ).toBe("SECURITY SYSTEM");
  });

  it("stated and counted representations reconcile without double adding", () => {
    const stated = parseQuantityTable(["Door Contact 6 Count"], {
      sheetKey: "AMS-E-SEC-1",
      page: 237,
      view: "t",
      scope: { kind: "base" },
    });
    const counted = [
      {
        ...stated[0],
        id: "c1",
        basis: "counted" as const,
        quantity: 4,
        sheetKey: "AMS-E302",
      },
      {
        ...stated[0],
        id: "c2",
        basis: "counted" as const,
        quantity: 3,
        sheetKey: "AMS-E301",
      },
    ];
    const r = reconcile(
      [...stated, ...counted],
      (o) => o.sheetKey.split("-")[0],
    );
    expect(r).toHaveLength(1);
    expect(r[0].quantity).toBe(6);
    expect(r[0].variance).toEqual({ stated: 6, counted: 7 });
    expect(r[0].excluded.map((x) => x.id)).toEqual(["c1", "c2"]);
  });

  it("base, EC-1, EC-2, EC-3 and Alternate No.1 stay separate", () => {
    const keys = [
      "ELECTRICAL SECOND FLOOR TECH CLASSROOMS NEW WORK POWER PLAN - ALT EC-1",
      "PRICED AS ALT #EC-2",
      "ALT #EC-3",
      "ALTERNATE NO.1",
      "ELECTRICAL FIRST FLOOR NEW WORK PLAN",
    ].map((t) => scopeOf(t));
    expect(keys.map((k) => (k.kind === "base" ? "BASE" : k.id))).toEqual([
      "EC-1",
      "EC-2",
      "EC-3",
      "ALT-1",
      "BASE",
    ]);
  });
});

// ─── 8. lengths & assemblies ───────────────────────────────────────────────

describe("lengths and assemblies", () => {
  it("calibrates per view and refuses NTS", () => {
    const c = calibrateFromScale('1/8" = 1\'-0"');
    expect(c?.feetPerPoint).toBeCloseTo(8 / 72);
    expect(calibrateFromScale("NTS")).toBeNull();
    expect(
      polylineFeet(
        [
          { x: 0, y: 0 },
          { x: 72, y: 0 },
          { x: 72, y: 36 },
        ],
        c,
      ),
    ).toBeCloseTo(12);
    expect(
      polylineFeet(
        [
          { x: 0, y: 0 },
          { x: 72, y: 0 },
        ],
        null,
      ),
    ).toBeNull();
  });

  it("feeder example: 2 sets × 4 + 1 ground, 100 ft", () => {
    const q = feederQuantities(
      {
        sets: 2,
        conductors: [{ size: "#500MCM", count: 4 }],
        grounds: [{ size: "#2/0", count: 1 }],
        racewaysPerSet: 1,
        racewaySize: '4"',
      },
      100,
    );
    expect(q.conductorFeet["#500MCM"]).toBe(800);
    expect(q.groundFeet["#2/0"]).toBe(200);
    expect(q.conduitFeet).toBe(200);
    // 10% waste raises purchase feet, not the route
    expect((q.conductorFeet["#500MCM"] ?? 0) * 1.1).toBeCloseTo(880);
    expect(q.runFeet).toBe(100);
    expect(
      feederQuantities(
        {
          sets: 1,
          conductors: [{ size: "#2", count: 4 }],
          grounds: [],
          racewaysPerSet: 1,
          racewaySize: "x",
        },
        null,
      ).conduitFeet,
    ).toBeNull();
    const p = parseFeeder('(2) SETS OF 4-#500MCM & 1-#2/0 GND IN (2) 4"C');
    expect(p).toMatchObject({
      sets: 2,
      racewaysPerSet: 1,
      conductors: [{ size: "#500MCM", count: 4 }],
      grounds: [{ size: "#2/0", count: 1 }],
    });
  });

  it("MC cable is cable feet; units normalize; purchase pieces are explicit", () => {
    expect(cableQuantity("#12/3C MC CABLE", 100)).toMatchObject({
      cableFeet: 100,
      conductorFeetInside: 300,
    });
    expect(normalizeUnit("LF")).toBe("FT");
    expect(purchasePieces(95, 0.05, 10)).toMatchObject({ pieces: 10 });
  });

  it("reference AMS row 11 arithmetic", () => {
    const r = priceLine({
      qty: 495.99,
      waste: 0.05,
      materialRate: 19.99,
      laborRate: 162,
      hoursPerUnit: 0.2,
    });
    expect(r.adjQty).toBeCloseTo(520.7895, 6);
    expect(r.material).toBeCloseTo(10410.582105, 5);
    expect(r.hours).toBeCloseTo(104.1579, 6);
    expect(r.labor).toBeCloseTo(16873.5798, 4);
    expect(r.total).toBeCloseTo(27284.161905, 4);
  });
});

// ─── 9. template mapping & reference set ──────────────────────────────────

describe("reference template", () => {
  it("maps row-7 headers: $/hour separate from hours/unit", () => {
    const m = mapHeaders([
      "SR. NO.",
      "DWG. NO.",
      "DETAIL NO.",
      "CSI NO.",
      "DESCRIPTION",
      "QUANTITY",
      "UNIT",
      "WASTAGE",
      "QTY WITH\nWASTAGE",
      "UNIT MATERIAL\nCOST",
      "MATERIAL COST",
      "MANHOUR RATE",
      "UNIT\nMANHOURS",
      "TOTAL MANHOURS",
      "MANHOURS COST",
      "UNIT COST",
      "TOTAL COST",
    ]);
    expect(m.labor_rate_per_hour).toBe(11);
    expect(m.hours_per_unit).toBe(12);
    expect(m.total_hours).toBe(13);
    expect(m.adj_qty).toBe(8);
    expect(m.raw_qty).toBe(5);
    expect(mapHeaders(["PREVAILING WAGE RATE"]).labor_rate_per_hour).toBe(0);
    expect(hoursToMinutes(0.2)).toBeCloseTo(12);
  });

  it("reference data is opt-in comparison data with blanks kept as null", () => {
    expect(selectReferenceSet(undefined)).toBeNull();
    expect(selectReferenceSet("ref-ardsley-constructem-2025")).toBe(
      ARDSLEY_REFERENCE,
    );
    const rows = parseReferenceCsv(
      'record,row,reference_scope,section,drawing,detail,CSI,description,raw_qty,unit,waste_fraction,material_per_unit,labor_dollars_per_hour,hours_per_unit,cached_material,cached_hours,cached_labor,cached_line_total\nitem,432,EC-1,CONDUITS - LIGHTING,,,,"3/4""C EMT",,FT,0.05,1.77,,0.062,,,,\nitem,11,base_reference,CONDUITS,,,,"4""C EMT",495.99,FT,0.05,19.99,162,0.2,10410.582105,104.1579,16873.5798,27284.161905',
    );
    expect(rows[0].rawQty).toBeNull();
    expect(rows[0].laborRate).toBeNull();
    expect(rows[0].description).toBe('3/4"C EMT');
    expect(rows[1].cached.total).toBeCloseTo(27284.161905);
  });
});

// ─── 10–11. workbook guards, recap policy ─────────────────────────────────

const settings = (over: Partial<EstimateSettings> = {}): EstimateSettings => {
  const v = (value: number | null, source = "test input") => ({
    value,
    source,
  });
  return {
    projectName: "Test",
    addenda: "none",
    date: "2026-12-15",
    scopeLabel: "ELECTRICAL + LV + FA",
    laborRate: v(162),
    prevailingWage: v(null),
    materialTax: v(0),
    laborTax: v(0),
    overhead: v(0.2),
    profit: v(0.2),
    profitBase: "direct",
    bond: v(0.0365),
    allowance: v(125000),
    mobilization: v(0),
    subcontracts: v(0),
    bidSecurity: v(0),
    supervisionPct: v(0),
    manLoad: v(5),
    buildings: [
      {
        code: "AMS",
        tab: "Electrical - AMS",
        materialTab: "Material List - AMS",
        name: "Ardsley Middle School",
        address: "700 Ashford Avenue",
        area: v(11597),
      },
      {
        code: "CRES",
        tab: "Electrical - Cres",
        materialTab: "Material List - Cres",
        name: "Cres",
        address: "2 Concord Road",
        area: v(29283),
      },
    ],
    alternates: [{ id: "EC-3", label: "ALTERNATE EC-3", semantics: "add" }],
    ...over,
  };
};

const line = (o: Partial<EstimateLine>): EstimateLine => ({
  building: "AMS",
  scope: "BASE",
  section: "CONDUITS",
  dwg: "AMS-E311",
  detail: "",
  csi: "260533",
  description: '4"C EMT',
  qty: 495.99,
  unit: "FT",
  waste: 0.05,
  materialRate: 19.99,
  hoursPerUnit: 0.2,
  responsibility: "included",
  status: "priced",
  source: "test",
  ...o,
});

/** 1-based row of the line whose description (column E) starts with `d`. */
const rowOf = (
  sheets: ReturnType<typeof buildEstimateSheets>,
  sheet: string,
  d: string,
) => {
  const sh = sheets.find((x) => x.name === sheet);
  const i =
    sh?.rows.findIndex(
      (r) => r[0]?.t === "n" && r[4]?.t === "s" && r[4].v.startsWith(d),
    ) ?? -1;
  if (i < 0) throw new Error(`no row ${d}`);
  return i + 1;
};

const val = (
  sheets: ReturnType<typeof buildEstimateSheets>,
  sheet: string,
  a1: string,
) => {
  const rc = new Recalc(sheets);
  const m = /^([A-Z]+)(\d+)$/.exec(a1);
  if (!m) throw new Error(a1);
  const col =
    [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return rc.value(sheet, col, Number(m[2]));
};

describe("estimate workbook", () => {
  it("has the five estimate sheets plus Readiness, in order, with real formulas", () => {
    const { sheets, formulas } = writeEstimateWorkbook([line({})], settings());
    expect(sheets.map((x) => x.name)).toEqual([
      "Bid Recap & Summary",
      "Electrical - AMS",
      "Electrical - Cres",
      "Material List - AMS",
      "Material List - Cres",
      "Readiness",
    ]);
    expect(formulas).toBeGreaterThan(50);
    const r = rowOf(sheets, "Electrical - AMS", '4"C EMT');
    expect(sheets[1].rows[r - 1][8]).toMatchObject({
      t: "f",
      f: `IF(AND(ISNUMBER(F${r})),F${r}*(1+N(H${r})),"")`,
    });
    expect(val(sheets, "Electrical - AMS", `Q${r}`)).toBeCloseTo(
      27284.161905,
      3,
    );
  });

  it("blank quantity or rate never prices as zero, and blocks the complete total", () => {
    const s = settings();
    const sh = buildEstimateSheets(
      [
        line({}),
        line({ description: "unknown qty", qty: null }),
        line({ description: "no rate", materialRate: null }),
      ],
      s,
    );
    expect(
      val(
        sh,
        "Electrical - AMS",
        `K${rowOf(sh, "Electrical - AMS", "unknown qty")}`,
      ),
    ).toBe("");
    expect(
      val(
        sh,
        "Electrical - AMS",
        `Q${rowOf(sh, "Electrical - AMS", "no rate")}`,
      ),
    ).toBe("");
    expect(val(sh, "Bid Recap & Summary", "C5")).toBe("");
    expect(val(sh, "Bid Recap & Summary", "L5")).toBe(2);
    // known priced portion still visible
    const rc = new Recalc(sh);
    const pp = sh[0].rows.findIndex(
      (r) =>
        r[1]?.t === "s" &&
        r[1].v.startsWith("Ardsley Middle School — priced portion"),
    );
    expect(rc.value("Bid Recap & Summary", 2, pp + 1)).toBeCloseTo(
      10410.582105,
      3,
    );
  });

  it("genuine zero material (approved removal) stays valid", () => {
    const sh = buildEstimateSheets(
      [
        line({
          section: "DEMOLITION, RELOCATION & RE-INSTALLATION",
          description: "Remove fixture",
          qty: 2,
          unit: "EA",
          waste: 0,
          materialRate: 0,
          hoursPerUnit: 0.3,
        }),
      ],
      settings(),
    );
    const r = rowOf(sh, "Electrical - AMS", "Remove fixture");
    expect(val(sh, "Electrical - AMS", `K${r}`)).toBe(0);
    expect(val(sh, "Electrical - AMS", `O${r}`)).toBeCloseTo(0.6 * 162);
  });

  it("recap: OH and profit on direct cost, bond on total with OH&P, allowance added", () => {
    const r = recap(
      562339.92374184 + 226121.65454309,
      523259.0027604 + 314491.60258236,
      {
        materialTax: 0,
        laborTax: 0,
        overhead: 0.2,
        profit: 0.2,
        profitBase: "direct",
        bond: 0.0365,
        allowance: 125000,
        mobilization: 0,
        subcontracts: 0,
        bidSecurity: 0,
        sources: {},
      },
    );
    expect(r.direct).toBeCloseTo(1626212.18362769, 4);
    expect(r.overhead).toBeCloseTo(325242.43672554, 4);
    expect(r.profit).toBeCloseTo(325242.43672554, 4);
    expect(r.withOhp).toBeCloseTo(2276697.05707877, 4);
    expect(r.bond).toBeCloseTo(83099.44258337, 4);
    expect(r.baseBid).toBeCloseTo(2484796.49966214, 3);
    expect(
      recap(1, 1, {
        materialTax: null,
        laborTax: 0,
        overhead: 0.2,
        profit: 0.2,
        profitBase: "direct",
        bond: 0,
        allowance: 0,
        mobilization: 0,
        subcontracts: 0,
        bidSecurity: 0,
        sources: {},
      }).baseBid,
    ).toBeNull();
    expect(sumKnown([1, null, 2])).toEqual({
      total: null,
      pricedPortion: 3,
      outstanding: 1,
    });
  });

  it("quoted packages carry no itemized unit material cost", () => {
    const sh = buildEstimateSheets(
      [
        line({
          section: "THEATRE",
          description: "CHROMA Q (quote)",
          qty: 13,
          unit: "EA",
          responsibility: "quoted",
          materialRate: 500,
        }),
      ],
      settings(),
    );
    const r = rowOf(sh, "Electrical - AMS", "CHROMA");
    expect(val(sh, "Electrical - AMS", `J${r}`)).toBeNull();
    expect(val(sh, "Electrical - AMS", `K${r}`)).toBe("");
  });

  it("material list links to estimate rows, not extra scope; a changed quantity recalculates", () => {
    const sh = buildEstimateSheets([line({})], settings());
    expect(val(sh, "Material List - AMS", "H4")).toBeCloseTo(520.7895, 4);
    const r = rowOf(sh, "Electrical - AMS", '4"C EMT');
    sh[1].rows[r - 1][5] = { t: "n", v: 100, s: "inputDecimal" };
    expect(val(sh, "Electrical - AMS", `K${r}`)).toBeCloseTo(105 * 19.99, 6);
    expect(val(sh, "Material List - AMS", "K4")).toBeCloseTo(105 * 19.99, 6);
  });
});

// ─── bid → estimate adapter ───────────────────────────────────────────────

describe("building separation of takeoff lines", () => {
  it("splits per-sheet counts by building and never merges AMS/CRES", () => {
    const l = {
      perSheet: { "AMS-E301": 10, "CRES-E301": 4, "AMS-E302": 2 },
      qty: 16,
      dwg: "AMS-E301, CRES-E301, AMS-E302",
    } as unknown as BidLine;
    expect(splitByBuilding(l)).toEqual([
      { building: "AMS", qty: 12, sheets: ["AMS-E301", "AMS-E302"] },
      { building: "CRES", qty: 4, sheets: ["CRES-E301"] },
    ]);
  });
});
