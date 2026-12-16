/**
 * src/lib/groundingCheck.ts
 *
 * Catches two kinds of answer that sound authoritative without support,
 * found in the dashboard Lumen acceptance test:
 *
 *   1. **Conclusions from missing inputs.** Asked about a warehouse running
 *      8 hours a day, Lumen produced annual savings and a "5+ years" payback
 *      with no fixture count, no operating days and no installation cost.
 *   2. **Unverified "verified/current" claims.** Without a search behind the
 *      reply, words like "verified" or "current" are claims nobody checked.
 *
 * Like `arithmeticCheck`, this never edits a reply. It returns plain-English
 * issues; the server regenerates once with them, and Lumen fixes the answer
 * in its own words. Each rule is deliberately narrow — a false alarm costs a
 * regeneration, a miss costs a made-up payback in front of a customer.
 */

export type GroundingInput = {
  reply: string;
  /** Every user message so far, oldest first. */
  userTexts: string[];
  /** A project is attached, so its saved cost and savings are established. */
  hasProjectContext: boolean;
  /** This reply actually ran a web search. */
  searched: boolean;
  /** ISO date (YYYY-MM-DD); deadlines before it have passed. */
  today?: string;
};

/** Text that marks figures as illustrative rather than as the user's. */
const LABELLED_ASSUMPTION =
  /\b(assum(e|es|ed|ing|ption)|illustrat(ive|ion)|for example|e\.g\.|hypothetical|placeholder)\b/i;

/** A money amount that is not an energy rate ($0.12/kWh). */
const MONEY_NOT_RATE =
  /\$\s?\d[\d,]*(?:\.\d+)?(?!\d|[\d,.]*\s*(?:\/|per)\s*kwh)/i;
const COST_WORDS =
  /\b(cost|costs|price|priced|budget|install(ed|ation)?|labou?r|invest(ment)?|quote[ds]?|spend|paid|pay)\b/i;

function userGaveCost(userTexts: string[]): boolean {
  return userTexts.some((t) => MONEY_NOT_RATE.test(t) && COST_WORDS.test(t));
}

const PER_DAY =
  /\b\d+(?:\.\d+)?\s*(?:hours?|hrs?|h)\s*(?:a|per|\/|each)\s*day\b/i;
const DAYS_STATED =
  /\b\d+\s*(?:days?|weeks?)\b|\b(365|weekdays?|weekends?|year[- ]round|24\/7|7 days|5 days|6 days|every day|daily all year)\b/i;
const ANNUAL_HOURS =
  /\b\d[\d,]*\s*(?:hours?|hrs?|h)\s*(?:(?:\/|per|a|each)\s*(?:year|yr)|annually|a year)\b|\bannual(?:ly)?\s+(?:hours|runtime|operating hours)\b|[×x*]\s*~?\s*(?:365|360|312|300|260|250)\b|\b~?\d{3}\s*(?:working |operating |business )?days?\s*(?:\/|per|a|each)\s*(?:year|yr)\b/i;

const RANGE_GIVEN =
  /\b\d[\d,]*(?:\.\d+)?\s*(?:[-–]|to)\s*\d[\d,]*(?:\.\d+)?\s*(?:hours?|hrs?|h|kwh|w|watts?|fixtures?|%)/i;
const COLLAPSED_RANGE =
  /\b(mid-?point|average of|middle of the range|split the difference)\b/i;

const YEARS_FIGURE =
  /\d+(?:\.\d+)?\s*\+?\s*(?:[-–]\s*\d+(?:\.\d+)?\s*)?(?:years?|yrs?)\b(?!\s*(?:life|lifespan|of life|warranty|old|rated))/i;

/**
 * A payback answer built on costs nobody supplied — "for example, at
 * $150/fixture → 6.2 years". A generic threshold ("if payback stretches
 * beyond 5–7 years…") is a conditional, not a figure for this job, and is
 * allowed; so are lifetimes ("a 10-year life").
 */
function paybackFromInventedCost(reply: string): boolean {
  if (!/payback/i.test(reply)) return false;
  return reply
    .split(/\n|(?<=[.!?])\s+/)
    .some(
      (line) =>
        YEARS_FIGURE.test(line) &&
        !LABELLED_WHAT_IF.test(line) &&
        !/\b(life|lifespan|lifetime|warranty|rated)\b/i.test(line),
    );
}

/**
 * A conditional or clearly labelled what-if ("for example, if the cost were
 * $5,000, payback would be 2 years") is an illustrative assumption, allowed
 * when labelled. An unlabelled figure ("expect a 5+ years payback") is not.
 */
const LABELLED_WHAT_IF =
  /^\s*(?:[-*•]\s*)?(?:if|when|once|unless|typically|generally)\b|\b(?:for example|e\.g\.|hypothetical(?:ly)?|illustrat\w*|assum\w*)\b|\bif\b[^.\n]{0,40}\bcosts?\b/i;

const WORTH_VERDICT =
  /\b(not worth (it|doing|the)|isn'?t worth|is worth it|well worth|financially (worthwhile|justified|viable)|won'?t (benefit|qualify)|can(not|'t) benefit|no benefit from|wouldn'?t (benefit|qualify)|(won'?t|will not|doesn'?t|does not|can'?t|cannot) (justify|pay for itself|pay off|pencil out))\b/i;

const VERIFIED_CLAIM =
  /\b(verified|I (?:searched|looked (?:it )?up|checked|confirmed)|confirmed (?:current|as of)|current as of|according to (?:my|the|a) search)\b/i;

export function findGroundingIssues(input: GroundingInput): string[] {
  const issues: string[] = [];
  const { reply, userTexts } = input;
  const labelled = LABELLED_ASSUMPTION.test(reply);
  const costKnown = input.hasProjectContext || userGaveCost(userTexts);

  if (!costKnown && paybackFromInventedCost(reply)) {
    issues.push(
      "The reply states a payback period, but no project cost has been given. Payback cannot be calculated without cost: remove the payback figure, give the formula (cost ÷ annual savings), and ask for the cost.",
    );
  }

  const perDayOnly =
    userTexts.some((t) => PER_DAY.test(t)) &&
    !userTexts.some((t) => DAYS_STATED.test(t));
  if (perDayOnly && ANNUAL_HOURS.test(reply) && !labelled) {
    issues.push(
      "The reply turns hours per day into annual hours without the user stating operating days per year. Either ask for operating days, or label the day count as an illustrative assumption and show it.",
    );
  }

  if (
    userTexts.some((t) => RANGE_GIVEN.test(t)) &&
    COLLAPSED_RANGE.test(reply)
  ) {
    issues.push(
      "The user gave a range (e.g. 2,000–2,500 hours). Calculate both ends and report the result as a range; don't collapse it to a midpoint or average unless asked.",
    );
  }

  if (!costKnown && WORTH_VERDICT.test(reply)) {
    issues.push(
      "The reply concludes whether the retrofit is worthwhile, or whether rebates/controls apply, without enough information (no cost, and no confirmed program details). Remove the verdict and say what information it depends on.",
    );
  }

  if (!input.searched && VERIFIED_CLAIM.test(reply)) {
    issues.push(
      "The reply claims information is verified, current or searched, but no search ran for this reply. Remove those claims; say the details could not be verified live, and omit specific rates you cannot support.",
    );
  }

  if (input.today) {
    for (const passed of passedDeadlines(reply, input.today)) {
      issues.push(
        `The reply gives "${passed}" as a deadline or availability date, but it is before today (${input.today}). Say plainly that it has passed / is historical, and don't present it as current.`,
      );
    }
  }

  return issues;
}

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december";
const DATED = new RegExp(
  `\\b(?:by|before|until|through|thru|deadline|due|expires?|ends?|ending|closes?|submitted by)\\b[^.\\n]{0,40}?\\b((?:${MONTHS})\\s+\\d{1,2},?\\s+(20\\d\\d))`,
  "gi",
);
const ACKNOWLEDGED =
  /\b(passed|expired|ended|closed|historical|no longer|was due|prior|previous)\b/i;

/** Deadlines in the reply that fall before today and aren't called out as such. */
export function passedDeadlines(reply: string, today: string): string[] {
  const now = new Date(`${today}T00:00:00Z`).getTime();
  const out: string[] = [];
  for (const m of reply.matchAll(DATED)) {
    const when = Date.parse(`${m[1].replace(",", "")} UTC`);
    if (!Number.isFinite(when) || when >= now) continue;
    const sentence = reply.slice(
      Math.max(0, (m.index ?? 0) - 120),
      (m.index ?? 0) + m[0].length + 120,
    );
    if (!ACKNOWLEDGED.test(sentence)) out.push(m[1]);
  }
  return out;
}

/** Whether a question needs live information (and so a search). */
export function needsLiveSearch(question: string): boolean {
  if (
    /\b(search|look (?:it |this |that )?up|on the web|online|official (?:site|source|link)s?)\b/i.test(
      question,
    )
  )
    return true;
  const timely =
    /\b(current|currently|latest|today|now|this year|up[- ]to[- ]date|new|recent|20\d\d)\b/i.test(
      question,
    );
  const volatile =
    /\b(incentives?|rebates?|programs?|rates?|tariffs?|prices?|pricing|codes?|regulations?|standards?|deadlines?)\b/i.test(
      question,
    );
  return timely && volatile;
}

export function groundingNote(issues: string[]): string {
  if (issues.length === 0) return "";
  return `## Problems found in your draft reply
${issues.map((i) => `- ${i}`).join("\n")}
Rewrite the reply to fix these. Keep every correct calculation exactly as it is.`;
}

/**
 * What is missing from the conversation, stated BEFORE the reply is written.
 *
 * Catching an unsupported figure afterwards and regenerating once was not
 * reliable on its own — the retry repeated "8 h/day ≈ 2,920 hours a year".
 * So the gaps the checks above look for are named up front as facts about
 * this conversation.
 */
export function preflightNote(
  userTexts: string[],
  hasProjectContext: boolean,
): string {
  const notes: string[] = [];
  if (
    userTexts.some((t) => PER_DAY.test(t)) &&
    !userTexts.some((t) => DAYS_STATED.test(t))
  ) {
    notes.push(
      'The user gave operating hours per DAY but never said how many days per year. Do not state annual hours, annual kWh or annual savings unless you write the day count you are assuming, in the form "assuming N operating days a year". Better: ask for it.',
    );
  }
  if (!hasProjectContext && !userGaveCost(userTexts)) {
    notes.push(
      "No project or installation cost has been given. Do not state a payback period (not even an example built on a cost you made up), and do not judge whether a retrofit is worthwhile or would pay off. Give the formula (payback = cost ÷ annual savings) and ask for the cost.",
    );
  }
  const range = userTexts.find((t) => RANGE_GIVEN.test(t));
  if (range) {
    notes.push(
      "The user gave a range. Calculate both ends and report results as a range; never use a midpoint or average unless asked.",
    );
  }
  if (notes.length === 0) return "";
  return `## What this conversation has not established\n${notes.map((n) => `- ${n}`).join("\n")}`;
}
