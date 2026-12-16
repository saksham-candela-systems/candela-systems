/**
 * src/components/lumen/chat-panel.tsx
 *
 * Lumen's chat, for either surface.
 *
 * Lifted out of `quote.$projectId.tsx` and parameterised by an adapter. The
 * quote passes the proposal adapter and behaves exactly as it did; the
 * project form passes a sheet adapter and gets the same panel, in the same
 * place, doing the underwriting half of the job.
 *
 * Everything that differs between the surfaces is in the adapter. Nothing in
 * here knows what a quote is.
 *
 * This is the ONE Lumen chat UI: the form, the quote, the standalone Lumen
 * page and dashboard research all render it. It has two controllers:
 *   - `useStoredConversation` — the panel owns the conversation (history in
 *     `lumenChatService`, `ask`, `stage`, `intercept`);
 *   - an adapter-supplied `conversation` — owned elsewhere (dashboard
 *     research persists its own messages), only rendered here and never
 *     saved again through `lumenChatService`.
 * Both feed `ChatFrame`, which draws header, insights, transcript (Markdown,
 * sources, action cards), review area and composer.
 */

import {
  IconExternalLink,
  IconFolder,
  IconBolt,
  IconLoader2,
  IconLock,
  IconSend,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ChatMarkdown } from "@/components/chat/ChatMarkdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { displayAssistantText, stripJsonCodeFence } from "@/lib/chatText";
import { describePendingOp } from "@/lib/pendingOps";
import { capabilityIds } from "@/services/ai/capabilities";
import {
  clearChatHistory,
  loadChatHistory,
  saveChatMessages,
} from "@/services/db/lumenChatService";
import { pasteTablePreservingStructure } from "@/components/lumen/table-paste";
import { cn } from "@/lib/utils";
import { InsightsPanel } from "./insights-panel";
import type {
  ChatAdapter,
  ChatConversation,
  ChatMessage,
  StoredConversationAdapter,
} from "./types";

/**
 * Safety net for a message bubble.
 *
 * A saved assistant message should always be prose — the server classifies
 * and consumes any JSON before it is stored. This only catches rows written
 * before that was true, and turns a raw op into one readable line rather
 * than showing `{"type":"remove_line",…}` to somebody.
 *
 * The id list comes from the REGISTRY. It used to be seven strings copied by
 * hand, and by the time this moved it was missing four real ops — exactly
 * the drift the registry exists to stop.
 */
function describeAssistantContent(content: string): string {
  /**
   * Fence first. A reply wrapped in ```json … ``` is still an envelope, but
   * it does not start with `{` — so every check below used to skip it and
   * the bubble rendered the raw object as a highlighted JSON code block.
   */
  const trimmed = stripJsonCodeFence(content).trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return content;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (
        typeof parsed.type === "string" &&
        capabilityIds().includes(parsed.type)
      ) {
        return describePendingOp(
          parsed as Parameters<typeof describePendingOp>[0],
        );
      }
      if (typeof parsed.summary === "string") return parsed.summary;
      if (typeof parsed.text === "string") return parsed.text;
    }
  } catch {
    /**
     * Unparseable, but it still opened like an envelope — so it is a reply
     * that ran out of tokens mid-JSON, not prose. Returning `content` here
     * is what printed `{"type":"answer","text":"There a…` into the bubble.
     * Transcripts saved before that was fixed still contain these, so the
     * rescue has to happen at render time too.
     */
    const salvaged = displayAssistantText(trimmed);
    if (salvaged) return salvaged;
  }
  return content;
}

type PanelChrome = {
  /** The project's name, shown under "Lumen". */
  title: string;
  /** Omitted on a full page, where there is nothing to close. */
  onClose?: () => void;
  /**
   * An approval area, pinned between the transcript and the composer.
   * Opaque on purpose, so this shared panel never learns what a quote is.
   */
  review?: ReactNode;
  /** A strip under the header (e.g. research's project context). */
  banner?: ReactNode;
  /** Extra header buttons (e.g. "New conversation"). */
  headerActions?: ReactNode;
  /** Shown just above the composer (e.g. a suggestion chip). */
  composerAccessory?: ReactNode;
  /** A one-line note above the composer. */
  footerNote?: ReactNode;
  className?: string;
};

export function LumenChatPanel({
  adapter,
  ...chrome
}: PanelChrome & { adapter: ChatAdapter }) {
  if (adapter.conversation)
    return (
      <ChatFrame
        adapter={adapter}
        conversation={adapter.conversation}
        {...chrome}
      />
    );
  return <StoredChat adapter={adapter} {...chrome} />;
}

function StoredChat({
  adapter,
  ...chrome
}: PanelChrome & { adapter: ChatAdapter & StoredConversationAdapter }) {
  const { conversation, clear, clearing } = useStoredConversation(adapter);
  return (
    <ChatFrame
      adapter={adapter}
      conversation={conversation}
      onClear={clear}
      clearing={clearing}
      {...chrome}
    />
  );
}

/**
 * The panel-owned conversation: history from `lumenChatService`, the
 * adapter's deterministic `intercept`, then `ask`/`stage`, then persistence.
 */
export function useStoredConversation(
  adapter: StoredConversationAdapter & { reviewHint?: string },
): {
  conversation: ChatConversation;
  clear: () => Promise<void>;
  clearing: boolean;
} {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [clearing, setClearing] = useState(false);

  /**
   * The live adapter, read inside callbacks. The sheet adapter is rebuilt on
   * every keystroke in the form, so a ref is read at the moment of sending.
   */
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  const historyKeyId = JSON.stringify(adapter.historyKey);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the serialized conversation key
  useEffect(() => {
    setLoadingHistory(true);
    loadChatHistory({ data: adapterRef.current.historyKey })
      .then((rows) => {
        setMessages(
          rows.map((r) => ({ id: r.id, role: r.role, content: r.content })),
        );
      })
      .catch(() => {
        /* ignore — start fresh */
      })
      .finally(() => setLoadingHistory(false));
  }, [historyKeyId]);

  const send = useCallback(
    async (text: string) => {
      const current = adapterRef.current;
      if (!text.trim() || sending) return;
      const userMsg: ChatMessage = { role: "user", content: text.trim() };
      const next = [...messages, userMsg];
      setMessages(next);
      setInput("");
      setSending(true);
      try {
        // Anchor the conversation before answering (a brand-new form saves
        // its draft first, so the exchange survives a refresh).
        let key = current.historyKey;
        if (current.ensureConversation) {
          try {
            key = await current.ensureConversation();
          } catch {
            // Couldn't anchor it — answer anyway, and lose only the history.
          }
        }

        let assistantContent: string;
        // A deterministic completion answer. Errors propagate on purpose:
        // a failed write is reported, never turned into an ordinary answer.
        let intercepted: string | null = null;
        if (current.intercept) {
          try {
            intercepted = await current.intercept(text.trim());
          } catch (err) {
            const msg =
              err instanceof Error && err.message
                ? err.message
                : "That change couldn't be saved.";
            setMessages((m) => [
              ...m,
              {
                role: "assistant",
                content: `I couldn't save that: ${msg} Nothing was changed — please try again.`,
                error: true,
              },
            ]);
            return;
          }
        }
        if (intercepted) {
          assistantContent = intercepted;
        } else {
          const response = await current.ask(
            next.map(({ role, content }) => ({ role, content })),
          );
          if (response.type === "proposal") {
            await current.stage({
              instruction: text.trim(),
              summary: response.summary,
              ops: response.ops,
              sheetOps: response.sheetOps,
            });
            const n = response.ops.length;
            const hint =
              current.reviewHint ??
              `Review ${n !== 1 ? "them" : "it"} in the banner above.`;
            assistantContent = `${response.summary}\n\n✦ **${n} change${
              n !== 1 ? "s" : ""
            } staged** — ${hint.charAt(0).toLowerCase()}${hint.slice(1)}`;
          } else {
            assistantContent = response.text;
          }
        }

        const assistantMsg: ChatMessage = {
          role: "assistant",
          content: assistantContent,
        };
        setMessages((m) => [...m, assistantMsg]);
        await saveChatMessages({
          data: { key, messages: [userMsg, assistantMsg] },
        }).catch(() => {
          /* the answer is on screen; losing the transcript is not worth an error */
        });
      } catch {
        setMessages((m) => [
          ...m,
          {
            role: "assistant",
            content: "Something went wrong. Please try again.",
            error: true,
          },
        ]);
      } finally {
        setSending(false);
      }
    },
    [messages, sending],
  );

  const clear = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearChatHistory({ data: adapterRef.current.historyKey });
      setMessages([]);
    } finally {
      setClearing(false);
    }
  }, [clearing]);

  return {
    conversation: {
      messages,
      loading: loadingHistory,
      sending,
      input,
      setInput,
      send: (t) => void send(t),
    },
    clear,
    clearing,
  };
}

const SURFACE_TEXT = {
  sheet: {
    emptyTitle: "Ask Lumen about the costing",
    emptyHint:
      "Pricing, quantities, labour, wattage, missing lines — try a starter:",
    placeholder: "Ask about the costing…",
    healthy: "Costing looks complete — nothing missing.",
  },
  proposal: {
    emptyTitle: "Ask Lumen anything about this quote",
    emptyHint: "What-if scenarios, cost drivers, incentives — try a starter:",
    placeholder: "Ask about this quote…",
    healthy: "Quote looks healthy — no issues found.",
  },
  research: {
    emptyTitle: "What would you like to explore?",
    emptyHint: "Ask anything — lighting, incentives, estimating, comparisons.",
    placeholder: "Ask Lumen anything…",
    healthy: "",
  },
} as const;

function Avatar() {
  return (
    <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground mt-0.5">
      <IconBolt className="size-3" />
    </div>
  );
}

/** One message: bubble, then its structured action cards and sources. */
function MessageRow({ msg }: { msg: ChatMessage }) {
  const isUser = msg.role === "user";
  return (
    <div className={cn("flex gap-2", isUser ? "flex-row-reverse" : "flex-row")}>
      {!isUser && <Avatar />}
      <div className="max-w-[85%] space-y-2">
        <div
          data-role={msg.role}
          className={cn(
            "rounded-xl px-3 py-2 text-sm leading-relaxed",
            isUser
              ? "bg-primary text-primary-foreground rounded-tr-sm"
              : msg.error
                ? "border border-destructive/30 bg-destructive/5 text-destructive rounded-tl-sm"
                : "bg-muted text-foreground rounded-tl-sm",
          )}
        >
          {isUser ? (
            <span className="whitespace-pre-wrap">{msg.content}</span>
          ) : (
            <ChatMarkdown content={describeAssistantContent(msg.content)} />
          )}
        </div>
        {msg.actions && msg.actions.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {msg.actions.map((a) =>
              a.kind === "choice" ? (
                <button
                  key={a.id}
                  type="button"
                  disabled={a.disabled}
                  data-testid={a.testId}
                  onClick={a.run}
                  className="flex w-full items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left hover:bg-muted transition-colors disabled:opacity-50"
                >
                  <IconFolder className="size-3.5 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium">
                      {a.label}
                    </span>
                    {a.description && (
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {a.description}
                      </span>
                    )}
                  </span>
                </button>
              ) : (
                <Button
                  key={a.id}
                  size="sm"
                  variant={a.variant === "primary" ? "default" : "outline"}
                  className="h-7 text-xs"
                  disabled={a.disabled}
                  data-testid={a.testId}
                  onClick={a.run}
                >
                  {a.label}
                </Button>
              ),
            )}
          </div>
        )}
        {msg.sources && msg.sources.length > 0 && (
          <div className="space-y-0.5" data-testid="sources">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Sources
            </p>
            {msg.sources.map((src) => (
              <a
                key={src.url}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-xs text-primary hover:underline"
              >
                <IconExternalLink className="size-3 shrink-0" />
                <span className="truncate">{src.title}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The shared Lumen chat UI. Presentational: the conversation is passed in. */
export function ChatFrame({
  adapter,
  conversation,
  title,
  onClose,
  onClear,
  clearing = false,
  review,
  banner,
  headerActions,
  composerAccessory,
  footerNote,
  className,
}: PanelChrome & {
  adapter: ChatAdapter;
  conversation: ChatConversation;
  onClear?: () => void;
  clearing?: boolean;
}) {
  const { messages, loading, sending, pending, error, input, setInput, send } =
    conversation;
  const text = SURFACE_TEXT[adapter.surface];
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const blocked = !!conversation.unavailableReason;

  // Scroll within the panel only — never scrollIntoView, which hijacks the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the transcript grows
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages.length, pending, sending]);

  const submit = (t: string) => {
    if (!t.trim() || sending || blocked) return;
    send(t);
  };
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit(input);
    }
  };

  return (
    <div
      className={cn(
        "border bg-card shadow-sm flex flex-col print:hidden h-full min-h-[400px]",
        className,
      )}
      data-testid="lumen-chat"
    >
      {/* Header — single row, no wrapping */}
      <div className="flex items-center gap-2 px-4 py-3 border-b shrink-0 min-w-0">
        <div className="relative shrink-0">
          <div className="flex size-8 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <IconBolt className="size-4" />
          </div>
          <div className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-emerald-500 ring-1 ring-card" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-bold leading-none truncate">Lumen</p>
          <p className="text-[11px] text-muted-foreground leading-none mt-0.5 truncate">
            {adapter.subtitle}
            {title ? ` · ${title}` : ""}
          </p>
        </div>
        {adapter.badge && (
          <span
            className={cn(
              "shrink-0 inline-flex h-5 items-center rounded-full border bg-muted/40 px-2 text-[10px] font-medium text-muted-foreground whitespace-nowrap",
              adapter.badgeKind === "status" ? "tracking-wide" : "font-mono",
            )}
          >
            {adapter.badge}
          </span>
        )}
        {headerActions}
        {onClear && messages.length > 0 && (
          <UITooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={onClear}
                  disabled={clearing}
                  aria-label="Clear chat history"
                  className="shrink-0 size-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-40"
                />
              }
            >
              {clearing ? (
                <IconLoader2 className="size-3.5 animate-spin" />
              ) : (
                <IconTrash className="size-3.5" />
              )}
            </TooltipTrigger>
            <TooltipContent>Clear chat history</TooltipContent>
          </UITooltip>
        )}
        {onClose && (
          <UITooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close chat"
                  className="shrink-0 size-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted transition-colors"
                />
              }
            >
              <IconX className="size-4" />
            </TooltipTrigger>
            <TooltipContent>Close</TooltipContent>
          </UITooltip>
        )}
      </div>

      {banner}

      {adapter.showInsights !== false && (
        <InsightsPanel
          insights={adapter.insights}
          healthyMessage={text.healthy}
        />
      )}

      {/* Messages — scrolls inside the panel only. `min-h-0` lets the
          transcript, and only the transcript, be squeezed. */}
      <div
        ref={scrollContainerRef}
        className="min-h-0 flex-1 overflow-y-auto p-4 space-y-3"
      >
        {loading && (
          <div className="flex flex-col gap-3 pt-4">
            <div className="flex justify-end">
              <div className="h-8 w-48 rounded-xl bg-muted animate-pulse" />
            </div>
            <div className="flex gap-2">
              <div className="size-6 rounded-full bg-muted animate-pulse shrink-0 mt-0.5" />
              <div className="h-16 w-56 rounded-xl bg-muted animate-pulse" />
            </div>
          </div>
        )}

        {!loading && messages.length === 0 && !pending && (
          <div className="flex flex-col items-center gap-4 py-6 text-center">
            <div className="flex size-10 items-center justify-center rounded-2xl bg-primary/10">
              <IconBolt className="size-5 text-primary" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {adapter.emptyTitle ?? text.emptyTitle}
              </p>
              <p className="text-xs text-muted-foreground">
                {adapter.emptyHint ?? text.emptyHint}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 justify-center">
              {adapter.starters.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => submit(q)}
                  disabled={sending || blocked}
                  className="rounded-full border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors disabled:opacity-40 text-left"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <MessageRow key={msg.id ?? `i${i}`} msg={msg} />
        ))}

        {pending && (
          <div className="flex flex-row-reverse gap-2">
            <div className="max-w-[85%] rounded-xl rounded-tr-sm bg-primary px-3 py-2 text-sm text-primary-foreground whitespace-pre-wrap">
              {pending}
            </div>
          </div>
        )}
        {sending && (
          <div className="flex gap-2">
            <Avatar />
            <div className="bg-muted rounded-xl rounded-tl-sm px-3 py-2 flex items-center gap-1.5">
              <IconLoader2 className="size-3 animate-spin text-muted-foreground" />
              <span className="text-xs text-muted-foreground">Thinking…</span>
            </div>
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}
      </div>

      {/* The approval area, outside the scroll so it holds its place. */}
      {review}

      {blocked && (
        <p className="border-t px-3 py-2 text-[11px] text-muted-foreground bg-muted/40">
          {conversation.unavailableReason}
        </p>
      )}
      {!adapter.canEdit && (
        <div className="border-t px-3 py-2 flex items-start gap-2 bg-muted/40 shrink-0">
          <IconLock className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" />
          <p className="text-[11px] text-muted-foreground leading-snug">
            {adapter.cannotEditReason ??
              "You can ask questions and look up past pricing, but you don't have permission to change this."}
          </p>
        </div>
      )}
      {footerNote}
      {composerAccessory}

      {/* Composer — pinned to the bottom */}
      <div className="border-t p-3 flex gap-2 items-end shrink-0">
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={(e) => pasteTablePreservingStructure(e, setInput)}
          onKeyDown={handleKeyDown}
          placeholder={adapter.placeholder ?? text.placeholder}
          aria-label="Message Lumen"
          rows={2}
          className="flex-1 resize-none text-sm rounded-none max-h-40 overflow-y-auto"
          disabled={sending || blocked}
        />
        <Button
          size="icon"
          aria-label="Send"
          onClick={() => submit(input)}
          disabled={!input.trim() || sending || blocked}
          className="shrink-0 rounded-none"
        >
          {sending ? (
            <IconLoader2 className="size-4 animate-spin" />
          ) : (
            <IconSend className="size-4" />
          )}
        </Button>
      </div>
    </div>
  );
}
