/**
 * Regression on the REAL native text layer of "Ardsley Bond 2024 #3 AMS CRES
 * BID Drawings + ADD #1-#3" (sha256 c45453b2…, pages as extracted by the
 * production reader). Facts of this package, not rules for other uploads.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  analyzePage,
  sheetKind,
} from "@/lib/takeoff/lighting/pageAnalysis";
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
    expect(analyze(226)).toMatchObject({ sheet: "E201", kind: "lighting_plan" });
    for (const p of [214, 216, 217, 230]) expect(analyze(p).kind).not.toBe("legend");
    // A demolition ONE-LINE is a diagram, not a fixture removals plan.
    expect(analyze(216).kind).toBe("other_electrical");
  });

  it("legend-only titles are still legends", () => {
    expect(sheetKind("E001", "SYMBOLS AND ABBREVIATIONS GENERAL NOTES", false)).toBe("legend");
    expect(sheetKind("E001", "LIGHTING CONTROL LEGEND", false)).toBe("legend");
    expect(sheetKind("E001", "SYMBOL LEGEND AND KEY PLAN", false)).toBe("legend");
  });

  it("AMS E601 (p.219) fixture schedule parses alphabetic tags geometrically", () => {
    const r = analyze(219);
    expect(r.kind).toBe("fixture_schedule");
    const tags = (r.schedule ?? []).map((x) => x.tag);
    expect(tags).toEqual(
      expect.arrayContaining(["A", "B", "C", "D", "E", "F", "G", "H", "H1", "I", "J", "K", "O", "CW", "WP"]),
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
