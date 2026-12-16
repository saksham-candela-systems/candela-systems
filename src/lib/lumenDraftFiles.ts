/**
 * src/lib/lumenDraftFiles.ts
 *
 * The documents the Lumen "Create a draft quote?" modal accepts — exactly the
 * formats the existing document reader (`parseAuditFileCore`) handles, and
 * no others. Pure; shared by the modal (shown to the user) and the server
 * (enforced). Limits are configurable on the server through
 * LUMEN_DRAFT_MAX_FILES and LUMEN_DRAFT_MAX_FILE_MB and published to the
 * modal by `getLumenDraftSetup`.
 */

export const LUMEN_DRAFT_FORMATS: { label: string; extensions: string[] }[] = [
  {
    label: "Photos & screenshots",
    extensions: ["png", "jpg", "jpeg", "webp", "gif"],
  },
  { label: "PDF documents & scans", extensions: ["pdf"] },
  { label: "Excel workbooks", extensions: ["xlsx", "xls"] },
  { label: "CSV & plain text", extensions: ["csv", "txt"] },
  { label: "Word", extensions: ["docx"] },
  { label: "Outlook email (body only)", extensions: ["msg"] },
];

export const LUMEN_DRAFT_EXTENSIONS = LUMEN_DRAFT_FORMATS.flatMap(
  (f) => f.extensions,
);
export const LUMEN_DRAFT_ACCEPT = LUMEN_DRAFT_EXTENSIONS.map(
  (e) => `.${e}`,
).join(",");

export const DEFAULT_LIMITS = { maxFiles: 10, maxFileBytes: 10 * 1024 * 1024 };
export type LumenDraftLimits = typeof DEFAULT_LIMITS;

/** Characters of document text sent to the reader per chunk, and chunks per file. */
export const TEXT_CHUNK_CHARS = 250_000;
export const MAX_TEXT_CHUNKS = 4;

export function extensionOf(filename: string): string {
  const i = filename.lastIndexOf(".");
  return i < 0 ? "" : filename.slice(i + 1).toLowerCase();
}

/** A specific, user-facing reason a file can't be accepted, or null. */
export function lumenFileError(
  filename: string,
  size: number,
  limits: LumenDraftLimits = DEFAULT_LIMITS,
): string | null {
  const ext = extensionOf(filename);
  if (ext === "doc")
    return `“${filename}” is an older Word .doc file, which can't be read. Save it as .docx or PDF and attach that.`;
  if (ext === "eml")
    return `“${filename}” is an .eml email, which can't be read. Save the email as PDF, or attach an Outlook .msg.`;
  if (!LUMEN_DRAFT_EXTENSIONS.includes(ext))
    return `“${filename}” isn't a supported file type. Supported: ${LUMEN_DRAFT_FORMATS.map((f) => f.label).join(", ")}.`;
  if (size <= 0) return `“${filename}” is empty.`;
  if (size > limits.maxFileBytes)
    return `“${filename}” is ${(size / 1024 / 1024).toFixed(1)} MB — the limit is ${Math.round(limits.maxFileBytes / 1024 / 1024)} MB per file.`;
  return null;
}

/**
 * Checks the bytes match the claimed type and spots documents the reader
 * can't open (password-protected, corrupted). Server-side only use, but pure.
 */
export function contentProblem(
  filename: string,
  bytes: Uint8Array,
): string | null {
  const ext = extensionOf(filename);
  const head = (n: number) => Array.from(bytes.slice(0, n));
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const ZIP = [0x50, 0x4b];
  if (bytes.length === 0) return `“${filename}” is empty.`;
  switch (ext) {
    case "pdf": {
      if (!starts([0x25, 0x50, 0x44, 0x46]))
        return `“${filename}” doesn't look like a PDF — it may be corrupted or renamed.`;
      const text = new TextDecoder("latin1").decode(
        bytes.slice(0, Math.min(bytes.length, 2_000_000)),
      );
      if (/\/Encrypt\b/.test(text))
        return `“${filename}” is password-protected. Remove the password (or print it to a new PDF) and attach it again.`;
      return null;
    }
    case "png":
      return starts([0x89, 0x50, 0x4e, 0x47])
        ? null
        : `“${filename}” doesn't look like a PNG image — it may be corrupted.`;
    case "jpg":
    case "jpeg":
      return starts([0xff, 0xd8])
        ? null
        : `“${filename}” doesn't look like a JPEG photo — it may be corrupted.`;
    case "gif":
      return starts([0x47, 0x49, 0x46])
        ? null
        : `“${filename}” doesn't look like a GIF image — it may be corrupted.`;
    case "webp":
      return starts([0x52, 0x49, 0x46, 0x46])
        ? null
        : `“${filename}” doesn't look like a WEBP image — it may be corrupted.`;
    case "xlsx":
    case "docx":
      if (starts(OLE))
        return `“${filename}” is password-protected (encrypted). Remove the password and attach it again.`;
      return starts(ZIP)
        ? null
        : `“${filename}” is damaged or not a real .${ext} file.`;
    case "xls":
    case "msg":
      return starts(OLE)
        ? null
        : `“${filename}” is damaged or not a real .${ext} file.`;
    case "csv":
    case "txt": {
      const sample = head(4096);
      if (sample.includes(0)) return `“${filename}” isn't plain text.`;
      return null;
    }
    default:
      return null;
  }
}

/** Splits long document text on line boundaries; reports what didn't fit. */
export function chunkText(
  text: string,
  size = TEXT_CHUNK_CHARS,
  maxChunks = MAX_TEXT_CHUNKS,
): { chunks: string[]; omittedChars: number } {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > 0 && chunks.length < maxChunks) {
    if (rest.length <= size) {
      chunks.push(rest);
      rest = "";
      break;
    }
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  return { chunks, omittedChars: rest.length };
}
