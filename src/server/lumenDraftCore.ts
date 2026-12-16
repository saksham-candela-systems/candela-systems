/**
 * src/server/lumenDraftCore.ts
 *
 * Server-only core of the Lumen draft-quote flow, called from the server
 * functions in `@/services/db/lumenDraftService`. Kept out of that module so
 * none of it (or its dynamic server imports) can reach the client bundle.
 * See that module's header for the flow.
 */

import type { AttachmentOutcome } from "@/lib/draftIntake";
import type { QuickQuoteIntake } from "@/lib/quickQuote";
import type {
  AnswerResult,
  CreateDraftInput,
  CreateDraftResult,
  PricingChoices,
} from "@/services/db/lumenDraftService";

const STALE_CLAIM_MS = 3 * 60 * 1000;
const READ_CONCURRENCY = 2;
const aiKey = () => process.env.AIS_ANTHROPIC_API_KEY ?? null;

async function mapLimit<T, R>(
  items: T[],
  n: number,
  fn: (t: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export async function runLumenDraftCreation(
  owner: { ownerKey: string; ownerName: string | null },
  data: CreateDraftInput,
): Promise<CreateDraftResult> {
  const { getDb } = await import("@/lib/db");
  const schema = await import("@/server/db/schema");
  const {
    quickQuoteDrafts,
    lumenDraftAttachments,
    quoteDraftStates,
    projectDrafts,
    researchMessages,
    researchConversations,
  } = schema;
  const { and, eq, isNull, inArray, lt, ne, or } = await import("drizzle-orm");
  const db = await getDb();

  const scopeOf = (id: number) =>
    and(
      eq(quickQuoteDrafts.id, id),
      eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
    );

  /**
   * The canonical result for a request that already produced its draft:
   * the form draft while it exists, or — after Create Project moved the
   * completeness record to the new quote — that project. Also re-seeds the
   * introduction if an earlier run claimed it but failed to write it.
   */
  const linkedResult = async (row: { id: number }) => {
    const [state] = await db
      .select()
      .from(quoteDraftStates)
      .where(eq(quoteDraftStates.intakeId, row.id))
      .limit(1);
    if (!state) return null;
    const { parseIssues, evaluateReadiness, introMessage } = await import(
      "@/lib/draftIntake"
    );
    const issues = parseIssues(state.issues);
    const openIssues = evaluateReadiness(issues).blocking.length;
    if (state.targetKind === "form_draft" && state.draftId) {
      if (!state.introSeededAt) {
        const intro = introMessage(
          { customer: null, fixtures: 0, lines: 0, files: 0 },
          issues,
          "form",
        );
        await seedIntro(
          state.id,
          { surface: "sheet", draftId: state.draftId },
          intro.text,
        ).catch(() => false);
      }
      return {
        destination: { kind: "form_draft" as const, draftId: state.draftId },
        formDraftId: state.draftId,
        alreadyCreated: true,
        openIssues,
      };
    }
    if (state.projectId)
      return {
        destination: { kind: "quote" as const, projectId: state.projectId },
        formDraftId: null,
        alreadyCreated: true,
        openIssues,
      };
    return null;
  };

  // 1. The intake row for this confirmed request — insert or get.
  const { emptyIntake } = await import("@/lib/quickQuote");
  const initialPayload = {
    version: 1 as const,
    request: data.request,
    clarifications: [],
    intake: emptyIntake(),
    defaults: [],
    origin: "lumen" as const,
    context: data.context.map((text) => ({ text, messageId: 0 })),
  };
  await db
    .insert(quickQuoteDrafts)
    .values({
      ownerKey: owner.ownerKey,
      ownerName: owner.ownerName,
      clientRequestId: data.creationRequestId,
      title: "Untitled draft",
      request: data.request,
      payload: JSON.stringify(initialPayload),
      stage: "received",
    })
    .onConflictDoNothing({
      target: [quickQuoteDrafts.ownerKey, quickQuoteDrafts.clientRequestId],
    });
  const [intakeRow] = await db
    .select()
    .from(quickQuoteDrafts)
    .where(
      and(
        eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
        eq(quickQuoteDrafts.clientRequestId, data.creationRequestId),
      ),
    )
    .limit(1);
  if (!intakeRow) throw new Error("Couldn't save your request. Try again.");
  const done = await linkedResult(intakeRow);
  if (done) return done;

  // 2. Atomic claim. A live claim by another tab/worker is respected; a
  //    stale one (crashed worker) is taken over with a new claim revision.
  const [claimed] = await db
    .update(quickQuoteDrafts)
    .set({
      generationStatus: "generating",
      generationStartedAt: new Date(),
      // Compare-and-swap on the revision read above: exactly one claimant
      // wins, and every claim gets a new revision.
      claimRevision: intakeRow.claimRevision + 1,
      stage: "reading",
      lastError: null,
    })
    .where(
      and(
        scopeOf(intakeRow.id),
        isNull(quickQuoteDrafts.projectId),
        eq(quickQuoteDrafts.claimRevision, intakeRow.claimRevision),
        or(
          ne(quickQuoteDrafts.generationStatus, "generating"),
          isNull(quickQuoteDrafts.generationStartedAt),
          lt(
            quickQuoteDrafts.generationStartedAt,
            new Date(Date.now() - STALE_CLAIM_MS),
          ),
        ),
      ),
    )
    .returning();
  if (!claimed) {
    const again = await linkedResult(intakeRow);
    if (again) return again;
    throw new Error(
      "This draft is already being created in another tab. It will open as soon as it's ready — try again in a moment.",
    );
  }
  const myRevision = claimed.claimRevision;
  const progress = (stage: "reading" | "extracting" | "creating") =>
    db
      .update(quickQuoteDrafts)
      .set({ stage, generationStartedAt: new Date() })
      .where(
        and(
          scopeOf(intakeRow.id),
          eq(quickQuoteDrafts.claimRevision, myRevision),
        ),
      );

  try {
    // 3. Earlier context: only the owner's own dashboard messages, verbatim.
    let context: string[] = [];
    if (data.context.length) {
      const mine = await db
        .select({ content: researchMessages.content })
        .from(researchMessages)
        .innerJoin(
          researchConversations,
          eq(researchMessages.conversationId, researchConversations.id),
        )
        .where(
          and(
            eq(researchConversations.ownerKey, owner.ownerKey),
            eq(researchMessages.role, "user"),
          ),
        );
      const own = new Set(mine.map((m) => m.content.trim()));
      context = data.context.filter((c) => own.has(c));
    }

    // 4. Attachments: owned by this caller, for THIS request, not removed.
    const atts = data.attachmentIds.length
      ? await db
          .select()
          .from(lumenDraftAttachments)
          .where(
            and(
              inArray(lumenDraftAttachments.id, data.attachmentIds),
              eq(lumenDraftAttachments.ownerKey, owner.ownerKey),
              eq(
                lumenDraftAttachments.creationRequestId,
                data.creationRequestId,
              ),
              isNull(lumenDraftAttachments.removedAt),
            ),
          )
      : [];
    if (atts.length !== data.attachmentIds.length)
      throw new Error(
        "One of the attached files is no longer available. Remove it and try again.",
      );
    if (atts.length)
      await db
        .update(lumenDraftAttachments)
        .set({ intakeId: intakeRow.id })
        .where(
          inArray(
            lumenDraftAttachments.id,
            atts.map((a) => a.id),
          ),
        );

    let docReadingOff: string | null = null;
    if (atts.length) {
      try {
        const { requireDocumentAi } = await import("@/server/analysisQueue");
        await requireDocumentAi("manual");
      } catch (e) {
        docReadingOff =
          e instanceof Error ? e.message : "Document reading is off.";
      }
    }
    const { readStoredAttachment } = await import("@/server/lumenDraftReader");
    const reads = await mapLimit(atts, READ_CONCURRENCY, async (a) => {
      if (docReadingOff)
        return {
          outcome: {
            id: a.id,
            filename: a.filename,
            status: "failed",
            error: docReadingOff,
          } as AttachmentOutcome,
          reading: null,
        };
      try {
        return await readStoredAttachment(a);
      } catch (e) {
        // One file's failure never erases the others' results.
        return {
          outcome: {
            id: a.id,
            filename: a.filename,
            status: "failed",
            error: e instanceof Error ? e.message : "Couldn't read this file.",
          } as AttachmentOutcome,
          reading: null,
        };
      }
    });

    // 5. The prompt, extracted and grounded in the supervisor's own words.
    await progress("extracting");
    let promptIntake = emptyIntake();
    let aiConfigured = !!aiKey();
    let extractionError: string | null = null;
    // A reviewed table is taken exactly as confirmed: it is removed from
    // the text the model reads (so nothing re-reads or changes its values)
    // and becomes the draft's lines directly.
    const reviewed = data.reviewedTable ?? null;
    const TABLE_NOTE = "(Fixture table: reviewed and confirmed separately.)";
    const forModel = reviewed
      ? data.request.replace(reviewed.sourceText, TABLE_NOTE)
      : data.request;
    if (data.request) {
      // Server-only core, called directly — never the createServerFn wrapper.
      const { extractQuickQuoteCore } = await import(
        "@/server/quickQuoteExtractCore"
      );
      const ex = await extractQuickQuoteCore({
        request: forModel,
        clarifications: [],
        context,
        current: null,
      });
      promptIntake = ex.intake;
      aiConfigured = ex.aiConfigured;
      extractionError = ex.aiConfigured ? ex.error : null;
    }
    if (reviewed) {
      const { linesFromReview, acknowledgedMissing } = await import(
        "@/lib/fixtureTable"
      );
      const missing = acknowledgedMissing(reviewed);
      promptIntake = {
        ...promptIntake,
        lines: linesFromReview(reviewed),
        // Model questions about lines don't apply to the confirmed rows.
        questions: promptIntake.questions.filter(
          (q) => !/^(lines\.|table$)/.test(q.field),
        ),
        notices: [
          ...(promptIntake.notices ?? []),
          `The fixture table was reviewed and confirmed before this draft was created (${reviewed.rows.length} row${reviewed.rows.length === 1 ? "" : "s"}); its values are used exactly as confirmed.`,
          ...(missing.length
            ? [
                `You confirmed these were not supplied, so they are left unknown (not $0): ${missing.slice(0, 12).join("; ")}${missing.length > 12 ? `; and ${missing.length - 12} more` : ""}.`,
              ]
            : []),
        ],
      };
    }

    // 6. Reconcile documents into the prompt's facts.
    const { combineEvidence, collectDraftIssues, introMessage } = await import(
      "@/lib/draftIntake"
    );
    const { intake: combined, conflicts } = combineEvidence(
      promptIntake,
      reads
        .filter((r) => r.reading && !r.reading.failed)
        .map((r) => ({
          attachmentId: r.outcome.id,
          filename: r.outcome.filename,
          reading: r.reading as NonNullable<typeof r.reading>,
        })),
      data.request,
    );
    const priced = applyPricingChoices(combined, data.pricing);
    // Confirmed rows and project pricing combined: time + stated rate is
    // labor, by the same rule the table extraction uses.
    const { withLaborFromTime } = await import("@/lib/quickQuote");
    const intake = {
      ...priced,
      lines: withLaborFromTime(
        priced.lines,
        priced.pricing?.rates?.internalLaborRate?.value ?? null,
      ),
    };

    // 7. The established sheet + pricing path, in incomplete-draft mode.
    await progress("creating");
    const { buildProposalSheet } = await import("@/lib/quickQuoteProposal");
    const { getViewerIdentity } = await import("@/server/viewer");
    const viewer = await getViewerIdentity();
    const ref = `qq:${intakeRow.id}:${intakeRow.clientRequestId}`;
    const built = buildProposalSheet(
      intake,
      {
        estimatorName: viewer.name ?? "",
        estimatorEmail: viewer.email ?? "",
        quickQuoteRef: ref,
        request:
          data.request ||
          "(No typed request — details from the attached files.)",
      },
      { incomplete: true },
    );
    const { quoteReference } = await import("@/lib/quoteIntent");
    const issues = collectDraftIssues({
      intake,
      conflicts,
      attachments: reads.map((r) => r.outcome),
      aiConfigured,
      extractionError,
      laborRate: built.laborRate,
      unresolvedReference: quoteReference(data.request),
    });

    // Save the intake before any project exists (survives a failure below).
    const { draftTitle } = await import("@/lib/quickQuote");
    await db
      .update(quickQuoteDrafts)
      .set({
        title: (intake.projectName.value || intake.customer.value
          ? draftTitle(intake)
          : "Untitled draft"
        ).slice(0, 200),
        payload: JSON.stringify({
          ...initialPayload,
          context: context.map((text) => ({ text, messageId: 0 })),
          intake,
          ...(reviewed ? { reviewedTable: reviewed } : {}),
        }),
        updatedAt: new Date(),
      })
      .where(
        and(
          scopeOf(intakeRow.id),
          eq(quickQuoteDrafts.claimRevision, myRevision),
        ),
      );

    // 8. A normal New Project form draft — NOT a project or quote. The
    //    unique request key makes a retry (or a worker that crashed after
    //    this insert) land on the same draft, and an existing draft is never
    //    overwritten: edits made in the form since are kept.
    const { createHash } = await import("node:crypto");
    const lumenRequestKey = createHash("sha256")
      .update(`${owner.ownerKey}|${data.creationRequestId}`)
      .digest("hex");
    const { getCurrentUser } = await import("@/server/currentUser");
    const { DRAFT_PAYLOAD_VERSION } = await import(
      "@/services/db/draftService"
    );
    const user = await getCurrentUser();
    const { quickQuoteRef: _ref, ...sheetFields } =
      built.sheet as typeof built.sheet & {
        quickQuoteRef?: string;
      };
    const sheet = {
      ...sheetFields,
      // The stored originals travel with the draft; Create Project turns
      // them into project files without uploading the bytes again.
      attachedFiles: atts.map((a) => ({
        s3Key: a.s3Key,
        filename: a.filename,
        size: a.size,
        mimeType: a.mimeType,
      })),
    };
    await db
      .insert(projectDrafts)
      .values({
        ownerKey: user.ownerKey,
        ownerName: user.name ?? owner.ownerName,
        title: (sheet.projectName || sheet.customer || "Untitled draft").slice(
          0,
          200,
        ),
        customer: sheet.customer || null,
        lineItemCount: sheet.rows.filter((r) => r.description?.trim()).length,
        payload: JSON.stringify(sheet),
        payloadVersion: DRAFT_PAYLOAD_VERSION,
        lumenRequestKey,
      })
      .onConflictDoNothing({ target: projectDrafts.lumenRequestKey });
    const [formDraft] = await db
      .select({ id: projectDrafts.id })
      .from(projectDrafts)
      .where(eq(projectDrafts.lumenRequestKey, lumenRequestKey))
      .limit(1);
    if (!formDraft) throw new Error("Couldn't save the form draft.");

    // 9. The durable completeness record, linked to the form draft. Unique
    //    on intake and on draft: a second worker adopts the first's record.
    const fixtures = intake.lines.reduce((n, l) => n + (l.quantity ?? 0), 0);
    const intro = introMessage(
      {
        customer: intake.customer.value,
        fixtures,
        lines: intake.lines.length,
        files: atts.length,
      },
      issues,
      "form",
    );
    const inserted = await db
      .insert(quoteDraftStates)
      .values({
        targetKind: "form_draft",
        draftId: formDraft.id,
        sourceDraftId: formDraft.id,
        intakeId: intakeRow.id,
        creationRequestId: data.creationRequestId,
        ownerKey: owner.ownerKey,
        originalRequest: data.request,
        context: JSON.stringify(context),
        issues: JSON.stringify(issues),
        attachmentOutcomes: JSON.stringify(reads.map((r) => r.outcome)),
        askedIssueIds: JSON.stringify(intro.asked),
      })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) {
      const winner = await linkedResult(intakeRow);
      if (winner) return winner;
      throw new Error("Couldn't record the draft. Try again.");
    }
    const state = inserted[0];

    // 10. Link the request and its files to the form draft.
    await db
      .update(quickQuoteDrafts)
      .set({
        generationStatus: "done",
        stage: "done",
        generatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(scopeOf(intakeRow.id));
    if (atts.length)
      await db
        .update(lumenDraftAttachments)
        .set({ draftId: formDraft.id })
        .where(
          inArray(
            lumenDraftAttachments.id,
            atts.map((a) => a.id),
          ),
        );

    // 11. Lumen's introduction in the FORM's conversation — exactly once.
    //     A failure here is recovered by the next call (see linkedResult).
    await seedIntro(
      state.id,
      { surface: "sheet", draftId: formDraft.id },
      intro.text,
    ).catch((err) => console.error("[lumenDraft] intro not seeded yet", err));
    return {
      destination: { kind: "form_draft", draftId: formDraft.id },
      formDraftId: formDraft.id,
      alreadyCreated: false,
      openIssues: issues.filter((i) => i.severity === "blocking").length,
    };
  } catch (e) {
    const message =
      e instanceof Error && e.message ? e.message : "Unknown error";
    await db
      .update(quickQuoteDrafts)
      .set({
        generationStatus: "failed",
        stage: "failed",
        lastError: message.slice(0, 500),
      })
      .where(
        and(
          scopeOf(intakeRow.id),
          eq(quickQuoteDrafts.claimRevision, myRevision),
        ),
      )
      .catch(() => undefined);
    throw new Error(
      `The draft couldn't be created (${message}). Your request and files are saved — try again.`,
    );
  }
}

/**
 * Claims the intro slot atomically, then writes the message into the right
 * conversation: the form's sheet chat (keyed by draft) or the quote's
 * proposal chat. If the write fails the claim is released, so a later call
 * can seed it — never twice, never lost.
 */
export async function seedIntro(
  stateId: number,
  where:
    | { surface: "sheet"; draftId: number }
    | { surface: "proposal"; quoteId: number },
  text: string,
): Promise<boolean> {
  const { getDb } = await import("@/lib/db");
  const { quoteDraftStates, lumenMessages } = await import(
    "@/server/db/schema"
  );
  const { and, eq, isNull } = await import("drizzle-orm");
  const db = await getDb();
  const claimedAt = new Date();
  const [won] = await db
    .update(quoteDraftStates)
    .set({ introSeededAt: claimedAt })
    .where(
      and(
        eq(quoteDraftStates.id, stateId),
        isNull(quoteDraftStates.introSeededAt),
      ),
    )
    .returning({ id: quoteDraftStates.id });
  if (!won) return false;
  try {
    await db.insert(lumenMessages).values({
      surface: where.surface,
      quoteId: where.surface === "proposal" ? where.quoteId : null,
      draftId: where.surface === "sheet" ? where.draftId : null,
      role: "assistant",
      content: text,
    });
  } catch (err) {
    await db
      .update(quoteDraftStates)
      .set({ introSeededAt: null })
      .where(
        and(
          eq(quoteDraftStates.id, stateId),
          eq(quoteDraftStates.introSeededAt, claimedAt),
        ),
      )
      .catch(() => undefined);
    throw err;
  }
  return true;
}

export function applyPricingChoices(
  intake: QuickQuoteIntake,
  p: PricingChoices,
): QuickQuoteIntake {
  const pricing = {
    markupPct: null,
    markupSource: "missing" as const,
    salesTaxPct: null,
    ...(intake.pricing ?? {}),
  };
  const out = {
    ...intake,
    pricing: { ...pricing, rates: { ...(pricing.rates ?? {}) } },
  };
  // What the request itself said always wins over a modal default.
  if (
    out.pricing.markupSource !== "user" &&
    p.markupSource !== "none" &&
    p.markupPct !== null
  ) {
    out.pricing.markupPct = p.markupPct;
    out.pricing.markupSource = p.markupSource === "user" ? "user" : "default";
  }
  if (
    !out.pricing.rates.internalLaborRate &&
    p.laborRateSource !== "none" &&
    p.laborRate
  ) {
    out.pricing.rates.internalLaborRate = {
      value: p.laborRate,
      source: p.laborRateSource === "user" ? "user" : "default",
    };
  }
  if (out.pricing.taxSource !== "user" && p.salesTaxPct !== null) {
    out.pricing.salesTaxPct = p.salesTaxPct;
    out.pricing.taxSource = "user";
  }
  return out;
}

// ---------------------------------------------------------------------------
// The draft page
// ---------------------------------------------------------------------------

export async function applyDraftAnswer(
  projectId: number,
  text: string,
  userName: string | null,
): Promise<AnswerResult> {
  const { loadDraftStateFor } = await import("@/server/quoteReadiness");
  const { parseIssues, pickIssueForReply } = await import("@/lib/draftIntake");
  const row = await loadDraftStateFor({ projectId });
  if (!row) return { handled: false };
  let asked: string[] = [];
  try {
    asked = JSON.parse(row.askedIssueIds) as string[];
  } catch {
    asked = [];
  }
  const pick = pickIssueForReply(parseIssues(row.issues), asked, text);
  if (!pick) return { handled: false };
  return applyIssueValue(projectId, pick.issue.id, pick.value, userName, text);
}

/**
 * Writes one validated answer to the same draft through the established
 * sheet write path (audit, recompute, revision retry), then resolves the
 * issue and picks the next small group of questions.
 */
export async function applyIssueValue(
  projectId: number,
  issueId: string,
  value: string | number,
  userName: string | null,
  instruction: string,
): Promise<AnswerResult> {
  const { loadDraftStateFor, updateDraftIssues } = await import(
    "@/server/quoteReadiness"
  );
  const {
    parseIssues,
    opsForAnswer,
    resolveIssue,
    questionsMessage,
    evaluateReadiness,
  } = await import("@/lib/draftIntake");
  const found = await loadDraftStateFor({ projectId });
  // Project/quote targets only — a form draft is completed in the form.
  if (!found || found.targetKind !== "quote" || !found.quoteId)
    return { handled: false };
  const row = { ...found, quoteId: found.quoteId };
  const { getDb } = await import("@/lib/db");
  const { quotes, projects, approvals } = await import("@/server/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const db = await getDb();
  const [quote] = await db
    .select()
    .from(quotes)
    .where(eq(quotes.id, row.quoteId))
    .limit(1);
  // Locked, sent or awaiting approval: never auto-applied here.
  if (!quote || quote.status !== "draft") return { handled: false };
  const [pendingApproval] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(eq(approvals.quoteId, row.quoteId), eq(approvals.status, "pending")),
    )
    .limit(1);
  if (pendingApproval) return { handled: false };

  const issue = parseIssues(row.issues).find((i) => i.id === issueId);
  if (!issue) return { handled: false };
  if (issue.status !== "open")
    return {
      handled: true,
      text: `That was already updated (${issue.resolution ?? "resolved"}). Tell me if you want it changed again.`,
    };

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project?.intakeSnapshot) return { handled: false };
  let ops: import("@/lib/sheetModel").SheetOp[];
  try {
    ops = opsForAnswer(issue, value, JSON.parse(project.intakeSnapshot));
  } catch (e) {
    return {
      handled: true,
      text: `I couldn't use that: ${e instanceof Error ? e.message : "invalid value"}. Could you say it another way?`,
    };
  }
  if (ops.length) {
    const { applySheetOpsToProject } = await import(
      "@/services/db/sheetWriteService"
    );
    await applySheetOpsToProject({
      projectId,
      ops,
      source: "lumen",
      userName,
      description: `Lumen: ${issue.label}`,
      instruction,
    });
  }
  const shown =
    issue.choices?.find((c) => c.value === value)?.label ?? String(value);
  const next = await updateDraftIssues(projectId, (cur) => {
    const resolved = resolveIssue(cur, issue.id, `Answered: ${shown}`);
    return { issues: resolved, asked: questionsMessage(resolved).asked };
  });
  const q = questionsMessage(next?.issues ?? []);
  const [after] = await db
    .select({ grandTotal: quotes.grandTotal })
    .from(quotes)
    .where(eq(quotes.id, row.quoteId))
    .limit(1);
  const r = evaluateReadiness(next?.issues ?? []);
  const confirm =
    value === "ignore"
      ? "Got it — I'll leave that out."
      : `Updated ${issue.label.replace(/^(the|whether)\s+/i, "")}: **${shown}**.`;
  const total = after
    ? r.priceComplete
      ? ` The total is now $${Number(after.grandTotal).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
      : " Totals were recalculated and stay provisional until pricing is complete."
    : "";
  return { handled: true, text: `${confirm}${total}\n\n${q.text}` };
}
