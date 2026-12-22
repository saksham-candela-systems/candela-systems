/**
 * Schedule-driven native tags, end to end: positioned text → page record →
 * buildLightingResult → bid lines → estimate lines.
 */
import { describe, expect, it } from "vitest";
import { buildBid } from "@/lib/takeoff/bid/build";
import { estimateLinesFromBid } from "@/lib/takeoff/est/fromBid";
import { buildLightingResult } from "@/lib/takeoff/lighting/build";
import {
  contextRegions,
  expandText,
  isUnmatchedHit,
  nativeTagHits,
} from "@/lib/takeoff/lighting/nativeTags";
import type {
  CompactItem,
  PageRecord,
  ScheduleRow,
} from "@/lib/takeoff/lighting/types";

const H = 0.0027;
/** One text run: [str, x, y] with a tag-sized box. */
const t = (str: string, x: number, y: number, h = H): CompactItem => [
  str,
  x,
  y,
  Math.max(0.0014, 0.0007 * str.length * (h / H)),
  h,
];
const row = (tag: string, description: string): ScheduleRow => ({
  tag,
  description,
  manufacturer: "ACME",
  model: `M-${tag}`,
  mounting: "RECESSED",
  voltage: null,
  wattage: null,
  notes: null,
  statedQty: null,
  box: null,
});
const page = (
  n: number,
  sheet: string,
  kind: PageRecord["kind"],
  building: string,
  items: CompactItem[],
  extra: Partial<PageRecord> = {},
): PageRecord => ({
  fileSha: "sha",
  fileName: "set.pdf",
  fileKind: "drawings",
  addendumNo: null,
  page: n,
  hasText: true,
  sheet,
  building,
  titleBlock: null,
  title: extra.title ?? "LIGHTING PLAN",
  kind,
  indexSource: "text",
  tokens: [],
  excludedRegions: [
    { label: "Title block", box: { x: 0.9, y: 0.85, w: 0.1, h: 0.15 } },
  ],
  markers: [],
  schedule: null,
  abbreviations: {},
  facts: {},
  panelMentions: [],
  vision: null,
  visionError: null,
  textItems: items,
  ...extra,
});

const schedB1 = page(1, "E601", "fixture_schedule", "B1", [], {
  title: "LIGHTING FIXTURE SCHEDULE",
  schedule: [
    row("A", "2X2 LED TROFFER"),
    row("B", "8' LINEAR LED"),
    row("K", "QUAD TBAR LED"),
    row("CW", "LED EXIT SIGN"),
    row("H1", "8 IN ROUND LED"),
    row("F1", "4' STRIP"),
  ],
});
const schedB2 = page(2, "E602", "fixture_schedule", "B2", [], {
  title: "LIGHTING FIXTURE SCHEDULE",
  schedule: [row("A", "ROUND PENDANT"), row("N", "4 IN DOWNLIGHT")],
});
const accept = (tags: string[]) => (x: string) => tags.includes(x);

// Plan sheet for building B1 with every kind of context the reader must
// tell apart from installed fixtures.
const planItems: CompactItem[] = [
  // installed: three adjacent A (0.02 apart) and one A with EM
  t("A", 0.3, 0.3),
  t("A", 0.32, 0.3),
  t("A", 0.34, 0.3),
  t("A", 0.4, 0.4),
  t("EM", 0.405, 0.405),
  // duplicate PDF text of the same A
  t("A", 0.3005, 0.3002),
  // B with ERL marker → existing to reinstall
  t("B", 0.5, 0.5),
  t("ERL", 0.506, 0.5),
  // split runs: "C"+"W" exit sign, "H"+"1"
  t("C", 0.6, 0.3),
  t("W", 0.6016, 0.3),
  t("H", 0.62, 0.32),
  t("1", 0.6016 + 0.02, 0.32),
  // generic numeric family tag
  t("F1", 0.45, 0.45),
  // switch: S with subscript K (control designation)
  t("S", 0.55, 0.55, 0.0058),
  t("K", 0.5505, 0.5525),
  // lowercase switch leg
  t("a", 0.36, 0.31),
  // note text split into runs: "TYPE" "A" "FIXTURES"
  t("TYPE", 0.2, 0.7),
  t("A", 0.2045, 0.7),
  t("FIXTURES", 0.2075, 0.7),
  // circuit reference A-1 split as "A" "-1"
  t("A", 0.25, 0.25),
  t("-1", 0.2516, 0.25),
  // grid bubbles along the top: A B C D
  t("A", 0.1, 0.05),
  t("B", 0.3, 0.05),
  t("C", 0.5, 0.05),
  t("D", 0.7, 0.05),
  // mixed plan + legend: legend block with an "A" sample row
  t("LIGHTING CONTROL LEGEND:", 0.7, 0.6),
  t("A", 0.705, 0.61),
  t("TYPE A FIXTURE SAMPLE SYMBOL TEXT", 0.712, 0.61),
  t("LOW VOLTAGE SWITCH WITH SENSOR", 0.712, 0.615),
  // mixed plan + schedule: definition rows
  t("LIGHTING FIXTURE SCHEDULE", 0.7, 0.75),
  t("A", 0.705, 0.76),
  t("2X2 LED TROFFER RECESSED", 0.72, 0.76),
  t("B", 0.705, 0.765),
  t("8' LINEAR LED SUSPENDED", 0.72, 0.765),
  // title block letters
  t("A", 0.95, 0.95),
];
const planB1 = page(3, "E201", "lighting_plan", "B1", planItems, {
  tokens: [
    { str: "F1", box: { x: 0.45, y: 0.45, w: 0.0014, h: H } },
    {
      str: "ERL",
      box: { x: 0.506, y: 0.5, w: 0.002, h: H },
    },
  ],
});
// Building B2 also uses tag A (different product), plus N.
const planB2 = page(4, "E202", "lighting_plan", "B2", [
  t("A", 0.3, 0.3),
  t("A", 0.35, 0.35),
  t("N", 0.4, 0.4),
]);

function build(pages: PageRecord[]) {
  const files = [
    {
      name: "set.pdf",
      path: "set.pdf",
      sha256: "sha",
      kind: "drawings",
      addendumNo: null,
      pageCount: 10,
      pagesDone: 10,
      duplicates: [],
      reason: null,
      size: 1,
    },
  ] as never;
  const lighting = buildLightingResult({ files, pages, projectName: "P" });
  const bid = buildBid({ files, pages, lighting });
  return { lighting, bid, est: estimateLinesFromBid(bid) };
}
const B1 = ["A", "B", "K", "CW", "H1", "F1"];

describe("nativeTagHits", () => {
  const hits = nativeTagHits(planB1, accept(B1));
  const counted = hits.filter((h) => !h.excluded);
  const reasonAt = (x: number, y: number) =>
    hits.find(
      (h) => Math.abs(h.box.x - x) < 1e-4 && Math.abs(h.box.y - y) < 1e-4,
    )?.excluded;

  it("counts installed alphabetic tags and joins identifiers split across runs", () => {
    const tally = counted.reduce<Record<string, number>>((m, h) => {
      m[h.tag] = (m[h.tag] ?? 0) + 1;
      return m;
    }, {});
    // 4 real A + 1 duplicate text (dedup happens in tagHits), B, CW, H1.
    expect(tally).toEqual({ A: 5, B: 1, CW: 1, H1: 1 });
    expect(counted.find((h) => h.tag === "CW")?.method).toBe("joined_runs");
    expect(counted.find((h) => h.tag === "H1")?.method).toBe("joined_runs");
    expect(counted.find((h) => h.box.x === 0.4)?.markers).toEqual(["EM"]);
  });

  it("excludes notes, grids, switches, circuits, legend samples, schedule rows and title blocks", () => {
    expect(reasonAt(0.5505, 0.5525)).toMatch(/Switch type designation/);
    expect(reasonAt(0.36, 0.31)).toMatch(/Lowercase/);
    expect(reasonAt(0.2045, 0.7)).toMatch(
      /Beside text "TYPE"|Beside text "FIXTURES"/,
    );
    expect(hits.find((h) => h.box.x === 0.2045)?.review).toBe(true);
    expect(reasonAt(0.25, 0.25)).toMatch(/circuit/);
    expect(reasonAt(0.1, 0.05)).toMatch(/Grid/);
    expect(reasonAt(0.3, 0.05)).toMatch(/Grid/);
    expect(reasonAt(0.705, 0.61)).toMatch(/legend/);
    expect(reasonAt(0.705, 0.76)).toMatch(/schedule/);
    expect(reasonAt(0.705, 0.765)).toMatch(/schedule/);
    expect(reasonAt(0.95, 0.95)).toMatch(/title block/i);
  });

  it("only the page's whitelist is considered; schedule/legend pages yield nothing", () => {
    expect(nativeTagHits(planB1, accept(["N"]))).toEqual([]);
    expect(nativeTagHits(schedB1, accept(B1))).toEqual([]);
    const legendOnly = page(9, "E001", "legend", "B1", planItems);
    expect(nativeTagHits(legendOnly, accept(B1))).toEqual([]);
  });

  it("a legend heading does not grow over plan tokens below it", () => {
    const regions = contextRegions(expandText(planB1));
    const legend = regions.find((r) => /legend/.test(r.label));
    expect(legend).toBeTruthy();
    expect((legend?.box.y ?? 0) + (legend?.box.h ?? 0)).toBeLessThan(0.63);
  });
});

describe("native tags through bid and estimate lines", () => {
  const { lighting, bid, est } = build([schedB1, schedB2, planB1, planB2]);
  const line = (b: string, code: string, scope = "new") =>
    bid.lines.find(
      (l) => l.building === b && l.code === code && l.scope === scope,
    );

  it("counts per building with separate definitions for the same letter", () => {
    // Four installed A; the duplicate text at one spot is counted once.
    expect(line("B1", "A")?.qty).toBe(4);
    expect(line("B2", "A")?.qty).toBe(2);
    expect(line("B2", "N")?.qty).toBe(1);
    expect(line("B1", "A")?.definition?.key).not.toBe(
      line("B2", "A")?.definition?.key,
    );
    expect(line("B1", "A")?.definition?.description).toMatch(/TROFFER/);
  });

  it("keeps numeric tags, joined tags and work-action markers", () => {
    expect(line("B1", "F1")?.qty).toBe(1);
    expect(line("B1", "CW")?.qty).toBe(1);
    expect(line("B1", "H1")?.qty).toBe(1);
    // B with an ERL marker is an existing fixture to reinstall, not new.
    expect(line("B1", "B")).toBeUndefined();
    expect(
      bid.lines.find((l) => l.building === "B1" && l.code === "B")?.scope,
    ).toBe("reinstall");
  });

  it("an unconfirmed tag makes the total a minimum, never a guess", () => {
    const a = line("B1", "A");
    expect(a?.qtyAtLeast).toBe(true);
    expect(a?.notes.join(" ")).toMatch(/unconfirmed tag text/);
    const e = est.find((l) => l.building === "B1" && l.id?.includes("|A|"));
    expect(e?.qtyComplete).toBe(false);
    expect(
      lighting.flags.some((f) => f.topic === "Unconfirmed fixture tag"),
    ).toBe(true);
  });

  it("records evidence for every considered hit", () => {
    const ev = lighting.nativeTagEvidence ?? [];
    const dup = ev.filter(
      (e) =>
        e.tag === "A" &&
        e.sheet === "B1-E201" &&
        e.reason === "Duplicate text at the same spot",
    );
    expect(dup).toHaveLength(1);
    expect(ev.find((e) => e.counted && e.tag === "A")).toMatchObject({
      fileName: "set.pdf",
      page: 3,
      method: "standalone",
    });
  });

  it("an alternate view's tags go to the alternate; unmarked views stay BASE", () => {
    const plan = page(5, "E203", "lighting_plan", "B2", [
      t("A", 0.2, 0.2),
      t("A", 0.25, 0.2),
      t("FIRST FLOOR NEW WORK LIGHTING PLAN", 0.2, 0.3),
      t("A", 0.7, 0.2),
      t("SECOND FLOOR NEW WORK LIGHTING PLAN - ALT EC-1", 0.7, 0.3),
    ]);
    const r = build([schedB2, plan]);
    const a = r.bid.lines.filter((l) => l.building === "B2" && l.code === "A");
    expect(a.find((l) => l.viewScope === "BASE")?.qty).toBe(2);
    expect(a.find((l) => l.viewScope === "EC-1")?.qty).toBe(1);
  });

  it("an enlarged view of the same building is not blindly added to the main plan", () => {
    const enl = page(6, "E501", "enlarged_plan", "B2", [t("A", 0.5, 0.5)], {
      title: "ENLARGED LIGHTING PLAN",
    });
    const r = build([schedB2, planB2, enl]);
    const a = r.bid.lines.find(
      (l) => l.building === "B2" && l.code === "A" && l.scope === "new",
    );
    // Main plan shows 2; the enlarged instance is not summed into a confirmed 3.
    // Main plan shows 2; the unlinked enlarged A is unresolved evidence —
    // never summed into a confirmed 3 and never dropped to a confirmed 2.
    expect(a?.perSheet).toEqual({ "B2-E202": 2, "B2-E501": null });
    expect(a?.qty).toBeNull();
    expect(
      r.lighting.flags.some((f) =>
        /Enlarged plan could not be linked/.test(f.message),
      ),
    ).toBe(true);
  });
});

describe("text vs picture reconciliation for recovered tags", () => {
  it("a picture gap keeps the text count as a minimum instead of blanking it", async () => {
    const { reconcileTextPicture } = await import(
      "@/lib/takeoff/evidence/observations"
    );
    const [r] = reconcileTextPicture(
      new Map([["A", 33]]),
      new Map([["A", null]]),
    );
    expect(r).toMatchObject({ status: "text_minimum", use: 33, basis: "text" });
    const [d] = reconcileTextPicture(new Map([["E", 6]]), new Map([["E", 3]]));
    expect(d).toMatchObject({ status: "disagree", use: null });
  });

  it("a plan with a picture gap for A reaches the bid as 'at least' with the evidence kept", () => {
    const withPic: PageRecord = {
      ...planB2,
      vision: [
        { tag: "A", qty: null, condition: "new", region: "Plan", view: "plan" },
      ] as never,
    };
    const { bid, lighting } = build([schedB2, withPic]);
    const a = bid.lines.find((l) => l.building === "B2" && l.code === "A");
    expect(a).toMatchObject({ qty: 2, qtyAtLeast: true });
    expect(
      lighting.observations?.some(
        (o) => o.tag === "A" && o.kind === "text_picture_disagreement",
      ),
    ).toBe(true);
  });
});

describe("unmatched tags on an otherwise counted page (Fix 3)", () => {
  // Building B1 defines C; building B2 does not. B2's plan shows two A (its
  // own type) and four C symbols — the C must not borrow B1's definition.
  const schedB1C = page(11, "E611", "fixture_schedule", "B1", [], {
    title: "LIGHTING FIXTURE SCHEDULE",
    schedule: [row("A", "2X2 LED TROFFER"), row("C", "EXIT SIGN")],
  });
  const planB2C = page(12, "E212", "lighting_plan", "B2", [
    t("A", 0.3, 0.3),
    t("A", 0.35, 0.35),
    t("C", 0.42, 0.22),
    t("C", 0.52, 0.42),
    t("C", 0.62, 0.32),
    t("C", 0.32, 0.62),
  ]);

  it("keeps the native counts and lists the unmatched tags for targeted review", () => {
    const hits = nativeTagHits(planB2C, accept(["A", "N"]), (x) => x === "C");
    expect(hits.filter((h) => !h.excluded).map((h) => h.tag)).toEqual([
      "A",
      "A",
    ]);
    const c = hits.filter((h) => h.tag === "C");
    expect(c).toHaveLength(4);
    expect(c.every((h) => h.review && isUnmatchedHit(h))).toBe(true);
  });

  it("never borrows the other building's type, never invents a quantity", () => {
    const { lighting, bid } = build([schedB1C, schedB2, planB2C]);
    expect(
      bid.lines.find((l) => l.building === "B2" && l.code === "A")?.qty,
    ).toBe(2);
    const c = lighting.groups.find((g) => g.building === "B2" && g.tag === "C");
    expect(c?.reviewCandidates).toBe(4);
    expect(c?.definitionKey ?? null).toBeNull();
    expect(c?.qty ?? 0).toBe(0);
    expect(
      bid.lines.some(
        (l) => l.building === "B2" && l.code === "C" && (l.qty ?? 0) > 0,
      ),
    ).toBe(false);
    expect(
      lighting.flags.some(
        (f) =>
          f.topic === "Unconfirmed fixture tag" &&
          /C: Unmatched/.test(f.message),
      ),
    ).toBe(true);
  });
});
