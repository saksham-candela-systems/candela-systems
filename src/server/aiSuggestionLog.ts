/**
 * src/server/aiSuggestionLog.ts
 *
 * Server-only writers for the AI suggestion log (`ai_suggestions`).
 *
 * These are plain functions rather than server functions, so other server code
 * (the document reader, project creation) can call them without a round trip.
 * That also means they must NOT live beside anything the browser imports —
 * a plain function holding a DB import would drag `@/lib/db` into the client
 * bundle, which the framework blocks outright. The client-callable side lives
 * in `@/services/db/aiSuggestionService`.
 *
 * Every function here is best-effort: this is instrumentation, and instrument
 * failure must never break the estimator's actual work.
 */

export type LogAiSuggestionInput = {
  source: "intake_documents" | "lumen_proposal";
  documentType: string | null;
  sourceFiles: string[];
  /** Serialized as-is; keep it JSON-safe. */
  suggestion: unknown;
  clarifications: { question: string; answer: string }[];
  userName: string | null;
};

/**
 * Plain function (not a server fn) so it can be called from other server code
 * without a round trip. Returns the new row id, or null if it couldn't be
 * written.
 */
export async function logAiSuggestion(
  input: LogAiSuggestionInput,
): Promise<number | null> {
  try {
    const { getDb } = await import("@/lib/db");
    const { aiSuggestions } = await import("@/server/db/schema");
    const db = await getDb();
    const [row] = await db
      .insert(aiSuggestions)
      .values({
        source: input.source,
        documentType: input.documentType,
        sourceFiles: JSON.stringify(input.sourceFiles ?? []),
        suggestion: JSON.stringify(input.suggestion ?? null),
        clarifications: JSON.stringify(input.clarifications ?? []),
        decision: "pending",
        userName: input.userName,
      })
      .returning({ id: aiSuggestions.id });
    return row?.id ?? null;
  } catch (err) {
    console.error("[aiSuggestions] insert failed:", err);
    return null;
  }
}

/**
 * Attaches the project and the values the estimator actually submitted, so the
 * suggestion can be compared against the real outcome later.
 *
 * Plain function: called from inside project creation, which already runs on
 * the server.
 */
export async function attachSuggestionOutcome(input: {
  suggestionId: number;
  projectId: number;
  finalValue: unknown;
}): Promise<void> {
  try {
    const { getDb } = await import("@/lib/db");
    const { aiSuggestions } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    await db
      .update(aiSuggestions)
      .set({
        projectId: input.projectId,
        finalValue: JSON.stringify(input.finalValue ?? null),
        decision: "applied",
        decidedAt: new Date(),
      })
      .where(eq(aiSuggestions.id, input.suggestionId));
  } catch (err) {
    console.error("[aiSuggestions] outcome update failed:", err);
  }
}
