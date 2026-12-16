/**
 * src/services/ai/lumenChat.ts
 *
 * Lumen — project-aware estimating assistant for Candela Systems.
 *
 * Project facts are built by `@/server/lumenProjectContext`, shared with the
 * dashboard research chat.
 *
 * Key resolution: process.env.AIS_ANTHROPIC_API_KEY (platform-injected only).
 *
 * Falls back to a canned response when no key is present — never throws.
 * Never identifies itself as an AI model or names the underlying technology.
 */

import { createServerFn } from "@tanstack/react-start";

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type LumenChatInput = {
  projectId: number;
  messages: ChatMessage[];
};

// ─────────────────────────────────────────────────────────────────────────────
// Canned reply — shown when no API key is configured
// ─────────────────────────────────────────────────────────────────────────────

const CANNED_REPLY =
  "Lumen isn't connected to an AI key yet, so I can't run live analysis right now. " +
  "Once an `AIS_ANTHROPIC_API_KEY` is configured in the app secrets, I can answer questions about this quote, " +
  "run what-if scenarios, and walk through the numbers in detail. " +
  "In the meantime, check the Totals and Energy Savings sections on the quote for the current figures.";

function resolveApiKey(): string | null {
  if (typeof process === "undefined") return null;
  return process.env.AIS_ANTHROPIC_API_KEY ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Server function
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Whether Lumen can answer at all.
 *
 * Without a key `askLumen` replies with a canned explanation, which is right
 * inside a project page but wrong for a chat a user opens on purpose: the
 * dashboard asks first and says so up front instead of saving a canned reply
 * into the project's history as if it were an answer.
 */
export const getLumenStatus = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ aiConfigured: boolean }> => ({
    aiConfigured: resolveApiKey() !== null,
  }),
);

export const askLumen = createServerFn({ method: "POST" })
  .inputValidator((input: LumenChatInput) => input)
  .handler(async ({ data }): Promise<string> => {
    const apiKey = resolveApiKey();

    if (!apiKey) {
      return CANNED_REPLY;
    }

    const { loadProjectContext, buildSystemPrompt } = await import(
      "@/server/lumenProjectContext"
    );
    const loaded = await loadProjectContext(data.projectId);
    if ("error" in loaded) return loaded.error;
    const { ctx } = loaded;

    try {
      const { createAnthropicClient } = await import("@/server/httpLog");
      const client = await createAnthropicClient(apiKey, {
        module: "lumen-chat",
        refId: data.projectId,
      });

      const { loadPrompt } = await import("@/services/ai/promptLoader");
      const promptCfg = await loadPrompt("lumen_chat");

      const {
        findArithmeticErrors,
        arithmeticCorrectionNote,
        annotateHistory,
      } = await import("@/lib/arithmeticCheck");
      // Same check as the dashboard research chat: verified mistakes in
      // earlier answers are corrected, not carried forward, and a wrong
      // calculation in the new reply gets one regeneration.
      const historyNote = arithmeticCorrectionNote(
        data.messages
          .filter((m) => m.role === "assistant")
          .flatMap((m) => findArithmeticErrors(m.content)),
        "earlier in this conversation",
      );
      const ask = async (extra: string) => {
        const response = await client.messages.create({
          model: promptCfg.model,
          max_tokens: promptCfg.maxTokens,
          system: [buildSystemPrompt(ctx, promptCfg.content), extra]
            .filter(Boolean)
            .join("\n\n"),
          messages: annotateHistory(data.messages).map((m) => ({
            role: m.role,
            content: m.content,
          })),
        });
        const block = response.content[0];
        return block?.type === "text" ? block.text : null;
      };

      let raw = await ask(historyNote);
      const draftErrors = raw ? findArithmeticErrors(raw) : [];
      if (raw && draftErrors.length > 0) {
        const retry = await ask(
          [
            historyNote,
            arithmeticCorrectionNote(draftErrors, "in your draft reply"),
          ]
            .filter(Boolean)
            .join("\n\n"),
        );
        if (retry && findArithmeticErrors(retry).length < draftErrors.length)
          raw = retry;
      }

      if (raw) {
        // Normalize inline " - " separators to real newlines so markdown renders correctly
        // even if the model ignores newline instructions
        const text = raw
          .replace(/ - \*\*/g, "\n- **") // " - **Foo:**" → newline bullet
          .replace(/ - ([A-Z])/g, "\n- $1") // " - New " → newline bullet (capitalized)
          .trim();
        return text;
      }
      return "I couldn't generate a response. Please try again.";
    } catch (err) {
      console.error("[lumenChat] Anthropic error:", err);
      return "Lumen encountered an error. Please try again in a moment.";
    }
  });
