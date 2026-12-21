/**
 * src/services/db/aiSuggestionService.ts
 *
 * The record of what the AI proposed and what the estimator actually did with
 * it — the training data the business asked for ("all user activity is critical
 * training data").
 *
 * A suggestion on its own is worth little. The value is in the pair:
 *
 *   suggestion  → "25 min/fixture, $112 material, 48 qty"
 *   finalValue  → "40 min/fixture, $118 material, 48 qty"
 *
 * i.e. how Candela Systems really prices work versus how a general-purpose
 * model guesses. So a draft is written when it is produced, updated when it is
 * accepted or rejected, and updated again with the submitted values when a
 * project is created from it.
 *
 * This module holds only what the BROWSER calls. The server-side writers live in
 * `@/server/aiSuggestionLog` — keeping them here would pull `@/lib/db` into the
 * client bundle (the framework blocks that outright), because a plain exported
 * function's imports can't be stripped the way a server function's are.
 *
 * Best-effort throughout: instrumentation must never break real work.
 */

import { createServerFn } from "@tanstack/react-start";

export type SuggestionDecision = "pending" | "applied" | "discarded";

/** Records whether the estimator pulled a draft into their sheet or rejected it. */
export const recordSuggestionDecision = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      suggestionId: number;
      decision: Exclude<SuggestionDecision, "pending">;
      /** What was applied, if it differs from the raw suggestion. */
      appliedValue?: unknown;
    }) => input,
  )
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    try {
      const { getDb } = await import("@/server/dbHandle");
      const { aiSuggestions } = await import("@/server/db/schema");
      const { eq } = await import("drizzle-orm");
      const db = await getDb();
      await db
        .update(aiSuggestions)
        .set({
          decision: data.decision,
          decidedAt: new Date(),
          ...(data.appliedValue !== undefined
            ? { finalValue: JSON.stringify(data.appliedValue) }
            : {}),
        })
        .where(eq(aiSuggestions.id, data.suggestionId));
      return { ok: true };
    } catch (err) {
      console.error("[aiSuggestions] decision update failed:", err);
      return { ok: false };
    }
  });

export type AiSuggestionRow = {
  id: number;
  projectId: number | null;
  source: string;
  documentType: string | null;
  sourceFiles: string[];
  decision: SuggestionDecision;
  questionCount: number;
  answeredCount: number;
  proposedRows: number;
  userName: string | null;
  createdAt: Date;
};

/**
 * Recent AI drafts and how they were received. Reads the JSON columns down to
 * counts here rather than shipping every payload to the browser.
 */
export const listAiSuggestions = createServerFn({ method: "GET" }).handler(
  async (): Promise<AiSuggestionRow[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { aiSuggestions } = await import("@/server/db/schema");
    const { desc } = await import("drizzle-orm");
    const db = await getDb();
    const rows = await db
      .select()
      .from(aiSuggestions)
      .orderBy(desc(aiSuggestions.createdAt))
      .limit(100);

    const parseJson = <T>(raw: string | null, fallback: T): T => {
      if (!raw) return fallback;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    };

    return rows.map((row) => {
      const suggestion = parseJson<{
        rows?: unknown[];
        questions?: unknown[];
      }>(row.suggestion, {});
      const clarifications = parseJson<{ answer?: string }[]>(
        row.clarifications,
        [],
      );
      return {
        id: row.id,
        projectId: row.projectId,
        source: row.source,
        documentType: row.documentType,
        sourceFiles: parseJson<string[]>(row.sourceFiles, []),
        decision: row.decision,
        questionCount: Array.isArray(suggestion.questions)
          ? suggestion.questions.length
          : 0,
        answeredCount: clarifications.filter(
          (c) => (c.answer ?? "").trim() !== "",
        ).length,
        proposedRows: Array.isArray(suggestion.rows)
          ? suggestion.rows.length
          : 0,
        userName: row.userName,
        createdAt: row.createdAt,
      };
    });
  },
);
