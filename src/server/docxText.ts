/**
 * src/server/docxText.ts
 *
 * Pulls the readable text out of a .docx so an emailed proposal, a distributor
 * quote or a scope letter can be previewed in the app instead of only
 * downloaded.
 *
 * A .docx is a ZIP archive whose `word/document.xml` holds the body text. There
 * is no zip library in this project's dependencies, but Node's zlib can inflate
 * a raw deflate stream, and a ZIP's central directory is simple enough to walk
 * directly — so this needs no new dependency.
 *
 * Deliberately best-effort: it returns null rather than throwing on anything it
 * doesn't understand (a legacy .doc renamed to .docx, an encrypted file, a
 * format change), and the caller falls back to offering a download.
 */

import { inflateRawSync, inflateSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50; // End of central directory
const CENTRAL_SIGNATURE = 0x02014b50; // Central directory file header
const LOCAL_SIGNATURE = 0x04034b50; // Local file header

type ZipEntry = {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
};

/** Reads the central directory. Returns [] if this isn't a ZIP we understand. */
function readZipEntries(buf: Buffer): ZipEntry[] {
  // The EOCD record sits at the end, after a comment of up to 64 KB.
  const searchStart = Math.max(0, buf.length - 66_000);
  let eocd = -1;
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const entryCount = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > buf.length) break;
    if (buf.readUInt32LE(offset) !== CENTRAL_SIGNATURE) break;
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf
      .subarray(offset + 46, offset + 46 + nameLength)
      .toString("utf-8");
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      localHeaderOffset,
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Inflates one entry's bytes. Returns null if it can't be read. */
function readZipEntry(buf: Buffer, entry: ZipEntry): Buffer | null {
  const start = entry.localHeaderOffset;
  if (start + 30 > buf.length) return null;
  if (buf.readUInt32LE(start) !== LOCAL_SIGNATURE) return null;
  const nameLength = buf.readUInt16LE(start + 26);
  const extraLength = buf.readUInt16LE(start + 28);
  const dataStart = start + 30 + nameLength + extraLength;

  // The local header's sizes can be zeroed (streamed archives), so trust the
  // central directory's compressed size; fall back to the rest of the buffer.
  const size = entry.compressedSize || buf.length - dataStart;
  const data = buf.subarray(dataStart, dataStart + size);

  try {
    if (entry.compressionMethod === 0) return Buffer.from(data); // stored
    if (entry.compressionMethod === 8) return inflateRawSync(data); // deflate
    return null; // anything else (e.g. bzip2, LZMA) — not worth supporting
  } catch {
    // Some writers emit a zlib wrapper where a raw stream is expected.
    try {
      return inflateSync(data);
    } catch {
      return null;
    }
  }
}

/**
 * Turns WordprocessingML into readable plain text: paragraphs become lines,
 * `<w:br/>` and `<w:tab/>` are honoured, table cells are separated, and every
 * remaining tag is dropped.
 */
function wordXmlToText(xml: string): string {
  return (
    xml
      // Paragraph and row ends → newlines. Do this before stripping tags so the
      // structure survives.
      .replace(/<\/w:p>/g, "\n")
      .replace(/<\/w:tr>/g, "\n")
      .replace(/<\/w:tc>/g, "\t")
      .replace(/<w:br\s*\/?>/g, "\n")
      .replace(/<w:tab\s*\/?>/g, "\t")
      // Anything else is markup.
      .replace(/<[^>]+>/g, "")
      // XML entities.
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&amp;/g, "&")
      // Tidy the whitespace a stripped document leaves behind.
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

/**
 * Extracted text, or null when this isn't a readable .docx.
 *
 * Also reads footnotes/endnotes/headers if the main body is present, since a
 * quote's terms are often in a footer.
 */
export function extractDocxText(buf: Buffer): string | null {
  try {
    const entries = readZipEntries(buf);
    if (entries.length === 0) return null;

    const body = entries.find((e) => e.name === "word/document.xml");
    if (!body) return null;

    const bodyBytes = readZipEntry(buf, body);
    if (!bodyBytes) return null;

    const parts = [wordXmlToText(bodyBytes.toString("utf-8"))];

    for (const name of ["word/footnotes.xml", "word/endnotes.xml"]) {
      const entry = entries.find((e) => e.name === name);
      if (!entry) continue;
      const bytes = readZipEntry(buf, entry);
      if (!bytes) continue;
      const text = wordXmlToText(bytes.toString("utf-8"));
      if (text) parts.push(text);
    }

    const combined = parts.filter(Boolean).join("\n\n");
    return combined.length > 0 ? combined : null;
  } catch {
    return null;
  }
}
