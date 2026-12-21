/**
 * src/services/db/storageAuditService.ts
 *
 * The storage check behind "can we get these files back?".
 *
 * Produces three lists, which between them answer the question definitively:
 *
 *  • **Recoverable** — a document row with no content, where an object with a
 *    matching filename IS sitting in the bucket unreferenced. One click
 *    re-links it and the file is genuinely restored.
 *  • **Unrecoverable** — a document row with no content and nothing in storage
 *    that matches. The bytes were never written; they only ever existed in the
 *    uploader's browser. Saying so plainly is the honest answer, and the row
 *    can be re-uploaded in place with "Attach the file".
 *  • **Orphans** — objects in the bucket that nothing references. Usually the
 *    residue of a failed delete. They cost storage and nothing else.
 */

import { createServerFn } from "@tanstack/react-start";

export type RecoverableFile = {
  fileId: number;
  filename: string;
  projectId: number | null;
  projectName: string | null;
  uploadedAt: string;
  /** The unreferenced object that matches it. */
  candidateKey: string;
  candidateSize: number;
};

export type UnrecoverableFile = {
  fileId: number;
  filename: string;
  projectId: number | null;
  projectName: string | null;
  uploadedAt: string;
  /** Size recorded at upload — proof the bytes reached the server. */
  recordedSize: number;
};

export type OrphanObject = {
  key: string;
  filename: string;
  size: number;
  lastModified: string | null;
};

export type StorageAudit = {
  status: "ok" | "unavailable";
  /** Why the check couldn't run, when it couldn't. */
  reason: string | null;
  objectCount: number;
  recoverable: RecoverableFile[];
  unrecoverable: UnrecoverableFile[];
  orphans: OrphanObject[];
};

export const auditStorage = createServerFn({ method: "GET" }).handler(
  async (): Promise<StorageAudit> => {
    const empty = {
      objectCount: 0,
      recoverable: [],
      unrecoverable: [],
      orphans: [],
    };

    const { storageConfigured } = await import("@/server/storageHealth");
    if (!storageConfigured()) {
      return {
        status: "unavailable",
        reason:
          "File storage isn't set up, so there's nothing to compare against.",
        ...empty,
      };
    }

    const { getDb } = await import("@/server/dbHandle");
    const { files, projects, projectDrafts, quickQuoteDrafts, brandingAssets } =
      await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    let objects: Awaited<
      ReturnType<typeof import("@/server/storageReconcile").listStoredUploads>
    >;
    const { listStoredUploads, filenameOfKey, normalizeForMatch } =
      await import("@/server/storageReconcile");
    try {
      objects = await listStoredUploads();
    } catch (err) {
      return {
        status: "unavailable",
        reason: `Couldn't read the storage bucket: ${err instanceof Error ? err.message : String(err)}`,
        ...empty,
      };
    }

    const rows = await db
      .select({ file: files, projectName: projects.name })
      .from(files)
      .leftJoin(projects, eq(files.projectId, projects.id));

    // Everything the database points at: file rows plus draft payloads, which
    // reference their attachments by key inside JSON.
    const referenced = new Set<string>();
    for (const r of rows) if (r.file.s3Key) referenced.add(r.file.s3Key);
    /**
     * Brand images (`branding_assets`) are live objects with no `files` row.
     * They are written under `branding/` and `listStoredUploads()` only reads
     * `uploads/`, so they don't show up in this scan today — but if that
     * prefix ever widens, a workspace's logo must not be offered up as an
     * orphan to delete. Cheap insurance, and it documents the relationship.
     */
    for (const asset of await db.select().from(brandingAssets)) {
      if (asset.s3Key) referenced.add(asset.s3Key);
    }
    // Lumen draft attachments are private, owner-scoped objects with their
    // own table — live references, never orphans offered to anyone.
    {
      const { lumenDraftAttachments } = await import("@/server/db/schema");
      for (const a of await db
        .select({ s3Key: lumenDraftAttachments.s3Key })
        .from(lumenDraftAttachments))
        referenced.add(a.s3Key);
    }
    // Quick Quote drafts hold photo/scan attachments the same way.
    const draftPayloads = [
      ...(await db.select().from(projectDrafts)),
      ...(await db
        .select({ payload: quickQuoteDrafts.payload })
        .from(quickQuoteDrafts)),
    ];
    for (const d of draftPayloads) {
      // Substring test rather than JSON.parse: a payload whose shape has since
      // changed must still count as a reference, or this would report a live
      // draft's attachment as an orphan and invite deleting it.
      for (const o of objects) {
        if (d.payload.includes(o.key)) referenced.add(o.key);
      }
    }

    const unreferenced = objects.filter((o) => !referenced.has(o.key));
    // Filename → the unreferenced objects that carry it.
    const byName = new Map<string, typeof unreferenced>();
    for (const o of unreferenced) {
      const name = normalizeForMatch(filenameOfKey(o.key));
      const list = byName.get(name);
      if (list) list.push(o);
      else byName.set(name, [o]);
    }

    const recoverable: RecoverableFile[] = [];
    const unrecoverable: UnrecoverableFile[] = [];
    const claimed = new Set<string>();

    for (const { file, projectName } of rows) {
      if (file.s3Key) continue;
      const matches = (
        byName.get(normalizeForMatch(file.filename)) ?? []
      ).filter((o) => !claimed.has(o.key));
      const base = {
        fileId: file.id,
        filename: file.filename,
        projectId: file.projectId,
        projectName: projectName ?? null,
        uploadedAt: file.uploadedAt.toISOString(),
      };
      if (matches.length > 0) {
        // Prefer an exact size match — two uploads of the same name are
        // otherwise indistinguishable, and attaching the wrong revision to a
        // quote would be worse than reporting it unrecoverable.
        const exact = matches.find((m) => m.size === file.size);
        const pick = exact ?? matches[0];
        claimed.add(pick.key);
        recoverable.push({
          ...base,
          candidateKey: pick.key,
          candidateSize: pick.size,
        });
      } else {
        unrecoverable.push({ ...base, recordedSize: file.size });
      }
    }

    const orphans: OrphanObject[] = unreferenced
      .filter((o) => !claimed.has(o.key))
      // The health check writes and removes a probe file; a leftover one is
      // noise, not an orphan worth reporting.
      .filter((o) => !o.key.startsWith("uploads/.health/"))
      .map((o) => ({
        key: o.key,
        filename: filenameOfKey(o.key),
        size: o.size,
        lastModified: o.lastModified,
      }));

    return {
      status: "ok",
      reason: null,
      objectCount: objects.length,
      recoverable,
      unrecoverable,
      orphans,
    };
  },
);

/**
 * Points a contentless document row at an object that is already in storage.
 *
 * Verifies the object is really there and really unreferenced before writing,
 * because the audit that produced the suggestion may be seconds or minutes
 * old — and attaching one project's document to another's quote is exactly the
 * kind of mistake that must not be possible.
 */
export const restoreFileFromStorage = createServerFn({ method: "POST" })
  .inputValidator((input: { fileId: number; s3Key: string }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("restore a document");

    const { getDb } = await import("@/server/dbHandle");
    const { files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [file] = await db
      .select()
      .from(files)
      .where(eq(files.id, data.fileId));
    if (!file) throw new Error("That document no longer exists.");
    if (file.s3Key)
      throw new Error("That document already has its content stored.");

    if (!data.s3Key.startsWith("uploads/") || data.s3Key.includes("..")) {
      throw new Error("That storage reference isn't valid.");
    }
    const [claimed] = await db
      .select({ id: files.id })
      .from(files)
      .where(eq(files.s3Key, data.s3Key))
      .limit(1);
    if (claimed) {
      throw new Error(
        "Another document already points at that file. Refresh the check and try again.",
      );
    }

    const { downloadFile } = await import("@/server/s3/client");
    const bytes = await downloadFile(data.s3Key);
    if (!bytes) {
      throw new Error(
        "That file is no longer in storage. Refresh the check and try again.",
      );
    }

    const [row] = await db
      .update(files)
      // The real size from storage, not the one recorded at the failed upload.
      .set({ s3Key: data.s3Key, size: bytes.byteLength })
      .where(eq(files.id, data.fileId))
      .returning();
    console.log(
      `[storage] restored file ${data.fileId} ("${file.filename}") from "${data.s3Key}"`,
    );
    return row;
  });

/** Deletes objects nothing references. Only ever keys the audit reported. */
export const deleteOrphanObjects = createServerFn({ method: "POST" })
  .inputValidator((input: { keys: string[] }) => input)
  .handler(async ({ data }): Promise<{ removed: number }> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("delete stored files");

    const { getDb } = await import("@/server/dbHandle");
    const { files, quickQuoteDrafts } = await import("@/server/db/schema");
    const { eq, like } = await import("drizzle-orm");
    const { deleteFile } = await import("@/server/s3/client");
    const db = await getDb();

    let removed = 0;
    for (const key of data.keys.slice(0, 200)) {
      if (!key.startsWith("uploads/") || key.includes("..")) continue;
      // Re-check right before deleting: something may have claimed it since
      // the audit ran, and deleting a live document is unrecoverable.
      const [claimed] = await db
        .select({ id: files.id })
        .from(files)
        .where(eq(files.s3Key, key))
        .limit(1);
      if (claimed) continue;
      // A Quick Quote draft's photo/scan has no `files` row either.
      const [inQuickQuote] = await db
        .select({ id: quickQuoteDrafts.id })
        .from(quickQuoteDrafts)
        .where(like(quickQuoteDrafts.payload, `%${key}%`))
        .limit(1);
      if (inQuickQuote) continue;
      try {
        await deleteFile(key);
        removed += 1;
      } catch (err) {
        console.error(
          `[storage] could not delete orphan "${key}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { removed };
  });
