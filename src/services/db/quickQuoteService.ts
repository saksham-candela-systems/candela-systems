/**
 * src/services/db/quickQuoteService.ts
 *
 * Persistence for Quick Quote drafts (`quick_quote_drafts`). Every function
 * is scoped to the caller's own owner key (`requireResearchOwner`): another
 * person's draft id reads as "not found". Saving is idempotent per
 * `clientRequestId`, so repeated clicks update one draft.
 *
 * Nothing here creates projects, quotes or proposals — that is a later step.
 */

import { createServerFn } from "@tanstack/react-start";
import type { QuickQuotePayload } from "@/lib/quickQuote";

export type QuickQuoteDraftStatus =
  | "incomplete"
  | "ready_for_proposal"
  | "proposal_generated";

export type QuickQuoteDraftSummary = {
  id: number;
  title: string;
  status: QuickQuoteDraftStatus;
  projectId: number | null;
  missingCount: number;
  updatedAt: string;
};

export type QuickQuoteDraftView = {
  id: number;
  clientRequestId: string;
  status: QuickQuoteDraftStatus;
  payload: QuickQuotePayload;
  updatedAt: string;
  projectId: number | null;
  quoteId: number | null;
  wordingSource: "ai" | "standard" | null;
};

export function toDraftView(
  row: import("@/server/db/schema").QuickQuoteDraft,
  payload: QuickQuotePayload,
): QuickQuoteDraftView {
  return {
    id: row.id,
    clientRequestId: row.clientRequestId,
    status: row.status,
    payload,
    updatedAt: row.updatedAt.toISOString(),
    projectId: row.projectId,
    quoteId: row.quoteId,
    wordingSource: row.wordingSource,
  };
}

export type SaveQuickQuoteInput = {
  id: number | null;
  clientRequestId: string;
  payload: QuickQuotePayload;
};

export const saveQuickQuoteDraft = createServerFn({ method: "POST" })
  .inputValidator((input: SaveQuickQuoteInput) => {
    const clientRequestId = String(input?.clientRequestId ?? "").trim();
    if (!/^[\w-]{8,80}$/.test(clientRequestId)) {
      throw new Error("Invalid request id.");
    }
    const p = input.payload;
    // A draft may start from an uploaded photo/scan with nothing typed yet.
    const hasUpload = Array.isArray(p?.attachments) && p.attachments.length > 0;
    if (
      !p ||
      typeof p.request !== "string" ||
      (!p.request.trim() && !hasUpload) ||
      !p.intake
    ) {
      throw new Error("Nothing to save yet.");
    }
    if (Array.isArray(p.attachments) && p.attachments.length > 12) {
      throw new Error("A Quick Quote can hold up to 12 photos or scans.");
    }
    if (p.request.length > 8000) throw new Error("The request is too long.");
    return {
      id: typeof input.id === "number" ? input.id : null,
      clientRequestId,
      payload: p,
    };
  })
  .handler(async ({ data }): Promise<QuickQuoteDraftView> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("save a Quick Quote draft");
    const { persistQuickQuoteDraft, parseQuickQuotePayload } = await import(
      "@/server/quickQuoteDrafts"
    );
    // ownerKey: persistQuickQuoteDraft scopes every write to this owner.
    const row = await persistQuickQuoteDraft(owner, data);
    return toDraftView(
      row,
      parseQuickQuotePayload(row.payload) ?? data.payload,
    );
  });

export const listQuickQuoteDrafts = createServerFn({ method: "GET" }).handler(
  async (): Promise<QuickQuoteDraftSummary[]> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("view Quick Quote drafts");
    const { getDb } = await import("@/server/dbHandle");
    const { quickQuoteDrafts } = await import("@/server/db/schema");
    const { and, desc, eq, isNull } = await import("drizzle-orm");
    const { proposalBlockers } = await import("@/lib/quickQuoteProposal");
    const { parseQuickQuotePayload: parsePayload } = await import(
      "@/server/quickQuoteDrafts"
    );
    const db = await getDb();
    const rows = await db
      .select()
      .from(quickQuoteDrafts)
      // Lumen-created requests (which carry a processing stage) live as
      // normal New Project form drafts — they are listed there, once.
      .where(
        and(
          eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
          isNull(quickQuoteDrafts.stage),
        ),
      )
      .orderBy(desc(quickQuoteDrafts.updatedAt))
      .limit(50);
    return rows.map((r) => {
      const p = parsePayload(r.payload);
      return {
        id: r.id,
        title: r.title,
        status: r.status,
        projectId: r.projectId,
        // Generated drafts are kept as they were; nothing left to fill in.
        missingCount: p && !r.projectId ? proposalBlockers(p.intake).length : 0,
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  },
);

export const getQuickQuoteDraft = createServerFn({ method: "GET" })
  .inputValidator((id: number) => {
    if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid draft id.");
    return id;
  })
  .handler(async ({ data: id }): Promise<QuickQuoteDraftView | null> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("open a Quick Quote draft");
    const { getDb } = await import("@/server/dbHandle");
    const { quickQuoteDrafts } = await import("@/server/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { parseQuickQuotePayload: parsePayload } = await import(
      "@/server/quickQuoteDrafts"
    );
    const db = await getDb();
    const [row] = await db
      .select()
      .from(quickQuoteDrafts)
      .where(
        and(
          eq(quickQuoteDrafts.id, id),
          eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
        ),
      )
      .limit(1);
    const payload = row ? parsePayload(row.payload) : null;
    if (!row || !payload) return null;
    return toDraftView(row, payload);
  });

export const deleteQuickQuoteDraft = createServerFn({ method: "POST" })
  .inputValidator((id: number) => {
    if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid draft id.");
    return id;
  })
  .handler(async ({ data: id }) => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("delete a Quick Quote draft");
    const { getDb } = await import("@/server/dbHandle");
    const { quickQuoteDrafts } = await import("@/server/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .delete(quickQuoteDrafts)
      .where(
        and(
          eq(quickQuoteDrafts.id, id),
          eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
        ),
      );
    return { ok: true };
  });

export type LumenHandoffResult = {
  id: number;
  /** False when this handoff already had an intake (retry / repeated click). */
  created: boolean;
};

/**
 * Opens a Quick Quote intake for a dashboard Lumen handoff.
 *
 * The client sends only the handoff key. The request, earlier statements and
 * prior-quote reference are read from the caller's OWN research message that
 * carries that key — written by application logic, not the model — so the
 * intake can't be fed anything Lumen didn't route. Insert-or-get on
 * (owner, key): a retry returns the existing intake and never overwrites it.
 * Nothing is generated, sent or approved.
 */
export const startQuickQuoteFromLumen = createServerFn({ method: "POST" })
  .inputValidator((input: { handoffKey: string }) => {
    const key = String(input?.handoffKey ?? "");
    if (!/^lumen-[a-f0-9]{40}$/.test(key)) throw new Error("Invalid handoff.");
    return { handoffKey: key };
  })
  .handler(async ({ data }): Promise<LumenHandoffResult> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("start a Quick Quote");
    const { getDb } = await import("@/server/dbHandle");
    const { quickQuoteDrafts, researchMessages, researchConversations } =
      await import("@/server/db/schema");
    const { and, eq, like, desc } = await import("drizzle-orm");
    const { emptyIntake, draftTitle } = await import("@/lib/quickQuote");
    const db = await getDb();

    const existing = async () => {
      const [row] = await db
        .select({ id: quickQuoteDrafts.id })
        .from(quickQuoteDrafts)
        .where(
          and(
            eq(quickQuoteDrafts.ownerKey, owner.ownerKey),
            eq(quickQuoteDrafts.clientRequestId, data.handoffKey),
          ),
        )
        .limit(1);
      return row ?? null;
    };
    const found = await existing();
    if (found) return { id: found.id, created: false };

    const [msg] = await db
      .select({ action: researchMessages.action })
      .from(researchMessages)
      .innerJoin(
        researchConversations,
        eq(researchConversations.id, researchMessages.conversationId),
      )
      .where(
        and(
          eq(researchConversations.ownerKey, owner.ownerKey),
          eq(researchMessages.role, "assistant"),
          like(researchMessages.action, `%"handoffKey":"${data.handoffKey}"%`),
        ),
      )
      .orderBy(desc(researchMessages.id))
      .limit(1);
    let action: {
      type?: string;
      request?: string;
      context?: { text: string; messageId: number }[];
      sourceQuoteRef?: string | null;
    } | null = null;
    try {
      action = msg?.action ? JSON.parse(msg.action) : null;
    } catch {
      action = null;
    }
    if (action?.type !== "quick_quote" || typeof action.request !== "string") {
      throw new Error("That Quick Quote request couldn't be found.");
    }

    const intake = {
      ...emptyIntake(),
      sourceQuote: action.sourceQuoteRef
        ? { ref: action.sourceQuoteRef, status: "pending_selection" as const }
        : null,
    };
    const payload: QuickQuotePayload = {
      version: 1,
      request: action.request.slice(0, 8000),
      clarifications: [],
      intake,
      defaults: [],
      origin: "lumen",
      context: (action.context ?? []).slice(0, 6),
      pendingExtraction: true,
    };
    const [row] = await db
      .insert(quickQuoteDrafts)
      .values({
        ownerKey: owner.ownerKey,
        ownerName: owner.ownerName,
        clientRequestId: data.handoffKey,
        title: draftTitle(intake),
        status: "incomplete",
        request: payload.request,
        payload: JSON.stringify(payload),
        payloadVersion: 1,
      })
      .onConflictDoNothing({
        target: [quickQuoteDrafts.ownerKey, quickQuoteDrafts.clientRequestId],
      })
      .returning({ id: quickQuoteDrafts.id });
    if (row) return { id: row.id, created: true };
    const raced = await existing();
    if (!raced) throw new Error("Couldn't start the Quick Quote.");
    return { id: raced.id, created: false };
  });
