/**
 * src/server/storageReconcile.ts
 *
 * Comparing what the database thinks it has against what is actually in
 * storage.
 *
 * ## Why this exists
 *
 * Uploads used to fail silently and insert a `files` row with no `s3Key` (see
 * `@/server/storageHealth`). Those rows show as "Name only" and can never be
 * opened. The obvious question — *can we get the file back?* — has two very
 * different answers, and until now there was no way to tell which applied:
 *
 *  • **The bytes were never written.** Nothing can recover them; the content
 *    only ever existed in the uploader's browser. It has to be re-uploaded.
 *  • **The bytes ARE in the bucket, just unreferenced.** This is genuinely
 *    possible: a draft uploads its attachments to `uploads/drafts/…` and the
 *    project links them in a second step, so a failure between the two leaves
 *    a real object with no row pointing at it. Same for a write that succeeded
 *    on an internal retry the app didn't record.
 *
 * The only way to know is to list the bucket, so that is what this does.
 * Guessing on the user's behalf — in either direction — would be worse than
 * useless.
 *
 * Listing isn't part of the shared `@/server/s3/client` (upload / download /
 * delete / presign only), so the client is built here from the same
 * environment, and reuses that module's `refreshS3Credentials` so an expired
 * token behaves the same way it does everywhere else.
 */

import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

/** Objects listed per page. The cap exists so one call can't run forever. */
const PAGE_SIZE = 1000;
const MAX_OBJECTS = 5000;

export type StoredObject = {
  /** Key relative to S3_PREFIX, i.e. what the app stores in `files.s3Key`. */
  key: string;
  size: number;
  lastModified: string | null;
};

function buildClient(): S3Client {
  const endpoint = process.env.S3_ENDPOINT;
  return new S3Client({
    region: process.env.S3_REGION ?? "us-east-1",
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY as string,
      secretAccessKey: process.env.S3_SECRET_KEY as string,
      ...(process.env.AWS_SESSION_TOKEN
        ? { sessionToken: process.env.AWS_SESSION_TOKEN }
        : {}),
    },
  });
}

/**
 * Every object under `uploads/`, with the S3_PREFIX stripped so the keys are
 * directly comparable with what the database stores.
 */
export async function listStoredUploads(): Promise<StoredObject[]> {
  const bucket = process.env.S3_BUCKET;
  const prefix = process.env.S3_PREFIX ?? "";
  if (!bucket) return [];

  // Same shape the client uses: S3_PREFIX + relative key.
  const base = prefix ? `${prefix.replace(/\/+$/, "")}/` : "";
  const searchPrefix = `${base}uploads/`;

  const run = async (): Promise<StoredObject[]> => {
    const client = buildClient();
    const out: StoredObject[] = [];
    let token: string | undefined;
    do {
      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: searchPrefix,
          MaxKeys: PAGE_SIZE,
          ContinuationToken: token,
        }),
      );
      for (const o of res.Contents ?? []) {
        if (!o.Key) continue;
        out.push({
          key: o.Key.slice(base.length),
          size: o.Size ?? 0,
          lastModified: o.LastModified
            ? new Date(o.LastModified).toISOString()
            : null,
        });
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token && out.length < MAX_OBJECTS);
    return out;
  };

  try {
    return await run();
  } catch (err) {
    // One retry after a credential refresh, matching the shared client's
    // reactive policy — an expired token is the most likely failure here.
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[storage] list failed (${message}); refreshing and retrying`);
    const { refreshS3Credentials } = await import("@/server/s3/client");
    const refreshed = await refreshS3Credentials();
    if (!refreshed) throw err;
    return run();
  }
}

/**
 * Filenames are compared, not keys.
 *
 * A key carries a `<timestamp>-<index>-` prefix that a dead row never had (the
 * row was written when the upload failed, so no key was ever generated). The
 * filename is the only thing the two sides share.
 */
export function normalizeForMatch(name: string): string {
  return name.trim().toLowerCase();
}

/** The document name inside a storage key, prefix stripped. */
export function filenameOfKey(key: string): string {
  const base = key.split("/").pop() ?? key;
  return base.replace(/^\d{10,}-(?:\d{1,3}-)?/, "") || base;
}
