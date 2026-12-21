/**
 * src/services/db/__tests__/fakeSql.ts
 *
 * Stand-ins for drizzle's `eq`/`and`/`inArray`/`asc`/`desc`, returning plain
 * descriptors that `FakeDb` can evaluate against in-memory rows.
 *
 * Deliberately dependency-free: a test's `vi.mock("drizzle-orm", …)` factory
 * imports this, and anything reaching back into drizzle from here would be a
 * cycle through the module being mocked.
 */

export type Cond =
  | { kind: "eq"; col: unknown; val: unknown }
  | { kind: "and"; parts: (Cond | undefined)[] }
  | { kind: "or"; parts: (Cond | undefined)[] }
  | { kind: "inArray"; col: unknown; vals: unknown[] }
  | { kind: "isNull"; col: unknown }
  | { kind: "isNotNull"; col: unknown }
  | { kind: "lt"; col: unknown; val: unknown }
  | { kind: "ne"; col: unknown; val: unknown }
  | { kind: "like"; col: unknown; pattern: string };

export type Order = { kind: "asc" | "desc"; col: unknown };

/**
 * `count()`, as a marker rather than a column.
 *
 * `FakeDb` recognises it in a `select({ value: count() })` and answers with
 * the number of matched rows instead of projecting a column — which is the
 * only aggregate this codebase's server functions use.
 */
export type Agg = { kind: "count" };
export const COUNT: Agg = { kind: "count" };
export const count = (): Agg => COUNT;
export const isAgg = (v: unknown): v is Agg =>
  typeof v === "object" && v !== null && (v as Agg).kind === "count";

export const eq = (col: unknown, val: unknown): Cond => ({
  kind: "eq",
  col,
  val,
});
export const and = (...parts: (Cond | undefined)[]): Cond => ({
  kind: "and",
  parts,
});
export const or = (...parts: (Cond | undefined)[]): Cond => ({
  kind: "or",
  parts,
});
export const inArray = (col: unknown, vals: unknown[]): Cond => ({
  kind: "inArray",
  col,
  vals,
});
export const isNull = (col: unknown): Cond => ({ kind: "isNull", col });
export const isNotNull = (col: unknown): Cond => ({ kind: "isNotNull", col });
export const lt = (col: unknown, val: unknown): Cond => ({
  kind: "lt",
  col,
  val,
});
export const ne = (col: unknown, val: unknown): Cond => ({
  kind: "ne",
  col,
  val,
});
export const like = (col: unknown, pattern: string): Cond => ({
  kind: "like",
  col,
  pattern,
});
export const asc = (col: unknown): Order => ({ kind: "asc", col });
export const desc = (col: unknown): Order => ({ kind: "desc", col });

/** Test `sql` tag: `excluded.<col>` becomes a marker FakeDb upserts resolve. */
export const excludedSql = (strings: TemplateStringsArray | string[]) => {
  const text = Array.isArray(strings) ? strings.join("") : String(strings);
  return /excluded\./.test(text) ? { __excluded: true } : 0;
};
