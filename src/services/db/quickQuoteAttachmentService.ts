/**
 * src/services/db/quickQuoteAttachmentService.ts
 *
 * Quick Quote "Upload photo / scan": store a photo or PDF scan privately and
 * read it with the same document reader the New Project form's Scan uses
 * (`parseAuditFileCore`, behind the same `requireDocumentAi("manual")`
 * switch). Nothing here changes a draft — the reading is returned for review
 * and applied in the browser only when the user clicks Apply, then saved with
 * the draft like any other edit.
 *
 * Access: `requireResearchOwner` (signed in) + an owner-scoped storage folder
 * (`@/server/quickQuoteAttachments`), so one person can never read, re-read
 * or delete another person's attachment.
 */

import { createServerFn } from "@tanstack/react-start";
import type { QuickQuoteAttachment } from "@/lib/quickQuote";
import type { UploadReading } from "@/lib/quickQuoteUpload";

export type UploadAttachmentInput = {
  filename: string;
  mimeType: string;
  base64: string;
};

export const uploadQuickQuoteAttachment = createServerFn({ method: "POST" })
  .inputValidator((input: UploadAttachmentInput) => {
    const filename = String(input?.filename ?? "")
      .trim()
      .slice(0, 200);
    const base64 = String(input?.base64 ?? "");
    if (!filename || !base64)
      throw new Error("Choose a photo or scan to upload.");
    return { filename, mimeType: String(input.mimeType ?? ""), base64 };
  })
  .handler(async ({ data }): Promise<QuickQuoteAttachment> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("upload a photo or scan");
    const { uploadTypeError } = await import("@/lib/quickQuoteUpload");
    const buffer = Buffer.from(data.base64, "base64");
    const problem = uploadTypeError(data.filename, buffer.length);
    if (problem) throw new Error(problem);

    const { quickQuoteKey } = await import("@/server/quickQuoteAttachments");
    const { storeUploadedFile } = await import("@/server/storageHealth");
    const { mimeTypeForFilename } = await import("@/lib/fileTypes");
    const mimeType = data.mimeType || mimeTypeForFilename(data.filename);
    // Throws a readable reason (storage not set up / failing) — the dialog
    // shows it and manual entry stays usable.
    const s3Key = await storeUploadedFile(
      quickQuoteKey(owner.ownerKey, data.filename),
      buffer,
      mimeType,
      "uploadQuickQuoteAttachment",
    );
    const { newId } = await import("@/lib/quickQuote");
    return {
      id: newId("att"),
      s3Key,
      filename: data.filename,
      mimeType,
      size: buffer.length,
      uploadedAt: new Date().toISOString(),
      status: "uploaded",
      error: null,
      result: null,
      appliedAt: null,
    };
  });

export const readQuickQuoteAttachment = createServerFn({ method: "POST" })
  .inputValidator((input: { s3Key: string; filename: string }) => ({
    s3Key: String(input?.s3Key ?? ""),
    filename: String(input?.filename ?? "").slice(0, 200),
  }))
  .handler(async ({ data }): Promise<UploadReading> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("scan a photo or document");
    const { ownsQuickQuoteKey } = await import(
      "@/server/quickQuoteAttachments"
    );
    if (!ownsQuickQuoteKey(owner.ownerKey, data.s3Key)) {
      throw new Error("That attachment isn't one of yours.");
    }
    // The workspace switch for on-demand AI reading — same as the form's Scan.
    const { requireDocumentAi } = await import("@/server/analysisQueue");
    await requireDocumentAi("manual");

    const { downloadFile } = await import("@/server/s3/client");
    let raw: Uint8Array | null = null;
    try {
      raw = await downloadFile(data.s3Key);
    } catch (e) {
      throw new Error(
        `The stored file couldn't be read back from storage${e instanceof Error ? ` (${e.message})` : ""}. Try again, or upload it again.`,
      );
    }
    if (!raw)
      throw new Error("The stored file is empty or missing. Upload it again.");

    const { parseAuditFileCore } = await import("@/services/ai/auditParser");
    const { fixtureColumnsFor } = await import(
      "@/services/db/sheetScanService"
    );
    const { readingFromAudit } = await import("@/lib/quickQuoteUpload");
    const { mimeTypeForFilename } = await import("@/lib/fileTypes");
    const result = await parseAuditFileCore({
      base64: Buffer.from(raw).toString("base64"),
      filename: data.filename,
      mimeType: mimeTypeForFilename(data.filename),
    });
    return readingFromAudit(result, fixtureColumnsFor);
  });

export const removeQuickQuoteAttachment = createServerFn({ method: "POST" })
  .inputValidator((input: { s3Key: string }) => ({
    s3Key: String(input?.s3Key ?? ""),
  }))
  .handler(async ({ data }) => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("remove a photo or scan");
    const { ownsQuickQuoteKey } = await import(
      "@/server/quickQuoteAttachments"
    );
    if (!ownsQuickQuoteKey(owner.ownerKey, data.s3Key)) {
      throw new Error("That attachment isn't one of yours.");
    }
    // Keep the bytes while a generated proposal's draft still references it.
    const { getDb } = await import("@/server/dbHandle");
    const { quickQuoteDrafts } = await import("@/server/db/schema");
    const { and, eq, like, isNotNull } = await import("drizzle-orm");
    const db = await getDb();
    const [kept] = await db
      .select({ id: quickQuoteDrafts.id })
      .from(quickQuoteDrafts)
      .where(
        and(
          eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
          isNotNull(quickQuoteDrafts.projectId),
          like(quickQuoteDrafts.payload, `%${data.s3Key}%`),
        ),
      )
      .limit(1);
    if (kept) return { removed: false };
    try {
      const { deleteFile } = await import("@/server/s3/client");
      await deleteFile(data.s3Key);
    } catch (err) {
      console.error("[quickQuote] couldn't delete attachment:", err);
    }
    return { removed: true };
  });
