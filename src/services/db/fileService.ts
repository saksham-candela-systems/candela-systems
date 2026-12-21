/**
 * src/services/db/fileService.ts
 *
 * File CRUD + S3 upload + file preview engine.
 * Preview supports: xlsx/xls/csv → parsed table, pdf/image → presigned URL,
 * txt/md → raw text. Falls back gracefully when S3 is not configured.
 */

import { createServerFn } from "@tanstack/react-start";
import type { NewFile } from "@/server/db/schema";

// ─────────────────────────────────────────────────────────────────────────────
// Preview result types (serializable over the wire)
// ─────────────────────────────────────────────────────────────────────────────

// Types and caps live in their own pure module — see `@/lib/filePreviewTypes`.
// Re-exported here so every existing import keeps working unchanged.
export type {
  FilePreviewResult,
  SheetData,
} from "@/lib/filePreviewTypes";
import type { FilePreviewResult } from "@/lib/filePreviewTypes";
export {
  MAX_PREVIEW_COLS,
  MAX_PREVIEW_ROWS,
} from "@/lib/filePreviewTypes";

export type FileDownloadResult =
  | { available: true; filename: string; url: string }
  | { available: false; filename: string; reason: string };

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

// Extension → kind/MIME decisions live in one shared module so the preview,
// the byte-streaming route and the modal can't disagree about what a file is.
import { mimeTypeForFilename as mimeFor } from "@/lib/fileTypes";

/** Same-origin byte stream — see `src/routes/api.files.$id.tsx`. */
function fileStreamUrl(id: number, download = false): string {
  return `/api/files/${id}${download ? "?download=1" : ""}`;
}

/**
 * Same, for a document that has no `files` row yet (a draft's attachment) —
 * see `src/routes/api.file-bytes.tsx`.
 */
function keyStreamUrl(s3Key: string, download: boolean): string {
  const q = new URLSearchParams({ key: s3Key });
  if (download) q.set("download", "1");
  return `/api/file-bytes?${q.toString()}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// File row type returned by list queries
// ─────────────────────────────────────────────────────────────────────────────

export type FileRow = {
  id: number;
  filename: string;
  type: "audit" | "esco";
  /** Drawing-takeoff role; null for lighting documents. */
  purpose?:
    | "drawing"
    | "estimate_template"
    | "rate_source"
    | "specification"
    | null;
  size: number;
  s3Key: string | null;
  uploadedAt: Date;
  projectId: number | null;
  projectName: string | null;
  projectCustomer: string | null;
};

// ─────────────────────────────────────────────────────────────────────────────
// Queries
// ─────────────────────────────────────────────────────────────────────────────

export const listAllFiles = createServerFn({ method: "GET" }).handler(
  async (): Promise<FileRow[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { files, projects } = await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();

    const rows = await db
      .select({
        id: files.id,
        filename: files.filename,
        type: files.type,
        size: files.size,
        s3Key: files.s3Key,
        uploadedAt: files.uploadedAt,
        projectId: files.projectId,
        projectName: projects.name,
        projectCustomer: projects.customer,
      })
      .from(files)
      .leftJoin(projects, eq(files.projectId, projects.id))
      .orderBy(desc(files.uploadedAt));

    return rows as FileRow[];
  },
);

export const listFilesByProject = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<FileRow[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { files, projects } = await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();

    const rows = await db
      .select({
        id: files.id,
        filename: files.filename,
        type: files.type,
        purpose: files.purpose,
        size: files.size,
        s3Key: files.s3Key,
        uploadedAt: files.uploadedAt,
        projectId: files.projectId,
        projectName: projects.name,
        projectCustomer: projects.customer,
      })
      .from(files)
      .leftJoin(projects, eq(files.projectId, projects.id))
      .where(eq(files.projectId, projectId))
      .orderBy(desc(files.uploadedAt));

    return rows as FileRow[];
  });

// ─────────────────────────────────────────────────────────────────────────────
// Upload — saves to S3 (if configured) and records metadata in DB
// ─────────────────────────────────────────────────────────────────────────────

export const uploadAuditFile = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number | null;
      filename: string;
      type: "audit" | "esco";
      base64: string;
      mimeType: string;
      /**
       * Drawing-takeoff role. When set, the lighting-audit auto-reader is NOT
       * queued — engineering drawings and estimate templates are read by the
       * takeoff pipeline, not the audit parser.
       */
      purpose?:
        | "drawing"
        | "estimate_template"
        | "rate_source"
        | "specification";
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("attach documents");
    if (data.purpose) {
      const ext = data.filename.split(".").pop()?.toLowerCase() ?? "";
      const ok =
        data.purpose === "drawing"
          ? ext === "pdf"
          : data.purpose === "specification"
            ? ["pdf", "docx", "txt"].includes(ext)
            : ["xlsx", "xls", "ods"].includes(ext);
      if (!ok) {
        throw new Error(
          data.purpose === "drawing"
            ? "Engineering drawings must be PDF files."
            : data.purpose === "specification"
              ? "Specifications must be PDF, Word or text files."
              : "Estimate templates and rate sources must be .xlsx, .xls or .ods workbooks.",
        );
      }
      // Base64 of 40 MB — drawings are capped at 30 MB by the takeoff reader.
      if (data.base64.length > 56_000_000) {
        throw new Error("That file is larger than 40 MB.");
      }
    }

    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const db = await getDb();

    // Decode the file
    const buffer = Buffer.from(data.base64, "base64");
    const size = buffer.length;

    /**
     * Store the bytes FIRST, and let a failure abort the whole upload.
     *
     * This used to swallow the error and insert the row anyway, which is how
     * a document ends up listed but permanently un-openable — see the header
     * of `@/server/storageHealth`.
     */
    const { storeUploadedFile } = await import("@/server/storageHealth");
    const folder = data.projectId ?? "unassigned";
    const s3Key = await storeUploadedFile(
      `uploads/${folder}/${Date.now()}-${data.filename}`,
      buffer,
      data.mimeType,
      "uploadAuditFile",
    );

    const newFile: NewFile = {
      projectId: data.projectId,
      filename: data.filename,
      type: data.type,
      size,
      s3Key,
      purpose: data.purpose ?? null,
    };

    const [row] = await db.insert(files).values(newFile).returning();
    if (data.purpose) return row;

    // Queue it for reading if the workspace has asked for that. No-ops when
    // the setting is off, and never fails the upload.
    const { autoQueueAnalysis } = await import("@/server/analysisQueue");
    const { getCurrentUser } = await import("@/server/currentUser");
    const user = await getCurrentUser();
    await autoQueueAnalysis(
      [
        {
          s3Key: row.s3Key,
          filename: row.filename,
          projectId: row.projectId,
          fileId: row.id,
        },
      ],
      user.ownerKey,
      user.name,
    );

    return row;
  });

/**
 * Attaches content to a file row that has none.
 *
 * There is a real population of these: rows created back when an upload
 * silently failed (see `@/server/storageHealth`). Delete-and-re-upload would
 * work, but it loses the row's place in the project, its type and its original
 * date — and on a quote that has already been reviewed, that matters. This
 * fills in the existing row instead.
 *
 * Refuses a row that already has content, so it can't be used to quietly swap
 * one document for another.
 */
export const reattachFileContent = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      id: number;
      filename: string;
      base64: string;
      mimeType: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("re-attach a document");

    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [file] = await db.select().from(files).where(eq(files.id, data.id));
    if (!file) throw new Error("That document no longer exists.");
    if (file.s3Key) {
      throw new Error(
        "That document already has its content stored. Delete it and upload again if you want to replace it.",
      );
    }

    const buffer = Buffer.from(data.base64, "base64");
    const { storeUploadedFile } = await import("@/server/storageHealth");
    const folder = file.projectId ?? "unassigned";
    const s3Key = await storeUploadedFile(
      `uploads/${folder}/${Date.now()}-${data.filename}`,
      buffer,
      data.mimeType,
      "reattachFileContent",
    );

    // The filename is updated too: someone re-attaching is likely picking the
    // same document off their machine, and its name there is the honest one.
    const [row] = await db
      .update(files)
      .set({ s3Key, size: buffer.length, filename: data.filename })
      .where(eq(files.id, data.id))
      .returning();
    return row;
  });

// ─────────────────────────────────────────────────────────────────────────────
// Fetch bytes for AI parsing — lets the New Quote wizard build a quote from a
// file already sitting in Audits & Files, instead of only a freshly-dropped
// upload.
// ─────────────────────────────────────────────────────────────────────────────

export type FileBytesForParsing =
  | { available: true; base64: string; filename: string; mimeType: string }
  | { available: false; filename: string; reason: string };

export const getFileBytesForParsing = createServerFn({ method: "GET" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }): Promise<FileBytesForParsing> => {
    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [file] = await db.select().from(files).where(eq(files.id, id));
    if (!file) {
      return {
        available: false,
        filename: "unknown",
        reason: "File not found.",
      };
    }
    if (!file.s3Key) {
      return {
        available: false,
        filename: file.filename,
        reason:
          "File content is not stored (S3 was not configured at upload time).",
      };
    }

    try {
      const { downloadFile } = await import("@/server/s3/client");
      // downloadFile() returns a Uint8Array, NOT a Node Buffer — calling
      // .toString("base64") directly on a plain Uint8Array silently ignores
      // the encoding argument and produces garbage (a comma-joined list of
      // byte values), not a real base64 string. Always wrap with Buffer.from()
      // first. (Found by end-to-end testing against real uploaded files.)
      const raw = await downloadFile(file.s3Key);
      if (!raw) {
        return {
          available: false,
          filename: file.filename,
          reason: "File content is empty or missing in storage.",
        };
      }
      const buf = Buffer.from(raw);
      return {
        available: true,
        base64: buf.toString("base64"),
        filename: file.filename,
        mimeType: mimeFor(file.filename),
      };
    } catch (err) {
      return {
        available: false,
        filename: file.filename,
        reason: `Could not load file: ${err instanceof Error ? err.message : "unknown error"}`,
      };
    }
  });

/**
 * Bytes of an already-stored upload, addressed by its S3 key.
 *
 * Needed because a draft's attachments are uploaded (and removed from the
 * browser's File list) by the intake form's auto-save before they are `files`
 * rows — so `getFileBytesForParsing`, which takes a row id, can't reach them.
 * Without this, attaching a document and then having it auto-saved would make it
 * unreadable by the document reader, which is exactly when someone would use it.
 *
 * The key comes from the client, so it is validated rather than trusted: it must
 * be an `uploads/` key with no traversal, and it must actually be referenced by
 * a `files` row or by a saved draft. That keeps this from becoming a way to read
 * arbitrary objects out of the bucket.
 */
export const getStoredFileBytes = createServerFn({ method: "GET" })
  .inputValidator((s3Key: string) => s3Key)
  .handler(async ({ data: s3Key }): Promise<FileBytesForParsing> => {
    // The key is caller-supplied, so it goes through the same check as every
    // other key-addressed path — see `@/server/uploadKeys`.
    const { checkUploadKey } = await import("@/server/uploadKeys");
    const check = await checkUploadKey(s3Key);
    if (!check.ok) {
      return {
        available: false,
        filename: check.filename,
        reason: check.reason,
      };
    }

    try {
      const { downloadFile } = await import("@/server/s3/client");
      const raw = await downloadFile(s3Key);
      if (!raw) {
        return {
          available: false,
          filename: check.filename,
          reason: "File content is empty or missing in storage.",
        };
      }
      return {
        available: true,
        // downloadFile() returns a Uint8Array — wrap it, or .toString("base64")
        // silently produces a comma-joined byte list instead of base64.
        base64: Buffer.from(raw).toString("base64"),
        filename: check.filename,
        mimeType: mimeFor(check.filename),
      };
    } catch (err) {
      return {
        available: false,
        filename: check.filename,
        reason: `Could not load file: ${err instanceof Error ? err.message : "unknown error"}`,
      };
    }
  });

// ─────────────────────────────────────────────────────────────────────────────
// Delete
// ─────────────────────────────────────────────────────────────────────────────

export const deleteAuditFile = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("delete documents");

    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    // Fetch s3Key before deleting so we can clean up S3
    const [file] = await db.select().from(files).where(eq(files.id, id));
    if (file?.s3Key) {
      try {
        const { deleteFile } = await import("@/server/s3/client");
        await deleteFile(file.s3Key);
      } catch (err) {
        // Best-effort: the row goes either way, but a leftover object should
        // be findable — the storage check on /audits reports it as unused.
        console.error(
          `[storage] deleteAuditFile: could not remove "${file.s3Key}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    /**
     * The document's analysis goes with it.
     *
     * Left behind, those rows keep reporting on a file that no longer exists —
     * "Couldn't read: file missing in storage" against a document nobody can
     * find. Done before the row is deleted so `fileId` still resolves.
     */
    const { analysisJobs } = await import("@/server/db/schema");
    const { or } = await import("drizzle-orm");
    await db
      .delete(analysisJobs)
      .where(
        file?.s3Key
          ? or(eq(analysisJobs.fileId, id), eq(analysisJobs.s3Key, file.s3Key))
          : eq(analysisJobs.fileId, id),
      );

    await db.delete(files).where(eq(files.id, id));
  });

// ─────────────────────────────────────────────────────────────────────────────
// Preview — fetches file from S3 and dispatches to the right renderer
// ─────────────────────────────────────────────────────────────────────────────

export const getFilePreview = createServerFn({ method: "GET" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }): Promise<FilePreviewResult> => {
    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [file] = await db.select().from(files).where(eq(files.id, id));
    if (!file) {
      return {
        kind: "unavailable",
        filename: "unknown",
        reason: "File not found.",
      };
    }
    if (!file.s3Key) {
      return {
        kind: "unavailable",
        filename: file.filename,
        reason:
          "File content is not stored (S3 not configured at upload time).",
      };
    }

    const { buildFilePreview } = await import("@/server/filePreview");
    const key = file.s3Key;
    return buildFilePreview({
      filename: file.filename,
      streamUrl: fileStreamUrl(id),
      downloadUrl: fileStreamUrl(id, true),
      loadBytes: async () => {
        const { downloadFile } = await import("@/server/s3/client");
        return downloadFile(key);
      },
    });
  });

/**
 * Preview a document by its storage key rather than a `files.id`.
 *
 * Exists because an intake form's attachments have no `files` row — they live
 * inside a draft's JSON payload — so until now the one place you could not
 * preview a document you had just attached was the form you attached it to.
 *
 * The key comes from the browser, so it is validated exactly like every other
 * key-addressed path (`@/server/uploadKeys`): it must be one of our uploads and
 * still be referenced by a project or a draft.
 */
export const getFilePreviewByKey = createServerFn({ method: "GET" })
  .inputValidator((s3Key: string) => s3Key)
  .handler(async ({ data: s3Key }): Promise<FilePreviewResult> => {
    const { checkUploadKey } = await import("@/server/uploadKeys");
    const check = await checkUploadKey(s3Key);
    if (!check.ok) {
      return {
        kind: "unavailable",
        filename: check.filename,
        reason: check.reason,
      };
    }

    const { buildFilePreview } = await import("@/server/filePreview");
    // A document that DOES have a files row streams through the id route, so
    // PDFs and images behave identically wherever they're opened from.
    const streamUrl =
      check.fileId != null
        ? fileStreamUrl(check.fileId)
        : keyStreamUrl(s3Key, false);
    const downloadUrl =
      check.fileId != null
        ? fileStreamUrl(check.fileId, true)
        : keyStreamUrl(s3Key, true);

    return buildFilePreview({
      filename: check.filename,
      streamUrl,
      downloadUrl,
      loadBytes: async () => {
        const { downloadFile } = await import("@/server/s3/client");
        return downloadFile(s3Key);
      },
    });
  });

/** Download URL for a document addressed by key — see `getFilePreviewByKey`. */
export const getFileDownloadUrlByKey = createServerFn({ method: "GET" })
  .inputValidator((s3Key: string) => s3Key)
  .handler(async ({ data: s3Key }): Promise<FileDownloadResult> => {
    const { checkUploadKey } = await import("@/server/uploadKeys");
    const check = await checkUploadKey(s3Key);
    if (!check.ok) {
      return {
        available: false,
        filename: check.filename,
        reason: check.reason,
      };
    }
    return {
      available: true,
      filename: check.filename,
      url:
        check.fileId != null
          ? fileStreamUrl(check.fileId, true)
          : keyStreamUrl(s3Key, true),
    };
  });

// ─────────────────────────────────────────────────────────────────────────────
// Download — always returns a raw presigned URL for the file's ORIGINAL bytes,
// regardless of extension. Unlike getFilePreview (which parses spreadsheets
// into table data, decodes text into a string, etc.), this never transforms
// the content — so the user always downloads the exact file they uploaded,
// in its original format/extension (xlsx stays xlsx, csv stays csv, etc.).
// ─────────────────────────────────────────────────────────────────────────────

export const getFileDownloadUrl = createServerFn({ method: "GET" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }): Promise<FileDownloadResult> => {
    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [file] = await db.select().from(files).where(eq(files.id, id));
    if (!file) {
      return {
        available: false,
        filename: "unknown",
        reason: "File not found.",
      };
    }

    if (!file.s3Key) {
      return {
        available: false,
        filename: file.filename,
        reason:
          "File content is not stored (S3 was not configured at upload time).",
      };
    }

    // Served through this app (`/api/files/:id?download=1`) rather than a
    // presigned S3 link. A presigned URL is cross-origin, where the browser
    // ignores the `download` attribute — so every download was saved under the
    // S3 key's basename (`1787…-0-Site Audit.csv`) instead of the real filename.
    // The route sets Content-Disposition, which fixes the name properly, and
    // returns the bytes untouched.
    return {
      available: true,
      filename: file.filename,
      url: fileStreamUrl(file.id, true),
    };
  });
