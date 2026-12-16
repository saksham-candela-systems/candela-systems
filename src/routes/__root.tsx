import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
  redirect,
} from "@tanstack/react-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

import appCss from "../styles.css?url";

import type { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { initAhoy } from "@/lib/ahoy-init";
import { getAuthState } from "@/server/auth";

interface MyRouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<MyRouterContext>()({
  // Centralized auth gate — protected by default. Public routes (/sign-in,
  // /iframe-auth) and the API endpoint are exempt to avoid redirect loops.
  beforeLoad: async ({ location }) => {
    const params = new URLSearchParams(location.searchStr);
    const authToken = params.get("authToken");
    // Embedded entry: capture the token and hand off to /iframe-auth (once).
    if (authToken && location.pathname !== "/iframe-auth") {
      const cleanSearch = Array.from(params.entries())
        .filter(([k]) => k !== "authToken")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join("&");
      const redirectTo = `${location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}${location.hash}`;
      throw redirect({
        to: "/iframe-auth",
        search: { authToken, redirect: redirectTo || "/" },
        replace: true,
      });
    }
    if (
      location.pathname === "/sign-in" ||
      location.pathname === "/iframe-auth" ||
      location.pathname.startsWith("/api")
    ) {
      return;
    }
    /**
     * ── One gate, and one question ──────────────────────────────────────────
     *
     * Authentication is the AiSquared workspace's, so the only thing to check
     * is whether this request carries its token. There is no roster to match
     * against and no role to resolve: a member of the workspace is a user of
     * this app.
     *
     * `getAuthState` is the shared platform guard (it also reports
     * `authEnabled: false` for a deployment running without auth, where this
     * must not redirect at all). A failed call is deliberately treated as
     * "let them through": the page's own server functions re-check, and
     * throwing somebody out on an inconclusive answer is the behaviour that
     * produced the "I got logged out at random" reports.
     */
    const auth = await getAuthState().catch(() => null);
    if (auth?.authEnabled && !auth.allowed) {
      const returnTo = location.pathname + (location.searchStr || "");
      throw redirect({
        to: "/sign-in",
        search: { redirect: returnTo === "/sign-in" ? "/" : returnTo },
        replace: true,
      });
    }
  },
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1",
      },
      {
        title: "Candela Systems — Estimating Platform",
      },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      {
        rel: "icon",
        href: "/favicon.svg",
      },
    ],
  }),
  component: RootLayout,
  shellComponent: RootDocument,
  notFoundComponent: () => {
    return <div>Page not found</div>;
  },
});

function RootLayout() {
  return <Outlet />;
}

function RootDocument({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    initAhoy();
  }, []);
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <TooltipProvider>
          {children}
          {/* App has no working dark mode (no ThemeProvider ever applies `.dark`), but
              sonner's <Toaster theme="system"> default reads the OS/browser dark-mode
              preference independently and can make toast description text render as
              near-white against the toast's (always light) background. Pin to "light"
              so toast colors always match the app's actual light-only UI. */}
          <Toaster theme="light" />
        </TooltipProvider>
        <Scripts />
      </body>
    </html>
  );
}
