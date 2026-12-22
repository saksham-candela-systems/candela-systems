/**
 * Server-only model calls for drawing takeoff.
 *
 * - The API key stays on the server (platform-injected AIS_ANTHROPIC_API_KEY);
 *   it is never logged, returned or shown.
 * - Prompts and models come from the configurable prompt system (`loadPrompt`).
 * - The drawing PDF is attached as a document block with prompt caching.
 * - Errors are classified into structured `TakeoffErrorInfo`
 *   (`@/lib/takeoff/aiErrors`). Configuration errors (key, access, retired
 *   model, billing) are NOT retried — they stop the run. Transient errors are
 *   retried with exponential backoff + jitter + Retry-After. Malformed or
 *   truncated replies get a bounded number of corrective retries.
 * - The SDK's own retries are OFF (`maxRetries: 0`): every provider call is
 *   counted against one budget (`RETRY_POLICY`), so the layers can't multiply.
 * - `checkTakeoffAi` validates the effective configuration of all three
 *   stages (Models API + a tiny PDF Messages request) before drawings are
 *   sent. There is NO demo fallback.
 */
import type { z } from "zod";
import {
  classifyProviderError,
  isFatalScope,
  makeErrorInfo,
  RETIRED_MODEL_REPLACEMENTS,
  RETRY_POLICY,
  retryDelayMs,
  TAKEOFF_STAGE_KEYS,
  TAKEOFF_STAGE_LABEL,
  type TakeoffErrorInfo,
  type TakeoffStageKey,
} from "@/lib/takeoff/aiErrors";
import { extractJson } from "@/lib/takeoff/aiSchemas";

export class TakeoffAiError extends Error {
  constructor(readonly info: TakeoffErrorInfo) {
    super(info.message);
    this.name = "TakeoffAiError";
  }
  get retryable() {
    return this.info.retryable;
  }
  get fatal() {
    return isFatalScope(this.info.scope);
  }
  /** Provider calls this error consumed. */
  get attempts() {
    return this.info.attempts;
  }
}

/**
 * Limits on the UPLOADED set. Model requests never carry the whole set: the
 * index and legend stages attach page subsets and the plan stage attaches
 * tiles, so these only bound storage/parsing, not request size.
 */
export const MAX_PDF_BYTES = 300 * 1024 * 1024;
export const MAX_PDF_PAGES = 1500;
const REQUEST_TIMEOUT_MS = 180_000;

function apiKey(): string | null {
  if (typeof process === "undefined") return null;
  return process.env.AIS_ANTHROPIC_API_KEY || null;
}

/** Key PRESENCE only. Never treat this as "AI ready" — see `checkTakeoffAi`. */
export function aiKeyPresent(): boolean {
  return Boolean(apiKey());
}

export type StageConfig = {
  key: TakeoffStageKey;
  label: string;
  model: string;
  maxTokens: number;
  source: "default" | "saved_override";
  promptHash: string;
  /** Known-retired model and its verified replacement, if any. */
  retiredReplacement: string | null;
};

export async function stageConfig(key: TakeoffStageKey): Promise<StageConfig> {
  const { loadPrompt } = await import("@/services/ai/promptLoader");
  const p = await loadPrompt(key);
  const { createHash } = await import("node:crypto");
  return {
    key,
    label: TAKEOFF_STAGE_LABEL[key],
    model: p.model,
    maxTokens: p.maxTokens,
    source: p.source,
    promptHash: createHash("sha256")
      .update(`${p.model}|${p.maxTokens}|${p.content}`)
      .digest("hex")
      .slice(0, 16),
    retiredReplacement: RETIRED_MODEL_REPLACEMENTS[p.model] ?? null,
  };
}

export async function allStageConfigs(): Promise<StageConfig[]> {
  const configs: StageConfig[] = [];
  for (const key of TAKEOFF_STAGE_KEYS) configs.push(await stageConfig(key));
  return configs;
}

/** Kept for callers that only need the cache fingerprint. */
export async function promptFingerprint(key: TakeoffStageKey) {
  const { loadPrompt } = await import("@/services/ai/promptLoader");
  const prompt = await loadPrompt(key);
  const { createHash } = await import("node:crypto");
  return {
    model: prompt.model,
    hash: createHash("sha256")
      .update(`${prompt.model}|${prompt.maxTokens}|${prompt.content}`)
      .digest("hex")
      .slice(0, 16),
    prompt,
  };
}

export type StageCall<T> = {
  promptKey: TakeoffStageKey;
  pdfBase64: string;
  instruction: string;
  schema: z.ZodType<T>;
  refId: string;
  /** Max provider calls this call may make (shared unit budget). */
  budget?: number;
  /** Per-request timeout; capped by the task's remaining time budget. */
  timeoutMs?: number;
  /** Same immutable prompt snapshot used for the cache key and provenance. */
  prompt?: import("@/services/ai/promptLoader").LoadedPrompt;
  /**
   * Absolute deadline (epoch ms) for the WHOLE call: every request timeout
   * and every backoff is recomputed from what remains, so sequential
   * requests can never exceed the task budget.
   */
  deadlineAt?: number;
  /** Cancels the in-flight request and any pending backoff. */
  signal?: AbortSignal;
  /**
   * Longest transport backoff slept INSIDE this call. A longer one (or any,
   * with 0) ends the call with the retryable error instead, so a scheduled
   * task returns to a timed waiting state and frees its queue slot.
   */
  inlineBackoffMaxMs?: number;
};

/** Below this remaining time no new provider request is started. */
export const MIN_REQUEST_MS = 5_000;

let nowImpl: () => number = () => Date.now();
/** Test hook: fake clock for deadline checks. */
export function __setNowForTests(fn: () => number) {
  nowImpl = fn;
}

/**
 * Process-wide bound on concurrent provider requests, shared by every reader
 * path (package reader and stage pipeline), so parallel page tasks can't
 * multiply into provider overload / connection resets. Configured once by
 * TAKEOFF_AI_CONCURRENCY (see aiConcurrency.ts; default 4, max 10). This is
 * per PROCESS — replicas do not share it.
 */
export { DEFAULT_AI_CONCURRENCY as PROVIDER_CONCURRENCY } from "./aiConcurrency";
import { aiConcurrency } from "./aiConcurrency";
let active = 0;
/**
 * After a provider throttle (429 / overloaded with Retry-After) no request
 * of this process starts before this time, so waiting tasks don't burst.
 */
let cooldownUntil = 0;
export function providerCooldownUntil() {
  return cooldownUntil;
}
export function __resetProviderStateForTests() {
  cooldownUntil = 0;
}
const queue: (() => void)[] = [];
class SlotWaitError extends Error {}
/**
 * Acquire a provider slot, giving up at the deadline or on cancellation
 * (the waiter leaves the queue, so no slot leaks).
 */
async function acquireProviderSlot(opts: {
  deadlineAt?: number;
  signal?: AbortSignal;
}): Promise<void> {
  if (opts.signal?.aborted)
    throw new SlotWaitError("Cancelled while waiting for a provider slot.");
  if (active < aiConcurrency()) {
    active++;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const waiter = () => {
      cleanup();
      active++;
      resolve();
    };
    const fail = (why: string) => {
      const i = queue.indexOf(waiter);
      if (i >= 0) queue.splice(i, 1);
      cleanup();
      reject(new SlotWaitError(why));
    };
    function onAbort() {
      fail("Cancelled while waiting for a provider slot.");
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.deadlineAt !== undefined) {
      const wait = opts.deadlineAt - nowImpl() - MIN_REQUEST_MS;
      const why = "Task time budget used up while waiting for a provider slot.";
      if (wait <= 0) return fail(why);
      timer = setTimeout(() => fail(why), wait);
    }
    queue.push(waiter);
  });
}
async function withProviderSlot<T>(
  fn: () => Promise<T>,
  opts: { deadlineAt?: number; signal?: AbortSignal } = {},
): Promise<T> {
  await acquireProviderSlot(opts);
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}
export function providerSlotsInUse() {
  return { active, queued: queue.length, limit: aiConcurrency() };
}

type Sleep = (ms: number) => Promise<void>;
let sleepImpl: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Test hook: make backoff instantaneous. */
export function __setSleepForTests(fn: Sleep) {
  sleepImpl = fn;
}

type MessagesClient = {
  messages: {
    create: (
      body: Record<string, unknown>,
      options?: { timeout?: number; signal?: AbortSignal },
    ) => Promise<{
      content: { type: string; text?: string }[];
      stop_reason: string | null;
      _request_id?: string | null;
    }>;
  };
  models?: { retrieve: (id: string) => Promise<{ id: string }> };
};

let clientFactory: (
  refId: string,
  timeoutMs?: number,
) => Promise<MessagesClient> = async (refId, timeoutMs) => {
  const { createAnthropicClient } = await import("@/server/httpLog");
  return (await createAnthropicClient(
    apiKey() as string,
    { module: "drawing-takeoff", refId },
    {
      maxRetries: 0,
      timeoutMs:
        refId === "ai-config-check"
          ? 30_000
          : Math.min(timeoutMs ?? REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS),
    },
  )) as unknown as MessagesClient;
};
/** Test hook: inject a mocked provider. */
export function __setClientFactoryForTests(
  fn: (refId: string, timeoutMs?: number) => Promise<MessagesClient>,
) {
  clientFactory = fn;
}

/**
 * One validated stage call within a call budget. Transport failures back off;
 * a schema/JSON failure is retried with the error fed back; a truncated reply
 * is retried with a larger output budget. Configuration errors throw at once.
 */
export async function callStage<T>(call: StageCall<T>): Promise<{
  data: T;
  model: string;
  attempts: number;
  requestId: string | null;
}> {
  const { loadPrompt } = await import("@/services/ai/promptLoader");
  const prompt = call.prompt ?? (await loadPrompt(call.promptKey));
  const ctx = { stage: call.promptKey, model: prompt.model };
  if (!apiKey()) {
    throw new TakeoffAiError(
      makeErrorInfo("key_missing", { ...ctx, attempts: 0 }),
    );
  }
  const client = await clientFactory(call.refId, call.timeoutMs);

  const maxCalls = Math.max(
    1,
    Math.min(
      call.budget ?? RETRY_POLICY.maxCallsPerStageCall,
      RETRY_POLICY.maxCallsPerStageCall,
    ),
  );
  let maxTokens = prompt.maxTokens;
  let feedback: string | null = null;
  let corrective = 0;
  let calls = 0;
  /** Cooldown this call has already waited out. */
  let coveredUntil = 0;
  let lastError: TakeoffErrorInfo | null = null;

  const deadlineError = (why: string) =>
    new TakeoffAiError({
      ...(lastError ?? makeErrorInfo("timeout", { ...ctx, attempts: calls })),
      attempts: calls,
      message: `${why}${lastError ? ` Last error: ${lastError.message}` : ""}`,
    });
  const remaining = () =>
    call.deadlineAt === undefined ? Infinity : call.deadlineAt - nowImpl();

  while (calls < maxCalls) {
    if (call.signal?.aborted) throw deadlineError("Cancelled.");
    // Process-wide throttle cooldown: no burst right after a 429.
    const cool = cooldownUntil > coveredUntil ? cooldownUntil - nowImpl() : 0;
    if (cool > 0) {
      if (
        (call.inlineBackoffMaxMs !== undefined &&
          cool > call.inlineBackoffMaxMs) ||
        remaining() - cool < MIN_REQUEST_MS
      )
        throw new TakeoffAiError({
          ...makeErrorInfo("rate_limited", { ...ctx, attempts: calls }),
          attempts: calls,
          retryAfterSec: Math.ceil(cool / 1000),
          message: `Provider is throttling; waiting ${Math.ceil(cool / 1000)}s before new requests.`,
        });
      await sleepImpl(cool);
      coveredUntil = cooldownUntil;
    }
    const left = remaining();
    if (left < MIN_REQUEST_MS)
      throw deadlineError(
        `Task time budget used up after ${calls} request(s); not starting another.`,
      );
    calls++;
    const reqTimeout = Math.max(
      1_000,
      Math.min(call.timeoutMs ?? REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS, left),
    );
    let res: Awaited<ReturnType<MessagesClient["messages"]["create"]>>;
    try {
      res = await withProviderSlot(
        () => {
          // Recheck right before dispatch: the slot wait may have used the time.
          if (call.signal?.aborted) throw new SlotWaitError("Cancelled.");
          if (remaining() < MIN_REQUEST_MS)
            throw new SlotWaitError(
              "Task time budget used up before the request could start.",
            );
          return client.messages.create(
            {
              model: prompt.model,
              max_tokens: maxTokens,
              system: prompt.content,
              messages: [
                {
                  role: "user",
                  content: [
                    {
                      type: "document",
                      source: {
                        type: "base64",
                        media_type: "application/pdf",
                        data: call.pdfBase64,
                      },
                      cache_control: { type: "ephemeral" },
                    },
                    {
                      type: "text",
                      text: feedback
                        ? `${call.instruction}\n\nYour previous reply was rejected: ${feedback}\nReturn corrected JSON only.`
                        : call.instruction,
                    },
                  ],
                },
              ],
            },
            {
              // Recomputed after waiting for a provider slot.
              timeout: Math.max(1_000, Math.min(reqTimeout, remaining())),
              signal: call.signal,
            },
          );
        },
        { deadlineAt: call.deadlineAt, signal: call.signal },
      );
    } catch (err) {
      if (err instanceof SlotWaitError) {
        calls--; // never dispatched
        throw deadlineError(err.message);
      }
      if (call.signal?.aborted) throw deadlineError("Cancelled.");
      lastError = classifyProviderError(err, { ...ctx, attempts: calls });
      if (
        lastError.category === "rate_limited" ||
        /overload/i.test(lastError.message)
      )
        cooldownUntil = Math.max(
          cooldownUntil,
          nowImpl() + Math.max(1, lastError.retryAfterSec ?? 5) * 1000,
        );
      if (!lastError.retryable) throw new TakeoffAiError(lastError);
      // Do not retry earlier than a long Retry-After, or hold this server
      // request open indefinitely. Leave the run resumable instead.
      if ((lastError.retryAfterSec ?? 0) * 1000 > RETRY_POLICY.maxRetryAfterMs)
        throw new TakeoffAiError(lastError);
      if (calls < maxCalls) {
        const delay = retryDelayMs(calls, lastError.retryAfterSec);
        // Scheduled tasks wait outside the queue (timed waiting state).
        if (
          call.inlineBackoffMaxMs !== undefined &&
          delay > call.inlineBackoffMaxMs
        )
          throw new TakeoffAiError(lastError);
        // A backoff that would leave no time for a useful request ends here.
        if (remaining() - delay < MIN_REQUEST_MS)
          throw deadlineError(
            `Task time budget would be exceeded by retrying after ${Math.round(delay / 1000)}s.`,
          );
        await sleepImpl(delay);
        // This call's own backoff already honoured the throttle it saw.
        coveredUntil = cooldownUntil;
      }
      continue;
    }
    const requestId = res._request_id ?? null;
    const text = res.content
      .map((b) => (b.type === "text" ? (b.text ?? "") : ""))
      .join("")
      .trim();
    const outputFailure = (
      category: "truncated_output" | "malformed_output",
      detail?: string,
    ) => {
      corrective++;
      lastError = {
        ...makeErrorInfo(category, { ...ctx, attempts: calls }),
        requestId,
        message: detail
          ? `${makeErrorInfo(category).message} (${detail})`
          : makeErrorInfo(category).message,
      };
      return corrective > RETRY_POLICY.maxCorrective;
    };
    if (res.stop_reason === "max_tokens") {
      if (outputFailure("truncated_output")) break;
      maxTokens = Math.max(
        prompt.maxTokens,
        Math.min(Math.round(maxTokens * 1.5), 20_000),
      );
      continue;
    }
    let parsed: unknown;
    try {
      parsed = extractJson(text);
    } catch (err) {
      feedback = `invalid JSON (${err instanceof Error ? err.message : "parse error"})`;
      if (outputFailure("malformed_output", "not valid JSON")) break;
      continue;
    }
    const result = call.schema.safeParse(parsed);
    if (!result.success) {
      feedback = result.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
      if (outputFailure("malformed_output", "wrong structure")) break;
      continue;
    }
    return {
      data: result.data,
      model: prompt.model,
      attempts: calls,
      requestId,
    };
  }
  const final: TakeoffErrorInfo = lastError ?? makeErrorInfo("unknown", ctx);
  throw new TakeoffAiError({ ...final, attempts: calls });
}

// ─── configuration check ────────────────────────────────────────────────────

export type StageCheck = StageConfig & {
  ok: boolean;
  error: TakeoffErrorInfo | null;
};

export type AiCheckResult = {
  ok: boolean;
  checkedAt: string;
  keyPresent: boolean;
  /** Worst blocking error across stages, if any. */
  error: TakeoffErrorInfo | null;
  stages: StageCheck[];
  smokeTest: { model: string; ok: boolean; requestId: string | null } | null;
};

const CHECK_OK_TTL_MS = 15 * 60_000;
const CHECK_FAIL_TTL_MS = 30_000;
let lastCheck: { key: string; at: number; result: AiCheckResult } | null = null;

export function invalidateAiCheck() {
  lastCheck = null;
}

/**
 * Validate the effective model of every takeoff stage: the Models API says
 * whether each model exists for this key, then one tiny PDF Messages request
 * per distinct model proves the real request format works. Cached briefly so
 * the pipeline can call it before every unit without cost.
 */
export async function checkTakeoffAi(
  opts: { force?: boolean } = {},
): Promise<AiCheckResult> {
  const stages = await allStageConfigs();
  const { createHash } = await import("node:crypto");
  const fp = createHash("sha256")
    .update(apiKey() ?? "")
    .update(stages.map((s) => `${s.key}:${s.promptHash}`).join("|"))
    .digest("hex");
  if (!opts.force && lastCheck && lastCheck.key === fp) {
    const ttl = lastCheck.result.ok ? CHECK_OK_TTL_MS : CHECK_FAIL_TTL_MS;
    if (Date.now() - lastCheck.at < ttl) return lastCheck.result;
  }
  const result = await runCheck(stages);
  lastCheck = { key: fp, at: Date.now(), result };
  return result;
}

async function runCheck(stages: StageConfig[]): Promise<AiCheckResult> {
  const checkedAt = new Date().toISOString();
  if (!apiKey()) {
    const error = makeErrorInfo("key_missing", { attempts: 0 });
    return {
      ok: false,
      checkedAt,
      keyPresent: false,
      error,
      stages: stages.map((s) => ({
        ...s,
        ok: false,
        error: { ...error, stage: s.key },
      })),
      smokeTest: null,
    };
  }
  const client = await clientFactory("ai-config-check");
  const byModel = new Map<string, TakeoffErrorInfo | null>();
  let smokeTest: AiCheckResult["smokeTest"] = null;
  for (const model of [...new Set(stages.map((s) => s.model))]) {
    const stage = stages.find((s) => s.model === model)?.key ?? null;
    let err: TakeoffErrorInfo | null = null;
    try {
      if (client.models) await client.models.retrieve(model);
    } catch (e) {
      err = classifyProviderError(e, { stage, model });
    }
    if (!err) {
      try {
        const { buildSmokePdf, SMOKE_SHEET_LABEL } = await import(
          "@/lib/takeoff/smokePdf"
        );
        const res = await client.messages.create({
          model,
          max_tokens: 1024,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "document",
                  source: {
                    type: "base64",
                    media_type: "application/pdf",
                    data: Buffer.from(buildSmokePdf()).toString("base64"),
                  },
                },
                {
                  type: "text",
                  text: 'What is the sheet number on this drawing? Reply with JSON only: {"sheet":"…"}',
                },
              ],
            },
          ],
        });
        const text = res.content
          .filter((b) => b.type === "text")
          .map((b) => b.text ?? "")
          .join("");
        let sheet: unknown;
        try {
          sheet = (extractJson(text) as { sheet?: unknown }).sheet;
        } catch {
          sheet = null;
        }
        if (res.stop_reason === "max_tokens" || sheet !== SMOKE_SHEET_LABEL) {
          err = {
            ...makeErrorInfo("malformed_output", {
              stage,
              model,
              message:
                "The PDF connection check did not read the test sheet correctly. No drawing was submitted.",
            }),
            requestId: res._request_id ?? null,
          };
        }
        smokeTest = { model, ok: !err, requestId: res._request_id ?? null };
      } catch (e) {
        err = classifyProviderError(e, { stage, model });
        smokeTest = { model, ok: false, requestId: err.requestId };
      }
    }
    byModel.set(model, err);
  }
  const checked = stages.map((s) => {
    const e = byModel.get(s.model) ?? null;
    return { ...s, ok: !e, error: e ? { ...e, stage: s.key } : null };
  });
  const firstErr = checked.find((s) => s.error)?.error ?? null;
  return {
    ok: !firstErr,
    checkedAt,
    keyPresent: true,
    error: firstErr,
    stages: checked,
    smokeTest,
  };
}
