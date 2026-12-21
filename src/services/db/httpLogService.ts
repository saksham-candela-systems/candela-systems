/**
 * Read-only access to HTTP logs. Every function checks access FIRST, before
 * touching the database — hiding the sidebar link is not access control.
 *
 * Rows are always scoped to this app's workspace, ordered newest first with
 * the id as a tie-breaker (stable across pages), and paginated on the server.
 * The list omits headers and bodies; `getHttpLog` returns one full record.
 */

import { createServerFn } from "@tanstack/react-start";
import type { HttpLogFilters } from "@/lib/httpLogQuery";

export type HttpLogListItem = {
  id: string;
  startedAt: string;
  method: string;
  url: string;
  responseStatus: number | null;
  durationMs: number;
  errorType: string | null;
  refId: string | null;
  module: string | null;
};

export type HttpLogDetail = HttpLogListItem & {
  logDate: string;
  requestHeaders: Record<string, string>;
  requestBody: string | null;
  requestBodyTruncated: boolean;
  responseHeaders: Record<string, string> | null;
  responseBody: string | null;
  responseBodyTruncated: boolean;
  errorMessage: string | null;
  correlationId: string | null;
};

export type HttpLogPage = {
  items: HttpLogListItem[];
  total: number;
  page: number;
  pageSize: number;
  modules: string[];
};

/** Client-callable check for the route guard and sidebar. Never throws. */
export const checkHttpLogAccess = createServerFn({ method: "GET" }).handler(
  async () => {
    const { canViewHttpLogs } = await import("@/server/promptAccess");
    return { allowed: await canViewHttpLogs().catch(() => false) };
  },
);

export const listHttpLogs = createServerFn({ method: "GET" })
  .inputValidator((input: HttpLogFilters) => input)
  .handler(async ({ data }): Promise<HttpLogPage> => {
    const { requireHttpLogAccess } = await import("@/server/promptAccess");
    await requireHttpLogAccess();

    const { normalizeHttpLogFilters } = await import("@/lib/httpLogQuery");
    const { buildHttpLogWhere } = await import("@/server/httpLogWhere");
    const { getDb } = await import("@/server/dbHandle");
    const { httpLogs } = await import("@/server/db/schema");
    const { desc, count, eq, isNotNull, and, asc } = await import(
      "drizzle-orm"
    );
    const { currentWorkspaceId } = await import("@/server/httpLog");

    const f = normalizeHttpLogFilters(data);
    const where = buildHttpLogWhere(f);
    const db = await getDb();

    const [rows, [{ total }], moduleRows] = await Promise.all([
      db
        .select({
          id: httpLogs.id,
          startedAt: httpLogs.startedAt,
          method: httpLogs.method,
          url: httpLogs.url,
          responseStatus: httpLogs.responseStatus,
          durationMs: httpLogs.durationMs,
          errorType: httpLogs.errorType,
          refId: httpLogs.refId,
          module: httpLogs.module,
        })
        .from(httpLogs)
        .where(where)
        .orderBy(desc(httpLogs.startedAt), desc(httpLogs.id))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ total: count() }).from(httpLogs).where(where),
      db
        .selectDistinct({ module: httpLogs.module })
        .from(httpLogs)
        .where(
          and(
            eq(httpLogs.workspaceId, currentWorkspaceId()),
            isNotNull(httpLogs.module),
          ),
        )
        .orderBy(asc(httpLogs.module)),
    ]);

    return {
      items: rows.map((r) => ({
        ...r,
        startedAt: r.startedAt.toISOString(),
      })),
      total: Number(total),
      page: f.page,
      pageSize: f.pageSize,
      modules: moduleRows.map((m) => m.module).filter((m): m is string => !!m),
    };
  });

export const getHttpLog = createServerFn({ method: "GET" })
  .inputValidator((id: string) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error("Invalid log id.");
    }
    return id;
  })
  .handler(async ({ data: id }): Promise<HttpLogDetail | null> => {
    const { requireHttpLogAccess } = await import("@/server/promptAccess");
    await requireHttpLogAccess();

    const { getDb } = await import("@/server/dbHandle");
    const { httpLogs } = await import("@/server/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { currentWorkspaceId } = await import("@/server/httpLog");
    const db = await getDb();
    const [row] = await db
      .select()
      .from(httpLogs)
      .where(
        and(
          eq(httpLogs.id, id),
          eq(httpLogs.workspaceId, currentWorkspaceId()),
        ),
      )
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      startedAt: row.startedAt.toISOString(),
      logDate: row.logDate,
      method: row.method,
      url: row.url,
      responseStatus: row.responseStatus,
      durationMs: row.durationMs,
      errorType: row.errorType,
      errorMessage: row.errorMessage,
      refId: row.refId,
      module: row.module,
      correlationId: row.correlationId,
      requestHeaders: parseHeaders(row.requestHeaders) ?? {},
      requestBody: row.requestBody,
      requestBodyTruncated: row.requestBodyTruncated,
      responseHeaders: parseHeaders(row.responseHeaders),
      responseBody: row.responseBody,
      responseBodyTruncated: row.responseBodyTruncated,
    };
  });

function parseHeaders(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, string>) : null;
  } catch {
    return null;
  }
}
