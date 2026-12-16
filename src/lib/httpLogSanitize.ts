/**
 * Redaction and size limits for HTTP logs.
 *
 * Pure and dependency-free so it can be tested without a network or a
 * database. Everything that reaches `http_logs` passes through here FIRST —
 * the logger never stores a header, URL or body it has not sanitized.
 *
 * Rules:
 * - Headers: Authorization, Cookie, Set-Cookie, x-api-key and anything whose
 *   name looks like a credential are replaced with `[REDACTED]`.
 * - URLs: query parameters whose name looks like a credential are redacted;
 *   embedded `user:password@` credentials are removed.
 * - JSON bodies: any key that looks like a credential is redacted at any
 *   depth, including inside arrays. Non-JSON text bodies get the same
 *   treatment for `key=value` pairs (form-encoded bodies).
 * - Bodies are capped at `MAX_LOGGED_BODY_CHARS` and flagged as truncated.
 */

export const REDACTED = "[REDACTED]";
export const MAX_LOGGED_BODY_CHARS = 32 * 1024;
export const TRUNCATION_MARKER = "\n…[truncated]";

/**
 * A name is sensitive when it CONTAINS one of these (case-insensitive,
 * ignoring `-` and `_`). Deliberately broad: logging a redacted field that
 * was harmless costs nothing, logging a live token costs everything.
 */
const SENSITIVE_PARTS = [
  "authorization",
  "cookie",
  "apikey",
  "token",
  "secret",
  "password",
  "passwd",
  "credential",
  "signature",
  "privatekey",
  "sessionid",
  "accesskey",
  "clientsecret",
];

/** Exact names too short or generic to match by substring. */
const SENSITIVE_EXACT = new Set(["key", "auth", "sig", "pwd", "jwt", "otp"]);

/**
 * Token COUNTS, not tokens: `max_tokens`, `input_tokens`, `output_tokens`…
 * Claude's requests and usage figures are full of them, and masking them
 * would hide exactly what someone opens a log to check.
 */
const TOKEN_COUNT =
  /^(max|input|output|total|prompt|completion|cache\w*|budget)tokens?(count)?$/;

export function isSensitiveName(name: string): boolean {
  const n = name.toLowerCase().replace(/[-_\s]/g, "");
  if (SENSITIVE_EXACT.has(n)) return true;
  if (TOKEN_COUNT.test(n)) return false;
  return SENSITIVE_PARTS.some((p) => n.includes(p));
}

export function redactHeaders(
  headers: Iterable<[string, string]> | Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const entries: Iterable<[string, string]> =
    Symbol.iterator in Object(headers)
      ? (headers as Iterable<[string, string]>)
      : Object.entries(headers as Record<string, string>);
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    out[key] = isSensitiveName(key) ? REDACTED : String(value);
  }
  return out;
}

export function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Not absolute — redact what looks like a query string by hand.
    return raw.replace(
      /([?&])([^=&#]+)=([^&#]*)/g,
      (m, sep: string, name: string) =>
        isSensitiveName(decodeSafe(name)) ? `${sep}${name}=${REDACTED}` : m,
    );
  }
  if (url.username || url.password) {
    url.username = "";
    url.password = "";
  }
  for (const name of [...url.searchParams.keys()]) {
    if (isSensitiveName(name)) url.searchParams.set(name, REDACTED);
  }
  return url.toString();
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Deep-redacts a parsed JSON value. Returns a new value; never mutates. */
export function redactJson(value: unknown, depth = 0): unknown {
  if (depth > 40) return "[nested too deep]";
  if (Array.isArray(value)) return value.map((v) => redactJson(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveName(k) ? REDACTED : redactJson(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return redactString(value, depth);
  return value;
}

/**
 * A string can carry secrets too: APIs echo request bodies back as a JSON
 * STRING inside JSON (`"data": "{\"password\":…}"`), and free text can hold a
 * bearer token or an API key. Embedded JSON is parsed and redacted like any
 * other body; everything else goes through the text rules.
 */
function redactString(value: string, depth: number): string {
  const t = value.trim();
  if (
    t.length <= 200_000 &&
    ((t.startsWith("{") && t.endsWith("}")) ||
      (t.startsWith("[") && t.endsWith("]")))
  ) {
    try {
      return JSON.stringify(redactJson(JSON.parse(t), depth + 1));
    } catch {
      // not JSON after all — fall through
    }
  }
  return redactText(value);
}

/** Credential shapes worth masking wherever they appear, whatever the key. */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g,
  /\bsk-(ant-)?[A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

export type SanitizedBody = { text: string | null; truncated: boolean };

/**
 * Redacts and caps a text body. JSON is parsed, redacted and re-serialized
 * (pretty-printing is left to the viewer); form-encoded text has its
 * sensitive pairs redacted; anything else is kept as text.
 *
 * `alreadyTruncated` is for a body the caller could only read part of — it
 * cannot be parsed as JSON, so it is redacted as text.
 */
export function sanitizeBody(
  body: string | null | undefined,
  alreadyTruncated = false,
): SanitizedBody {
  if (body == null || body === "") return { text: null, truncated: false };
  let text = body;
  if (!alreadyTruncated) {
    try {
      text = JSON.stringify(redactJson(JSON.parse(body)));
    } catch {
      text = redactText(body);
    }
  } else {
    text = redactText(body);
  }
  if (text.length > MAX_LOGGED_BODY_CHARS) {
    return {
      text: text.slice(0, MAX_LOGGED_BODY_CHARS) + TRUNCATION_MARKER,
      truncated: true,
    };
  }
  return {
    text: alreadyTruncated ? text + TRUNCATION_MARKER : text,
    truncated: alreadyTruncated,
  };
}

/** Redacts `name=value` and `"name": "value"` pairs inside unparseable text. */
export function redactText(text: string): string {
  let out = text;
  for (const re of SECRET_VALUE_PATTERNS) {
    out = out.replace(re, (m) =>
      /^(Bearer|Basic)\s/.test(m)
        ? `${m.split(/\s+/)[0]} ${REDACTED}`
        : REDACTED,
    );
  }
  return out
    .replace(
      /"([^"\\]{1,80})"\s*:\s*"((?:[^"\\]|\\.)*)"/g,
      (m, name: string) =>
        isSensitiveName(name) ? `"${name}":"${REDACTED}"` : m,
    )
    .replace(/(^|[&\s?])([A-Za-z0-9_.-]{1,80})=([^&\s]*)/g, (m, pre, name) =>
      isSensitiveName(name) ? `${pre}${name}=${REDACTED}` : m,
    );
}

/** Describes a body that is not logged as text (binary or streamed). */
export function bodyMetadata(kind: string, details: Record<string, unknown>) {
  const parts = Object.entries(details)
    .filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => `${k}: ${v}`);
  return `[${kind} body not captured${parts.length ? ` — ${parts.join(", ")}` : ""}]`;
}

/** Content types whose bodies are safe and useful to log as text. */
export function isTextContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const ct = contentType.toLowerCase();
  if (ct.includes("event-stream")) return false;
  return (
    ct.startsWith("text/") ||
    ct.includes("json") ||
    ct.includes("xml") ||
    ct.includes("x-www-form-urlencoded") ||
    ct.includes("javascript")
  );
}

export function isStreamingContentType(contentType: string | null): boolean {
  return !!contentType && contentType.toLowerCase().includes("event-stream");
}

/** Escapes a user string so it matches LITERALLY inside an ILIKE pattern. */
export function escapeLikePattern(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
