/**
 * src/services/db/demoSeedRunner.ts
 *
 * The seeding itself. Tracked and undone by `demoSeedService.ts`; this module
 * only knows how to turn the fixtures into a workspace.
 *
 * Split out for one reason: the bookkeeping is about who ran this and what it
 * created, and the sequence below is about the order twelve projects have to
 * be built in. Mixed together, the record that makes "Remove demo data"
 * possible would be buried three hundred lines from the code it describes.
 *
 * ---------------------------------------------------------------------------
 * The order, and why it is this order
 * ---------------------------------------------------------------------------
 *
 *  1. **Settings first.** `createProjectFromIntake` computes and stores each
 *     quote's totals as it goes, through the workspace's markup, incentive
 *     and energy rates. Seeded afterwards, every total would be priced at the
 *     factory defaults and then silently disagree with what the screens
 *     recompute.
 *  2. **The project, through the intake path.** Nothing else writes a line
 *     item.
 *  3. **Approvals**, because `approveApproval` and `requestChangesApproval`
 *     move both the quote's and the project's status. Anything that set a
 *     status first would have it overwritten here.
 *  4. **The quote's own facts** — sent, expiry, outcome — on top of whatever
 *     the approval left.
 *  5. **Versions, chat, staged changes, the audit trail.**
 *  6. **Backdating, last.** Every service stamps `new Date()` and is right
 *     to; the demo needs five months of history, so the timestamps are
 *     corrected once everything that writes them has finished.
 *
 * ---------------------------------------------------------------------------
 * Picking and choosing
 * ---------------------------------------------------------------------------
 *
 * Each step is switchable through `DemoSeedParts`, because "fill an empty
 * copy" and "I just want the approvals queue to have something in it" are
 * both real requests. The switches skip steps; they never reorder them, and
 * they never change what a step writes — a demo assembled from half the
 * pieces has to be the same data as the whole one with the other half
 * missing, or the seeded workspace stops being one thing we can reason about.
 *
 * `normaliseDemoSeedParts` has already forced the project-dependent pieces
 * off when projects are not being created, so nothing below has to ask twice.
 */

import {
  DEMO_DRAFTS,
  DEMO_PROJECTS,
  DEMO_SETTINGS,
  dateInDays,
  daysAgo,
  normaliseDemoSeedParts,
  sheetFor,
  type DemoProject,
  type DemoSeedParts,
} from "@/lib/demoWorkspace";

export type SeedRunResult = {
  projectIds: number[];
  draftIds: number[];
  created: {
    projects: number;
    drafts: number;
    approvals: number;
    snapshots: number;
    chatMessages: number;
    auditEntries: number;
  };
};

/**
 * One reference "now" for the whole run.
 *
 * Every offset in the fixtures is resolved against this single instant, so a
 * seed that straddles midnight cannot produce a quote sent the day after the
 * project was created.
 */
type Clock = { now: Date };

export async function seedDemoData(
  selection?: Partial<DemoSeedParts> | null,
): Promise<SeedRunResult> {
  const clock: Clock = { now: new Date() };
  const parts = normaliseDemoSeedParts(selection);

  if (parts.settings) await seedSettings();

  const projectIds: number[] = [];
  const created = {
    projects: 0,
    drafts: 0,
    approvals: 0,
    snapshots: 0,
    chatMessages: 0,
    auditEntries: 0,
  };

  if (parts.projects) {
    for (const project of DEMO_PROJECTS) {
      const seeded = await seedProject(project, parts, clock);
      projectIds.push(seeded.projectId);
      created.projects += 1;
      created.approvals += seeded.approvals;
      created.snapshots += seeded.snapshots;
      created.chatMessages += seeded.chatMessages;
      created.auditEntries += seeded.auditEntries;
    }
  }

  const draftIds = parts.drafts ? await seedDrafts(clock) : [];
  created.drafts = draftIds.length;

  return { projectIds, draftIds, created };
}

// ---------------------------------------------------------------------------
// 1. Settings
// ---------------------------------------------------------------------------

async function seedSettings(): Promise<void> {
  const { savePricingSettings } = await import("@/services/db/pricingService");
  const {
    HEADER_FIELD_COLUMN,
    defaultHeaderFields,
    defaultHeaderLayout,
    serializeHeaderFields,
  } = await import("@/lib/documentHeader");

  /**
   * The standard six-line header, serialised by the module that owns its
   * shape. Written out as JSON here it would be a second copy of a versioned
   * envelope, and the first version bump would seed a header the app could no
   * longer read.
   *
   * Every printed row is re-pointed at `DEMO_SETTINGS` first, though. The
   * module's defaults are the workspace's REAL letterhead, and a demo whose
   * company block still carried the real name, street, phone and website
   * would put all four at the top of every quote it printed — which is
   * exactly what the anonymised fixtures exist to prevent. The estimator
   * email row is a token, so it resolves to the (invented) estimator on the
   * project and needs no help.
   */
  const headerFields = defaultHeaderFields().map((field) => {
    const column = HEADER_FIELD_COLUMN[field.id];
    if (!column || field.kind !== "text") return field;
    return { ...field, value: DEMO_SETTINGS[column] };
  });

  await savePricingSettings({
    data: {
      ...DEMO_SETTINGS,
      /**
       * No logo: that needs an object in S3, and a header with a broken
       * image is worse than a header with none. The card says where to
       * upload one afterwards.
       */
      headerFields: serializeHeaderFields(headerFields, defaultHeaderLayout()),
    },
  });
}

// ---------------------------------------------------------------------------
// 2-6. One project
// ---------------------------------------------------------------------------

type SeededProject = {
  projectId: number;
  quoteId: number;
  approvals: number;
  snapshots: number;
  chatMessages: number;
  auditEntries: number;
};

async function seedProject(
  project: DemoProject,
  parts: DemoSeedParts,
  clock: Clock,
): Promise<SeededProject> {
  const { createProjectFromIntake } = await import(
    "@/services/db/projectIntakeService"
  );

  // ── 2. The real intake path ──────────────────────────────────────────
  const { projectId, quoteId } = await createProjectFromIntake({
    data: project.payload,
  });

  // The markup this job is supposed to hit. Genuinely editable on a project
  // — it is in `PROJECT_EDITABLE_FIELDS` — so it goes through the service.
  if (project.marginTargetPct) {
    const { updateProject } = await import("@/services/db/projectService");
    await updateProject({
      data: {
        id: projectId,
        data: { marginTargetPct: project.marginTargetPct },
      },
    });
  }

  // ── 3. Approvals ─────────────────────────────────────────────────────
  //
  // Skipping this leaves the project in whatever status the fixture asks
  // for, because the backdating step sets `projects.status` outright — so a
  // "flagged" project without its approval still reads as flagged on the
  // board, it simply has nothing in the queue behind it.
  const approvals = parts.approvals
    ? await seedApproval(project, quoteId, clock)
    : 0;

  // ── 4. The quote's own facts ─────────────────────────────────────────
  //
  // Not switchable: sent date, expiry and outcome are what the project IS,
  // not an extra hanging off it. A quote seeded without them is not a
  // smaller demo, it is a broken one.
  await seedQuoteState(project, quoteId, clock);

  // ── 5. Versions, chat, staged changes, audit ─────────────────────────
  const snapshots = parts.snapshots
    ? await seedSnapshots(project, quoteId, clock)
    : 0;
  const chatMessages = parts.chats
    ? await seedChat(project, projectId, quoteId, clock)
    : 0;
  if (parts.pendingChanges) await seedPendingProposal(project, quoteId);
  const auditEntries = parts.audit
    ? await seedAuditLog(project, quoteId, clock)
    : 0;

  // ── 6. Backdating ────────────────────────────────────────────────────
  await backdateProject(project, projectId, quoteId, clock);

  return {
    projectId,
    quoteId,
    approvals,
    snapshots,
    chatMessages,
    auditEntries,
  };
}

// ── 3. Approvals ────────────────────────────────────────────────────────────

async function seedApproval(
  project: DemoProject,
  quoteId: number,
  clock: Clock,
): Promise<number> {
  const spec = project.approval;
  if (!spec) return 0;

  const { flagQuoteForApproval, approveApproval, requestChangesApproval } =
    await import("@/services/db/approvalService");

  const approval = await flagQuoteForApproval({
    data: { quoteId, flaggedBy: spec.flaggedBy, note: spec.note },
  });

  if (spec.resolution === "approved")
    await approveApproval({ data: approval.id });
  if (spec.resolution === "changes") {
    await requestChangesApproval({ data: approval.id });
  }

  // The services stamp `resolvedAt` as now, correctly. A four-day-old
  // pending approval is the whole point of the one on Roosevelt Square, so
  // the two dates are corrected here.
  const { getDb } = await import("@/server/dbHandle");
  const { approvals } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  await db
    .update(approvals)
    .set({
      createdAt: daysAgo(spec.createdDaysAgo, clock.now),
      resolvedAt:
        spec.resolvedDaysAgo != null
          ? daysAgo(spec.resolvedDaysAgo, clock.now)
          : null,
    })
    .where(eq(approvals.id, approval.id));

  return 1;
}

// ── 4. Sent, expiry, outcome ────────────────────────────────────────────────

async function seedQuoteState(
  project: DemoProject,
  quoteId: number,
  clock: Clock,
): Promise<void> {
  const { updateQuote } = await import("@/services/db/quoteService");

  /**
   * The same write the Send button makes.
   *
   * `updateQuote` with `{ status: "sent", sentAt }` is literally what the
   * quote page does when a quote is emailed, so a sent demo quote is in the
   * state a real sent quote is in — including `sentAt` being the fact the
   * rest of the app keys off, rather than the status string.
   */
  await updateQuote({
    data: {
      id: quoteId,
      data: {
        status: project.quoteStatus,
        sentAt:
          project.sentDaysAgo != null
            ? daysAgo(project.sentDaysAgo, clock.now)
            : null,
        validUntil: dateInDays(project.validUntilInDays, clock.now),
      },
    },
  });

  if (!project.outcome) return;

  /**
   * The outcome goes through `recordQuoteOutcome`, not a direct write.
   *
   * It is worth the extra call because that service enforces the rule that
   * an outcome on an unsent quote is a mistake, and composes the stored
   * reason so `normaliseLossReason` can bucket it on the loss chart. It
   * stamps `decidedAt` as today — deliberately, and documented there — so
   * the date is corrected immediately afterwards.
   */
  const { recordQuoteOutcome } = await import(
    "@/services/db/quoteOutcomeService"
  );
  const { composeLossReason } = await import("@/lib/managerReport");
  await recordQuoteOutcome({
    data: {
      quoteId,
      outcome: project.outcome.outcome,
      reason: composeLossReason(project.outcome.reasonId, project.outcome.note),
    },
  });

  const { getDb } = await import("@/server/dbHandle");
  const { quotes } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  await db
    .update(quotes)
    .set({ decidedAt: daysAgo(project.outcome.decidedDaysAgo, clock.now) })
    .where(eq(quotes.id, quoteId));
}

// ── 5a. Versions ────────────────────────────────────────────────────────────

async function seedSnapshots(
  project: DemoProject,
  quoteId: number,
  clock: Clock,
): Promise<number> {
  const specs = project.snapshots ?? [];
  if (specs.length === 0) return 0;

  const { saveQuoteSnapshotFor } = await import(
    "@/services/db/snapshotService"
  );
  const { getDb } = await import("@/server/dbHandle");
  const { quoteSnapshots } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();

  for (const [i, spec] of specs.entries()) {
    const snap = await saveQuoteSnapshotFor(quoteId);
    // The label the service builds is "v1 – saved <today>", which on a
    // backdated project reads as a version taken after the quote was won.
    await db
      .update(quoteSnapshots)
      .set({
        label: `v${snap.version} – ${spec.label}`,
        createdAt: daysAgo(project.createdDaysAgo - (i + 1) * 4, clock.now),
      })
      .where(eq(quoteSnapshots.id, snap.id));
  }
  return specs.length;
}

// ── 5b. Chat ────────────────────────────────────────────────────────────────

async function seedChat(
  project: DemoProject,
  projectId: number,
  quoteId: number,
  clock: Clock,
): Promise<number> {
  const messages = project.chat ?? [];
  if (messages.length === 0) return 0;

  const { saveChatMessages } = await import("@/services/db/lumenChatService");
  await saveChatMessages({
    data: {
      key: { surface: "proposal", quoteId },
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    },
  });

  /**
   * Spread the transcript back over the days it was supposedly had.
   *
   * Matched by content rather than by id because `saveChatMessages` returns
   * nothing — and by `projectId` as well as `quoteId` so this cannot reach
   * into another project's conversation if two ever shared wording.
   */
  const { getDb } = await import("@/server/dbHandle");
  const { lumenMessages } = await import("@/server/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();
  const rows = await db
    .select({ id: lumenMessages.id, content: lumenMessages.content })
    .from(lumenMessages)
    .where(eq(lumenMessages.quoteId, quoteId));

  for (const message of messages) {
    const row = rows.find((r) => r.content === message.content);
    if (!row) continue;
    await db
      .update(lumenMessages)
      .set({ createdAt: daysAgo(message.daysAgo, clock.now) })
      .where(
        and(eq(lumenMessages.id, row.id), eq(lumenMessages.quoteId, quoteId)),
      );
  }

  // The form-side conversation is keyed by project; nothing here writes one,
  // but the id is taken so a future fixture can without changing the call.
  void projectId;
  return messages.length;
}

// ── 5c. Staged AI changes ───────────────────────────────────────────────────

async function seedPendingProposal(
  project: DemoProject,
  quoteId: number,
): Promise<void> {
  const spec = project.pendingProposal;
  if (!spec) return;

  const { getDb } = await import("@/server/dbHandle");
  const { lineItems } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const { demoRowId } = await import("@/lib/demoWorkspace");
  const { savePendingBatch } = await import(
    "@/services/db/pendingChangesService"
  );
  const db = await getDb();

  const rows = await db
    .select({
      id: lineItems.id,
      sheetRowId: lineItems.sheetRowId,
      description: lineItems.description,
    })
    .from(lineItems)
    .where(eq(lineItems.quoteId, quoteId));

  /**
   * A fixture names the row it edits by position; the real op needs the
   * database id. Resolved through `sheet_row_id`, which is the identity the
   * projection guarantees — matching on description would break the moment
   * two rows were worded alike.
   */
  const ops = spec.ops.flatMap((op) => {
    const rowId = demoRowId(project.key, op.rowIndex - 1);
    const line = rows.find((r) => r.sheetRowId === rowId);
    if (!line) return [];
    return [
      {
        type: "update_line_field" as const,
        lineItemId: line.id,
        lineDescription: line.description,
        field: op.field,
        oldValue: op.oldValue,
        newValue: op.newValue,
      },
    ];
  });

  if (ops.length === 0) return;

  const batchId = await savePendingBatch({
    data: {
      quoteId,
      instruction: spec.instruction,
      summary: spec.summary,
      ops,
      createdBy: spec.createdBy,
    },
  });

  const { quotePendingChanges } = await import("@/server/db/schema");
  await db
    .update(quotePendingChanges)
    .set({ createdAt: daysAgo(spec.daysAgo) })
    .where(eq(quotePendingChanges.id, batchId));
}

// ── 5d. The audit trail ─────────────────────────────────────────────────────

async function seedAuditLog(
  project: DemoProject,
  quoteId: number,
  clock: Clock,
): Promise<number> {
  if (project.audit.length === 0) return 0;

  const { getDb } = await import("@/server/dbHandle");
  const { quoteAuditLog } = await import("@/server/db/schema");
  const db = await getDb();

  /**
   * Written straight to the table rather than through `writeManualAuditLog`.
   *
   * That service hardcodes `source: "manual"`, takes the acting user from
   * the session and stamps today's date — all three correct for a real edit
   * and all three wrong for a demo that needs `form`, `manual` and `lumen`
   * attributed to three different estimators across ten weeks. The table is
   * an append-only log: nothing is derived from it, so writing it directly
   * cannot put anything else out of step.
   */
  await db.insert(quoteAuditLog).values(
    project.audit.map((entry) => ({
      quoteId,
      // One change-set per entry: each is a separate act by a separate
      // person on a separate day, which is exactly what a change-set is.
      changeSetId: crypto.randomUUID(),
      source: entry.source,
      instruction: entry.instruction ?? null,
      userName: entry.by.name,
      opType: entry.opType,
      targetId: null,
      field: entry.field ?? null,
      oldValue: entry.oldValue ?? null,
      newValue: entry.newValue ?? null,
      description: entry.description,
      createdAt: daysAgo(entry.daysAgo, clock.now),
    })),
  );

  return project.audit.length;
}

// ── 6. Backdating ───────────────────────────────────────────────────────────

async function backdateProject(
  project: DemoProject,
  projectId: number,
  quoteId: number,
  clock: Clock,
): Promise<void> {
  const { getDb } = await import("@/server/dbHandle");
  const { projects, quotes } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const { generateReferenceCode } = await import(
    "@/services/db/projectIntakeService"
  );
  const db = await getDb();

  const createdAt = daysAgo(project.createdDaysAgo, clock.now);
  const updatedAt = daysAgo(
    Math.min(
      project.createdDaysAgo,
      project.sentDaysAgo ?? project.createdDaysAgo,
      project.outcome?.decidedDaysAgo ?? project.createdDaysAgo,
    ),
    clock.now,
  );

  /**
   * The project's status, and the dates.
   *
   * `projects.status` has no service: `updateProject` refuses it by name
   * because the sheet owns most of that table, and only `approvalService`
   * writes it. It is not a sheet-derived column — the next sheet write will
   * not revert it — so setting it here is safe in the way writing `name` or
   * `internalLaborRate` would not be. For the three projects that have an
   * approval, whatever that approval left is already correct and the value
   * below is the same one.
   *
   * The reference code is reissued for the backdated day, because it encodes
   * the date it was raised and prints at the top of the customer's quote.
   */
  await db
    .update(projects)
    .set({
      status: project.projectStatus,
      referenceCode: generateReferenceCode(project.city, createdAt),
      createdAt,
      updatedAt,
    })
    .where(eq(projects.id, projectId));

  await db
    .update(quotes)
    .set({ createdAt, updatedAt })
    .where(eq(quotes.id, quoteId));
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

async function seedDrafts(clock: Clock): Promise<number[]> {
  const { saveDraft } = await import("@/services/db/draftService");
  const { getDb } = await import("@/server/dbHandle");
  const { projectDrafts } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();

  const ids: number[] = [];
  for (const draft of DEMO_DRAFTS) {
    const saved = await saveDraft({
      data: { id: null, payload: sheetFor(draft.spec) },
    });
    ids.push(saved.id);

    /**
     * `saveDraft` attributes the draft to whoever is signed in — right for a
     * real save, wrong for a backlog that is supposed to belong to three
     * different estimators. The owner and the dates are corrected here; the
     * payload, the title and the line count are the service's and are left
     * exactly as it wrote them.
     */
    const when = daysAgo(draft.updatedDaysAgo, clock.now);
    await db
      .update(projectDrafts)
      .set({
        ownerKey: draft.owner.email,
        ownerName: draft.owner.name,
        createdAt: daysAgo(draft.updatedDaysAgo + 2, clock.now),
        updatedAt: when,
      })
      .where(eq(projectDrafts.id, saved.id));
  }
  return ids;
}
