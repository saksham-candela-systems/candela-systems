import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeReturnPath } from "@/lib/returnPath";

describe("safeReturnPath", () => {
  it("keeps the requested route, id and query", () => {
    expect(safeReturnPath("/quote/42")).toBe("/quote/42");
    expect(safeReturnPath("/new-quote?draft=4&project=9")).toBe(
      "/new-quote?draft=4&project=9",
    );
    expect(safeReturnPath("/?q=abc&status=draft")).toBe("/?q=abc&status=draft");
    expect(safeReturnPath("/")).toBe("/");
  });

  it("drops a leftover authToken but keeps everything else", () => {
    expect(safeReturnPath("/quote/42?authToken=secret&tab=sheet")).toBe(
      "/quote/42?tab=sheet",
    );
  });

  it("refuses anything that leaves the site or loops through auth", () => {
    for (const bad of [
      "https://evil.example/x",
      "//evil.example/x",
      "/\\evil.example",
      "javascript:alert(1)",
      "quote/42",
      "/sign-in?redirect=/quote/1",
      "/iframe-auth?authToken=x",
      "",
      null,
      undefined,
    ]) {
      expect(safeReturnPath(bad)).toBe("/");
    }
  });
});

// ── The embedded hand-off: it must return to the requested page ────────────

const cookie = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: unknown) => ({ options: opts }),
}));
vi.mock("@tanstack/react-start/server", () => ({
  getResponse: () => ({ headers: new Headers() }),
  getCookie: () => undefined,
  setCookie: () => undefined,
  deleteCookie: () => undefined,
}));
vi.mock("@/server/authCookie", () => ({ setAppAuthCookie: cookie.set }));

type Handler = (ctx: { request: Request }) => Response;
async function iframeGet(url: string) {
  const { Route } = await import("@/routes/iframe-auth");
  const handler = (
    Route as unknown as { options: { server: { handlers: { GET: Handler } } } }
  ).options.server.handlers.GET;
  // A request-shaped object: the test DOM's Request strips browser-only
  // fetch-metadata headers like sec-fetch-dest.
  const request = {
    url,
    headers: {
      get: (h: string) =>
        h.toLowerCase() === "sec-fetch-dest" ? "iframe" : null,
    },
  } as unknown as Request;
  return handler({ request });
}

describe("/iframe-auth", () => {
  beforeEach(() => cookie.set.mockClear());

  it("stores the token and returns to the refreshed quote, not the dashboard", async () => {
    const res = await iframeGet(
      `http://app.test/iframe-auth?authToken=tok&redirect=${encodeURIComponent("/quote/42")}`,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/quote/42");
    expect(cookie.set).toHaveBeenCalledWith("tok", "none");
  });

  it("keeps query parameters, and the dashboard stays the dashboard", async () => {
    const withQuery = await iframeGet(
      `http://app.test/iframe-auth?authToken=tok&redirect=${encodeURIComponent("/new-quote?draft=4")}`,
    );
    expect(withQuery.headers.get("Location")).toBe("/new-quote?draft=4");
    const home = await iframeGet(
      `http://app.test/iframe-auth?authToken=tok&redirect=%2F`,
    );
    expect(home.headers.get("Location")).toBe("/");
    const none = await iframeGet("http://app.test/iframe-auth?authToken=tok");
    expect(none.headers.get("Location")).toBe("/");
  });

  it("never redirects off-site", async () => {
    const res = await iframeGet(
      `http://app.test/iframe-auth?authToken=tok&redirect=${encodeURIComponent("https://evil.example")}`,
    );
    expect(res.headers.get("Location")).toBe("/");
  });

  it("still refuses non-iframe requests", async () => {
    const { Route } = await import("@/routes/iframe-auth");
    const handler = (
      Route as unknown as {
        options: { server: { handlers: { GET: Handler } } };
      }
    ).options.server.handlers.GET;
    const res = handler({
      request: new Request("http://app.test/iframe-auth?authToken=tok"),
    });
    expect(res.status).toBe(403);
    expect(cookie.set).not.toHaveBeenCalled();
  });
});
