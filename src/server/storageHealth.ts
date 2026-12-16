/**
 * src/server/storageHealth.ts
 *
 * Storing an uploaded document, and being honest when that fails.
 *
 * ## The bug this exists to stop
 *
 * Four upload paths each wrapped the S3 write in a bare `catch {}` with the
 * comment "S3 not configured — store metadata only", and carried on inserting
 * the row. The result on production: a 124 KB Outlook email uploaded with no
 * error, a `files` row that looks fine in the table, and Preview / Analyse /
 * Download all disabled forever because `s3Key` is null. Nothing was logged, so
 * there was no way to find out why from the outside.
 *
 * Two rules now:
 *
 *  • **A failed upload is a failed upload.** It throws, the caller surfaces the
 *    real reason, and no row is written. Losing the file with an explanation is
 *    strictly better than "keeping" it in a form that can never be opened.
 *  • **Always log.** Whatever happens, the underlying error reaches the server
 *    log, so the next occurrence is diagnosable rather than guesswork.
 *
 * Server-only, and a plain function — see `@/server/documentReader`.
 */

/** Mirrors the platform's own check in `@/services/capabilitiesService`. */
export function storageConfigured(): boolean {
  return Boolean(
    (process.env.S3_ENDPOINT || process.env.S3_REGION) &&
      process.env.S3_BUCKET &&
      process.env.S3_ACCESS_KEY &&
      process.env.S3_SECRET_KEY &&
      process.env.S3_PREFIX,
  );
}

export class StorageUnavailableError extends Error {
  /** True when storage simply isn't set up, as opposed to set up but failing. */
  readonly notConfigured: boolean;
  constructor(message: string, notConfigured: boolean) {
    super(message);
    this.name = "StorageUnavailableError";
    this.notConfigured = notConfigured;
  }
}

const NOT_CONFIGURED_MESSAGE =
  "File storage isn't set up for this app, so the document itself can't be saved. Ask an admin to enable storage, then upload it again.";

/**
 * Writes a document to storage, or throws with a reason worth showing.
 *
 * @param context Where the upload came from, for the log line only.
 */
export async function storeUploadedFile(
  key: string,
  body: Buffer,
  contentType: string,
  context: string,
): Promise<string> {
  if (!storageConfigured()) {
    console.error(
      `[storage] ${context}: refused "${key}" — storage is not configured (missing S3_* environment).`,
    );
    throw new StorageUnavailableError(NOT_CONFIGURED_MESSAGE, true);
  }

  try {
    const { uploadFile } = await import("@/server/s3/client");
    await uploadFile(key, body, { contentType });
    return key;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // The one line that makes the next production report answerable.
    console.error(
      `[storage] ${context}: failed to store "${key}" (${body.byteLength} bytes): ${detail}`,
    );
    throw new StorageUnavailableError(
      `The file couldn't be saved to storage: ${detail}`,
      false,
    );
  }
}

export type StorageHealth = {
  status: "ok" | "not_configured" | "failing";
  /** One sentence for a person. */
  message: string;
  /** The underlying error, when there is one. */
  detail: string | null;
  bucket: string | null;
  prefix: string | null;
};

/**
 * A real write-read-delete round trip.
 *
 * Checking that the environment variables exist is not the same as checking
 * that uploads work — expired credentials look perfectly configured. The whole
 * point of this is to tell those two cases apart from the outside, which is
 * exactly what couldn't be done when this was first reported.
 */
export async function checkStorageHealth(): Promise<StorageHealth> {
  const bucket = process.env.S3_BUCKET ?? null;
  const prefix = process.env.S3_PREFIX ?? null;

  if (!storageConfigured()) {
    return {
      status: "not_configured",
      message:
        "File storage isn't set up. Documents can be listed but not previewed, downloaded or read.",
      detail: null,
      bucket,
      prefix,
    };
  }

  // Written under `uploads/` so it obeys the same key rules as everything else,
  // and removed immediately afterwards.
  const key = `uploads/.health/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`;
  try {
    const { uploadFile, downloadFile, deleteFile } = await import(
      "@/server/s3/client"
    );
    const payload = Buffer.from("storage health check", "utf-8");
    await uploadFile(key, payload, { contentType: "text/plain" });
    const back = await downloadFile(key);
    await deleteFile(key).catch(() => {
      // A leftover probe file is untidy, not a failure worth reporting.
    });

    if (
      !back ||
      Buffer.from(back).toString("utf-8") !== "storage health check"
    ) {
      return {
        status: "failing",
        message:
          "Storage accepted a test file but read it back wrong. Uploads may not be reliable.",
        detail: "Round-trip mismatch.",
        bucket,
        prefix,
      };
    }
    return {
      status: "ok",
      message: "Storage is working. Uploads can be previewed and downloaded.",
      detail: null,
      bucket,
      prefix,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[storage] health check failed: ${detail}`);
    return {
      status: "failing",
      message:
        "Storage is set up but isn't accepting files right now, so uploads will fail. This is usually expired credentials.",
      detail,
      bucket,
      prefix,
    };
  }
}
