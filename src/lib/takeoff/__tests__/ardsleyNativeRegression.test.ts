/**
 * Regression on the REAL native text layer of "Ardsley Bond 2024 #3 AMS CRES
 * BID Drawings + ADD #1-#3" (sha256 c45453b2…, pages as extracted by the
 * production reader). Facts of this package, not rules for other uploads.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { analyzePage, sheetKind } from "@/lib/takeoff/lighting/pageAnalysis";
import type { TextItem } from "@/lib/takeoff/lighting/types";

const pages = JSON.parse(
  gunzipSync(
    readFileSync(join(__dirname, "fixtures/ardsley-native-text.json.gz")),
  ).toString(),
) as Record<string, TextItem[]>;

const analyze = (page: number) =>
  analyzePage({
    fileSha: "c45453b2e886245e1502e700a002d818fab0e56d9535bb60db3a7ae46657ca9c",
    fileName: "Ardsley.pdf",
    fileKind: "drawings",
    addendumNo: null,
    page,
    items: pages[page],
  });

describe("Ardsley native regressions", () => {
  it("mixed plan / one-line sheets with a small legend are not classified as legends", () => {
    expect(analyze(226)).toMatchObject({
      sheet: "E201",
      kind: "lighting_plan",
    });
    for (const p of [214, 216, 217, 230])
      expect(analyze(p).kind).not.toBe("legend");
    // A demolition ONE-LINE is a diagram, not a fixture removals plan.
    expect(analyze(216).kind).toBe("other_electrical");
  });

  it("legend-only titles are still legends", () => {
    expect(
      sheetKind("E001", "SYMBOLS AND ABBREVIATIONS GENERAL NOTES", false),
    ).toBe("legend");
    expect(sheetKind("E001", "LIGHTING CONTROL LEGEND", false)).toBe("legend");
    expect(sheetKind("E001", "SYMBOL LEGEND AND KEY PLAN", false)).toBe(
      "legend",
    );
  });

  it("AMS E601 (p.219) fixture schedule parses alphabetic tags geometrically", () => {
    const r = analyze(219);
    expect(r.kind).toBe("fixture_schedule");
    const tags = (r.schedule ?? []).map((x) => x.tag);
    expect(tags).toEqual(
      expect.arrayContaining([
        "A",
        "B",
        "C",
        "D",
        "E",
        "F",
        "G",
        "H",
        "H1",
        "I",
        "J",
        "K",
        "O",
        "CW",
        "WP",
      ]),
    );
    const a = r.schedule?.find((x) => x.tag === "A");
    expect(a).toMatchObject({
      manufacturer: "WILLIAMS",
      model: "LT-2-2-L39-8-35-AF-EM/10W-DIM-UNV",
      mounting: "RECESSED",
    });
    expect(a?.description).toMatch(/^2'X2' LOW-PROFILE LED LIGHT FIXTURE/);
    // Neighbouring functional-testing notes are not part of the table.
    expect(a?.description).not.toMatch(/PRIOR TO PASSING/);
    const h1 = r.schedule?.find((x) => x.tag === "H1");
    expect(h1?.description).toMatch(/8" ROUND SURFACE MOUNTED/);
    // Words in the notes column are never fixture types.
    expect(tags).not.toContain("NOTES");
    expect(tags).not.toContain("LED");
  });

  it("CRES E601 (p.235) parses its schedule beside a panel schedule", () => {
    const r = analyze(235);
    const tags = (r.schedule ?? []).map((x) => x.tag);
    expect(tags).toEqual(["A", "I", "J", "L", "M", "N"]);
    const n = r.schedule?.find((x) => x.tag === "N");
    expect(n?.manufacturer).toBe("USAI LIGHTING");
    // Panel-schedule circuit text is not merged into the fixture rows.
    for (const row of r.schedule ?? [])
      expect(`${row.description} ${row.notes ?? ""}`).not.toMatch(/LTG - |VRF/);
  });
});

// ─── Fix 2: schedule-driven alphabetic plan tags ───────────────────────────
// Expected values come from a manual visual annotation of the rendered
// drawing (pdftoppm, 300 dpi crops) — not from raw text-run counts.
import { compactItems } from "@/lib/takeoff/bid/trades";
import { buildBid } from "@/lib/takeoff/bid/build";
import { estimateLinesFromBid } from "@/lib/takeoff/est/fromBid";
import { buildLightingResult } from "@/lib/takeoff/lighting/build";
import { nativeTagHits } from "@/lib/takeoff/lighting/nativeTags";
import type { PageRecord } from "@/lib/takeoff/lighting/types";

const SHA = "c45453b2e886245e1502e700a002d818fab0e56d9535bb60db3a7ae46657ca9c";
const withText = (page: number): PageRecord => ({
  ...analyze(page),
  textItems: compactItems(pages[page]),
});
const scheduleOf = (page: number) =>
  new Set((analyze(page).schedule ?? []).map((r) => r.tag));
const inBox = (
  h: { box: { x: number; y: number } },
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) => h.box.x >= x0 && h.box.x <= x1 && h.box.y >= y0 && h.box.y <= y1;
const tally = (hs: { tag: string }[]) =>
  hs.reduce<Record<string, number>>((m, h) => {
    m[h.tag] = (m[h.tag] ?? 0) + 1;
    return m;
  }, {});

describe("Ardsley native alphabetic tags (manually annotated regions)", () => {
  const ams = scheduleOf(219);
  const cres = scheduleOf(235);

  it("AMS E202 (p.210) region x .40–.50, y .19–.35: A9 D3 C2 I1 counted; S-subscript K and switch legs excluded", () => {
    const p = withText(210);
    expect(p.kind).toBe("lighting_plan");
    const hits = nativeTagHits(p, (t) => ams.has(t)).filter((h) =>
      inBox(h, 0.4, 0.19, 0.5, 0.35),
    );
    expect(tally(hits.filter((h) => !h.excluded))).toEqual({
      A: 9,
      D: 3,
      C: 2,
      I: 1,
    });
    const k = hits.filter((h) => h.tag === "K");
    expect(k).toHaveLength(2);
    for (const h of k) expect(h.excluded).toMatch(/Switch type designation/);
    expect(
      hits
        .filter((h) => h.raw !== h.tag)
        .every((h) => /Lowercase/.test(h.excluded ?? "")),
    ).toBe(true);
  });

  it("AMS E202: exit-sign C letters (CW style) and legend/statistics text are not type C", () => {
    const hits = nativeTagHits(withText(210), (t) => ams.has(t));
    const exitC = hits.find(
      (h) =>
        h.tag === "C" &&
        Math.abs(h.box.x - 0.219) < 0.002 &&
        Math.abs(h.box.y - 0.263) < 0.002,
    );
    expect(exitC?.excluded).toMatch(/CW designations/);
    // The real A next to an S3 switch stays counted (not a subscript).
    const a = hits.find(
      (h) =>
        h.tag === "A" &&
        Math.abs(h.box.x - 0.201) < 0.002 &&
        Math.abs(h.box.y - 0.273) < 0.002,
    );
    expect(a?.excluded).toBeNull();
  });

  it("CRES E201 (p.226) security view: A4 J2 counted; region x .30–.43, y .57–.77: L4 N6 M1", () => {
    const hits = nativeTagHits(withText(226), (t) => cres.has(t));
    expect(
      tally(
        hits.filter((h) => !h.excluded && inBox(h, 0.74, 0.33, 0.88, 0.62)),
      ),
    ).toEqual({ A: 4, J: 2 });
    expect(
      tally(hits.filter((h) => !h.excluded && inBox(h, 0.3, 0.57, 0.43, 0.77))),
    ).toEqual({ L: 4, N: 6, M: 1 });
    // The control legend at the top-left is context, not plan content, and
    // does not swallow the plan below it.
    expect(hits.some((h) => /legend/i.test(h.excluded ?? ""))).toBe(false);
  });

  it("schedule / one-line pages never yield installed alphabetic hits", () => {
    for (const p of [219, 235, 216])
      expect(
        nativeTagHits(withText(p), (t) => ams.has(t) || cres.has(t)),
      ).toEqual([]);
  });

  it("end to end: alphabetic counts reach bid and estimate lines per building, with sources", () => {
    const recs = [209, 210, 219, 226, 235].map(withText);
    const files = [
      {
        name: "Ardsley.pdf",
        path: "Ardsley.pdf",
        sha256: SHA,
        kind: "drawings",
        addendumNo: null,
        pageCount: 239,
        pagesDone: 239,
        duplicates: [],
        reason: null,
        size: 1,
      },
    ] as never;
    const lighting = buildLightingResult({
      files,
      pages: recs,
      projectName: "Ardsley",
    });
    const bid = buildBid({ files, pages: recs, lighting });
    const line = (b: string, code: string) =>
      bid.lines.filter(
        (l) =>
          l.building === b &&
          l.code === code &&
          l.scope === "new" &&
          l.viewScope === "BASE",
      );
    expect(line("AMS", "A")[0]).toMatchObject({
      qty: 33,
      perSheet: { "AMS-E202": 33 },
    });
    expect(line("CRES", "A")[0]).toMatchObject({
      qty: 4,
      perSheet: { "CRES-E201": 4 },
    });
    expect(line("AMS", "A")[0].definition?.key).not.toBe(
      line("CRES", "A")[0].definition?.key,
    );
    // Numeric H1 still counted from the generic tokens.
    expect(bid.lines.some((l) => l.code === "H1" && (l.qty ?? 0) > 0)).toBe(
      true,
    );
    // ALT EC-1 view stays an alternate; the unmarked views are BASE.
    expect(
      bid.lines.find(
        (l) => l.code === "F" && l.viewScope === "EC-1" && l.building === "AMS",
      )?.qty,
    ).toBeGreaterThan(0);
    const est = estimateLinesFromBid(bid);
    const a = est.find(
      (l) =>
        l.building === "AMS" &&
        /electrical:lighting:new:.*\|A\|/.test(l.id ?? ""),
    );
    expect(a?.qty).toBe(33);
    expect(a?.source).toMatch(/E202/);
    const ev = lighting.nativeTagEvidence ?? [];
    expect(
      ev.find((e) => e.counted && e.tag === "A" && e.sheet === "AMS-E202"),
    ).toMatchObject({
      fileName: "Ardsley.pdf",
      page: 210,
      method: "standalone",
    });
    expect(
      ev.some((e) => !e.counted && e.reason?.includes("Switch type")),
    ).toBe(true);
  });
});
