/**
 * src/server/viewer.ts
 *
 * Server-only: who is making this request, and the one gate every
 * data-changing server function calls.
 *
 * ## There is exactly one authentication layer, and it is the workspace's
 *
 * This app used to own sign-in: passwords hashed into `app_users`, a session
 * row per browser, self-service access requests, and a `team_roles` table
 * driving ten permissions. All of that is gone. Authentication is the
 * AiSquared platform's (`app.squared.ai`): the platform issues a token, the
 * token lives in `ais-auth-cookie` (see `@/server/authCookie`), and anybody
 * who holds a valid one is a member of this workspace.
 *
 * ## So authorisation is a single question
 *
 * "Are you a signed-in workspace member?" There are no roles and no
 * per-feature permissions to resolve, which means there is nothing here that
 * can disagree with the route guard in `__root.tsx` — the failure mode the old
 * two-tier model kept producing.
 *
 * `requireViewer` still exists, and is still called at the top of every
 * mutating server function, for two reasons that survive the simplification:
 *
 *   - a server function is reachable without the button, so "signed in" has to
 *     be checked where the write happens, not only in the router;
 *   - the audit log, drafts and staged changes are attributed to a person, and
 *     that name must come from the request's own cookie rather than from
 *     anything the client sent. The old code got this wrong — a caller could
 *     pin its edit on a colleague by passing their name in the body.
 */

import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

export type ViewerIdentity = {
  /** True when the request carries a workspace session. */
  authenticated: boolean;
  /** Lower-cased email, or null when the platform couldn't tell us. */
  email: string | null;
  name: string | null;
  /**
   * The platform's stable user id when it reports one. Used for attribution
   * when no email/name profile is available; never derived from the token.
   */
  subjectId?: string | null;
};

const ANONYMOUS: ViewerIdentity = {
  authenticated: false,
  email: null,
  name: null,
  subjectId: null,
};

/** The raw workspace token, when the request carries one. */
export function readPlatformToken(): string | null {
  return getCookie(APP_AUTH_COOKIE_NAME) ?? null;
}

/** Whether the request carries a credential at all, without a round trip. */
export function hasPlatformSession(): boolean {
  return Boolean(readPlatformToken());
}

/**
 * Asks the platform who a token belongs to.
 *
 * Null on any failure — an unreachable platform must degrade to "unknown",
 * never to "somebody else".
 */
async function resolvePlatformUser(token: string): Promise<{
  email: string | null;
  name: string | null;
  subjectId: string | null;
} | null> {
  try {
    const apiBase =
      process.env.VITE_API_BASE_URL ?? process.env.AIS_API_BASE_URL ?? "";
    const workspaceId = process.env.WORKSPACE_ID ?? "";
    const { loggedFetch } = await import("@/server/httpLog");
    const res = await loggedFetch({ module: "platform-auth" })(
      `${apiBase.replace(/\/$/, "")}/api/v1/users/me`,
      {
        headers: {
          Accept: "application/json",
          "Workspace-Id": workspaceId,
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: {
        id?: string | number;
        attributes?: { email?: string; name?: string };
      };
    };
    const rawId = json.data?.id;
    return {
      subjectId:
        rawId === undefined || rawId === null || String(rawId).trim() === ""
          ? null
          : String(rawId).trim(),
      email: json.data?.attributes?.email?.toLowerCase().trim() || null,
      name: json.data?.attributes?.name?.trim() || null,
    };
  } catch {
    return null;
  }
}

/**
 * The signed-in person.
 *
 * Never throws. A request with no cookie is anonymous; a request whose cookie
 * we hold but whose owner the platform won't name is **still authenticated**,
 * with an unknown identity. That distinction is deliberate: the platform API
 * being briefly unreachable must not look like being signed out, which is
 * precisely the bug that used to throw people to the sign-in screen
 * mid-session.
 */
export async function getViewerIdentity(): Promise<ViewerIdentity> {
  const token = readPlatformToken();
  if (!token) return ANONYMOUS;

  const user = await resolvePlatformUser(token);
  return {
    authenticated: true,
    email: user?.email ?? null,
    name: user?.name ?? null,
    subjectId: user?.subjectId ?? null,
  };
}

/**
 * Stable attribution key: lower-cased email, else the platform subject id
 * (`subject:<id>`), else null. A missing profile is reported truthfully as
 * unknown — never replaced by a guessed name.
 */
export function actorKeyOf(v: {
  email?: string | null;
  subjectId?: string | null;
}): string | null {
  if (v.email) return v.email.toLowerCase();
  if (v.subjectId) return `subject:${v.subjectId}`;
  return null;
}

/**
 * Throws unless the caller is a signed-in workspace member; returns their
 * identity for attribution.
 *
 * `action` is woven into the refusal so the message says what was refused
 * rather than "not authorized".
 */
export async function requireViewer(
  action?: string,
): Promise<ViewerIdentity & { authenticated: true }> {
  const viewer = await getViewerIdentity();
  if (!viewer.authenticated) {
    throw new Error(
      `You need to be signed in to ${action ?? "do that"}. Sign in with your workspace account and try again.`,
    );
  }
  return { ...viewer, authenticated: true };
}
