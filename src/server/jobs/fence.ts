/**
 * Write fencing for background jobs.
 *
 * While a worker processes a job it runs inside a lease context. Every
 * insert / update / delete issued through a `fenced(db)` handle is executed
 * by the job store's `guard`, which makes the write conditional on the
 * worker STILL owning the job lease in the same database transaction (the
 * Postgres store batches a lease-locking guard statement with the write, so
 * there is no check-then-write race). A write after lease loss raises
 * `LeaseLostError` and changes nothing.
 *
 * Outside a lease context (interactive/browser calls) `fenced(db)` is the
 * plain database handle.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type Lease = {
  jobId: number;
  owner: string;
  /** Runs one write only while the lease is held; throws LeaseLostError otherwise. */
  guard: <T>(write: PromiseLike<T>) => Promise<T>;
};

const KEY = Symbol.for("candela.jobLeaseStorage");
const g = globalThis as unknown as Record<
  symbol,
  AsyncLocalStorage<Lease> | undefined
>;
const als: AsyncLocalStorage<Lease> = g[KEY] ?? new AsyncLocalStorage<Lease>();
g[KEY] = als;

export function withLease<T>(lease: Lease, fn: () => Promise<T>): Promise<T> {
  return als.run(lease, fn);
}

export function currentLease(): Lease | null {
  return als.getStore() ?? null;
}

const WRITES = new Set(["insert", "update", "delete", "execute"]);

function wrapChain(target: unknown, lease: Lease): unknown {
  if (target === null || typeof target !== "object") return target;
  return new Proxy(target as object, {
    get(t, p) {
      if (p === "then") {
        return (ok?: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          lease.guard(t as PromiseLike<unknown>).then(ok, bad);
      }
      if (p === "catch") {
        return (bad?: (e: unknown) => unknown) =>
          lease.guard(t as PromiseLike<unknown>).catch(bad);
      }
      const v = Reflect.get(t, p, t);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => wrapChain(v.apply(t, args), lease);
    },
  });
}

/** The database handle every background-job write must go through. */
export function fenced<D extends object>(db: D, lease = currentLease()): D {
  if (!lease) return db;
  return new Proxy(db, {
    get(t, p) {
      const v = Reflect.get(t, p, t);
      if (typeof v !== "function") return v;
      if (typeof p === "string" && WRITES.has(p))
        return (...args: unknown[]) => wrapChain(v.apply(t, args), lease);
      return v.bind(t);
    },
  });
}

/** Postgres error raised by the lease guard when the lease is gone. */
export function isLeaseGuardError(err: unknown): boolean {
  const e = err as { message?: string; code?: string; cause?: unknown };
  if (e?.code === "22012") return true;
  if (/division by zero/i.test(String(e?.message ?? ""))) return true;
  return e?.cause ? isLeaseGuardError(e.cause) : false;
}
