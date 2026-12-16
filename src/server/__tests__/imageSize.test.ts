import { describe, expect, it } from "vitest";
import { imageSize } from "@/server/imageSize";

/** A minimal but real PNG header: signature + IHDR with a known size. */
function pngOf(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/**
 * A JPEG with a segment in front of the frame, because that is the case that
 * breaks a fixed-offset reader: every real photo has EXIF or a profile here.
 */
function jpegOf(width: number, height: number, padding = 40): Buffer {
  const parts: number[] = [0xff, 0xd8];
  // APP0 segment of `padding` bytes.
  parts.push(0xff, 0xe0, (padding >> 8) & 0xff, padding & 0xff);
  for (let i = 0; i < padding - 2; i++) parts.push(0);
  // SOF0: length, precision, height, width, components
  parts.push(0xff, 0xc0, 0x00, 0x11, 0x08);
  parts.push((height >> 8) & 0xff, height & 0xff);
  parts.push((width >> 8) & 0xff, width & 0xff);
  parts.push(0x03);
  for (let i = 0; i < 9; i++) parts.push(0);
  return Buffer.from(parts);
}

describe("imageSize", () => {
  it("reads a PNG — the customer's mark is 268 × 200", () => {
    expect(imageSize(pngOf(268, 200), "image/png")).toEqual({
      width: 268,
      height: 200,
    });
  });

  it("reads a JPEG past its metadata segments", () => {
    expect(imageSize(jpegOf(1200, 400), "image/jpeg")).toEqual({
      width: 1200,
      height: 400,
    });
  });

  it("reads an SVG's width and height", () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="268px" height="200px"><rect/></svg>`,
    );
    expect(imageSize(svg, "image/svg+xml")).toEqual({
      width: 268,
      height: 200,
    });
  });

  it("falls back to an SVG's viewBox when the size is relative", () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 268 200"/>`,
    );
    expect(imageSize(svg, "image/svg+xml")).toEqual({
      width: 268,
      height: 200,
    });
  });

  it("measures by the bytes, not the declared type", () => {
    // A PNG uploaded as "image/jpeg" still measures correctly.
    expect(imageSize(pngOf(50, 25), "image/jpeg")).toEqual({
      width: 50,
      height: 25,
    });
  });

  it("returns zeros for something it can't read, rather than throwing", () => {
    expect(imageSize(Buffer.from("not an image at all"), "image/png")).toEqual({
      width: 0,
      height: 0,
    });
    expect(imageSize(Buffer.alloc(0), "image/png")).toEqual({
      width: 0,
      height: 0,
    });
  });
});
