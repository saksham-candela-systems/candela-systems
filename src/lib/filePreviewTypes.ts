/**
 * src/lib/filePreviewTypes.ts
 *
 * The shape a preview comes back in, and the caps applied to it.
 *
 * Pure types and constants, in their own module so the modal (client), the
 * preview builder (`@/server/filePreview`) and the server functions in
 * `fileService` can all reference them without importing each other. Keeping
 * them in `fileService` would have meant the server-only builder importing a
 * module full of server functions purely to name a type.
 */

export type SheetData = {
  name: string;
  headers: string[];
  rows: string[][];
  /** Data rows in the source sheet, before the preview cap. */
  totalRows: number;
  /** Columns in the source sheet, before the preview cap. */
  totalCols: number;
  /** True when `rows`/`headers` are a capped view of a larger sheet. */
  truncated: boolean;
};

export type FilePreviewResult =
  | {
      kind: "spreadsheet";
      filename: string;
      sheets: SheetData[];
      note?: string;
    }
  /**
   * A PDF, streamed from this app's own origin (`/api/files/:id`) rather than a
   * presigned S3 link — a cross-origin PDF cannot be shown by the browser's
   * viewer inside the platform's embedded frame.
   */
  | { kind: "pdf"; filename: string; url: string; downloadUrl: string }
  | { kind: "image"; filename: string; url: string; downloadUrl: string }
  | {
      kind: "text";
      filename: string;
      content: string;
      truncated: boolean;
      note?: string;
    }
  /** Nothing sensible to render, but the bytes are there to download. */
  | {
      kind: "download";
      filename: string;
      downloadUrl: string;
      reason: string;
    }
  /** Nothing to show and nothing to download either. */
  | { kind: "unavailable"; filename: string; reason: string };

/**
 * Caps for the preview only — never for downloads or AI parsing, which always
 * get the whole file. A real audit workbook can be 1,700 rows across 12 sheets;
 * mounting a DOM cell for every one of them made the modal look frozen, and the
 * point of a preview is to confirm you picked the right file.
 */
export const MAX_PREVIEW_ROWS = 400;
export const MAX_PREVIEW_COLS = 40;
