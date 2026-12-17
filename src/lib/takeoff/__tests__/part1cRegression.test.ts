/**
 * Part 1C regressions on synthetic records: unknown building is never
 * identity proof, partial tag fingerprints never prove equivalence, and
 * base/addendum file classification never orders issues.
 */
import { describe, expect, it } from "vitest";
import { buildLightingResult, contentFingerprint } from "../lighting/build";
import type {
  CompactItem,
  PageRecord,
  ScheduleRow,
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

// ─── general workflow ────────────────────────────────────────────────────

const info = (
  p: Partial<SheetCopyInfo> & { sheetId: number },
): SheetCopyInfo => ({
  sheetKey: "E101",
  sheetLabel: "E101",
  building: null,
  fileHash: `h${p.sheetId}`,
  page: 1,
  issueBlockText: null,
  revision: null,
  revisionDate: null,
  identityVersion: 1,
  ...p,
});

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

const reproA = () => [
  info({
    sheetId: 1,
    fileHash: "a",
    revisionDate: "09-02-2025",
    issueBlockText: "09-02-2025 BID",
  }),
  info({
    sheetId: 2,
    fileHash: "b",
    revisionDate: "10-06-2025",
    issueBlockText: "10-06-2025 BID ADDENDUM",
  }),
];

describe("1C-1A. general workflow: all buildings unknown", () => {
  it("does not compare issues of copies whose building is unestablished", () => {
    const { bySheet, groups } = resolveSheetCopies(reproA());
    expect(groups).toHaveLength(1);
    expect(groups[0].status).toBe("unresolved");
    expect(bySheet.get(1)?.status).toBe("unresolved");
    expect(bySheet.get(2)?.status).toBe("unresolved");
    expect(bySheet.get(1)?.why).toMatch(/building not read/);
  });

  it("neither count is excluded or confirmed; unrelated known quantity stays separate", () => {
    const sheets = reproA();
    const ds = [
      det({
        id: "a",
        sheetId: 1,
        building: null,
        fileHash: "a",
        qty: 3,
        revisionDate: "09-02-2025",
        issueBlockText: "09-02-2025 BID",
      }),
      det({
        id: "b",
        sheetId: 2,
        building: null,
        fileHash: "b",
        qty: 5,
        revisionDate: "10-06-2025",
        issueBlockText: "10-06-2025 BID ADDENDUM",
      }),
      det({
        id: "k",
        sheetId: 3,
        sheetKey: "E900",
        sheetLabel: "E900",
        building: null,
        fileHash: "k",
        qty: 2,
        tag: "HS",
        symbolKey: "HS",
      }),
    ];
    const dec = decideDetections(ds, { sheets });
    expect(dec.find((d) => d.id === "a")?.excludedReason).toBeNull();
    expect(dec.find((d) => d.id === "b")?.excludedReason).toBeNull();
    expect(dec.find((d) => d.id === "a")?.unresolvedIssue).toBeTruthy();
    expect(dec.find((d) => d.id === "b")?.unresolvedIssue).toBeTruthy();
    const rows = aggregateDetections(ds, dec);
    const sd = rows.find((r) => r.rowKey.includes("|SD|"));
    expect(sd?.qty).toBeNull();
    expect(sd?.knownQty).toBe(0);
    expect(rows.find((r) => r.rowKey.includes("|HS|"))?.qty).toBe(2);
  });

  it("positive control: established AMS-E101 with a validated later issue resolves", () => {
    const sheets = reproA().map((s) => ({ ...s, building: "AMS" }));
    const { bySheet, groups } = resolveSheetCopies(sheets);
    expect(groups[0].status).toBe("resolved");
    expect(bySheet.get(1)?.status).toBe("superseded");
    expect(bySheet.get(2)?.status).toBe("current");
  });

  it("positive control: same source hash and page with established building counts once", () => {
    const sheets = [
      info({ sheetId: 1, building: "AMS", fileHash: "s", page: 4 }),
      info({ sheetId: 2, building: "AMS", fileHash: "s", page: 4 }),
    ];
    expect(resolveSheetCopies(sheets).groups[0].status).toBe("resolved");
  });

  it("positive control: a saved human choice resolves unknown-building copies and persists", () => {
    const sheets = reproA();
    const group = resolveSheetCopies(sheets).groups[0];
    const decision = makeIssueDecision({
      group,
      sheets,
      sheetId: 2,
      reason: "Architect confirmed the addendum copy",
      actor: "Estimator",
      at: new Date("2026-12-17T10:00:00Z"),
    });
    const stored = JSON.parse(JSON.stringify([decision]));
    for (let i = 0; i < 2; i++) {
      const r = resolveSheetCopies(reproA(), stored);
      expect(r.groups[0].status).toBe("resolved");
      expect(r.bySheet.get(2)?.status).toBe("current");
      expect(r.bySheet.get(1)?.status).toBe("superseded");
    }
  });
});

// ─── lighting workflow ───────────────────────────────────────────────────

const F1 = [{ str: "F1", box: { x: 0.2, y: 0.2, w: 0.01, h: 0.01 } }];

function lp(p: {
  sha: string;
  building: string | null;
  page?: number;
  sheet?: string;
  tokens?: PageRecord["tokens"];
  textItems?: CompactItem[];
  fileKind?: PageRecord["fileKind"];
  addendumNo?: number | null;
  titleBlock?: string | null;
  schedule?: ScheduleRow[] | null;
}): PageRecord {
  return {
    fileSha: p.sha,
    fileName: `${p.sha}.pdf`,
    fileKind: p.fileKind ?? "drawings",
    addendumNo: p.addendumNo ?? null,
    page: p.page ?? 1,
    hasText: true,
    sheet: p.sheet ?? "E101",
    building: p.building,
    titleBlock: p.titleBlock ?? null,
    title: "LIGHTING PLAN",
    kind: "lighting_plan",
    indexSource: "text",
    tokens: p.tokens ?? F1,
    excludedRegions: [],
    markers: [],
    schedule: p.schedule ?? null,
    abbreviations: {},
    facts: {},
    panelMentions: [],
    vision: null,
    visionError: null,
    textItems: p.textItems ?? [],
  };
}

const row = (
  tag: string,
  model: string,
  wattage: string | null = null,
): ScheduleRow => ({
  tag,
  description: "LED TROFFER 2X4",
  manufacturer: "ACME",
  model,
  mounting: null,
  voltage: null,
  wattage,
  notes: null,
  statedQty: null,
  box: null,
});

const schedule = (sha: string, building: string | null): PageRecord => ({
  ...lp({ sha, building, page: 9, sheet: "E002", tokens: [] }),
  title: "LIGHTING FIXTURE SCHEDULE",
  kind: "fixture_schedule",
  schedule: [row("F1", "MODEL-A")],
});

const build = (pages: PageRecord[], decisions: TakeoffDecision[] = []) =>
  buildLightingResult({ files: [], pages, projectName: "T", decisions });

const e101 = (r: ReturnType<typeof build>, sheet: string) =>
  r.sheets.filter((s) => s.sheet === sheet);
const f1Qty = (r: ReturnType<typeof build>, building: string | null) =>
  r.lines.find(
    (l) =>
      l.kind === "new" &&
      (l.building ?? null) === building &&
      /F1/.test(`${l.definition?.tag ?? ""} ${l.description}`),
  )?.qty;

describe("1C-1B. lighting: all buildings unknown, same tokens", () => {
  it("stays unresolved with a blocker", () => {
    const r = build([
      lp({ sha: "a", building: null }),
      lp({ sha: "b", building: null }),
    ]);
    const s = e101(r, "E101");
    expect(s.map((x) => x.status)).toEqual(["unresolved", "unresolved"]);
    expect(s.some((x) => /identical/.test(x.revisionReason ?? ""))).toBe(false);
    expect(
      r.flags.some(
        (f) => f.id === "dup-sheet-|E101" && f.severity === "blocker",
      ),
    ).toBe(true);
  });

  it("quantity is not confirmed as one or as a combined two", () => {
    const r = build([
      schedule("s", null),
      lp({ sha: "a", building: null }),
      lp({ sha: "b", building: null }),
    ]);
    const q = f1Qty(r, null);
    expect(q === null || q === undefined).toBe(true);
  });
});

describe("1C-2. lighting: partial fingerprint is not equivalence", () => {
  const A = () =>
    lp({
      sha: "a",
      building: "AMS",
      textItems: [["PROVIDE BASE BID EQUIPMENT", 0.1, 0.7, 0.3, 0.02]],
    });
  const B = () =>
    lp({
      sha: "b",
      building: "AMS",
      textItems: [
        ["OMIT THIS EQUIPMENT - ALTERNATE EC-1 ONLY", 0.1, 0.7, 0.4, 0.02],
      ],
    });

  it("documents the partial fingerprint collision (pre-fix proof path)", () => {
    expect(contentFingerprint(A())).toBe(contentFingerprint(B()));
  });

  it("different scope notes with same tags stay unresolved; F1 qty not confirmed", () => {
    const r = build([schedule("s", "AMS"), A(), B()]);
    expect(e101(r, "AMS-E101").map((x) => x.status)).toEqual([
      "unresolved",
      "unresolved",
    ]);
    expect(r.flags.some((f) => f.id === "dup-sheet-AMS|E101")).toBe(true);
    expect(f1Qty(r, "AMS")).toBeNull();
  });

  it("same tags but differing schedule model/rating are not certified equivalent", () => {
    const a = lp({
      sha: "a",
      building: "AMS",
      schedule: [row("F1", "MODEL-A", "40W")],
    });
    const b = lp({
      sha: "b",
      building: "AMS",
      schedule: [row("F1", "MODEL-Z", "60W")],
    });
    const r = build([a, b]);
    expect(e101(r, "AMS-E101").every((x) => x.status === "unresolved")).toBe(
      true,
    );
  });

  it("even fully matching text across different files needs a human choice", () => {
    const r = build([
      lp({ sha: "a", building: "AMS" }),
      lp({ sha: "b", building: "AMS" }),
    ]);
    expect(e101(r, "AMS-E101").every((x) => x.status === "unresolved")).toBe(
      true,
    );
  });

  it("positive control: same source hash and page with established identity counts once", () => {
    const r = build([
      schedule("s", "AMS"),
      lp({ sha: "a", building: "AMS" }),
      lp({ sha: "a", building: "AMS" }),
    ]);
    const s = e101(r, "AMS-E101");
    expect(s.filter((x) => x.status === "current")).toHaveLength(1);
    expect(s.filter((x) => x.status === "superseded")).toHaveLength(1);
    expect(s.find((x) => x.status === "current")?.revisionReason).toMatch(
      /same source page/,
    );
    expect(f1Qty(r, "AMS")).toBe(1);
  });

  it("positive control: same source page with UNKNOWN building is not auto-resolved", () => {
    const r = build([
      lp({ sha: "a", building: null }),
      lp({ sha: "a", building: null }),
    ]);
    expect(e101(r, "E101").every((x) => x.status === "unresolved")).toBe(true);
  });

  it("positive control: saved choice resolves and persists through rebuild", () => {
    const first = build([schedule("s", "AMS"), A(), B()]);
    const t = first.sheets.find(
      (s) => s.sheet === "AMS-E101" && s.fileSha === "a",
    );
    if (!t?.issueKey || !t.candidateSet) throw new Error("no candidate");
    const d: TakeoffDecision = {
      id: "d1",
      kind: "select_sheet_issue",
      subject: t.issueKey,
      choice: { fileSha: "a", page: 1 },
      candidateSet: t.candidateSet,
      reason: "Base bid scope confirmed",
      actor: "QA",
      at: "2026-12-17T00:00:00.000Z",
    };
    const stored = JSON.parse(JSON.stringify([d])) as TakeoffDecision[];
    for (let i = 0; i < 2; i++) {
      const r = build([schedule("s", "AMS"), A(), B()], stored);
      expect(r.decisions?.applied).toHaveLength(1);
      expect(f1Qty(r, "AMS")).toBe(1);
      expect(
        r.sheets.find((s) => s.sheet === "AMS-E101" && s.fileSha === "b")
          ?.status,
      ).toBe("superseded");
    }
  });

  it("positive control: AMS-E101 and CRES-E101 remain independent", () => {
    const r = build([
      schedule("s", "AMS"),
      schedule("t", "CRES"),
      lp({ sha: "a", building: "AMS" }),
      lp({ sha: "c", building: "CRES" }),
    ]);
    expect(e101(r, "AMS-E101")[0].status).toBe("current");
    expect(e101(r, "CRES-E101")[0].status).toBe("current");
    expect(f1Qty(r, "AMS")).toBe(1);
    expect(f1Qty(r, "CRES")).toBe(1);
  });
});

describe("1C-3. lighting: file kind does not order issues", () => {
  const base = () => lp({ sha: "a", building: "AMS", tokens: [] });
  const add = () =>
    lp({
      sha: "b",
      building: "AMS",
      tokens: [],
      fileKind: "addendum",
      addendumNo: 1,
    });

  it("base vs addendum with no issue evidence stays unresolved", () => {
    const r = build([base(), add()]);
    const s = e101(r, "AMS-E101");
    expect(s.map((x) => x.status)).toEqual(["unresolved", "unresolved"]);
    expect(s.some((x) => /issue table none/.test(x.revisionReason ?? ""))).toBe(
      false,
    );
    expect(
      r.flags.some(
        (f) => f.id === "dup-sheet-AMS|E101" && f.severity === "blocker",
      ),
    ).toBe(true);
  });

  it("base vs addendum with equal validated dates is not tie-broken by file kind", () => {
    const r = build([
      { ...base(), titleBlock: "09-02-2025 BID" },
      { ...add(), titleBlock: "09-02-2025 BID" },
    ]);
    expect(e101(r, "AMS-E101").every((x) => x.status === "unresolved")).toBe(
      true,
    );
  });

  it("positive control: validated later issue on the addendum page wins; counts once", () => {
    const r = build([
      schedule("s", "AMS"),
      { ...base(), tokens: F1, titleBlock: "09-02-2025 BID" },
      {
        ...add(),
        tokens: F1,
        titleBlock: "09-02-2025 BID\n10-06-2025 BID ADDENDUM #1",
      },
    ]);
    const s = e101(r, "AMS-E101");
    expect(s.find((x) => x.fileSha === "b")?.status).toBe("current");
    expect(s.find((x) => x.fileSha === "a")?.status).toBe("superseded");
    expect(f1Qty(r, "AMS")).toBe(1);
  });

  it("contradiction preserved: base file with later validated issue than addendum is unresolved", () => {
    const r = build([
      { ...base(), titleBlock: "09-02-2025 BID\n10-06-2025 BID ADDENDUM #1" },
      { ...add(), titleBlock: "09-02-2025 BID" },
    ]);
    expect(e101(r, "AMS-E101").every((x) => x.status === "unresolved")).toBe(
      true,
    );
  });
});
