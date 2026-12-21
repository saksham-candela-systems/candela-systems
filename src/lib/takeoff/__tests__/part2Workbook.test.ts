// @vitest-environment node
/**
 * Part 2: integration repairs (variants, furnished-by-others, equipment
 * actions, minimum quantities), Price Book matching of typed units/sizes,
 * and the single workbook model (screen = export).
 */
import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import csv from "@/lib/costBook/data/lumen-historical-v1.csv?raw";
import { LUMEN_SET, parseCostBookCsv } from "@/lib/costBook/parse";
import * as resolve from "@/lib/costBook/resolve";
import { applyCostBookRates } from "../bid/pricing";
import { deviceVisionLines } from "../bid/build";
import type { BidLine, BidResult } from "../bid/types";
import { pictureEquipmentObs } from "../evidence/deviceAdapter";
import { mergeEquipment } from "../evidence/equipment";
import {
  buildBidWorkbook,
  cachedNumber,
  FIRST_DATA_ROW,
  HEADER_ROW,
  TRADE_COLUMNS,
  writeBidWorkbook,
} from "../est/bidWorkbook";
import { estimateLinesFromBid, estimateSettingsFromBid } from "../est/fromBid";
import { applyLineEdits } from "../est/lineEdits";
import { lineBlockers } from "../est/readiness";
import { readinessOf, summarizeEstimate } from "../est/workbook";
import type { PageRecord, SheetIssue } from "../lighting/types";

const entries = parseCostBookCsv(csv).entries.map((e, i) => ({
  ...e,
  id: i + 1,
  setCode: LUMEN_SET.code,
}));
const book = { entries, company: [], setCode: LUMEN_SET.code, projectId: 1 };

const line = (over: Partial<BidLine>): BidLine => ({
  id: over.id ?? `l-${Math.random()}`,
  trade: "electrical",
  csi: "260000",
  csiTitle: "ELECTRICAL",
  csiFromSpecs: false,
  scope: "new",
  code: null,
  description: "Item",
  unit: "EA",
  perSheet: { E101: over.qty ?? 1 },
  qty: 1,
  dwg: "E101",
  details: "",
  scheduleQty: null,
  scheduleSource: null,
  materialRate: null,
  laborHours: null,
  rateSource: null,
  notes: [],
  building: null,
  ...over,
});

describe("Price Book: typed unit / family / size", () => {
  it("wireway 125 LF stays LF and prices at $15/LF + 0.12 h/LF", () => {
    const [p] = applyCostBookRates(
      [
        line({
          description: "Furnish & Install Wireway 6x6",
          itemType: "wireway_lf",
          unit: "LF",
          qty: 125,
          category: "raceway_wire",
        }),
      ],
      book,
      resolve,
    );
    expect(p.unit).toBe("LF");
    expect(p.materialRate).toBe(15);
    expect(p.laborHours).toBe(0.12);
  });
  it.each([
    ["Duplex Receptacle", "EA", undefined, "receptacle_duplex"],
    [
      "60A Disconnect Switch",
      "EA",
      { size: "60A", poles: 2, amps: 60, kva: null, voltage: null },
      "disconnect@60",
    ],
    [
      "Panelboard LP-1",
      "EA",
      { size: null, poles: null, amps: 225, kva: null, voltage: null },
      "panelboard@225",
    ],
    ['3/4" EMT conduit', "LF", undefined, "conduit_emt@0.75"],
    ['1 1/4" PVC conduit', "LF", undefined, "conduit_pvc@1.25"],
    ["#12 AWG THHN copper wire", "LF", undefined, "wire_cu@12"],
  ])("%s → %s", (desc, unit, rating, key) => {
    const [p] = applyCostBookRates(
      [
        line({
          description: desc,
          unit: unit as "EA" | "LF",
          rating: rating as BidLine["rating"],
          itemType: /disconnect/i.test(desc) ? "disconnect" : undefined,
        }),
      ],
      book,
      resolve,
    );
    expect(p.rateSource).toContain(key);
  });
  it("unknown or incompatible sizes stay unresolved", () => {
    const [a, c] = applyCostBookRates(
      [
        line({
          description: "Disconnect Switch",
          itemType: "disconnect",
          unit: "EA",
        }),
        line({
          description: "Disconnect Switch",
          itemType: "disconnect",
          unit: "EA",
          rating: {
            size: "1200A",
            poles: 3,
            amps: 1200,
            kva: null,
            voltage: null,
          },
        }),
      ],
      book,
      resolve,
    );
    expect(a.materialRate).toBeNull();
    expect(c.materialRate).toBeNull();
  });
  it("furnished by others: supply not priced, installation labor kept", () => {
    const [p] = applyCostBookRates(
      [line({ description: "Duplex Receptacle", supply: "install_only" })],
      book,
      resolve,
    );
    expect(p.materialRate).toBe(0);
    expect(p.laborHours).toBe(0.4);
    expect(p.rateSource).toMatch(/install only/);
  });
});

const sheet = (n: string, sha: string): SheetIssue => ({
  sheet: n,
  title: null,
  kind: "other_electrical",
  fileName: "f.pdf",
  fileSha: sha,
  page: 1,
  issue: "Base set",
  addendumNo: null,
  supersedes: [],
  superseded: false,
  hasText: true,
  building: "A",
});
const obs = (size: string, poles: number, qty: number) => ({
  system: "electrical" as const,
  category: "gear" as const,
  itemType: "disconnect",
  symbol: "DS",
  definition: "Disconnect switch",
  definitionSheet: "E001",
  action: "new" as const,
  viewScope: "BASE",
  qty,
  size,
  poles,
  box: null,
  ambiguous: false,
  note: null,
});

describe("integration repairs", () => {
  it("60A/2P and 100A/3P disconnects with one symbol stay separate and carry typed ratings", () => {
    const r = deviceVisionLines(
      [sheet("E101", "a")],
      [
        {
          fileSha: "a",
          page: 1,
          kind: "other_electrical",
          deviceVisionSystems: ["electrical"],
          deviceVisionComplete: true,
          deviceVision: [obs("60A", 2, 3), obs("100A", 3, 1)],
        } as unknown as PageRecord,
      ],
      [],
      [],
      null,
    );
    expect(r.lines).toHaveLength(2);
    const sixty = r.lines.find((l) => l.rating?.amps === 60);
    expect(sixty?.qty).toBe(3);
    expect(sixty?.rating?.poles).toBe(2);
    const [p60, p100] = applyCostBookRates(r.lines, book, resolve);
    expect(p60.rateSource).toContain("disconnect@60");
    expect(p100.rateSource).toContain("disconnect@100");
  });

  it("equipment keeps remove / relocate / remain / new actions and alternate scope", () => {
    const eq = mergeEquipment(
      pictureEquipmentObs(
        [
          {
            tag: "LP-1",
            kind: "panelboard",
            amps: 100,
            kva: null,
            voltage: null,
            action: "remove",
            context: "riser",
            note: null,
          },
          {
            tag: "LP-1",
            kind: "panelboard",
            amps: 225,
            kva: null,
            voltage: null,
            action: "new",
            context: "riser",
            note: null,
          },
          {
            tag: "DS-2",
            kind: "disconnect",
            amps: 60,
            kva: null,
            voltage: null,
            action: "relocate",
            context: "plan",
            note: null,
            scope: "EC-1",
          },
        ],
        { building: "A", sheet: "E601" },
      ),
    );
    expect(eq.map((e) => `${e.tag}:${e.action}:${e.viewScope}`).sort()).toEqual(
      ["DS-2:relocate:EC-1", "LP-1:new:BASE", "LP-1:remove:BASE"],
    );
    expect(eq.every((e) => e.conflict === null)).toBe(true);
  });

  it("a minimum quantity keeps its subtotal but blocks the final total", () => {
    const bid = {
      lines: [
        line({
          id: "m",
          description: "GFI Receptacle",
          qty: 6,
          qtyAtLeast: true,
          materialRate: 34,
          laborHours: 0.45,
        }),
      ],
    } as unknown as BidResult;
    const [e] = estimateLinesFromBid(bid);
    expect(e.status).toBe("MINIMUM QUANTITY");
    expect(e.qtyComplete).toBe(false);
    const bl = lineBlockers([e], [e.building]);
    expect(
      bl.some((b) => b.kind === "quantity" && /at least 6/.test(b.message)),
    ).toBe(true);
  });
});

// ─── workbook model ─────────────────────────────────────────────────────────

function sampleBid(): BidResult {
  return {
    builtAt: "2026-12-21",
    header: {
      projectName: "Test School",
      client: null,
      bidDate: null,
      addendaReviewed: null,
      preparedDate: "2026-12-21",
      sources: {},
    },
    prefixesFound: ["E"],
    index: [
      {
        sheet: "E101",
        title: "POWER PLAN",
        discipline: "electrical",
        trade: "electrical",
        issue: "Base set",
        fileName: "e.pdf",
        page: 1,
        status: "current",
        supersededBy: null,
      },
    ],
    unreadable: [],
    specSections: [],
    lines: [
      line({
        id: "rec",
        description: "Duplex Receptacle",
        csi: "262726",
        qty: 10,
        materialRate: 24,
        laborHours: 0.4,
      }),
      line({
        id: "ww",
        description: "Wireway",
        csi: "260534",
        qty: 125,
        unit: "LF",
        materialRate: 15,
        laborHours: 0.12,
      }),
      line({
        id: "jb",
        description: "Junction box",
        csi: "260533",
        qty: null,
        perSheet: { E101: null },
      }),
      line({
        id: "av",
        trade: "av",
        description: "Projector",
        csi: "274100",
        qty: 2,
        materialRate: null,
        laborHours: 3,
      }),
    ],
    alternates: [],
    allowances: [],
    checks: [],
    openItems: [],
    mismatches: [],
  } as BidResult;
}

describe("one workbook model: screen = export", () => {
  const bid = sampleBid();
  const st = estimateSettingsFromBid(bid, {}, []);
  st.laborRate = { value: 100, source: "test" };
  const base = estimateLinesFromBid(bid);
  const lines = applyLineEdits(base, [
    {
      id: 1,
      lineId: "rec@UNASSIGNED",
      field: "qty",
      expression: "8+2+1",
      value: 11,
      prevExpression: null,
      prevValue: 10,
      actor: "Tester",
      at: "2026-12-21T00:00:00Z",
    },
    {
      id: 2,
      lineId: "rec@UNASSIGNED",
      field: "qty",
      expression: "1+1",
      value: 2,
      prevExpression: "8+2+1",
      prevValue: 11,
      actor: "Tester",
      at: "2026-12-21T00:01:00Z",
    },
  ]);
  const summary = summarizeEstimate(lines, st);
  const wb = buildBidWorkbook({
    bid,
    lines,
    st,
    summary,
    blockers: readinessOf(lines, st),
    costBookRef: "lumen-historical-v1",
    status: "Draft",
  });

  it("Summary first, then trade sheets with scope, then supporting sheets", () => {
    expect(wb.sheets.map((s) => s.name)).toEqual([
      "Summary",
      "Electrical",
      "AV",
      "Review Flags",
      "Takeoff",
      "Sheets",
      "Vendor RFQ",
      "Assumptions",
    ]);
  });
  it("trade header is row 22 in the exact column order, data from row 23", () => {
    const el = wb.sheets[1].sheet;
    expect(
      el.rows[HEADER_ROW - 1].map((c) => (c && c.t === "s" ? c.v : "")),
    ).toEqual([...TRADE_COLUMNS]);
    expect(wb.sheets[1].meta[FIRST_DATA_ROW]?.kind).toBe("division");
  });
  it("an expression stays visible while calculations use its value; extensions = qty × rate", () => {
    const ws = wb.sheets[1];
    const r = Number(
      Object.entries(ws.meta).find(
        ([, m]) => m.lineId === "rec@UNASSIGNED",
      )?.[0],
    );
    const row = ws.sheet.rows[r - 1];
    expect(row[6]).toMatchObject({ t: "s", v: "1+1" });
    expect(row[5]).toMatchObject({ t: "f", f: "1+1" });
    expect(cachedNumber(row[5] ?? undefined)).toBe(2);
    expect(cachedNumber(row[9] ?? undefined)).toBe(48);
    expect(cachedNumber(row[11] ?? undefined)).toBeCloseTo(0.8);
  });
  it("unknown quantity is blank, the subtotal is a labeled known portion and the bid total is blocked", () => {
    const ws = wb.sheets[1];
    const r = Number(
      Object.entries(ws.meta).find(
        ([, m]) => m.lineId === "jb@UNASSIGNED",
      )?.[0],
    );
    expect(ws.sheet.rows[r - 1][5]?.t).toBe("b");
    expect(wb.complete).toBe(false);
    expect(wb.bidTotal).toBeNull();
  });
  it("Summary trade totals reconcile with the lines and the pricing recap", () => {
    const el = wb.tradeTotals.find((t) => t.trade === "Electrical");
    expect(el?.material).toBe(2 * 24 + 125 * 15);
    expect(el?.hours).toBeCloseTo(2 * 0.4 + 125 * 0.12);
    expect(el?.labor).toBeCloseTo((2 * 0.4 + 125 * 0.12) * 100);
    const recapMat = summary.rows.find(
      (r) => r.label === "TOTAL MATERIAL COST",
    )?.value;
    if (recapMat !== null && recapMat !== undefined)
      expect(recapMat).toBeCloseTo(
        wb.tradeTotals.reduce((a, t) => a + t.material, 0),
      );
  });
  it("the exported .xlsx contains the same sheets, formulas and cached values", () => {
    const files = unzipSync(writeBidWorkbook(wb));
    const book = strFromU8(files["xl/workbook.xml"]);
    for (const n of [
      "Summary",
      "Electrical",
      "AV",
      "Review Flags",
      "Assumptions",
    ])
      expect(book).toContain(`name="${n}"`);
    const sheet2 = strFromU8(files["xl/worksheets/sheet2.xml"]);
    expect(sheet2).toContain("<f>1+1</f>");
    expect(sheet2).toMatch(
      /<f>IF\(AND\(ISNUMBER\(F\d+\),ISNUMBER\(I\d+\)\),F\d+\*I\d+,&quot;&quot;\)<\/f><v>48<\/v>/,
    );
  });
});
