/**
 * src/server/imageSize.ts
 *
 * The intrinsic pixel size of an uploaded image, read from its own bytes.
 *
 * Why this exists: the PDF builder has to fit artwork into a fixed box while
 * keeping its aspect ratio, and a renderer must never guess that. Reading it
 * in the browser and trusting what is sent would mean the shape of a document
 * depends on client-supplied numbers, so it is read here, from the bytes, at
 * upload — once — and stored beside the asset.
 *
 * Deliberately dependency-free: three small readers for the three formats we
 * accept, which is far less risk than an image library for two integers.
 * Anything unreadable returns zeros, and the callers treat that as "unknown
 * aspect ratio" rather than failing an upload.
 */

export type ImageSize = { width: number; height: number };

const UNKNOWN: ImageSize = { width: 0, height: 0 };

/** PNG: the IHDR chunk is always first, so the size is at a fixed offset. */
function pngSize(bytes: Buffer): ImageSize | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24) return null;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return null;
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

/**
 * JPEG: walk the markers to the first Start-Of-Frame.
 *
 * The size is not at a fixed offset — EXIF, colour profiles and thumbnails all
 * sit in front of it — so the segment lengths have to be followed.
 */
function jpegSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1];
    // Standalone markers carry no length.
    if (
      marker === 0xd8 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    // SOF0/1/2/3/5/6/7/9/10/11/13/14/15 — every frame type but the DHT/DAC/DNL
    // markers that share the 0xC_ range.
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    }
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

/**
 * SVG: `width`/`height` when they are plain numbers, otherwise the viewBox.
 *
 * A percentage or `em` width says nothing about the artwork's proportions,
 * which is exactly what the viewBox is for.
 */
function svgSize(bytes: Buffer): ImageSize | null {
  const head = bytes.subarray(0, 4096).toString("utf8");
  if (!head.includes("<svg")) return null;

  const attr = (name: string) => {
    const match = head.match(
      new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i"),
    );
    if (!match) return 0;
    // Strip a unit; "100px" is a real number of pixels, "100%" is not.
    const raw = match[1].trim();
    if (raw.endsWith("%")) return 0;
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  const width = attr("width");
  const height = attr("height");
  if (width && height) {
    return { width: Math.round(width), height: Math.round(height) };
  }

  const viewBox = head.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (viewBox) {
    const parts = viewBox[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { width: Math.round(parts[2]), height: Math.round(parts[3]) };
    }
  }
  return null;
}

/**
 * The image's pixel size, or `{0, 0}` when the bytes don't say.
 *
 * Zeros are a legitimate answer, not an error: an unusual-but-valid file
 * should still upload, and the renderers fall back to the box's own shape.
 */
export function imageSize(bytes: Buffer, mimeType?: string): ImageSize {
  if (!bytes || bytes.length === 0) return UNKNOWN;
  // Sniff the bytes rather than trusting the declared type — a mislabelled
  // upload would otherwise be measured with the wrong reader.
  return (
    pngSize(bytes) ??
    jpegSize(bytes) ??
    svgSize(bytes) ??
    (mimeType?.includes("svg") ? svgSize(bytes) : null) ??
    UNKNOWN
  );
}
