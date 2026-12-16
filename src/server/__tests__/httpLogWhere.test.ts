/**
 * Filters combine; none replaces another. Rendered to real SQL so the test
 * sees exactly what Postgres will run.
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { normalizeHttpLogFilters, parseStatusFilter } from "@/lib/httpLogQuery";
import { buildHttpLogWhere } from "@/server/httpLogWhere";

const dialect = new PgDialect();
const render = (f: Parameters<typeof normalizeHttpLogFilters>[0]) =>
  dialect.sqlToQuery(buildHttpLogWhere(normalizeHttpLogFilters(f), "ws-1"));

describe("buildHttpLogWhere", () => {
  it("always scopes to the workspace", () => {
    const q = render({});
    expect(q.sql).toContain('"http_logs"."workspace_id" = $1');
    expect(q.params).toEqual(["ws-1"]);
  });

  it("ANDs URL include and exclude with every other filter", () => {
    const q = render({
      urlIncludes: "Anthropic.com",
      urlExcludes: "users/me",
      method: "post",
      status: "5xx",
      refId: "17",
      module: "lumen-chat",
      dateFrom: "2026-10-01",
      dateTo: "2026-10-22",
    });
    expect(q.sql).toContain('"http_logs"."url" ilike $2');
    expect(q.sql).toContain('not "http_logs"."url" ilike $3');
    expect(q.sql.match(/ and /g)?.length).toBeGreaterThanOrEqual(9);
    expect(q.params).toEqual([
      "ws-1",
      "%Anthropic.com%",
      "%users/me%",
      "2026-10-01",
      "2026-10-22",
      "POST",
      "17",
      "lumen-chat",
      500,
      599,
    ]);
  });

  it("matches URL text literally", () => {
    const q = render({ urlIncludes: "100%_done" });
    expect(q.params[1]).toBe("%100\\%\\_done%");
  });

  it("filters network errors by a missing status", () => {
    expect(render({ status: "error" }).sql).toContain(
      '"http_logs"."response_status" is null',
    );
    expect(render({ status: "429" }).params).toContain(429);
  });

  it("ignores invalid input instead of trusting it", () => {
    const f = normalizeHttpLogFilters({
      method: "DROP",
      dateFrom: "yesterday",
      page: -4,
      pageSize: 100000,
    });
    expect(f.method).toBeNull();
    expect(f.dateFrom).toBeNull();
    expect(f.page).toBe(1);
    expect(f.pageSize).toBe(50);
    expect(parseStatusFilter("abc")).toEqual({ kind: "any" });
  });
});
