import { describe, it, expect } from "vitest";
import {
  IMAGE_EXTS,
  PDF_EXTS,
  SPREADSHEET_EXTS,
  TEXT_EXTS,
  WORD_EXTS,
  detectDelimiterFromText,
  extensionOf,
  mimeTypeForFilename,
  unpreviewableReason,
} from "@/lib/fileTypes";

describe("extensionOf", () => {
  it("reads the extension, lowercased", () => {
    expect(extensionOf("Audit.XLSX")).toBe("xlsx");
    expect(extensionOf("UW - 123.xlsx")).toBe("xlsx");
  });

  it("uses the last extension for a multi-dot name", () => {
    expect(extensionOf("Ritz.Carlton.audit.csv")).toBe("csv");
  });

  it("returns empty for a name with no extension", () => {
    expect(extensionOf("README")).toBe("");
    expect(extensionOf("")).toBe("");
  });
});

describe("mimeTypeForFilename", () => {
  it("maps the document types this app actually receives", () => {
    expect(mimeTypeForFilename("quote.pdf")).toBe("application/pdf");
    expect(mimeTypeForFilename("audit.xlsx")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(mimeTypeForFilename("email.docx")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(mimeTypeForFilename("photo.JPG")).toBe("image/jpeg");
  });

  it("falls back to a generic binary type", () => {
    expect(mimeTypeForFilename("mystery.qqq")).toBe("application/octet-stream");
    expect(mimeTypeForFilename("noext")).toBe("application/octet-stream");
  });
});

describe("extension groups", () => {
  it("routes each kind exactly once", () => {
    const groups = [
      SPREADSHEET_EXTS,
      IMAGE_EXTS,
      PDF_EXTS,
      TEXT_EXTS,
      WORD_EXTS,
    ];
    const all = groups.flatMap((g) => [...g]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("treats a Word document as its own kind, not plain text", () => {
    expect(WORD_EXTS.has("docx")).toBe(true);
    expect(TEXT_EXTS.has("docx")).toBe(false);
    expect(SPREADSHEET_EXTS.has("docx")).toBe(false);
  });
});

describe("detectDelimiterFromText", () => {
  it("picks comma for ordinary CSV", () => {
    expect(detectDelimiterFromText("a,b,c\n1,2,3")).toBe(",");
  });

  it("picks tab when the file is really tab-separated", () => {
    expect(detectDelimiterFromText("a\tb\tc\n1\t2\t3")).toBe("\t");
  });

  it("picks semicolon for a European-locale export", () => {
    expect(detectDelimiterFromText("a;b;c\n1;2;3")).toBe(";");
  });

  it("ignores delimiters inside quoted fields", () => {
    // One tab-separated header, but a quoted value full of commas: the commas
    // must not outvote the real delimiter.
    const text = '"Acme, Inc., Chicago, IL"\tQty\n"Acme, Inc."\t10';
    expect(detectDelimiterFromText(text)).toBe("\t");
  });

  it("skips leading blank lines", () => {
    expect(detectDelimiterFromText("\n\n\na\tb\n1\t2")).toBe("\t");
  });

  it("defaults to comma for a single-column file", () => {
    expect(detectDelimiterFromText("Header\nvalue")).toBe(",");
    expect(detectDelimiterFromText("")).toBe(",");
  });
});

describe("unpreviewableReason", () => {
  it("explains the specific format rather than a generic failure", () => {
    expect(unpreviewableReason("old.doc")).toContain("Word");
    expect(unpreviewableReason("deck.pptx")).toContain("PowerPoint");
    expect(unpreviewableReason("bundle.zip")).toContain("Archives");
    expect(unpreviewableReason("mail.msg")).toContain("Outlook");
    expect(unpreviewableReason("noextension")).toContain("no extension");
  });

  it("still names the extension for anything unrecognised", () => {
    expect(unpreviewableReason("thing.dwg")).toContain(".dwg");
  });
});
