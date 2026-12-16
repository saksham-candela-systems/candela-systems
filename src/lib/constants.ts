/**
 * Application-wide branding constants.
 *
 * Change `APP_NAME` here and it will propagate to the sidebar, sign-in page,
 * page titles, and anywhere else it is referenced.
 */

/** Primary display name shown in the sidebar header, sign-in branding, etc. */
export const APP_NAME = "Candela Systems";

/** Short descriptor shown beneath the app name (e.g. "Enterprise"). */
export const APP_DESCRIPTION = "Estimating Platform";

/**
 * Build version shown in the sidebar footer.
 * Increment manually with every shipped change so progress is always visible.
 */
export const APP_VERSION = "v1.23.1";

/**
 * Where accounts and passwords for this app actually live.
 *
 * The app has no account of its own — signing in posts to the AiSquared
 * platform — so a refusal has to point somewhere a person can act. Kept here
 * rather than typed into the sign-in copy so the link and the wording that
 * introduces it can never drift apart.
 */
export const WORKSPACE_APP_URL = "https://app.squared.ai";
