import { describe, it, expect } from "vitest";
import { crc32, deflateRawSync } from "node:zlib";
import { extractDocxText } from "@/server/docxText";

/**
 * Builds a minimal but real ZIP archive (local headers + central directory +
 * EOCD), so the extractor is tested against the actual container format rather
 * than a mock.
 */
function makeZip(
  entries: { name: string; data: Buffer; store?: boolean }[],
): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const method = entry.store ? 0 : 8;
    const payload = entry.store ? entry.data : deflateRawSync(entry.data);
    const crc = crc32(entry.data) >>> 0;
    const name = Buffer.from(entry.name, "utf-8");

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(payload.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += header.length + name.length + payload.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([Buffer.concat(local), centralBuf, eocd]);
}

function docx(bodyXml: string, extra: { name: string; xml: string }[] = []) {
  const document = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`;
  return makeZip([
    { name: "[Content_Types].xml", data: Buffer.from("<Types/>", "utf-8") },
    { name: "word/document.xml", data: Buffer.from(document, "utf-8") },
    ...extra.map((e) => ({ name: e.name, data: Buffer.from(e.xml, "utf-8") })),
  ]);
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

describe("extractDocxText", () => {
  it("reads the body text of a Word document", () => {
    const text = extractDocxText(
      docx(p("Quote request") + p("10 six-inch downlights")),
    );
    expect(text).toContain("Quote request");
    expect(text).toContain("10 six-inch downlights");
  });

  it("puts each paragraph on its own line", () => {
    const text = extractDocxText(docx(p("First") + p("Second")));
    expect(text?.split("\n").filter(Boolean)).toEqual(["First", "Second"]);
  });

  it("honours explicit breaks and tabs", () => {
    const text = extractDocxText(
      docx(
        "<w:p><w:r><w:t>Left</w:t></w:r><w:tab/><w:r><w:t>Right</w:t></w:r><w:br/><w:r><w:t>Next</w:t></w:r></w:p>",
      ),
    );
    expect(text).toContain("Left\tRight");
    expect(text).toContain("Next");
  });

  it("decodes XML entities, including a literal ampersand", () => {
    const text = extractDocxText(
      docx(p("Materials &amp; labor &lt;10%&gt; &quot;firm&quot;")),
    );
    expect(text).toBe('Materials & labor <10%> "firm"');
  });

  it("keeps run-level formatting splits as one continuous sentence", () => {
    // Word splits a styled sentence across runs; naive extraction inserts
    // spaces or newlines mid-word.
    const text = extractDocxText(
      docx(
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Total:</w:t></w:r><w:r><w:t xml:space="preserve"> $12,400</w:t></w:r></w:p>',
      ),
    );
    expect(text).toBe("Total: $12,400");
  });

  it("separates table cells with tabs and rows with newlines", () => {
    const text = extractDocxText(
      docx(
        `<w:tbl><w:tr><w:tc>${p("Qty")}</w:tc><w:tc>${p("10")}</w:tc></w:tr><w:tr><w:tc>${p("Type")}</w:tc><w:tc>${p("Downlight")}</w:tc></w:tr></w:tbl>`,
      ),
    );
    expect(text).toContain("Qty");
    expect(text).toContain("Downlight");
    expect(text?.split("\n").length).toBeGreaterThan(1);
  });

  it("includes footnotes, where terms often live", () => {
    const text = extractDocxText(
      docx(p("Body"), [
        {
          name: "word/footnotes.xml",
          xml: `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${p("Prices valid 30 days")}</w:footnotes>`,
        },
      ]),
    );
    expect(text).toContain("Body");
    expect(text).toContain("Prices valid 30 days");
  });

  it("reads a stored (uncompressed) entry too", () => {
    const document = `<w:document xmlns:w="x"><w:body>${p("Stored entry")}</w:body></w:document>`;
    const zip = makeZip([
      {
        name: "word/document.xml",
        data: Buffer.from(document, "utf-8"),
        store: true,
      },
    ]);
    expect(extractDocxText(zip)).toContain("Stored entry");
  });

  it("returns null instead of throwing on anything that isn't a docx", () => {
    expect(extractDocxText(Buffer.from("this is not a zip"))).toBeNull();
    expect(extractDocxText(Buffer.alloc(0))).toBeNull();
    // A valid ZIP with no Word body (e.g. a plain archive renamed .docx)
    expect(
      extractDocxText(
        makeZip([{ name: "readme.txt", data: Buffer.from("hello") }]),
      ),
    ).toBeNull();
  });

  it("returns null for an empty document rather than an empty string", () => {
    expect(extractDocxText(docx(""))).toBeNull();
  });
});
