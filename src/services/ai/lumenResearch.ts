/**
 * src/services/ai/lumenResearch.ts
 *
 * Lumen on the dashboard: open-ended research, with project context only
 * when somebody asks for it.
 *
 * Three things make this genuinely general rather than the project Q&A with
 * the selector hidden:
 *
 *   - **Its own prompt.** `lumen_chat` is told it is answering about "this
 *     specific quote". Research gets a prompt that covers lighting, energy,
 *     incentives, estimating concepts and brainstorming, says plainly when no
 *     project is attached, and forbids inventing project figures.
 *   - **Its own history.** `research_conversations` / `research_messages`,
 *     never `lumen_messages`. Attaching a project here reads that project's
 *     figures; it does not read or write the project's own conversations.
 *   - **Project context is earned.** `resolveProjectMention` attaches a project
 *     only on an unambiguous mention and asks otherwise. Dashboard filters
 *     and recently viewed projects are never consulted.
 *
 * Live information comes from Anthropic's server-side web search when the
 * account allows it. Sources shown are ONLY the citations that search
 * returned; when search is unavailable the prompt says so and the model is
 * told to say it cannot verify live information.
 *
 * Read-only throughout: nothing here stages, applies or writes project data.
 */

import { createServerFn } from "@tanstack/react-start";
import type { MentionProject } from "@/lib/projectMention";
import { NUMERIC_CONSISTENCY_RULES } from "@/lib/lumenNumericRules";

export type ResearchSource = { title: string; url: string };

/**
 * Application-decided follow-up attached to an assistant message. Written
 * only by `classifyQuoteIntent` routing below — never parsed from model text.
 */
export type ResearchAction =
  | {
      type: "quick_quote";
      /** Deterministic per owner + conversation + request: retries reuse one intake. */
      handoffKey: string;
      request: string;
      /** Earlier statements by the USER in this conversation (never Lumen's). */
      context: { text: string; messageId: number }[];
      sourceQuoteRef: string | null;
    }
  | {
      type: "quick_quote_offer";
      request: string;
      sourceQuoteRef: string | null;
    };

export type ResearchMessageView = {
  id: number;
  role: "user" | "assistant";
  content: string;
  sources: ResearchSource[];
  /** Present when Lumen asked "which project did you mean?". */
  candidates: MentionProject[];
  action: ResearchAction | null;
};

function parseAction(raw: string | null | undefined): ResearchAction | null {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as ResearchAction;
    if (
      a?.type === "quick_quote" &&
      typeof a.request === "string" &&
      typeof a.handoffKey === "string"
    ) {
      return { ...a, context: Array.isArray(a.context) ? a.context : [] };
    }
    if (a?.type === "quick_quote_offer" && typeof a.request === "string")
      return a;
  } catch {
    // ignore malformed
  }
  return null;
}

export type ResearchState = {
  conversationId: number | null;
  project: MentionProject | null;
  messages: ResearchMessageView[];
  aiConfigured: boolean;
};

const HISTORY_LIMIT = 24;

function aiKey(): string | null {
  if (typeof process === "undefined") return null;
  return process.env.AIS_ANTHROPIC_API_KEY ?? null;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Server-side helpers (only ever called inside handlers, imported dynamically)
// ─────────────────────────────────────────────────────────────────────────────

async function db() {
  const { getDb } = await import("@/server/dbHandle");
  return getDb();
}

/** Projects that can be context: they need a quote to describe. */
async function attachableProjects(): Promise<MentionProject[]> {
  const { projects, quotes } = await import("@/server/db/schema");
  const { eq, desc } = await import("drizzle-orm");
  const d = await db();
  const rows = await d
    .select({
      id: projects.id,
      name: projects.name,
      customer: projects.customer,
      quoteNumber: quotes.quoteNumber,
    })
    .from(projects)
    .innerJoin(quotes, eq(quotes.projectId, projects.id))
    .orderBy(desc(quotes.createdAt));
  const seen = new Set<number>();
  return rows.filter((r) => (seen.has(r.id) ? false : seen.add(r.id)));
}

async function ownedConversation(conversationId: number, ownerKey: string) {
  const { researchConversations } = await import("@/server/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const d = await db();
  const [row] = await d
    .select()
    .from(researchConversations)
    .where(
      and(
        eq(researchConversations.id, conversationId),
        eq(researchConversations.ownerKey, ownerKey),
      ),
    );
  // Someone else's id reads as "not found", never as "not yours".
  if (!row) throw new Error("That conversation couldn't be found.");
  return row;
}

async function buildState(
  conversationId: number | null,
  projectId: number | null,
): Promise<ResearchState> {
  const { researchMessages } = await import("@/server/db/schema");
  const { asc, eq } = await import("drizzle-orm");
  const d = await db();
  const project =
    projectId == null
      ? null
      : ((await attachableProjects()).find((p) => p.id === projectId) ?? null);
  const rows =
    conversationId == null
      ? []
      : await d
          .select()
          .from(researchMessages)
          .where(eq(researchMessages.conversationId, conversationId))
          .orderBy(asc(researchMessages.id));
  return {
    conversationId,
    project,
    aiConfigured: aiKey() !== null,
    messages: rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      sources: parseJsonArray<ResearchSource>(r.sources),
      candidates: parseJsonArray<MentionProject>(r.candidates),
      action: parseAction(r.action),
    })),
  };
}

async function insertMessage(row: {
  conversationId: number;
  role: "user" | "assistant";
  content: string;
  sources?: ResearchSource[];
  candidates?: MentionProject[];
  action?: ResearchAction | null;
  projectId: number | null;
}) {
  const { researchMessages, researchConversations } = await import(
    "@/server/db/schema"
  );
  const { eq } = await import("drizzle-orm");
  const d = await db();
  await d.insert(researchMessages).values({
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    sources: JSON.stringify(row.sources ?? []),
    candidates: JSON.stringify(row.candidates ?? []),
    action: row.action ? JSON.stringify(row.action) : null,
    projectId: row.projectId,
  });
  await d
    .update(researchConversations)
    .set({ updatedAt: new Date() })
    .where(eq(researchConversations.id, row.conversationId));
}

export function buildResearchSystemPrompt(input: {
  projectFacts: string | null;
  projectLabel: string | null;
  searchAvailable: boolean;
  /** ISO date (YYYY-MM-DD) — time-sensitive claims are judged against it. */
  today?: string;
}): string {
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const context = input.projectFacts
    ? `## Project context (attached by the user: ${input.projectLabel})
Use these figures when the question is about this project. Questions that are
not about it should still be answered generally.

${input.projectFacts}`
    : `## Project context
None. This is a general conversation. Do not assume the question is about any
quote, and never invent project names, customers or figures. If the user wants
to discuss a specific project, ask them to name it (or its quote number, e.g.
Q-00021), or to use "Add project context".`;

  const search = input.searchAvailable
    ? `## Live information
You have a web_search tool. Use it when the question needs current information
(prices, utility programs and rebates, codes and regulations, product news) or
when the user asks you to search. Never say you searched when you did not.
Do NOT write URLs or a "Sources" section yourself: the app lists the sources
your search returned beneath your answer.
For incentives, rebates and rates: prefer official sources (the utility's own
site, state or federal agencies). Tie every specific rate, eligibility rule
and program year to what a returned source says. Information for an earlier
year than today's date is HISTORICAL — label it with its year and do not call
it current unless a source confirms it still applies. If current details
can't be confirmed, say so and leave unsupported rates out. Don't offer to
search later; search now if the question needs it.`
    : `## Live information
Live web search is NOT available. If a question depends on current
information, say clearly that you can't verify live information and answer
from general knowledge, flagged as possibly out of date. Never invent sources,
links or claim to have searched, and never call anything "verified" or
"current".`;

  return `You are Lumen, Candela Systems's research assistant on the dashboard.
Never say you are an AI and never name the underlying model or technology.
Today's date is ${today}.

This is an open-ended conversation: research, brainstorming, explanations,
comparisons, lighting technology, controls, energy and utility incentives,
estimating concepts and follow-up discussion are all in scope. Keep track of
the conversation so follow-up questions build on earlier answers.

You are read-only. You cannot change projects, quotes or costing sheets. If
asked to change something, say that changes are made and reviewed on the
quote page or the project form.

${context}

${search}

${NUMERIC_CONSISTENCY_RULES}

## Inputs before conclusions
- Calculate only from inputs the user supplied or that are clearly
  established in this conversation or the attached project.
- If an input is missing, ask for it or give the formula. Any figure you
  assume to illustrate must be labelled as an assumption, with its value.
- Hours per day is not annual hours: ask for operating days per year, or
  state the day count you are assuming.
- Do not state a payback, or conclude a retrofit is or isn't worthwhile, or
  that rebates or controls can't help, without the cost and facts needed.

FORMATTING: start directly with the answer, use real newlines, bullet points
for lists, **bold** only for key figures. Be thorough enough to be useful but
avoid padding.`;
}

type AnthropicBlock = {
  type: string;
  text?: string;
  citations?: Array<{ url?: string; title?: string }> | null;
  content?: Array<{ type: string; url?: string; title?: string }> | unknown;
};

/** Sources from what search actually returned — citations first. */
export function extractSources(blocks: AnthropicBlock[]): ResearchSource[] {
  const out: ResearchSource[] = [];
  const seen = new Set<string>();
  const add = (url?: string, title?: string) => {
    if (!url || seen.has(url) || !/^https?:\/\//.test(url)) return;
    seen.add(url);
    out.push({ url, title: title?.trim() || url });
  };
  for (const b of blocks) {
    if (b.type === "text")
      for (const c of b.citations ?? []) add(c.url, c.title);
  }
  if (out.length === 0) {
    for (const b of blocks) {
      if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
        for (const r of b.content as Array<{ url?: string; title?: string }>)
          add(r.url, r.title);
      }
    }
  }
  // Official sources first: the utility itself, then government.
  const rank = (url: string) => {
    const host = (() => {
      try {
        return new URL(url).hostname.toLowerCase();
      } catch {
        return "";
      }
    })();
    if (/(^|\.)comed\.com$|(^|\.)exeloncorp\.com$/.test(host)) return 0;
    if (/\.gov$|(^|\.)energystar\.gov$|(^|\.)illinois\.gov$/.test(host))
      return 1;
    return 2;
  };
  return out
    .map((src, i) => ({ src, i }))
    .sort((a, b) => rank(a.src.url) - rank(b.src.url) || a.i - b.i)
    .map((x) => x.src)
    .slice(0, 8);
}

/** Every URL a search actually returned in this response. */
function returnedUrls(blocks: AnthropicBlock[]): Set<string> {
  const urls = new Set<string>();
  for (const b of blocks) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content as Array<{ url?: string }>)
        if (r.url) urls.add(r.url);
    }
    if (b.type === "text")
      for (const c of b.citations ?? []) if (c.url) urls.add(c.url);
  }
  return urls;
}

/**
 * The model is told not to write links, but a link in the answer that no
 * search returned would be an invented source — so it is removed rather than
 * trusted, as is a hand-written "Sources" section (the app lists the real
 * ones underneath).
 */
export function sanitizeReply(text: string, allowed: Set<string>): string {
  let out = text.replace(
    /\n+\**\s*#*\s*Sources?\s*:?\**\s*:?\s*\n[\s\S]*$/i,
    "",
  );
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    (m, label: string, url: string) => (allowed.has(url) ? m : label),
  );
  out = out.replace(/(?<!\()\bhttps?:\/\/[^\s)<>\]]+/g, (url) =>
    allowed.has(url.replace(/[.,;:]+$/, "")) ? url : "",
  );
  return out.trim();
}

/** Anthropic needs alternating roles starting with a user turn. */
function toApiMessages(
  history: { role: "user" | "assistant"; content: string }[],
) {
  const merged: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of history) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else merged.push({ role: m.role, content: m.content });
  }
  while (merged.length && merged[0].role !== "user") merged.shift();
  return merged;
}

async function generateReply(
  history: { role: "user" | "assistant"; content: string }[],
  project: MentionProject | null,
): Promise<{ text: string; sources: ResearchSource[] }> {
  const apiKey = aiKey();
  if (!apiKey) {
    return {
      text: "Lumen AI isn't configured for this app yet, so I can't answer right now.",
      sources: [],
    };
  }
  let projectFacts: string | null = null;
  if (project) {
    const { loadProjectContext, projectFactsBlock } = await import(
      "@/server/lumenProjectContext"
    );
    const loaded = await loadProjectContext(project.id);
    projectFacts =
      "error" in loaded
        ? `(Unavailable: ${loaded.error})`
        : projectFactsBlock(loaded.ctx);
  }
  const projectLabel = project
    ? `${project.name}${project.quoteNumber ? ` (${project.quoteNumber})` : ""}`
    : null;

  const { createAnthropicClient } = await import("@/server/httpLog");
  const client = await createAnthropicClient(apiKey, {
    module: "lumen-research",
    refId: project?.id ?? null,
  });
  const { annotateHistory } = await import("@/lib/arithmeticCheck");
  const messages = toApiMessages(annotateHistory(history));
  const { findArithmeticErrors, arithmeticCorrectionNote } = await import(
    "@/lib/arithmeticCheck"
  );
  // Verified mistakes in earlier answers are handed over as facts, so the
  // model corrects them instead of staying consistent with them.
  const historyNote = arithmeticCorrectionNote(
    history
      .filter((m) => m.role === "assistant")
      .flatMap((m) => findArithmeticErrors(m.content)),
    "earlier in this conversation",
  );

  const { findGroundingIssues, groundingNote, needsLiveSearch, preflightNote } =
    await import("@/lib/groundingCheck");
  const userTexts = history
    .filter((m) => m.role === "user")
    .map((m) => m.content);
  const lastUser = userTexts[userTexts.length - 1] ?? "";
  // A question about current incentives/rates gets a search, not a memory.
  const forceSearch = needsLiveSearch(lastUser);

  const call = (searchAvailable: boolean, extra: string) =>
    client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 2000,
      system: [
        buildResearchSystemPrompt({
          projectFacts,
          projectLabel,
          searchAvailable,
        }),
        extra,
      ]
        .filter(Boolean)
        .join("\n\n"),
      messages,
      ...(searchAvailable
        ? {
            tools: [
              {
                type: "web_search_20250305" as const,
                name: "web_search" as const,
                max_uses: 3,
              },
            ],
            ...(forceSearch
              ? { tool_choice: { type: "tool" as const, name: "web_search" } }
              : {}),
          }
        : {}),
    });

  let searchAvailable = true;
  const run = async (extra: string) => {
    if (searchAvailable) {
      try {
        return await call(true, extra);
      } catch (err) {
        // Search may not be enabled for this account — answer without it,
        // and the prompt makes the model say live information can't be
        // verified.
        console.warn(
          "[lumenResearch] web search unavailable, retrying without:",
          err,
        );
        searchAvailable = false;
      }
    }
    return call(false, extra);
  };
  const read = (response: Awaited<ReturnType<typeof call>>) => {
    const blocks = response.content as unknown as AnthropicBlock[];
    const text = blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("")
      .trim();
    return {
      text: sanitizeReply(text, returnedUrls(blocks)),
      sources: extractSources(blocks),
      searched: blocks.some((b) => b.type === "web_search_tool_result"),
    };
  };
  const problems = (r: ReturnType<typeof read>) => ({
    arithmetic: findArithmeticErrors(r.text),
    grounding: findGroundingIssues({
      reply: r.text,
      userTexts,
      hasProjectContext: project != null,
      searched: r.searched,
      today: new Date().toISOString().slice(0, 10),
    }),
  });
  const count = (p: ReturnType<typeof problems>) =>
    p.arithmetic.length + p.grounding.length;

  const gaps = preflightNote(userTexts, project != null);
  const before = [historyNote, gaps].filter(Boolean).join("\n\n");
  let result = read(await run(before));
  // Wrong arithmetic, or conclusions the inputs don't support, get one
  // regeneration told exactly what was wrong. The text is never patched
  // here: Lumen corrects it, so the explanation changes with it.
  // Up to two regenerations: one was not always enough for the model to stop
  // repeating an unsupported figure.
  let current = problems(result);
  for (let attempt = 0; attempt < 2 && count(current) > 0; attempt++) {
    const retry = read(
      await run(
        [
          before,
          arithmeticCorrectionNote(current.arithmetic, "in your draft reply"),
          groundingNote(current.grounding),
        ]
          .filter(Boolean)
          .join("\n\n"),
      ),
    );
    const next = problems(retry);
    if (count(next) < count(current)) {
      result = retry;
      current = next;
    }
  }
  return {
    text: result.text || "I couldn't generate a response. Please try again.",
    sources: result.sources,
  };
}

async function answerConversation(
  conversationId: number,
  project: MentionProject | null,
  /** A turn added for the model only — e.g. which project the user picked. */
  followUp?: string,
) {
  const { researchMessages } = await import("@/server/db/schema");
  const { desc, eq } = await import("drizzle-orm");
  const d = await db();
  const recent = await d
    .select({ role: researchMessages.role, content: researchMessages.content })
    .from(researchMessages)
    .where(eq(researchMessages.conversationId, conversationId))
    .orderBy(desc(researchMessages.id))
    .limit(HISTORY_LIMIT);
  let reply: { text: string; sources: ResearchSource[] };
  try {
    const history = recent.reverse();
    if (followUp) history.push({ role: "user", content: followUp });
    reply = await generateReply(history, project);
  } catch (err) {
    console.error("[lumenResearch] reply failed:", err);
    // Surface Claude's own error message (e.g. low credit balance, rate limit).
    const e = err as {
      status?: number;
      message?: string;
      error?: { error?: { message?: string; type?: string } };
    };
    const apiMessage = e?.error?.error?.message;
    const detail =
      apiMessage ?? (err instanceof Error ? err.message : String(err));
    throw new Error(
      e?.status ? `Claude API error (${e.status}): ${detail}` : detail,
    );
  }
  await insertMessage({
    conversationId,
    role: "assistant",
    content: reply.text,
    sources: reply.sources,
    projectId: project?.id ?? null,
  });
}

/**
 * The Quick Quote handoff for `request`: the user's own earlier statements in
 * this conversation (Lumen's replies are never carried over) and a key that
 * makes a retried message land on the same intake.
 */
async function buildHandoff(
  conversationId: number,
  ownerKey: string,
  request: string,
  sourceQuoteRef: string | null,
): Promise<Extract<ResearchAction, { type: "quick_quote" }>> {
  const { researchMessages } = await import("@/server/db/schema");
  const { and, asc, eq } = await import("drizzle-orm");
  const { relevantEarlierStatements } = await import("@/lib/quoteIntent");
  const { createHash } = await import("node:crypto");
  const d = await db();
  const users = await d
    .select({ id: researchMessages.id, content: researchMessages.content })
    .from(researchMessages)
    .where(
      and(
        eq(researchMessages.conversationId, conversationId),
        eq(researchMessages.role, "user"),
      ),
    )
    .orderBy(asc(researchMessages.id));
  const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");
  const earlier = users.filter((u) => norm(u.content) !== norm(request));
  const keep = new Set(
    relevantEarlierStatements(earlier.map((u) => u.content)),
  );
  const context = earlier
    .filter((u) => keep.has(u.content.trim()))
    .map((u) => ({ text: u.content.trim(), messageId: u.id }));
  const handoffKey = `lumen-${createHash("sha256")
    .update(`${ownerKey}|${conversationId}|${norm(request)}`)
    .digest("hex")
    .slice(0, 40)}`;
  return { type: "quick_quote", handoffKey, request, context, sourceQuoteRef };
}

async function createConversation(owner: {
  ownerKey: string;
  ownerName: string | null;
}) {
  const { researchConversations } = await import("@/server/db/schema");
  const d = await db();
  const [row] = await d
    .insert(researchConversations)
    .values({ ownerKey: owner.ownerKey, ownerName: owner.ownerName })
    .returning();
  return row;
}

// ─────────────────────────────────────────────────────────────────────────────
// Server functions
// ─────────────────────────────────────────────────────────────────────────────

/** The caller's most recent research conversation, if any. */
export const getResearchState = createServerFn({ method: "GET" }).handler(
  async (): Promise<ResearchState> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("use Lumen");
    const { researchConversations } = await import("@/server/db/schema");
    const { desc, eq } = await import("drizzle-orm");
    const d = await db();
    const [latest] = await d
      .select()
      .from(researchConversations)
      .where(eq(researchConversations.ownerKey, owner.ownerKey))
      .orderBy(
        desc(researchConversations.updatedAt),
        desc(researchConversations.id),
      )
      .limit(1);
    return buildState(latest?.id ?? null, latest?.projectId ?? null);
  },
);

/**
 * A fresh general conversation: no project, no history.
 *
 * Also how project context is removed — continuing the same conversation
 * would keep the project's figures in the earlier answers the model reads.
 */
export const startResearchConversation = createServerFn({
  method: "POST",
}).handler(async (): Promise<ResearchState> => {
  const { requireResearchOwner } = await import("@/server/researchOwner");
  const owner = await requireResearchOwner("start a conversation");
  const row = await createConversation(owner);
  return buildState(row.id, null);
});

/**
 * Attach a project explicitly ("Add project context", or picking one when
 * Lumen asked which project). With `answerLastQuestion`, the question that
 * prompted "which one?" is then answered with the project attached.
 */
export const setResearchProject = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      conversationId: number | null;
      projectId: number;
      answerLastQuestion?: boolean;
    }) => input,
  )
  .handler(async ({ data }): Promise<ResearchState> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("add project context");
    const { researchConversations } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const project = (await attachableProjects()).find(
      (p) => p.id === data.projectId,
    );
    if (!project) {
      throw new Error(
        "That project couldn't be found, or it has no quote yet.",
      );
    }
    const conv =
      data.conversationId == null
        ? await createConversation(owner)
        : await ownedConversation(data.conversationId, owner.ownerKey);
    const d = await db();

    if (data.answerLastQuestion) {
      // Answering "which one?" must be one of the projects that question
      // offered — never a stale or guessed id — and the choice is recorded
      // as the user's own message, so the transcript shows who picked it.
      const { researchMessages } = await import("@/server/db/schema");
      const { desc } = await import("drizzle-orm");
      const [last] = await d
        .select()
        .from(researchMessages)
        .where(eq(researchMessages.conversationId, conv.id))
        .orderBy(desc(researchMessages.id))
        .limit(1);
      const offered = parseJsonArray<MentionProject>(last?.candidates);
      if (
        last?.role !== "assistant" ||
        !offered.some((c) => c.id === project.id)
      ) {
        throw new Error(
          "That choice is no longer open. Ask again and pick from the projects offered.",
        );
      }
      await insertMessage({
        conversationId: conv.id,
        role: "user",
        content: `Use ${project.name}${project.quoteNumber ? ` (${project.quoteNumber})` : ""}${project.customer ? ` for ${project.customer}` : ""}.`,
        projectId: project.id,
      });
    }

    await d
      .update(researchConversations)
      .set({ projectId: project.id, updatedAt: new Date() })
      .where(eq(researchConversations.id, conv.id));
    if (data.answerLastQuestion) {
      await answerConversation(
        conv.id,
        project,
        "Now answer my earlier question about the project I just chose.",
      );
    }
    return buildState(conv.id, project.id);
  });

/** Send one message; resolves explicit project mentions before answering. */
export const askResearch = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      conversationId: number | null;
      message: string;
      /**
       * The dashboard already decided this message is not a new-quote
       * request (or the supervisor chose "Continue chatting"), so answer it
       * as research instead of routing it to quote creation again.
       */
      skipQuoteRouting?: boolean;
    }) => input,
  )
  .handler(async ({ data }): Promise<ResearchState> => {
    const message = data.message.trim();
    if (!message) throw new Error("Type a question first.");
    if (message.length > 8000) throw new Error("That message is too long.");
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("use Lumen");
    const { researchConversations } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const { resolveProjectMention } = await import("@/lib/projectMention");
    const d = await db();

    let conv =
      data.conversationId == null
        ? await createConversation(owner)
        : await ownedConversation(data.conversationId, owner.ownerKey);
    if (!conv.title) {
      await d
        .update(researchConversations)
        .set({ title: message.slice(0, 80) })
        .where(eq(researchConversations.id, conv.id));
    }

    const projects = await attachableProjects();
    let project = projects.find((p) => p.id === conv.projectId) ?? null;

    await insertMessage({
      conversationId: conv.id,
      role: "user",
      content: message,
      projectId: project?.id ?? null,
    });

    // Quote CREATION is routed by application logic, before any model call
    // or project lookup. Questions, explanations and edits fall through to
    // ordinary research below.
    const { classifyQuoteIntent, QUICK_QUOTE_ACK, QUICK_QUOTE_OFFER } =
      await import("@/lib/quoteIntent");
    const intent = data.skipQuoteRouting
      ? ({ kind: "none", sourceQuoteRef: null } as const)
      : classifyQuoteIntent(message);
    if (intent.kind === "create") {
      await insertMessage({
        conversationId: conv.id,
        role: "assistant",
        content: QUICK_QUOTE_ACK,
        action: await buildHandoff(
          conv.id,
          owner.ownerKey,
          message,
          intent.sourceQuoteRef,
        ),
        projectId: project?.id ?? null,
      });
      return buildState(conv.id, project?.id ?? null);
    }
    if (intent.kind === "ambiguous") {
      await insertMessage({
        conversationId: conv.id,
        role: "assistant",
        content: QUICK_QUOTE_OFFER,
        action: {
          type: "quick_quote_offer",
          request: message,
          sourceQuoteRef: intent.sourceQuoteRef,
        },
        projectId: project?.id ?? null,
      });
      return buildState(conv.id, project?.id ?? null);
    }

    const mention = resolveProjectMention(message, projects);
    if (mention.kind === "ask") {
      await insertMessage({
        conversationId: conv.id,
        role: "assistant",
        content:
          mention.candidates.length === 1
            ? "Did you mean this project? Pick it to use it as context, or keep asking generally."
            : "Several projects could match. Which one did you mean?",
        candidates: mention.candidates,
        projectId: project?.id ?? null,
      });
      return buildState(conv.id, project?.id ?? null);
    }
    if (mention.kind === "one" && mention.project.id !== project?.id) {
      project = mention.project;
      await d
        .update(researchConversations)
        .set({ projectId: project.id })
        .where(eq(researchConversations.id, conv.id));
      conv = { ...conv, projectId: project.id };
    }

    await answerConversation(conv.id, project);
    return buildState(conv.id, project?.id ?? null);
  });

/**
 * The answer to "start a Quick Quote, or just answer?". Accepting records the
 * handoff (same as an explicit request); declining gets an ordinary research
 * reply. Only the LATEST message, and only an offer, can be answered.
 */
export const answerQuickQuoteOffer = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { conversationId: number; messageId: number; accept: boolean }) => {
      if (
        !Number.isInteger(input?.conversationId) ||
        !Number.isInteger(input?.messageId)
      ) {
        throw new Error("Invalid request.");
      }
      return { ...input, accept: input.accept === true };
    },
  )
  .handler(async ({ data }): Promise<ResearchState> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    const owner = await requireResearchOwner("use Lumen");
    const { researchMessages } = await import("@/server/db/schema");
    const { desc, eq } = await import("drizzle-orm");
    const conv = await ownedConversation(data.conversationId, owner.ownerKey);
    const d = await db();
    const [last] = await d
      .select()
      .from(researchMessages)
      .where(eq(researchMessages.conversationId, conv.id))
      .orderBy(desc(researchMessages.id))
      .limit(1);
    const offer = last?.id === data.messageId ? parseAction(last.action) : null;
    const projects = await attachableProjects();
    const project = projects.find((p) => p.id === conv.projectId) ?? null;
    if (!offer || offer.type !== "quick_quote_offer") {
      return buildState(conv.id, project?.id ?? null); // already answered
    }
    if (data.accept) {
      const { QUICK_QUOTE_ACK } = await import("@/lib/quoteIntent");
      await insertMessage({
        conversationId: conv.id,
        role: "assistant",
        content: QUICK_QUOTE_ACK,
        action: await buildHandoff(
          conv.id,
          owner.ownerKey,
          offer.request,
          offer.sourceQuoteRef,
        ),
        projectId: project?.id ?? null,
      });
    } else {
      await answerConversation(
        conv.id,
        project,
        "Please just answer my previous message here; do not start a quote.",
      );
    }
    return buildState(conv.id, project?.id ?? null);
  });

/** Projects that can be attached, for the "Add project context" picker. */
export const listResearchProjects = createServerFn({ method: "GET" }).handler(
  async (): Promise<MentionProject[]> => {
    const { requireResearchOwner } = await import("@/server/researchOwner");
    await requireResearchOwner("list projects");
    return attachableProjects();
  },
);
