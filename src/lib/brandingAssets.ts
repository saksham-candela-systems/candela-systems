/**
 * src/lib/brandingAssets.ts
 *
 * What an uploaded brand image is allowed to be, in one place the browser and
 * the server both read.
 *
 * The rules live here rather than inside the upload handler so the Settings
 * card can reject a 5 MB TIFF before spending a minute base64-ing it, and the
 * server can reject the same file with the same sentence for a caller that
 * skipped the UI.
 */

export const BRANDING_MAX_BYTES = 2 * 1024 * 1024;

/** What the file picker offers and what the server accepts. */
export const BRANDING_ACCEPTED_MIME = [
  "image/png",
  "image/jpeg",
  "image/svg+xml",
] as const;

export const BRANDING_ACCEPT_ATTRIBUTE = ".png,.jpg,.jpeg,.svg";

/**
 * jsPDF can't rasterise vector artwork, so an SVG logo shows on screen and is
 * skipped in the PDFs. Said here once, so the Settings hint, the upload
 * warning and the PDF's console message can't disagree.
 */
export function isSvgAsset(mimeType: string | null | undefined): boolean {
  return Boolean(mimeType?.toLowerCase().includes("svg"));
}

/** jsPDF's format argument for `addImage`, or null when it can't draw it. */
export function pdfImageFormat(
  mimeType: string | null | undefined,
): "PNG" | "JPEG" | null {
  const type = (mimeType ?? "").toLowerCase();
  if (type.includes("png")) return "PNG";
  if (type.includes("jpeg") || type.includes("jpg")) return "JPEG";
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

export type BrandingUploadCheck = { ok: true } | { ok: false; message: string };

/**
 * Is this file something we can store and print?
 *
 * The messages are the ones a person reads, so they say what to do next
 * rather than naming a limit.
 */
export function checkBrandingUpload(input: {
  mimeType: string;
  filename: string;
  size: number;
}): BrandingUploadCheck {
  const type = (input.mimeType || "").toLowerCase().split(";")[0].trim();
  const name = (input.filename || "").toLowerCase();
  const byExtension =
    name.endsWith(".png") ||
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg") ||
    name.endsWith(".svg");

  if (
    !(BRANDING_ACCEPTED_MIME as readonly string[]).includes(type) &&
    !byExtension
  ) {
    return {
      ok: false,
      message:
        "That file type can't be used as a logo. Upload a PNG, JPEG or SVG.",
    };
  }

  if (input.size <= 0) {
    return { ok: false, message: "That file is empty — nothing was uploaded." };
  }

  if (input.size > BRANDING_MAX_BYTES) {
    return {
      ok: false,
      message: `That image is ${formatBytes(input.size)}. Logos have to be under ${formatBytes(
        BRANDING_MAX_BYTES,
      )} — export it smaller and upload it again.`,
    };
  }

  return { ok: true };
}

/**
 * How big the artwork should print, inside a fixed box, keeping its shape.
 *
 * Sized off the real thing rather than a guess: the mark on Estimate 8703 is
 * 268 × 200 px placed at about 177 ppi — roughly 38 × 29 mm and nearly square.
 * A wide letterbox constraint would shrink that to nothing, so the box is
 * 40 × 30 mm and the image is fitted inside it.
 *
 * Unknown dimensions (a format whose bytes didn't say) fall back to the box,
 * which is the least surprising thing a renderer can do.
 */
export function fitWithin(
  box: { width: number; height: number },
  image: { width: number; height: number },
): { width: number; height: number } {
  if (!image.width || !image.height) return { ...box };
  const scale = Math.min(box.width / image.width, box.height / image.height);
  return {
    width: Number((image.width * scale).toFixed(2)),
    height: Number((image.height * scale).toFixed(2)),
  };
}

/** The PDF's box for a header asset, in millimetres. */
export const PDF_HEADER_ASSET_BOX = { width: 40, height: 30 };
