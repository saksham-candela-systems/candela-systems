/**
 * src/server/currentUser.ts
 *
 * Server-only: who is making the current request, for features that stamp a
 * person's name onto a row (draft projects, analysis jobs, the audit log).
 *
 * Identity comes from `@/server/viewer`, which reads the workspace token out
 * of the request's own cookie — nothing client-supplied is trusted, so a
 * caller cannot claim to be somebody else by passing an email in the body.
 *
 * Must be called from inside a `createServerFn` handler: it reads request
 * cookies, which needs a request context.
 */

import { getViewerIdentity } from "@/server/viewer";

/**
 * Owner key used when the platform can't tell us who the user is (no cookie,
 * API unreachable, missing env). Everyone in that situation shares one bucket,
 * which is the only safe option that still keeps the feature usable — better
 * than losing the draft entirely, and it never leaks a *known* user's rows to
 * an unknown one (an identified user matches on their real email instead).
 */
export const UNKNOWN_OWNER_KEY = "unknown";

export type CurrentUser = {
  /** Lower-cased email, or null when it couldn't be resolved. */
  email: string | null;
  /** Display name, or null. */
  name: string | null;
  /** Never null — `email` when known, otherwise `UNKNOWN_OWNER_KEY`. */
  ownerKey: string;
};

/**
 * Resolves the signed-in user's identity from the platform API.
 * Never throws — on any failure it returns the "unknown" identity, so a
 * transient platform outage degrades attribution instead of breaking
 * whatever feature is calling this.
 */
export async function getCurrentUser(): Promise<CurrentUser> {
  const unknown: CurrentUser = {
    email: null,
    name: null,
    ownerKey: UNKNOWN_OWNER_KEY,
  };

  try {
    const identity = await getViewerIdentity();
    if (!identity.email) return unknown;
    return {
      email: identity.email,
      name: identity.name,
      ownerKey: identity.email,
    };
  } catch {
    return unknown;
  }
}
