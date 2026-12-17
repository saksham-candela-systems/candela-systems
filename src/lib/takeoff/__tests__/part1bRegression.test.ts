/**
 * Part 1B regressions on synthetic records: building-scoped regular trade
 * definitions, building identity and saved issue choices in the general
 * takeoff, no equal-count duplicate proof, and validated issue evidence.
 */
import { describe, expect, it } from "vitest";
import { buildBid } from "../bid/build";
import { estimateLinesFromBid } from "../est/fromBid";
import {
  buildingFromDrawingNumber,
  compareIssueEvidence,
  parseIssueBlock,
  validateIssueEvidence,
} from "../issueEvidence";
import { buildLightingResult } from "../lighting/build";
import type {
  CompactItem,
  PageRecord,
  SheetKind,
  TakeoffDecision,
} from "../lighting/types";
import {
  aggregateDetections,
  type DetectionInput,
  decideDetections,
  makeIssueDecision,
  resolveSheetCopies,
  type SheetCopyInfo,
} from "../quantities";

// ─── newer package path: regular trade definitions ──────────────────────

function tpage(p: {
  sha: string;
  page: number;
  sheet: string;
  building: string | null;
  kind: SheetKind;
  title: string;
  legend?: { tag: string; description: string; condition: string }[];
  items?: [string, number, number][];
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
    tokens: [],
    excludedRegions: [],
    markers: [],
    schedule: null,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
    textItems: (p.items ?? []).map(
      ([s, x, y]) => [s, x, y, 0.01, 0.008] as CompactItem,
    ),
    legendSymbols: p.legend,
  };
}

function trades(pages: PageRecord[]) {
  const lighting = buildLightingResult({
    files: [],
    pages,
    projectName: "T",
    decisions: [],
  });
  return buildBid({ files: [], pages, lighting });
}

const legend = (
  sha: string,
  building: string | null,
  defs: [string, string][],
) =>
  tpage({
    sha,
    page: 1,
    sheet: "E001",
    building,
    kind: "legend",
    title: "ELECTRICAL LEGEND AND SYMBOLS",
    legend: defs.map(([tag, description]) => ({
      tag,
      description,
      condition: "new",
    })),
  });
const plan = (
  sha: string,
  building: string | null,
  items: [string, number, number][],
  sheet = "E201",
) =>
  tpage({
    sha,
    page: 2,
    sheet,
    building,
    kind: "other",
    title: "FIRST FLOOR POWER PLAN",
    items,
  });

const d1Lines = (pages: PageRecord[]) =>
  trades(pages).lines.filter((l) => l.code === "D1");

describe("1B-A. same regular trade code, different building definitions", () => {
  const pages = [
    legend("a", "AMS", [["D1", "DUPLEX RECEPTACLE MODEL A"]]),
    plan("a", "AMS", [["D1", 0.3, 0.3]]),
    legend("c", "CRES", [["D1", "QUAD RECEPTACLE MODEL B"]]),
    plan("c", "CRES", [["D1", 0.3, 0.3]]),
  ];

  it("emits one correctly described line per building, qty 1 each, no conflict", () => {
    const bid = trades(pages);
    const lines = bid.lines.filter((l) => l.code === "D1");
    expect(lines).toHaveLength(2);
    const ams = lines.find((l) => l.building === "AMS");
    const cres = lines.find((l) => l.building === "CRES");
    expect(ams?.description).toMatch(/Duplex Receptacle Model A/i);
    expect(cres?.description).toMatch(/Quad Receptacle Model B/i);
    expect(ams?.qty).toBe(1);
    expect(cres?.qty).toBe(1);
    expect(ams?.definition?.building).toBe("AMS");
    expect(cres?.definition?.key).not.toBe(ams?.definition?.key);
    expect(Object.keys(ams?.perSheet ?? {})).toEqual(["AMS-E201"]);
    expect(Object.keys(cres?.perSheet ?? {})).toEqual(["CRES-E201"]);
    expect(bid.openItems.join("\n")).not.toMatch(
      /defined differently|conflicting/,
    );
  });

  it("rates attach to the right product and survive into estimate lines", () => {
    const bid = trades(pages);
    const priced = bid.lines.map((l) =>
      l.code === "D1"
        ? {
            ...l,
            materialRate: l.building === "AMS" ? 12 : 40,
            laborHours: l.building === "AMS" ? 0.3 : 0.5,
          }
        : l,
    );
    const est = estimateLinesFromBid({ ...bid, lines: priced }).filter((e) =>
      /Receptacle/i.test(e.description),
    );
    expect(est).toHaveLength(2);
    const a = est.find((e) => e.building === "AMS");
    const c = est.find((e) => e.building === "CRES");
    expect(a?.description).toMatch(/Duplex/i);
    expect(a?.materialRate).toBe(12);
    expect(a?.hoursPerUnit).toBe(0.3);
    expect(c?.description).toMatch(/Quad/i);
    expect(c?.materialRate).toBe(40);
    expect(c?.hoursPerUnit).toBe(0.5);
    expect(a?.definitionKey).not.toBe(c?.definitionKey);
  });

  it("an unknown-building plan does not borrow a building's definition", () => {
    const lines = d1Lines([
      ...pages,
      plan("u", null, [["D1", 0.3, 0.3]], "E202"),
    ]);
    expect(lines.every((l) => l.building !== null)).toBe(true);
    expect(lines.reduce((s, l) => s + (l.qty ?? 0), 0)).toBe(2);
  });
});

describe("1B-B. same building, repeated code in different contexts", () => {
  it("conflicting definitions in one legend scope stay unresolved", () => {
    const lines = d1Lines([
      legend("a", "AMS", [
        ["D1", "DUPLEX RECEPTACLE MODEL A"],
        ["D1", "DATA OUTLET CAT6"],
      ]),
      plan("a", "AMS", [["D1", 0.3, 0.3]]),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].qty).toBeNull();
    expect(lines[0].definition).toBeNull();
    expect(lines[0].notes.join(" ")).toMatch(
      /Definition unresolved.*Known count 1/,
    );
  });

  it("different legend series in one building are not merged", () => {
    const pages = [
      legend("a", "AMS", [["D1", "DUPLEX RECEPTACLE MODEL A"]]),
      plan("a", "AMS", [["D1", 0.3, 0.3]]),
      tpage({
        sha: "a",
        page: 3,
        sheet: "T001",
        building: "AMS",
        kind: "legend",
        title: "TECHNOLOGY LEGEND AND SYMBOLS",
        legend: [
          { tag: "D1", description: "DATA DROP CAT6", condition: "new" },
        ],
      }),
      tpage({
        sha: "a",
        page: 4,
        sheet: "T201",
        building: "AMS",
        kind: "other",
        title: "FIRST FLOOR TECHNOLOGY PLAN",
        items: [["D1", 0.4, 0.4]],
      }),
    ];
    const lines = d1Lines(pages);
    const descs = lines.map((l) => l.description).join(" | ");
    expect(descs).toMatch(/Duplex/i);
    expect(lines.every((l) => l.qty === 1 || l.qty === null)).toBe(true);
    expect(lines.filter((l) => /Duplex/i.test(l.description))).toHaveLength(1);
    expect(lines.find((l) => /Duplex/i.test(l.description))?.perSheet).toEqual({
      "AMS-E201": 1,
    });
  });
});

// ─── general takeoff ─────────────────────────────────────────────────────

function det(p: Partial<DetectionInput> & { id: string }): DetectionInput {
  return {
    sheetId: 1,
    sheetLabel: "E101",
    sheetKey: "E101",
    sheetKind: "plan",
    floor: "Level 1",
    symbolKey: "SD",
    tag: "SD",
    discipline: "fire_alarm",
    condition: "new",
    region: "Corridor",
    qty: 1,
    unit: "EA",
    basis: "counted",
    context: "plan",
    ambiguous: false,
    locator: null,
    identityVersion: 1,
    ...p,
  };
}

const info = (
  p: Partial<SheetCopyInfo> & { sheetId: number },
): SheetCopyInfo => ({
  sheetKey: "E101",
  sheetLabel: "E101",
  building: "AMS",
  fileHash: `h${p.sheetId}`,
  page: 1,
  issueBlockText: null,
  revision: null,
  revisionDate: null,
  identityVersion: 1,
  ...p,
});

describe("1B-C. general workflow building identity", () => {
  it("assigns a building only from the drawing-number cell", () => {
    expect(buildingFromDrawingNumber("AMS E-101").building).toBe("AMS");
    expect(buildingFromDrawingNumber("CRES | E101").building).toBe("CRES");
    expect(buildingFromDrawingNumber("E-101").building).toBeNull();
    expect(buildingFromDrawingNumber("AMS CRES E-101").building).toBeNull();
    expect(buildingFromDrawingNumber(null).building).toBeNull();
  });

  it("AMS-E101 and CRES-E101 stay separate even with identical counts/dates", () => {
    const same = {
      revisionDate: "09-02-2025",
      issueBlockText: "09-02-2025 BID",
    };
    const ds = [
      det({
        id: "a",
        sheetId: 1,
        building: "AMS",
        fileHash: "x",
        page: 1,
        ...same,
      }),
      det({
        id: "c",
        sheetId: 2,
        building: "CRES",
        fileHash: "y",
        page: 1,
        ...same,
      }),
    ];
    const dec = decideDetections(ds);
    expect(dec.every((d) => !d.excludedReason && !d.unresolvedIssue)).toBe(
      true,
    );
    const rows = aggregateDetections(ds, dec);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.building).sort()).toEqual(["AMS", "CRES"]);
    expect(rows.every((r) => r.qty === 1)).toBe(true);
  });

  it("unknown building is not evidence of sameness", () => {
    const ds = [
      det({ id: "a", sheetId: 1, building: null, fileHash: "x", page: 1 }),
      det({ id: "b", sheetId: 2, building: null, fileHash: "x", page: 1 }),
      det({
        id: "k",
        sheetId: 3,
        building: "AMS",
        sheetKey: "E900",
        fileHash: "z",
        page: 1,
      }),
    ];
    const dec = decideDetections(ds);
    expect(dec.find((d) => d.id === "a")?.unresolvedIssue).toMatch(
      /building not read/,
    );
    const row = aggregateDetections(ds, dec).find((r) => r.building === null);
    expect(row?.qty).toBeNull();
  });

  it("relocations in different buildings survive as separate rows", () => {
    const ds = [
      det({
        id: "a",
        sheetId: 1,
        building: "AMS",
        condition: "relocated",
        fileHash: "x",
      }),
      det({
        id: "c",
        sheetId: 2,
        building: "CRES",
        condition: "relocated",
        fileHash: "y",
      }),
    ];
    const rows = aggregateDetections(ds, decideDetections(ds));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.qty === 1 && r.condition === "relocated")).toBe(
      true,
    );
  });

  it("legacy runs keep their old row keys and are not given a building", () => {
    const ds = [
      det({ id: "a", building: undefined, identityVersion: undefined }),
    ];
    const [row] = aggregateDetections(ds, decideDetections(ds));
    expect(row.rowKey).toBe("fire_alarm|SD|new|EA");
    expect(row.building).toBeNull();
  });

  it("legacy duplicate sheets require review instead of first-read-wins", () => {
    const ds = [
      det({
        id: "a",
        sheetId: 1,
        building: null,
        identityVersion: null,
        fileHash: "x",
      }),
      det({
        id: "b",
        sheetId: 2,
        building: null,
        identityVersion: null,
        fileHash: "y",
      }),
    ];
    const dec = decideDetections(ds);
    expect(dec[0].unresolvedIssue).toMatch(/before building identity/);
  });
});

describe("1B-D. equal counts are not duplicate proof", () => {
  it("equal-count copies with different positions/specs stay unresolved", () => {
    const ds = [
      det({ id: "a", sheetId: 1, qty: 3, region: "Room 101", fileHash: "x" }),
      det({ id: "b", sheetId: 2, qty: 3, region: "Room 205", fileHash: "y" }),
    ];
    const dec = decideDetections(ds);
    expect(dec.every((d) => d.unresolvedIssue)).toBe(true);
    const [row] = aggregateDetections(ds, dec);
    expect(row.qty).toBeNull();
    expect(row.knownQty).toBe(0);
  });

  it("the same source page supplied twice is counted once, with evidence", () => {
    const ds = [
      det({
        id: "a",
        sheetId: 1,
        qty: 3,
        fileHash: "same",
        page: 4,
        building: "AMS",
      }),
      det({
        id: "b",
        sheetId: 2,
        qty: 3,
        fileHash: "same",
        page: 4,
        building: "AMS",
      }),
    ];
    const dec = decideDetections(ds);
    expect(dec.find((d) => d.id === "b")?.excludedReason).toMatch(
      /same source page.*identical file content hash/,
    );
    expect(aggregateDetections(ds, dec)[0].qty).toBe(3);
  });
});

describe("1B-E. saved issue choice in the general workflow", () => {
  const sheets = [info({ sheetId: 1 }), info({ sheetId: 2 })];
  const ds = [
    det({
      id: "a",
      sheetId: 1,
      building: "AMS",
      fileHash: "h1",
      page: 1,
      qty: 2,
    }),
    det({
      id: "b",
      sheetId: 2,
      building: "AMS",
      fileHash: "h2",
      page: 1,
      qty: 5,
    }),
  ];
  const group = resolveSheetCopies(sheets).groups[0];
  const decision = makeIssueDecision({
    group,
    sheets,
    sheetId: 2,
    reason: "Architect confirmed copy 2",
    actor: "Estimator",
    at: new Date("2026-12-16T10:00:00Z"),
  });

  it("records selected/rejected candidates, identity, versions, reason, actor", () => {
    expect(decision.subject).toBe("AMS|E101");
    expect(decision.choice).toEqual({ fileSha: "h2", page: 1 });
    expect(decision.rejected).toEqual([{ fileSha: "h1", page: 1 }]);
    expect(decision.building).toBe("AMS");
    expect(decision.candidates?.every((c) => c.version === 1)).toBe(true);
    expect(decision.actor).toBe("Estimator");
  });

  it("applies on rebuild and gives the chosen copy's count", () => {
    const dec = decideDetections(ds, { sheets, issueDecisions: [decision] });
    const [row] = aggregateDetections(ds, dec);
    expect(row.qty).toBe(5);
    expect(dec.find((d) => d.id === "a")?.excludedReason).toMatch(
      /estimator selected/,
    );
  });

  it("goes stale when a candidate changes", () => {
    const changed = [
      info({ sheetId: 1 }),
      info({ sheetId: 2, fileHash: "h2b" }),
    ];
    const r = resolveSheetCopies(changed, [decision]);
    expect(r.groups[0].status).toBe("unresolved");
    expect(r.groups[0].decision?.state).toBe("stale");
    const reread = [
      info({ sheetId: 1 }),
      info({ sheetId: 2, identityVersion: 2 }),
    ];
    expect(
      resolveSheetCopies(reread, [decision]).groups[0].decision?.state,
    ).toBe("stale");
  });

  it("refuses empty reasons and non-candidates", () => {
    expect(() =>
      makeIssueDecision({
        group,
        sheets,
        sheetId: 2,
        reason: " ",
        actor: null,
        at: new Date(),
      }),
    ).toThrow(/reason/);
    expect(() =>
      makeIssueDecision({
        group,
        sheets,
        sheetId: 9,
        reason: "x",
        actor: null,
        at: new Date(),
      }),
    ).toThrow(/not one of/);
  });
});

describe("1B-F. issue evidence is validated in code", () => {
  it("licence expiry, seal and plot dates never become issue evidence", () => {
    const { entries, rejected } = parseIssueBlock(
      "LICENSE EXP. 12-31-2027\nPLOTTED 03-04-2026\n09-02-2025 BID",
    );
    expect(entries.map((e) => e.date)).toEqual(["2025-09-02"]);
    expect(rejected).toHaveLength(2);
  });

  it("a model-reported expiry date cannot supersede a valid issue", () => {
    const a = validateIssueEvidence({
      blockText: "LICENSE EXP 12-31-2027\n09-02-2025 BID",
      reportedDate: "12-31-2027",
    });
    expect(a.status).toBe("unverified");
    const ds = [
      det({
        id: "a",
        sheetId: 1,
        fileHash: "x",
        revisionDate: "12-31-2027",
        issueBlockText: "LICENSE EXP 12-31-2027\n09-02-2025 BID",
        qty: 9,
      }),
      det({
        id: "b",
        sheetId: 2,
        fileHash: "y",
        revisionDate: "10-06-2025",
        issueBlockText: "09-02-2025 BID\n10-06-2025 BID ADDENDUM #1",
        qty: 4,
      }),
    ];
    const dec = decideDetections(ds);
    expect(dec.every((d) => d.unresolvedIssue)).toBe(true);
  });

  it("a validated later issue supersedes regardless of page order", () => {
    const ds = [
      det({
        id: "new",
        sheetId: 9,
        building: "AMS",
        fileHash: "x",
        qty: 4,
        revisionDate: "10-06-2025",
        issueBlockText: "09-02-2025 BID\n10-06-2025 BID ADDENDUM #1",
      }),
      det({
        id: "old",
        sheetId: 1,
        building: "AMS",
        fileHash: "y",
        qty: 9,
        revisionDate: "09-02-2025",
        issueBlockText: "09-02-2025 BID",
      }),
    ];
    const dec = decideDetections(ds);
    expect(aggregateDetections(ds, dec)[0].qty).toBe(4);
  });

  it("invalid calendar dates, unlabelled dates and ambiguous labels are not evidence", () => {
    expect(parseIssueBlock("13-45-2025 BID").entries).toHaveLength(0);
    expect(parseIssueBlock("09-02-2025 JOHN SMITH").entries).toHaveLength(0);
    const revA = validateIssueEvidence({ blockText: "REV A" });
    const revB = validateIssueEvidence({ blockText: "REV B" });
    expect(compareIssueEvidence(revA, revB)).toBeNull();
  });

  it("dates contradicting sequence numbers make the evidence a conflict", () => {
    const e = validateIssueEvidence({
      blockText: "10-06-2025 REV 1\n09-02-2025 REV 2",
    });
    expect(e.status).toBe("conflict");
    const a = validateIssueEvidence({ blockText: "10-06-2025 REV 1" });
    const b = validateIssueEvidence({ blockText: "09-02-2025 REV 2" });
    expect(compareIssueEvidence(a, b)).toBeNull();
  });

  it("lighting path: addendum file numbers and filename order do not choose", () => {
    const mk = (sha: string, addendumNo: number, titleBlock: string) => ({
      ...tpage({
        sha,
        page: 1,
        sheet: "E101",
        building: "AMS",
        kind: "lighting_plan" as SheetKind,
        title: "LIGHTING PLAN",
        titleBlock,
      }),
      fileKind: "addendum" as const,
      addendumNo,
    });
    const r = buildLightingResult({
      files: [],
      pages: [mk("z9", 9, "09-02-2025 BID"), mk("a1", 1, "09-02-2025 BID")],
      projectName: "T",
      decisions: [] as TakeoffDecision[],
    });
    const e101 = r.sheets.filter((s) => s.sheet === "AMS-E101");
    expect(e101.every((s) => s.status === "unresolved")).toBe(true);
  });

  it("lighting path: identical text with an unknown building in a multi-building set is not reconciled", () => {
    const pages = [
      tpage({
        sha: "p",
        page: 1,
        sheet: "E101",
        building: null,
        kind: "lighting_plan",
        title: "LIGHTING PLAN",
      }),
      tpage({
        sha: "q",
        page: 1,
        sheet: "E101",
        building: null,
        kind: "lighting_plan",
        title: "LIGHTING PLAN",
      }),
      tpage({
        sha: "r",
        page: 1,
        sheet: "E102",
        building: "AMS",
        kind: "lighting_plan",
        title: "LIGHTING PLAN",
      }),
    ].map((p) => ({
      ...p,
      tokens: [{ str: "F1", box: { x: 0.2, y: 0.2, w: 0.01, h: 0.01 } }],
    }));
    const r = buildLightingResult({
      files: [],
      pages,
      projectName: "T",
      decisions: [],
    });
    expect(
      r.sheets
        .filter((s) => s.sheet === "E101")
        .every((s) => s.status === "unresolved"),
    ).toBe(true);
  });
});
