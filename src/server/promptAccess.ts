/**
 * src/server/promptAccess.ts
 *
 * Server-only gate for the Prompt Configuration page and its data.
 * System prompts contain internal business logic (pricing rules, wattage
 * reference tables, model-selection heuristics) and must never be sent to
 * the client for anyone except AiSquared staff.
 *
 * The email check happens entirely server-side: the auth cookie is
 * exchanged for the user's email via the platform API, mirroring the
 * pattern in `@/server/viewer`. The client can never spoof this by
 * passing its own email — nothing client-supplied is trusted here.
 *
 * This is the ONLY gate in the app narrower than "is a signed-in workspace
 * member" — everything else is open to anyone the workspace lets in. It also
 * fails closed (an unreachable platform means "no"), the opposite of the
 * route guard, because these prompts are the company's estimating logic.
 */

import { getCookie } from "@tanstack/react-start/server";
import { APP_AUTH_COOKIE_NAME } from "@/server/authCookie";

const ALLOWED_EMAIL_DOMAIN = "@aisquared.ai";

/**
 * Server-only: resolves the signed-in user's email from the platform API using the auth cookie.
 *
 * `log: false` skips HTTP logging for this lookup — used by the HTTP Logs
 * feature's own access check, so opening that page does not log itself.
 */
async function getVerifiedUserEmail(
  opts: { log?: boolean } = {},
): Promise<string | null> {
  const token = getCookie(APP_AUTH_COOKIE_NAME);
  if (!token) return null;

  try {
    const apiBase =
      process.env.VITE_API_BASE_URL ?? process.env.AIS_API_BASE_URL ?? "";
    const workspaceId = process.env.WORKSPACE_ID ?? "";
    const url = `${apiBase.replace(/\/$/, "")}/api/v1/users/me`;
    const doFetch =
      opts.log === false
        ? fetch
        : (await import("@/server/httpLog")).loggedFetch({
            module: "platform-auth",
          });
    const res = await doFetch(url, {
      headers: {
        Accept: "application/json",
        "Workspace-Id": workspaceId,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { attributes?: { email?: string } };
    };
    return json.data?.attributes?.email ?? null;
  } catch {
    // Platform unreachable — fail closed for this sensitive check (opposite of
    // the general app-access gate, which fails open on transient errors).
    return null;
  }
}

/** True only when the current request comes from a verified @aisquared.ai account. */
export async function isInternalPromptAdmin(
  opts: { log?: boolean } = {},
): Promise<boolean> {
  const email = await getVerifiedUserEmail(opts);
  return !!email && email.toLowerCase().trim().endsWith(ALLOWED_EMAIL_DOMAIN);
}

/**
 * Who may read and edit the AI prompts.
 *
 * Deliberately narrower than "any signed-in workspace member", which is the
 * rule everywhere else in this app. These prompts carry pricing rules,
 * wattage reference tables and the company's own estimating logic, and they
 * are maintained by AiSquared rather than by the workspace. This is the one
 * check that fails closed on any error.
 */
export async function canEditPrompts(): Promise<boolean> {
  return isInternalPromptAdmin();
}

/** Throws for anyone who may not edit prompts. Call at the top of every prompt-config server fn. */
export async function requireInternalPromptAdmin(): Promise<void> {
  if (!(await canEditPrompts())) {
    throw new Error("Not authorized to access prompt configuration.");
  }
}

/**
 * Who may read HTTP logs: exactly the Prompt Config rule (a server-verified
 * @aisquared.ai account), reused rather than re-implemented so the two pages
 * can never disagree. Logs can contain request/response payloads of every
 * integration, so this fails closed like the prompt gate.
 *
 * The lookup itself is not logged — the HTTP Logs feature never logs itself.
 */
export async function canViewHttpLogs(): Promise<boolean> {
  return isInternalPromptAdmin({ log: false });
}

/** Throws for anyone who may not read HTTP logs. Call first in every log server fn. */
export async function requireHttpLogAccess(): Promise<void> {
  if (!(await canViewHttpLogs())) {
    throw new Error("Not authorized to view HTTP logs.");
  }
}
