/**
 * src/services/db/cloneProjectService.ts
 *
 * Copying a whole project to start the next one.
 *
 * The customer's reason matters here: building the line-by-line columns and
 * the formulas behind them is the slow part, so what they are copying is the
 * STRUCTURE — "at least it would have the columns and the formulas behind
 * it". That makes `quotes.customColumns`, `line_items.customFields` and
 * `projects.intakeSnapshot` the payload, not incidental extras, which is
 * exactly what the previous field-by-field `duplicateQuote` dropped.
 *
 * What is copied and what is reset lives in `./cloneProjectRules`, next to
 * the guard test that makes a new column fail loudly instead of silently
 * vanishing from every copy.
 *
 * ONE entry point, with a `mode`, so "copy" and a future "template" can never
 * become two divergent implementations of the same operation.
 */

import { createServerFn } from "@tanstack/react-start";
import type { DraftPayload } from "@/services/db/draftService";

export type CloneMode =
  /** A working copy of this project, opened as a fresh draft. */
  | "copy"
  /**
   * Reserved: a reusable starting point (structure, no customer or pricing).
   * Declared now so the caller's shape doesn't change when it arrives, and
   * so nobody writes a second clone function to get it.
   */
  | "template";

export type CloneProjectResult = {
  projectId: number;
  quoteId: number;
  referenceCode: string;
  name: string;
  /** How many line items came across — shown in the toast. */
  lineItemCount: number;
  /** How many custom sheet columns came across. */
  customColumnCount: number;
};

export const cloneProject = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { sourceProjectId: number; mode?: CloneMode }) => input,
  )
  .handler(async ({ data }): Promise<CloneProjectResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("copy a project");

    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems } = await import("@/server/db/schema");
    const { eq, asc } = await import("drizzle-orm");
    const { nextCopyName } = await import("@/lib/copyNaming");
    const { cloneLineItemRow, cloneProjectRow, cloneQuoteRow } = await import(
      "./cloneProjectRules"
    );
    const db = await getDb();

    const mode: CloneMode = data.mode ?? "copy";
    if (mode !== "copy") {
      // Better an honest error than a half-implemented mode that quietly
      // behaves like "copy".
      throw new Error(`Clone mode "${mode}" isn't available yet.`);
    }

    const [srcProject] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, data.sourceProjectId));
    if (!srcProject) throw new Error("That project no longer exists.");

    const [srcQuote] = await db
      .select()
      .from(quotes)
      .where(eq(quotes.projectId, data.sourceProjectId));
    if (!srcQuote) throw new Error("That project has no quote to copy.");

    const srcItems = await db
      .select()
      .from(lineItems)
      .where(eq(lineItems.quoteId, srcQuote.id))
      .orderBy(asc(lineItems.sortOrder), asc(lineItems.id));

    /**
     * Names and codes are chosen against what is actually stored, so copying
     * the same project twice gives `-COPY` then `-COPY-2`, and copying a copy
     * never produces `-COPY-COPY`.
     */
    const [existing, existingQuotes] = await Promise.all([
      db
        .select({ name: projects.name, referenceCode: projects.referenceCode })
        .from(projects),
      db.select({ quoteNumber: quotes.quoteNumber }).from(quotes),
    ]);

    const referenceCode = nextCopyName(
      srcProject.referenceCode,
      existing.map((row) => row.referenceCode),
    );
    const name = nextCopyName(
      srcProject.name,
      existing.map((row) => row.name),
    );
    const quoteNumber = nextCopyName(
      srcQuote.quoteNumber,
      existingQuotes.map((row) => row.quoteNumber),
    );

    const [newProject] = await db
      .insert(projects)
      .values(cloneProjectRow(srcProject, { referenceCode, name }))
      .returning();

    const [newQuote] = await db
      .insert(quotes)
      .values(
        cloneQuoteRow(srcQuote, { projectId: newProject.id, quoteNumber }),
      )
      .returning();

    if (srcItems.length > 0) {
      await db
        .insert(lineItems)
        .values(srcItems.map((item) => cloneLineItemRow(item, newQuote.id)));
    }

    /**
     * Counted from what was actually copied, so the toast can say what the
     * user got rather than promising it. A malformed `customColumns` reads as
     * zero columns instead of failing a copy that otherwise worked.
     */
    let customColumnCount = 0;
    try {
      const parsed = JSON.parse(newQuote.customColumns ?? "[]");
      if (Array.isArray(parsed)) customColumnCount = parsed.length;
    } catch {
      customColumnCount = 0;
    }

    /**
     * Open the copy's history, and say what it is a copy of.
     *
     * A copy starts with the original's figures and none of its history —
     * which is correct, the two are separate jobs — so without this entry a
     * reader has no way to tell a copy from a project typed in by hand, and
     * no route back to where its numbers came from.
     *
     * Best-effort: the copy already exists by this point.
     */
    try {
      const { writeAuditChangeSet } = await import("@/server/auditLog");
      const { projectCreationEntries } = await import("@/lib/auditEntries");
      const { reconstructIntakeSnapshot } = await import(
        "@/services/db/projectIntakeService"
      );
      const sheet = readCloneSheet(newProject, newQuote, srcItems, () =>
        reconstructIntakeSnapshot(
          newProject as never,
          newQuote as never,
          srcItems as never,
        ),
      );
      await writeAuditChangeSet({
        quoteId: newQuote.id,
        source: "form",
        entries: projectCreationEntries(sheet, {
          referenceCode: newProject.referenceCode,
          quoteNumber: newQuote.quoteNumber,
          lineCount: srcItems.length,
          grandTotal: Number(newQuote.grandTotal ?? 0) || null,
          copiedFrom: `${srcProject.referenceCode} (${srcProject.name})`,
        }),
      });
    } catch (err) {
      console.error("[cloneProject] could not open the copy's history", err);
    }

    return {
      projectId: newProject.id,
      quoteId: newQuote.id,
      referenceCode: newProject.referenceCode,
      name: newProject.name,
      lineItemCount: srcItems.length,
      customColumnCount,
    };
  });

/**
 * The copy's sheet, for describing it.
 *
 * Prefers the stored intake snapshot — which the clone carries over verbatim
 * — and rebuilds from the columns and line items only when there isn't one,
 * exactly as the form does. Either way a failure here costs the description
 * and never the copy.
 */
function readCloneSheet(
  project: { intakeSnapshot: string | null },
  _quote: unknown,
  _items: unknown,
  rebuild: () => DraftPayload,
): DraftPayload {
  if (project.intakeSnapshot) {
    try {
      return JSON.parse(project.intakeSnapshot) as DraftPayload;
    } catch {
      // Fall through and rebuild — a malformed snapshot is exactly the case
      // the reconstruction exists for.
    }
  }
  return rebuild();
}
