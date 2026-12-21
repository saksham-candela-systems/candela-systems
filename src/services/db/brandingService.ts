/**
 * src/services/db/brandingService.ts
 *
 * Uploading, reading and removing the images the documents carry.
 *
 * Bytes go through `storeUploadedFile` — the same helper every document
 * upload uses (`fileService.ts`) — so a storage failure is a loud, explained
 * failure instead of a row pointing at nothing, which is the bug the header of
 * `@/server/storageHealth` exists to describe.
 *
 * Reading is BY ROLE, never by a key from the browser: the caller says
 * "header_logo" and the key comes out of the database. A key parameter here
 * would be an unauthenticated read of any object in the bucket (see
 * `@/server/uploadKeys` for the same problem solved the other way, where a key
 * genuinely is the reference).
 */

import { createServerFn } from "@tanstack/react-start";

/** What the Settings card and the renderers need to know about an asset. */
export type BrandingAssetInfo = {
  role: string;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  uploadedAt: string;
};

export type BrandingAssetBytes =
  | ({ available: true; base64: string; dataUrl: string } & BrandingAssetInfo)
  | { available: false; reason: string };

const BRANDING_PREFIX = "branding";

/** Metadata for every configured asset — no bytes, so it stays cheap. */
export const listBrandingAssets = createServerFn({ method: "GET" }).handler(
  async (): Promise<BrandingAssetInfo[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { brandingAssets } = await import("@/server/db/schema");
    const { desc } = await import("drizzle-orm");
    const db = await getDb();
    const rows = await db
      .select()
      .from(brandingAssets)
      .orderBy(desc(brandingAssets.uploadedAt));

    // One current asset per role; an older row for the same role can only
    // exist if a delete failed halfway, and the newest is the truth.
    const seen = new Set<string>();
    const out: BrandingAssetInfo[] = [];
    for (const row of rows) {
      if (seen.has(row.role)) continue;
      seen.add(row.role);
      out.push({
        role: row.role,
        filename: row.filename,
        mimeType: row.mimeType,
        width: row.width,
        height: row.height,
        uploadedAt: row.uploadedAt.toISOString(),
      });
    }
    return out;
  },
);

/**
 * The image itself, base64 + a ready-to-use data URL.
 *
 * Used by the on-screen header and, once per page load, by the PDF builder —
 * which is why it returns bytes rather than a presigned URL: jsPDF needs the
 * data inline, and one fetch then serves both.
 *
 * Never throws. A missing asset, missing storage or a failed download all
 * come back as `available: false` with a reason, because a logo that can't be
 * loaded must not stop a quote from being downloaded.
 */
export const getBrandingAssetBytes = createServerFn({ method: "GET" })
  .inputValidator((role: string) => role)
  .handler(async ({ data: role }): Promise<BrandingAssetBytes> => {
    const { getDb } = await import("@/server/dbHandle");
    const { brandingAssets } = await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();

    const [row] = await db
      .select()
      .from(brandingAssets)
      .where(eq(brandingAssets.role, role))
      .orderBy(desc(brandingAssets.uploadedAt))
      .limit(1);

    if (!row) {
      return { available: false, reason: "No image is configured for this." };
    }

    try {
      const { downloadFile } = await import("@/server/s3/client");
      const raw = await downloadFile(row.s3Key);
      if (!raw) {
        return {
          available: false,
          reason: "The image is missing from storage.",
        };
      }
      // Wrap before encoding — a Uint8Array's own toString("base64")
      // silently produces a comma-joined byte list.
      const base64 = Buffer.from(raw).toString("base64");
      return {
        available: true,
        base64,
        dataUrl: `data:${row.mimeType};base64,${base64}`,
        role: row.role,
        filename: row.filename,
        mimeType: row.mimeType,
        width: row.width,
        height: row.height,
        uploadedAt: row.uploadedAt.toISOString(),
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(`[branding] could not load "${row.s3Key}": ${detail}`);
      return {
        available: false,
        reason: `Could not load the image: ${detail}`,
      };
    }
  });

/**
 * Replaces the image for a role.
 *
 * Order matters: validate, store the bytes, then write the row, then delete
 * the object the old row pointed at. A failed store aborts before anything
 * changes, and a failed cleanup of the old object leaves a harmless extra
 * file rather than a live row pointing at a deleted one.
 */
export const uploadBrandingAsset = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      role: string;
      base64: string;
      filename: string;
      mimeType: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("change the company branding");
    const { checkBrandingUpload } = await import("@/lib/brandingAssets");
    const buffer = Buffer.from(data.base64, "base64");

    const check = checkBrandingUpload({
      mimeType: data.mimeType,
      filename: data.filename,
      size: buffer.length,
    });
    if (!check.ok) {
      // Nothing is stored and nothing is recorded — the caller shows this
      // sentence as it is.
      throw new Error(check.message);
    }

    const { getDb } = await import("@/server/dbHandle");
    const { brandingAssets } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const { imageSize } = await import("@/server/imageSize");
    const { storeUploadedFile } = await import("@/server/storageHealth");
    const db = await getDb();

    const role = data.role.trim().slice(0, 64) || "header_logo";
    const safeName =
      data.filename.replace(/[^\w.\- ]+/g, "_").slice(-80) || "logo";
    const key = `${BRANDING_PREFIX}/${role}-${Date.now()}-${safeName}`;

    const s3Key = await storeUploadedFile(
      key,
      buffer,
      data.mimeType,
      "uploadBrandingAsset",
    );

    // Measured from the bytes, so no renderer ever guesses the aspect ratio.
    const size = imageSize(buffer, data.mimeType);

    const previous = await db
      .select()
      .from(brandingAssets)
      .where(eq(brandingAssets.role, role));

    const [row] = await db
      .insert(brandingAssets)
      .values({
        role,
        s3Key,
        filename: safeName,
        mimeType: data.mimeType,
        width: size.width,
        height: size.height,
      })
      .returning();

    // Replacing means replacing: the previous rows and their objects go.
    for (const old of previous) {
      await db.delete(brandingAssets).where(eq(brandingAssets.id, old.id));
      await removeObject(old.s3Key);
    }

    return {
      role: row.role,
      filename: row.filename,
      mimeType: row.mimeType,
      width: row.width,
      height: row.height,
      uploadedAt: row.uploadedAt.toISOString(),
    } satisfies BrandingAssetInfo;
  });

/** Removes the image for a role, and the object behind it. */
export const clearBrandingAsset = createServerFn({ method: "POST" })
  .inputValidator((input: { role: string }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("change the company branding");
    const { getDb } = await import("@/server/dbHandle");
    const { brandingAssets } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const rows = await db
      .select()
      .from(brandingAssets)
      .where(eq(brandingAssets.role, data.role));

    for (const row of rows) {
      await db.delete(brandingAssets).where(eq(brandingAssets.id, row.id));
      await removeObject(row.s3Key);
    }
    return { removed: rows.length };
  });

/**
 * Best-effort delete of a stored object.
 *
 * A failure here is logged and swallowed on purpose: the row is already gone,
 * so the asset is no longer printed, and an S3 hiccup must not turn "remove
 * the logo" into an error the user can't act on.
 */
async function removeObject(key: string) {
  try {
    const { deleteFile } = await import("@/server/s3/client");
    await deleteFile(key);
  } catch (err) {
    console.error(
      `[branding] could not delete "${key}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
