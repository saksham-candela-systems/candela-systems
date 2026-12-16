/**
 * src/components/lumen/types.ts
 *
 * What the chat panel needs to know, and nothing about where it lives.
 *
 * The customer asked for a chat on the New Project form as well as the quote:
 * the form's for "the underwriting side — you might have forgotten the line
 * item, this is all the pricing and the internal stuff", the quote's for "the
 * proposal presentation side". Two chats would have meant two of everything —
 * two histories, two banners, two sets of drift. So the panel is one
 * component parameterised by a SURFACE and an ADAPTER: the surface decides
 * what it is for and which capabilities exist, the adapter decides what
 * "stage", "apply" and "discard" actually do.
 *
 * The quote's adapter stages to `quote_pending_changes` and applies through
 * `applyAllProposals`, exactly as before. The form's keeps the proposal in
 * component state and applies it with `applySheetOps` into the form — so it
 * works on a project nobody has saved, and still goes through the
 * revision-guarded save from P2.
 */

import type { PendingOp } from "@/lib/pendingOps";
import type { SheetOp } from "@/lib/sheetModel";

export type ChatSurface = "sheet" | "proposal";

/** A web source behind an answer — structured, never parsed from prose. */
export type ChatSource = { title: string; url: string };

/**
 * An action offered with a message: a project to pick, an offer to accept.
 * "button" renders as a small button; "choice" as a selectable card with a
 * description underneath.
 */
export type ChatActionCard = {
  id: string;
  label: string;
  description?: string;
  kind: "button" | "choice";
  variant?: "primary" | "outline";
  disabled?: boolean;
  testId?: string;
  run: () => void;
};

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  /** Stable identity when the store has one (rendering only). */
  id?: string | number;
  sources?: ChatSource[];
  actions?: ChatActionCard[];
  /** Set on an assistant bubble that reports a failure. */
  error?: boolean;
};

/**
 * A conversation whose history and sending are owned elsewhere — e.g.
 * dashboard research, which persists its own messages server-side. The
 * panel only renders it; it never loads or saves these messages itself.
 */
export type ChatConversation = {
  messages: ChatMessage[];
  loading: boolean;
  sending: boolean;
  /** The user's message while its reply is on the way. */
  pending?: string | null;
  error?: string | null;
  input: string;
  setInput: (v: string) => void;
  send: (text: string) => void;
  /** When set, the composer is disabled and this explains why. */
  unavailableReason?: string | null;
};

/** What the model proposed, in whichever form this surface applies. */
export type StagedProposal = {
  /** The estimator's own words, so the banner can quote the request. */
  instruction: string;
  summary: string;
  ops: PendingOp[];
  /** Present on the sheet surface: the same proposal as sheet operations. */
  sheetOps?: SheetOp[];
};

/**
 * One insight — a thing worth saying about this quote or this sheet before
 * anybody asks.
 *
 * Deliberately the same shape for both surfaces, so the panel renders one
 * list. What differs is what fills it: the quote's are the existing
 * `quoteAnalyzer` findings, the form's are pricing gaps (a line with no
 * wattage, a turnkey job with no material, a labour rate of zero).
 */
export type ChatInsight = {
  id: string;
  /** Drives the icon and tint. */
  tone: "warning" | "opportunity" | "info" | "problem";
  /** One line. `**bold**` for numbers. */
  headline: string;
  detail: string;
  /** Present when the insight can be acted on directly. */
  action?: { label: string; run: () => Promise<void> } | null;
  /**
   * Waving the finding away for good.
   *
   * Separate from `action` because the two are not alternatives: an outlier
   * warning offers both "set it to $150" and "no, $10 is right". A warning
   * with no way to say the second is one that nags, and a nagging warning
   * is one people stop reading.
   */
  dismiss?: { label: string; run: () => void } | null;
  /** A project the finding's evidence came from, so the claim can be checked. */
  evidence?: { label: string; projectId: number } | null;
};

/**
 * Everything the panel does that depends on where it is.
 *
 * `loadContext` is called on every send: the sheet's context is the live form
 * state, which changes between messages, so it cannot be captured once.
 */
/**
 * Everything the panel does that depends on where it is.
 *
 * Either the panel owns the conversation (history via `lumenChatService`,
 * `ask`, `stage`) — the form, the quote and the standalone page — or it is
 * handed a `conversation` it only renders (dashboard research).
 */
export type ChatAdapter = ChatAdapterCommon &
  (StoredConversationAdapter | { conversation: ChatConversation });

type ChatAdapterCommon = {
  /** What this chat is for — drives default wording only. */
  surface: ChatSurface | "research";
  /** Empty-state title/hint and composer placeholder, when not the surface default. */
  emptyTitle?: string;
  emptyHint?: string;
  placeholder?: string;
  /** False hides the insights strip (research, the standalone page). */
  showInsights?: boolean;
  /** Shown in the header under "Lumen". */
  subtitle: string;
  /** Small pill in the header — a quote number, or the project's state. */
  badge?: string | null;
  /**
   * How the badge reads: an identifier (quote number — monospace) or a
   * state word (Draft, Editing — plain). Same pill either way. Default "id".
   */
  badgeKind?: "id" | "status";
  /** Prompts to offer on an empty conversation. */
  starters: string[];
  /** The insight list for this surface. */
  insights: ChatInsight[];
  /** False when the viewer may ask but not change anything. */
  canEdit: boolean;
  /** Why not, shown in the composer. */
  cannotEditReason?: string | null;
  /**
   * Where to go and look once something has been staged, in one sentence.
   * The surfaces review proposals in different places, so it is the
   * adapter's sentence, not the panel's.
   */
  reviewHint?: string;
};

export type StoredConversationAdapter = {
  conversation?: undefined;
  surface: ChatSurface;
  /** Identifies the conversation for history. */
  historyKey: {
    surface: ChatSurface;
    quoteId?: number | null;
    projectId?: number | null;
    draftId?: number | null;
  };
  /**
   * Called before the first message is sent, so a brand-new form can save a
   * draft and gain something to key its history to. Returns the (possibly
   * updated) history key.
   */
  ensureConversation?: () => Promise<StoredConversationAdapter["historyKey"]>;
  /**
   * Optional: a narrow, deterministic handler tried before `ask`. Drafts use
   * it to apply a clear answer to one of Lumen's own "Needs details"
   * questions. Returns the reply, or null to fall through to the normal
   * conversation (and its proposal/staging review). If it THROWS, the error
   * is shown and nothing falls through — a failed write must not turn into
   * an ordinary chat answer.
   */
  intercept?: (text: string) => Promise<string | null>;
  /** Asks the model. Throws to show the generic failure bubble. */
  ask: (messages: ChatMessage[]) => Promise<
    | { type: "answer"; text: string }
    | {
        type: "proposal";
        summary: string;
        ops: PendingOp[];
        sheetOps?: SheetOp[];
      }
  >;
  /** Records a proposal so it can be reviewed. */
  stage: (proposal: StagedProposal) => Promise<void>;
};
