import { degrees, PDFDocument } from "pdf-lib";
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

describe("dense-sheet band crops (Fix 3)", async () => {
  const { bandPagePdf, bandRect, cropBoxToPage, displayToUnrotated, ownsBox } =
    await import("../tiles");

  it("maps crop coordinates back to the whole sheet", () => {
    const { crop, core } = bandRect(3000, 2100, 1, 3);
    expect(crop.y).toBe(700 - 60);
    expect(crop.h).toBe(700 + 120);
    expect(core).toEqual({ y0: 1 / 3, y1: 2 / 3 });
    const b = cropBoxToPage(
      { x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      crop,
      3000,
      2100,
    );
    expect(b.x).toBeCloseTo(0.5);
    expect(b.y).toBeCloseTo((640 + 410) / 2100);
    expect(b.h).toBeCloseTo(82 / 2100);
  });

  it("assigns an overlap symbol to exactly one band", () => {
    const bands = 3;
    // A symbol inside the 60 pt overlap between band 1 and 2.
    const y = 700 / 2100 + 0.005;
    const box = { y: y - 0.002, h: 0.004 };
    const owners = [0, 1, 2].filter((i) =>
      ownsBox(bandRect(3000, 2100, i, bands).core, box, i === bands - 1),
    );
    expect(owners).toEqual([1]);
    // The very bottom edge belongs to the last band.
    expect(
      ownsBox(bandRect(3000, 2100, 2, 3).core, { y: 0.998, h: 0.004 }, true),
    ).toBe(true);
  });

  it("converts displayed rectangles for every page rotation", () => {
    const W = 3000;
    const H = 2000;
    const top = { x: 0, y: 0, w: 2000, h: 100 }; // displayed top strip
    expect(
      displayToUnrotated({ x: 0, y: 0, w: 3000, h: 100 }, W, H, 0),
    ).toEqual({ x: 0, y: 0, w: 3000, h: 100 });
    // 90° cw: displayed top strip is the unrotated LEFT strip.
    expect(displayToUnrotated(top, W, H, 90)).toEqual({
      x: 0,
      y: 0,
      w: 100,
      h: 2000,
    });
    // 270°: displayed top strip is the unrotated RIGHT strip.
    expect(displayToUnrotated(top, W, H, 270)).toEqual({
      x: 2900,
      y: 0,
      w: 100,
      h: 2000,
    });
    expect(
      displayToUnrotated({ x: 0, y: 0, w: 3000, h: 100 }, W, H, 180),
    ).toEqual({ x: 0, y: 1900, w: 3000, h: 100 });
  });

  it("sends only the band (+ its tiles), not the whole sheet", async () => {
    const bytes = await pdf([[2592, 1728]]);
    const whole = await tiledPagePdf(bytes, 1);
    const b = await bandPagePdf(bytes, 1, 0, 3);
    const out = await PDFDocument.load(b.pdf);
    expect(out.getPage(0).getSize().height).toBeCloseTo(1728 / 3 + 60);
    expect(out.getPage(0).getSize().width).toBeCloseTo(2592);
    // Fewer pages than the full overview + 8 tiles.
    expect(out.getPageCount()).toBeLessThan(whole!.tiles + 1);
    expect(b.core).toEqual({ y0: 0, y1: 1 / 3 });
  });

  it("crops a rotated sheet in displayed coordinates", async () => {
    const doc = await PDFDocument.create();
    const p = doc.addPage([1728, 2592]);
    p.drawText("E.201", { x: 20, y: 20 });
    p.setRotation(degrees(90));
    const b = await bandPagePdf(await doc.save(), 1, 0, 2);
    expect(b.dispW).toBe(2592);
    expect(b.dispH).toBe(1728);
    const out = await PDFDocument.load(b.pdf);
    // Unrotated crop is a left strip of the page, shown rotated.
    expect(out.getPage(0).getRotation().angle).toBe(90);
    expect(out.getPage(0).getSize().width).toBeCloseTo(1728 / 2 + 60);
  });
});
