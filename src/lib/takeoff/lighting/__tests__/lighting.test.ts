// @vitest-environment node
import { createHash } from "node:crypto";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { openPdf, pageItems } from "@/server/takeoff/lightingPackage";
import { evaluate, readBook } from "../../__tests__/miniExcel";
import {
  buildLightingResult,
  dwgRange,
  markerCondition,
  tagHits,
} from "../build";
import { classifyFile, dedupeBySha, expandEntries } from "../intake";
import { projectAutofill, TO_CONFIRM } from "../projectAutofill";
import { analyzePage } from "../pageAnalysis";
import {
  DEFAULT_LIGHTING_SETTINGS,
  type PackageFile,
  type PackageFileKind,
  type PageRecord,
} from "../types";
import {
  buildLightingWorkbook,
  computeStack,
  electricalSheet,
  FIRST_LINE_ROW,
} from "../workbook";
import {
  legendPage,
  makePdf,
  type PageSpec,
  planPage,
  schedulePage,
} from "./fixtures";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function readPdf(
  name: string,
  kind: PackageFileKind,
  addendumNo: number | null,
  pages: PageSpec[],
): Promise<{ file: PackageFile; records: PageRecord[] }> {
  const bytes = await makePdf(pages);
  const doc = await openPdf(bytes);
  const records: PageRecord[] = [];
  for (let p = 1; p <= doc.numPages; p++)
    records.push(
      analyzePage({
        fileSha: sha(bytes),
        fileName: name,
        fileKind: kind,
        addendumNo,
        page: p,
        items: await pageItems(doc, p),
      }),
    );
  await doc.destroy();
  return {
    file: {
      path: name,
      name,
      sha256: sha(bytes),
      size: bytes.length,
      kind,
      reason: null,
      addendumNo,
      pageCount: pages.length,
      pagesDone: pages.length,
      storageKey: "",
      chunks: 1,
      duplicates: [],
    },
    records,
  };
}

const SCHEDULE_V1: [string, string, string][] = [
  ["F1A", "2X4 LED TROFFER RECESSED", "LITHONIA"],
  ["F1B", "2X4 LED TROFFER RECESSED WITH EMERGENCY BATTERY", "LITHONIA"],
  ["F2", "LED DOWNLIGHT 6 INCH", "GOTHAM"],
  ["T1", "EXISTING TRACK HEAD", "EXISTING"],
  ["X1", "LED EXIT SIGN EDGE LIT", "DUAL-LITE"],
];

describe("intake: zip and de-duplication", () => {
  it("unzips nested zips and keeps one copy per SHA-256", () => {
    const a = new TextEncoder().encode("%PDF-1.7 drawing A");
    const b = new TextEncoder().encode("%PDF-1.7 drawing B");
    const inner = zipSync({ "Vol 1.pdf": a });
    const outer = zipSync({
      "Package/Vol 1.pdf": a,
      "Package/Vol 2.pdf": b,
      "Package/inner.zip": inner,
      "__MACOSX/._junk": new Uint8Array([1]),
    });
    const log: string[] = [];
    const entries = expandEntries(
      [
        { path: "Vol 1.pdf", bytes: a },
        { path: "bid.zip", bytes: outer },
      ],
      0,
      log,
    );
    expect(entries.map((e) => e.path).sort()).toEqual([
      "Vol 1.pdf",
      "bid.zip/Package/Vol 1.pdf",
      "bid.zip/Package/Vol 2.pdf",
      "bid.zip/Package/inner.zip/Vol 1.pdf",
    ]);
    const { unique, dropped } = dedupeBySha(
      entries.map((e) => ({ ...e, sha256: sha(e.bytes) })),
    );
    expect(dropped).toBe(2);
    expect(unique).toHaveLength(2);
    const vol1 = unique.find((u) => u.sha256 === sha(a));
    expect(vol1?.path).toBe("Vol 1.pdf"); // the loose copy wins
    expect(vol1?.duplicates).toHaveLength(2);
    expect(log.some((l) => l.includes("inner.zip"))).toBe(true);
  });

  it("classifies drawings, addenda, specs and admin files", () => {
    expect(
      classifyFile({ name: "Bond Form.doc", firstPageText: null }).kind,
    ).toBe("admin");
    expect(
      classifyFile({
        name: "Advertisement for Bids.pdf",
        firstPageText: "ADVERTISEMENT FOR BIDS Sealed bids",
      }).kind,
    ).toBe("admin");
    const add = classifyFile({
      name: "Addendum 03.pdf",
      firstPageText: "ADDENDUM NO. 3",
    });
    expect(add).toMatchObject({ kind: "addendum", addendumNo: 3 });
    expect(
      classifyFile({
        name: "Project Manual Vol 1.pdf",
        firstPageText: "PROJECT MANUAL",
      }).kind,
    ).toBe("specs");
    expect(
      classifyFile({
        name: "Bid Set Vol. 1 of 2.pdf",
        firstPageText: "COVER",
        sheetLike: false,
      }).kind,
    ).toBe("drawings");
    expect(
      classifyFile({ name: "scan.pdf", firstPageText: "", sheetLike: true })
        .kind,
    ).toBe("drawings");
  });
});

describe("text-layer reading", () => {
  it("reads the sheet number, title, kind and schedule from the text layer", async () => {
    const { records } = await readPdf("Vol1.pdf", "drawings", null, [
      legendPage("E001"),
      schedulePage("E002", SCHEDULE_V1),
    ]);
    expect(records[0]).toMatchObject({ sheet: "E001", kind: "legend" });
    expect(records[0].abbreviations.ERL).toMatch(/REINSTALLED/);
    expect(records[1].kind).toBe("fixture_schedule");
    expect(records[1].schedule?.map((r) => r.tag)).toEqual([
      "F1A",
      "F1B",
      "F2",
      "T1",
      "X1",
    ]);
    expect(records[1].schedule?.[0]).toMatchObject({
      description: "2X4 LED TROFFER RECESSED",
      manufacturer: "LITHONIA",
    });
  });
});

describe("condition rules (ERL / EXR) and double counting", () => {
  it("maps markers using the legend, with defaults", () => {
    expect(markerCondition("ERL", {})).toBe("reinstall");
    expect(markerCondition("EXR", {})).toBe("remain");
    expect(markerCondition("ERL", { ERL: "EXISTING TO BE RELOCATED" })).toBe(
      "relocate",
    );
  });

  it("classifies, de-duplicates and excludes legend/notes text", async () => {
    const { records } = await readPdf("Vol2.pdf", "drawings", null, [
      planPage("ED201", "ELECTRICAL REMOVALS PLAN - AREA B", [
        { t: "F1A", x: 0.1, y: 0.2 },
        { t: "F1A", x: 0.1, y: 0.2 }, // same text twice at one spot
        { t: "F1A", x: 0.2, y: 0.2 },
        { t: "F2 ERL", x: 0.3, y: 0.3 },
        { t: "F2", x: 0.4, y: 0.3 },
        { t: "EXR", x: 0.425, y: 0.3 },
        { t: "T1", x: 0.5, y: 0.5 },
        { t: "F1A", x: 0.63, y: 0.12 }, // inside the keyed-notes block
      ]),
    ]);
    const hits = tagHits(records[0], new Set(["F1A", "F2", "T1"]));
    const counted = hits.filter((h) => !h.excluded);
    expect(counted.map((h) => h.tag).sort()).toEqual([
      "F1A",
      "F1A",
      "F2",
      "F2",
      "T1",
    ]);
    expect(hits.filter((h) => h.excluded).map((h) => h.excluded)).toEqual(
      expect.arrayContaining([
        "Duplicate text at the same spot",
        expect.stringMatching(/^Inside keyed notes/),
      ]),
    );
    const f2 = counted.filter((h) => h.tag === "F2");
    expect(f2.map((h) => h.markers)).toEqual([["ERL"], ["EXR"]]);
  });
});

describe("full package: supersession, counts, lines", () => {
  async function pkg() {
    const base = await readPdf("Bid Set Vol 1 of 2.pdf", "drawings", null, [
      legendPage("E001"),
      schedulePage("E002", SCHEDULE_V1.slice(0, 4)),
      planPage("ED201", "ELECTRICAL REMOVALS PLAN - AREA B", [
        { t: "F1A", x: 0.1, y: 0.2 },
        { t: "F1A", x: 0.2, y: 0.2 },
        { t: "F2 ERL", x: 0.3, y: 0.3 },
        { t: "T1", x: 0.5, y: 0.5 },
        { t: "T1", x: 0.52, y: 0.5 },
      ]),
      planPage("ED202", "ELECTRICAL REMOVALS PLAN - AREA C", [
        { t: "F1A", x: 0.1, y: 0.2 },
      ]),
      planPage("E301", "LIGHTING PLAN - AREA B", [
        { t: "F1A", x: 0.1, y: 0.2 },
        { t: "F1B", x: 0.2, y: 0.2 },
        { t: "F2 ERL", x: 0.3, y: 0.3 }, // same fixture as on ED201
        { t: "F2 EXR", x: 0.4, y: 0.4 },
      ]),
      planPage("E302", "LIGHTING PLAN - AREA C", [
        { t: "F1A", x: 0.1, y: 0.2 },
        { t: "F1A", x: 0.2, y: 0.2 },
        { t: "X1", x: 0.3, y: 0.2 },
      ]),
    ]);
    const addendum = await readPdf("Addendum 03.pdf", "addendum", 3, [
      schedulePage("E002", SCHEDULE_V1),
    ]);
    const admin: PackageFile = {
      ...base.file,
      path: "Bond.doc",
      name: "Bond.doc",
      sha256: "b".repeat(64),
      kind: "admin",
      reason: "Administrative document (name).",
    };
    const input = {
      files: [base.file, addendum.file, admin],
      pages: [...base.records, ...addendum.records],
      projectName: "Test School",
    };
    // The synthetic pages carry no building or issue table, so the two E002
    // copies cannot be ordered automatically (file kind is not evidence). The
    // estimator's saved choice of the addendum copy resolves them.
    const first = buildLightingResult(input);
    const pick = first.sheets.find(
      (s) => s.sheet === "E002" && s.fileSha === addendum.file.sha256,
    );
    if (!pick?.issueKey || !pick.candidateSet) throw new Error("no E002 pair");
    return buildLightingResult({
      ...input,
      decisions: [
        {
          id: "e002",
          kind: "select_sheet_issue",
          subject: pick.issueKey,
          choice: { fileSha: pick.fileSha, page: pick.page },
          candidateSet: pick.candidateSet,
          reason: "Addendum 03 reissues E002",
          actor: "QA",
          at: "2026-12-17T00:00:00.000Z",
        },
      ],
    });
  }

  it("uses the addendum issue of E002 and logs the change", async () => {
    const r = await pkg();
    const e002 = r.sheets.filter((s) => s.sheet === "E002");
    expect(e002).toHaveLength(2);
    const current = e002.find((s) => !s.superseded);
    expect(current?.issue).toBe("Addendum 03");
    expect(current?.supersedes[0].issue).toBe("Base set");
    expect(r.fixtureTypes.map((t) => t.tag)).toContain("X1");
    expect(r.fixtureTypes.find((t) => t.tag === "X1")?.sourceIssue).toBe(
      "Addendum 03",
    );
    expect(
      r.flags.some(
        (f) => f.topic === "Addendum change" && /added X1/.test(f.message),
      ),
    ).toBe(true);
    expect(r.log.some((l) => /Ignored "Bond.doc"/.test(l))).toBe(true);
  });

  it("aggregates by condition, sums across area sheets and never double counts ERL", async () => {
    const r = await pkg();
    const line = (k: string) =>
      r.lines.find((l) =>
        k.startsWith("new:")
          ? l.kind === "new" && l.definition?.tag === k.slice(4)
          : l.key === k,
      );
    expect(line("remove")).toMatchObject({ qty: 3, dwg: "ED201,ED202" });
    expect(line("reinstall")).toMatchObject({ qty: 1, dwg: "ED201" });
    expect(line("track_head_remove")).toMatchObject({ qty: 2 });
    expect(line("new:F1A")).toMatchObject({ qty: 3, dwg: "E301,E302" });
    expect(line("new:F1B")?.qty).toBe(1);
    expect(line("new:X1")?.qty).toBe(1);
    expect(line("new:F1A")?.flag).toMatch(/quotation/);
    const remain = r.counts.find(
      (c) => c.tag === "F2" && c.condition === "remain",
    );
    expect(remain?.total).toBe(1);
    expect(r.lines.some((l) => /remain/i.test(l.description))).toBe(false);
    expect(r.sheets.find((s) => s.sheet === "ED201")?.title).toBe(
      "ELECTRICAL REMOVALS PLAN - AREA B",
    );
    expect(r.groups.find((g) => g.sheet === "ED201")?.region).toBe("Area B");
    // Every counted group has page evidence with a box.
    for (const g of r.groups) {
      expect(g.page).toBeGreaterThan(0);
      expect(g.boxes.length).toBe(g.qty);
    }
  });

  it("formats DWG as a range only for consecutive sheets", () => {
    const order = ["ED201", "ED202", "ED203", "ED205"];
    expect(dwgRange(["ED203", "ED201", "ED202"], order)).toBe("ED201-ED203");
    expect(dwgRange(["ED201", "ED203", "ED205"], order)).toBe(
      "ED201,ED203,ED205",
    );
  });

  it("leaves an unreadable plan blank and flagged, never zero", async () => {
    const base = await readPdf("v.pdf", "drawings", null, [
      schedulePage("E002", SCHEDULE_V1),
      planPage("ED201", "ELECTRICAL REMOVALS PLAN", []),
    ]);
    const r = buildLightingResult({
      files: [base.file],
      pages: base.records,
      projectName: null,
    });
    const rm = r.lines.find((l) => l.key === "remove");
    expect(rm?.qty).toBeNull();
    expect(
      r.flags.some(
        (f) => f.topic === "Untagged removals" && f.sheet === "ED201",
      ),
    ).toBe(true);
  });
});

describe("workbook formulas", () => {
  it("writes the house layout with live, recomputing formulas", async () => {
    const base = await readPdf("v.pdf", "drawings", null, [
      schedulePage("E002", SCHEDULE_V1),
      planPage("ED201", "ELECTRICAL REMOVALS PLAN", [
        { t: "F1A", x: 0.1, y: 0.2 },
        { t: "F1A", x: 0.2, y: 0.2 },
      ]),
      planPage("E301", "LIGHTING PLAN", [{ t: "F2", x: 0.1, y: 0.2 }]),
    ]);
    const result = buildLightingResult({
      files: [base.file],
      pages: base.records,
      projectName: "School",
    });
    const st = DEFAULT_LIGHTING_SETTINGS;
    const { stack } = electricalSheet(result, st);
    const { book, names } = readBook(
      buildLightingWorkbook(result, st, [base.file]),
    );
    expect(names).toEqual([
      "Electrical",
      "Fixture Schedule Count",
      "Review",
      "Run Log",
    ]);
    const el = book.get("Electrical");
    const cell = (r: string) => el?.get(r);
    expect(cell("B22")?.v).toBe("SR");
    expect(cell("M22")?.v).toBe("TOTAL LAB.");
    expect(cell("E23")?.v).toBe("260000");
    expect(cell("F23")?.v).toBe("DIVISION 26 - ELECTRICAL");
    expect(cell(`B${FIRST_LINE_ROW}`)?.f).toBe(
      'IF(TRIM(I24)<>"",COUNTA($I$24:I24)&"","")',
    );
    expect(cell("F24")?.v).toBe("Remove Existing Lighting Fixture.");
    expect(cell("K24")?.f).toBe("J24*G24");
    expect(cell("M24")?.f).toBe("L24*G24");
    expect(cell("J25")).toBeUndefined(); // new fixture: material blank

    const ev = (r: string) => Number(evaluate(book, "Electrical", r));
    const expected = computeStack(
      [
        { qty: 2, materialRate: 1, laborHours: 0.4 },
        { qty: 1, materialRate: null, laborHours: 1 },
      ],
      st,
    );
    expect(ev(`K${stack.subtotal}`)).toBeCloseTo(2);
    expect(ev(`M${stack.subtotal}`)).toBeCloseTo(1.8);
    expect(ev(`M${stack.laborRate}`)).toBeCloseTo(1.8 * 111.63);
    expect(ev(`M${stack.grand}`)).toBeCloseTo(expected.grand, 6);
    expect(ev(`M${stack.bonding}`)).toBeCloseTo(
      (expected.total2 + expected.overheads + expected.profit + expected.pm) *
        0.0365,
      6,
    );

    // Editing a quantity and a rate recomputes the whole stack.
    el?.set("G24", { v: 10 });
    el?.set(`L${stack.laborRate}`, { v: 100 });
    const edited = computeStack(
      [
        { qty: 10, materialRate: 1, laborHours: 0.4 },
        { qty: 1, materialRate: null, laborHours: 1 },
      ],
      { ...st, laborRatePerHour: 100 },
    );
    expect(ev(`M${stack.grand}`)).toBeCloseTo(edited.grand, 6);
    expect(ev(`M${stack.subtotal}`)).toBeCloseTo(5);

    // Profit base is a setting.
    const alt = electricalSheet(result, { ...st, profitBase: "total" });
    const pr = alt.sheet.rows[alt.stack.profit - 1][12];
    expect(pr && pr.t === "f" ? pr.f : "").toBe(
      `M${alt.stack.total2}*L${alt.stack.profit}`,
    );
  });

  it("drops new-fixture rows when the setting is off", async () => {
    const base = await readPdf("v.pdf", "drawings", null, [
      schedulePage("E002", SCHEDULE_V1),
      planPage("E301", "LIGHTING PLAN", [{ t: "F2", x: 0.1, y: 0.2 }]),
    ]);
    const result = buildLightingResult({
      files: [base.file],
      pages: base.records,
      projectName: null,
    });
    const { lastLineRow } = electricalSheet(result, {
      ...DEFAULT_LIGHTING_SETTINGS,
      includeNewFixtures: false,
    });
    const on = electricalSheet(result, DEFAULT_LIGHTING_SETTINGS);
    expect(on.lastLineRow).toBe(FIRST_LINE_ROW);
    expect(lastLineRow).toBe(FIRST_LINE_ROW); // empty block keeps its anchor row
    expect(on.sheet.rows[FIRST_LINE_ROW - 1][5]).toMatchObject({
      v: expect.stringMatching(
        /^Furnish And Install New Lighting Fixture F2 - /,
      ),
    });
  });
});

describe("project details from the drawings", () => {
  it("reads the cover title, owner and address and fills only placeholders", async () => {
    const { records, file } = await readPdf(
      "Bid Set Vol 1 of 2.pdf",
      "drawings",
      null,
      [
        {
          texts: [
            {
              t: "LINCOLN ELEMENTARY SCHOOL RENOVATION",
              x: 0.2,
              y: 0.3,
              size: 24,
            },
            { t: "OWNER: SPRINGFIELD SCHOOL DISTRICT 186", x: 0.2, y: 0.5 },
            { t: "1200 MAPLE AVENUE", x: 0.2, y: 0.55 },
            { t: "SPRINGFIELD, IL 62704", x: 0.2, y: 0.57 },
          ],
        },
        schedulePage("E002", SCHEDULE_V1),
      ],
    );
    const r = buildLightingResult({
      files: [file],
      pages: records,
      projectName: null,
    });
    expect(r.header).toMatchObject({
      projectName: "LINCOLN ELEMENTARY SCHOOL RENOVATION",
      owner: "SPRINGFIELD SCHOOL DISTRICT 186",
      address: "1200 MAPLE AVENUE",
      city: "SPRINGFIELD",
      state: "IL",
      postalCode: "62704",
    });
    const patch = projectAutofill(
      {
        name: TO_CONFIRM,
        customer: "Typed by a person",
        address: TO_CONFIRM,
        city: TO_CONFIRM,
        state: TO_CONFIRM,
        postalCode: null,
      },
      r.header,
    );
    expect(patch).toEqual({
      name: "LINCOLN ELEMENTARY SCHOOL RENOVATION",
      address: "1200 MAPLE AVENUE",
      city: "SPRINGFIELD",
      state: "IL",
      postalCode: "62704",
    });
  });
});

describe("real-world drawing formats (North Colonie package)", () => {
  it("reads phased sheet numbers like 3-E307.G from the Sheet No. label", async () => {
    const { records } = await readPdf("v.pdf", "drawings", null, [
      {
        texts: [
          { t: "B201", x: 0.3, y: 0.4, size: 9 }, // a room number on the plan
          { t: "Sheet Title", x: 0.9, y: 0.84, size: 4 },
          { t: "PARTIAL FIRST FLOOR", x: 0.9, y: 0.86, size: 5 },
          { t: "LIGHTING PLAN - AREA G", x: 0.9, y: 0.875, size: 5 },
          { t: "Sheet No.", x: 0.9, y: 0.92, size: 4 },
          { t: "3-E307.G", x: 0.9, y: 0.94, size: 10 },
          { t: "F1A", x: 0.2, y: 0.2 },
        ],
      },
    ]);
    expect(records[0]).toMatchObject({
      sheet: "E307G",
      kind: "lighting_plan",
      title: "PARTIAL FIRST FLOOR LIGHTING PLAN - AREA G",
    });
  });

  it("reads a schedule whose cells are graphics from its tag column", async () => {
    const tags = ["A1", "A2", "E1", "F1A", "F1B", "F2", "X1"];
    const { records } = await readPdf("v.pdf", "drawings", null, [
      {
        texts: [
          ...titleBlockFor("E002", "LIGHTING FIXTURE AND PANELBOARD SCHEDULES"),
          { t: "LIGHTING FIXTURE SCHEDULE", x: 0.5, y: 0.03, size: 9 },
          { t: "PANELBOARD SCHEDULE - LG1", x: 0.05, y: 0.03, size: 7 },
          ...tags.map((t, i) => ({ t, x: 0.44, y: 0.08 + i * 0.03 })),
        ],
      },
    ]);
    expect(records[0].kind).toBe("fixture_schedule");
    expect(records[0].schedule?.map((r) => r.tag)).toEqual(tags);
    expect(records[0].schedule?.every((r) => r.description === "")).toBe(true);
  });

  it("counts ERL(n) markers without a type tag as remove-and-reinstall", async () => {
    const base = await readPdf("v.pdf", "drawings", null, [
      schedulePage("E002", SCHEDULE_V1),
      planPage("ED222B", "PARTIAL SECOND FLOOR REMOVALS PLAN - AREA B", [
        { t: "ERL(29)", x: 0.2, y: 0.5 },
        { t: "ERL", x: 0.3, y: 0.5 },
        { t: "EXR", x: 0.4, y: 0.5 },
      ]),
    ]);
    const r = buildLightingResult({
      files: [base.file],
      pages: base.records,
      projectName: null,
    });
    expect(r.lines.find((l) => l.key === "reinstall")?.qty).toBe(2);
    expect(r.counts.find((c) => c.condition === "remain")?.total).toBe(1);
    // Dashed removals need the picture reader: flagged, not zero.
    expect(
      r.flags.some(
        (f) => f.topic === "Untagged removals" && f.sheet === "ED222B",
      ),
    ).toBe(true);
  });
});

function titleBlockFor(sheet: string, title: string) {
  return [
    { t: "Sheet Title", x: 0.9, y: 0.84, size: 4 },
    { t: title, x: 0.82, y: 0.86, size: 5 },
    { t: "Sheet No.", x: 0.9, y: 0.92, size: 4 },
    { t: `3-${sheet}`, x: 0.9, y: 0.94, size: 10 },
  ];
}
