/**
 * src/server/uploadKeys.ts
 *
 * Deciding whether the caller is allowed to read a given storage key.
 *
 * Several things now address a document by its S3 key rather than by a
 * `files.id` — the AI reader, the analysis queue, and preview/download for an
 * intake form's attachments, which exist inside a draft's JSON payload and have
 * no `files` row at all. A key arriving from the browser is untrusted input, so
 * every one of those paths has to answer the same question, the same way:
 * *is this actually one of our uploads, and is it still attached to something?*
 *
 * Without this check, a key parameter would be an unauthenticated read of any
 * object in the bucket.
 *
 * Server-only (it imports the DB), and a plain function rather than a server
 * function — see the header of `@/server/documentReader` for why that matters.
 */

export type UploadKeyCheck =
  | { ok: true; fileId: number | null; filename: string }
  | { ok: false; reason: string; filename: string };

/**
 * The document's real name, recovered from its storage key.
 *
 * Keys are written as `uploads/<folder>/<timestamp>-<index>-<filename>` (the
 * timestamp and index keep two files uploaded in the same millisecond from
 * overwriting each other). That prefix is plumbing, and showing it — as
 * `1788433362475-0-audit.csv` — in a preview title or a saved download is
 * just noise.
 *
 * Only this app's own prefix shape is stripped, and only the prefix: the rest
 * of the name, including any dashes in it, is left exactly as uploaded.
 */
export function filenameFromKey(s3Key: string): string {
  // `||` not `??`: a key ending in "/" splits to an empty string, not undefined.
  const base = s3Key.split("/").pop() || "file";
  // A millisecond epoch is 13 digits; require at least 10 so an ordinary name
  // that merely starts with a number isn't mangled.
  const stripped = base.replace(/^\d{10,}-(?:\d{1,3}-)?/, "");
  return stripped || base;
}

export async function checkUploadKey(s3Key: unknown): Promise<UploadKeyCheck> {
  const key = typeof s3Key === "string" ? s3Key : "";
  const filename = filenameFromKey(key);

  // Shape first: our uploads all live under `uploads/`, and `..` is the only
  // way a key could climb out of that prefix.
  if (!key || !key.startsWith("uploads/") || key.includes("..")) {
    return { ok: false, reason: "That file reference isn't valid.", filename };
  }

  const { getDb } = await import("@/lib/db");
  const { files, projectDrafts } = await import("@/server/db/schema");
  const { eq, like } = await import("drizzle-orm");
  const db = await getDb();

  const [asFileRow] = await db
    .select({ id: files.id, filename: files.filename })
    .from(files)
    .where(eq(files.s3Key, key))
    .limit(1);
  if (asFileRow) {
    return { ok: true, fileId: asFileRow.id, filename: asFileRow.filename };
  }

  // Lumen originals have their own table: readable once linked to a form
  // draft or project (like those documents), never while still private to
  // the person who uploaded them.
  const { lumenDraftAttachments } = await import("@/server/db/schema");
  const [lumen] = await db
    .select()
    .from(lumenDraftAttachments)
    .where(eq(lumenDraftAttachments.s3Key, key))
    .limit(1);
  if (lumen) {
    if (!lumen.removedAt && (lumen.draftId != null || lumen.projectId != null))
      return { ok: true, fileId: null, filename: lumen.filename };
    return {
      ok: false,
      reason: "That file is private or no longer attached.",
      filename,
    };
  }

  // A draft holds its attachments inside its JSON payload, so there is no row
  // to join against — the key itself is the reference.
  const [asDraft] = await db
    .select({ id: projectDrafts.id })
    .from(projectDrafts)
    .where(like(projectDrafts.payload, `%${key}%`))
    .limit(1);
  if (asDraft) return { ok: true, fileId: null, filename };

  return {
    ok: false,
    reason: "That file is no longer attached to a project or draft.",
    filename,
  };
}
