/**
 * src/components/lumen/dashboard-chat.tsx
 *
 * Lumen on the Projects dashboard: open-ended research by default.
 *
 * Opens straight into a usable chat — no project required, even on a
 * workspace with no projects. Project context is optional and explicit:
 * "Add project context", or naming a project in a message, which the server
 * resolves and asks about when it is ambiguous (`@/lib/projectMention`).
 * Nothing is attached from dashboard filters or recently viewed projects.
 *
 * History is the research tables (`@/services/ai/lumenResearch`), separate
 * from the quote's and the form's Lumen conversations, so nothing here can
 * change those. Read-only: changes still go through the quote and the form.
 *
 * Visually it is the same chat as `LumenChatPanel` (bubbles, avatar,
 * Markdown, thinking state), with sources and project choices added.
 */

import {
  IconArrowUpRight,
  IconCheck,
  IconFolder,
  IconLock,
  IconPlus,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
import { CreateDraftDialog } from "@/components/lumen/create-draft-dialog";
import {
  classifyQuoteIntent,
  relevantEarlierStatements,
} from "@/lib/quoteIntent";
import { classifyQuoteIntentAi } from "@/services/ai/quoteIntentAi";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import type { MentionProject } from "@/lib/projectMention";
import { cn } from "@/lib/utils";
import {
  askResearch,
  getResearchState,
  listResearchProjects,
  type ResearchState,
  setResearchProject,
  startResearchConversation,
} from "@/services/ai/lumenResearch";
import { answerQuickQuoteOffer } from "@/services/ai/lumenResearch";
import { LumenChatPanel } from "@/components/lumen/chat-panel";
import type {
  ChatActionCard,
  ChatAdapter,
  ChatMessage,
} from "@/components/lumen/types";

const normText = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ");

export const RESEARCH_STATE_KEY = ["lumen-research"] as const;

const STARTERS = [
  "What should I consider when comparing LED retrofit options?",
  "Explain how utility incentives for lighting usually work",
  "Brainstorm ways to make a retrofit proposal more persuasive",
  "Compare LED troffer retrofit kits with full fixture replacement",
];

/**
 * Renders into `document.body`.
 *
 * The dashboard's root carries the `page-enter` animation, and an element
 * with a transform (even `translateY(0)` held by `animation-fill-mode: both`)
 * becomes the containing block for `position: fixed` descendants — so a
 * "fixed" button inside it scrolls with the page instead of staying in the
 * corner. A portal takes the button and the panel out from under it. Renders
 * nothing on the server and on the first client render, so hydration matches.
 */
export function BodyPortal({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? createPortal(children, document.body) : null;
}

function errorText(err: unknown): string {
  return err instanceof Error && err.message
    ? err.message
    : "Something went wrong. Please try again.";
}

/**
 * Dashboard research on the shared Lumen chat UI (`LumenChatPanel`).
 *
 * This file is the thin drawer wrapper plus the research controller: the
 * research tables own the history (the panel never saves these messages
 * through `lumenChatService`), project context and candidates, web
 * sources, and quote-creation intent → the confirmation modal → a populated
 * New Project form draft.
 */
export function DashboardLumenChat({
  databaseEnabled,
  onClose,
}: {
  databaseEnabled: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: state, isLoading } = useQuery({
    queryKey: RESEARCH_STATE_KEY,
    queryFn: () => getResearchState(),
    enabled: databaseEnabled,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const setState = (next: ResearchState) =>
    qc.setQueryData(RESEARCH_STATE_KEY, next);

  const ask = useMutation({
    mutationFn: (message: string) =>
      askResearch({
        // Quote creation is decided here (and confirmed in the modal), so
        // the research server never re-routes this message.
        data: {
          conversationId: state?.conversationId ?? null,
          message,
          skipQuoteRouting: true,
        },
      }),
    onMutate: (message) => {
      setPending(message);
      setError(null);
    },
    onSuccess: (next) => setState(next),
    onError: (err, message) => {
      setError(errorText(err));
      setInput(message);
      void qc.invalidateQueries({ queryKey: RESEARCH_STATE_KEY });
    },
    onSettled: () => setPending(null),
  });

  const fresh = useMutation({
    mutationFn: () => startResearchConversation(),
    onMutate: () => setError(null),
    onSuccess: (next) => setState(next),
    onError: (err) => setError(errorText(err)),
  });

  const attach = useMutation({
    mutationFn: (v: { projectId: number; answerLastQuestion: boolean }) =>
      setResearchProject({
        data: { conversationId: state?.conversationId ?? null, ...v },
      }),
    onMutate: () => setError(null),
    onSuccess: (next) => setState(next),
    onError: (err) => setError(errorText(err)),
  });

  const offer = useMutation({
    mutationFn: (v: { messageId: number; accept: boolean }) =>
      answerQuickQuoteOffer({
        data: { conversationId: state?.conversationId ?? 0, ...v },
      }),
    onMutate: () => setError(null),
    onSuccess: (next) => setState(next),
    onError: (err) => setError(errorText(err)),
  });

  // ── New draft quote from chat ─────────────────────────────────────────────
  const [draftFor, setDraftFor] = useState<{
    text: string;
    earlier: string[];
  } | null>(null);
  /** Requests answered "Continue chatting": never reopened for that text. */
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const earlierFor = (text: string) =>
    relevantEarlierStatements(
      (state?.messages ?? [])
        .filter(
          (m) => m.role === "user" && normText(m.content) !== normText(text),
        )
        .map((m) => m.content),
    );
  const openDraft = (text: string) =>
    setDraftFor({ text, earlier: earlierFor(text) });
  const classify = useMutation({
    mutationFn: (message: string) =>
      classifyQuoteIntentAi({ data: { message } }),
    onMutate: (message) => {
      setPending(message);
      setError(null);
    },
    onSuccess: (r, message) => {
      setPending(null);
      if (r.intent === "create_quote") openDraft(message);
      else ask.mutate(message);
    },
    onError: (_e, message) => {
      setPending(null);
      ask.mutate(message);
    },
  });

  const busy =
    ask.isPending ||
    fresh.isPending ||
    attach.isPending ||
    offer.isPending ||
    classify.isPending;
  const messages = state?.messages ?? [];
  const aiUnavailable = state != null && !state.aiConfigured;

  // Escape closes the panel, like any other side panel.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // A quiet suggestion while typing: deterministic rules only, no AI call.
  const deferredInput = useDeferredValue(input);
  const typedIntent = useMemo(() => {
    const t = deferredInput.trim();
    if (t.length < 12 || dismissed.has(normText(t))) return "none";
    return classifyQuoteIntent(t).kind;
  }, [deferredInput, dismissed]);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy || aiUnavailable) return;
    setInput("");
    if (dismissed.has(normText(t))) {
      ask.mutate(t);
      return;
    }
    const intent = classifyQuoteIntent(t).kind;
    if (intent === "create") openDraft(t);
    else if (intent === "ambiguous") classify.mutate(t);
    else ask.mutate(t);
  };

  // The last assistant message is the only one whose choices still apply.
  const lastId = messages[messages.length - 1]?.id;

  /** Research messages → the shared panel's structured messages. */
  const chatMessages: ChatMessage[] = messages.map((m) => {
    const actions: ChatActionCard[] = m.candidates.map((c) => ({
      id: `candidate-${c.id}`,
      kind: "choice",
      label: c.name,
      description: [c.customer, c.quoteNumber].filter(Boolean).join(" · "),
      disabled: busy || m.id !== lastId,
      run: () => attach.mutate({ projectId: c.id, answerLastQuestion: true }),
    }));
    const a = m.action;
    // Older conversations recorded Quick Quote handoffs; they now open the
    // same confirmation → populated New Project form as any new request.
    if (a?.type === "quick_quote")
      actions.push({
        id: `draft-${m.id}`,
        kind: "button",
        variant: "outline",
        label: "Create draft quote",
        testId: "legacy-handoff",
        disabled: busy,
        run: () => openDraft(a.request),
      });
    if (a?.type === "quick_quote_offer" && m.id === lastId) {
      actions.push(
        {
          id: `offer-yes-${m.id}`,
          kind: "button",
          variant: "primary",
          label: "Create draft quote",
          testId: "quick-quote-offer",
          disabled: busy,
          run: () => openDraft(a.request),
        },
        {
          id: `offer-no-${m.id}`,
          kind: "button",
          variant: "outline",
          label: "Just answer",
          disabled: busy,
          run: () => offer.mutate({ messageId: m.id, accept: false }),
        },
      );
    }
    return {
      id: m.id,
      role: m.role,
      content: m.content,
      sources: m.sources,
      actions: actions.length ? actions : undefined,
    };
  });

  const adapter: ChatAdapter = {
    surface: "research",
    subtitle: "Research & questions",
    starters: STARTERS,
    insights: [],
    showInsights: false,
    canEdit: true,
    emptyHint:
      "Ask anything — lighting, incentives, estimating, comparisons. Name a project or its quote number to bring it in.",
    conversation: {
      messages: chatMessages,
      loading: databaseEnabled && isLoading,
      sending: ask.isPending || attach.isPending || classify.isPending,
      pending,
      error,
      input,
      setInput,
      send,
      unavailableReason: !databaseEnabled
        ? "The database isn't set up for this app, so conversations can't be saved yet."
        : aiUnavailable
          ? "Lumen AI isn't configured for this app yet, so it can't answer right now."
          : null,
    },
  };

  return (
    <aside
      aria-label="Ask Lumen AI"
      className={cn(
        "fixed z-40 flex flex-col bg-card shadow-2xl print:hidden",
        // Phones: a drawer that clears the 48px header.
        "inset-x-0 bottom-0 top-12 border-t",
        // Wider screens: a right-side panel; the dashboard stays visible.
        "md:inset-x-auto md:right-0 md:w-[400px] md:border-t-0 md:border-l xl:w-[440px]",
      )}
    >
      <LumenChatPanel
        adapter={adapter}
        title=""
        onClose={onClose}
        className="border-0 shadow-none min-h-0"
        headerActions={
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs"
            disabled={busy || !databaseEnabled || messages.length === 0}
            onClick={() => fresh.mutate()}
            title="Start a fresh general conversation"
          >
            <IconPlus className="size-3.5" />
            New conversation
          </Button>
        }
        banner={
          databaseEnabled ? (
            <div className="shrink-0 border-b px-3 py-2 bg-muted/30">
              {state?.project ? (
                <div
                  className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1.5"
                  data-testid="project-context"
                >
                  <IconFolder className="size-4 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground leading-none">
                      Project context
                    </p>
                    <p className="truncate text-sm font-semibold mt-0.5">
                      {state.project.name}
                      {state.project.quoteNumber && (
                        <span className="font-normal text-muted-foreground">
                          {" "}
                          · {state.project.quoteNumber}
                        </span>
                      )}
                    </p>
                  </div>
                  <Link
                    to="/quote/$projectId"
                    params={{ projectId: String(state.project.id) }}
                    className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline shrink-0"
                  >
                    Quote
                    <IconArrowUpRight className="size-3.5" />
                  </Link>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fresh.mutate()}
                    aria-label="Remove project context and start a fresh conversation"
                    title="Remove project context and start a fresh general conversation"
                    className="shrink-0 size-6 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted disabled:opacity-40"
                  >
                    <IconX className="size-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-muted-foreground">
                    General conversation — no project attached
                  </p>
                  <AddProjectContext
                    disabled={busy}
                    onPick={(projectId) =>
                      attach.mutate({ projectId, answerLastQuestion: false })
                    }
                  />
                </div>
              )}
            </div>
          ) : null
        }
        footerNote={
          <div className="border-t px-3 py-2 flex items-start gap-2 bg-muted/40 shrink-0">
            <IconLock className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" />
            <p className="text-[11px] text-muted-foreground leading-snug">
              Research only. New quotes open as a New Project form draft;
              changes to a project are made on its quote page or form.
            </p>
          </div>
        }
        composerAccessory={
          typedIntent !== "none" && !busy ? (
            <div className="border-t px-3 py-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const t = input.trim();
                  setInput("");
                  openDraft(t);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2.5 py-1 text-xs text-primary hover:bg-primary/10 transition-colors"
                data-testid="draft-suggestion"
              >
                <IconPlus className="size-3" />
                Create a draft quote from this
              </button>
            </div>
          ) : null
        }
      />

      {draftFor && (
        <CreateDraftDialog
          request={draftFor.text}
          earlier={draftFor.earlier}
          onCancel={(text) => {
            setDismissed((d) =>
              new Set(d).add(normText(text)).add(normText(draftFor.text)),
            );
            setDraftFor(null);
            setInput(text);
          }}
          onCreated={(r) => {
            setDraftFor(null);
            onClose();
            // The populated New Project form — never a project or quote yet.
            if (r.destination.kind === "form_draft")
              void navigate({
                to: "/new-quote",
                search: { draft: r.destination.draftId, lumen: "1" },
              });
            else
              void navigate({
                to: "/quote/$projectId",
                params: { projectId: String(r.destination.projectId) },
              });
          }}
        />
      )}
    </aside>
  );
}

/** The secondary, explicit way to bring a project in. */
function AddProjectContext({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (projectId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { data: projects, isLoading } = useQuery({
    queryKey: ["lumen-research-projects"],
    queryFn: () => listResearchProjects(),
    enabled: open,
    staleTime: 30_000,
  });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: MentionProject[] = projects ?? [];
    if (!q) return list;
    return list.filter((p) =>
      [p.name, p.customer, p.quoteNumber]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [projects, query]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
      >
        <IconPlus className="size-3.5" />
        Add project context
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center gap-2 border-b px-2.5">
          <IconSearch className="size-4 shrink-0 text-muted-foreground" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search projects, customers, quotes…"
            aria-label="Search projects"
            className="h-9 border-0 px-0 shadow-none focus-visible:ring-0"
          />
        </div>
        <div className="max-h-72 overflow-y-auto p-1" role="listbox">
          {isLoading ? (
            <div className="space-y-1 p-1">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {(projects ?? []).length === 0
                ? "No projects with a quote yet."
                : `No projects match “${query}”.`}
            </p>
          ) : (
            filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => {
                  onPick(p.id);
                  setOpen(false);
                  setQuery("");
                }}
                className="flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-muted"
              >
                <IconCheck className="mt-0.5 size-3.5 shrink-0 invisible" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{p.name}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {[p.customer, p.quoteNumber].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
