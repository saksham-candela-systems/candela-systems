/**
 * src/server/analysisQueue.ts
 *
 * Queueing a freshly-uploaded document for reading, when the workspace has
 * asked for that.
 *
 * Lives here, as a plain server-only function, rather than beside the queue's
 * server functions: a `createServerFn` has its body stripped from the client
 * bundle, but an ordinary exported function does not — so a plain helper that
 * imports `@/lib/db` sitting in a `services/` file breaks the build. Same split
 * as `@/server/aiSuggestionLog`.
 *
 * Called from every path that creates a `files` row or a draft attachment, so
 * "auto-analyse" means auto-analyse regardless of which screen the document
 * came in through.
 */

/**
 * The workspace's AI-reading switches, read from `pricing_settings`.
 *
 * Shared by every server path that must respect them — auto-queueing on
 * upload, queueing on request, and the runner. A hidden button is not a
 * setting, so the check lives here rather than only in the UI.
 */
export async function loadDocumentSettings() {
  const { getDb } = await import("@/lib/db");
  const { pricingSettings } = await import("@/server/db/schema");
  const { resolveDocumentSettings } = await import("@/lib/documentSettings");
  const db = await getDb();
  const [row] = await db.select().from(pricingSettings).limit(1);
  return resolveDocumentSettings(row);
}

/**
 * Throws when the requested kind of reading is switched off, with the same
 * wording the UI would have shown.
 */
export async function requireDocumentAi(mode: "manual" | "auto") {
  const { documentAiOffReason } = await import("@/lib/documentSettings");
  const settings = await loadDocumentSettings();
  const reason = documentAiOffReason(settings, mode);
  if (reason) throw new Error(reason);
  return settings;
}

export type AutoQueueDocument = {
  s3Key: string | null | undefined;
  filename: string;
  projectId?: number | null;
  fileId?: number | null;
};

/**
 * Queues documents for analysis **only** if the workspace has switched it on.
 *
 * Never throws: an upload must succeed even if queueing doesn't. A document
 * that fails to queue can always be analysed by hand, whereas a failed upload
 * loses the file.
 */
export async function autoQueueAnalysis(
  documents: AutoQueueDocument[],
  ownerKey?: string | null,
  createdBy?: string | null,
): Promise<number> {
  try {
    const usable = documents.filter(
      (d): d is AutoQueueDocument & { s3Key: string } =>
        typeof d.s3Key === "string" && d.s3Key.startsWith("uploads/"),
    );
    if (usable.length === 0) return 0;

    const { isDocumentFeatureOn } = await import("@/lib/documentSettings");
    const settings = await loadDocumentSettings();
    // Both the master switch and the automatic one have to be on. The
    // dependency is applied by `isDocumentFeatureOn`, not re-implemented here.
    if (!isDocumentFeatureOn(settings, "autoAnalyzeDocuments")) return 0;

    const { getDb } = await import("@/lib/db");
    const { analysisJobs } = await import("@/server/db/schema");
    const { inArray, and } = await import("drizzle-orm");
    const db = await getDb();

    // Someone may have queued it by hand a second earlier.
    const existing = await db
      .select({ s3Key: analysisJobs.s3Key })
      .from(analysisJobs)
      .where(
        and(
          inArray(
            analysisJobs.s3Key,
            usable.map((d) => d.s3Key),
          ),
          inArray(analysisJobs.status, ["queued", "running", "succeeded"]),
        ),
      );
    const seen = new Set(existing.map((r) => r.s3Key));
    const fresh = usable.filter((d) => !seen.has(d.s3Key));
    if (fresh.length === 0) return 0;

    await db.insert(analysisJobs).values(
      fresh.map((d) => ({
        s3Key: d.s3Key,
        filename: d.filename,
        projectId: d.projectId ?? null,
        fileId: d.fileId ?? null,
        ownerKey: ownerKey ?? null,
        createdBy: createdBy ?? null,
        steps: JSON.stringify([
          { key: "queued", at: new Date().toISOString() },
        ]),
      })),
    );
    return fresh.length;
  } catch (err) {
    console.error("[analysisQueue] could not auto-queue documents:", err);
    return 0;
  }
}
