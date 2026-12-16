/**
 * src/lib/quoteIntent.ts
 *
 * Does a dashboard Lumen message ask to CREATE a new quote/proposal?
 *
 * Deterministic application logic — the handoff to Quick Quote never depends
 * on the model saying it opened anything. Conservative by design:
 *   - "create"    — an explicit instruction ("make me a quote", "create a
 *                   proposal", "quote this job"), including vague ones.
 *   - "ambiguous" — talks about a quote with job details but gives no clear
 *                   instruction; Lumen asks before opening Quick Quote.
 *   - "none"      — questions about quoting, explaining or editing an
 *                   existing quote: these stay in research chat.
 */

export type QuoteIntent = {
  kind: "create" | "ambiguous" | "none";
  /** A prior quote the user referenced ("Q-00018", "our last quote for ABC"). */
  sourceQuoteRef: string | null;
};

const NOUN = "(?:quotes?|proposals?|estimates?|bids?|quotations?)";

const QUESTION_START =
  /^(?:how|what|why|when|where|which|who|whose|should|does|do|did|is|are|was|were|has|have|explain|tell me|walk me through|help me understand|can you explain|could you explain|can you tell|could you tell|what's|whats|how's)\b/;

const CREATE = new RegExp(
  String.raw`\b(?:create|make|draft|prepare|build|write|generate|start|put together|set up|draw up|work up|need|want|get|give)\b(?:\s+[\w$.,'-]+){0,5}?\s+${NOUN}\b`,
);
/** "quote" used as a verb: "quote this job", "quote 100 fixtures for ABC". */
const QUOTE_VERB =
  /(?:^|[.!;]\s*|\bplease\s+|\bcan you\s+|\bcould you\s+)quote\s+(?:this|that|the|a|an|my|our|me|us|\d)/;

/** "Price this warehouse retrofit", "estimate this job", "cost out the lobby". */
const PRICE_VERB =
  /(?:^|[.!;]\s*|\bplease\s+|\bcan you\s+|\bcould you\s+)(?:price|estimate|cost)\s+(?:out\s+|up\s+)?(?:this|that|the|these|a|an|my|our)\b/;
/** "Turn this into a proposal", "convert these notes to a quote". */
const TURN_INTO = new RegExp(
  String.raw`\b(?:turn|convert|make)\s+(?:this|that|these|it|them|my notes|the notes)(?:\s+[\w'-]+){0,3}?\s+(?:into|to)\s+(?:a|an)?\s*${NOUN}\b`,
);
/** Negated or deferred: "don't create a quote yet", "no need to quote this". */
const NEGATION =
  /\b(?:don'?t|do not|dont|never|no need to|not yet|hold off|stop|wait (?:before|to)|without (?:creating|making))\b/;
/** Hypothetical: "if I wanted to make a quote…", "what would a quote look like". */
const HYPOTHETICAL =
  /^(?:if|suppose|imagine|hypothetically|say)\b|\bwould (?:it|you)\b.*\?$/;
/** Documents supplying job details: "use the attached supplier prices". */
const DOC_DETAILS =
  /\b(?:attached|these|the|my)\s+(?:\w+\s+){0,2}(?:notes?|prices?|pricing|counts?|quantities|spreadsheet|photos?|scans?)\b/;

const EDIT =
  /\b(?:edit|update|change|revise|modify|adjust|fix|correct|rename|delete|remove|add)\b/;
const EXPLAIN =
  /\b(?:explain|summari[sz]e|walk (?:me )?through|break down|review)\b/;
const EXISTING =
  /\b(?:this|that|the|existing|current|my|our)\s+(?:quote|proposal)\b|\bq-\d{3,}\b/;
const NEW_MARKER = /\b(?:new|another|separate|fresh)\b/;

const JOB_DETAIL =
  /(\$\s?\d|\b\d+\s*(?:x\s*)?(?:fixtures?|lights?|lamps?|units?|troffers?|high[- ]?bays?)\b)/;

export function quoteReference(message: string): string | null {
  const q = /\bQ-\d{3,}\b/i.exec(message);
  if (q) return q[0].toUpperCase();
  const prior =
    /\b(?:based on|from|like|reuse|re-use|copy|use|same as|similar to)\s+(?:the|our|my|a)\s+(?:last|previous|prior|earlier|old)\s+(?:quote|proposal)(?:\s+for\s+[A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*)*)?/i.exec(
      message,
    );
  return prior ? prior[0].trim() : null;
}

/**
 * Markdown flattened to plain text for intent detection only — the original
 * request is stored and extracted untouched. Headings, bullets, checkboxes,
 * emphasis, code marks and table pipes are removed; each line stays a line.
 */
export function plainForIntent(message: string): string {
  return message
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/, "") // table rule
        .replace(/^\s{0,3}(#{1,6}|>+)\s*/, "")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
        .replace(/[*_`~]+/g, "")
        .replace(/\|/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}

const SPECIFIC_EXISTING =
  /\b(?:this|that|existing|current)\s+(?:quote|proposal)\b|\bq-\d{3,}\b/;

/** Lines and sentences, each judged on its own. */
function segments(plain: string): string[] {
  return plain
    .split(/\n|(?<=[.!?])\s+(?=[A-Z])/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * One instruction that asks to create something new. Edit/explain wording
 * only cancels creation when it is in the SAME sentence — a later checklist
 * item like "Review the proposal total" does not undo "Create a proposal".
 */
function isCreateInstruction(seg: string): boolean {
  if (
    !(
      CREATE.test(seg) ||
      QUOTE_VERB.test(seg) ||
      PRICE_VERB.test(seg) ||
      TURN_INTO.test(seg)
    )
  )
    return false;
  if (NEGATION.test(seg) || HYPOTHETICAL.test(seg)) return false;
  // "Can you make me a quote?" is a request; "How do I make a quote?" is not.
  if (QUESTION_START.test(seg)) return false;
  const newWork = NEW_MARKER.test(seg) || /\bdraft\b/.test(seg);
  // "Make quote Q-00012 cheaper" / "make this proposal shorter" act on an
  // existing quote, unless the same sentence asks for new work.
  if (SPECIFIC_EXISTING.test(seg) && !newWork) return false;
  if (EDIT.test(seg) && EXISTING.test(seg) && !newWork) return false;
  if (EXPLAIN.test(seg) && !newWork) return false;
  return true;
}

export function classifyQuoteIntent(message: string): QuoteIntent {
  const raw = message.trim();
  const plain = plainForIntent(raw);
  const t = plain.toLowerCase().replace(/\s+/g, " ");
  const sourceQuoteRef = quoteReference(raw);
  const none: QuoteIntent = { kind: "none", sourceQuoteRef: null };
  if (!t) return none;
  const segs = segments(plain);
  // A negated request anywhere ("don't create a quote yet") never creates.
  if (
    segs.some(
      (s) =>
        // A negated CREATION ("don't create a quote yet", "don't make it
        // yet"); "do not send the proposal" is not one.
        NEGATION.test(s) &&
        /\b(?:create|make|draft|prepare|build|generate|start|quote|price)\b/.test(
          s,
        ),
    )
  )
    return none;
  if (segs.some(isCreateInstruction)) {
    return { kind: "create", sourceQuoteRef };
  }
  if (!new RegExp(String.raw`\b(?:${NOUN}|quote)\b`).test(t)) {
    // No quote word: job documents with an instruction to use them are a
    // contextual case for the validated AI classifier, never a direct create.
    if (!QUESTION_START.test(t) && /\buse\b/.test(t) && DOC_DETAILS.test(t))
      return { kind: "ambiguous", sourceQuoteRef };
    return none;
  }

  if (QUESTION_START.test(t)) return none;
  if ((EDIT.test(t) || EXPLAIN.test(t)) && EXISTING.test(t)) return none;
  if (/\?\s*$/.test(t) && !JOB_DETAIL.test(t)) return none;

  if (JOB_DETAIL.test(t) || /\bprice (?:out |up )?(?:this|the) job\b/.test(t)) {
    return { kind: "ambiguous", sourceQuoteRef };
  }
  return none;
}

/**
 * Earlier user messages worth carrying into the intake: statements that
 * carry job facts (amounts, quantities, scope words). Questions and
 * anything Lumen said are never included.
 */
export function relevantEarlierStatements(userMessages: string[]): string[] {
  const SIGNAL =
    /(\$\s?\d|\b\d+\b|\bturn[- ]?key\b|\blabou?r[- ]only\b|\bcustomer\b|\bclient\b|\bexclud|\brequire|\bmust\b|\bproduct\b|\bfixtures?\b|\blocated\b|\blocation\b|\bsite\b|\bnight\b|\bweekend\b|\bpermit)/i;
  return userMessages
    .map((m) => m.trim())
    .filter(
      (m) => m && !/\?\s*$/.test(m) && !QUESTION_START.test(m.toLowerCase()),
    )
    .filter((m) => SIGNAL.test(m))
    .slice(-6);
}

export const QUICK_QUOTE_ACK = "Let's prepare this in Quick Quote.";
export const QUICK_QUOTE_OFFER =
  "Would you like to start a new quote in Quick Quote with this request, or should I just answer it here?";
