/**
 * Turns normalized HTTP-log filters into ONE combined SQL condition.
 *
 * Every filter is ANDed onto the workspace scope — none replaces another.
 * (The Java reference's include filter overwrote the existing query; this
 * deliberately does not.) URL filters are case-insensitive LITERAL substring
 * matches: `%`, `_` and `\` in the user's text are escaped, so typing
 * `a_b` matches "a_b" and nothing else.
 */

import {
  and,
  eq,
  gte,
  ilike,
  isNull,
  lte,
  not,
  type SQL,
  sql,
} from "drizzle-orm";
import { escapeLikePattern } from "@/lib/httpLogSanitize";
import type { NormalizedHttpLogFilters } from "@/lib/httpLogQuery";
import { httpLogs } from "@/server/db/schema";
import { currentWorkspaceId } from "@/server/httpLog";

export function buildHttpLogWhere(
  f: NormalizedHttpLogFilters,
  workspaceId: string = currentWorkspaceId(),
): SQL {
  const conditions: SQL[] = [eq(httpLogs.workspaceId, workspaceId)];

  if (f.urlIncludes) {
    conditions.push(
      ilike(httpLogs.url, `%${escapeLikePattern(f.urlIncludes)}%`),
    );
  }
  if (f.urlExcludes) {
    conditions.push(
      not(ilike(httpLogs.url, `%${escapeLikePattern(f.urlExcludes)}%`)),
    );
  }
  if (f.dateFrom) conditions.push(gte(httpLogs.logDate, f.dateFrom));
  if (f.dateTo) conditions.push(lte(httpLogs.logDate, f.dateTo));
  if (f.method) conditions.push(eq(httpLogs.method, f.method));
  if (f.refId) conditions.push(eq(httpLogs.refId, f.refId));
  if (f.module) conditions.push(eq(httpLogs.module, f.module));

  switch (f.status.kind) {
    case "exact":
      conditions.push(eq(httpLogs.responseStatus, f.status.code));
      break;
    case "class":
      conditions.push(
        gte(httpLogs.responseStatus, f.status.hundreds * 100),
        lte(httpLogs.responseStatus, f.status.hundreds * 100 + 99),
      );
      break;
    case "error":
      conditions.push(isNull(httpLogs.responseStatus));
      break;
    default:
      break;
  }

  return and(...conditions) ?? sql`true`;
}
