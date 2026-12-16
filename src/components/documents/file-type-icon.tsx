/**
 * src/components/documents/file-type-icon.tsx
 *
 * Shared file presentation helpers used by every surface that lists uploaded
 * documents (Audits & Files, the file preview modal, the quote page's
 * Documents card). Previously each surface carried its own private copy of
 * this icon switch, which meant a new file type had to be added in several
 * places to look consistent.
 */

import {
  IconFile,
  IconFileSpreadsheet,
  IconFileText,
  IconPhoto,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";

const SPREADSHEET_EXTS = ["xlsx", "xls", "csv"];
const DOC_EXTS = ["pdf", "doc", "docx", "txt", "md"];
const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "svg"];

export function extensionOf(filename: string): string {
  return filename.split(".").pop()?.toLowerCase() ?? "";
}

export function FileTypeIcon({
  filename,
  className,
}: {
  filename: string;
  className?: string;
}) {
  const ext = extensionOf(filename);
  if (SPREADSHEET_EXTS.includes(ext))
    return (
      <IconFileSpreadsheet className={cn("text-emerald-600", className)} />
    );
  if (DOC_EXTS.includes(ext))
    return <IconFileText className={cn("text-red-500", className)} />;
  if (IMAGE_EXTS.includes(ext))
    return <IconPhoto className={cn("text-blue-500", className)} />;
  return <IconFile className={cn("text-muted-foreground", className)} />;
}

/** Human-readable file size. Returns "—" for a zero/unknown size. */
export function fmtFileSize(bytes: number): string {
  if (!bytes) return "—";
  return bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Short date used in every document list. */
export function fmtFileDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
