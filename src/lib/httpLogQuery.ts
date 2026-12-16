/**
 * Filter model for the HTTP Logs page, shared by the page and the server.
 *
 * Pure: `normalizeHttpLogFilters` turns whatever the browser sent into a
 * bounded, validated filter set — the server never trusts the raw input.
 */

export const HTTP_LOG_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
] as const;

export const HTTP_LOG_PAGE_SIZES = [25, 50, 100] as const;

/** `"error"` = no HTTP response (timeout, connection failure…). */
export type HttpLogStatusFilter =
  | { kind: "any" }
  | { kind: "exact"; code: number }
  | { kind: "class"; hundreds: number }
  | { kind: "error" };

export type HttpLogFilters = {
  urlIncludes?: string;
  urlExcludes?: string;
  /** UTC dates, inclusive, `YYYY-MM-DD`. */
  dateFrom?: string;
  dateTo?: string;
  method?: string;
  /** "", "200", "4xx", or "error". */
  status?: string;
  refId?: string;
  module?: string;
  page?: number;
  pageSize?: number;
};

export type NormalizedHttpLogFilters = {
  urlIncludes: string | null;
  urlExcludes: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  method: string | null;
  status: HttpLogStatusFilter;
  refId: string | null;
  module: string | null;
  page: number;
  pageSize: number;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function text(v: unknown, max = 500): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

export function parseStatusFilter(raw: unknown): HttpLogStatusFilter {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!s) return { kind: "any" };
  if (s === "error") return { kind: "error" };
  const cls = /^([1-5])xx$/.exec(s);
  if (cls) return { kind: "class", hundreds: Number(cls[1]) };
  if (/^\d{3}$/.test(s)) return { kind: "exact", code: Number(s) };
  return { kind: "any" };
}

export function normalizeHttpLogFilters(
  input: HttpLogFilters | null | undefined,
): NormalizedHttpLogFilters {
  const f = input ?? {};
  const method = text(f.method, 10)?.toUpperCase() ?? null;
  const dateFrom = text(f.dateFrom, 10);
  const dateTo = text(f.dateTo, 10);
  const pageSize = HTTP_LOG_PAGE_SIZES.includes(
    f.pageSize as (typeof HTTP_LOG_PAGE_SIZES)[number],
  )
    ? (f.pageSize as number)
    : 50;
  const page =
    Number.isInteger(f.page) && (f.page as number) > 0
      ? Math.min(f.page as number, 10_000)
      : 1;
  return {
    urlIncludes: text(f.urlIncludes),
    urlExcludes: text(f.urlExcludes),
    dateFrom: dateFrom && DATE_RE.test(dateFrom) ? dateFrom : null,
    dateTo: dateTo && DATE_RE.test(dateTo) ? dateTo : null,
    method:
      method && (HTTP_LOG_METHODS as readonly string[]).includes(method)
        ? method
        : null,
    status: parseStatusFilter(f.status),
    refId: text(f.refId, 200),
    module: text(f.module, 100),
    page,
    pageSize,
  };
}
