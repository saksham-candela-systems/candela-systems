/**
 * Drawing takeoff — what can go wrong talking to the AI provider, and what to
 * do about it. Pure and isomorphic: the server classifies, the page renders
 * the same structure.
 *
 * The rule that matters: a CONFIGURATION error (no key, key rejected, no
 * access, model retired, billing) is the same for every page of every drawing,
 * so it stops the run at once. Retrying it per page only re-sends the PDF to
 * get the same answer — which is what produced 48 identical 404s.
 */

export type TakeoffStageKey =
  | "takeoff_index"
  | "takeoff_legend"
  | "takeoff_plan"
  | "takeoff_devices";

export const TAKEOFF_STAGE_KEYS: readonly TakeoffStageKey[] = [
  "takeoff_index",
  "takeoff_legend",
  "takeoff_plan",
  "takeoff_devices",
];

export const TAKEOFF_STAGE_LABEL: Record<TakeoffStageKey, string> = {
  takeoff_index: "Sheet index",
  takeoff_legend: "Legends & schedules",
  takeoff_plan: "Plan counts",
  takeoff_devices: "Selected-system devices",
};

/**
 * Retired models and their same-tier replacement, verified against the
 * provider's Models API and a PDF request before being listed here. Used ONLY
 * to offer/perform a targeted model update — never to change an unrelated
 * model choice.
 */
export const RETIRED_MODEL_REPLACEMENTS: Record<string, string> = {
  "claude-sonnet-4-5": "claude-sonnet-5-5",
};

export type TakeoffErrorCategory =
  | "key_missing"
  | "auth_rejected"
  | "permission_denied"
  | "model_unavailable"
  | "billing"
  | "rate_limited"
  | "overloaded"
  | "timeout"
  | "provider_error"
  | "document_rejected"
  | "malformed_output"
  | "truncated_output"
  | "unknown";

export type TakeoffErrorScope =
  | "configuration"
  | "document"
  | "transient"
  | "output";

export type TakeoffErrorInfo = {
  category: TakeoffErrorCategory;
  scope: TakeoffErrorScope;
  retryable: boolean;
  /** Safe, plain-English sentence. Never contains the key or a raw payload. */
  message: string;
  status: number | null;
  requestId: string | null;
  stage: TakeoffStageKey | null;
  model: string | null;
  attempts: number;
  /** Seconds the provider asked us to wait, when it said. */
  retryAfterSec: number | null;
  at: string;
};

export const CATEGORY_LABEL: Record<TakeoffErrorCategory, string> = {
  key_missing: "AI key missing",
  auth_rejected: "AI key rejected",
  permission_denied: "No access to this model",
  model_unavailable: "Model unavailable or retired",
  billing: "Billing or account restriction",
  rate_limited: "Rate limited",
  overloaded: "Provider overloaded",
  timeout: "Request timed out",
  provider_error: "Provider error",
  document_rejected: "Drawing rejected",
  malformed_output: "Unusable AI reply",
  truncated_output: "AI reply cut off",
  unknown: "Unexpected error",
};

/** What the person should do next, by category. */
export const CATEGORY_ACTION: Record<
  TakeoffErrorCategory,
  | "update_model"
  | "check_credentials"
  | "retry_later"
  | "retry_sheet"
  | "contact_support"
> = {
  key_missing: "check_credentials",
  auth_rejected: "check_credentials",
  permission_denied: "check_credentials",
  model_unavailable: "update_model",
  billing: "check_credentials",
  rate_limited: "retry_later",
  overloaded: "retry_later",
  timeout: "retry_later",
  provider_error: "retry_later",
  document_rejected: "retry_sheet",
  malformed_output: "retry_sheet",
  truncated_output: "retry_sheet",
  unknown: "retry_later",
};

const SCOPE: Record<TakeoffErrorCategory, TakeoffErrorScope> = {
  key_missing: "configuration",
  auth_rejected: "configuration",
  permission_denied: "configuration",
  model_unavailable: "configuration",
  billing: "configuration",
  rate_limited: "transient",
  overloaded: "transient",
  timeout: "transient",
  provider_error: "transient",
  document_rejected: "document",
  malformed_output: "output",
  truncated_output: "output",
  unknown: "transient",
};

export function isFatalScope(scope: TakeoffErrorScope): boolean {
  return scope === "configuration";
}

type ProviderErrorLike = {
  status?: number | null;
  message?: string;
  name?: string;
  /** Anthropic SDK: parsed error body. */
  error?: { type?: string; error?: { type?: string; message?: string } } | null;
  headers?: Headers | Record<string, string | null | undefined> | null;
  requestID?: string | null;
  request_id?: string | null;
};

function header(h: ProviderErrorLike["headers"], name: string): string | null {
  if (!h) return null;
  if (typeof (h as Headers).get === "function") return (h as Headers).get(name);
  const rec = h as Record<string, string | null | undefined>;
  return rec[name] ?? rec[name.toLowerCase()] ?? null;
}

function providerType(e: ProviderErrorLike): string | null {
  return e.error?.error?.type ?? e.error?.type ?? null;
}

function providerMessage(e: ProviderErrorLike): string {
  return e.error?.error?.message ?? e.message ?? "";
}

export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n;
  const when = Date.parse(value);
  if (Number.isFinite(when)) return Math.max(0, (when - Date.now()) / 1000);
  return null;
}

function categoryOf(e: ProviderErrorLike): TakeoffErrorCategory {
  const status = e.status ?? null;
  const type = providerType(e);
  const msg = providerMessage(e).toLowerCase();
  const name = (e.name ?? "").toLowerCase();

  if (name.includes("timeout") || /timed? ?out/.test(msg)) return "timeout";
  if (
    status === null &&
    (name.includes("connection") || /fetch failed|econn|network/.test(msg))
  )
    return "provider_error";
  if (status === 401 || type === "authentication_error") return "auth_rejected";
  if (status === 402 || /credit balance|billing|payment/.test(msg))
    return "billing";
  if (status === 403 || type === "permission_error") return "permission_denied";
  if (
    status === 404 ||
    type === "not_found_error" ||
    /model: .* (was )?not found|retired|deprecated model/.test(msg)
  )
    return "model_unavailable";
  if (status === 429 || type === "rate_limit_error") return "rate_limited";
  if (status === 529 || type === "overloaded_error") return "overloaded";
  if (status === 408 || status === 504) return "timeout";
  if (status !== null && status >= 500) return "provider_error";
  if (
    status === 400 ||
    status === 413 ||
    status === 422 ||
    type === "invalid_request_error"
  ) {
    if (/model/.test(msg) && /not (found|supported|available)/.test(msg))
      return "model_unavailable";
    return "document_rejected";
  }
  return "unknown";
}

function safeMessage(
  category: TakeoffErrorCategory,
  model: string | null,
  e: ProviderErrorLike,
): string {
  const m = model ? `“${model}”` : "the configured model";
  switch (category) {
    case "key_missing":
      return "No AI key is configured for this workspace, so the drawings cannot be read.";
    case "auth_rejected":
      return "The AI provider rejected the workspace API key (401). Check the key in the platform AI configuration.";
    case "permission_denied":
      return `The AI provider denied access to ${m} (403). Check the account's permissions and model access.`;
    case "model_unavailable": {
      const retired = /retired on (\d{4}-\d{2}-\d{2})/i.exec(
        providerMessage(e),
      );
      return retired
        ? `The configured AI model ${m} was retired on ${retired[1]} and is no longer available.`
        : `The configured AI model ${m} is not available to this account.`;
    }
    case "billing":
      return "The AI provider refused the request because of a billing or account restriction (for example, no remaining credit).";
    case "rate_limited":
      return "The AI provider is rate-limiting requests.";
    case "overloaded":
      return "The AI provider is temporarily overloaded.";
    case "timeout":
      return "The AI request timed out.";
    case "provider_error":
      return "The AI provider had a temporary error.";
    case "document_rejected":
      return "The AI provider could not process this drawing page.";
    case "malformed_output":
      return "The AI reply could not be used (not valid JSON or wrong structure).";
    case "truncated_output":
      return "The AI reply was cut off before it finished.";
    default:
      return "Unexpected error while reading the drawing.";
  }
}

export function classifyProviderError(
  err: unknown,
  ctx: {
    stage?: TakeoffStageKey | null;
    model?: string | null;
    attempts?: number;
  } = {},
): TakeoffErrorInfo {
  const e = (err ?? {}) as ProviderErrorLike;
  const category = categoryOf(e);
  const scope = SCOPE[category];
  return {
    category,
    scope,
    retryable: scope === "transient",
    message: safeMessage(category, ctx.model ?? null, e),
    status: typeof e.status === "number" ? e.status : null,
    requestId:
      e.requestID ?? e.request_id ?? header(e.headers, "request-id") ?? null,
    stage: ctx.stage ?? null,
    model: ctx.model ?? null,
    attempts: ctx.attempts ?? 1,
    retryAfterSec: parseRetryAfter(header(e.headers, "retry-after")),
    at: new Date().toISOString(),
  };
}

export function makeErrorInfo(
  category: TakeoffErrorCategory,
  ctx: {
    stage?: TakeoffStageKey | null;
    model?: string | null;
    attempts?: number;
    message?: string;
  } = {},
): TakeoffErrorInfo {
  const scope = SCOPE[category];
  return {
    category,
    scope,
    retryable: scope === "transient" || scope === "output",
    message: ctx.message ?? safeMessage(category, ctx.model ?? null, {}),
    status: null,
    requestId: null,
    stage: ctx.stage ?? null,
    model: ctx.model ?? null,
    attempts: ctx.attempts ?? 1,
    retryAfterSec: null,
    at: new Date().toISOString(),
  };
}

// ─── retry budget ───────────────────────────────────────────────────────────

/**
 * One budget for every AI call a unit of work makes, shared by transport
 * retries and corrective output retries. The SDK's own retries are switched
 * off, so these numbers are the real ones.
 */
export const RETRY_POLICY = {
  /** Max provider calls one stage call may make (transport + corrective). */
  maxCallsPerStageCall: 4,
  /** Of those, at most this many are corrective (bad JSON / truncated). */
  maxCorrective: 2,
  /** Max calls a sheet/chunk may consume across pipeline re-attempts. */
  maxCallsPerUnit: 6,
  baseDelayMs: 2_000,
  maxDelayMs: 30_000,
  /** Never wait longer than this for a provider's Retry-After. */
  maxRetryAfterMs: 60_000,
} as const;
/** Longer than four 180-second requests plus three capped backoffs. */
export const TAKEOFF_LOCK_MS = 20 * 60_000;

/** Exponential backoff with full jitter, honouring Retry-After when given. */
export function retryDelayMs(
  attempt: number,
  retryAfterSec: number | null,
  random: () => number = Math.random,
): number {
  if (retryAfterSec !== null && retryAfterSec >= 0)
    return Math.min(retryAfterSec * 1000, RETRY_POLICY.maxRetryAfterMs);
  const cap = Math.min(
    RETRY_POLICY.baseDelayMs * 2 ** Math.max(0, attempt - 1),
    RETRY_POLICY.maxDelayMs,
  );
  return Math.round(cap / 2 + random() * (cap / 2));
}

export function parseErrorInfo(
  raw: string | null | undefined,
): TakeoffErrorInfo | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as TakeoffErrorInfo;
    return v && typeof v.category === "string" ? v : null;
  } catch {
    return null;
  }
}
