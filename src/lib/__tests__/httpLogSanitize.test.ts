import { describe, expect, it } from "vitest";
import {
  escapeLikePattern,
  isSensitiveName,
  isTextContentType,
  MAX_LOGGED_BODY_CHARS,
  REDACTED,
  redactHeaders,
  redactJson,
  redactText,
  redactUrl,
  sanitizeBody,
  TRUNCATION_MARKER,
} from "@/lib/httpLogSanitize";

describe("isSensitiveName", () => {
  it.each([
    "Authorization",
    "cookie",
    "Set-Cookie",
    "x-api-key",
    "api_key",
    "apiKey",
    "access_token",
    "refreshToken",
    "client_secret",
    "password",
    "X-Amz-Security-Token",
    "X-Amz-Signature",
    "key",
    "tokens",
    "access_tokens",
  ])("treats %s as sensitive", (name) => {
    expect(isSensitiveName(name)).toBe(true);
  });

  it.each([
    "content-type",
    "model",
    "max_tokens",
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "messages",
    "keyboard",
  ])("leaves %s alone", (name) => {
    expect(isSensitiveName(name)).toBe(false);
  });
});

describe("redactHeaders", () => {
  it("masks credentials and keeps everything else", () => {
    const out = redactHeaders(
      new Headers({
        Authorization: "Bearer abc",
        "x-api-key": "sk-live",
        Cookie: "a=b",
        "Content-Type": "application/json",
        "anthropic-version": "2023-06-01",
      }),
    );
    expect(out.authorization).toBe(REDACTED);
    expect(out["x-api-key"]).toBe(REDACTED);
    expect(out.cookie).toBe(REDACTED);
    expect(out["content-type"]).toBe("application/json");
    expect(out["anthropic-version"]).toBe("2023-06-01");
    expect(JSON.stringify(out)).not.toContain("sk-live");
  });

  it("accepts a plain object", () => {
    expect(redactHeaders({ "Set-Cookie": "s=1" })).toEqual({
      "set-cookie": REDACTED,
    });
  });
});

describe("redactUrl", () => {
  it("masks secret query parameters and keeps the rest", () => {
    const out = redactUrl(
      "https://api.example.com/v1/x?token=abc123&page=2&api_key=zzz&X-Amz-Signature=sig",
    );
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("zzz");
    expect(out).not.toContain("=sig");
    expect(out).toContain("page=2");
  });

  it("removes embedded user:password credentials", () => {
    const out = redactUrl("https://user:hunter2@example.com/path");
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("user:");
  });

  it("handles a relative URL", () => {
    expect(redactUrl("/x?password=p&q=1")).toBe(`/x?password=${REDACTED}&q=1`);
  });
});

describe("redactJson / sanitizeBody", () => {
  it("redacts sensitive keys at any depth, including in arrays", () => {
    const out = redactJson({
      model: "claude",
      auth: { password: "p", nested: [{ access_token: "t", ok: 1 }] },
      apiKey: "k",
    });
    expect(out).toEqual({
      model: "claude",
      auth: REDACTED,
      apiKey: REDACTED,
    });
    const deeper = redactJson({ a: [{ b: { client_secret: "s", c: 2 } }] });
    expect(deeper).toEqual({ a: [{ b: { client_secret: REDACTED, c: 2 } }] });
  });

  it("sanitizes a JSON body", () => {
    const s = sanitizeBody(JSON.stringify({ password: "pw", name: "Ann" }));
    expect(s.truncated).toBe(false);
    expect(JSON.parse(s.text as string)).toEqual({
      password: REDACTED,
      name: "Ann",
    });
  });

  it("redacts form-encoded and JSON-like pairs in plain text", () => {
    expect(redactText("user=ann&password=pw&x=1")).toBe(
      `user=ann&password=${REDACTED}&x=1`,
    );
    expect(redactText('{"token": "abc", "a": "b"')).toContain(
      `"token":"${REDACTED}"`,
    );
  });

  it("redacts secrets inside a JSON string embedded in JSON", () => {
    const echoed = JSON.stringify({
      data: JSON.stringify({ password: "SECRETPW", hello: "world" }),
      headers: { Authorization: "Bearer SECRETBEARER" },
    });
    const s = sanitizeBody(echoed);
    expect(s.text).not.toContain("SECRETPW");
    expect(s.text).not.toContain("SECRETBEARER");
    expect(s.text).toContain("world");
  });

  it("masks bearer tokens and API keys inside free text", () => {
    const out = redactText(
      "called with Bearer abcdefghijklmnop and key sk-ant-api03-abcdefghijklmnopqrstu and AKIAABCDEFGHIJKLMNOP",
    );
    expect(out).toContain(`Bearer ${REDACTED}`);
    expect(out).not.toContain("abcdefghijklmnop");
    expect(out).not.toContain("sk-ant-api03");
    expect(out).not.toContain("AKIAABCDEFGHIJKLMNOP");
  });

  it("truncates a large body and says so", () => {
    const big = "x".repeat(MAX_LOGGED_BODY_CHARS + 500);
    const s = sanitizeBody(big);
    expect(s.truncated).toBe(true);
    expect(s.text?.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(s.text?.length).toBe(
      MAX_LOGGED_BODY_CHARS + TRUNCATION_MARKER.length,
    );
  });

  it("marks a partially read body as truncated", () => {
    const s = sanitizeBody('{"password":"pw","a":', true);
    expect(s.truncated).toBe(true);
    expect(s.text).not.toContain('"pw"');
  });

  it("returns null for an empty body", () => {
    expect(sanitizeBody("")).toEqual({ text: null, truncated: false });
    expect(sanitizeBody(null)).toEqual({ text: null, truncated: false });
  });
});

describe("content types", () => {
  it("logs text and JSON, not streams or binary", () => {
    expect(isTextContentType("application/json; charset=utf-8")).toBe(true);
    expect(isTextContentType("text/html")).toBe(true);
    expect(isTextContentType("text/event-stream")).toBe(false);
    expect(isTextContentType("application/pdf")).toBe(false);
    expect(isTextContentType("image/png")).toBe(false);
  });
});

describe("escapeLikePattern", () => {
  it("escapes LIKE wildcards so URL filters match literally", () => {
    expect(escapeLikePattern("a_b%c\\d")).toBe("a\\_b\\%c\\\\d");
  });
});
