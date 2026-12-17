// @vitest-environment node
/**
 * Part 2 acceptance on synthetic data (no original Ardsley files): package
 * accounting, coordinates, region fallback, observation reconciliation,
 * view scope, systems, feeders, cache scoping, and cost-book pricing through
 * the active bid → estimate path.
 */
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import csv from "@/lib/costBook/data/lumen-historical-v1.csv?raw";
import { LUMEN_SET, parseCostBookCsv } from "@/lib/costBook/parse";
import * as resolver from "@/lib/costBook/resolve";
import {
  chunkEvidence,
  workbookEvidence,
} from "@/lib/documents/workbookEvidence";
import {
  openPdf,
  pageGeometry,
  pageItems,
} from "@/server/takeoff/lightingPackage";
import { applyCostBookRates } from "../bid/pricing";
import type { BidLine } from "../bid/types";
import { cacheRowAllowed, scopedCacheParts } from "../cacheScope";
import { estimateLinesFromBid } from "../est/fromBid";
import { batchesOf, packageCoverage } from "../evidence/coverage";
import { mergeEquipment, equipmentOn } from "../evidence/equipment";
import {
  conductorComposition,
  feederMergeKey,
  routeLength,
  viewScales,
} from "../evidence/feeders";
import {
  type PageGeometry,
  pdfToNorm,
  pdfToView,
  tileToNormRect,
  tileToPdf,
  viewToPdf,
} from "../evidence/geometry";
import {
  dedupeTileDetections,
  mergeOverlapDuplicates,
  reconcileTextPicture,
} from "../evidence/observations";
import { regionCoverage, titleBlockRegion } from "../evidence/regions";
import {
  responsibilitiesIn,
  responsibilityConflicts,
} from "../evidence/responsibility";
import { pageScopes, scopeForBox, systemCoverage } from "../evidence/scope";
import {
  buildLightingResult,
  makeDefinitionResolver,
  tagHits,
} from "../lighting/build";
import { analyzePage } from "../lighting/pageAnalysis";
import type {
  FixtureType,
  PackageFile,
  PageRecord,
  ScheduleRow,
  TextItem,
} from "../lighting/types";
import { feederQuantities } from "../quantities";

// ─── helpers ─────────────────────────────────────────────────────────────

function file(
  p: Partial<PackageFile> & { name: string; sha256: string },
): PackageFile {
  return {
    path: p.name,
    size: 1,
    kind: "drawings",
    reason: null,
    addendumNo: null,
    pageCount: 1,
    pagesDone: 1,
    storageKey: "",
    chunks: 1,
    duplicates: [],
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

const MANIFEST: [number, string, string][] = [
  [204, "AMS", "E001"],
  [205, "AMS", "E101"],
  [206, "AMS", "E102"],
  [207, "AMS", "E103"],
  [208, "AMS", "E104"],
  [209, "AMS", "E201"],
  [210, "AMS", "E202"],
  [211, "AMS", "E301"],
  [212, "AMS", "E302"],
  [213, "AMS", "E303"],
  [214, "AMS", "E311"],
  [215, "AMS", "E401"],
  [216, "AMS", "E501"],
  [217, "AMS", "E502"],
  [218, "AMS", "E503"],
  [219, "AMS", "E601"],
  [220, "AMS", "E602"],
  [221, "AMS", "E701"],
  [222, "AMS", "E702"],
  [223, "CRES", "E001"],
  [224, "CRES", "E101"],
  [225, "CRES", "E102"],
  [226, "CRES", "E201"],
  [227, "CRES", "E301"],
  [228, "CRES", "E302"],
  [229, "CRES", "E303"],
  [230, "CRES", "E311"],
  [231, "CRES", "E401"],
  [232, "CRES", "E402"],
  [233, "CRES", "E501"],
  [234, "CRES", "E502"],
  [235, "CRES", "E601"],
  [236, "CRES", "E701"],
  [237, "AMS", "E-SEC-1"],
  [238, "AMS", "E-SEC-2"],
  [239, "CRES", "E-SEC-1"],
];

function package239(pagesDone = 239) {
  const sha = "a".repeat(64);
  const f = file({
    name: "Ardsley Bond 2024 #3 AMS CRES BID Drawings + ADD #1 + ADD #2 + ADD #3.pdf",
    sha256: sha,
    pageCount: 239,
    pagesDone,
  });
  const pages: PageRecord[] = [];
  for (let p = 1; p <= Math.min(pagesDone, 239); p++) {
    const m = MANIFEST.find((x) => x[0] === p);
    pages.push(
      m
        ? rec({
            fileSha: sha,
            page: p,
            sheet: m[2],
            building: m[1],
            title: "ELECTRICAL PLAN",
            kind: "other_electrical",
          })
        : rec({
            fileSha: sha,
            page: p,
            sheet: p === 1 ? null : `A${100 + p}`,
            building: p === 1 ? null : "AMS",
            title: "ARCHITECTURAL",
            kind: "other",
          }),
    );
  }
  return { f, pages };
}

// ─── A. complete package accounting ─────────────────────────────────────

describe("A. every file and page is accounted for", () => {
  it("a synthetic 239-page package maps every physical page exactly once", () => {
    const { f, pages } = package239();
    const r = buildLightingResult({ files: [f], pages, projectName: "T" });
    const cov = r.coverage;
    if (!cov) throw new Error("no coverage");
    expect(cov.totalPages).toBe(239);
    const nums = cov.files[0].pages.map((p) => p.page);
    expect(nums).toEqual(Array.from({ length: 239 }, (_, i) => i + 1));
    expect(cov.complete).toBe(true);
    expect(cov.files[0].pages[236].reason).toMatch(/AMS-E-SEC-1/);
    expect(cov.files[0].pages[238].reason).toMatch(/CRES-E-SEC-1/);
  });

  it("subset batches 204–239 keep original page numbers, each once", () => {
    const pages = Array.from({ length: 36 }, (_, i) => 204 + i);
    const b = batchesOf(pages, 10);
    expect(b.map((x) => x.pages.length)).toEqual([10, 10, 10, 6]);
    expect(b.flatMap((x) => x.pages)).toEqual(pages);
    expect(b[3].map).toEqual({
      1: 234,
      2: 235,
      3: 236,
      4: 237,
      5: 238,
      6: 239,
    });
    expect(() => batchesOf([204, 204], 5)).toThrow(/Duplicate/);
  });

  it("later pages not yet read are pending, never silently dropped", () => {
    const { f, pages } = package239(220);
    const cov = packageCoverage([f], pages, []);
    expect(cov.totals.pending).toBe(19);
    expect(cov.complete).toBe(false);
    expect(cov.problems.join(" ")).toMatch(/19 page\(s\) pending/);
  });

  it("duplicates, admin and unsupported files get explicit dispositions", () => {
    const files = [
      file({
        name: "Vol1.pdf",
        sha256: "b".repeat(64),
        duplicates: ["copy/Vol1.pdf"],
        pageCount: 1,
        pagesDone: 1,
      }),
      file({
        name: "Bond.pdf",
        sha256: "c".repeat(64),
        kind: "admin",
        reason: "Administrative document",
        pageCount: 2,
      }),
      file({
        name: "x.dwg",
        sha256: "d".repeat(64),
        kind: "unsupported",
        reason: "Not a PDF",
        pageCount: null,
      }),
    ];
    const cov = packageCoverage(
      files,
      [
        rec({
          fileSha: "b".repeat(64),
          page: 1,
          sheet: "E101",
          kind: "lighting_plan",
        }),
      ],
      [],
    );
    expect(
      cov.files.map((f) => f.fileStatus ?? f.pages.map((p) => p.status).join()),
    ).toEqual(["processed", "duplicate", "excluded,excluded", "unsupported"]);
  });

  it("seven supported documents are all read (no six-file cutoff)", async () => {
    vi.resetModules();
    vi.doMock("@/services/ai/auditParser", () => ({
      parseAuditFileCore: vi.fn(async (d: { filename: string }) => ({
        customer: null,
        address: null,
        city: null,
        state: null,
        buildingType: null,
        utilityCompany: null,
        scope: null,
        suggestedModel: null,
        fixtureCount: 1,
        fixtures: [
          {
            existing: `${d.filename} fixture`,
            qty: 1,
            laborMinutesPerFixture: null,
            laborCostPer: 0,
            materialCostPer: 0,
            wattsBefore: 0,
            wattsAfter: 0,
          },
        ],
        equipmentLines: [],
        documentType: "audit",
        isQuoteSource: true,
        notes: null,
        questions: [],
        isDemo: false,
        demoReason: null,
      })),
    }));
    vi.doMock("@/server/aiSuggestionLog", () => ({
      logAiSuggestion: vi.fn(async () => 1),
    }));
    vi.doMock("@/services/db/sheetScanService", () => ({
      fixtureColumnsFor: (f: { existing: string }) => ({
        existing: f.existing,
        retrofit: "",
        lampNote: null,
      }),
      laborMinutesFor: () => ({ minutes: 0, derived: false }),
    }));
    const { readDocumentsIntoSheet } = await import("@/server/documentReader");
    const docs = Array.from({ length: 7 }, (_, i) => ({
      base64: "",
      filename: `doc${i + 1}.xlsx`,
      mimeType: "x",
    }));
    const r = await readDocumentsIntoSheet({ documents: docs, laborRate: 100 });
    expect(r.documents).toHaveLength(7);
    expect(r.documents.every((d) => !d.failed)).toBe(true);
    expect(r.lines.map((l) => l.description)).toContain("doc7.xlsx fixture");
    vi.doUnmock("@/services/ai/auditParser");
    vi.doUnmock("@/server/aiSuggestionLog");
    vi.doUnmock("@/services/db/sheetScanService");
  });

  it("large workbooks are split into labelled parts with cell refs and formulas, not truncated", () => {
    const wb = XLSX.utils.book_new();
    const big = [["Description", "Qty", "Unit $", "Total"]];
    for (let i = 2; i <= 3000; i++)
      big.push([`LED troffer type ${i}`, String(i % 7), "45", ""]);
    const ws = XLSX.utils.aoa_to_sheet(big);
    ws.D2 = { t: "n", v: 90, f: "B2*C2" };
    XLSX.utils.book_append_sheet(wb, ws, "Audit");
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([["Notes"], ["Last sheet line"]]),
      "Notes",
    );
    const read = XLSX.read(
      XLSX.write(wb, { type: "buffer", bookType: "xlsx" }),
      { type: "buffer", cellFormula: true },
    );
    const ev = workbookEvidence(XLSX, read as never);
    const parts = chunkEvidence(ev, 40_000);
    expect(parts.length).toBeGreaterThan(2);
    const all = parts.map((p) => p.text).join("\n");
    expect(all).toContain("D2=90 (=B2*C2)");
    expect(all).toContain('A3000="LED troffer type 3000"');
    expect(all).toContain('A2="Last sheet line"');
    expect(parts[1].text).toContain('R1: A1="Description"'); // header repeated
    expect(parts.every((p) => p.text.length <= 40_000)).toBe(true);
  });
});

// ─── B. coordinates, regions, overlap ───────────────────────────────────

async function rotatedPdf(rotate: 0 | 90 | 180 | 270) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 400]);
  page.setCropBox(50, 30, 500, 350); // nonzero crop offset
  page.setRotation(degrees(rotate));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("F1", { x: 200, y: 150, size: 12, font });
  page.drawText("F2", { x: 480, y: 340, size: 12, font });
  return doc.save();
}

describe("B. one coordinate contract", () => {
  for (const r of [0, 90, 180, 270] as const) {
    it(`rotation ${r} with CropBox offset matches pdfjs exactly`, async () => {
      const doc = await openPdf(await rotatedPdf(r));
      const g = await pageGeometry(doc, 1);
      expect(g.crop).toEqual([50, 30, 550, 380]);
      expect(g.rotate).toBe(r);
      const geom: PageGeometry = {
        crop: { x0: g.crop[0], y0: g.crop[1], x1: g.crop[2], y1: g.crop[3] },
        rotate: g.rotate,
      };
      const items = await pageItems(doc, 1);
      for (const [str, x, y] of [
        ["F1", 200, 150],
        ["F2", 480, 340],
      ] as const) {
        const it = items.find((i) => i.str === str) as TextItem;
        const n = pdfToNorm(geom, { x, y }); // text origin (baseline start)
        const pad = 0.002;
        expect(n.x).toBeGreaterThanOrEqual(it.box.x - pad);
        expect(n.x).toBeLessThanOrEqual(it.box.x + it.box.w + pad);
        expect(n.y).toBeGreaterThanOrEqual(it.box.y - pad);
        expect(n.y).toBeLessThanOrEqual(it.box.y + it.box.h + pad);
        expect(viewToPdf(geom, pdfToView(geom, { x, y }))).toEqual({ x, y });
      }
      await doc.destroy();
    });
  }

  it("tile points map through the same contract in every rotation", () => {
    for (const rotate of [0, 90, 180, 270] as const) {
      const g: PageGeometry = {
        crop: { x0: 36, y0: 18, x1: 3060, y1: 2178 },
        rotate,
      };
      const tile = { x: 840, y: 0, w: 900, h: 900 };
      const p = tileToPdf(g, tile, { u: 0.5, v: 0.5 });
      expect(p.x).toBeCloseTo(36 + 840 + 450);
      expect(p.y).toBeCloseTo(2178 - 450);
      const nr = tileToNormRect(g, tile);
      const c = pdfToNorm(g, p);
      expect(c.x).toBeGreaterThan(nr.x);
      expect(c.x).toBeLessThan(nr.x + nr.w);
    }
  });

  it("a valid tag at 85% page width survives; the title block is found from its labels", () => {
    const items: TextItem[] = [
      {
        str: "LIGHTING PLAN - AREA B",
        box: { x: 0.3, y: 0.95, w: 0.2, h: 0.01 },
        size: 0.01,
      },
      { str: "F1", box: { x: 0.85, y: 0.3, w: 0.01, h: 0.008 }, size: 0.006 },
      { str: "F1", box: { x: 0.4, y: 0.4, w: 0.01, h: 0.008 }, size: 0.006 },
      {
        str: "DRAWING NO.",
        box: { x: 0.9, y: 0.86, w: 0.05, h: 0.008 },
        size: 0.006,
      },
      { str: "E201", box: { x: 0.88, y: 0.9, w: 0.04, h: 0.015 }, size: 0.012 },
      {
        str: "SCALE",
        box: { x: 0.9, y: 0.83, w: 0.03, h: 0.008 },
        size: 0.006,
      },
      {
        str: "DATE",
        box: { x: 0.94, y: 0.83, w: 0.03, h: 0.008 },
        size: 0.006,
      },
      {
        str: "PROJECT NO.",
        box: { x: 0.9, y: 0.8, w: 0.05, h: 0.008 },
        size: 0.006,
      },
      { str: "F1", box: { x: 0.95, y: 0.88, w: 0.01, h: 0.008 }, size: 0.006 }, // inside title block
      { str: "NOTES", box: { x: 0.1, y: 0.1, w: 0.04, h: 0.008 }, size: 0.006 },
    ];
    const p = analyzePage({
      fileSha: "x",
      fileName: "x.pdf",
      fileKind: "drawings",
      addendumNo: null,
      page: 1,
      items,
    });
    const tb = p.excludedRegions.find((r) => r.label === "Title block");
    expect(tb?.box.x).toBeGreaterThan(0.86);
    expect(tb?.box.y).toBeGreaterThan(0.78);
    const hits = tagHits(p, new Set(["F1"])).filter((h) => !h.excluded);
    expect(hits.map((h) => h.box.x).sort()).toEqual([0.4, 0.85]);
    expect(
      titleBlockRegion([], { x: 0.9, y: 0.9, w: 0.04, h: 0.01 }),
    ).toBeNull();
  });

  it("graphic-only cells need picture reading even when other cells have searchable tags", () => {
    const items = [{ str: "F1", box: { x: 0.1, y: 0.1, w: 0.01, h: 0.01 } }];
    const graphics = (cell: { x: number; y: number }) =>
      cell.x >= 0.5 && cell.y >= 0.5 ? 40 : 0;
    const cov = regionCoverage({
      items,
      excluded: [],
      grid: 4,
      graphicsAt: graphics,
    });
    expect(cov.textCovered).toBe(1);
    expect(cov.graphicOnly).toBe(4);
    expect(cov.visionNeeded).toBe(true);
    const noGraphics = regionCoverage({
      items,
      excluded: [],
      grid: 4,
      graphicsAt: () => 0,
    });
    expect(noGraphics.visionNeeded).toBe(false);
  });

  it("overlap-edge copies merge once; adjacent distinct devices survive", () => {
    const g: PageGeometry = {
      crop: { x0: 0, y0: 0, x1: 1800, y1: 900 },
      rotate: 0,
    };
    const tiles = {
      a: { x: 0, y: 0, w: 960, h: 900 },
      b: { x: 840, y: 0, w: 960, h: 900 },
    };
    const kept = dedupeTileDetections(g, tiles, [
      { type: "F1", view: "plan", tileId: "a", u: 900 / 960, v: 0.5 },
      { type: "F1", view: "plan", tileId: "b", u: 60 / 960, v: 0.5 }, // same physical point
      { type: "F1", view: "plan", tileId: "a", u: 905 / 960, v: 0.5 }, // adjacent, same tile
    ]);
    expect(kept).toHaveLength(2);
    expect(kept[0].seenIn).toEqual(["a", "b"]);
    const merged = mergeOverlapDuplicates<{
      tag: string;
      condition: string;
      qty: number;
      box: { x: number; y: number; w: number; h: number };
      mergedFrom?: number;
    }>([
      {
        tag: "F1",
        condition: "new",
        qty: 1,
        box: { x: 0.5, y: 0.5, w: 0.01, h: 0.01 },
      },
      {
        tag: "F1",
        condition: "new",
        qty: 1,
        box: { x: 0.5005, y: 0.5, w: 0.01, h: 0.01 },
      },
      {
        tag: "F1",
        condition: "new",
        qty: 1,
        box: { x: 0.52, y: 0.5, w: 0.01, h: 0.01 },
      },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].mergedFrom).toBe(2);
  });
});

// ─── C/D. observations, enlarged views, scope, systems ──────────────────

const row = (tag: string, model: string): ScheduleRow => ({
  tag,
  description: "LED FIXTURE",
  manufacturer: "ACME",
  model,
  mounting: null,
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});

function lightingPkg(extra: PageRecord[]) {
  const sha = "e".repeat(64);
  return [
    rec({
      fileSha: sha,
      page: 1,
      sheet: "E002",
      building: "AMS",
      title: "LIGHTING FIXTURE SCHEDULE",
      kind: "fixture_schedule",
      schedule: [row("F1", "A"), row("F2", "B"), row("CSSPOTV-XX", "SPOT")],
    }),
    ...extra,
  ];
}
const tok = (str: string, x: number, y: number) => ({
  str,
  box: { x, y, w: 0.01, h: 0.01 },
});
const lineQty = (r: ReturnType<typeof buildLightingResult>, tag: string) =>
  r.lines.find((l) => l.kind === "new" && l.definition?.tag === tag)?.qty;

describe("C. incomplete reading stays visible", () => {
  it("unknown picture tags are unresolved observations; complete=false flags the sheet", () => {
    const r = buildLightingResult({
      files: [],
      projectName: "T",
      pages: lightingPkg([
        rec({
          fileSha: "p".repeat(64),
          page: 2,
          sheet: "E201",
          building: "AMS",
          title: "LIGHTING PLAN",
          kind: "lighting_plan",
          tokens: [tok("F1", 0.2, 0.2)],
          vision: [
            {
              tag: "ZZ9",
              rawTag: "ZZ9",
              unresolved: true,
              condition: "new",
              qty: 3,
              region: null,
              box: null,
              note: null,
            },
            {
              tag: "F2",
              condition: "new",
              qty: 2,
              region: null,
              box: null,
              note: null,
            },
          ],
          visionComplete: false,
          visionUnread: ["north wing"],
        }),
      ]),
    });
    expect(
      r.observations?.some((o) => o.kind === "unknown_tag" && o.tag === "ZZ9"),
    ).toBe(true);
    expect(r.flags.some((f) => f.topic === "Incomplete picture reading")).toBe(
      true,
    );
    // Text F1 present elsewhere does not suppress the positive picture count for F2.
    expect(lineQty(r, "F1")).toBe(1);
    expect(lineQty(r, "F2")).toBe(2);
  });

  it("text and picture disagreement on one tag is unresolved, both values kept", () => {
    const r = buildLightingResult({
      files: [],
      projectName: "T",
      pages: lightingPkg([
        rec({
          fileSha: "q".repeat(64),
          page: 2,
          sheet: "E201",
          building: "AMS",
          title: "LIGHTING PLAN",
          kind: "lighting_plan",
          tokens: [tok("F1", 0.2, 0.2), tok("F1", 0.4, 0.2)],
          vision: [
            {
              tag: "F1",
              condition: "new",
              qty: 3,
              region: null,
              box: null,
              note: null,
            },
          ],
        }),
      ]),
    });
    expect(lineQty(r, "F1")).toBeNull();
    expect(
      r.observations?.find((o) => o.kind === "text_picture_disagreement")?.why,
    ).toMatch(/text found 2, picture reader found 3/);
    expect(
      reconcileTextPicture(new Map([["F1", 0]]), new Map([["F1", 4]]))[0],
    ).toMatchObject({ use: 4, basis: "vision" });
  });

  it("a counted lighting line does not certify unprocessed selected systems", () => {
    const sc = systemCoverage({
      pages: [
        { sheet: "AMS-E201", text: "LIGHTING PLAN F1 F1" },
        {
          sheet: "AMS-E401",
          text: "FIRE ALARM PLAN SMOKE DETECTOR HORN/STROBE",
        },
        { sheet: "AMS-E301", text: "POWER PLAN FIRE ALARM CONTROL PANEL FACP" },
        { sheet: "AMS-E-SEC-1", text: "CARD READER 3 Count CAMERA" },
      ],
      selected: ["electrical", "lighting", "fire_alarm", "security"],
      processedBy: ["lighting", "electrical"],
    });
    const fa = sc.find((s) => s.system === "fire_alarm");
    expect(fa?.status).toBe("incomplete");
    expect(fa?.sheets).toEqual(["AMS-E401", "AMS-E301"]);
    expect(sc.find((s) => s.system === "security")?.status).toBe("incomplete");
    expect(sc.find((s) => s.system === "lighting")?.status).toBe("processed");
  });

  it("missing lengths stay unknown; NTS geometry yields no footage", () => {
    const [nts, eighth] = viewScales([
      { str: "SCALE: NTS", box: { x: 0, y: 0, w: 0, h: 0 } },
      { str: 'SCALE: 1/8" = 1\'-0"', box: { x: 0, y: 0, w: 0, h: 0 } },
    ]);
    const route = [
      { x: 0, y: 0 },
      { x: 720, y: 0 },
    ];
    expect(routeLength({ vertices: route, scale: nts })).toMatchObject({
      feet: null,
      basis: "unknown",
    });
    expect(routeLength({ vertices: route })).toMatchObject({ feet: null });
    expect(routeLength({ vertices: route, scale: eighth })).toMatchObject({
      feet: 80,
      basis: "measured",
    });
    expect(
      routeLength({ statedFeet: 120, vertices: route, scale: eighth }),
    ).toMatchObject({ feet: 120, basis: "stated" });
  });
});

describe("D. views, alternates and stated quantities", () => {
  it("enlarged-only devices count once; unlinked overlaps stay ambiguous", () => {
    const r = buildLightingResult({
      files: [],
      projectName: "T",
      pages: lightingPkg([
        rec({
          fileSha: "m".repeat(64),
          page: 2,
          sheet: "E201",
          building: "AMS",
          title: "LIGHTING PLAN - AREA B",
          kind: "lighting_plan",
          tokens: [tok("F1", 0.2, 0.2), tok("F1", 0.3, 0.2)],
        }),
        rec({
          fileSha: "m".repeat(64),
          page: 3,
          sheet: "E501",
          building: "AMS",
          title: "ENLARGED LIGHTING PLAN - AREA B",
          kind: "enlarged_plan",
          tokens: [
            tok("F1", 0.2, 0.2),
            tok("F1", 0.3, 0.2),
            tok("F2", 0.5, 0.5),
          ],
        }),
      ]),
    });
    // Part 2B: same region + type does not prove every instance repeats —
    // without a saved view link the F1 overlap is ambiguous, not "2".
    expect(lineQty(r, "F1")).toBeNull();
    expect(lineQty(r, "F2")).toBe(1);
    expect(
      r.observations?.some(
        (o) => o.kind === "ambiguous_view" && o.tag === "F1",
      ),
    ).toBe(true);
  });

  it("an unlinked enlarged plan is kept unresolved, not added or dropped", () => {
    const r = buildLightingResult({
      files: [],
      projectName: "T",
      pages: lightingPkg([
        rec({
          fileSha: "n".repeat(64),
          page: 3,
          sheet: "E501",
          building: "AMS",
          title: "ENLARGED LIGHTING PLAN - STAGE",
          kind: "enlarged_plan",
          tokens: [tok("F2", 0.5, 0.5)],
        }),
      ]),
    });
    expect(lineQty(r, "F2")).toBeNull();
  });

  it("schedule family CSSPOTV-XX covers CSSPOTV-14 and CSSPOTV-26 in its building only", () => {
    const types = [
      { tag: "CSSPOTV-XX", building: "AMS", definitionKey: "AMS|CSSPOTV-XX" },
      { tag: "F1", building: "CRES", definitionKey: "CRES|F1" },
    ] as unknown as FixtureType[];
    const resolve = makeDefinitionResolver(types);
    expect(resolve("AMS", "CSSPOTV-14")?.definitionKey).toBe("AMS|CSSPOTV-XX");
    expect(resolve("AMS", "CSSPOTV-26")?.definitionKey).toBe("AMS|CSSPOTV-XX");
    expect(resolve("CRES", "CSSPOTV-14")).toBeNull();
    const r = buildLightingResult({
      files: [],
      projectName: "T",
      pages: lightingPkg([
        rec({
          fileSha: "s".repeat(64),
          page: 2,
          sheet: "E201",
          building: "AMS",
          title: "LIGHTING PLAN",
          kind: "lighting_plan",
          tokens: [tok("CSSPOTV-14", 0.2, 0.2), tok("CSSPOTV-26", 0.4, 0.2)],
        }),
      ]),
    });
    expect(lineQty(r, "CSSPOTV-XX")).toBe(2);
  });

  const it_ = (s: string, x: number, y: number, w = 0.2) => ({
    str: s,
    box: { x, y, w, h: 0.01 },
  });
  it("mixed BASE / alternates on one page are assigned per view; unmarked views are not BASE", () => {
    const items = [
      it_("ENLARGED PLAN - AUDITORIUM ALT #EC-3", 0.1, 0.45),
      it_("ENLARGED PLAN - GYM", 0.6, 0.45),
      it_("ALTERNATE NO. 1", 0.62, 0.42),
      it_("PLAN - CORRIDOR", 0.35, 0.95),
    ];
    const ps = pageScopes(items);
    expect(
      scopeForBox(ps, { x: 0.15, y: 0.3, w: 0.01, h: 0.01 }),
    ).toMatchObject({ kind: "alternate", id: "EC-3" });
    expect(
      scopeForBox(ps, { x: 0.65, y: 0.3, w: 0.01, h: 0.01 }),
    ).toMatchObject({ kind: "alternate", id: "ALT-1" });
    expect(
      scopeForBox(ps, { x: 0.4, y: 0.85, w: 0.01, h: 0.01 }),
    ).toMatchObject({ kind: "unresolved" });
    expect(
      scopeForBox(pageScopes([it_("POWER PLAN", 0.4, 0.9)]), {
        x: 0.4,
        y: 0.5,
        w: 0.01,
        h: 0.01,
      }),
    ).toMatchObject({ kind: "base" });
  });

  it("unresolved scope never lands in BASE estimate lines", () => {
    const line = {
      id: "x",
      trade: "electrical",
      csi: "",
      csiTitle: "",
      csiFromSpecs: false,
      scope: "new",
      code: null,
      description: "Card Reader",
      unit: "EA",
      perSheet: { "AMS-E-SEC-2": 3 },
      qty: 3,
      dwg: "AMS-E-SEC-2",
      details: "SCOPE UNRESOLVED (EC-1, ALT-1) — page names several alternates",
      scheduleQty: null,
      scheduleSource: null,
      materialRate: null,
      laborHours: null,
      rateSource: null,
      notes: [],
      building: "AMS",
    } as BidLine;
    const est = estimateLinesFromBid({ lines: [line] } as never);
    expect(est[0].scope).toBe("UNRESOLVED");
  });

  it("responsibilities are captured separately and conflicts are linked", () => {
    const spec = responsibilitiesIn(
      "1. Fire alarm devices shall be furnished by the Owner and installed by the Electrical Contractor. 2. Concrete pads by General Contractor.",
      "Specs p.12",
    );
    expect(spec.map((r) => r.topic)).toEqual(
      expect.arrayContaining(["furnish", "install", "concrete_pad"]),
    );
    const notes = responsibilitiesIn(
      "FIRE ALARM DEVICES FURNISHED BY ELECTRICAL CONTRACTOR.",
      "sheet AMS-E401",
    );
    const c = responsibilityConflicts([...spec, ...notes]);
    expect(c.find((x) => x.topic === "furnish")?.parties.sort()).toEqual([
      "Electrical Contractor",
      "Owner",
    ]);
  });

  it("equipment merges across views; racks are not panelboards; generator keeps identity", () => {
    const eq = mergeEquipment([
      ...equipmentOn(
        [
          "PANEL LP-1 225A 208Y/120V",
          "GENERATOR GEN-1 150 KW",
          "DIMMER RACK DR-1",
          "ATS-1 400A AUTOMATIC TRANSFER SWITCH",
        ],
        { building: "AMS", sheet: "AMS-E501" },
      ),
      ...equipmentOn(["PANELBOARD LP-1 225A"], {
        building: "AMS",
        sheet: "AMS-E601",
      }),
      ...equipmentOn(["PANEL LP-1 100A"], {
        building: "CRES",
        sheet: "CRES-E601",
      }),
    ]);
    const lp = eq.find((e) => e.key === "AMS|LP1");
    expect(lp).toMatchObject({
      kind: "panelboard",
      amps: 225,
      sheets: ["AMS-E501", "AMS-E601"],
      conflict: null,
    });
    expect(eq.find((e) => e.key === "CRES|LP1")?.amps).toBe(100);
    expect(eq.find((e) => e.tag === "DR-1")?.kind).toBe("dimmer_rack");
    expect(eq.find((e) => e.tag === "GEN-1")?.kind).toBe("generator");
  });
});

// ─── E. feeders ─────────────────────────────────────────────────────────

describe("E. feeder quantities and identity", () => {
  it("L=100, S=2, P=3, N=1, G=1 → 600 phase, 200 neutral, 200 ground, 200 raceway FT", () => {
    const q = feederQuantities({
      kind: "feeder",
      from: "MDP",
      to: "ATS-1",
      sets: 2,
      conductorsPerSet: null,
      phasePerSet: 3,
      neutralPerSet: 1,
      conductorSize: "#4/0",
      conductorMaterial: "CU",
      groundSize: "#4",
      groundsPerSet: 1,
      conduitSize: '2-1/2"',
      conduitType: "EMT",
      routeLengthFt: 100,
      lengthBasis: "stated",
      allowanceFt: 0,
      allowanceNote: null,
      sourceScaleNone: false,
    });
    expect(q).toMatchObject({
      phaseLf: 600,
      neutralLf: 200,
      groundLf: 200,
      conduitLf: 200,
      conductorLf: 800,
    });
  });

  it("unknown specifications stay unknown; composition is read only when explicit", () => {
    expect(conductorComposition("3#4/0, 1#4/0 N, 1#4 G")).toEqual({
      phase: 3,
      neutral: 1,
      ground: 1,
    });
    expect(conductorComposition('4#500KCMIL IN 3"C')).toEqual({
      phase: null,
      neutral: null,
      ground: null,
    });
    const q = feederQuantities({
      kind: "feeder",
      from: "A",
      to: "B",
      sets: 1,
      conductorsPerSet: null,
      conductorSize: null,
      conductorMaterial: null,
      groundSize: null,
      groundsPerSet: null,
      conduitSize: null,
      conduitType: null,
      routeLengthFt: null,
      lengthBasis: "unknown",
      allowanceFt: 0,
      allowanceNote: null,
      sourceScaleNone: false,
    });
    expect(q.conductorLf).toBeNull();
    expect(q.conduitLf).toBeNull();
  });

  it("normal → ATS-1 and generator → ATS-1 survive as two feeds; unknown endpoints never merge", () => {
    const base = {
      building: "AMS",
      to: "ATS-1",
      sets: 1,
      conductorsPerSet: 4,
      conductorSize: "#2/0",
      conduitSize: '2"',
    };
    const normal = feederMergeKey({ ...base, from: "MDP" });
    const gen = feederMergeKey({ ...base, from: "GEN-1" });
    expect(normal).not.toBe(gen);
    expect(feederMergeKey({ ...base, from: null })).toBeNull();
    expect(feederMergeKey({ ...base, from: "MDP", building: "CRES" })).not.toBe(
      normal,
    );
    expect(feederMergeKey({ ...base, from: "M.D.P." })).toBe(normal);
  });
});

// ─── F. cache scope ─────────────────────────────────────────────────────

describe("F. extraction cache is scoped", () => {
  it("another project or owner can never hit a cached result", () => {
    const a = { workspaceId: "1", projectId: 10, ownerKey: null };
    const b = { workspaceId: "1", projectId: 11, ownerKey: null };
    expect(scopedCacheParts(a, ["k"]).join("|")).not.toBe(
      scopedCacheParts(b, ["k"]).join("|"),
    );
    expect(cacheRowAllowed({ projectId: 10, ownerKey: null }, b)).toBe(false);
    expect(cacheRowAllowed({ projectId: 10, ownerKey: null }, a)).toBe(true);
  });
});

// ─── G–I. cost book through the active bid → estimate path ──────────────

const entries = parseCostBookCsv(csv).entries.map((e, i) => ({
  ...e,
  id: i + 1,
  setCode: LUMEN_SET.code,
}));

function bidLine(p: Partial<BidLine>): BidLine {
  return {
    id: "l1",
    trade: "electrical",
    csi: "",
    csiTitle: "",
    csiFromSpecs: false,
    scope: "new",
    code: null,
    description: "",
    unit: "EA",
    perSheet: { "AMS-E101": 4 },
    qty: 4,
    dwg: "AMS-E101",
    details: "",
    scheduleQty: null,
    scheduleSource: null,
    materialRate: null,
    laborHours: null,
    rateSource: null,
    notes: [],
    building: "AMS",
    ...p,
  };
}

describe("H/I. selected cost book prices active bid lines", () => {
  const removal = bidLine({
    scope: "remove",
    description: "Remove Existing 2x4 LED Troffer",
    definition: { key: "AMS|F1", tag: "F1", building: "AMS" } as never,
  });

  it("demo_light_fixture qty 4 → $1/EA, 0.45 h/EA → $4, 1.8 h, $180 at $100/h", () => {
    const [l] = applyCostBookRates(
      [removal],
      {
        entries,
        company: [],
        setCode: LUMEN_SET.code,
        projectId: 1,
        asOf: "2026-12-17",
      },
      resolver,
    );
    expect(l.costRef?.ref).toBe("lumen-historical-v1:demo_light_fixture");
    expect(l.materialRate).toBe(1);
    expect(l.laborHours).toBe(0.45);
    expect(
      resolver.extend(
        l.qty,
        { material: l.materialRate, laborHours: l.laborHours },
        100,
      ),
    ).toEqual({ material: 4, hours: 1.8, labor: 180 });
    const [est] = estimateLinesFromBid({ lines: [l] } as never);
    expect(est).toMatchObject({
      materialRate: 1,
      hoursPerUnit: 0.45,
      rateRef: "lumen-historical-v1:demo_light_fixture",
    });
  });

  it("company override and original source stay traceable; issued snapshot unchanged after edit", () => {
    const company = [
      {
        id: 9,
        rateKey: "co:demo_light_fixture",
        version: 1,
        seedKey: "demo_light_fixture",
        setCode: LUMEN_SET.code,
        description: "x",
        unitNormalized: "EA" as const,
        system: "electrical" as const,
        action: "remove" as const,
        family: "demo_light_fixture",
        size: null,
        material: 0,
        laborHours: 0.5,
        author: "Estimator A",
        effectiveDate: "2026-12-01",
        reason: "crew data",
        supersededAt: null,
        projectId: null,
      },
    ];
    const book = {
      entries,
      company,
      setCode: LUMEN_SET.code,
      projectId: 1,
      asOf: "2026-12-17",
    };
    const issued = JSON.stringify(
      applyCostBookRates([removal], book, resolver),
    );
    const edited = [
      { ...company[0], version: 2, laborHours: 0.6, id: 10 },
      { ...company[0], supersededAt: "2026-12-17T00:00:00Z" },
    ];
    const [now] = applyCostBookRates(
      [removal],
      { ...book, company: edited },
      resolver,
    );
    expect(now.laborHours).toBe(0.6);
    expect(now.costRef?.ref).toBe(
      "lumen-historical-v1:demo_light_fixture+co:demo_light_fixture@v2",
    );
    const snap = JSON.parse(issued)[0] as BidLine;
    expect(snap.laborHours).toBe(0.5);
    expect(snap.materialRate).toBe(0); // explicit zero survives
    expect(entries.find((e) => e.key === "demo_light_fixture")?.material).toBe(
      1,
    );
  });

  it("package budget is not material and marks the line awaiting vendor pricing", () => {
    const fixture = bidLine({
      description: "Furnish & Install F1 - LED Troffer",
      definition: { key: "AMS|F1", tag: "F1", building: "AMS" } as never,
    });
    const [l] = applyCostBookRates(
      [fixture],
      { entries, company: [], setCode: LUMEN_SET.code, projectId: 1 },
      resolver,
    );
    expect(l.costRef?.ref).toBe("lumen-historical-v1:light_fixture");
    expect(l.materialRate).toBe(15);
    expect(l.awaitingQuote).toEqual({
      package: "lighting",
      budgetPerUnit: null,
    });
    const panel = bidLine({ description: "Panelboard LP-1 225A", qty: 1 });
    const [p] = applyCostBookRates(
      [panel],
      { entries, company: [], setCode: LUMEN_SET.code, projectId: 1 },
      resolver,
    );
    expect(p.materialRate).toBe(200);
    expect(p.awaitingQuote).toEqual({ package: "gear", budgetPerUnit: 3800 });
    const est = estimateLinesFromBid({ lines: [l, p] } as never);
    expect(est.map((e) => e.awaitingQuote?.package)).toEqual([
      "lighting",
      "gear",
    ]);
  });

  it("unsupported larger sizes and unmatched items stay missing (no clamping, no invented rate)", () => {
    const big = bidLine({ description: "Switchboard MSB 5000A", qty: 1 });
    const odd = bidLine({ description: "Custom kinetic sculpture", qty: 1 });
    const [b, o] = applyCostBookRates(
      [big, odd],
      { entries, company: [], setCode: LUMEN_SET.code, projectId: 1 },
      resolver,
    );
    expect(b.materialRate).toBeNull();
    expect(b.notes.join(" ")).toMatch(/not clamped/);
    expect(o.materialRate).toBeNull();
    expect(o.costRef?.status).toBe("missing");
  });
});
