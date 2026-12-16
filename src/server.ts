// Bypass @tanstack/react-start/server-entry's compiled re-export chain which
// breaks when Vite SSR resolves @tanstack/react-start/server under the
// "react-server" condition (returns server.rsc.js — a stub with no
// createStartHandler). Import directly from the owning packages instead.
import { createStartHandler } from "@tanstack/start-server-core";
import { defaultStreamHandler } from "@tanstack/react-start-server";

const handler = createStartHandler(defaultStreamHandler);

// Transient failures (server warming up / restarting after a code change)
// used to surface as a raw `{"status":500,"message":"HTTPError"}` page.
// Retry once for page loads, then fall back to a self-reloading page.
const RETRY_PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>Loading…</title><style>body{font-family:Manrope,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:#555;font-size:14px}</style></head><body><p>The app is starting up — reloading in a moment…</p><script>setTimeout(function(){location.reload()},2000)</script></body></html>`;

function isPageRequest(request: Request): boolean {
  return (
    request.method === "GET" &&
    (request.headers.get("accept") ?? "").includes("text/html")
  );
}

export default {
  async fetch(request: Request): Promise<Response> {
    const page = isPageRequest(request);
    const attempts = page ? 2 : 1;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await handler(i === 0 ? request.clone() : request);
        if (!page || res.status < 500 || i === attempts - 1) {
          if (page && res.status >= 500) break;
          return res;
        }
      } catch (err) {
        console.error("[server] request failed", request.url, err);
        if (i === attempts - 1) {
          if (!page) throw err;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return new Response(RETRY_PAGE, {
      status: 503,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "retry-after": "2",
      },
    });
  },
};
