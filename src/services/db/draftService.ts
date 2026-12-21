/**
 * src/services/db/draftService.ts
 *
 * "Save as draft" for the New Project intake form (`/new-quote`).
 *
 * A draft is the raw form state stored as JSON in `project_drafts` — NOT a
 * `projects` row with status "draft". Reasons this is a separate table:
 *   - `projects.customer/address/city` are NOT NULL, but a draft must be
 *     savable at any moment, including completely blank.
 *   - the costing grid is per-row state that only becomes `line_items` once
 *     the project is really created; half-finished rows shouldn't exist there.
 *   - drafts must never show up in project counts, KPIs, exports or the quote
 *     pipeline, which a real `projects` row unavoidably would.
 *
 * Visibility: every signed-in workspace member sees every draft, so a job
 * started by one estimator can be picked up by whoever is running the desk
 * that day. Ownership is still recorded (`ownerKey`, their workspace email,
 * resolved server-side — see `@/server/currentUser`) and shown on each row, so
 * it is always clear whose work you are continuing; it is attribution, not a
 * boundary. This used to be private-with-an-admin-exception, which needed a
 * roles table to express — there isn't one any more, and "workspace member"
 * is the only access level the app has.
 */

import { createServerFn } from "@tanstack/react-start";

// ---------------------------------------------------------------------------
// Payload — the serialisable shape of the intake form.
// This is the single source of truth: `new-quote.tsx` imports these types and
// builds its snapshot against them, so a new form field that isn't persisted
// here becomes a type error rather than a silently-lost value.
// ---------------------------------------------------------------------------

/**
 * Current payload shape. Bump when a change can't be read by the old form.
 *
 * 3 — the Watts Before / Watts After / Recycling/ea columns.
 * 4 — Material Cost relabelled "Material cost/ea (before markup)".
 */
export const DRAFT_PAYLOAD_VERSION = 4;

/**
 * A file already uploaded and remembered by the draft. `s3Key` is null when
 * storage wasn't configured at save time (metadata kept, content not stored) —
 * the same degradation the intake/audit uploads already use.
 */
export type DraftAttachment = {
  s3Key: string | null;
  filename: string;
  size: number;
  mimeType: string;
  /**
   * Set only when the attachment is already a `files` row on a real project —
   * i.e. when the intake form was opened to edit an existing project. Drafts
   * leave it undefined: their uploads become `files` rows on Create Project.
   */
  fileId?: number | null;
};

export type DraftGridRow = {
  // ── Estimate layout (absent on rows saved by the retired retrofit layout) ─
  /** Electrical / Fire Alarm / Communications. Set by the Estimate grid. */
  tab?: "electrical" | "fire_alarm" | "communications";
  csi?: string | null;
  dwg?: string | null;
  details?: string | null;
  calcText?: string | null;
  rateSource?: string | null;
  rateStatus?:
    | "matched"
    | "ambiguous"
    | "unmatched"
    | "manual"
    | "placeholder"
    | null;
  /** "division > section > sub-group" header path on the grid. */
  sectionPath?: string | null;
  itemKind?: "fixture" | "equipment";
  drawingSource?: string;
  unresolvedRates?: string;
  /**
   * What the estimator typed in an arithmetic-enabled cell, kept as literal
   * text ("1+1"); the numeric fields hold the server-evaluated value.
   */
  cellInputs?: { qty?: string; matUnit?: string; unitHours?: string };
  id: string;
  description: string;
  ledRetrofit: string;
  qty: number;
  /**
   * Existing and proposed wattage per fixture, or `null` when nobody has
   * measured it.
   *
   * **Null is not zero.** A `wattsAfter` of 0 is a real value — a fixture being
   * removed or delamped — and the quote prices it as a full reduction, while a
   * null means the quote has nothing to go on and says so instead of printing
   * a 0.0 kW load reduction. The distinction survives the form, this payload,
   * the intake snapshot and `line_items`.
   */
  wattsBefore: number | null;
  wattsAfter: number | null;
  laborMinutes: number;
  materialCost: number;
  markupPct: number;
  miscCost: number;
  /** Disposal/recycling per fixture → `line_items.recyclingCostPer`. */
  recyclingCost: number;
  incentivePerFixture: number;
  customFields: Record<string, string>;
  notes: string;
  /**
   * Unit of measure — "EA" | "LF" | "SF" | "CY" | "LS". Absent means EA (every
   * sheet saved before units existed). Only EA rows count as fixtures.
   */
  unit?: string;
  /**
   * Checks the estimator has waved away on this row.
   *
   * Each entry is `<field>:<value>` — the VALUE is part of the key on
   * purpose. "I know, that really is $10" has to stick or the warning is
   * nagging, but it must stick to that answer rather than to the cell:
   * change the figure again and it is a new question. See
   * `@/lib/outlierChecks`. Optional, so every sheet saved before this reads
   * as "nothing dismissed".
   */
  dismissedChecks?: string[];
  /**
   * Item-level sales tax choice. Absent = inherit the project default — kept
   * distinct from "none" (explicit 0%) and from "custom" with rate 0. Only
   * read when the sheet's `taxMode` is "item".
   */
  taxChoice?: "default" | "custom" | "none";
  /** Custom rate as a PERCENTAGE (8.25 = 8.25%). Kept even when switching away from custom. Null/absent = none typed. */
  taxRatePct?: number | string | null;
};

/**
 * One column of the Job Costing sheet.
 *
 * `role` binds a column to what it feeds on the quote (qty, material cost, …).
 * It is absent on user-added columns, and on every column of a sheet saved
 * before the built-in columns became configurable — those are re-seeded on
 * load (see `ensureSeededColumns`), which is why it stays optional here.
 */
export type DraftCustomColumn = {
  key: string;
  label: string;
  type: "text" | "number" | "formula";
  formula: string;
  format: "number" | "currency";
  role?: import("@/lib/sheetColumns").SheetColumnRole;
  /** Width in pixels, set by dragging the column's edge on the sheet. */
  width?: number;
};

export type DraftAdditionalItem = {
  id: string;
  label: string;
  amount: number;
  notes: string;
};

export type DraftPayload = {
  // Project details
  projectName: string;
  customer: string;
  estimatorName: string;
  /** Email of whoever is writing the estimate — printed in the quote letterhead. */
  estimatorEmail: string;
  address: string;
  buildingUnit: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;

  /**
   * The customer-facing details printed in the quote's Project Information
   * block.
   *
   * Project-level, not sheet-level: none of them appear in `SHEET_FIELDS`
   * and `projectColumnsFromSheet` does not write them, so a sheet write
   * cannot clobber them. They are on the payload so the form can collect
   * them — they were printed on every quote and had no input anywhere,
   * reachable only by opening the finished quote and editing it.
   *
   * `contactEmail` is the CUSTOMER's contact. It is a different field from
   * `estimatorEmail` above, which is whoever wrote the estimate and is what
   * the letterhead prints. Do not merge them.
   */
  contactPerson: string;
  contactEmail: string;
  buildingType: string;
  utilityCompany: string;
  /** The one-line scope shown in Project Information, not the narrative. */
  scope: string;

  internalLaborRate: number;
  /** JSON `EstimateMarkup[]` — the Estimate grid's per-tab markups. */
  estimateMarkups?: string;
  /** Raw arithmetic entry of the labour rate ("80+5"); number above wins. */
  estimateInputs?: { laborRate?: string } | null;
  materialMode: "material_supply" | "labor_only" | "mix";

  // Incentives
  incentivesEnabled: boolean;
  incentiveAmount: number;
  incentiveProgramName: string;

  /**
   * This job's own energy and incentive rates.
   *
   * **Null means "use the workspace default"**, and that is a different thing
   * from 0 — a $0.00/W incentive is a real answer (a job with no rebate
   * programme) while null is "nobody has said". Every other numeric field on
   * this payload is a plain `number` where blank is genuinely zero; these
   * three are the exception, for the same reason `wattsBefore` is.
   *
   * They live here, not only on the `projects` row, because the sheet owns
   * pricing: they are inputs to the quote's arithmetic like the labour rate,
   * so they travel through `applySheetOpsToProject` and the projection writes
   * them to the project columns.
   */
  energyRatePerKwh: number | null;
  annualOperatingHours: number | null;
  incentivePerWatt: number | null;

  /**
   * Optional sales tax on this job, as a PERCENTAGE — `10.5` is 10.5%.
   *
   * Null is "no sales tax", which is also what 0 works out to, but the two
   * are kept apart for the same reason as the three rates above: a save that
   * never mentions the field must not write a zero over a rate somebody set.
   *
   * Optional on the type so a draft saved before this existed still parses
   * as a `DraftPayload` and resumes with its old totals intact.
   */
  salesTaxPct?: number | null;
  /**
   * How sales tax is calculated. Absent = "project" (legacy: one rate after
   * incentives), so every draft saved before item-level tax keeps its totals.
   * "item" = per-row choices; `salesTaxPct` is then the project DEFAULT.
   */
  taxMode?: "project" | "item";

  // Budgets
  equipmentBudget: number;
  equipmentBudgetNotes: string;
  dumpsterBudget: number;
  dumpsterBudgetNotes: string;
  sampleBudget: number;
  sampleBudgetNotes: string;
  miscCostsBudget: number;
  miscCostsNotes: string;
  additionalItems: DraftAdditionalItem[];

  // Notes
  note: string;

  // Pricing grid
  columns: DraftCustomColumn[];
  rows: DraftGridRow[];

  // Files already uploaded for this draft
  attachedFiles: DraftAttachment[];
};

export type DraftSummary = {
  id: number;
  title: string;
  customer: string | null;
  lineItemCount: number;
  updatedAt: Date;
  createdAt: Date;
  attachmentCount: number;
  /** Display name of whoever started the draft, when known. */
  ownerName: string | null;
  /** True when the signed-in user started this draft themselves. */
  isOwn: boolean;
};

/** What `listDrafts` returns. */
export type DraftListResult = {
  drafts: DraftSummary[];
};

export type SaveDraftInput = {
  /** null → create a new draft; number → update that draft. */
  id: number | null;
  payload: DraftPayload;
  /** Newly picked files to upload and remember with this draft. */
  newFiles?: { base64: string; filename: string; mimeType: string }[];
  /**
   * Lumen drafts: cells the user explicitly typed into while they were
   * marked "Not provided" (`${rowId}:${field}`). Resolves their issues even
   * when the typed value equals the stored placeholder (an explicit 0).
   */
  touchedCells?: string[];
};

export type SaveDraftResult = {
  id: number;
  title: string;
  updatedAt: Date;
  /** Full attachment list after this save — the client replaces its state with this. */
  attachedFiles: DraftAttachment[];
  /**
   * Files that could NOT be stored.
   *
   * The save still succeeds — losing someone's typed form because one
   * attachment failed would be far worse — but the client must keep these in
   * its pending list and say so. Clearing them on the client while the server
   * silently dropped them is how a file disappears with no message at all.
   */
  failedAttachments: string[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Label for the drafts list. Falls back through project name → customer → generic. */
function deriveTitle(payload: DraftPayload): string {
  return (
    payload.projectName?.trim() || payload.customer?.trim() || "Untitled draft"
  );
}

/** Only rows with a description count as real progress. */
function countLineItems(payload: DraftPayload): number {
  return (payload.rows ?? []).filter((r) => r.description?.trim()).length;
}

// ---------------------------------------------------------------------------
// Save (create or update)
// ---------------------------------------------------------------------------

export const saveDraft = createServerFn({ method: "POST" })
  .inputValidator((input: SaveDraftInput) => input)
  .handler(async ({ data }): Promise<SaveDraftResult> => {
    const { getDb } = await import("@/server/dbHandle");
    const { projectDrafts } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const { getCurrentUser } = await import("@/server/currentUser");

    const db = await getDb();
    const user = await getCurrentUser();

    // Upload any newly picked files once, then remember them in the payload so
    // resuming the draft still has the attachments. Failures are per-file and
    // never abort the save — losing the typed form would be far worse than
    // losing one attachment.
    const uploaded: DraftAttachment[] = [];
    const failedAttachments: string[] = [];
    const newFiles = data.newFiles ?? [];
    for (let i = 0; i < newFiles.length; i++) {
      const f = newFiles[i];
      if (!f?.base64 || !f.filename) continue;
      try {
        const buffer = Buffer.from(f.base64, "base64");
        let s3Key: string | null = null;
        try {
          const { uploadFile } = await import("@/server/s3/client");
          // `i` keeps keys unique for files saved in the same millisecond.
          const key = `uploads/drafts/${Date.now()}-${i}-${f.filename}`;
          await uploadFile(key, buffer, { contentType: f.mimeType });
          s3Key = key;
        } catch (err) {
          // A draft auto-saves in the background, so this one genuinely must
          // not throw — losing someone's typed form because a file couldn't be
          // stored would be far worse. It is logged, and the attachment is
          // dropped rather than recorded as a document with no content.
          console.error(
            `[storage] saveDraft: failed to store "${f.filename}": ${err instanceof Error ? err.message : String(err)}`,
          );
          failedAttachments.push(f.filename);
          continue;
        }
        uploaded.push({
          s3Key,
          filename: f.filename,
          size: buffer.length,
          mimeType: f.mimeType || "application/octet-stream",
        });
      } catch (err) {
        console.error(
          `[storage] saveDraft: could not read "${f.filename}": ${err instanceof Error ? err.message : String(err)}`,
        );
        failedAttachments.push(f.filename);
      }
    }

    const payload: DraftPayload = {
      ...data.payload,
      attachedFiles: [...(data.payload.attachedFiles ?? []), ...uploaded],
    };

    // A document attached to an unfinished form is exactly the one someone
    // most wants read while they carry on filling it in. Queued here — as with
    // every other upload path — only when the workspace has asked for it.
    if (uploaded.length > 0) {
      const { autoQueueAnalysis } = await import("@/server/analysisQueue");
      await autoQueueAnalysis(uploaded, user.ownerKey, user.name);
    }

    const content = {
      title: deriveTitle(payload),
      customer: payload.customer?.trim() || null,
      lineItemCount: countLineItems(payload),
      payload: JSON.stringify(payload),
      payloadVersion: DRAFT_PAYLOAD_VERSION,
      updatedAt: new Date(),
    };
    const row = {
      ...content,
      ownerKey: user.ownerKey,
      ownerName: user.name,
    };

    if (data.id) {
      const [previous] = await db
        .select({ payload: projectDrafts.payload })
        .from(projectDrafts)
        .where(eq(projectDrafts.id, data.id))
        .limit(1);
      // Only the CONTENT columns are written. Continuing somebody else's
      // draft deliberately does NOT rewrite `ownerKey`/`ownerName`, or the
      // insert-if-nothing-matched fallthrough below would silently fork a
      // copy owned by whoever touched it last.
      const [updated] = await db
        .update(projectDrafts)
        .set(content)
        .where(eq(projectDrafts.id, data.id))
        .returning();
      if (updated) {
        // Lumen drafts: an edit that fills a "Not provided" cell resolves
        // its issue (no-op for drafts without completeness state).
        if (previous) {
          try {
            const { reconcileDraftAfterSheetWrite } = await import(
              "@/server/quoteReadiness"
            );
            await reconcileDraftAfterSheetWrite(
              { kind: "form_draft", draftId: updated.id },
              JSON.parse(previous.payload),
              payload,
              (data.touchedCells ?? []).map(String).slice(0, 500),
            );
          } catch {
            /* never fails a save */
          }
        }
        return {
          id: updated.id,
          title: updated.title,
          updatedAt: updated.updatedAt,
          attachedFiles: payload.attachedFiles,
          failedAttachments,
        };
      }
      // Draft vanished (deleted in another tab) — fall through and create a new
      // one rather than throwing away what the user has typed.
    }

    const [created] = await db.insert(projectDrafts).values(row).returning();
    return {
      id: created.id,
      title: created.title,
      updatedAt: created.updatedAt,
      attachedFiles: payload.attachedFiles,
      failedAttachments,
    };
  });

// ---------------------------------------------------------------------------
// List (every draft in the workspace)
// ---------------------------------------------------------------------------

export const listDrafts = createServerFn({ method: "GET" }).handler(
  async (): Promise<DraftListResult> => {
    const { getDb } = await import("@/server/dbHandle");
    const { projectDrafts } = await import("@/server/db/schema");
    const { desc } = await import("drizzle-orm");
    const { getCurrentUser } = await import("@/server/currentUser");

    const db = await getDb();
    const user = await getCurrentUser();

    const rows = await db
      .select()
      .from(projectDrafts)
      .orderBy(desc(projectDrafts.updatedAt));

    return {
      drafts: rows.map((r) => {
        let attachmentCount = 0;
        try {
          const parsed = JSON.parse(r.payload) as DraftPayload;
          attachmentCount = parsed.attachedFiles?.length ?? 0;
        } catch {
          // Unreadable payload — still list the draft, just without a file count.
        }
        return {
          id: r.id,
          title: r.title,
          customer: r.customer,
          lineItemCount: r.lineItemCount,
          updatedAt: r.updatedAt,
          createdAt: r.createdAt,
          attachmentCount,
          ownerName: r.ownerName,
          isOwn: r.ownerKey === user.ownerKey,
        };
      }),
    };
  },
);

// ---------------------------------------------------------------------------
// Get one (for resuming)
// ---------------------------------------------------------------------------

export type GetDraftResult = {
  id: number;
  title: string;
  updatedAt: Date;
  payload: DraftPayload;
  /**
   * The payload version this draft was saved at. The form uses it to top the
   * sheet up with columns added since, without reinstating any the user removed.
   */
  payloadVersion: number;
  /** Display name of whoever started it — shown when you open someone else's. */
  ownerName: string | null;
  isOwn: boolean;
} | null;

export const getDraft = createServerFn({ method: "GET" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }): Promise<GetDraftResult> => {
    const { getDb } = await import("@/server/dbHandle");
    const { projectDrafts } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const { getCurrentUser } = await import("@/server/currentUser");

    const db = await getDb();
    const user = await getCurrentUser();

    const [row] = await db
      .select()
      .from(projectDrafts)
      .where(eq(projectDrafts.id, id))
      .limit(1);

    if (!row) return null;

    try {
      const payload = JSON.parse(row.payload) as DraftPayload;
      return {
        id: row.id,
        title: row.title,
        updatedAt: row.updatedAt,
        payload,
        payloadVersion: row.payloadVersion,
        ownerName: row.ownerName,
        isOwn: row.ownerKey === user.ownerKey,
      };
    } catch {
      // Corrupt payload — treat as missing so the form opens blank instead of
      // crashing on a half-written JSON string.
      return null;
    }
  });

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export type DeleteDraftInput = {
  id: number;
  /**
   * true → leave the draft's S3 objects in place. Used right after a project is
   * created from the draft, when its `files` rows now own those objects.
   * false/omitted → the user discarded the draft, so its uploads are removed too.
   */
  keepFiles?: boolean;
};

export const deleteDraft = createServerFn({ method: "POST" })
  .inputValidator((input: DeleteDraftInput) => input)
  .handler(async ({ data }): Promise<{ deleted: boolean }> => {
    const { getDb } = await import("@/server/dbHandle");
    const { lumenMessages, projectDrafts } = await import("@/server/db/schema");
    const { and, eq, isNull } = await import("drizzle-orm");
    const { requireViewer } = await import("@/server/viewer");

    // Drafts are shared, so "it's mine" is no longer the check. Being a
    // signed-in workspace member is — and a server function is reachable
    // without the button.
    await requireViewer("delete a draft");

    const db = await getDb();

    const [row] = await db
      .select()
      .from(projectDrafts)
      .where(eq(projectDrafts.id, data.id))
      .limit(1);

    if (!row) return { deleted: false };

    if (!data.keepFiles) {
      // Best-effort cleanup: a draft's uploads are referenced by nothing else,
      // so discarding the draft shouldn't leave orphaned objects behind.
      try {
        const payload = JSON.parse(row.payload) as DraftPayload;
        const { deleteFile } = await import("@/server/s3/client");
        const { lumenDraftAttachments } = await import("@/server/db/schema");
        for (const f of payload.attachedFiles ?? []) {
          if (!f.s3Key) continue;
          // A Lumen original already linked to a project stays.
          const [lumen] = await db
            .select()
            .from(lumenDraftAttachments)
            .where(eq(lumenDraftAttachments.s3Key, f.s3Key))
            .limit(1);
          if (lumen?.projectId) continue;
          if (lumen)
            await db
              .update(lumenDraftAttachments)
              .set({ removedAt: new Date() })
              .where(eq(lumenDraftAttachments.id, lumen.id));
          try {
            await deleteFile(f.s3Key);
          } catch {
            // Object already gone or storage unavailable — ignore.
          }
        }
      } catch {
        // Unparseable payload or no storage — nothing to clean up.
      }
    }

    /**
     * The draft's own chat.
     *
     * `draft_id` has no foreign key, so these rows do not block the delete —
     * they simply become unreachable, a conversation about a form that no
     * longer exists. The `project_id IS NULL` guard is what stops this
     * touching a conversation `adoptDraftChat` has already re-keyed onto a
     * real project: those rows keep their `draft_id`, and they belong to the
     * project now.
     */
    await db
      .delete(lumenMessages)
      .where(
        and(eq(lumenMessages.draftId, row.id), isNull(lumenMessages.projectId)),
      );

    // Drawing reads made on this form (none remain if a project adopted them),
    // then the `files` rows they read. Runs first: their sheets reference files.
    {
      const { files, takeoffRuns } = await import("@/server/db/schema");
      await db.delete(takeoffRuns).where(eq(takeoffRuns.draftId, row.id));
      await db.delete(files).where(eq(files.draftId, row.id));
    }

    await db.delete(projectDrafts).where(eq(projectDrafts.id, row.id));
    return { deleted: true };
  });

/**
 * Discards one of a draft's attachments.
 *
 * Removing it from the form's list was all that used to happen, which left the
 * stored object in the bucket with nothing referencing it (the storage check on
 * /audits now reports exactly those) and left its analysis rows reporting on a
 * document that had gone. Both go with it.
 *
 * The key is validated like every other caller-supplied one, and a key that
 * belongs to a real `files` row is refused — a draft must not be able to
 * delete a project's document.
 */
export const discardDraftAttachment = createServerFn({ method: "POST" })
  .inputValidator((s3Key: string) => s3Key)
  .handler(async ({ data: s3Key }): Promise<{ removed: boolean }> => {
    if (
      typeof s3Key !== "string" ||
      !s3Key.startsWith("uploads/") ||
      s3Key.includes("..")
    ) {
      return { removed: false };
    }

    const { getDb } = await import("@/server/dbHandle");
    const { analysisJobs, files } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    const [owner] = await db
      .select({ id: files.id, draftId: files.draftId })
      .from(files)
      .where(eq(files.s3Key, s3Key))
      .limit(1);
    if (owner && !owner.draftId) return { removed: false };
    if (owner) {
      // Registered only for a drawing read on the form: drop that read too.
      const { takeoffRuns } = await import("@/server/db/schema");
      const runs = await db
        .select({ id: takeoffRuns.id, fileIds: takeoffRuns.drawingFileIds })
        .from(takeoffRuns)
        .where(eq(takeoffRuns.draftId, owner.draftId ?? 0));
      for (const r of runs)
        if ((JSON.parse(r.fileIds) as number[]).includes(owner.id))
          await db.delete(takeoffRuns).where(eq(takeoffRuns.id, r.id));
      await db.delete(files).where(eq(files.id, owner.id));
    }
    // A Lumen original linked to a project is the project's; one linked
    // only to this draft is removed with it and marked so.
    const { lumenDraftAttachments } = await import("@/server/db/schema");
    const [lumen] = await db
      .select()
      .from(lumenDraftAttachments)
      .where(eq(lumenDraftAttachments.s3Key, s3Key))
      .limit(1);
    if (lumen?.projectId) return { removed: false };
    if (lumen)
      await db
        .update(lumenDraftAttachments)
        .set({ removedAt: new Date() })
        .where(eq(lumenDraftAttachments.id, lumen.id));

    await db.delete(analysisJobs).where(eq(analysisJobs.s3Key, s3Key));

    try {
      const { deleteFile } = await import("@/server/s3/client");
      await deleteFile(s3Key);
    } catch (err) {
      // Best-effort, and reported by the storage check if it lingers.
      console.error(
        `[storage] discardDraftAttachment: could not remove "${s3Key}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { removed: true };
  });
