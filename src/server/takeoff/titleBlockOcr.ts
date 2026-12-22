/**
 * Server-only: local OCR of a scanned sheet's title-block corner, so
 * image-only pages are identified (sheet number) without an AI request.
 * Uses poppler `pdftoppm` (honours /Rotate and the CropBox) + `tesseract`
 * when present; returns null when the tools are unavailable and `{ error }`
 * when OCR of this page failed (recorded on the page, not retried per poll).
 */
import "@tanstack/react-start/server-only";

/**
 * OCR rule version. Records also carry a status (ok / no_sheet / failed /
 * unavailable); older records without one are not re-OCR'd.
 */
export const TITLE_OCR_VERSION = 1;

let available: Promise<boolean> | null = null;

async function run(cmd: string, args: string[], timeoutMs = 30_000) {
  const { execFile } = await import("node:child_process");
  return new Promise<string>((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
    );
  });
}

export function titleOcrAvailable(): Promise<boolean> {
  available ??= Promise.all([
    run("tesseract", ["--version"]),
    run("pdftoppm", ["-v"]),
  ]).then(
    () => true,
    () => false,
  );
  return available;
}

const onDisk = new Map<string, Promise<string>>();

/** The package file written once per content hash to the temp dir. */
async function pdfPath(sha: string, bytes: () => Promise<Uint8Array>) {
  let p = onDisk.get(sha);
  if (!p) {
    p = (async () => {
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const fs = await import("node:fs/promises");
      const dir = join(tmpdir(), "candela-ocr");
      await fs.mkdir(dir, { recursive: true });
      const file = join(dir, `${sha}.pdf`);
      const ok = await fs.stat(file).then(
        (s) => s.size > 0,
        () => false,
      );
      if (!ok) {
        const tmp = `${file}.${process.pid}.part`;
        await fs.writeFile(tmp, await bytes());
        await fs.rename(tmp, file);
      }
      return file;
    })();
    onDisk.set(sha, p);
    p.catch(() => onDisk.delete(sha));
  }
  return p;
}

/** Corner of the displayed page searched for the drawing number. */
export const TITLE_CROP = { x: 0.84, y: 0.78, w: 0.16, h: 0.22 } as const;
const DPI = 150;

/**
 * Picks the drawing number from OCR text: a token that is a valid sheet
 * number, preferring one after a "DRAWING NO." / "SHEET NO." label, else
 * the lowest-placed valid token (title blocks end with the number).
 */
export function sheetFromOcr(
  text: string,
  isSheetNumber: (s: string) => boolean,
): string | null {
  const tokens = text
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Z0-9]+|[^A-Z0-9.]+$/gi, "").toUpperCase())
    .filter(Boolean);
  const valid = (t: string) =>
    isSheetNumber(t) && /[A-Z]/.test(t) && /\d/.test(t) && t.length <= 10;
  const label = text
    .toUpperCase()
    .search(/(DRAWING|SHEET|DWG\.?)\s*(NO|NUMBER|#)/);
  if (label >= 0) {
    const after = text
      .toUpperCase()
      .slice(label)
      .split(/\s+/)
      .slice(2, 14)
      .map((t) => t.replace(/^[^A-Z0-9]+|[^A-Z0-9.]+$/g, ""));
    const hit = after.find(valid);
    if (hit) return hit;
  }
  const all = tokens.filter(valid);
  return all.length ? all[all.length - 1] : null;
}

export async function ocrTitleBlock(opts: {
  sha: string;
  page: number;
  bytes: () => Promise<Uint8Array>;
  geometry?: {
    crop: [number, number, number, number];
    rotate: 0 | 90 | 180 | 270;
  } | null;
}): Promise<{ text: string } | { error: string } | null> {
  if (!(await titleOcrAvailable())) return null;
  const file = await pdfPath(opts.sha, opts.bytes);
  // Displayed size in points (CropBox, rotation applied) → crop pixels.
  let w = 3024;
  let h = 2160;
  if (opts.geometry) {
    const [x0, y0, x1, y1] = opts.geometry.crop;
    w = Math.abs(x1 - x0);
    h = Math.abs(y1 - y0);
    if (opts.geometry.rotate === 90 || opts.geometry.rotate === 270)
      [w, h] = [h, w];
  }
  const px = (v: number) => Math.round((v / 72) * DPI);
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const fs = await import("node:fs/promises");
  const base = join(
    tmpdir(),
    "candela-ocr",
    `${opts.sha.slice(0, 16)}-${opts.page}-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await run("pdftoppm", [
      "-f",
      String(opts.page),
      "-l",
      String(opts.page),
      "-r",
      String(DPI),
      "-x",
      String(px(w * TITLE_CROP.x)),
      "-y",
      String(px(h * TITLE_CROP.y)),
      "-W",
      String(px(w * TITLE_CROP.w)),
      "-H",
      String(px(h * TITLE_CROP.h)),
      "-gray",
      "-png",
      "-singlefile",
      file,
      base,
    ]);
    const text = await run("tesseract", [`${base}.png`, "-", "--psm", "11"]);
    return { text };
  } catch (e) {
    console.error(`[ocr] title block p.${opts.page} failed`, e);
    return { error: e instanceof Error ? e.message : String(e) };
  } finally {
    await fs.rm(`${base}.png`, { force: true });
  }
}
