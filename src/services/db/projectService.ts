import { createServerFn } from "@tanstack/react-start";
import { SHEET_FIELDS } from "@/lib/sheetModel";
import type { NewProject } from "@/server/db/schema";

// ---------------------------------------------------------------------------
// What `updateProject` is allowed to write
// ---------------------------------------------------------------------------

/**
 * The project fields the costing sheet does NOT own.
 *
 * Everything else on `projects` is either derived from the sheet by
 * `projectColumnsFromSheet` (name, customer, the address, the budgets, the
 * rates…) or is the sheet's own bookkeeping (`intake_snapshot`,
 * `sheet_revision`, `projected_revision`). Writing one of those here would go
 * round the single write path: the column and the snapshot would disagree,
 * and the very next sheet write would quietly put the column back.
 *
 * So this is a whitelist, not a `Partial<NewProject>`. The old signature
 * spread a client-supplied object straight into `.set()` — the same open side
 * door that was closed on `line_items` — which let any editor overwrite the
 * snapshot, the revision counters or the reference code.
 */
export const PROJECT_EDITABLE_FIELDS = [
  "contactPerson",
  "contactEmail",
  "buildingType",
  "utilityCompany",
  "scope",
  "marginTargetPct",
] as const;

export type ProjectEditableField = (typeof PROJECT_EDITABLE_FIELDS)[number];

/** The only shape `updateProject` accepts. */
export type UpdateProjectFields = Partial<
  Record<ProjectEditableField, string | null>
>;

/**
 * `projects` columns the sheet write derives from the snapshot.
 *
 * Kept as a literal list rather than imported from `sheetWriteService`:
 * that module reaches for the database, and this one is called from the
 * browser. The two are tied together by `projectService.test.ts`, which
 * refuses every one of these names.
 */
const SHEET_OWNED_COLUMNS = [
  "name",
  "customer",
  "address",
  "buildingUnit",
  "city",
  "state",
  "postalCode",
  "country",
  "model",
  "fixtureCount",
  "notes",
  "internalLaborRate",
  "materialSupplyMode",
  "incentivesEnabled",
  "incentiveAmount",
  "incentiveProgramName",
  "energyRatePerKwh",
  "annualOperatingHours",
  "incentivePerWatt",
  "salesTaxPct",
  "equipmentBudget",
  "equipmentBudgetNotes",
  "dumpsterBudget",
  "dumpsterBudgetNotes",
  "sampleBudget",
  "sampleBudgetNotes",
  "miscCostsBudget",
  "miscCostsNotes",
  "additionalItems",
] as const;

/** The sheet's own bookkeeping. Nothing outside the write path may touch it. */
const SHEET_BOOKKEEPING_COLUMNS = [
  "intakeSnapshot",
  "intakeSnapshotVersion",
  "sheetRevision",
  "projectedRevision",
  "sheetReconciledAt",
] as const;

const EDITABLE = new Set<string>(PROJECT_EDITABLE_FIELDS);
const SHEET_OWNED = new Set<string>([
  ...SHEET_OWNED_COLUMNS,
  ...SHEET_BOOKKEEPING_COLUMNS,
  // The sheet payload's own field names, so `projectName` is refused as
  // plainly as the `name` column it feeds.
  ...SHEET_FIELDS,
]);

/** Why a field was refused, in words the person reading it can act on. */
function rejectionFor(field: string): string {
  if (SHEET_OWNED.has(field)) {
    return `${field} is owned by the costing sheet — change it on the form or through a sheet op`;
  }
  if (field === "referenceCode") {
    return `${field} is set when the project is created and cannot be changed`;
  }
  return `${field} cannot be changed through updateProject`;
}

/**
 * Keeps only the whitelisted fields, and throws on anything else.
 *
 * Exported so the guard test can check the rule without a database.
 */
export function assertEditableProjectFields(
  data: Record<string, unknown>,
): UpdateProjectFields {
  const refused = Object.keys(data).filter((key) => !EDITABLE.has(key));
  if (refused.length > 0) {
    throw new Error(refused.map(rejectionFor).join("; "));
  }
  return data as UpdateProjectFields;
}

export const listProjects = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getDb } = await import("@/server/dbHandle");
    const { projects } = await import("@/server/db/schema");
    const { desc } = await import("drizzle-orm");
    const db = await getDb();
    return db.select().from(projects).orderBy(desc(projects.createdAt));
  },
);

export const getProject = createServerFn({ method: "GET" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, files } = await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const db = await getDb();
    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, id));
    if (!project) throw new Error("Project not found");
    const [projectQuotes, projectFiles] = await Promise.all([
      db
        .select()
        .from(quotes)
        .where(eq(quotes.projectId, id))
        .orderBy(desc(quotes.createdAt)),
      db
        .select()
        .from(files)
        .where(eq(files.projectId, id))
        .orderBy(desc(files.uploadedAt)),
    ]);
    return { project, quotes: projectQuotes, files: projectFiles };
  });

export const createProject = createServerFn({ method: "POST" })
  .inputValidator(
    (input: Omit<NewProject, "id" | "createdAt" | "updatedAt">) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("start a project");

    const { getDb } = await import("@/server/dbHandle");
    const { projects } = await import("@/server/db/schema");
    const db = await getDb();
    const [row] = await db.insert(projects).values(data).returning();
    return row;
  });

/**
 * Changes the project fields the costing sheet does not own.
 *
 * Only `PROJECT_EDITABLE_FIELDS` may be written. Anything the sheet owns —
 * the name, the customer, the address, the budgets, the rates, the snapshot
 * and the revision counters — is refused by name, because writing it here
 * would bypass the single sheet write path and be reverted by the next one.
 */
export const updateProject = createServerFn({ method: "POST" })
  .inputValidator((input: { id: number; data: UpdateProjectFields }) => input)
  .handler(async ({ data: { id, data } }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("edit a project");

    const fields = assertEditableProjectFields(
      (data ?? {}) as Record<string, unknown>,
    );

    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();

    // Read before writing, so the history records what the database actually
    // said rather than what the browser believed when the page was opened.
    const [previous] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, id));

    const [row] = await db
      .update(projects)
      .set({ ...fields, updatedAt: new Date() })
      .where(eq(projects.id, id))
      .returning();

    /**
     * These six are the customer-facing details printed on the quote, so
     * their history belongs with the quote's. They are NOT sheet fields —
     * the sheet write logs everything it owns — which is exactly why they
     * have to be logged here or not at all.
     */
    if (previous && row) {
      const { recordChangeEntries, PROJECT_AUDIT_LABELS } = await import(
        "@/lib/auditEntries"
      );
      const { writeAuditChangeSet } = await import("@/server/auditLog");
      const entries = recordChangeEntries({
        before: previous,
        after: fields as Record<string, unknown>,
        labels: PROJECT_AUDIT_LABELS,
        opType: "update_project_field",
      });
      if (entries.length > 0) {
        const [quote] = await db
          .select({ id: quotes.id })
          .from(quotes)
          .where(eq(quotes.projectId, id))
          .limit(1);
        if (quote) {
          await writeAuditChangeSet({
            quoteId: quote.id,
            source: "manual",
            entries,
          });
        }
      }
    }

    return row;
  });

/**
 * Removes a project and everything hanging off it.
 *
 * ---------------------------------------------------------------------------
 * Every dependent first, the project row last
 * ---------------------------------------------------------------------------
 *
 * Most of these foreign keys are ON DELETE NO ACTION, so a child row left
 * behind doesn't cascade — it aborts the whole delete with a constraint
 * violation, AFTER the earlier statements have already run. Neon's HTTP driver
 * has no interactive transactions, so there is nothing to roll back: whatever
 * got through, got through.
 *
 * That is not a theoretical risk. Two rounds of it have shipped:
 *
 *  - `analysis_jobs` and `ai_suggestions` were missed originally, so any
 *    project whose documents had been read by the AI could not be deleted.
 *  - The form's chat writes `lumen_messages` with a `project_id` and a NULL
 *    `quote_id`, and this only ever deleted them BY QUOTE ID. So the final
 *    `DELETE FROM projects` violated that FK — after the quotes, line items,
 *    approvals and snapshots were gone — leaving a project with no quote,
 *    which then fails to open at all.
 *
 * Hence the shape below: read what is needed, then delete strictly
 * child-before-parent, with the project row itself the very last statement.
 * Repeating the whole thing is safe, which is what makes the error message
 * below able to tell the caller to just try again.
 */
export const deleteProject = createServerFn({ method: "POST" })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("delete projects");
    const { getDb } = await import("@/server/dbHandle");
    const {
      projects,
      quotes,
      lineItems,
      approvals,
      quoteSnapshots,
      lumenMessages,
      files,
      analysisJobs,
      takeoffRuns,
      aiSuggestions,
    } = await import("@/server/db/schema");
    const { eq, inArray, or } = await import("drizzle-orm");
    const db = await getDb();

    // ── Reads first. Nothing here changes anything, so a failure is clean.
    const projectQuotes = await db
      .select({ id: quotes.id })
      .from(quotes)
      .where(eq(quotes.projectId, id));
    const quoteIds = projectQuotes.map((q) => q.id);

    // The project's documents: the rows are about to go, and the stored
    // objects have to go with them or they linger in the bucket as orphans
    // (see the storage check on Audits & Files).
    const projectFiles = await db
      .select({ id: files.id, s3Key: files.s3Key })
      .from(files)
      .where(eq(files.projectId, id));
    const fileIds = projectFiles.map((f) => f.id);

    /**
     * What has already been removed, so a failure part-way through can say so.
     *
     * A delete that stops half-way and reports "please try again" is how a
     * project with no quote came to exist in the first place — the caller
     * needs to know the project is still there and that some of its data
     * isn't.
     */
    const removed: string[] = [];
    let step = "starting";

    try {
      // 1. The form's chat. FIRST, and by project id: these rows have a null
      //    `quote_id`, so deleting chat history by quote misses them and the
      //    project delete at the end fails on their foreign key.
      step = "removing the project's chat history";
      await db.delete(lumenMessages).where(eq(lumenMessages.projectId, id));
      removed.push("chat history");

      if (quoteIds.length > 0) {
        // 2. The quote chain, child rows before the quotes themselves.
        //    `quote_pending_changes` and `quote_audit_log` are ON DELETE
        //    CASCADE, so the database handles those.
        step = "removing the quote's chat history";
        await db
          .delete(lumenMessages)
          .where(inArray(lumenMessages.quoteId, quoteIds));

        step = "removing approvals";
        await db.delete(approvals).where(inArray(approvals.quoteId, quoteIds));
        removed.push("approvals");

        step = "removing saved quote versions";
        await db
          .delete(quoteSnapshots)
          .where(inArray(quoteSnapshots.quoteId, quoteIds));
        removed.push("saved versions");

        step = "removing costing lines";
        await db.delete(lineItems).where(inArray(lineItems.quoteId, quoteIds));
        removed.push("costing lines");

        step = "removing the quote";
        await db.delete(quotes).where(eq(quotes.projectId, id));
        removed.push("the quote");
      }

      // 3. Analysis jobs reference BOTH the project and its files, so either
      //    reference alone would block the delete.
      step = "removing document analysis records";
      await db
        .delete(analysisJobs)
        .where(
          fileIds.length > 0
            ? or(
                eq(analysisJobs.projectId, id),
                inArray(analysisJobs.fileId, fileIds),
              )
            : eq(analysisJobs.projectId, id),
        );
      removed.push("document analysis");

      // 4. AI suggestions are training data and stand on their own (the
      //    documents, the proposal and what was actually submitted are all
      //    stored inline). So unlink them rather than throwing them away —
      //    deleting a project shouldn't erase the record of what the AI
      //    proposed and what a human changed it to.
      step = "unlinking AI suggestions";
      await db
        .update(aiSuggestions)
        .set({ projectId: null })
        .where(eq(aiSuggestions.projectId, id));

      // 5. Best-effort storage cleanup, before the rows that name the objects
      //    go. A failure here must not stop the delete — a leftover object is
      //    recoverable from Audits & Files, an undeletable project is not.
      const storedKeys = projectFiles
        .map((f) => f.s3Key)
        .filter((k): k is string => Boolean(k));
      if (storedKeys.length > 0) {
        try {
          const { deleteFile } = await import("@/server/s3/client");
          for (const key of storedKeys) {
            await deleteFile(key);
          }
        } catch (err) {
          console.error(
            `[storage] deleteProject(${id}): could not remove ${storedKeys.length} object(s):`,
            err,
          );
        }
      }

      // Drawing reads reference both the project and its files (via their
      // sheets). Their sheets, rows, detections, issues, corrections and
      // exports are ON DELETE CASCADE from the run.
      step = "removing drawing reads";
      await db.delete(takeoffRuns).where(eq(takeoffRuns.projectId, id));
      removed.push("drawing reads");

      step = "removing documents";
      await db.delete(files).where(eq(files.projectId, id));
      removed.push("documents");

      // 6. The project row itself, last, once nothing references it.
      step = "removing the project";
      await db.delete(projects).where(eq(projects.id, id));
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err);
      console.error(`[deleteProject] ${id} failed while ${step}:`, err);
      throw new Error(
        `This project could not be deleted while ${step}. It still exists, ` +
          `but ${removed.length > 0 ? `its ${removed.join(", ")} ${removed.length === 1 ? "has" : "have"} already been removed` : "nothing has been removed yet"}. ` +
          `Deleting it again is safe and will finish the job. (${cause})`,
      );
    }
  });
