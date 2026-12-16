import { describe, expect, it } from "vitest";
import {
  BRANDING_MAX_BYTES,
  PDF_HEADER_ASSET_BOX,
  checkBrandingUpload,
  fitWithin,
  isSvgAsset,
  pdfImageFormat,
} from "@/lib/brandingAssets";

describe("checkBrandingUpload", () => {
  const png = { mimeType: "image/png", filename: "ilm.png", size: 40_000 };

  it("accepts PNG, JPEG and SVG", () => {
    expect(checkBrandingUpload(png).ok).toBe(true);
    expect(
      checkBrandingUpload({ ...png, mimeType: "image/jpeg", filename: "a.jpg" })
        .ok,
    ).toBe(true);
    expect(
      checkBrandingUpload({
        ...png,
        mimeType: "image/svg+xml",
        filename: "a.svg",
      }).ok,
    ).toBe(true);
  });

  it("accepts a file the browser didn't type, going by its extension", () => {
    // Some browsers send an empty `type` for SVG.
    expect(
      checkBrandingUpload({ ...png, mimeType: "", filename: "mark.svg" }).ok,
    ).toBe(true);
  });

  it("rejects anything else, and says what to upload instead", () => {
    const result = checkBrandingUpload({
      mimeType: "application/pdf",
      filename: "logo.pdf",
      size: 1000,
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain("PNG, JPEG or SVG");
  });

  it("rejects a file over 2 MB, with its actual size in the message", () => {
    const result = checkBrandingUpload({ ...png, size: 5 * 1024 * 1024 });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain("5.0 MB");
    expect(result.ok === false && result.message).toContain("2.0 MB");
  });

  it("accepts a file exactly on the limit", () => {
    expect(checkBrandingUpload({ ...png, size: BRANDING_MAX_BYTES }).ok).toBe(
      true,
    );
  });

  it("rejects an empty file", () => {
    expect(checkBrandingUpload({ ...png, size: 0 }).ok).toBe(false);
  });
});

describe("what the PDF can draw", () => {
  it("maps the types jsPDF understands", () => {
    expect(pdfImageFormat("image/png")).toBe("PNG");
    expect(pdfImageFormat("image/jpeg")).toBe("JPEG");
  });

  it("refuses SVG — jsPDF cannot rasterise it", () => {
    expect(pdfImageFormat("image/svg+xml")).toBeNull();
    expect(isSvgAsset("image/svg+xml")).toBe(true);
    expect(isSvgAsset("image/png")).toBe(false);
    expect(isSvgAsset(null)).toBe(false);
  });
});

describe("fitWithin", () => {
  it("keeps the customer's nearly-square mark nearly square", () => {
    // 268 × 200 at ~177ppi is about 38 × 29 mm: it should fill the box's
    // height, not be letterboxed into a strip.
    const fitted = fitWithin(PDF_HEADER_ASSET_BOX, {
      width: 268,
      height: 200,
    });
    // 40 × 29.85 mm — within a millimetre of the 38 × 29 mm it occupies on
    // the customer's own estimate, and still 1.34 : 1.
    expect(fitted.width).toBe(40);
    expect(fitted.height).toBeCloseTo(29.85, 2);
    expect(fitted.width / fitted.height).toBeCloseTo(268 / 200, 2);
  });

  it("fits a wide banner by its width", () => {
    const fitted = fitWithin(PDF_HEADER_ASSET_BOX, {
      width: 1200,
      height: 200,
    });
    expect(fitted.width).toBe(40);
    expect(fitted.height).toBeCloseTo(6.67, 1);
  });

  it("fits a tall mark by its height", () => {
    const fitted = fitWithin(PDF_HEADER_ASSET_BOX, { width: 200, height: 800 });
    expect(fitted.height).toBe(30);
    expect(fitted.width).toBe(7.5);
  });

  it("never enlarges past the box", () => {
    const fitted = fitWithin(PDF_HEADER_ASSET_BOX, { width: 10, height: 10 });
    expect(fitted.width).toBeLessThanOrEqual(PDF_HEADER_ASSET_BOX.width);
    expect(fitted.height).toBeLessThanOrEqual(PDF_HEADER_ASSET_BOX.height);
  });

  it("falls back to the box when the artwork's size is unknown", () => {
    expect(fitWithin(PDF_HEADER_ASSET_BOX, { width: 0, height: 0 })).toEqual(
      PDF_HEADER_ASSET_BOX,
    );
  });
});
