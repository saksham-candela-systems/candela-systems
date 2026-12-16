/**
 * The logged fetch must behave exactly like fetch for the caller — same
 * response, same body, same errors — while recording a sanitized copy.
 */
import { describe, expect, it, vi } from "vitest";
import { REDACTED } from "@/lib/httpLogSanitize";
import { createLoggedFetch, type HttpLogRecord } from "@/server/httpLog";

function collect() {
  const records: HttpLogRecord[] = [];
  let resolveNext: (() => void) | null = null;
  const sink = vi.fn(async (r: HttpLogRecord) => {
    records.push(r);
    resolveNext?.();
  });
  const next = () =>
    new Promise<void>((resolve) => {
      if (records.length) return resolve();
      resolveNext = resolve;
    });
  return { records, sink, next };
}

const meta = { module: "test-module", refId: 42 };

describe("createLoggedFetch", () => {
  it("logs a successful JSON call and leaves the body for the caller", async () => {
    const { records, sink, next } = collect();
    const baseFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, access_token: "secret" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "request-id": "req_123",
            "x-session-token": "s=1",
          },
        }),
    );
    const f = createLoggedFetch(meta, { baseFetch, sink });

    const res = await f("https://api.example.com/v1/x?api_key=k&q=1", {
      method: "POST",
      headers: {
        Authorization: "Bearer t",
        "content-type": "application/json",
      },
      body: JSON.stringify({ password: "pw", hello: "world" }),
    });

    // The caller still gets the full, unread body.
    expect(await res.json()).toEqual({ ok: true, access_token: "secret" });
    await next();

    const r = records[0];
    expect(r.method).toBe("POST");
    expect(r.url).toContain("q=1");
    expect(r.url).not.toContain("api_key=k");
    expect(r.requestHeaders.authorization).toBe(REDACTED);
    expect(JSON.parse(r.requestBody as string)).toEqual({
      password: REDACTED,
      hello: "world",
    });
    expect(r.responseStatus).toBe(200);
    expect(r.responseHeaders?.["x-session-token"]).toBe(REDACTED);
    expect(JSON.parse(r.responseBody as string)).toEqual({
      ok: true,
      access_token: REDACTED,
    });
    expect(r.module).toBe("test-module");
    expect(r.refId).toBe("42");
    expect(r.correlationId).toBe("req_123");
    expect(r.errorType).toBeNull();
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(JSON.stringify(r)).not.toContain("Bearer t");
  });

  it("logs an HTTP error and returns it to the caller unchanged", async () => {
    const { records, sink, next } = collect();
    const original = new Response('{"error":"overloaded"}', {
      status: 529,
      headers: { "content-type": "application/json" },
    });
    const f = createLoggedFetch(meta, {
      baseFetch: async () => original,
      sink,
    });
    const res = await f("https://api.example.com/x");
    expect(res).toBe(original);
    expect(res.status).toBe(529);
    expect(await res.text()).toBe('{"error":"overloaded"}');
    await next();
    expect(records[0].responseStatus).toBe(529);
    expect(records[0].responseBody).toContain("overloaded");
  });

  it("logs a network failure and rethrows the original error", async () => {
    const { records, sink, next } = collect();
    const err = new TypeError("fetch failed", {
      cause: new Error("connect ECONNREFUSED 127.0.0.1:443"),
    });
    const f = createLoggedFetch(meta, {
      baseFetch: async () => {
        throw err;
      },
      sink,
    });
    await expect(f("https://api.example.com/x")).rejects.toBe(err);
    await next();
    expect(records[0].responseStatus).toBeNull();
    expect(records[0].errorType).toBe("connection_error");
    expect(records[0].errorMessage).toContain("ECONNREFUSED");
  });

  it("classifies a timeout", async () => {
    const { records, sink, next } = collect();
    const err = new DOMException("The operation timed out.", "TimeoutError");
    const f = createLoggedFetch(meta, {
      baseFetch: async () => {
        throw err;
      },
      sink,
    });
    await expect(f("https://api.example.com/x")).rejects.toBe(err);
    await next();
    expect(records[0].errorType).toBe("timeout");
  });

  it("never fails the call when logging fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = createLoggedFetch(meta, {
      baseFetch: async () =>
        new Response("ok", { headers: { "content-type": "text/plain" } }),
      sink: async () => {
        throw new Error("db down");
      },
    });
    const res = await f("https://api.example.com/x");
    expect(await res.text()).toBe("ok");

    const throwingSink = createLoggedFetch(meta, {
      baseFetch: async () => new Response(null, { status: 204 }),
      sink: () => {
        throw new Error("sync failure");
      },
    });
    expect((await throwingSink("https://api.example.com/x")).status).toBe(204);
    warn.mockRestore();
  });

  it("records a streamed response as metadata without reading it", async () => {
    const { records, sink, next } = collect();
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new TextEncoder().encode("data: hi\n\n"));
        if (pulled > 2) controller.close();
      },
    });
    const original = new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    });
    const cloneSpy = vi.spyOn(original, "clone");
    const f = createLoggedFetch(meta, {
      baseFetch: async () => original,
      sink,
    });
    const res = await f("https://api.example.com/stream");
    await next();
    expect(cloneSpy).not.toHaveBeenCalled();
    expect(records[0].responseBody).toContain("Streamed body not captured");
    expect(await res.text()).toContain("data: hi");
  });

  it("records a binary request body as metadata", async () => {
    const { records, sink, next } = collect();
    const f = createLoggedFetch(meta, {
      baseFetch: async () => new Response(null, { status: 201 }),
      sink,
    });
    await f("https://api.example.com/upload", {
      method: "PUT",
      body: new Uint8Array(1024),
    });
    await next();
    expect(records[0].requestBody).toContain("Binary body not captured");
    expect(records[0].requestBody).toContain("1024 bytes");
  });

  it("caps a large response body and flags it as truncated", async () => {
    const { records, sink, next } = collect();
    const big = "y".repeat(500_000);
    const f = createLoggedFetch(meta, {
      baseFetch: async () =>
        new Response(big, { headers: { "content-type": "text/plain" } }),
      sink,
    });
    const res = await f("https://api.example.com/big");
    expect((await res.text()).length).toBe(500_000);
    await next();
    expect(records[0].responseBodyTruncated).toBe(true);
    expect((records[0].responseBody as string).length).toBeLessThan(40_000);
  });
});
