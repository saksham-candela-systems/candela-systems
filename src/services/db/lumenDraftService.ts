/**
 * src/services/db/lumenDraftService.ts
 *
 * Dashboard Lumen → an actual draft quote, in one confirmed step.
 *
 *   getLumenDraftSetup       formats, limits, workspace defaults and what is
 *                            available (AI, storage, document reading).
 *   uploadLumenDraftAttachment / removeLumenDraftAttachment
 *                            private, owner-scoped files for one creation
 *                            request (before any project exists).
 *   createLumenDraftQuote    reads the prompt and files, reconciles them, and
 *                            creates a real project + quote (status "draft")
 *                            even when details are missing. Resumable and
 *                            duplicate-safe per `creationRequestId`.
 *   getDraftState            the saved issues / readiness for the quote page.
 *   answerDraftQuestion      a clear reply to Lumen's own question → the same
 *                            draft, through the established sheet write path.
 *   getLumenDraftAttachmentUrl  owner (or, once linked, quote viewers) only.
 *
 * Processing is request-driven: the platform offers no durable background
 * runner, so the work runs inside the confirming request (awaited — never a
 * fire-and-forget promise). If the tab closes mid-run, the stage is saved and
 * the next call with the same request id resumes from it.
 */

import { createServerFn } from "@tanstack/react-start";
import type {
  AttachmentOutcome,
  DraftIssue,
  Readiness,
} from "@/lib/draftIntake";
import {
  type FixtureReview,
  fixtureReviewSchema,
  reviewFromRequest,
  reviewProblems,
} from "@/lib/fixtureTable";

function limits() {
  const files = Number(process.env.LUMEN_DRAFT_MAX_FILES);
  const mb = Number(process.env.LUMEN_DRAFT_MAX_FILE_MB);
  return {
    maxFiles: Number.isFinite(files) && files > 0 ? Math.min(files, 25) : 10,
    maxFileBytes:
      (Number.isFinite(mb) && mb > 0 ? Math.min(mb, 25) : 10) * 1024 * 1024,
  };
}
const aiKey = () =>
  typeof process === "undefined"
    ? null
    : (process.env.AIS_ANTHROPIC_API_KEY ?? null);

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export type LumenDraftSetup = {
  limits: { maxFiles: number; maxFileBytes: number };
  aiConfigured: boolean;
  storageReady: boolean;
  documentReadingOff: string | null;
  defaults: { markupPct: number | null; laborRate: number | null };
};

export const getLumenDraftSetup = createServerFn({ method: "GET" }).handler(
  async (): Promise<LumenDraftSetup> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("create a draft quote");
    const { storageConfigured } = await import("@/server/storageHealth");
    let documentReadingOff: string | null = null;
    try {
      const { loadDocumentSettings } = await import("@/server/analysisQueue");
      const { documentAiOffReason } = await import("@/lib/documentSettings");
      documentReadingOff = documentAiOffReason(
        await loadDocumentSettings(),
        "manual",
      );
    } catch {
      documentReadingOff = null;
    }
    const defaults: LumenDraftSetup["defaults"] = {
      markupPct: null,
      laborRate: null,
    };
    try {
      const { getDb } = await import("@/server/dbHandle");
      const { pricingSettings } = await import("@/server/db/schema");
      const db = await getDb();
      const [row] = await db.select().from(pricingSettings).limit(1);
      if (row) {
        defaults.markupPct =
          Math.round(Number(row.materialMarkupPct) * 10000) / 100;
        defaults.laborRate = Number(row.laborBilledRate);
      }
    } catch {
      /* defaults stay unknown — shown as such */
    }
    return {
      limits: limits(),
      aiConfigured: !!aiKey(),
      storageReady: storageConfigured(),
      documentReadingOff,
      defaults,
    };
  },
);

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

const REQUEST_ID = /^[\w-]{8,80}$/;

export type LumenAttachmentView = {
  id: string;
  filename: string;
  size: number;
  status: "uploaded" | "reading" | "read" | "partial" | "failed";
  error: string | null;
};

export const uploadLumenDraftAttachment = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      creationRequestId: string;
      filename: string;
      mimeType: string;
      base64: string;
    }) => {
      const creationRequestId = String(input?.creationRequestId ?? "");
      if (!REQUEST_ID.test(creationRequestId))
        throw new Error("Invalid request id.");
      const filename = String(input?.filename ?? "")
        .trim()
        .slice(0, 200);
      const base64 = String(input?.base64 ?? "");
      if (!filename || !base64) throw new Error("Choose a file to attach.");
      return {
        creationRequestId,
        filename,
        mimeType: String(input.mimeType ?? ""),
        base64,
      };
    },
  )
  .handler(async ({ data }): Promise<LumenAttachmentView> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("attach a file");
    const { lumenFileError, contentProblem } = await import(
      "@/lib/lumenDraftFiles"
    );
    const lim = limits();
    const buffer = Buffer.from(data.base64, "base64");
    const problem =
      lumenFileError(data.filename, buffer.length, lim) ??
      contentProblem(data.filename, new Uint8Array(buffer));
    if (problem) throw new Error(problem);

    const { getDb } = await import("@/server/dbHandle");
    const { lumenDraftAttachments } = await import("@/server/db/schema");
    const { and, eq, isNull, count } = await import("drizzle-orm");
    const db = await getDb();
    const [n] = await db
      .select({ n: count() })
      .from(lumenDraftAttachments)
      .where(
        and(
          eq(lumenDraftAttachments.ownerKey, owner.ownerKey),
          eq(lumenDraftAttachments.creationRequestId, data.creationRequestId),
          isNull(lumenDraftAttachments.removedAt),
        ),
      );
    if (Number(n?.n ?? 0) >= lim.maxFiles)
      throw new Error(
        `You can attach up to ${lim.maxFiles} files to one draft.`,
      );

    const { quickQuoteKey } = await import("@/server/quickQuoteAttachments");
    const { storeUploadedFile } = await import("@/server/storageHealth");
    const { mimeTypeForFilename } = await import("@/lib/fileTypes");
    const { createHash, randomUUID } = await import("node:crypto");
    const mimeType = data.mimeType || mimeTypeForFilename(data.filename);
    const s3Key = await storeUploadedFile(
      quickQuoteKey(owner.ownerKey, data.filename),
      buffer,
      mimeType,
      "uploadLumenDraftAttachment",
    );
    const id = `lda_${randomUUID()}`;
    await db.insert(lumenDraftAttachments).values({
      id,
      ownerKey: owner.ownerKey,
      creationRequestId: data.creationRequestId,
      s3Key,
      filename: data.filename,
      mimeType,
      size: buffer.length,
      sha256: createHash("sha256").update(buffer).digest("hex"),
    });
    return {
      id,
      filename: data.filename,
      size: buffer.length,
      status: "uploaded",
      error: null,
    };
  });

export const removeLumenDraftAttachment = createServerFn({ method: "POST" })
  .inputValidator((input: { id: string }) => ({ id: String(input?.id ?? "") }))
  .handler(async ({ data }) => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("remove a file");
    const { getDb } = await import("@/server/dbHandle");
    const { lumenDraftAttachments } = await import("@/server/db/schema");
    const { and, eq, isNull } = await import("drizzle-orm");
    const db = await getDb();
    const [row] = await db
      .update(lumenDraftAttachments)
      .set({ removedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(lumenDraftAttachments.id, data.id),
          eq(lumenDraftAttachments.ownerKey, owner.ownerKey),
          isNull(lumenDraftAttachments.projectId),
          // A file a form draft refers to stays until that draft is done.
          isNull(lumenDraftAttachments.draftId),
        ),
      )
      .returning();
    if (!row)
      throw new Error(
        "That file isn't one of yours, or it already belongs to a draft.",
      );
    // Keep the bytes if another request reuses the same object (never, by key) — delete.
    try {
      const { deleteFile } = await import("@/server/s3/client");
      await deleteFile(row.s3Key);
    } catch (err) {
      console.error("[lumenDraft] couldn't delete attachment", err);
    }
    return { removed: true };
  });

export const getLumenDraftAttachmentUrl = createServerFn({ method: "GET" })
  .inputValidator((input: { id: string }) => ({ id: String(input?.id ?? "") }))
  .handler(async ({ data }) => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("open a file");
    const { getDb } = await import("@/server/dbHandle");
    const { lumenDraftAttachments } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const [row] = await db
      .select()
      .from(lumenDraftAttachments)
      .where(eq(lumenDraftAttachments.id, data.id))
      .limit(1);
    // Before a draft exists, only its owner; afterwards, like the quote's
    // other documents, anyone who can open the quote.
    if (
      !row ||
      row.removedAt ||
      // Private until linked; then like the draft's or project's other
      // documents, visible to the workspace that can open them.
      (row.ownerKey !== owner.ownerKey &&
        row.projectId == null &&
        row.draftId == null)
    )
      throw new Error("File not found.");
    const { getPresignedUrl } = await import("@/server/s3/client");
    return {
      url: await getPresignedUrl(row.s3Key, { expiresIn: 300 }),
      filename: row.filename,
    };
  });

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

export type PricingChoices = {
  /** "default" = the shown workspace markup; "user" = a value typed in the modal; "none" = not chosen. */
  markupSource: "default" | "user" | "none";
  markupPct: number | null;
  laborRateSource: "default" | "user" | "none";
  laborRate: number | null;
  /** null = not confirmed (sales tax stays off and is flagged). */
  salesTaxPct: number | null;
};

export type CreateDraftInput = {
  creationRequestId: string;
  request: string;
  context: string[];
  attachmentIds: string[];
  pricing: PricingChoices;
  /** The fixture table as reviewed in the confirmation dialog. */
  reviewedTable?: FixtureReview | null;
};

export type CreateDraftResult = {
  /**
   * Where the request lives now: its New Project form draft — or, once
   * Create Project has run for it, the project that draft became.
   */
  destination:
    | { kind: "form_draft"; draftId: number }
    | { kind: "quote"; projectId: number };
  /** The `project_drafts` id (never a Quick Quote intake id), when it exists. */
  formDraftId: number | null;
  alreadyCreated: boolean;
  openIssues: number;
};

const num = (v: unknown, max: number): number | null => {
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n >= 0 && n <= max
    ? Math.round(n * 10000) / 10000
    : null;
};

export function validateCreateInput(input: CreateDraftInput): CreateDraftInput {
  const creationRequestId = String(input?.creationRequestId ?? "").trim();
  if (!REQUEST_ID.test(creationRequestId))
    throw new Error("Invalid request id.");
  const request = String(input?.request ?? "").trim();
  const attachmentIds = (
    Array.isArray(input?.attachmentIds) ? input.attachmentIds : []
  )
    .map((x) => String(x))
    .filter((x) => /^lda_[\w-]{8,64}$/.test(x))
    .slice(0, 25);
  if (!request && attachmentIds.length === 0)
    throw new Error("Describe the job or attach a file first.");
  if (request.length > 8000)
    throw new Error("The request is too long (8,000 characters max).");
  const context = (Array.isArray(input?.context) ? input.context : [])
    .map((c) => String(c).trim().slice(0, 2000))
    .filter(Boolean)
    .slice(0, 6);
  // A reviewed table must be well-formed, belong to this request and have
  // nothing left unresolved — the same rule the dialog enforces.
  let reviewedTable: FixtureReview | null = null;
  if (input?.reviewedTable) {
    const parsed = fixtureReviewSchema.safeParse(input.reviewedTable);
    if (!parsed.success) throw new Error("The reviewed table isn't valid.");
    reviewedTable = parsed.data as FixtureReview;
    if (!request.includes(reviewedTable.sourceText))
      throw new Error("The reviewed table doesn't match the request.");
    const open = reviewProblems(reviewedTable);
    if (open.length)
      throw new Error(
        `Resolve the table first: ${open
          .slice(0, 3)
          .map((x) => x.message)
          .join(" ")}`,
      );
  }
  // A request with a fixture table can't become a draft until that table has
  // been reviewed: the values would otherwise be interpreted unseen.
  else if (reviewFromRequest(request))
    throw new Error(
      "Review the fixture table in your request before creating the draft.",
    );
  const p = input?.pricing ?? ({} as PricingChoices);
  const src = (s: unknown) =>
    (s === "default" || s === "user"
      ? s
      : "none") as PricingChoices["markupSource"];
  return {
    creationRequestId,
    request,
    context,
    attachmentIds,
    pricing: {
      markupSource: src(p.markupSource),
      markupPct: num(p.markupPct, 1000),
      laborRateSource: src(p.laborRateSource),
      laborRate: num(p.laborRate, 10000),
      salesTaxPct: num(p.salesTaxPct, 100),
    },
    ...(reviewedTable ? { reviewedTable } : {}),
  };
}

export const createLumenDraftQuote = createServerFn({ method: "POST" })
  .inputValidator(validateCreateInput)
  .handler(async ({ data }): Promise<CreateDraftResult> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("create a draft quote");
    const { runLumenDraftCreation } = await import("@/server/lumenDraftCore");
    return runLumenDraftCreation(owner, data);
  });

/**
 * The review of a request's fixture table, before anything is created.
 * A separated table is read directly. A table whose separators were lost
 * needs the model only to locate its rows (by name); every number still
 * comes from the row's own text, and unclear values are left for the user.
 */
export const previewLumenTable = createServerFn({ method: "POST" })
  .inputValidator((input: { request: string; context?: string[] }) => ({
    request: String(input?.request ?? "")
      .trim()
      .slice(0, 8000),
    context: (Array.isArray(input?.context) ? input.context : [])
      .map((c) => String(c).slice(0, 2000))
      .slice(0, 6),
  }))
  .handler(
    async ({
      data,
    }): Promise<{ review: FixtureReview | null; aiConfigured: boolean }> => {
      const { requireResearchOwner } = await import("@/server/researchOwner");
      await requireResearchOwner("review a fixture table");
      const { hasCollapsedTable, reviewFromRequest } = await import(
        "@/lib/fixtureTable"
      );
      if (!hasCollapsedTable(data.request))
        return { review: reviewFromRequest(data.request), aiConfigured: true };
      // Server-only core, called directly — never the createServerFn wrapper.
      const { extractQuickQuoteCore } = await import(
        "@/server/quickQuoteExtractCore"
      );
      const ex = await extractQuickQuoteCore({
        request: data.request,
        clarifications: [],
        context: data.context,
        current: null,
      });
      return {
        review: reviewFromRequest(data.request, ex.intake.lines),
        aiConfigured: ex.aiConfigured,
      };
    },
  );

/** The creation pipeline (exported for tests). */
export type DraftStateView = {
  exists: boolean;
  issues: DraftIssue[];
  readiness: Readiness;
  originalRequest: string;
  attachments: (LumenAttachmentView & {
    unclear: string[];
    omitted: string[];
  })[];
  unknownCells: string[];
};

/**
 * The saved completeness of a form draft or a quote. A bare number is a
 * project id (the quote page); form drafts pass `{ kind: "form_draft" }`.
 */
export const getDraftState = createServerFn({ method: "GET" })
  .inputValidator(
    (input: number | { kind: string; draftId?: number; projectId?: number }) =>
      typeof input === "number" ? { kind: "quote", projectId: input } : input,
  )
  .handler(async ({ data }): Promise<DraftStateView> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view a draft");
    const { loadDraftStateFor, parseDraftTarget, targetLookup } = await import(
      "@/server/quoteReadiness"
    );
    // Normalised here too: the validator is skipped on direct server calls.
    const target = parseDraftTarget(
      typeof data === "number" ? { kind: "quote", projectId: data } : data,
    );
    const { evaluateReadiness, parseIssues, unknownCells } = await import(
      "@/lib/draftIntake"
    );
    const row = await loadDraftStateFor(targetLookup(target));
    if (!row)
      return {
        exists: false,
        issues: [],
        readiness: evaluateReadiness([]),
        originalRequest: "",
        attachments: [],
        unknownCells: [],
      };
    const { getDb } = await import("@/server/dbHandle");
    const { lumenDraftAttachments } = await import("@/server/db/schema");
    const { and, eq, isNull } = await import("drizzle-orm");
    const db = await getDb();
    const atts = await db
      .select()
      .from(lumenDraftAttachments)
      .where(
        and(
          target.kind === "form_draft"
            ? eq(lumenDraftAttachments.draftId, target.draftId)
            : eq(lumenDraftAttachments.projectId, target.projectId),
          isNull(lumenDraftAttachments.removedAt),
        ),
      );
    const issues = parseIssues(row.issues);
    return {
      exists: true,
      issues,
      readiness: evaluateReadiness(issues),
      originalRequest: row.originalRequest,
      attachments: atts.map((a) => {
        let unclear: string[] = [];
        let omitted: string[] = [];
        try {
          const o = JSON.parse(a.reading ?? "null")?.outcome as
            | AttachmentOutcome
            | undefined;
          unclear = o?.unclear ?? [];
          omitted = o?.omitted ?? [];
        } catch {
          /* no reading */
        }
        return {
          id: a.id,
          filename: a.filename,
          size: a.size,
          status: a.status,
          error: a.error,
          unclear,
          omitted,
        };
      }),
      unknownCells: [...unknownCells(issues)],
    };
  });

export type AnswerResult = { handled: false } | { handled: true; text: string };

export const answerDraftQuestion = createServerFn({ method: "POST" })
  .inputValidator((input: { projectId: number; text: string }) => ({
    projectId: Number(input?.projectId),
    text: String(input?.text ?? "").slice(0, 2000),
  }))
  .handler(async ({ data }): Promise<AnswerResult> => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("edit a quote");
    const { applyDraftAnswer } = await import("@/server/lumenDraftCore");
    return applyDraftAnswer(data.projectId, data.text, viewer.name ?? null);
  });

/** Exported for tests. */
export const answerDraftIssue = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      issueId: string;
      value: string | number;
    }) => ({
      projectId: Number(input?.projectId),
      issueId: String(input?.issueId ?? ""),
      value:
        typeof input?.value === "number"
          ? input.value
          : String(input?.value ?? "").slice(0, 200),
    }),
  )
  .handler(async ({ data }): Promise<AnswerResult> => {
    const { requireViewer } = await import("@/server/viewer");
    const viewer = await requireViewer("edit a quote");
    const { loadDraftStateFor } = await import("@/server/quoteReadiness");
    const { parseIssues, interpretAnswer } = await import("@/lib/draftIntake");
    const row = await loadDraftStateFor({ projectId: data.projectId });
    const issue = row
      ? parseIssues(row.issues).find((i) => i.id === data.issueId)
      : undefined;
    if (!issue) throw new Error("That item is no longer on this draft.");
    // Same validation as a chat answer.
    const parsed =
      issue.answer === "choice"
        ? (issue.choices ?? []).some((c) => c.value === data.value)
          ? { ok: true as const, value: data.value }
          : { ok: false as const }
        : interpretAnswer(issue, String(data.value));
    if (!parsed.ok) throw new Error("That value isn't valid for this item.");
    const { applyIssueValue } = await import("@/server/lumenDraftCore");
    const res = await applyIssueValue(
      data.projectId,
      issue.id,
      parsed.value,
      viewer.name ?? null,
      `Needs details: ${issue.label}`,
    );
    if (!res.handled)
      throw new Error(
        "This quote can't be changed right now (sent, locked or awaiting approval).",
      );
    return res;
  });

// ---------------------------------------------------------------------------
// Form drafts: answers applied through the FORM's own update path
// ---------------------------------------------------------------------------

export type DraftAnswerMatch =
  | { handled: false }
  | {
      handled: true;
      issueId: string;
      label: string;
      shown: string;
      ops: import("@/lib/sheetModel").SheetOp[];
    };

/**
 * Matches a chat reply to one of Lumen's own open questions on a form draft
 * and returns validated sheet operations against the form's LIVE sheet.
 * Writes nothing: the form applies the operations to its own state (the
 * same path staged proposals use), saves, then calls `resolveDraftIssue`.
 */
export const matchDraftAnswer = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      draftId: number;
      text: string;
      sheet: { rows: { id: string }[]; internalLaborRate: number };
    }) => ({
      draftId: Number(input?.draftId),
      text: String(input?.text ?? "").slice(0, 2000),
      sheet: {
        rows: (Array.isArray(input?.sheet?.rows) ? input.sheet.rows : [])
          .map((r) => ({ id: String(r?.id ?? "") }))
          .slice(0, 2000),
        internalLaborRate: Number(input?.sheet?.internalLaborRate) || 0,
      },
    }),
  )
  .handler(async ({ data }): Promise<DraftAnswerMatch> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("edit a draft");
    const { loadDraftStateFor } = await import("@/server/quoteReadiness");
    const { parseIssues, pickIssueForReply, opsForAnswer } = await import(
      "@/lib/draftIntake"
    );
    const row = await loadDraftStateFor({ draftId: data.draftId });
    if (!row || row.targetKind !== "form_draft") return { handled: false };
    let asked: string[] = [];
    try {
      asked = JSON.parse(row.askedIssueIds) as string[];
    } catch {
      asked = [];
    }
    const pick = pickIssueForReply(parseIssues(row.issues), asked, data.text);
    if (!pick) return { handled: false };
    // Throws a readable reason (e.g. the line was removed) — the chat shows
    // it and the issue stays open.
    const ops = opsForAnswer(pick.issue, pick.value, data.sheet as never);
    return {
      handled: true,
      issueId: pick.issue.id,
      label: pick.issue.label,
      shown:
        pick.issue.choices?.find((c) => c.value === pick.value)?.label ??
        String(pick.value),
      ops,
    };
  });

/**
 * Marks one form-draft issue resolved after the form saved the change, and
 * returns Lumen's confirmation plus the next small group of questions.
 */
export const resolveDraftIssue = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { draftId: number; issueId: string; shown: string }) => ({
      draftId: Number(input?.draftId),
      issueId: String(input?.issueId ?? ""),
      shown: String(input?.shown ?? "").slice(0, 200),
    }),
  )
  .handler(async ({ data }): Promise<{ text: string }> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("edit a draft");
    const { updateDraftIssues } = await import("@/server/quoteReadiness");
    const { resolveIssue, questionsMessage, evaluateReadiness } = await import(
      "@/lib/draftIntake"
    );
    let label = "";
    const next = await updateDraftIssues(
      { kind: "form_draft", draftId: data.draftId },
      (cur) => {
        const issue = cur.find((i) => i.id === data.issueId);
        if (!issue) throw new Error("That item is no longer on this draft.");
        label = issue.label;
        const resolved = resolveIssue(cur, issue.id, `Answered: ${data.shown}`);
        return { issues: resolved, asked: questionsMessage(resolved).asked };
      },
    );
    if (!next) throw new Error("This draft has no Lumen details to update.");
    const q = questionsMessage(next.issues);
    const r = evaluateReadiness(next.issues);
    const what = label.replace(/^(the|whether)\s+/i, "");
    return {
      text: `Updated ${what}: **${data.shown}**.${
        r.priceComplete
          ? ""
          : " Totals stay provisional until the remaining pricing is filled in."
      }\n\n${q.text}`,
    };
  });

/** "Needs details" card on the form: validated value → ops (applied by the form). */
export const matchDraftIssueValue = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      draftId: number;
      issueId: string;
      value: string | number;
      sheet: { rows: { id: string }[]; internalLaborRate: number };
    }) => ({
      draftId: Number(input?.draftId),
      issueId: String(input?.issueId ?? ""),
      value:
        typeof input?.value === "number"
          ? input.value
          : String(input?.value ?? "").slice(0, 200),
      sheet: {
        rows: (Array.isArray(input?.sheet?.rows) ? input.sheet.rows : []).map(
          (r) => ({ id: String(r?.id ?? "") }),
        ),
        internalLaborRate: Number(input?.sheet?.internalLaborRate) || 0,
      },
    }),
  )
  .handler(async ({ data }): Promise<DraftAnswerMatch> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("edit a draft");
    const { loadDraftStateFor } = await import("@/server/quoteReadiness");
    const { parseIssues, interpretAnswer, opsForAnswer } = await import(
      "@/lib/draftIntake"
    );
    const row = await loadDraftStateFor({ draftId: data.draftId });
    const issue = row
      ? parseIssues(row.issues).find((i) => i.id === data.issueId)
      : undefined;
    if (!issue || issue.status !== "open")
      throw new Error("That item is no longer open on this draft.");
    const parsed =
      issue.answer === "choice"
        ? (issue.choices ?? []).some((c) => c.value === data.value)
          ? { ok: true as const, value: data.value }
          : { ok: false as const }
        : interpretAnswer(issue, String(data.value));
    if (!parsed.ok) throw new Error("That value isn't valid for this item.");
    return {
      handled: true,
      issueId: issue.id,
      label: issue.label,
      shown:
        issue.choices?.find((c) => c.value === parsed.value)?.label ??
        String(parsed.value),
      ops: opsForAnswer(issue, parsed.value, data.sheet as never),
    };
  });
