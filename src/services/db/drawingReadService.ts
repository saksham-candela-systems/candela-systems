import { createServerFn } from "@tanstack/react-start";

export const locateDrawingRead = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { projectId: number; fileId?: number; s3Key?: string }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view drawing results");
    const { getDb } = await import("@/server/dbHandle");
    const { files, takeoffRuns, projectDrafts } = await import(
      "@/server/db/schema"
    );
    const { and, eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    if (!data.fileId && !data.s3Key) throw new Error("Choose a saved PDF.");
    // Positive scope = project, negative = unfinished draft (see runScope).
    const draftId = data.projectId < 0 ? -data.projectId : null;
    const inScope = draftId
      ? eq(files.draftId, draftId)
      : eq(files.projectId, data.projectId);
    let [file] = await db
      .select()
      .from(files)
      .where(
        and(
          inScope,
          data.fileId
            ? eq(files.id, data.fileId)
            : eq(files.s3Key, data.s3Key!),
        ),
      );
    // A draft's attachments are only S3 keys in its payload until something
    // needs a `files` row; the drawing reader does, so register it here —
    // but only for a key that really is attached to this draft.
    if (!file && draftId && data.s3Key) {
      const [draft] = await db
        .select({ payload: projectDrafts.payload })
        .from(projectDrafts)
        .where(eq(projectDrafts.id, draftId));
      const attached = draft
        ? (
            (
              JSON.parse(draft.payload) as {
                attachedFiles?: {
                  s3Key: string | null;
                  filename: string;
                  size?: number;
                }[];
              }
            ).attachedFiles ?? []
          ).find((f) => f.s3Key === data.s3Key)
        : undefined;
      if (attached) {
        [file] = await db
          .insert(files)
          .values({
            projectId: null,
            draftId,
            filename: attached.filename,
            type: "audit",
            size: attached.size ?? 0,
            s3Key: data.s3Key,
          })
          .returning();
      }
    }
    if (!file || !file.filename.toLowerCase().endsWith(".pdf"))
      throw new Error(
        draftId
          ? "Choose a PDF attached to this form."
          : "Choose a PDF attached to this project.",
      );
    const runs = await db
      .select()
      .from(takeoffRuns)
      .where(
        draftId
          ? eq(takeoffRuns.draftId, draftId)
          : eq(takeoffRuns.projectId, data.projectId),
      )
      .orderBy(desc(takeoffRuns.id));
    const run = runs.find((r) =>
      (JSON.parse(r.drawingFileIds) as number[]).includes(file.id),
    );
    return {
      fileId: file.id,
      runId: run?.id,
      filename: file.filename,
      previousReads: runs
        .filter((r) => ["ready", "partial"].includes(r.status))
        .map((r) => ({
          id: r.id,
          createdAt: r.createdAt,
          fileIds: r.drawingFileIds,
        })),
    };
  });

export const addDrawingItems = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowIds: string[];
      baseRevision?: number;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("add drawing items");
    const { getDb } = await import("@/server/dbHandle");
    const S = await import("@/server/db/schema");
    const { eq, and, inArray } = await import("drizzle-orm");
    const db = await getDb();
    const [run] = await db
      .select()
      .from(S.takeoffRuns)
      .where(eq(S.takeoffRuns.id, data.runId));
    const { runScope } = await import("@/services/db/takeoffService");
    if (
      !run ||
      runScope(run) !== data.projectId ||
      !["ready", "partial"].includes(run.status)
    )
      throw new Error(
        "Wait until supported drawing results are ready for review.",
      );
    const ids = [...new Set(data.rowIds)];
    if (!ids.length) throw new Error("Select at least one item.");
    const rows = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(eq(S.takeoffRows.runId, run.id), inArray(S.takeoffRows.id, ids)),
      );
    if (
      rows.length !== ids.length ||
      rows.some((r) => ["rejected", "merged"].includes(r.reviewStatus))
    )
      throw new Error(
        "Some selected items are no longer available. Refresh the review.",
      );
    const { drawingRowOp } = await import("@/lib/takeoff/sheetAdapter");
    const { applySheetOpsToProject } = await import(
      "@/services/db/sheetWriteService"
    );
    const ops = rows.map((row) =>
      drawingRowOp(row, JSON.parse(run.drawingFileIds)),
    );
    const markAdded = async () => {
      for (const row of rows)
        await db
          .update(S.takeoffRows)
          .set({
            sheetRowId: row.sheetRowId ?? `drawing-${row.id}`,
            reviewStatus: row.reviewStatus === "edited" ? "edited" : "accepted",
          })
          .where(eq(S.takeoffRows.id, row.id));
    };
    // On an unfinished form there is no saved sheet yet: hand the rows back
    // and the form adds them to its own grid (saved with the draft).
    if (data.projectId < 0) {
      await markAdded();
      const draftRows = rows.map((row, i) => {
        const op = ops[i];
        return {
          ...(op.type === "add_row" ? op.values : {}),
          id: row.sheetRowId ?? `drawing-${row.id}`,
        };
      });
      return {
        added: draftRows.length,
        rowIds: draftRows.map((r) => r.id),
        sheetRevision: 0,
        draftRows,
      };
    }
    const result = await applySheetOpsToProject({
      projectId: data.projectId,
      baseRevision: data.baseRevision,
      ops,
      source: "manual",
      userName: viewer.name ?? viewer.email ?? undefined,
      description: `Added selected drawing items from read #${run.id}`,
    });
    await markAdded();
    return {
      added: result.addedRowIds.length,
      rowIds: result.addedRowIds,
      sheetRevision: result.sheetRevision,
      draftRows: undefined,
    };
  });

/** Explicit revision review: update supported descriptive fields, never prices. */
export const applyDrawingChange = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      rowId: string;
      baseRevision: number;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("apply a reviewed drawing change");
    const { getDb } = await import("@/server/dbHandle");
    const S = await import("@/server/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const db = await getDb();
    const [run] = await db
      .select()
      .from(S.takeoffRuns)
      .where(eq(S.takeoffRuns.id, data.runId));
    const { runScope } = await import("@/services/db/takeoffService");
    if (
      !run ||
      runScope(run) !== data.projectId ||
      !["ready", "partial"].includes(run.status)
    )
      throw new Error("This drawing read is not ready.");
    const [row] = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(eq(S.takeoffRows.id, data.rowId), eq(S.takeoffRows.runId, run.id)),
      );
    const { quantityReady, drawingRowOp } = await import(
      "@/lib/takeoff/sheetAdapter"
    );
    if (!row?.sheetRowId || !quantityReady(row))
      throw new Error("Review this item's quantity first.");
    const mapped = drawingRowOp(row, JSON.parse(run.drawingFileIds));
    if (mapped.type !== "add_row")
      throw new Error("Unsupported drawing mapping.");
    if (data.projectId < 0) {
      await db
        .update(S.takeoffRows)
        .set({ changeKind: "unchanged" })
        .where(eq(S.takeoffRows.id, row.id));
      return {
        sheetRevision: 0,
        draftRows: [{ ...mapped.values, id: row.sheetRowId }],
      };
    }
    const { applySheetOpsToProject } = await import(
      "@/services/db/sheetWriteService"
    );
    const result = await applySheetOpsToProject({
      projectId: data.projectId,
      baseRevision: data.baseRevision,
      source: "manual",
      userName: viewer.name ?? viewer.email ?? undefined,
      description: `Reviewed drawing revision #${run.id}`,
      ops: [
        {
          type: "set_row_field",
          rowId: row.sheetRowId,
          field: "drawingSource",
          value: String(mapped.values?.drawingSource ?? ""),
        },
        {
          type: "set_row_field",
          rowId: row.sheetRowId,
          field: "itemKind",
          value: row.itemKind,
        },
        {
          type: "set_row_field",
          rowId: row.sheetRowId,
          field: "description",
          value: row.description,
        },
        {
          type: "set_row_field",
          rowId: row.sheetRowId,
          field: "qty",
          value: row.qty,
        },
        {
          type: "set_row_field",
          rowId: row.sheetRowId,
          field: "unit",
          value: row.unit,
        },
      ],
    });
    await db
      .update(S.takeoffRows)
      .set({ changeKind: "unchanged" })
      .where(eq(S.takeoffRows.id, row.id));
    return { ...result, draftRows: undefined };
  });

export type DrawingEvidencePage = {
  sheetId: number;
  fileId: number;
  filename: string;
  pageNumber: number;
  sheetLabel: string | null;
  title: string | null;
  qty: number | null;
  notes: string[];
};

/**
 * The drawing pages a sheet row was read from: pages with a detection linked
 * to the row first (with their counts), then pages its sheet reference names.
 */
export const getDrawingEvidence = createServerFn({ method: "GET" })
  .inputValidator((input: { runId: number; rowId: string }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view drawing evidence");
    const { getDb } = await import("@/server/dbHandle");
    const S = await import("@/server/db/schema");
    const { and, eq, inArray } = await import("drizzle-orm");
    const db = await getDb();
    const [row] = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(
          eq(S.takeoffRows.id, data.rowId),
          eq(S.takeoffRows.runId, data.runId),
        ),
      );
    if (!row)
      throw new Error(
        "The drawing read for this line no longer exists — read the drawing again to see its evidence.",
      );
    const [sheets, detections] = await Promise.all([
      db
        .select({
          id: S.takeoffSheets.id,
          fileId: S.takeoffSheets.fileId,
          pageNumber: S.takeoffSheets.pageNumber,
          sheetLabel: S.takeoffSheets.sheetLabel,
          title: S.takeoffSheets.title,
        })
        .from(S.takeoffSheets)
        .where(eq(S.takeoffSheets.runId, data.runId)),
      db
        .select()
        .from(S.takeoffDetections)
        .where(
          and(
            eq(S.takeoffDetections.runId, data.runId),
            eq(S.takeoffDetections.rowId, data.rowId),
          ),
        ),
    ]);
    const labels = (row.dwg ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const ordered = [
      ...new Set([
        ...detections.map((d) => d.sheetId),
        ...sheets
          .filter((s) => s.sheetLabel && labels.includes(s.sheetLabel))
          .map((s) => s.id),
      ]),
    ];
    const fileIds = [...new Set(sheets.map((s) => s.fileId))];
    const files = fileIds.length
      ? await db
          .select({ id: S.files.id, filename: S.files.filename })
          .from(S.files)
          .where(inArray(S.files.id, fileIds))
      : [];
    const pages: DrawingEvidencePage[] = ordered.flatMap((sheetId) => {
      const sheet = sheets.find((s) => s.id === sheetId);
      if (!sheet) return [];
      const found = detections.filter(
        (d) => d.sheetId === sheetId && !d.excludedReason,
      );
      return [
        {
          sheetId,
          fileId: sheet.fileId,
          filename: files.find((f) => f.id === sheet.fileId)?.filename ?? "",
          pageNumber: sheet.pageNumber,
          sheetLabel: sheet.sheetLabel,
          title: sheet.title,
          qty: found.length
            ? found.reduce((n, d) => n + (d.qty ?? 0), 0)
            : null,
          notes: found
            .map((d) => d.note ?? d.reviewReason)
            .filter((n): n is string => Boolean(n)),
        },
      ];
    });
    return {
      description: row.description,
      tag: row.rowKey.split("|")[1] ?? null,
      qty: row.qty,
      unit: row.unit,
      dwg: row.dwg,
      pages,
    };
  });
