/**
 * Server-only helper: load a prompt from the DB, fall back to the hardcoded default.
 * Import this inside createServerFn handlers (dynamic import pattern).
 */
export type LoadedPrompt = {
  content: string;
  model: string;
  maxTokens: number;
  /**
   * Where the effective values came from: the code default (no row, or an
   * unedited seeded row kept in sync with it) or a human-saved override.
   */
  source: "default" | "saved_override";
};

export async function loadPrompt(key: string): Promise<LoadedPrompt> {
  // Lazy-load defaults to avoid circular import at module level
  const { PROMPT_DEFAULTS } = await import("@/services/db/promptConfigService");
  const def = PROMPT_DEFAULTS[key];
  if (!def) throw new Error(`No prompt found for key: ${key}`);

  try {
    const { getDb } = await import("@/server/dbHandle");
    const { promptConfigs } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const [row] = await db
      .select()
      .from(promptConfigs)
      .where(eq(promptConfigs.key, key));

    if (row?.isActive) {
      // `listPromptConfigs` only seeds this table the FIRST time anyone opens
      // /prompt-configs — every row after that is a permanent DB record that
      // would otherwise never be touched again just because PROMPT_DEFAULTS
      // changes in code (e.g. a later fix raises `maxTokens` or rewrites the
      // prompt text). A row is only a REAL customization if a human actually
      // saved it via the editor (`updatePromptConfig`, which sets
      // `isCustomized: true`); an unedited seed (`isCustomized: false`) is
      // always safe to keep fully in sync with the current default —
      // content, model, AND maxTokens — so tuning fixes shipped in code take
      // effect immediately instead of being silently stuck on whatever was
      // seeded long ago (a byte-diff on `content` alone isn't a reliable
      // signal: any prompt-wording fix would itself look like "someone
      // customized it" and permanently block future healing).
      if (!row.isCustomized) {
        const needsSync =
          row.content !== def.content ||
          row.model !== def.model ||
          row.maxTokens !== def.maxTokens;
        if (needsSync) {
          try {
            await db
              .update(promptConfigs)
              .set({
                content: def.content,
                model: def.model,
                maxTokens: def.maxTokens,
                updatedAt: new Date(),
              })
              .where(eq(promptConfigs.id, row.id));
          } catch {
            // Best-effort sync — still return the healed values below even if the write fails.
          }
        }
        return {
          content: def.content,
          model: def.model,
          maxTokens: def.maxTokens,
          source: "default",
        };
      }
      // Real, human-saved customization — always respected as-is. A retired
      // model in it is NOT swapped silently: the takeoff configuration check
      // reports it and offers a targeted model-only update.
      return {
        content: row.content,
        model: row.model,
        maxTokens: row.maxTokens,
        source: "saved_override",
      };
    }
  } catch {
    // DB unavailable — fall through to hardcoded default
  }

  return {
    content: def.content,
    model: def.model,
    maxTokens: def.maxTokens,
    source: "default",
  };
}
