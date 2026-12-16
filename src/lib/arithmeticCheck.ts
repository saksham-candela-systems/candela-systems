/**
 * src/lib/arithmeticCheck.ts
 *
 * Checks the arithmetic Lumen writes out — "20 kW × 5,000 h × $0.12/kWh =
 * $12,000" — by actually doing it.
 *
 * Telling the model to recompute was not enough: given an earlier answer
 * that said 20 × 5,000 × 0.12 = $1,200, it answered the follow-up with
 * 9 × 4,000 × 0.12 = $432, i.e. it stayed consistent with its own mistake.
 * So the server verifies written calculations deterministically:
 *
 *   - errors in EARLIER assistant messages are handed to the model as facts,
 *     with the right value, and it is told to correct them explicitly;
 *   - errors in a NEW reply trigger one regeneration with the same facts.
 *
 * The text of a reply is never rewritten here. A correct calculation is
 * left exactly as written; a wrong one is corrected by Lumen, in words, so
 * the explanation around it is updated too.
 *
 * Only `a × b (× c…) = d` and `a ÷ b = d` chains are checked — the shape
 * every savings, payback and cost walkthrough takes. Anything else is left
 * alone rather than guessed at.
 */

export type ArithmeticError = {
  /** The expression as written, e.g. "20 kW × 5,000 h × $0.12/kWh". */
  expression: string;
  claimed: number;
  actual: number;
};

const NUM = String.raw`\$?\s?(\d[\d,]*(?:\.\d+)?)`;
const UNIT = String.raw`(?:\s?\/?\s?[A-Za-z%]+(?:\/[A-Za-z]+)?)?`;
const TERM = `${NUM}${UNIT}`;
const OP = String.raw`(?:\s*[×*÷]\s*|\s+x\s+)`;
const CHAIN = new RegExp(
  String.raw`(${TERM}(?:${OP}${TERM})+)\s*=\s*\**\s*\$?\s?(\d[\d,]*(?:\.\d+)?)`,
  "g",
);

function toNumber(s: string): number {
  return Number(s.replace(/,/g, ""));
}

function evaluate(expression: string): number | null {
  const parts = expression.split(/(\s*[×*÷]\s*|\s+x\s+)/);
  let value: number | null = null;
  let op = "×";
  for (const part of parts) {
    const trimmed = part.trim();
    if (
      trimmed === "×" ||
      trimmed === "*" ||
      trimmed === "x" ||
      trimmed === "÷"
    ) {
      op = trimmed === "÷" ? "÷" : "×";
      continue;
    }
    const m = trimmed.match(/\d[\d,]*(?:\.\d+)?/);
    if (!m) return null;
    const n = toNumber(m[0]);
    if (!Number.isFinite(n)) return null;
    if (value === null) value = n;
    else if (op === "÷") {
      if (n === 0) return null;
      value /= n;
    } else value *= n;
  }
  return value;
}

/** Wrong `… = result` calculations in a piece of text. */
export function findArithmeticErrors(text: string): ArithmeticError[] {
  const errors: ArithmeticError[] = [];
  const plain = text.replace(/\*\*/g, "");
  for (const m of plain.matchAll(CHAIN)) {
    const expression = m[1].trim();
    const claimed = toNumber(m[m.length - 1]);
    const actual = evaluate(expression);
    if (actual === null || !Number.isFinite(claimed)) continue;
    // 1% covers a sensibly rounded result ("≈ $4,300" for 4,320) and nothing
    // like the order-of-magnitude slips this exists to catch.
    const tolerance = Math.max(Math.abs(actual) * 0.01, 0.005);
    if (Math.abs(actual - claimed) > tolerance) {
      errors.push({ expression, claimed, actual });
    }
  }
  return errors;
}

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/**
 * A prompt section stating the verified errors, or "" when there are none.
 * `where` says whose they are, so the model knows what to own up to.
 */
export function arithmeticCorrectionNote(
  errors: ArithmeticError[],
  where: "earlier in this conversation" | "in your draft reply",
): string {
  if (errors.length === 0) return "";
  const lines = errors.map(
    (e) =>
      `- "${e.expression} = ${fmt(e.claimed)}" is WRONG. The correct result is ${fmt(e.actual)}.`,
  );
  return `## Verified arithmetic errors ${where}
These were checked by calculation, not judgement:
${lines.join("\n")}
Say explicitly that the figure was wrong, show the corrected working and
result, and update every range, comparison or payback that relied on it.
Do not carry the wrong figure into any new calculation. Every other
calculation that is correct must stay exactly as it is.`;
}

/**
 * The conversation as the model should read it: each earlier assistant
 * message with a verified error carries a correction right where the wrong
 * figure is. A note in the system prompt alone was not enough — the model
 * still extended the wrong figure — so the correction travels with it.
 * The STORED history is not touched; this is only what is sent.
 */
export function annotateHistory<
  T extends { role: "user" | "assistant"; content: string },
>(history: T[]): T[] {
  return history.map((m) => {
    if (m.role !== "assistant") return m;
    const errors = findArithmeticErrors(m.content);
    if (errors.length === 0) return m;
    const fixes = errors
      .map((e) => `${e.expression} = ${fmt(e.actual)}, not ${fmt(e.claimed)}`)
      .join("; ");
    return {
      ...m,
      content: `${m.content}\n\n[Verification: this message contains an arithmetic error — ${fixes}. Anything derived from the wrong figure is also wrong.]`,
    };
  });
}
