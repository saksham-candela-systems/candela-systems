/**
 * src/services/db/lumenChatService.ts
 *
 * Chat history for both of Lumen's surfaces.
 *
 * There are two chats — the quote's, about how the proposal reads, and the
 * project form's, about what the job costs — and they are two SURFACES of one
 * engine rather than two features. So one table with a discriminator, and one
 * service, rather than a second history to keep in step with the first.
 *
 * A sheet conversation can begin on a project that has never been saved, so
 * it is keyed by draft until there is a project to key it by. When
 * `createProjectFromIntake` turns that draft into a project the rows are
 * re-keyed, so the conversation carries over at exactly the moment the work
 * becomes real.
 */

import { createServerFn } from "@tanstack/react-start";

export type ChatSurface = "sheet" | "proposal";

/**
 * Which conversation.
 *
 * Exactly one of `quoteId` / `projectId` / `draftId` identifies it, alongside
 * the surface. A quote's chat is keyed by quote (that is what it is about);
 * a sheet chat by project, or by draft while the project doesn't exist yet.
 */
export type ChatKey = {
  surface: ChatSurface;
  quoteId?: number | null;
  projectId?: number | null;
  draftId?: number | null;
};

/** The `where` for one conversation. Never matches everything by accident. */
async function keyFilter(key: ChatKey) {
  const { lumenMessages } = await import("@/server/db/schema");
  const { and, eq, isNull } = await import("drizzle-orm");
  const surface = eq(lumenMessages.surface, key.surface);

  if (key.surface === "proposal") {
    if (!key.quoteId) return null;
    return and(surface, eq(lumenMessages.quoteId, key.quoteId));
  }
  if (key.projectId) {
    return and(surface, eq(lumenMessages.projectId, key.projectId));
  }
  if (key.draftId) {
    /**
     * `isNull(projectId)` as well as the draft id: once a draft becomes a
     * project its rows are re-keyed and gain a project id, and they belong
     * to the project's conversation from then on. Without this they would
     * appear in both.
     */
    return and(
      surface,
      eq(lumenMessages.draftId, key.draftId),
      isNull(lumenMessages.projectId),
    );
  }
  // Nothing identifies a conversation yet — a brand-new form before its
  // first draft save. Returning null means "no history", not "all history".
  return null;
}

/** Load one conversation, oldest first. */
export const loadChatHistory = createServerFn({ method: "GET" })
  .inputValidator((key: ChatKey) => key)
  .handler(async ({ data: key }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { lumenMessages } = await import("@/server/db/schema");
    const { asc } = await import("drizzle-orm");
    const where = await keyFilter(key);
    if (!where) return [];
    const db = await getDb();
    return db
      .select()
      .from(lumenMessages)
      .where(where)
      .orderBy(asc(lumenMessages.createdAt));
  });

/** Append a user + assistant pair. */
export const saveChatMessages = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      key: ChatKey;
      messages: { role: "user" | "assistant"; content: string }[];
    }) => input,
  )
  .handler(async ({ data: { key, messages } }) => {
    /**
     * Writing history is not editing the quote.
     *
     * A viewer may ask questions and use lookups — that was the point of
     * separating the permission from the answer — so their conversation has
     * to be storable too. What stays gated is staging a change, which is
     * checked where changes are staged.
     */
    const { getDb } = await import("@/server/dbHandle");
    const { lumenMessages } = await import("@/server/db/schema");
    const db = await getDb();

    // Nothing to key it to yet: the caller saves a draft first, so this is
    // only reachable if that failed. Dropping the row is better than
    // writing an unreachable one.
    if (
      key.surface === "proposal" ? !key.quoteId : !key.projectId && !key.draftId
    ) {
      return;
    }

    await db.insert(lumenMessages).values(
      messages.map((m) => ({
        surface: key.surface,
        quoteId: key.quoteId ?? null,
        projectId: key.projectId ?? null,
        draftId: key.draftId ?? null,
        role: m.role,
        content: m.content,
      })),
    );
  });

/** Clear one conversation. */
export const clearChatHistory = createServerFn({ method: "POST" })
  .inputValidator((key: ChatKey) => key)
  .handler(async ({ data: key }) => {
    const { getDb } = await import("@/server/dbHandle");
    const { lumenMessages } = await import("@/server/db/schema");
    const where = await keyFilter(key);
    if (!where) return;
    const db = await getDb();
    await db.delete(lumenMessages).where(where);
  });

/**
 * Moves a draft's sheet conversation onto the project it became.
 *
 * Called by `createProjectFromIntake`. A plain function, not a server
 * function: it runs inside that handler, and a server function calling
 * another over HTTP to reach code in the same process is a round trip for
 * nothing. Never throws — losing the chat history would be a pity, losing
 * the project because of it would be absurd.
 */
export async function adoptDraftChat(input: {
  draftId: number;
  projectId: number;
}): Promise<void> {
  try {
    const { getDb } = await import("@/server/dbHandle");
    const { lumenMessages } = await import("@/server/db/schema");
    const { and, eq, isNull } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .update(lumenMessages)
      .set({ projectId: input.projectId })
      .where(
        and(
          eq(lumenMessages.surface, "sheet"),
          eq(lumenMessages.draftId, input.draftId),
          isNull(lumenMessages.projectId),
        ),
      );
  } catch (err) {
    console.error("[lumenChatService] could not carry the chat over", err);
  }
}
