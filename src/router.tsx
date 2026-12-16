import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { QueryClient, QueryCache, MutationCache } from "@tanstack/react-query";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { TRPCClientError } from "@trpc/client";
import { routeTree } from "./routeTree.gen";
import { trpc } from "@/integrations/trpc/react";
import { createTrpcClient } from "@/integrations/trpc/createTrpcClient";

function isUnauthorizedTrpcError(error: unknown) {
  return (
    error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED"
  );
}

/**
 * Stops two failing calls from racing into two session checks.
 */
let verifyingSession = false;

/**
 * What to do when a tRPC call comes back `UNAUTHORIZED`.
 *
 * ## The bug this replaces
 *
 * This used to be `window.location.assign("/sign-in")`, unconditionally, on
 * **any** `UNAUTHORIZED` from **any** query or mutation — a full page
 * navigation, indistinguishable from being signed out. Every platform HTTP
 * 401 is mapped to `UNAUTHORIZED` whatever the call was about, so reaching a
 * feature backed by a platform call could throw somebody out mid-session.
 * That is the reported "today I got logged out". It didn't even clear a
 * cookie, so signing in again appeared to "fix" it, which is why it read as
 * random.
 *
 * ## What happens instead
 *
 * The session is checked before anybody is moved. `getViewer` never throws
 * and never redirects, so a redirect here means "your workspace session has
 * really ended" and nothing else. A call that failed for another reason is
 * left to the screen that made it, which shows the actual message.
 */
async function handleTrpcAuthError(error: unknown) {
  if (typeof window === "undefined") return;
  if (!isUnauthorizedTrpcError(error)) return;
  if (window.location.pathname === "/sign-in") return;
  if (verifyingSession) return;

  verifyingSession = true;
  try {
    const { getViewer } = await import("@/services/viewerService");
    const viewer = await getViewer();
    if (!viewer.authenticated && window.location.pathname !== "/sign-in") {
      window.location.assign("/sign-in?expired=true");
    }
  } catch {
    // Couldn't tell. Leaving somebody on a working page is strictly better
    // than throwing them out on a guess — the route guard re-checks properly
    // on their next navigation anyway.
  } finally {
    verifyingSession = false;
  }
}

/** react-query's cache callbacks are sync; the check above is not. */
function onQueryError(error: unknown) {
  void handleTrpcAuthError(error);
}

export function getRouter() {
  const trpcClient = createTrpcClient();
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError: onQueryError }),
    mutationCache: new MutationCache({ onError: onQueryError }),
    defaultOptions: {
      queries: {
        // 5 min stale time — data stays fresh across tab switches and navigations
        staleTime: 5 * 60 * 1000,
        // Don't refetch just because the user switches browser tabs
        refetchOnWindowFocus: false,
        // Keep unused queries in cache for 10 min so back-navigation is instant
        gcTime: 10 * 60 * 1000,
      },
    },
  });

  const router = createTanStackRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    // 30s: preloaded data is reused on click instead of refetched immediately
    defaultPreloadStaleTime: 30_000,
    Wrap: ({ children }) => (
      <trpc.TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {children}
      </trpc.TRPCProvider>
    ),
  });

  setupRouterSsrQueryIntegration({ router, queryClient });

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
