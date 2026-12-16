/**
 * Minimal, safe arithmetic expression evaluator for user-defined "formula" columns
 * in the job-costing grid (e.g. incentive calculations, unit conversions).
 *
 * Supports: + - * / % ^ (power), unary +/-, parentheses, decimal numbers, and
 * named variables resolved from a supplied scope object.
 *
 * Deliberately hand-written (tokenizer + recursive-descent parser) instead of
 * eval()/new Function() — user-authored formulas must never execute arbitrary JS.
 */

type Token =
  | { type: "number"; value: number }
  | { type: "identifier"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if ("+-*/%^".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let dotSeen = false;
      while (j < expr.length && /[0-9.]/.test(expr[j])) {
        if (expr[j] === ".") {
          if (dotSeen) break;
          dotSeen = true;
        }
        j++;
      }
      const numStr = expr.slice(i, j);
      const num = Number(numStr);
      if (Number.isNaN(num)) throw new Error(`Invalid number "${numStr}"`);
      tokens.push({ type: "number", value: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[a-zA-Z0-9_]/.test(expr[j])) j++;
      tokens.push({ type: "identifier", value: expr.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in formula`);
  }
  return tokens;
}

class FormulaParser {
  private pos = 0;
  constructor(
    private tokens: Token[],
    private scope: Record<string, number>,
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  parse(): number {
    const value = this.parseExpr();
    if (this.pos < this.tokens.length) {
      throw new Error("Unexpected trailing characters in formula");
    }
    return value;
  }

  private parseExpr(): number {
    let value = this.parseTerm();
    for (;;) {
      const token = this.peek();
      if (
        token?.type === "op" &&
        (token.value === "+" || token.value === "-")
      ) {
        this.next();
        const rhs = this.parseTerm();
        value = token.value === "+" ? value + rhs : value - rhs;
      } else {
        break;
      }
    }
    return value;
  }

  private parseTerm(): number {
    let value = this.parsePower();
    for (;;) {
      const token = this.peek();
      if (token?.type === "op" && ["*", "/", "%"].includes(token.value)) {
        this.next();
        const rhs = this.parsePower();
        if (token.value === "*") value *= rhs;
        else if (token.value === "/") value = rhs === 0 ? 0 : value / rhs;
        else value = rhs === 0 ? 0 : value % rhs;
      } else {
        break;
      }
    }
    return value;
  }

  private parsePower(): number {
    const base = this.parseUnary();
    const token = this.peek();
    if (token?.type === "op" && token.value === "^") {
      this.next();
      const exp = this.parsePower(); // right-associative
      return base ** exp;
    }
    return base;
  }

  private parseUnary(): number {
    const token = this.peek();
    if (token?.type === "op" && (token.value === "-" || token.value === "+")) {
      this.next();
      const value = this.parseUnary();
      return token.value === "-" ? -value : value;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    const token = this.next();
    if (!token) throw new Error("Unexpected end of formula");
    if (token.type === "number") return token.value;
    if (token.type === "identifier") {
      if (!(token.value in this.scope)) {
        throw new Error(`Unknown variable "${token.value}"`);
      }
      const val = this.scope[token.value];
      return Number.isFinite(val) ? val : 0;
    }
    if (token.type === "lparen") {
      const value = this.parseExpr();
      const closing = this.next();
      if (!closing || closing.type !== "rparen") {
        throw new Error("Missing closing parenthesis");
      }
      return value;
    }
    throw new Error("Unexpected token in formula");
  }
}

/**
 * Evaluates a free-form arithmetic expression against a scope of named numeric
 * variables. Returns `null` (never throws) if the expression is empty, malformed,
 * or references an unknown variable — callers should treat `null` as "no value yet".
 */
export function evaluateFormula(
  expression: string,
  scope: Record<string, number>,
): number | null {
  const trimmed = (expression ?? "").trim();
  if (!trimmed) return null;
  try {
    const tokens = tokenize(trimmed);
    if (tokens.length === 0) return null;
    const result = new FormulaParser(tokens, scope).parse();
    return Number.isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

/** The same evaluation, with the reason it failed instead of a bare `null`. */
export type FormulaExplanation =
  | { ok: true; value: number }
  | { ok: false; empty: boolean; message: string };

/**
 * Evaluates an expression and, when it fails, says why.
 *
 * `evaluateFormula` returns `null` for everything — empty, malformed, unknown
 * name — because its callers resolve formulas in repeated passes and treat
 * `null` as "not yet". That is right for the engine and useless for a person
 * typing a formula, who needs to be told `Unknown variable "labour_min"`
 * rather than watching a cell stay blank.
 *
 * This is the SAME tokenizer, parser and scope — it only stops discarding the
 * error. Evaluation semantics, the identifier scheme and the stored format are
 * untouched, so every formula already saved keeps its exact behaviour.
 */
export function explainFormula(
  expression: string,
  scope: Record<string, number>,
): FormulaExplanation {
  const trimmed = (expression ?? "").trim();
  if (!trimmed) {
    return { ok: false, empty: true, message: "No formula yet." };
  }
  try {
    const tokens = tokenize(trimmed);
    if (tokens.length === 0) {
      return { ok: false, empty: true, message: "No formula yet." };
    }
    const result = new FormulaParser(tokens, scope).parse();
    if (!Number.isFinite(result)) {
      return {
        ok: false,
        empty: false,
        message: "This works out to something that isn't a number.",
      };
    }
    return { ok: true, value: result };
  } catch (err) {
    return {
      ok: false,
      empty: false,
      message:
        err instanceof Error ? err.message : "That formula can't be read.",
    };
  }
}

/**
 * Is this expression well-formed, ignoring whether the names exist?
 *
 * Used to tell "you have a typo in a column name" apart from "you have an
 * unbalanced bracket": the names are offered as chips, so a name error is
 * usually a half-typed identifier, while a structural error means the
 * expression itself is wrong.
 */
export function formulaSyntaxError(expression: string): string | null {
  const trimmed = (expression ?? "").trim();
  if (!trimmed) return null;
  try {
    const tokens = tokenize(trimmed);
    // Every identifier resolves to 1, so only structure can fail.
    const permissive = new Proxy(
      {},
      {
        get: () => 1,
        has: () => true,
      },
    ) as Record<string, number>;
    new FormulaParser(tokens, permissive).parse();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "That formula can't be read.";
  }
}

/** Every name an expression refers to, in the order they appear. */
export function formulaIdentifiers(expression: string): string[] {
  try {
    return tokenize(expression ?? "")
      .filter((token) => token.type === "identifier")
      .map((token) => (token as { value: string }).value);
  } catch {
    // A malformed expression has no reliable name list; the syntax error is
    // the useful message in that case anyway.
    return [];
  }
}

/** Turns a free-text column label into a safe formula identifier, e.g. "Incentive $/ft" -> "incentive_ft". */
export function toIdentifier(label: string, fallback = "col"): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || fallback;
}

/** De-duplicates a list of labels into unique formula identifiers (col, col_2, col_3, ...). */
export function uniqueIdentifiers(labels: string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    const base = toIdentifier(label);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });
}
