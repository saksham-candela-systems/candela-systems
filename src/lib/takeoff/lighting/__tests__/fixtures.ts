/**
 * Test helper: builds small synthetic drawing PDFs with a real text layer
 * (title block, legend, schedule, tags at known positions) using pdf-lib.
 */
import { PDFDocument, StandardFonts } from "pdf-lib";

export type TextSpec = { t: string; x: number; y: number; size?: number };
export type PageSpec = { texts: TextSpec[] };

/** x/y are fractions from the TOP-LEFT of a 1224×792 (tabloid) sheet. */
export async function makePdf(pages: PageSpec[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([1224, 792]);
    for (const t of p.texts) {
      const size = t.size ?? 7;
      page.drawText(t.t, {
        x: t.x * 1224,
        y: 792 - t.y * 792 - size,
        size,
        font,
      });
    }
  }
  return doc.save();
}

/** Title block in the bottom-right corner + some filler text. */
export function titleBlock(sheet: string, title: string): TextSpec[] {
  return [
    { t: "SHEET NUMBER", x: 0.9, y: 0.9, size: 5 },
    { t: sheet, x: 0.9, y: 0.93, size: 16 },
    { t: title, x: 0.82, y: 0.86, size: 8 },
    { t: "PROJECT NO. 2024-118", x: 0.88, y: 0.8, size: 5 },
    { t: "DATE 01/05/2026", x: 0.88, y: 0.82, size: 5 },
  ];
}

export function schedulePage(
  sheet: string,
  rows: [string, string, string][],
): PageSpec {
  const texts: TextSpec[] = [
    ...titleBlock(sheet, "LIGHTING FIXTURE SCHEDULE"),
    { t: "LIGHTING FIXTURE SCHEDULE", x: 0.05, y: 0.05, size: 10 },
    { t: "TYPE", x: 0.05, y: 0.1 },
    { t: "DESCRIPTION", x: 0.1, y: 0.1 },
    { t: "MANUFACTURER", x: 0.4, y: 0.1 },
    { t: "REMARKS", x: 0.6, y: 0.1 },
  ];
  rows.forEach(([tag, desc, mfr], i) => {
    const y = 0.13 + i * 0.03;
    texts.push({ t: tag, x: 0.05, y });
    texts.push({ t: desc, x: 0.1, y });
    texts.push({ t: mfr, x: 0.4, y });
  });
  return { texts };
}

export function legendPage(sheet: string): PageSpec {
  return {
    texts: [
      ...titleBlock(sheet, "ELECTRICAL LEGEND AND GENERAL NOTES"),
      { t: "LEGEND", x: 0.05, y: 0.05, size: 10 },
      { t: "ERL", x: 0.05, y: 0.08 },
      { t: "EXISTING FIXTURE TO BE REMOVED AND REINSTALLED", x: 0.09, y: 0.08 },
      { t: "EXR", x: 0.05, y: 0.1 },
      { t: "EXISTING FIXTURE TO REMAIN", x: 0.09, y: 0.1 },
    ],
  };
}

export function planPage(
  sheet: string,
  title: string,
  tags: TextSpec[],
  extra: TextSpec[] = [],
): PageSpec {
  return {
    texts: [
      ...titleBlock(sheet, title),
      { t: "KEYED NOTES", x: 0.62, y: 0.05, size: 9 },
      { t: "1. PROVIDE F1A AT EACH DOOR.", x: 0.62, y: 0.08 },
      { t: "2. SEE SPECIFICATIONS.", x: 0.62, y: 0.1 },
      ...tags.map((t) => ({ ...t, size: t.size ?? 6 })),
      ...extra,
    ],
  };
}
