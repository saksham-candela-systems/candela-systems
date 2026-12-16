/**
 * HTTP logs are readable only by a server-verified @aisquared.ai account —
 * the Prompt Config rule — and the check runs BEFORE the database is touched.
 *
 * Exercises the real gate in `@/server/promptAccess`: the auth cookie and the
 * platform's /users/me answer are the only inputs, so nothing the browser
 * sends (an email, a header, a referrer) can affect the outcome.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  email: null as string | null,
  platformStatus: 200,
  dbCalls: 0,
  loggedFetchCalls: 0,
}));

vi.mock("@tanstack/react-start/server", () => ({
  getCookie: () => holder.cookie,
}));

vi.mock("@/lib/db", () => ({
  getDb: async () => {
    holder.dbCalls++;
    return fakeDb;
  },
}));

vi.mock("@/server/httpLog", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    loggedFetch: () => {
      holder.loggedFetchCalls++;
      return globalThis.fetch;
    },
  };
});

const fakeDb = {
  // The page query is the one with a LIMIT; the count query has none.
  select: () => chain([{ total: 0 }]),
  selectDistinct: () => chain([]),
};
function chain(countRows: unknown[]) {
  let rows = countRows;
  const b: Record<string, unknown> = {};
  for (const m of ["from", "where", "orderBy", "offset"]) {
    b[m] = () => b;
  }
  b.limit = () => {
    rows = [];
    return b;
  };
  // biome-ignore lint/suspicious/noThenProperty: drizzle's query builder is a thenable.
  b.then = (resolve: (r: unknown[]) => void) => resolve(rows);
  return b;
}

const { listHttpLogs, getHttpLog, checkHttpLogAccess } = await import(
  "@/services/db/httpLogService"
);

beforeEach(() => {
  holder.dbCalls = 0;
  holder.loggedFetchCalls = 0;
  holder.platformStatus = 200;
  globalThis.fetch = vi.fn(async () =>
    holder.platformStatus === 200
      ? new Response(
          JSON.stringify({ data: { attributes: { email: holder.email } } }),
          { status: 200 },
        )
      : new Response("{}", { status: holder.platformStatus }),
  ) as unknown as typeof fetch;
});

const ID = "11111111-2222-3333-4444-555555555555";

describe("HTTP logs access", () => {
  it("refuses with no session, before reading anything", async () => {
    holder.cookie = undefined;
    await expect(listHttpLogs({ data: {} })).rejects.toThrow(
      "Not authorized to view HTTP logs.",
    );
    await expect(getHttpLog({ data: ID })).rejects.toThrow(
      "Not authorized to view HTTP logs.",
    );
    expect(holder.dbCalls).toBe(0);
    expect((await checkHttpLogAccess()).allowed).toBe(false);
  });

  it("refuses a signed-in non-staff account", async () => {
    holder.cookie = "token";
    holder.email = "estimator@candelasystems.com";
    await expect(listHttpLogs({ data: {} })).rejects.toThrow();
    expect(holder.dbCalls).toBe(0);
  });

  it("refuses a look-alike domain", async () => {
    holder.cookie = "token";
    holder.email = "someone@notaisquared.ai.evil.com";
    await expect(listHttpLogs({ data: {} })).rejects.toThrow();
    expect(holder.dbCalls).toBe(0);
  });

  it("fails closed when the platform rejects the session", async () => {
    holder.cookie = "token";
    holder.email = "staff@aisquared.ai";
    holder.platformStatus = 401;
    await expect(listHttpLogs({ data: {} })).rejects.toThrow();
    expect(holder.dbCalls).toBe(0);
  });

  it("allows a verified @aisquared.ai account", async () => {
    holder.cookie = "token";
    holder.email = "Staff@AiSquared.ai";
    const page = await listHttpLogs({ data: {} });
    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
    expect(holder.dbCalls).toBeGreaterThan(0);
    expect((await checkHttpLogAccess()).allowed).toBe(true);
  });

  it("does not log its own access check", async () => {
    holder.cookie = "token";
    holder.email = "staff@aisquared.ai";
    await listHttpLogs({ data: {} });
    await checkHttpLogAccess();
    expect(holder.loggedFetchCalls).toBe(0);
  });

  it("gates every server function in the service", () => {
    const src = readFileSync("src/services/db/httpLogService.ts", "utf8");
    const fns = src.split("createServerFn(").slice(1);
    expect(fns.length).toBe(3);
    for (const fn of fns) {
      expect(fn).toMatch(/requireHttpLogAccess\(\)|canViewHttpLogs\(\)/);
    }
  });
});
