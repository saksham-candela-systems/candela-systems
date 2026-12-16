/**
 * src/lib/quickQuoteExtraction.ts
 *
 * The Quick Quote extraction loop, kept free of server and SDK imports so it
 * can be tested with a fake model call:
 *
 * - every reply is classified (empty, truncated, invalid JSON, schema errors);
 * - a truncated reply is retried with a larger, bounded output budget;
 * - a reply with bad JSON or schema errors is retried with focused feedback
 *   (never the identical request);
 * - safe diagnostics are recorded: stop reason, token usage and validation
 *   issue paths/messages — never the request or reply text.
 *
 * Validation stays strict: nothing is dropped, coerced or zero-filled to make
 * a reply pass.
 */

import type { z } from "zod";

export type ExtractionFailureKind =
  | "truncated"
  | "invalid_json"
  | "schema"
  | "empty"
  | "api";

export type ValidationIssue = { path: string; message: string };

export type ModelReply = {
  text: string;
  stopReason: string | null;
  usage?: { input_tokens?: number; output_tokens?: number } | null;
};

export type ReplyOutcome<T> =
  | { kind: "ok"; data: T }
  | { kind: "empty" }
  | { kind: "truncated" }
  | { kind: "invalid_json"; error: string }
  | { kind: "schema"; issues: ValidationIssue[] };

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

/** What the user sees for each kind of failure. Drafts are always kept. */
export const EXTRACTION_FAILURE_MESSAGE: Record<ExtractionFailureKind, string> =
  {
    truncated:
      "Lumen's answer was cut off before it finished, even after retrying with more room. Your request and edits are kept — try again, or split a very long request into parts.",
    invalid_json:
      "Lumen's answer couldn't be read (it wasn't valid data). Your request and edits are kept — try again.",
    schema:
      "Lumen's answer didn't match the expected format, even after it was told what to fix. Your request and edits are kept — try again, or fill in the review by hand.",
    empty:
      "Lumen returned an empty answer. Your request and edits are kept — try again.",
    api: "Lumen couldn't be reached. Your request and edits are kept — try again in a moment.",
  };

const MIN_BUDGET = 3000;
const PER_LINE_BUDGET = 350;
const BASE_BUDGET = 1500;
/** Non-streaming requests above ~21k output tokens are refused by the SDK. */
export const MAX_OUTPUT_BUDGET = 20000;

/** Fixture lines to plan for: the draft's lines, or the request's rows. */
export function expectedLineCount(
  request: string,
  currentLines: number,
): number {
  const rows = request
    .split(/\r?\n/)
    .filter((l) => /\d/.test(l) && l.trim().length > 0).length;
  return Math.max(1, currentLines, rows);
}

/** Output tokens for a first attempt, sized to the number of lines. */
export function outputBudget(lines: number): number {
  return Math.min(
    MAX_OUTPUT_BUDGET,
    Math.max(MIN_BUDGET, BASE_BUDGET + PER_LINE_BUDGET * lines),
  );
}

/** A larger, bounded budget after a truncated reply; null = already at max. */
export function retryBudget(previous: number): number | null {
  if (previous >= MAX_OUTPUT_BUDGET) return null;
  return Math.min(MAX_OUTPUT_BUDGET, previous * 2);
}

function stripFence(text: string): string {
  return text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "").trim();
}

function issuesOf(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((i) => ({
    path: i.path.map(String).join(".") || "(root)",
    message: i.message,
  }));
}

/**
 * Classify one reply. A reply that stopped on max_tokens is truncated even if
 * a prefix happens to parse. Valid JSON is validated strictly; the first
 * schema failure's issues are reported.
 */
export function classifyReply<S extends z.ZodType>(
  reply: ModelReply,
  schema: S,
  extractObjects: (t: string) => string[] = () => [],
): ReplyOutcome<z.infer<S>> {
  const text = reply.text ?? "";
  if (!text.trim()) {
    return reply.stopReason === "max_tokens"
      ? { kind: "truncated" }
      : { kind: "empty" };
  }
  if (reply.stopReason === "max_tokens") return { kind: "truncated" };

  const cleaned = stripFence(text);
  const candidates = Array.from(new Set([cleaned, ...extractObjects(text)]));
  let firstSchemaIssues: ValidationIssue[] | null = null;
  let jsonError: string | null = null;
  for (const c of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(c);
    } catch (e) {
      jsonError ??= e instanceof Error ? e.message : String(e);
      continue;
    }
    const r = schema.safeParse(value);
    if (r.success) return { kind: "ok", data: r.data };
    firstSchemaIssues ??= issuesOf(r.error);
  }
  if (firstSchemaIssues) return { kind: "schema", issues: firstSchemaIssues };
  return { kind: "invalid_json", error: jsonError ?? "no JSON object found" };
}

/** A short, focused correction for the next attempt. */
export function correctiveFeedback(
  outcome:
    | { kind: "invalid_json"; error: string }
    | { kind: "schema"; issues: ValidationIssue[] },
): string {
  if (outcome.kind === "invalid_json") {
    return `Your previous reply was not valid JSON (${outcome.error.slice(0, 200)}). Reply again with ONLY the complete JSON object described in the instructions — no prose, no code fences.`;
  }
  const list = outcome.issues
    .slice(0, 15)
    .map((i) => `- ${i.path}: ${i.message}`)
    .join("\n");
  return `Your previous reply failed validation:\n${list}\nFix ONLY these problems and reply with the complete corrected JSON object. Keep every other value exactly as it was — do not drop lines or costs, do not add keys that aren't in the instructions, and never replace a stated amount with 0 or null to make it pass.`;
}

export type AttemptDiagnostic = {
  attempt: number;
  maxTokens: number;
  outcome: ReplyOutcome<unknown>["kind"] | "api";
  stopReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  replyChars: number;
  issues?: ValidationIssue[];
  jsonError?: string;
  apiStatus?: number | null;
  apiError?: string;
};

export type ExtractionRun<T> =
  | { ok: true; data: T; attempts: AttemptDiagnostic[] }
  | {
      ok: false;
      kind: ExtractionFailureKind;
      /** Set for account problems the user must hear about verbatim. */
      message: string;
      attempts: AttemptDiagnostic[];
    };

export type RunOptions<S extends z.ZodType> = {
  call: (messages: ChatMessage[], maxTokens: number) => Promise<ModelReply>;
  userContent: string;
  schema: S;
  extractObjects?: (t: string) => string[];
  expectedLines: number;
  maxAttempts?: number;
  log?: (d: AttemptDiagnostic) => void;
};

/** API errors that a retry can't fix, with what to tell the user. */
function fatalApiMessage(msg: string, status: number | null): string | null {
  if (/credit balance|billing/i.test(msg))
    return "Lumen's AI account is out of credit, so requests can't be read right now. Ask your workspace admin to top up the AI account. You can still fill in the review by hand and save the draft.";
  if (status === 401 || status === 403)
    return "Lumen's AI key was rejected. Ask your workspace admin to check the AI configuration. You can still fill in the review by hand and save the draft.";
  return null;
}

export async function runExtraction<S extends z.ZodType>(
  opts: RunOptions<S>,
): Promise<ExtractionRun<z.infer<S>>> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const attempts: AttemptDiagnostic[] = [];
  const record = (d: AttemptDiagnostic) => {
    attempts.push(d);
    opts.log?.(d);
  };
  let maxTokens = outputBudget(opts.expectedLines);
  let messages: ChatMessage[] = [{ role: "user", content: opts.userContent }];
  let lastKind: ExtractionFailureKind = "api";
  let lastMessage = EXTRACTION_FAILURE_MESSAGE.api;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let reply: ModelReply;
    try {
      reply = await opts.call(messages, maxTokens);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const status = (e as { status?: number } | null)?.status ?? null;
      record({
        attempt,
        maxTokens,
        outcome: "api",
        stopReason: null,
        inputTokens: null,
        outputTokens: null,
        replyChars: 0,
        apiStatus: status,
        apiError: msg.slice(0, 200),
      });
      lastKind = "api";
      const fatal = fatalApiMessage(msg, status);
      if (fatal) return { ok: false, kind: "api", message: fatal, attempts };
      lastMessage = /rate|overload/i.test(msg)
        ? "Lumen is busy right now. Your request and edits are kept — try again in a moment."
        : EXTRACTION_FAILURE_MESSAGE.api;
      continue;
    }

    const outcome = classifyReply(reply, opts.schema, opts.extractObjects);
    record({
      attempt,
      maxTokens,
      outcome: outcome.kind,
      stopReason: reply.stopReason,
      inputTokens: reply.usage?.input_tokens ?? null,
      outputTokens: reply.usage?.output_tokens ?? null,
      replyChars: reply.text.length,
      ...(outcome.kind === "schema" ? { issues: outcome.issues } : {}),
      ...(outcome.kind === "invalid_json"
        ? { jsonError: outcome.error.slice(0, 200) }
        : {}),
    });
    if (outcome.kind === "ok")
      return { ok: true, data: outcome.data, attempts };

    lastKind = outcome.kind;
    lastMessage = EXTRACTION_FAILURE_MESSAGE[outcome.kind];
    if (outcome.kind === "truncated") {
      const next = retryBudget(maxTokens);
      if (next === null) break;
      maxTokens = next;
      // Same conversation, more room: the cut-off reply is not replayed.
    } else if (outcome.kind === "invalid_json" || outcome.kind === "schema") {
      messages = [
        { role: "user", content: opts.userContent },
        { role: "assistant", content: reply.text.trim() },
        { role: "user", content: correctiveFeedback(outcome) },
      ];
    }
    // empty: retry as is.
  }
  return { ok: false, kind: lastKind, message: lastMessage, attempts };
}
