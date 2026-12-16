import { jsPDF } from "jspdf";
import { describe, expect, it } from "vitest";
import { readPdfInfo } from "../pdfInfo";

function pdf(pages: ("l" | "p")[], compress: boolean): Uint8Array {
  const doc = new jsPDF({
    orientation: pages[0],
    unit: "pt",
    format: "a3",
    compress,
  });
  doc.text("Sheet 1", 40, 40);
  for (const o of pages.slice(1)) {
    doc.addPage("a3", o);
    doc.text("next", 40, 40);
  }
  return new Uint8Array(doc.output("arraybuffer"));
}

describe("PDF page inventory", () => {
  it("counts every page and reads orientation", () => {
    const info = readPdfInfo(pdf(["l", "p", "l"], false));
    expect(info.ok).toBe(true);
    if (!info.ok) return;
    expect(info.pageCount).toBe(3);
    expect(info.pages.map((p) => p.orientation)).toEqual([
      "landscape",
      "portrait",
      "landscape",
    ]);
    expect(info.pages[0].widthPt).toBeGreaterThan(
      info.pages[0].heightPt as number,
    );
  });

  it("handles compressed PDFs", () => {
    const info = readPdfInfo(pdf(Array(16).fill("l"), true));
    expect(info.ok && info.pageCount).toBe(16);
  });

  it("refuses non-PDF bytes", () => {
    expect(readPdfInfo(new TextEncoder().encode("hello")).ok).toBe(false);
  });
});

describe("object streams", () => {
  it("finds pages packed inside a compressed object stream (common in CAD exports)", async () => {
    const { zlibSync, strToU8 } = await import("fflate");
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 2592 1728] >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "<< /Type /Page /Parent 2 0 R /Rotate 90 >>",
    ];
    let header = "";
    let body = "";
    objs.forEach((o, i) => {
      header += `${i + 1} ${body.length} `;
      body += `${o}\n`;
    });
    const content = header + body;
    const packed = zlibSync(strToU8(content));
    const bin = Array.from(packed, (b) => String.fromCharCode(b)).join("");
    const text =
      "%PDF-1.5\n" +
      `5 0 obj\n<< /Type /ObjStm /N 4 /First ${header.length} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n${bin}\nendstream\nendobj\n` +
      "6 0 obj\n<< /Type /XRef /Root 1 0 R /Size 7 >>\nendobj\n%%EOF";
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
    const info = readPdfInfo(bytes);
    expect(info.ok).toBe(true);
    if (!info.ok) return;
    expect(info.pageCount).toBe(2);
    expect(info.pages[0].orientation).toBe("landscape");
    expect(info.pages[1].orientation).toBe("portrait");
  });
});
