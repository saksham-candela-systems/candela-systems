import { createFileRoute } from "@tanstack/react-router";
import { getResponse } from "@tanstack/react-start/server";
import { setAppAuthCookie } from "@/server/authCookie";
import { safeReturnPath } from "@/lib/returnPath";

function isIframeRequest(request: Request): boolean {
  // Fetch metadata header for iframe navigations.
  return request.headers.get("sec-fetch-dest")?.toLowerCase() === "iframe";
}

export const Route = createFileRoute("/iframe-auth")({
  server: {
    handlers: {
      GET: ({ request }) => {
        if (!isIframeRequest(request)) {
          return new Response("Forbidden: iframe only", { status: 403 });
        }

        const url = new URL(request.url);
        const authToken = url.searchParams.get("authToken");

        if (!authToken) {
          return new Response("Missing authToken", { status: 400 });
        }

        setAppAuthCookie(authToken, "none");

        const headers = new Headers(getResponse().headers);
        // Back to the page that was requested (set by the root guard), not
        // always the dashboard — otherwise every refresh inside the
        // platform lost the current quote.
        headers.set(
          "Location",
          safeReturnPath(url.searchParams.get("redirect")),
        );

        return new Response(null, {
          status: 302,
          headers,
        });
      },
    },
  },
});
