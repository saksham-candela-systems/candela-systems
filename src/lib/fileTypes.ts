/**
 * src/lib/fileTypes.ts
 *
 * One place that decides, from a filename alone, what a file is and how it can
 * be shown. Used by the preview service, the byte-streaming route and the
 * preview modal — previously each had its own copy of a partial extension list,
 * which is how `.docx` ended up with no handling at all.
 */

export function extensionOf(filename: string): string {
  const parts = (filename ?? "").split(".");
  return parts.length > 1 ? (parts.pop() as string).toLowerCase() : "";
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  log: "text/plain",
  yaml: "text/yaml",
  yml: "text/yaml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppt: "application/vnd.ms-powerpoint",
  zip: "application/zip",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
};

export function mimeTypeForFilename(filename: string): string {
  return MIME_BY_EXT[extensionOf(filename)] ?? "application/octet-stream";
}

/** Parsed into a table. */
export const SPREADSHEET_EXTS = new Set(["xlsx", "xls", "xlsm", "csv", "tsv"]);
/** Rendered as an image. */
export const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "svg",
]);
/** Rendered by the browser's own PDF viewer. */
export const PDF_EXTS = new Set(["pdf"]);
/** Decoded and shown as monospaced text. */
export const TEXT_EXTS = new Set([
  "txt",
  "md",
  "json",
  "xml",
  "yaml",
  "yml",
  "log",
  "html",
  "htm",
  "eml",
]);
/** Word documents — text is extracted from the .docx package where possible. */
export const WORD_EXTS = new Set(["docx"]);
/**
 * Outlook messages. These are binary containers, NOT text — decoding one as
 * UTF-8 produces mojibake, so they must never be treated as a `TEXT_EXTS`
 * file. The subject, sender, body and attachment names are pulled out on the
 * server by `@/server/msgText`.
 */
export const OUTLOOK_EXTS = new Set(["msg"]);

/**
 * Which delimiter a "CSV" actually uses, decided from the first non-empty line
 * with quoted sections ignored.
 *
 * A `.csv` out of Excel or a European locale is often really tab- or
 * semicolon-separated, and splitting on the wrong character collapses the whole
 * file into one unreadable column. Quoted sections are skipped so a comma
 * inside `"Acme, Inc."` doesn't win a vote it shouldn't.
 */
export function detectDelimiterFromText(text: string): string {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const counts: Record<string, number> = { ",": 0, "\t": 0, ";": 0, "|": 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  const [best, count] = Object.entries(counts).sort(
    (a, b) => b[1] - a[1],
  )[0] ?? [",", 0];
  return count > 0 ? best : ",";
}

/**
 * A human explanation for a file the browser genuinely cannot display, so the
 * UI never has to say only "not available" and leave the user guessing.
 */
export function unpreviewableReason(filename: string): string {
  const ext = extensionOf(filename);
  switch (ext) {
    case "doc":
      return "Legacy Word files (.doc) can't be read in the browser. Download it to open in Word, or re-save it as .docx to preview it here.";
    case "pptx":
    case "ppt":
      return "PowerPoint files can't be displayed in the browser. Download it to open in PowerPoint.";
    case "zip":
    case "rar":
    case "7z":
      return "Archives can't be displayed. Download it and open the files inside.";
    case "msg":
      // Only reached when the message itself couldn't be read (encrypted,
      // truncated, or not really a .msg) — a readable one previews as text.
      return "This Outlook email couldn't be read — it may be encrypted or incomplete. Download it to open in Outlook.";
    case "mp4":
    case "mov":
    case "mp3":
      return "Media files aren't previewed here. Download it to play it.";
    case "":
      return "This file has no extension, so there's no way to tell how to display it. Download it to open it.";
    default:
      return `.${ext} files can't be displayed in the browser. Download it to open it in the right application.`;
  }
}
