/**
 * src/server/filePreview.ts
 *
 * Turning a stored document into something the preview modal can render.
 *
 * There are two ways to name a document in this app — by its `files.id`, and
 * by its storage key (an intake form's attachments live inside a draft's JSON
 * payload and have no `files` row yet). Both have to preview identically, so
 * the work lives here once and the two server functions in `fileService` just
 * resolve their argument to bytes and call in.
 *
 * That matters more than it sounds: the header of `@/lib/fileTypes` records
 * that these decisions were previously duplicated across three call sites,
 * which is how `.docx` ended up with no handling at all. A second copy for
 * key-based preview would have been the fourth.
 *
 * Server-only, and a plain function rather than a server function, because it
 * reaches `xlsx`, `docxText` and `msgText` — see `@/server/documentReader`.
 */

import {
  IMAGE_EXTS,
  OUTLOOK_EXTS,
  PDF_EXTS,
  SPREADSHEET_EXTS,
  TEXT_EXTS,
  WORD_EXTS,
  detectDelimiterFromText,
  extensionOf,
  unpreviewableReason,
} from "@/lib/fileTypes";
import {
  MAX_PREVIEW_COLS,
  MAX_PREVIEW_ROWS,
  type FilePreviewResult,
  type SheetData,
} from "@/lib/filePreviewTypes";

const MAX_PREVIEW_TEXT_CHARS = 100_000;

/** Trims a sheet to the preview caps and reports what was left out. */
function capSheet(name: string, grid: string[][]): SheetData {
  const totalCols = grid.reduce((max, row) => Math.max(max, row.length), 0);
  const [headerRow = [], ...dataRows] = grid;
  const cappedRows = dataRows
    .slice(0, MAX_PREVIEW_ROWS)
    .map((row) => row.slice(0, MAX_PREVIEW_COLS));
  return {
    name,
    headers: headerRow.slice(0, MAX_PREVIEW_COLS),
    rows: cappedRows,
    totalRows: dataRows.length,
    totalCols,
    truncated:
      dataRows.length > MAX_PREVIEW_ROWS || totalCols > MAX_PREVIEW_COLS,
  };
}

export type BuildPreviewInput = {
  filename: string;
  /** Same-origin URL that streams the raw bytes, for PDFs and images. */
  streamUrl: string;
  downloadUrl: string;
  /**
   * Fetches the bytes. Deferred rather than passed in, because a PDF or an
   * image is handed straight to the browser and never needs to be read here.
   */
  loadBytes: () => Promise<Uint8Array | null>;
};

export async function buildFilePreview(
  input: BuildPreviewInput,
): Promise<FilePreviewResult> {
  const { filename, streamUrl, downloadUrl } = input;
  const ext = extensionOf(filename);

  try {
    // PDFs and images need no server-side decoding — they stream from this
    // app's origin so the browser can display them (a cross-origin presigned
    // URL can't be rendered by the PDF viewer inside the platform's embedded
    // frame, which is what made PDF preview look broken).
    if (PDF_EXTS.has(ext)) {
      return { kind: "pdf", filename, url: streamUrl, downloadUrl };
    }
    if (IMAGE_EXTS.has(ext)) {
      return { kind: "image", filename, url: streamUrl, downloadUrl };
    }

    const raw = await input.loadBytes();
    if (!raw) {
      return {
        kind: "unavailable",
        filename,
        reason: "File content is empty or missing in storage.",
      };
    }
    // downloadFile() returns a Uint8Array, not a Node Buffer — wrap it, or
    // .toString("utf-8") silently yields a comma-joined byte list.
    const buf = Buffer.from(raw);

    if (SPREADSHEET_EXTS.has(ext)) {
      if (ext === "csv" || ext === "tsv") {
        // A real RFC 4180 tokenizer (shared with the costing sheet's paste
        // handler). Splitting on every comma printed quote marks literally and
        // sheared any quoted field containing a comma into extra columns.
        const { parseDelimitedGrid } = await import("@/lib/sheetPaste");
        const text = buf.toString("utf-8").replace(/^\uFEFF/, "");
        const delimiter = ext === "tsv" ? "\t" : detectDelimiterFromText(text);
        const grid = parseDelimitedGrid(text, delimiter).filter((row) =>
          row.some((cell) => cell.trim() !== ""),
        );
        return {
          kind: "spreadsheet",
          filename,
          sheets: [capSheet("Sheet1", grid)],
          note:
            delimiter === "\t" && ext === "csv"
              ? "Read as tab-separated — this file uses tabs, not commas."
              : undefined,
        };
      }

      const XLSX = await import("xlsx");
      const wb = XLSX.read(buf, { type: "buffer" });
      const sheets: SheetData[] = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name];
        if (!ws) return capSheet(name, []);
        const json = XLSX.utils.sheet_to_json<unknown[]>(ws, {
          header: 1,
          defval: "",
          // Formatted values, so a date reads as a date rather than a serial
          // number and a currency cell keeps its formatting.
          raw: false,
        });
        return capSheet(
          name,
          json.map((row) => (row as unknown[]).map((c) => String(c ?? ""))),
        );
      });
      return { kind: "spreadsheet", filename, sheets };
    }

    if (TEXT_EXTS.has(ext)) {
      const full = buf.toString("utf-8");
      return {
        kind: "text",
        filename,
        content: full.slice(0, MAX_PREVIEW_TEXT_CHARS),
        truncated: full.length > MAX_PREVIEW_TEXT_CHARS,
      };
    }

    if (OUTLOOK_EXTS.has(ext)) {
      // Jobs often arrive as a forwarded email. Reading out the subject,
      // sender, body and attachment names means the scope can be seen without
      // opening Outlook.
      const { extractMsgText } = await import("@/server/msgText");
      const email = await extractMsgText(buf);
      if (email && email.text.trim().length > 0) {
        return {
          kind: "text",
          filename,
          content: email.text.slice(0, MAX_PREVIEW_TEXT_CHARS),
          truncated: email.text.length > MAX_PREVIEW_TEXT_CHARS,
          note: email.attachments.length
            ? "Text of the email. Its attachments are listed above but aren't stored separately — download the .msg to open them."
            : "Text of the email. Download the .msg to open it in Outlook.",
        };
      }
      return {
        kind: "download",
        filename,
        downloadUrl,
        reason: unpreviewableReason(filename),
      };
    }

    if (WORD_EXTS.has(ext)) {
      // A .docx is a ZIP holding word/document.xml. Pulling the text out means
      // an emailed proposal or a distributor quote can be read here instead of
      // hitting a dead end, without adding a dependency.
      const { extractDocxText } = await import("@/server/docxText");
      const text = extractDocxText(buf);
      if (text && text.trim().length > 0) {
        return {
          kind: "text",
          filename,
          content: text.slice(0, MAX_PREVIEW_TEXT_CHARS),
          truncated: text.length > MAX_PREVIEW_TEXT_CHARS,
          note: "Text extracted from the Word document — images, tables and formatting are not shown. Download it to see the original layout.",
        };
      }
      return {
        kind: "download",
        filename,
        downloadUrl,
        reason:
          "This Word document has no readable text (it may be scanned images, or protected). Download it to open in Word.",
      };
    }

    // Anything else: the bytes are fine, the browser just can't show them.
    return {
      kind: "download",
      filename,
      downloadUrl,
      reason: unpreviewableReason(filename),
    };
  } catch (err) {
    return {
      kind: "unavailable",
      filename,
      reason: `Could not load file: ${err instanceof Error ? err.message : "unknown error"}`,
    };
  }
}
