/**
 * src/services/viewerService.ts
 *
 * The client-callable half of "who am I", plus sign-out.
 *
 * ## Why this is not the platform's `auth.me` tRPC call
 *
 * `t.auth.me` is a `protectedProcedure`, and every platform HTTP 401 is mapped
 * to tRPC's `UNAUTHORIZED` — which the global handler in `src/router.tsx` acts
 * on. A hiccup on a call that had nothing to do with the session could
 * therefore throw a perfectly signed-in person out to the sign-in screen. This
 * server function answers the same question and **never throws**: an
 * unreachable platform resolves to "signed in, name unknown", not to "signed
 * out".
 */

import { createServerFn } from "@tanstack/react-start";

export type Viewer = {
  authenticated: boolean;
  email: string | null;
  name: string | null;
};

/** Who is signed in. Total — returns the anonymous viewer rather than failing. */
export const getViewer = createServerFn({ method: "GET" }).handler(
  async (): Promise<Viewer> => {
    try {
      const { getViewerIdentity } = await import("@/server/viewer");
      return await getViewerIdentity();
    } catch {
      return { authenticated: false, email: null, name: null };
    }
  },
);

/**
 * Ends the workspace session.
 *
 * The cookie is cleared **first** and unconditionally: telling the platform is
 * best-effort, and a logout that failed because the platform was busy must
 * still sign the person out of this app.
 */
export const signOut = createServerFn({ method: "POST" }).handler(async () => {
  const { readPlatformToken } = await import("@/server/viewer");
  const { deleteAppAuthCookie } = await import("@/server/authCookie");

  const token = readPlatformToken();
  deleteAppAuthCookie();

  if (token) {
    try {
      const apiBase =
        process.env.VITE_API_BASE_URL ?? process.env.AIS_API_BASE_URL ?? "";
      const workspaceId = process.env.WORKSPACE_ID ?? "";
      const { loggedFetch } = await import("@/server/httpLog");
      await loggedFetch({ module: "platform-auth" })(
        `${apiBase.replace(/\/$/, "")}/api/v1/logout`,
        {
          method: "DELETE",
          headers: {
            Accept: "application/json",
            "Workspace-Id": workspaceId,
            Authorization: `Bearer ${token}`,
          },
        },
      );
    } catch {
      // Best-effort — see above.
    }
  }

  return { ok: true as const };
});
