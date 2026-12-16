/**
 * src/components/FilePreviewModal.tsx
 *
 * Shared file preview modal. Dispatches on what the server returns: parsed
 * spreadsheet, PDF, image, text, download-only, or unavailable.
 *
 * Every branch ends in something the user can act on. Previously a failed
 * request rendered an empty modal (no error state at all), a PDF relied on the
 * browser's plugin with no fallback, and a Word document was a dead end — all
 * three read as "preview is broken".
 *
 * Usage:
 *   <FilePreviewModal fileId={selectedId} filename={selectedFilename} onClose={() => setSelectedId(null)} />
 */

import { useState } from "react";
import { DrawingReadPanel } from "@/components/takeoff/drawing-read-panel";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconDownload,
  IconExternalLink,
  IconFile,
  IconLoader2,
  IconRefresh,
} from "@tabler/icons-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FileTypeIcon } from "@/components/documents/file-type-icon";
import {
  getFilePreview,
  getFilePreviewByKey,
  getFileDownloadUrl,
} from "@/services/db/fileService";
import type { FilePreviewResult, SheetData } from "@/services/db/fileService";

// ─────────────────────────────────────────────────────────────────────────────
// Spreadsheet renderer — table with sheet tabs
// ─────────────────────────────────────────────────────────────────────────────

function SpreadsheetView({
  sheets,
  note,
}: {
  sheets: SheetData[];
  note?: string;
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  const sheet = sheets[activeIdx] ?? sheets[0];
  if (!sheet)
    return (
      <p className="p-4 text-sm text-muted-foreground">Empty spreadsheet.</p>
    );

  const shownRows = sheet.rows.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {sheets.length > 1 && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b px-4 pt-3">
          {sheets.map((s, i) => (
            <button
              key={s.name}
              type="button"
              onClick={() => setActiveIdx(i)}
              className={cn(
                "rounded-t-md border-x border-t px-3 py-1.5 text-xs font-medium transition-colors",
                i === activeIdx
                  ? "-mb-px border-border bg-card text-foreground"
                  : "border-transparent bg-muted/40 text-muted-foreground hover:text-foreground",
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}

      {(note || sheet.truncated) && (
        <div className="flex shrink-0 items-start gap-2 border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {note}
            {note && sheet.truncated ? " " : ""}
            {sheet.truncated &&
              `Showing the first ${shownRows.toLocaleString()} of ${sheet.totalRows.toLocaleString()} rows${
                sheet.totalCols > sheet.headers.length
                  ? ` and ${sheet.headers.length} of ${sheet.totalCols} columns`
                  : ""
              }. Download the file to see everything.`}
          </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-max min-w-full border-collapse text-xs">
          {sheet.headers.length > 0 && (
            <thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur-sm">
              <tr>
                <th className="w-10 border-r border-b border-border px-2 py-2 text-right font-normal text-muted-foreground/50" />
                {sheet.headers.map((h, i) => (
                  <th
                    // biome-ignore lint/suspicious/noArrayIndexKey: a spreadsheet grid has no stable ids and never reorders — column position IS the identity, and header text repeats in real exports.
                    key={`col-${i}`}
                    className="border-r border-b border-border px-3 py-2 text-left font-semibold whitespace-nowrap text-foreground"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {sheet.rows.map((row, ri) => (
              <tr
                // biome-ignore lint/suspicious/noArrayIndexKey: row position is the identity of a spreadsheet row; the grid is read-only.
                key={`row-${ri}`}
                className="transition-colors even:bg-muted/20 hover:bg-muted/40"
              >
                <td className="border-r border-border px-2 py-1.5 text-right text-[10px] text-muted-foreground/40 select-none">
                  {ri + 1}
                </td>
                {row.map((cell, ci) => (
                  <td
                    // biome-ignore lint/suspicious/noArrayIndexKey: cell position is the identity of a spreadsheet cell.
                    key={`cell-${ri}-${ci}`}
                    className="max-w-[420px] truncate border-r border-border/50 px-3 py-1.5 text-foreground/80"
                    title={cell.length > 60 ? cell : undefined}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PDF renderer
//
// The bytes are served from this app's own origin with the right Content-Type
// (see `src/routes/api.files.$id.tsx`), so a plain <iframe> can render them.
// A cross-origin presigned URL could not: the platform embeds this app in a
// restricted frame where the browser's PDF viewer is unavailable, which is what
// produced the blank "Couldn't load plugin" panel.
//
// Even so, a PDF viewer is never guaranteed, so "Open in new tab" is always
// offered — a top-level tab has no such restriction.
// ─────────────────────────────────────────────────────────────────────────────

function PdfView({
  url,
  downloadUrl,
  filename,
}: {
  url: string;
  downloadUrl: string;
  filename: string;
}) {
  // Set when the iframe itself reports it can't load the document, so the user
  // gets an explanation instead of an unexplained empty panel.
  const [failed, setFailed] = useState(false);

  return (
    <div className="flex h-full flex-col">
      {failed ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <IconFile className="size-12 text-muted-foreground/40" />
          <div className="space-y-1">
            <p className="text-sm font-medium">
              This browser can't display the PDF here
            </p>
            <p className="max-w-sm text-xs text-muted-foreground">
              Open it in a new tab or download it — the file itself is fine.
            </p>
          </div>
        </div>
      ) : (
        <iframe
          src={url}
          title={`Preview of ${filename}`}
          className="min-h-0 w-full flex-1 border-0 bg-muted/20"
          onError={() => setFailed(true)}
        />
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2">
        <p className="text-xs text-muted-foreground">
          Not displaying? Open it in a new tab.
        </p>
        <div className="flex items-center gap-3">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
          >
            <IconExternalLink className="size-3.5" />
            Open in new tab
          </a>
          <a
            href={downloadUrl}
            download={filename}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
          >
            <IconDownload className="size-3.5" />
            Download PDF
          </a>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Image renderer
// ─────────────────────────────────────────────────────────────────────────────

function ImageView({ url, filename }: { url: string; filename: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <PreviewMessage
        title="This image couldn't be displayed"
        description="The file may be corrupt or in a format this browser doesn't support. Download it to open it elsewhere."
      />
    );
  }
  return (
    <div className="flex h-full items-center justify-center bg-muted/20 p-4">
      <img
        src={url}
        alt={`Preview of ${filename}`}
        className="max-h-full max-w-full rounded object-contain"
        onError={() => setBroken(true)}
      />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Plain text renderer
// ─────────────────────────────────────────────────────────────────────────────

function TextView({
  content,
  truncated,
  note,
}: {
  content: string;
  truncated: boolean;
  note?: string;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {(note || truncated) && (
        <div className="flex shrink-0 items-start gap-2 border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {note}
            {note && truncated ? " " : ""}
            {truncated &&
              "Only the beginning of this file is shown. Download it to read all of it."}
          </span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground/80">
          {content}
        </pre>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared message panel
// ─────────────────────────────────────────────────────────────────────────────

function PreviewMessage({
  title,
  description,
  children,
  tone = "info",
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
  tone?: "info" | "error";
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      {tone === "error" ? (
        <IconAlertCircle className="size-10 text-destructive/70" />
      ) : (
        <IconFile className="size-10 text-muted-foreground/40" />
      )}
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Preview content dispatcher
// ─────────────────────────────────────────────────────────────────────────────

function PreviewContent({ result }: { result: FilePreviewResult }) {
  switch (result.kind) {
    case "spreadsheet":
      return <SpreadsheetView sheets={result.sheets} note={result.note} />;
    case "pdf":
      return (
        <PdfView
          url={result.url}
          downloadUrl={result.downloadUrl}
          filename={result.filename}
        />
      );
    case "image":
      return <ImageView url={result.url} filename={result.filename} />;
    case "text":
      return (
        <TextView
          content={result.content}
          truncated={result.truncated}
          note={result.note}
        />
      );
    case "download":
      return (
        <PreviewMessage title={result.filename} description={result.reason}>
          <a
            href={result.downloadUrl}
            download={result.filename}
            className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            <IconDownload className="size-4" />
            Download file
          </a>
        </PreviewMessage>
      );
    default:
      return (
        <PreviewMessage
          tone="error"
          title="This file can't be previewed"
          description={result.reason}
        />
      );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Download button — works for every file kind (spreadsheet/text included),
// fetching the file's original bytes so the download always preserves the
// uploaded extension, regardless of how the preview above rendered it.
// ─────────────────────────────────────────────────────────────────────────────

function DownloadButton({
  fileId,
  fallbackFilename,
}: {
  fileId: number;
  fallbackFilename: string;
}) {
  const [downloading, setDownloading] = useState(false);

  const handleClick = async () => {
    setDownloading(true);
    try {
      const result = await getFileDownloadUrl({ data: fileId });
      if (!result.available) {
        toast.error("Download unavailable", { description: result.reason });
        return;
      }
      const a = document.createElement("a");
      a.href = result.url;
      a.download = result.filename;
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      toast.error("Download failed", {
        description: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={downloading}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
    >
      {downloading ? (
        <IconLoader2 className="size-3.5 animate-spin" />
      ) : (
        <IconDownload className="size-3.5" />
      )}
      Download {fallbackFilename ? `"${fallbackFilename}"` : "file"}
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Modal
// ─────────────────────────────────────────────────────────────────────────────

interface FilePreviewModalProps {
  projectId?: number;
  baseRevision?: number;
  onDrawingApplied?: (result: {
    rowIds: string[];
    sheetRevision: number;
  }) => Promise<void> | void;
  /** The document's `files.id`, when it has one. */
  fileId: number | null;
  /**
   * Storage key, for a document that has no `files` row yet — an intake form's
   * attachments live inside a draft's payload. Used only when `fileId` is null,
   * so every existing caller behaves exactly as before.
   */
  s3Key?: string | null;
  filename?: string;
  onClose: () => void;
}

export function FilePreviewModal({
  projectId,
  baseRevision,
  onDrawingApplied,
  fileId,
  s3Key = null,
  filename,
  onClose,
}: FilePreviewModalProps) {
  const open = fileId !== null || s3Key !== null;

  const {
    data: result,
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["file-preview", fileId, s3Key],
    queryFn: () =>
      fileId !== null
        ? getFilePreview({ data: fileId })
        : getFilePreviewByKey({ data: s3Key as string }),
    enabled: open,
    // A preview is a one-off read of a specific file; a failure should be
    // retried by the user with the visible Try again button rather than
    // silently re-attempted while they stare at a spinner.
    retry: false,
  });

  const displayName = result?.filename ?? filename ?? "File";

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogContent
        className="flex flex-col gap-0 p-0"
        style={{
          width: "min(95vw, 1200px)",
          maxWidth: "min(95vw, 1200px)",
          height: "min(92vh, 900px)",
          maxHeight: "min(92vh, 900px)",
        }}
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2 text-base">
            <FileTypeIcon filename={displayName} className="size-4 shrink-0" />
            <span className="truncate">{displayName}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-auto">
          {open && projectId && displayName.toLowerCase().endsWith(".pdf") && (
            <DrawingReadPanel
              key={`${fileId ?? s3Key}`}
              projectId={projectId}
              baseRevision={baseRevision}
              fileId={fileId ?? undefined}
              s3Key={s3Key ?? undefined}
              onApplied={onDrawingApplied}
            />
          )}
          {isLoading && (
            <div className="flex h-full items-center justify-center gap-2 text-muted-foreground">
              <IconLoader2 className="size-5 animate-spin" />
              <span className="text-sm">Loading preview…</span>
            </div>
          )}

          {/* A thrown server error used to leave this area completely blank. */}
          {isError && (
            <PreviewMessage
              tone="error"
              title="Couldn't load this preview"
              description={
                error instanceof Error && error.message
                  ? error.message
                  : "Something went wrong while reading the file. The file itself is still stored — try again, or download it."
              }
            >
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void refetch()}
                  disabled={isFetching}
                >
                  {isFetching ? (
                    <IconLoader2 className="size-4 animate-spin" />
                  ) : (
                    <IconRefresh className="size-4" />
                  )}
                  Try again
                </Button>
                {fileId !== null && (
                  <a
                    href={`/api/files/${fileId}?download=1`}
                    download={displayName}
                    className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted"
                  >
                    <IconDownload className="size-3.5" />
                    Download instead
                  </a>
                )}
              </div>
            </PreviewMessage>
          )}

          {!isLoading && !isError && result && (
            <div className="h-96">
              <PreviewContent result={result} />
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t px-6 py-3">
          <div>
            {fileId !== null && (
              <DownloadButton fileId={fileId} fallbackFilename={displayName} />
            )}
          </div>
          <Button size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
