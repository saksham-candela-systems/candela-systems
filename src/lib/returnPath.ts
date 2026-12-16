/**
 * src/lib/returnPath.ts
 *
 * Where to send someone after authentication: the page they asked for.
 *
 * The root guard records the requested path (with its query string) as
 * `redirect` before sending a visitor through `/sign-in` or the embedded
 * `/iframe-auth` hand-off. Both used to drop it — `/iframe-auth` answered
 * `Location: /` unconditionally — so refreshing `/quote/12` inside the
 * platform landed on the dashboard.
 *
 * Only same-site paths are accepted (no scheme, no `//host`, no backslash
 * tricks), so `redirect` can't be used to bounce someone to another site.
 * A stray `authToken` is removed so it never lingers in the address bar.
 */

const AUTH_PAGES = new Set(["/sign-in", "/iframe-auth"]);

export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const value = raw.trim();
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    [...value].some((ch) => ch.charCodeAt(0) < 0x20)
  ) {
    return "/";
  }
  let url: URL;
  try {
    url = new URL(value, "http://app.invalid");
  } catch {
    return "/";
  }
  if (url.origin !== "http://app.invalid") return "/";
  if (AUTH_PAGES.has(url.pathname)) return "/";
  url.searchParams.delete("authToken");
  const search = url.searchParams.toString();
  return `${url.pathname}${search ? `?${search}` : ""}${url.hash}`;
}
