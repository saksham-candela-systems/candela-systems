/**
 * src/lib/projectMention.ts
 *
 * Did this message ask about a specific project — and if so, which one?
 *
 * The dashboard's research chat is general by default, so attaching a
 * project is a consequential decision: from then on its figures shape every
 * answer. Three rules follow, and each has a test:
 *
 *   1. **Never attach on a topic.** A project called "Power and light" must
 *      not be pulled in by "what matters in power and light design?". A
 *      project NAME only counts when the message also says it is talking
 *      about a project (project / quote / job / estimate / proposal), or puts
 *      the name in quotation marks. A quote number (Q-00021) is unambiguous
 *      intent on its own.
 *   2. **Never guess between several.** Two projects matching equally is a
 *      question for the user, not a tie to break.
 *   3. **A partial name is a suggestion, not an answer.** "the Greenfield
 *      job" matching one project by a single word is still asked as a
 *      confirmation, because a near miss would silently answer about the
 *      wrong customer's money.
 *
 * Pure and isomorphic: the server resolves with it, and tests need no DB.
 */

export type MentionProject = {
  id: number;
  name: string;
  customer: string | null;
  quoteNumber: string | null;
};

export type MentionResult =
  | { kind: "none" }
  | { kind: "one"; project: MentionProject }
  /** Several equally good matches, or a partial match needing confirmation. */
  | { kind: "ask"; candidates: MentionProject[] };

const INTENT =
  /\b(projects?|quotes?|jobs?|estimates?|proposals?)\b|\b(switch|change|move)\s+(over\s+)?to\b|\b(attach|open|load)\b/i;

/** Words too generic to identify a project on their own. */
const GENERIC_WORDS = new Set([
  "led",
  "leds",
  "upgrade",
  "upgrades",
  "retrofit",
  "retrofits",
  "lighting",
  "light",
  "lights",
  "power",
  "project",
  "quote",
  "the",
  "and",
  "for",
  "with",
  "building",
  "office",
  "warehouse",
  "phase",
  "name",
  "names",
  "test",
  "new",
]);

export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function quoteDigits(s: string): string {
  return s.replace(/\D/g, "").replace(/^0+/, "");
}

function containsPhrase(haystack: string, needle: string): boolean {
  if (!needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

export function resolveProjectMention(
  message: string,
  projects: MentionProject[],
): MentionResult {
  // 1. Quote numbers are explicit.
  const quoteRefs = [...message.matchAll(/\bQ-?\s?(\d{2,})\b/gi)].map((m) =>
    quoteDigits(m[1]),
  );
  if (quoteRefs.length > 0) {
    const byQuote = projects.filter(
      (p) => p.quoteNumber && quoteRefs.includes(quoteDigits(p.quoteNumber)),
    );
    if (byQuote.length === 1) return { kind: "one", project: byQuote[0] };
    if (byQuote.length > 1) return { kind: "ask", candidates: byQuote };
  }

  const text = normalizeText(message);
  const quoted = [...message.matchAll(/["“”']([^"“”']{2,})["“”']/g)].map((m) =>
    normalizeText(m[1]),
  );
  const hasIntent = INTENT.test(message) || quoted.length > 0;
  if (!hasIntent) return { kind: "none" };

  // 2. Full project names, preferring the most specific (longest) match.
  const full = projects
    .map((p) => ({ p, name: normalizeText(p.name) }))
    .filter(({ name }) => name.length >= 3 && containsPhrase(text, name));
  if (full.length > 0) {
    const longest = Math.max(...full.map((f) => f.name.length));
    const best = full.filter((f) => f.name.length === longest).map((f) => f.p);
    return best.length === 1
      ? { kind: "one", project: best[0] }
      : { kind: "ask", candidates: best };
  }

  // 3. A distinctive word of a name — always confirmed, never assumed.
  const words = new Set(text.split(" "));
  const partial = projects.filter((p) =>
    normalizeText(p.name)
      .split(" ")
      .some((w) => w.length >= 4 && !GENERIC_WORDS.has(w) && words.has(w)),
  );
  if (partial.length > 0)
    return { kind: "ask", candidates: partial.slice(0, 6) };

  return { kind: "none" };
}
