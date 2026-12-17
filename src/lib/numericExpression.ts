/**
 * Arithmetic entry for editable numeric cells (shared by the browser preview
 * and the authoritative server evaluation).
 *
 * Grammar (version 1):
 *   input  := "="? expr
 *   expr   := term (("+" | "-") term)*
 *   term   := unary (("*" | "/") unary)*
 *   unary  := ("+" | "-") unary | atom
 *   atom   := number | "(" expr ")"
 *   number := digits ("." digits)? | "." digits
 *
 * Hand-written tokenizer + recursive-descent parser over exact rationals
 * (BigInt numerator/denominator), so 0.1 + 0.2 is exactly 0.3. No eval,
 * Function, identifiers, functions, references or property access exist in
 * the language. Input length, token count, nesting depth and number size are
 * bounded.
 */

export const EXPR_LANG_VERSION = 1;
export const EXPR_LIMITS = {
  maxLength: 200,
  maxTokens: 120,
  maxDepth: 24,
  maxDigits: 18,
  /** Bit-length bound for intermediate numerators/denominators. */
  maxBits: 256,
} as const;

export type FieldUnit =
  | "count"
  | "quantity"
  | "usd"
  | "hours"
  | "minutes"
  | "percent";

export type NumericFieldSpec = {
  unit: FieldUnit;
  /** Display label for messages, e.g. "Quantity". */
  label: string;
  nullable: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  /** Decimal places kept for the stored value (in display units). */
  decimals: number;
  /** Percent fields: stored as a fraction (15% → 0.15). */
  storeAsFraction?: boolean;
  /** Unit suffix shown in hints/history, e.g. "EA", "$", "h". */
  suffix?: string;
};

type Rat = { n: bigint; d: bigint };
type Tok =
  | { t: "num"; v: Rat; text: string }
  | { t: "op"; v: "+" | "-" | "*" | "/" }
  | { t: "("; v: "(" }
  | { t: ")"; v: ")" };

export class ExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExpressionError";
  }
}

const abs = (x: bigint) => (x < 0n ? -x : x);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}
function norm(r: Rat): Rat {
  if (r.d === 0n) throw new ExpressionError("Division by zero.");
  const s = r.d < 0n ? -1n : 1n;
  const g = gcd(r.n, r.d);
  const out = { n: (s * r.n) / g, d: (s * r.d) / g };
  if (
    out.n.toString(2).length > EXPR_LIMITS.maxBits ||
    out.d.toString(2).length > EXPR_LIMITS.maxBits
  )
    throw new ExpressionError("The result is too large.");
  return out;
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === "+" || c === "-" || c === "*" || c === "/") {
      out.push({ t: "op", v: c });
      i++;
    } else if (c === "(" || c === ")") {
      out.push(c === "(" ? { t: "(", v: "(" } : { t: ")", v: ")" });
      i++;
    } else if ((c >= "0" && c <= "9") || c === ".") {
      const m = /^(\d*)(?:\.(\d*))?/.exec(src.slice(i));
      const text = m?.[0] ?? "";
      const int = m?.[1] ?? "";
      const frac = m?.[2] ?? "";
      if (!int && !frac)
        throw new ExpressionError(`"${text || c}" is not a number.`);
      if (int.length + frac.length > EXPR_LIMITS.maxDigits)
        throw new ExpressionError("A number has too many digits.");
      const n = BigInt((int || "0") + frac);
      out.push({
        t: "num",
        v: norm({ n, d: 10n ** BigInt(frac.length) }),
        text,
      });
      i += text.length;
      if (src[i] === "." || (src[i] >= "0" && src[i] <= "9"))
        throw new ExpressionError(`"${text}${src[i]}" is not a number.`);
    } else if (c === ",") {
      throw new ExpressionError(
        "Use a dot for decimals; commas are not allowed.",
      );
    } else {
      throw new ExpressionError(
        `"${c}" is not allowed. Use numbers, + - * / and parentheses only.`,
      );
    }
    if (out.length > EXPR_LIMITS.maxTokens)
      throw new ExpressionError("The expression is too long.");
  }
  return out;
}

function parse(toks: Tok[]): Rat {
  let p = 0;
  const peek = () => toks[p];
  const expr = (depth: number): Rat => {
    let v = term(depth);
    for (
      let t = peek();
      t?.t === "op" && (t.v === "+" || t.v === "-");
      t = peek()
    ) {
      p++;
      const r = term(depth);
      v = norm(
        t.v === "+"
          ? { n: v.n * r.d + r.n * v.d, d: v.d * r.d }
          : { n: v.n * r.d - r.n * v.d, d: v.d * r.d },
      );
    }
    return v;
  };
  const term = (depth: number): Rat => {
    let v = unary(depth);
    for (
      let t = peek();
      t?.t === "op" && (t.v === "*" || t.v === "/");
      t = peek()
    ) {
      p++;
      const r = unary(depth);
      if (t.v === "/" && r.n === 0n)
        throw new ExpressionError("Division by zero.");
      v = norm(
        t.v === "*"
          ? { n: v.n * r.n, d: v.d * r.d }
          : { n: v.n * r.d, d: v.d * r.n },
      );
    }
    return v;
  };
  const unary = (depth: number): Rat => {
    if (depth > EXPR_LIMITS.maxDepth)
      throw new ExpressionError("Too many nested parentheses or signs.");
    const t = peek();
    if (t?.t === "op" && (t.v === "+" || t.v === "-")) {
      p++;
      const v = unary(depth + 1);
      return t.v === "-" ? { n: -v.n, d: v.d } : v;
    }
    return atom(depth);
  };
  const atom = (depth: number): Rat => {
    const t = peek();
    if (!t) throw new ExpressionError("The expression is incomplete.");
    if (t.t === "num") {
      p++;
      return t.v;
    }
    if (t.t === "(") {
      p++;
      const v = expr(depth + 1);
      if (peek()?.t !== ")")
        throw new ExpressionError("A closing parenthesis is missing.");
      p++;
      return v;
    }
    if (t.t === ")")
      throw new ExpressionError("Unexpected closing parenthesis.");
    throw new ExpressionError(`Unexpected "${t.v}".`);
  };
  const v = expr(0);
  if (p < toks.length) {
    const t = toks[p];
    throw new ExpressionError(
      t.t === ")"
        ? "Unexpected closing parenthesis."
        : "The expression is incomplete.",
    );
  }
  return v;
}

/** Rounds an exact rational to `decimals` places (half away from zero). */
function toFixedNumber(r: Rat, decimals: number): number {
  const scale = 10n ** BigInt(decimals);
  const num = r.n * scale;
  const q = num / r.d;
  const rem = abs(num % r.d) * 2n;
  const rounded = rem >= abs(r.d) ? q + (num < 0n ? -1n : 1n) : q;
  return Number(rounded) / Number(scale);
}

/** True when the text is just a number (no operators): "2", "-1.5", "=3". */
export function isPlainNumber(raw: string): boolean {
  return /^\s*=?\s*[+-]?(\d+(\.\d*)?|\.\d+)\s*$/.test(raw);
}

export type EvalResult =
  | {
      ok: true;
      /** Exactly what the user typed (trimmed of outer whitespace). */
      raw: string;
      /** Value in the field's DISPLAY units (e.g. 15 for 15%); null = blank. */
      display: number | null;
      /** Value in the STORAGE contract (e.g. 0.15 for 15%); null = blank. */
      stored: number | null;
      /** The user typed arithmetic (not just a number). */
      isExpression: boolean;
    }
  | { ok: false; raw: string; error: string };

/**
 * Parses and evaluates one cell entry under a field's own validation. Blank
 * = null (only for nullable fields) — never zero.
 */
export function evaluateCell(
  input: string,
  spec: NumericFieldSpec,
): EvalResult {
  const raw = String(input ?? "").trim();
  if (raw.length > EXPR_LIMITS.maxLength)
    return {
      ok: false,
      raw,
      error: `Keep entries under ${EXPR_LIMITS.maxLength} characters.`,
    };
  const body = raw.startsWith("=") ? raw.slice(1).trim() : raw;
  if (!body) {
    if (spec.nullable)
      return {
        ok: true,
        raw: "",
        display: null,
        stored: null,
        isExpression: false,
      };
    return { ok: false, raw, error: `${spec.label} is required.` };
  }
  let exact: Rat;
  try {
    exact = parse(tokenize(body));
  } catch (e) {
    return {
      ok: false,
      raw,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  const display = toFixedNumber(exact, spec.decimals);
  if (!Number.isFinite(display) || Math.abs(display) > 1e12)
    return { ok: false, raw, error: "The result is too large." };
  if (spec.integer && exact.d !== 1n)
    return { ok: false, raw, error: `${spec.label} must be a whole number.` };
  if (spec.min !== undefined && display < spec.min)
    return {
      ok: false,
      raw,
      error: `${spec.label} must be at least ${spec.min}.`,
    };
  if (spec.max !== undefined && display > spec.max)
    return {
      ok: false,
      raw,
      error: `${spec.label} must be at most ${spec.max}.`,
    };
  const stored = spec.storeAsFraction
    ? toFixedNumber(norm({ n: exact.n, d: exact.d * 100n }), spec.decimals + 2)
    : display;
  return {
    ok: true,
    raw,
    display: Object.is(display, -0) ? 0 : display,
    stored: Object.is(stored, -0) ? 0 : stored,
    isExpression: !isPlainNumber(raw),
  };
}

/** Text shown in a cell for a stored value with no saved raw entry. */
export function displayFromStored(
  stored: number | null,
  spec: NumericFieldSpec,
): string {
  if (stored === null || stored === undefined || !Number.isFinite(stored))
    return "";
  const v = spec.storeAsFraction ? stored * 100 : stored;
  return String(Number(v.toFixed(spec.decimals)));
}

export function formatValue(v: number | null, spec: NumericFieldSpec): string {
  if (v === null || v === undefined) return "blank";
  const d = spec.storeAsFraction ? v * 100 : v;
  const n = Number(d.toFixed(spec.decimals));
  if (spec.unit === "usd")
    return `$${n.toLocaleString("en-US", { maximumFractionDigits: spec.decimals })}`;
  if (spec.unit === "percent") return `${n}%`;
  return `${n}${spec.suffix ? ` ${spec.suffix}` : ""}`;
}
