/**
 * src/services/db/__tests__/fakeDb.ts
 *
 * A small in-memory relational store that answers the subset of the drizzle
 * query builder `sheetWriteService` actually uses.
 *
 * Why this exists: the defects it was written for are about ORDERING — two
 * writes overlapping, one of them losing a compare-and-swap. A test that
 * mocked `db.update(...)` to return a canned value could not observe that;
 * the row has to really be there, really be matched on `sheet_revision`, and
 * really refuse the second writer. So this keeps rows, evaluates the `where`
 * clause against them, and returns what the real driver would.
 *
 * It is deliberately NOT a general drizzle emulation. It understands
 * `eq`/`and`/`inArray`/`asc`/`desc` (which the accompanying tests replace with
 * plain descriptors via `vi.mock("drizzle-orm")`), a single `innerJoin`, and
 * nothing else. Anything it does not understand throws by name rather than
 * silently matching everything — a fake that quietly returns "all rows" for a
 * clause it misread would turn a real failure into a passing test.
 */

import { getTableColumns, type Table } from "drizzle-orm";
import { type Cond, isAgg, type Order } from "./fakeSql";

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

type ColumnInfo = { table: string; key: string };

export type Row = Record<string, unknown>;

/** A row in flight, keyed by table name so a join can be evaluated. */
type Scope = Record<string, Row>;

/**
 * Registers the real schema tables so a column object can be traced back to
 * the table it belongs to and the JS property name rows are keyed by.
 *
 * The real tables are used rather than fixtures on purpose: a rename in
 * `schema.ts` should break these tests, not be silently papered over.
 */
export class FakeDb {
  private readonly rows = new Map<string, Row[]>();
  private readonly columns = new Map<unknown, ColumnInfo>();
  private readonly nextId = new Map<string, number>();

  /**
   * Called just before an UPDATE is applied, so a test can hold one writer
   * open while another runs to completion.
   *
   * Two async functions started together interleave at whatever await
   * happens to come next, which is a coin toss rather than a test. This makes
   * the overlap exact: park writer A between its read and its write, let
   * writer B finish, then release A and watch the compare-and-swap refuse it.
   */
  beforeUpdate: ((table: string, values: Row) => Promise<void> | void) | null =
    null;

  /**
   * Unique constraints to enforce on insert, by table name → column keys.
   * Opt-in per test: a violating insert throws like the driver does, or is
   * skipped under `onConflictDoNothing()`.
   */
  readonly uniques = new Map<string, string[][]>();

  unique(table: Table, ...keys: string[][]): void {
    this.uniques.set(tableName(table), keys);
  }

  /** @internal */
  violates(name: string, row: Row): boolean {
    const rows = this.require(name);
    return (this.uniques.get(name) ?? []).some((keys) =>
      rows.some((r) => keys.every((k) => row[k] != null && same(r[k], row[k]))),
    );
  }

  constructor(tables: Record<string, Table>) {
    for (const table of Object.values(tables)) {
      const name = tableName(table);
      this.rows.set(name, []);
      this.nextId.set(name, 1);
      for (const [key, column] of Object.entries(getTableColumns(table))) {
        this.columns.set(column, { table: name, key });
      }
    }
  }

  // ── Seeding and inspection, for the tests themselves ────────────────────

  seed(table: Table, rows: Row[]): void {
    const name = tableName(table);
    for (const row of rows) this.insertRow(name, row);
  }

  all(table: Table): Row[] {
    return [...this.require(tableName(table))];
  }

  one(table: Table): Row {
    const rows = this.all(table);
    if (rows.length !== 1) {
      throw new Error(
        `expected exactly one row in ${tableName(table)}, found ${rows.length}`,
      );
    }
    return rows[0];
  }

  // ── The query builder ───────────────────────────────────────────────────

  select(fields?: Record<string, unknown>) {
    return new SelectBuilder(this, fields);
  }

  update(table: Table) {
    return new UpdateBuilder(this, tableName(table));
  }

  insert(table: Table) {
    return new InsertBuilder(this, tableName(table));
  }

  delete(table: Table) {
    return new DeleteBuilder(this, tableName(table));
  }

  // ── Internals used by the builders ──────────────────────────────────────

  /** @internal */
  require(name: string): Row[] {
    const rows = this.rows.get(name);
    if (!rows) throw new Error(`fakeDb: unknown table "${name}"`);
    return rows;
  }

  /** @internal */
  info(col: unknown): ColumnInfo {
    const found = this.columns.get(col);
    if (!found) {
      throw new Error(
        "fakeDb: a column from a table this store was not built with",
      );
    }
    return found;
  }

  /** @internal */
  insertRow(name: string, values: Row): Row {
    const rows = this.require(name);
    const id = this.nextId.get(name) ?? 1;
    const row: Row = { ...values };
    if (row.id == null) {
      row.id = id;
      this.nextId.set(name, id + 1);
    } else if (typeof row.id === "number" && row.id >= id) {
      this.nextId.set(name, row.id + 1);
    }
    rows.push(row);
    return row;
  }

  /**
   * The right-hand side of a comparison: usually a literal, but a column
   * when the clause is a join condition (`eq(quotes.projectId, projects.id)`).
   *
   * Without this a join was silently evaluated as "column equals a column
   * object", which is never true, so every joined select returned no rows —
   * and `recomputeTotals`, which reads a project's own rates through exactly
   * such a join, quietly priced every quote at the workspace defaults
   * instead. A fake that answers "no rows" to a query the real driver
   * answers is the failure mode this class's own header warns about.
   *
   * @internal
   */
  private value(operand: unknown, scope: Scope): unknown {
    const column = this.columns.get(operand);
    if (!column) return operand;
    return scope[column.table]?.[column.key];
  }

  /** @internal */
  matches(cond: Cond | undefined, scope: Scope): boolean {
    if (!cond) return true;
    switch (cond.kind) {
      case "eq": {
        const { table, key } = this.info(cond.col);
        return same(scope[table]?.[key], this.value(cond.val, scope));
      }
      case "inArray": {
        const { table, key } = this.info(cond.col);
        return cond.vals.some((v) => same(scope[table]?.[key], v));
      }
      case "isNull": {
        const { table, key } = this.info(cond.col);
        return scope[table]?.[key] == null;
      }
      case "isNotNull": {
        const { table, key } = this.info(cond.col);
        return scope[table]?.[key] != null;
      }
      case "lt": {
        const { table, key } = this.info(cond.col);
        const value = scope[table]?.[key];
        const against = this.value(cond.val, scope);
        if (value == null || against == null) return false;
        return compare(value, against) < 0;
      }
      case "ne": {
        const { table, key } = this.info(cond.col);
        const value = scope[table]?.[key];
        // SQL: NULL <> x is not true.
        if (value == null) return false;
        return !same(value, this.value(cond.val, scope));
      }
      case "like": {
        const { table, key } = this.info(cond.col);
        const value = scope[table]?.[key];
        if (typeof value !== "string") return false;
        const re = new RegExp(
          `^${cond.pattern
            .split("%")
            .map((part) =>
              part
                .split("_")
                .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                .join("."),
            )
            .join(".*")}$`,
          "s",
        );
        return re.test(value);
      }
      case "and":
        return cond.parts.every((part) => this.matches(part, scope));
      case "or":
        return cond.parts.some((part) => this.matches(part, scope));
      default:
        throw new Error(
          `fakeDb: unsupported condition ${JSON.stringify(cond)}`,
        );
    }
  }

  /** @internal */
  project(fields: Record<string, unknown> | undefined, scope: Scope): Row {
    if (!fields) {
      const tables = Object.keys(scope);
      if (tables.length !== 1) {
        throw new Error(
          "fakeDb: select() with no fields is only supported on one table",
        );
      }
      return { ...scope[tables[0]] };
    }
    const out: Row = {};
    for (const [alias, col] of Object.entries(fields)) {
      const { table, key } = this.info(col);
      out[alias] = scope[table]?.[key];
    }
    return out;
  }

  /** @internal */
  async gateUpdate(table: string, values: Row): Promise<void> {
    if (this.beforeUpdate) await this.beforeUpdate(table, values);
  }

  /** @internal */
  sort(scopes: Scope[], orders: Order[]): Scope[] {
    if (orders.length === 0) return scopes;
    return [...scopes].sort((a, b) => {
      for (const order of orders) {
        const { table, key } = this.info(order.col);
        const cmp = compare(a[table]?.[key], b[table]?.[key]);
        if (cmp !== 0) return order.kind === "desc" ? -cmp : cmp;
      }
      return 0;
    });
  }
}

// ---------------------------------------------------------------------------
// Builders
//
// Each is thenable, so `await db.select()...` works exactly as it does with
// drizzle, where the builder is itself the promise.
// ---------------------------------------------------------------------------

class SelectBuilder implements PromiseLike<Row[]> {
  private base = "";
  private joins: { table: string; on: Cond }[] = [];
  private cond: Cond | undefined;
  private orders: Order[] = [];
  private max: number | null = null;

  constructor(
    private readonly db: FakeDb,
    private readonly fields?: Record<string, unknown>,
  ) {}

  from(table: Table): this {
    this.base = tableName(table);
    return this;
  }

  innerJoin(table: Table, on: Cond): this {
    this.joins.push({ table: tableName(table), on });
    return this;
  }

  where(cond: Cond): this {
    this.cond = cond;
    return this;
  }

  orderBy(...orders: Order[]): this {
    this.orders = orders;
    return this;
  }

  limit(n: number): this {
    this.max = n;
    return this;
  }

  private run(): Row[] {
    let scopes: Scope[] = this.db
      .require(this.base)
      .map((row) => ({ [this.base]: row }));

    for (const join of this.joins) {
      const next: Scope[] = [];
      for (const scope of scopes) {
        for (const row of this.db.require(join.table)) {
          const candidate = { ...scope, [join.table]: row };
          if (this.db.matches(join.on, candidate)) next.push(candidate);
        }
      }
      scopes = next;
    }

    scopes = scopes.filter((scope) => this.db.matches(this.cond, scope));

    // `select({ value: count() })` answers with one row holding the tally,
    // the way the driver does — not one projected row per match.
    const aggregate = Object.entries(this.fields ?? {}).filter(([, col]) =>
      isAgg(col),
    );
    if (aggregate.length > 0) {
      const row: Row = {};
      for (const [alias] of aggregate) row[alias] = scopes.length;
      return [row];
    }

    scopes = this.db.sort(scopes, this.orders);
    if (this.max != null) scopes = scopes.slice(0, this.max);
    return scopes.map((scope) => this.db.project(this.fields, scope));
  }

  /**
   * Thenable on purpose: drizzle's builders ARE their own promise, so
   * `await db.select().from(t).where(c)` works with no terminal call. A fake
   * that needed `.execute()` would not be a stand-in for the thing under
   * test.
   */
  // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's thenable builder
  then<A = Row[], B = never>(
    onfulfilled?: ((value: Row[]) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onfulfilled, onrejected);
  }
}

class UpdateBuilder implements PromiseLike<Row[]> {
  private values: Row = {};
  private cond: Cond | undefined;
  private returned: Record<string, unknown> | undefined | "all";

  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
  ) {}

  set(values: Row): this {
    this.values = values;
    return this;
  }

  where(cond: Cond): this {
    this.cond = cond;
    return this;
  }

  returning(fields?: Record<string, unknown>): this {
    this.returned = fields ?? "all";
    return this;
  }

  private run(): Row[] {
    const hit = this.db
      .require(this.table)
      .filter((row) => this.db.matches(this.cond, { [this.table]: row }));
    for (const row of hit) Object.assign(row, this.values);
    if (!this.returned) return [];
    return hit.map((row) =>
      this.returned === "all"
        ? { ...row }
        : this.db.project(this.returned, { [this.table]: row }),
    );
  }

  /**
   * Thenable on purpose: drizzle's builders ARE their own promise, so
   * `await db.select().from(t).where(c)` works with no terminal call. A fake
   * that needed `.execute()` would not be a stand-in for the thing under
   * test.
   */
  // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's thenable builder
  then<A = Row[], B = never>(
    onfulfilled?: ((value: Row[]) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.db
      .gateUpdate(this.table, this.values)
      .then(() => this.run())
      .then(onfulfilled, onrejected);
  }

  /** drizzle builders are full promises, so `.catch()` works on them too. */
  catch<B = never>(
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<Row[] | B> {
    return this.then(undefined, onrejected);
  }
}

class InsertBuilder {
  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
  ) {}

  values(rows: Row | Row[]) {
    const list = Array.isArray(rows) ? rows : [rows];
    // Evaluated when awaited (like the driver), so `onConflictDoNothing()`
    // can still change what happens.
    const run = (skip: boolean) =>
      Promise.resolve().then(() => {
        const out: Row[] = [];
        for (const row of list) {
          if (this.db.violates(this.table, row)) {
            if (skip) continue;
            throw new Error(
              `duplicate key value violates unique constraint on ${this.table}`,
            );
          }
          out.push(this.db.insertRow(this.table, row));
        }
        return out.map((r) => ({ ...r }));
      });
    type Thenable = PromiseLike<Row[]> & {
      returning: () => PromiseLike<Row[]>;
    };
    const make = (skip: boolean): Thenable => ({
      /**
       * Thenable on purpose — see the builders above.
       */
      // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's thenable builder
      then: (onfulfilled, onrejected) =>
        run(skip).then(onfulfilled, onrejected),
      returning: () => run(skip),
    });
    // Upsert on the target columns (drizzle's onConflictDoUpdate).
    const upsert = (opts: {
      target: unknown | unknown[];
      set: Row;
    }): Thenable => {
      const targets = (
        Array.isArray(opts.target) ? opts.target : [opts.target]
      ).map((c) => this.db.info(c).key);
      const go = () =>
        Promise.resolve().then(() => {
          const rows = this.db.require(this.table);
          const out: Row[] = [];
          for (const row of list) {
            const hit = rows.find((r) =>
              targets.every((k) => same(r[k], row[k])),
            );
            if (hit) {
              // sql`excluded.col` (see fakeSql.excludedSql) takes the
              // inserted row's value, like Postgres.
              const set: Row = {};
              for (const [k, v] of Object.entries(opts.set))
                set[k] =
                  v && typeof v === "object" && "__excluded" in v ? row[k] : v;
              Object.assign(hit, set);
              out.push({ ...hit });
            } else out.push({ ...this.db.insertRow(this.table, row) });
          }
          return out;
        });
      return {
        // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's thenable builder
        then: (onfulfilled, onrejected) => go().then(onfulfilled, onrejected),
        returning: () => go(),
      };
    };
    return Object.assign(make(false), {
      onConflictDoNothing: (_opts?: unknown) => make(true),
      onConflictDoUpdate: upsert,
    });
  }
}

class DeleteBuilder implements PromiseLike<void> {
  private cond: Cond | undefined;

  constructor(
    private readonly db: FakeDb,
    private readonly table: string,
  ) {}

  where(cond: Cond): this {
    this.cond = cond;
    return this;
  }

  private run(): void {
    const rows = this.db.require(this.table);
    const kept = rows.filter(
      (row) => !this.db.matches(this.cond, { [this.table]: row }),
    );
    rows.length = 0;
    rows.push(...kept);
  }

  /**
   * Thenable on purpose: drizzle's builders ARE their own promise, so
   * `await db.select().from(t).where(c)` works with no terminal call. A fake
   * that needed `.execute()` would not be a stand-in for the thing under
   * test.
   */
  // biome-ignore lint/suspicious/noThenProperty: mirrors drizzle's thenable builder
  then<A = void, B = never>(
    // biome-ignore lint/suspicious/noConfusingVoidType: matches PromiseLike<void>
    onfulfilled?: ((value: void) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onfulfilled, onrejected);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tableName(table: Table): string {
  // drizzle keeps the SQL name on a well-known symbol; reading it by
  // description keeps this independent of the exported symbol's identity.
  const key = Object.getOwnPropertySymbols(table).find(
    (s) => s.description === "drizzle:Name",
  );
  if (!key) throw new Error("fakeDb: not a drizzle table");
  return (table as unknown as Record<symbol, string>)[key];
}

/**
 * Loose equality, because a numeric column comes back from Postgres as a
 * string and the code under test compares it either way.
 */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a === "number" || typeof b === "number") {
    const x = Number(a);
    const y = Number(b);
    if (Number.isFinite(x) && Number.isFinite(y)) return x === y;
  }
  return String(a) === String(b);
}

function compare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (a instanceof Date || b instanceof Date) {
    return new Date(a as never).getTime() - new Date(b as never).getTime();
  }
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return String(a).localeCompare(String(b));
}
