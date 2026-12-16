/**
 * Outgoing HTTP logging.
 *
 * `loggedFetch(meta)` returns a drop-in replacement for `fetch` that behaves
 * EXACTLY like the real one — same response object, same errors, same
 * timeouts and aborts, same body for the caller to consume — and records a
 * sanitized copy of the exchange in the background.
 *
 * Design rules, each one load-bearing:
 * - **Opt-in per client, not a global patch.** Only external integrations are
 *   wrapped (the Anthropic SDK via its `fetch` option, the direct Claude call,
 *   the platform calls). Database traffic (Neon HTTP uses `fetch` too),
 *   internal app requests and static assets are therefore never logged, by
 *   construction rather than by a URL filter that could miss something.
 * - **Logging can never fail the call.** Every logging step is wrapped; the
 *   write is fire-and-forget and its errors are swallowed with a warning.
 * - **The caller's body is untouched.** The response is cloned and the clone
 *   read up to the size limit, then cancelled. Streaming (`text/event-stream`)
 *   and binary responses are not cloned at all — they are recorded as
 *   metadata, so a stream is never buffered just to be logged.
 * - **Nothing is stored unsanitized.** See `@/lib/httpLogSanitize`.
 *
 * Plain module in `src/server/` (not a service): a plain exported function
 * keeps its imports in whatever bundle imports it, and this one reaches the
 * database. Import it dynamically from server-side code only.
 */

import {
  bodyMetadata,
  isStreamingContentType,
  isTextContentType,
  MAX_LOGGED_BODY_CHARS,
  redactHeaders,
  redactUrl,
  sanitizeBody,
} from "@/lib/httpLogSanitize";

export type HttpLogMeta = {
  /** Which integration made the call, e.g. "lumen-research". */
  module: string;
  /** The record this call was about (conversation id, quote id…). */
  refId?: string | number | null;
  /** Ties several calls to one user action. Defaults to the API's request id. */
  correlationId?: string | null;
};

export type HttpLogRecord = {
  startedAt: Date;
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody: string | null;
  requestBodyTruncated: boolean;
  responseStatus: number | null;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  responseBodyTruncated: boolean;
  durationMs: number;
  errorType: string | null;
  errorMessage: string | null;
  refId: string | null;
  module: string;
  correlationId: string | null;
};

export type HttpLogSink = (record: HttpLogRecord) => Promise<void>;

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** Response headers the API uses to identify a request, in preference order. */
const REQUEST_ID_HEADERS = ["request-id", "x-request-id", "x-amzn-requestid"];

export function createLoggedFetch(
  meta: HttpLogMeta,
  deps: { baseFetch?: FetchLike; sink?: HttpLogSink } = {},
): FetchLike {
  const baseFetch: FetchLike =
    deps.baseFetch ?? ((input, init) => globalThis.fetch(input, init));
  const sink = deps.sink ?? persistHttpLog;

  return async (input, init) => {
    const startedAt = new Date();
    const t0 = performance.now();
    // Built before the call so a failure to describe the request can't stop it.
    let request: Pick<
      HttpLogRecord,
      | "method"
      | "url"
      | "requestHeaders"
      | "requestBody"
      | "requestBodyTruncated"
    > | null = null;
    try {
      request = describeRequest(input, init);
    } catch (err) {
      console.warn("[httpLog] could not describe request:", err);
    }

    const base = (): Omit<
      HttpLogRecord,
      | "responseStatus"
      | "responseHeaders"
      | "responseBody"
      | "responseBodyTruncated"
      | "durationMs"
      | "errorType"
      | "errorMessage"
    > => ({
      startedAt,
      method: request?.method ?? "GET",
      url: request?.url ?? "[unknown]",
      requestHeaders: request?.requestHeaders ?? {},
      requestBody: request?.requestBody ?? null,
      requestBodyTruncated: request?.requestBodyTruncated ?? false,
      refId: meta.refId == null ? null : String(meta.refId),
      module: meta.module,
      correlationId: meta.correlationId ?? null,
    });

    let response: Response;
    try {
      response = await baseFetch(input, init);
    } catch (err) {
      const durationMs = Math.round(performance.now() - t0);
      emit(sink, {
        ...base(),
        responseStatus: null,
        responseHeaders: null,
        responseBody: null,
        responseBodyTruncated: false,
        durationMs,
        ...classifyError(err),
      });
      throw err; // the caller sees exactly the original failure
    }

    const durationMs = Math.round(performance.now() - t0);
    try {
      const responseHeaders = redactHeaders(response.headers);
      const correlationId =
        meta.correlationId ??
        REQUEST_ID_HEADERS.map((h) => response.headers.get(h)).find(Boolean) ??
        null;
      const record = {
        ...base(),
        correlationId,
        responseStatus: response.status,
        responseHeaders,
        durationMs,
        errorType: null,
        errorMessage: null,
      };
      const contentType = response.headers.get("content-type");
      if (!response.body) {
        emit(sink, {
          ...record,
          responseBody: null,
          responseBodyTruncated: false,
        });
      } else if (
        isStreamingContentType(contentType) ||
        !isTextContentType(contentType)
      ) {
        emit(sink, {
          ...record,
          responseBody: bodyMetadata(
            isStreamingContentType(contentType) ? "Streamed" : "Binary",
            {
              "content-type": contentType,
              "content-length": response.headers.get("content-length"),
            },
          ),
          responseBodyTruncated: false,
        });
      } else {
        // Read a clone in the background; the caller keeps the original.
        const clone = response.clone();
        void readLimited(clone)
          .then(({ text, truncated }) => {
            const body = sanitizeBody(text, truncated);
            emit(sink, {
              ...record,
              responseBody: body.text,
              responseBodyTruncated: body.truncated,
            });
          })
          .catch((err) => {
            emit(sink, {
              ...record,
              responseBody: `[response body could not be read: ${errorText(err)}]`,
              responseBodyTruncated: false,
            });
          });
      }
    } catch (err) {
      console.warn("[httpLog] could not record response:", err);
    }
    return response;
  };
}

/** Convenience: a logged fetch that writes to the database. */
export function loggedFetch(meta: HttpLogMeta): FetchLike {
  return createLoggedFetch(meta);
}

/**
 * The Anthropic client every integration uses, with logging attached through
 * the SDK's own `fetch` option. Retries and timeouts are the SDK's own unless
 * the caller overrides them — each retry is a separate call and is logged as
 * one. Drawing takeoff passes `maxRetries: 0` because it runs its own bounded
 * retry budget and must not multiply it by the SDK's.
 */
export async function createAnthropicClient(
  apiKey: string,
  meta: HttpLogMeta,
  options: { maxRetries?: number; timeoutMs?: number } = {},
) {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  return new Anthropic({
    apiKey,
    fetch: loggedFetch(meta),
    ...(options.maxRetries !== undefined
      ? { maxRetries: options.maxRetries }
      : {}),
    ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
  });
}

// ─── internals ───────────────────────────────────────────────────────────────

function describeRequest(
  input: string | URL | Request,
  init?: RequestInit,
): Pick<
  HttpLogRecord,
  "method" | "url" | "requestHeaders" | "requestBody" | "requestBodyTruncated"
> {
  const isRequest = typeof Request !== "undefined" && input instanceof Request;
  const rawUrl = isRequest
    ? (input as Request).url
    : input instanceof URL
      ? input.toString()
      : String(input);
  const method = (
    init?.method ?? (isRequest ? (input as Request).method : "GET")
  ).toUpperCase();
  const headers = new Headers(
    init?.headers ?? (isRequest ? (input as Request).headers : undefined),
  );
  const requestHeaders = redactHeaders(headers);

  let requestBody: string | null = null;
  let requestBodyTruncated = false;
  const body = init?.body;
  if (body == null) {
    if (isRequest && (input as Request).body) {
      requestBody = bodyMetadata("Request-object", {
        "content-type": headers.get("content-type"),
      });
    }
  } else if (typeof body === "string") {
    const s = sanitizeBody(body);
    requestBody = s.text;
    requestBodyTruncated = s.truncated;
  } else if (body instanceof URLSearchParams) {
    const s = sanitizeBody(body.toString());
    requestBody = s.text;
    requestBodyTruncated = s.truncated;
  } else {
    requestBody = bodyMetadata(bodyKind(body), {
      "content-type": headers.get("content-type"),
      size: bodySize(body),
    });
  }
  return {
    method,
    url: redactUrl(rawUrl),
    requestHeaders,
    requestBody,
    requestBodyTruncated,
  };
}

function bodyKind(body: unknown): string {
  if (typeof FormData !== "undefined" && body instanceof FormData)
    return "Form-data";
  if (typeof Blob !== "undefined" && body instanceof Blob) return "Binary";
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return "Binary";
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream)
    return "Streamed";
  return "Binary";
}

function bodySize(body: unknown): string | null {
  if (typeof Blob !== "undefined" && body instanceof Blob)
    return `${body.size} bytes`;
  if (body instanceof ArrayBuffer) return `${body.byteLength} bytes`;
  if (ArrayBuffer.isView(body)) return `${body.byteLength} bytes`;
  return null;
}

/** Reads at most the logging limit from a response, then stops. */
async function readLimited(
  res: Response,
): Promise<{ text: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { text: "", truncated: false };
  const decoder = new TextDecoder();
  let text = "";
  let truncated = false;
  // Bytes, not chars, bound the read; slack covers multi-byte characters.
  const byteLimit = MAX_LOGGED_BODY_CHARS * 4;
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (bytes > byteLimit) {
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
  }
  if (!truncated) text += decoder.decode();
  return { text, truncated };
}

function classifyError(err: unknown): {
  errorType: string;
  errorMessage: string;
} {
  const name = err instanceof Error ? err.name : "Error";
  const message = errorText(err);
  const cause =
    err instanceof Error && err.cause ? ` (${errorText(err.cause)})` : "";
  let errorType = "network_error";
  if (name === "AbortError") errorType = "aborted";
  if (name === "TimeoutError" || /timed? ?out/i.test(message))
    errorType = "timeout";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message + cause))
    errorType = "dns_error";
  if (/ECONNREFUSED|ECONNRESET|socket/i.test(message + cause))
    errorType = "connection_error";
  return { errorType, errorMessage: `${name}: ${message}${cause}` };
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "code" in err)
    return String((err as { code: unknown }).code);
  return String(err);
}

function emit(sink: HttpLogSink, record: HttpLogRecord) {
  try {
    void sink(record).catch((err) =>
      console.warn("[httpLog] could not save log:", errorText(err)),
    );
  } catch (err) {
    console.warn("[httpLog] could not save log:", errorText(err));
  }
}

const RETENTION_DAYS = 30;
const PRUNE_EVERY = 200;
let writesSincePrune = PRUNE_EVERY; // prune on the first write of a process

/** Default sink: one row in `http_logs`, plus an occasional retention prune. */
export async function persistHttpLog(record: HttpLogRecord): Promise<void> {
  const { getDb } = await import("@/lib/db");
  const { httpLogs } = await import("@/server/db/schema");
  const db = await getDb();
  await db.insert(httpLogs).values({
    workspaceId: currentWorkspaceId(),
    startedAt: record.startedAt,
    logDate: record.startedAt.toISOString().slice(0, 10),
    method: record.method,
    url: record.url,
    requestHeaders: JSON.stringify(record.requestHeaders),
    requestBody: record.requestBody,
    requestBodyTruncated: record.requestBodyTruncated,
    responseStatus: record.responseStatus,
    responseHeaders: record.responseHeaders
      ? JSON.stringify(record.responseHeaders)
      : null,
    responseBody: record.responseBody,
    responseBodyTruncated: record.responseBodyTruncated,
    durationMs: record.durationMs,
    errorType: record.errorType,
    errorMessage: record.errorMessage,
    refId: record.refId,
    module: record.module,
    correlationId: record.correlationId,
  });
  if (++writesSincePrune >= PRUNE_EVERY) {
    writesSincePrune = 0;
    const { lt } = await import("drizzle-orm");
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000);
    await db.delete(httpLogs).where(lt(httpLogs.startedAt, cutoff));
  }
}

/** The workspace every row is scoped to. */
export function currentWorkspaceId(): string {
  return process.env.WORKSPACE_ID ?? "";
}
