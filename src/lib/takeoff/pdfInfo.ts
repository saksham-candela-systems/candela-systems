/**
 * Minimal PDF structure reader: page count, page order, MediaBox and Rotate.
 *
 * The app has no PDF library, and the AI reads page content itself; what we
 * need locally is an INDEPENDENT page count so a model reply that skips pages
 * can never be reported as a complete read. This walks the page tree,
 * including objects packed in compressed object streams (inflated with
 * fflate). It never executes or renders anything.
 *
 * Encrypted PDFs, or files whose structure can't be followed, return
 * `ok: false` with a reason — the caller then treats the page count as
 * unknown and says so.
 */
import { inflateSync, unzlibSync } from "fflate";

export type PdfPageInfo = {
  pageNumber: number;
  widthPt: number | null;
  heightPt: number | null;
  rotation: number;
  orientation: "landscape" | "portrait" | null;
};

export type PdfInfo =
  | { ok: true; pageCount: number; pages: PdfPageInfo[]; encrypted: false }
  | { ok: false; reason: string; pageCountGuess: number | null };

function latin1(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

function toBytes(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

/** Raw stream bytes following a dict that starts at `dictStart`. */
function streamAfter(text: string, from: number): string | null {
  const m = /stream\r?\n/.exec(text.slice(from, from + 4096));
  if (!m) return null;
  const start = from + m.index + m[0].length;
  const end = text.indexOf("endstream", start);
  if (end < 0) return null;
  return text.slice(start, end).replace(/\r?\n$/, "");
}

export function readPdfInfo(bytes: Uint8Array): PdfInfo {
  const head = latin1(bytes.subarray(0, 1024));
  if (!head.includes("%PDF-")) {
    return { ok: false, reason: "Not a PDF file.", pageCountGuess: null };
  }
  const text = latin1(bytes);
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(text)) {
    return { ok: false, reason: "The PDF is encrypted.", pageCountGuess: null };
  }

  // Object number → dictionary text (last definition wins: incremental updates).
  const objs = new Map<number, string>();
  const objRe = /(\d+)\s+(\d+)\s+obj\b/g;
  for (const m of text.matchAll(objRe)) {
    const start = (m.index ?? 0) + m[0].length;
    const end = text.indexOf("endobj", start);
    if (end < 0) continue;
    const body = text.slice(start, end);
    objs.set(Number(m[1]), body);

    // Compressed object stream: unpack its members too.
    if (/\/Type\s*\/ObjStm/.test(body) && /\/FlateDecode/.test(body)) {
      const raw = streamAfter(text, start);
      if (!raw) continue;
      try {
        // FlateDecode is zlib-wrapped; a few writers emit raw deflate.
        const packed = toBytes(raw);
        let unpacked: Uint8Array;
        try {
          unpacked = unzlibSync(packed);
        } catch {
          unpacked = inflateSync(packed);
        }
        const data = latin1(unpacked);
        const nCount = Number(/\/N\s+(\d+)/.exec(body)?.[1] ?? 0);
        const first = Number(/\/First\s+(\d+)/.exec(body)?.[1] ?? 0);
        const header = data.slice(0, first).trim().split(/\s+/).map(Number);
        for (let i = 0; i < nCount; i++) {
          const num = header[i * 2];
          const off = header[i * 2 + 1];
          const next =
            i + 1 < nCount ? header[(i + 1) * 2 + 1] : data.length - first;
          if (!objs.has(num))
            objs.set(num, data.slice(first + off, first + next));
        }
      } catch {
        // An unreadable object stream just means fewer known objects; the
        // tree walk below reports the gap.
      }
    }
  }

  const isPage = (d: string) => /\/Type\s*\/Page(?![a-zA-Z])/.test(d);
  const pageObjCount = [...objs.values()].filter(isPage).length;

  const rootNums = [...text.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)].map((m) =>
    Number(m[1]),
  );
  const rootNum = rootNums.at(-1);
  const root = rootNum !== undefined ? objs.get(rootNum) : undefined;
  const pagesNum = root
    ? Number(/\/Pages\s+(\d+)\s+\d+\s+R/.exec(root)?.[1])
    : Number.NaN;
  if (!root || !Number.isFinite(pagesNum)) {
    return {
      ok: false,
      reason: "Could not find the PDF page tree.",
      pageCountGuess: pageObjCount || null,
    };
  }

  const pages: PdfPageInfo[] = [];
  const box = (d: string) => {
    const m =
      /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(
        d,
      );
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null;
  };
  const rot = (d: string) => {
    const m = /\/Rotate\s+(-?\d+)/.exec(d);
    return m ? Number(m[1]) : null;
  };
  const seen = new Set<number>();
  const walk = (
    num: number,
    inherited: { box: number[] | null; rot: number },
  ) => {
    if (seen.has(num)) throw new Error("Page tree loops back on itself.");
    seen.add(num);
    const d = objs.get(num);
    if (!d) throw new Error(`Page tree object ${num} is missing.`);
    const here = { box: box(d) ?? inherited.box, rot: rot(d) ?? inherited.rot };
    if (isPage(d)) {
      const [x0, y0, x1, y1] = here.box ?? [0, 0, 0, 0];
      const w = here.box ? Math.abs(x1 - x0) : null;
      const h = here.box ? Math.abs(y1 - y0) : null;
      const r = ((here.rot % 360) + 360) % 360;
      const [dw, dh] = r === 90 || r === 270 ? [h, w] : [w, h];
      pages.push({
        pageNumber: pages.length + 1,
        widthPt: dw,
        heightPt: dh,
        rotation: r,
        orientation:
          dw === null || dh === null
            ? null
            : dw >= dh
              ? "landscape"
              : "portrait",
      });
      return;
    }
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(d)?.[1] ?? "";
    for (const k of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), here);
  };
  try {
    walk(pagesNum, { box: null, rot: 0 });
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Error ? err.message : "Could not follow the page tree.",
      pageCountGuess: pageObjCount || null,
    };
  }
  const declared = Number(
    /\/Count\s+(\d+)/.exec(objs.get(pagesNum) ?? "")?.[1],
  );
  if (Number.isFinite(declared) && declared !== pages.length) {
    return {
      ok: false,
      reason: `The page tree declares ${declared} pages but ${pages.length} were found.`,
      pageCountGuess: Math.max(declared, pages.length),
    };
  }
  return { ok: true, pageCount: pages.length, pages, encrypted: false };
}
