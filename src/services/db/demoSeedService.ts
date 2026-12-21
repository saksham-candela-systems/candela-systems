/**
 * src/services/db/demoSeedService.ts
 *
 * Fills a cloned workspace with the demo, and takes it out again.
 *
 * ---------------------------------------------------------------------------
 * The rule that decides the whole design
 * ---------------------------------------------------------------------------
 *
 * **Every project is created by `createProjectFromIntake`, exactly as the New
 * Project form does it.** Nothing here inserts a `line_items` row.
 *
 * That is not tidiness. The intake path is the only thing that writes an
 * `intake_snapshot`, stamps a `sheet_row_id` on every line, starts
 * `sheet_revision` and `projected_revision` equal, and prices the stored
 * totals through `recomputeTotals`. Rows inserted straight into `line_items`
 * look perfect on the quote and then fall apart the moment anybody demos the
 * form, the chat or a copy: with no snapshot, `ensureSheetIdentity` treats
 * the project as legacy, rebuilds its sheet from the quote and renumbers
 * every line the first time it is opened. A demo that breaks when you click
 * the second thing is worse than no demo.
 *
 * ---------------------------------------------------------------------------
 * What is applied afterwards, and why it has to be
 * ---------------------------------------------------------------------------
 *
 * The intake form creates a NEW project with a DRAFT quote, dated now. A demo
 * needs statuses, send dates five months back, outcomes, approvals, an audit
 * trail, versions, chat and staged AI changes. Each of those goes through the
 * service that owns it — `updateQuote`, `flagQuoteForApproval`,
 * `approveApproval`, `requestChangesApproval`, `saveQuoteSnapshotFor`,
 * `saveChatMessages`, `savePendingBatch`, `saveDraft`, `savePricingSettings`.
 *
 * Three things have no service and are written here directly. Each is
 * deliberate:
 *
 *  - **`projects.status`** — only `approvalService` ever writes it, and
 *    `updateProject` refuses it by name because the sheet owns most of that
 *    table. It is not a sheet field and there is no other way to set it.
 *  - **Backdating** `created_at` / `sent_at` / `resolved_at`. Every service
 *    stamps `new Date()`, correctly: `recordQuoteOutcome` even documents why
 *    it refuses to move `decided_at` when nothing changed. A demo needs five
 *    months of history, so the timestamps are corrected after the fact.
 *  - **`quote_audit_log`** rows. `writeManualAuditLog` hardcodes
 *    `source: "manual"` and today's date; the demo needs `form`, `manual` and
 *    `lumen` spread over ten weeks. The table is an append-only log with no
 *    derived state hanging off it.
 *
 * ---------------------------------------------------------------------------
 * Anyone signed in can run it, and it is undoable
 * ---------------------------------------------------------------------------
 *
 * There is no environment flag. Seeding is a normal, visible action in
 * Settings: it says what it will create before it creates it, it records
 * every id it wrote in `demo_seed_runs`, and "Remove demo data" takes exactly
 * those rows back out again. That record is what makes the feature safe —
 * the demo projects are indistinguishable from real ones by design, so the
 * only reliable knowledge of which is which is the run row, not a naming
 * convention somebody could break.
 *
 * `requireViewer` still runs on the two functions that write, so a seed or a
 * removal is attributable to a signed-in person.
 *
 * ---------------------------------------------------------------------------
 * This replaced `scripts/seed.ts`, which was deleted
 * ---------------------------------------------------------------------------
 *
 * That script truncated six tables and inserted its own four projects
 * directly into `line_items`. It predated the sheet model, so everything it
 * wrote had no `intake_snapshot`, no `sheet_row_id` and `sheet_revision` 0 —
 * i.e. precisely the legacy shape described above. Two seeders that disagree
 * is how a demo breaks ten minutes before it starts, so there is now one.
 *
 * It was deleted rather than rewritten because it could not be rewritten
 * honestly: seeding through the real intake path means calling server
 * functions, every one of which calls `requireViewer`, which reads the
 * request's session cookie. There is no session in a `bun run` process, so a
 * command-line seeder would have had to bypass the very check that makes the
 * rest of this file attributable. Seeding is done from Settings, where there
 * is a signed-in person to attribute it to.
 */

import { createServerFn } from "@tanstack/react-start";
import { DEMO_COUNTS, type DemoSeedParts } from "@/lib/demoWorkspace";

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export type DemoStatus = {
  /** A recorded run whose data is still present. */
  seeded: boolean;
  seededAt: string | null;
  /** Projects in the workspace, demo or not. */
  projectCount: number;
  draftCount: number;
  /** Projects this run created that still exist. */
  demoProjectCount: number;
  demoDraftCount: number;
  /** What a full seed would create. */
  willCreate: typeof DEMO_COUNTS;
  /**
   * Whether the demo PROJECTS can be added without clearing anything. False
   * when the workspace already holds projects — the dialog then offers the
   * reset instead of letting the server refuse after the click. The other
   * pieces are unaffected: drafts and settings can be seeded either way.
   */
  canAdd: boolean;
};

/** What the Settings card needs to render itself. */
export const getDemoStatus = createServerFn({ method: "GET" }).handler(
  async (): Promise<DemoStatus> => {
    const { getDb } = await import("@/server/dbHandle");
    const { demoSeedRuns, projectDrafts, projects } = await import(
      "@/server/db/schema"
    );
    const { count, desc, inArray } = await import("drizzle-orm");
    const db = await getDb();

    const [[projectRow], [draftRow], runs] = await Promise.all([
      db.select({ value: count() }).from(projects),
      db.select({ value: count() }).from(projectDrafts),
      db.select().from(demoSeedRuns).orderBy(desc(demoSeedRuns.createdAt)),
    ]);

    const projectIds = runs.flatMap((r) => parseIds(r.projectIds));
    const draftIds = runs.flatMap((r) => parseIds(r.draftIds));

    // Counted rather than trusted: somebody may have deleted a demo project
    // by hand from the projects list, and the card must not offer to remove
    // twelve when three are left.
    const [livingProjects, livingDrafts] = await Promise.all([
      projectIds.length
        ? db
            .select({ id: projects.id })
            .from(projects)
            .where(inArray(projects.id, projectIds))
        : Promise.resolve([]),
      draftIds.length
        ? db
            .select({ id: projectDrafts.id })
            .from(projectDrafts)
            .where(inArray(projectDrafts.id, draftIds))
        : Promise.resolve([]),
    ]);

    const projectCount = Number(projectRow?.value ?? 0);
    return {
      seeded: runs.length > 0,
      seededAt: runs[0]?.createdAt?.toISOString() ?? null,
      projectCount,
      draftCount: Number(draftRow?.value ?? 0),
      demoProjectCount: livingProjects.length,
      demoDraftCount: livingDrafts.length,
      willCreate: DEMO_COUNTS,
      canAdd: projectCount === 0,
    };
  },
);

function parseIds(raw: string | null | undefined): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((n): n is number => Number.isInteger(n))
      : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

export type SeedDemoInput = {
  /**
   * `add` refuses when the workspace already holds projects. `replace` runs
   * the existing factory reset first, and the card says so before it is
   * pressed.
   */
  mode: "add" | "replace";
  /**
   * Which pieces to create. Omitted means all of them, so an older caller
   * gets the behaviour it was written against.
   */
  parts?: Partial<DemoSeedParts>;
};

export type SeedDemoResult = {
  /**
   * The bookkeeping row, or null when the run created nothing that has to be
   * taken out again — seeding only the company settings overwrites a row that
   * was already there and leaves no projects or drafts to remove.
   */
  runId: number | null;
  projectIds: number[];
  draftIds: number[];
  /** Counts, for the toast. */
  created: {
    projects: number;
    drafts: number;
    approvals: number;
    snapshots: number;
    chatMessages: number;
    auditEntries: number;
  };
};

export const seedDemoWorkspace = createServerFn({ method: "POST" })
  .inputValidator((input: SeedDemoInput) => input)
  .handler(async ({ data }): Promise<SeedDemoResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("seed demo data");

    const { anyDemoSeedPart, normaliseDemoSeedParts } = await import(
      "@/lib/demoWorkspace"
    );
    const parts = normaliseDemoSeedParts(data.parts);
    if (!anyDemoSeedPart(parts)) {
      throw new Error(
        "Nothing was selected to seed. Tick at least one thing to create.",
      );
    }

    const { getDb } = await import("@/server/dbHandle");
    const { demoSeedRuns, projects } = await import("@/server/db/schema");
    const { count } = await import("drizzle-orm");
    const db = await getDb();

    if (data.mode === "replace") {
      /**
       * Take our own rows out first, then reset.
       *
       * `resetWorkspace` truncates eleven tables but not `project_drafts` or
       * `demo_seed_runs`, so a reset on its own would leave the previous
       * demo's drafts behind and a run row pointing at projects that no
       * longer exist. Removing first means both are handled by code that
       * already knows what it created.
       */
      await removeDemoDataInternal();
      const { resetWorkspace } = await import("@/services/db/resetService");
      await resetWorkspace();
      // Belt and braces: a run row from before this feature tracked drafts,
      // or one whose removal half-failed, must not survive a full reset.
      await db.delete(demoSeedRuns);
    } else if (parts.projects) {
      /**
       * Only the projects collide.
       *
       * Drafts, settings and everything else can be topped up into a working
       * workspace without ambiguity, so the refusal is scoped to the one
       * piece that would leave twelve fictional jobs sitting among real ones
       * with no way to tell them apart afterwards.
       */
      const [existing] = await db.select({ value: count() }).from(projects);
      if (Number(existing?.value ?? 0) > 0) {
        throw new Error(
          "This workspace already has projects in it. Tick “Clear the workspace first” if you really want to wipe it and seed the demo, or untick “Projects and quotes” and seed the rest.",
        );
      }
    }

    const { seedDemoData } = await import("@/services/db/demoSeedRunner");
    const result = await seedDemoData(parts);

    /**
     * A run row is a removal list, so it is only written when there is
     * something on it. Recording an empty run would put a "Remove demo data"
     * button on the card that deletes nothing and then disappears.
     */
    if (result.projectIds.length === 0 && result.draftIds.length === 0) {
      return { runId: null, ...result };
    }

    const [run] = await db
      .insert(demoSeedRuns)
      .values({
        projectIds: JSON.stringify(result.projectIds),
        draftIds: JSON.stringify(result.draftIds),
      })
      .returning();

    return { runId: run.id, ...result };
  });

// ---------------------------------------------------------------------------
// Remove
// ---------------------------------------------------------------------------

export type RemoveDemoResult = {
  projectsDeleted: number;
  draftsDeleted: number;
  runsCleared: number;
  /** Projects that could not be deleted, with the reason. */
  failures: { projectId: number; message: string }[];
};

export const removeDemoData = createServerFn({ method: "POST" }).handler(
  async (): Promise<RemoveDemoResult> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("remove demo data");
    return removeDemoDataInternal();
  },
);

/**
 * The removal itself, callable from the seeder's `replace` path without
 * going back out over HTTP.
 *
 * Projects go through `deleteProject`, which already knows the strict
 * child-before-parent order every dependent table needs and is safe to
 * repeat. Re-implementing that here is how the chat messages keyed by
 * project rather than quote got missed the first time.
 */
async function removeDemoDataInternal(): Promise<RemoveDemoResult> {
  const { getDb } = await import("@/server/dbHandle");
  const { demoSeedRuns, projectDrafts, lumenMessages } = await import(
    "@/server/db/schema"
  );
  const { eq, inArray } = await import("drizzle-orm");
  const { deleteProject } = await import("@/services/db/projectService");
  const db = await getDb();

  const runs = await db.select().from(demoSeedRuns);
  if (runs.length === 0) {
    return {
      projectsDeleted: 0,
      draftsDeleted: 0,
      runsCleared: 0,
      failures: [],
    };
  }

  const projectIds = [...new Set(runs.flatMap((r) => parseIds(r.projectIds)))];
  const draftIds = [...new Set(runs.flatMap((r) => parseIds(r.draftIds)))];

  let projectsDeleted = 0;
  const failures: { projectId: number; message: string }[] = [];
  for (const projectId of projectIds) {
    try {
      await deleteProject({ data: projectId });
      projectsDeleted += 1;
    } catch (err) {
      // An id that has already gone is not a failure — somebody deleting a
      // demo project by hand is a perfectly ordinary thing to do in a demo.
      const message = err instanceof Error ? err.message : String(err);
      if (/not found|no longer exists/i.test(message)) continue;
      failures.push({ projectId, message });
    }
  }

  let draftsDeleted = 0;
  if (draftIds.length > 0) {
    // A draft's chat is keyed by `draft_id` with no foreign key, so deleting
    // the draft alone would strand it. `deleteDraft` handles that, but it
    // also deletes the draft's S3 objects — the demo drafts have none, and
    // going through it one at a time for three rows is three round trips for
    // no benefit. The messages are cleared explicitly instead.
    await db
      .delete(lumenMessages)
      .where(inArray(lumenMessages.draftId, draftIds));
    /**
     * Counted before the delete rather than from a RETURNING clause.
     *
     * The number reported back should be how many of the recorded drafts
     * were still there to remove — a draft somebody discarded by hand in the
     * meantime is not a failure, it is just already gone.
     */
    const present = await db
      .select({ id: projectDrafts.id })
      .from(projectDrafts)
      .where(inArray(projectDrafts.id, draftIds));
    await db.delete(projectDrafts).where(inArray(projectDrafts.id, draftIds));
    draftsDeleted = present.length;
  }

  /**
   * The run row goes only when its contents did.
   *
   * A run left behind after a partial failure is what lets the user press
   * Remove again and finish the job; clearing it regardless would orphan
   * whatever was left and there would be no record of what to chase.
   */
  let runsCleared = 0;
  if (failures.length === 0) {
    for (const run of runs) {
      await db.delete(demoSeedRuns).where(eq(demoSeedRuns.id, run.id));
      runsCleared += 1;
    }
  }

  return { projectsDeleted, draftsDeleted, runsCleared, failures };
}
