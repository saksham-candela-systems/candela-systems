import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { tiledPagePdf, tileGrid } from "../tiles";

async function pdf(sizes: [number, number][]) {
  const doc = await PDFDocument.create();
  for (const s of sizes) doc.addPage(s).drawText("E.201", { x: 20, y: 20 });
  return doc.save();
}

describe("drawing tiles", () => {
  it("splits a large sheet into an overview plus zoomed tiles", async () => {
    const bytes = await pdf([
      [612, 792],
      [2592, 1728],
    ]);
    const t = await tiledPagePdf(bytes, 2);
    // 900 pt tiles overlapping by 60 pt; the sheet size, not a cap, sets the grid
    expect(t).toMatchObject({ cols: 4, rows: 2, tiles: 8 });
    const out = await PDFDocument.load(Buffer.from(t!.b64, "base64"));
    expect(out.getPageCount()).toBe(9);
    expect(out.getPage(0).getSize()).toEqual({ width: 2592, height: 1728 });
    expect(out.getPage(1).getSize()).toEqual({ width: 693, height: 894 });
    const [a, b] = t!.rects;
    expect(a.x + a.w - b.x).toBeCloseTo(60); // neighbours overlap
  });

  it("grows the grid with the sheet instead of capping at 4×3", async () => {
    const t = await tiledPagePdf(await pdf([[6048, 4320]]), 1);
    expect(t!.tiles).toBeGreaterThan(12);
  });

  it("leaves small pages alone", async () => {
    expect(await tiledPagePdf(await pdf([[612, 792]]), 1)).toBeNull();
    expect(tileGrid(612, 792)).toEqual({ cols: 1, rows: 1 });
  });
});
