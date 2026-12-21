/**
 * Vendor packages, suppliers, quotes, RFQs (Part 4).
 *
 * Every mutation: session actor (never the request body), validated input,
 * idempotency key (vendor_events.request_id is unique — a retried request is
 * reported as a duplicate, not applied twice), and an append-only event.
 * Every mutation writes its domain rows, its vendor_events row AND the
 * result returned to the caller in ONE Neon batch transaction. Revision
 * checks are conditional writes: a `SELECT … FOR UPDATE` guard (division by
 * zero → rollback) plus `WHERE revision = expected` on the UPDATE, so a
 * concurrent writer waits, re-checks and fails instead of overwriting.
 * A retried request id returns the original stored result. Accepted
 * coverage is locked per (project, line|component) by a unique index, so
 * two concurrent acceptances cannot both hold the same scope.
 *
 * Quote PDFs/text are untrusted evidence: stored and hashed, never parsed
 * as instructions. Pricing only ever uses the reviewed normalized record.
 */
import { createServerFn } from "@tanstack/react-start";
import { stripControl } from "@/lib/vendor/rfq";
import type {
  Allocation,
  PackageBudget,
  QuoteNormalization,
  Resolution,
  VendorReport,
} from "@/lib/vendor/apply";
import type { SmallFaConfig } from "@/lib/vendor/budgets";
import type { VendorItem } from "@/lib/vendor/compare";
import type {
  Component,
  PackageType,
  QuoteStatus,
  Responsibility,
} from "@/lib/vendor/packages";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}
async function sessionActorFor(action: string) {
  const { sessionActor, validRequestId } = await import("@/server/cellEdits");
  const a = await sessionActor(action);
  return { a, validRequestId };
}
const str = (v: unknown, max = 300): string | null => {
  if (v === null || v === undefined) return null;
  const s = stripControl(String(v)).trim();
  return s ? s.slice(0, max) : null;
};
const isDate = (v: unknown) =>
  v === null || v === undefined || v === ""
    ? null
    : /^\d{4}-\d{2}-\d{2}$/.test(String(v))
      ? String(v)
      : (() => {
          throw new Error("Dates must be YYYY-MM-DD.");
        })();
const money = (v: unknown, label: string): number => {
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new Error(`${label} must be a number.`);
  if (Math.abs(v) > 1e10) throw new Error(`${label} is out of range.`);
  return Math.round(v * 1e4) / 1e4;
};

async function alreadyDone(requestId: string) {
  const { db, S, eq } = await deps();
  const [e] = await db
    .select({
      id: S.vendorEvents.id,
      quoteId: S.vendorEvents.quoteId,
      packageId: S.vendorEvents.packageId,
      supplierId: S.vendorEvents.supplierId,
      result: S.vendorEvents.result,
    })
    .from(S.vendorEvents)
    .where(eq(S.vendorEvents.requestId, requestId));
  if (!e) return null;
  let result: Record<string, unknown> = {};
  try {
    result = e.result ? (JSON.parse(e.result) as Record<string, unknown>) : {};
  } catch {
    result = {};
  }
  return { ...e, result };
}

/**
 * The original result of an applied request, re-labelled "duplicate" (the
 * ids/versions are the original ones; nothing is applied twice).
 */
async function duplicateResult<T extends Record<string, unknown>>(
  requestId: string,
  fallback: T,
): Promise<T & { status: "duplicate" }> {
  const done = await alreadyDone(requestId);
  return {
    ...fallback,
    ...(done?.result ?? {}),
    status: "duplicate" as const,
  };
}

/** Id just inserted into `table` in this same transaction (batch). */
async function newId(
  table: "vendor_suppliers" | "vendor_packages" | "vendor_quotes",
) {
  const { sql } = await deps();
  return sql<number>`currval(pg_get_serial_sequence(${table}, 'id'))`;
}
/** Result JSON computed inside the transaction (includes the new id). */
async function savedWithNewId(
  table: "vendor_suppliers" | "vendor_packages" | "vendor_quotes",
  extra: Record<string, string | number | boolean | null> = {},
) {
  const { sql } = await deps();
  const fields = Object.entries(extra).flatMap(([k, v]) => [
    sql`, ${k}::text, ${v === null ? sql`null` : typeof v === "number" ? sql`${v}::numeric` : typeof v === "boolean" ? sql`${v}::boolean` : sql`${v}::text`}`,
  ]);
  return sql<string>`json_build_object('status', 'saved', 'id', currval(pg_get_serial_sequence(${table}, 'id'))${sql.join(fields, sql``)})::text`;
}

type Guarded = "vendor_packages" | "vendor_quotes" | "vendor_suppliers";
/**
 * Conditional-write guard: locks the row and fails the whole batch unless
 * it still has the expected revision (and optional extra condition). A
 * concurrent transaction blocks on the lock, then re-evaluates and fails.
 */
type Deps = Awaited<ReturnType<typeof deps>>;
function guardRev(
  { db, sql }: Pick<Deps, "db" | "sql">,
  table: Guarded,
  id: number,
  revision: number,
  extra?: { status: string },
) {
  // Not awaited: a drizzle query is a thenable and would run immediately.
  return db.execute(
    sql`SELECT 1 / (SELECT count(*)::int FROM (SELECT 1 FROM ${sql.raw(table)} WHERE id = ${id} AND revision = ${revision}${extra ? sql` AND status = ${extra.status}` : sql``} FOR UPDATE) g) AS ok`,
  );
}

function eventRow(o: {
  requestId: string;
  actor: { id: string | null; name: string | null };
  action: string;
  projectId?: number | null;
  packageId?: number | null;
  quoteId?: number | null;
  supplierId?: number | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  reason?: string | null;
  payload?: unknown;
  result?: unknown;
}) {
  return {
    requestId: o.requestId,
    projectId: o.projectId ?? null,
    packageId: o.packageId ?? null,
    quoteId: o.quoteId ?? null,
    supplierId: o.supplierId ?? null,
    action: o.action,
    fromStatus: o.fromStatus ?? null,
    toStatus: o.toStatus ?? null,
    reason: o.reason ?? null,
    payload:
      o.payload === undefined
        ? null
        : JSON.stringify(o.payload).slice(0, 20_000),
    actorKey: o.actor.id,
    actorName: o.actor.name,
    result: o.result === undefined ? null : JSON.stringify(o.result),
  };
}

/**
 * One transaction. Returns the batch results, or "duplicate" when the same
 * request id committed concurrently (the caller returns its stored result).
 */
async function runBatch(stmts: unknown[]): Promise<unknown[] | "duplicate"> {
  const { db } = await deps();
  try {
    return (await db.batch(
      stmts as unknown as Parameters<typeof db.batch>[0],
    )) as unknown as unknown[];
  } catch (e) {
    const msg = String((e as { message?: string })?.message ?? e);
    const cause = String(
      (e as { cause?: { message?: string } })?.cause?.message ?? "",
    );
    if (/division by zero/i.test(msg + cause))
      throw new Error(
        "This record was changed by someone else after you opened it. Nothing was saved — reload and try again.",
      );
    if (/vendor_coverage_locks_key_idx/.test(msg + cause))
      throw new Error(
        "Another accepted quote already covers part of this scope (possibly accepted at the same moment). Nothing was saved — reload, then choose which quote replaces which.",
      );
    if (/vendor_events_request_idx/.test(msg + cause)) return "duplicate";
    if (/vendor_suppliers_name_idx/.test(msg + cause))
      throw new Error("A supplier with that name already exists.");
    throw e;
  }
}

async function ownedPackage(packageId: number) {
  const { db, S, eq } = await deps();
  if (!Number.isInteger(packageId)) throw new Error("Invalid package.");
  const [p] = await db
    .select()
    .from(S.vendorPackages)
    .where(eq(S.vendorPackages.id, packageId));
  if (!p) throw new Error("That package no longer exists.");
  return p;
}
async function ownedQuote(quoteId: number) {
  const { db, S, eq } = await deps();
  if (!Number.isInteger(quoteId)) throw new Error("Invalid quote.");
  const [q] = await db
    .select()
    .from(S.vendorQuotes)
    .where(eq(S.vendorQuotes.id, quoteId));
  if (!q) throw new Error("That quote no longer exists.");
  return q;
}
async function ownedRun(projectId: number, takeoffId: number) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!run) throw new Error("That takeoff no longer exists.");
  if (run.projectId !== projectId)
    throw new Error("That takeoff belongs to another project.");
  return run;
}

/** Latest takeoff of a project (the one the dashboard and pricing use). */
async function latestRun(projectId: number) {
  const { db, S, eq, desc } = await deps();
  const [run] = await db
    .select()
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.projectId, projectId))
    .orderBy(desc(S.lightingTakeoffs.id))
    .limit(1);
  return run ?? null;
}
/** The prepared estimate's vendor report for the project's latest run. */
async function currentReport(projectId: number) {
  const run = await latestRun(projectId);
  if (!run) return null;
  const prep = await (await import("@/server/estimating")).preparedForRun(run);
  return prep?.vendor ?? null;
}

// ─── suppliers ─────────────────────────────────────────────────────────────

export type SupplierInput = {
  name: string;
  packageTypes: PackageType[];
  contacts: {
    name: string;
    email?: string | null;
    phone?: string | null;
    role?: string | null;
  }[];
  email: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  preferredRank: number | null;
  fictional: boolean;
};

function validSupplier(x: SupplierInput) {
  const { isPackageType } = require_packages();
  const name = str(x.name, 160);
  if (!name) throw new Error("Supplier name is required.");
  const email = str(x.email, 200);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new Error("Supplier email is not valid.");
  const types = [...new Set((x.packageTypes ?? []).filter(isPackageType))];
  const rank =
    x.preferredRank === null || x.preferredRank === undefined
      ? null
      : Number(x.preferredRank);
  if (rank !== null && (!Number.isInteger(rank) || rank < 1 || rank > 99))
    throw new Error("Preferred ranking must be 1–99 (1 = most preferred).");
  return {
    name,
    normalizedName: name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim(),
    packageTypes: JSON.stringify(types),
    contacts: JSON.stringify(
      (x.contacts ?? []).slice(0, 20).map((c) => ({
        name: str(c.name, 120),
        email: str(c.email, 200),
        phone: str(c.phone, 60),
        role: str(c.role, 80),
      })),
    ),
    email,
    phone: str(x.phone, 60),
    address: str(x.address, 400),
    notes: str(x.notes, 2000),
    preferredRank: rank,
    fictional: x.fictional === true,
  };
}
// Sync access to the pure module (no client bundle impact: server only).
let _pk: typeof import("@/lib/vendor/packages") | null = null;
function require_packages() {
  if (!_pk) throw new Error("packages module not loaded");
  return _pk;
}
async function loadPk() {
  _pk = await import("@/lib/vendor/packages");
  return _pk;
}

export const listSuppliers = createServerFn({ method: "GET" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view suppliers");
    const { db, S, asc } = await deps();
    const rows = await db
      .select()
      .from(S.vendorSuppliers)
      .orderBy(
        asc(S.vendorSuppliers.preferredRank),
        asc(S.vendorSuppliers.name),
      );
    return rows.map((r) => ({
      ...r,
      packageTypes: JSON.parse(r.packageTypes) as PackageType[],
      contacts: JSON.parse(r.contacts) as SupplierInput["contacts"],
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  },
);

export const saveSupplier = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      requestId: string;
      id?: number | null;
      baseRevision?: number | null;
      supplier: SupplierInput;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor("change suppliers");
    const requestId = validRequestId(data.requestId);
    const done = await alreadyDone(requestId);
    if (done)
      return {
        status: "duplicate" as const,
        id: (done.result.id as number | undefined) ?? done.supplierId,
      };
    await loadPk();
    const v = validSupplier(data.supplier);
    const { db, S, eq, and, ne, sql } = await deps();
    const dup = await db
      .select({ id: S.vendorSuppliers.id })
      .from(S.vendorSuppliers)
      .where(
        and(
          eq(S.vendorSuppliers.normalizedName, v.normalizedName),
          data.id ? ne(S.vendorSuppliers.id, data.id) : sql`true`,
        ),
      );
    if (dup.length)
      throw new Error(
        `A supplier named "${v.name}" already exists — select it instead.`,
      );
    if (!data.id) {
      const res = await runBatch([
        db
          .insert(S.vendorSuppliers)
          .values({ ...v, createdByKey: a.id })
          .returning({ id: S.vendorSuppliers.id }),
        db.insert(S.vendorEvents).values({
          ...eventRow({
            requestId,
            actor: a,
            action: "supplier.create",
            payload: v,
          }),
          supplierId: await newId("vendor_suppliers"),
          result: await savedWithNewId("vendor_suppliers"),
        }),
      ]);
      if (res === "duplicate")
        return duplicateResult(requestId, { id: null as number | null });
      const [row] = res[0] as { id: number }[];
      return { status: "saved" as const, id: row.id };
    }
    const [before] = await db
      .select()
      .from(S.vendorSuppliers)
      .where(eq(S.vendorSuppliers.id, data.id));
    if (!before) throw new Error("That supplier no longer exists.");
    const expected = data.baseRevision ?? -1;
    const res = await runBatch([
      guardRev({ db, sql }, "vendor_suppliers", data.id, expected),
      db
        .update(S.vendorSuppliers)
        .set({ ...v, revision: expected + 1, updatedAt: new Date() })
        .where(
          and(
            eq(S.vendorSuppliers.id, data.id),
            eq(S.vendorSuppliers.revision, expected),
          ),
        ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "supplier.update",
          supplierId: data.id,
          payload: {
            before: { ...before, createdAt: undefined, updatedAt: undefined },
            after: v,
          },
          result: { status: "saved", id: data.id },
        }),
      ),
    ]);
    if (res === "duplicate")
      return duplicateResult(requestId, { id: data.id as number | null });
    return { status: "saved" as const, id: data.id as number | null };
  });

// ─── packages ─────────────────────────────────────────────────────────────

export const createPackage = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      requestId: string;
      packageType: PackageType;
      buildings: string[];
      scopes: string[];
      fictional?: boolean;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "create a vendor package",
    );
    const requestId = validRequestId(data.requestId);
    const done = await alreadyDone(requestId);
    if (done)
      return {
        status: "duplicate" as const,
        id: (done.result.id as number | undefined) ?? done.packageId,
        lineCount: (done.result.lineCount as number | undefined) ?? 0,
      };
    const pk = await loadPk();
    if (!pk.isPackageType(data.packageType))
      throw new Error("Unknown package type.");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    const buildings = (data.buildings ?? [])
      .map((b) => str(b, 40))
      .filter((b): b is string => !!b);
    const scopes = (data.scopes ?? [])
      .map((b) => str(b, 40))
      .filter((b): b is string => !!b);
    // Suggested coverage: lines of this trade/system in the chosen
    // buildings and BASE/alternates (building is part of the line id).
    const lineIds = (prep?.scopeLines ?? [])
      .filter((l) => pk.packageTypeOfLine(l) === data.packageType)
      .filter((l) => !buildings.length || buildings.includes(l.building))
      .filter((l) => !scopes.length || scopes.includes(l.scope))
      .map((l) => l.id ?? "")
      .filter(Boolean);
    const def = pk.PACKAGE_DEFS[data.packageType];
    const { db, S } = await deps();
    const res = await runBatch([
      db
        .insert(S.vendorPackages)
        .values({
          projectId: run.projectId,
          packageType: data.packageType,
          label: def.label,
          csi: def.csi,
          csiTitle: null,
          csiSource: "suggested",
          buildings: JSON.stringify(buildings),
          scopes: JSON.stringify(scopes),
          lineIds: JSON.stringify(lineIds),
          responsibility: JSON.stringify(pk.EMPTY_RESPONSIBILITY),
          fictional: data.fictional === true,
          createdByKey: a.id,
        })
        .returning({ id: S.vendorPackages.id }),
      db.insert(S.vendorEvents).values({
        ...eventRow({
          requestId,
          actor: a,
          action: "package.create",
          projectId: run.projectId,
          payload: {
            packageType: data.packageType,
            buildings,
            scopes,
            lineIds,
          },
        }),
        packageId: await newId("vendor_packages"),
        result: await savedWithNewId("vendor_packages", {
          lineCount: lineIds.length,
        }),
      }),
    ]);
    if (res === "duplicate")
      return duplicateResult(requestId, {
        id: null as number | null,
        lineCount: lineIds.length,
      });
    const [row] = res[0] as { id: number }[];
    return {
      status: "saved" as const,
      id: row.id as number | null,
      lineCount: lineIds.length,
    };
  });

export type PackagePatch = Partial<{
  label: string;
  csi: string;
  csiTitle: string | null;
  csiSource: "suggested" | "project_spec";
  buildings: string[];
  scopes: string[];
  lineIds: string[];
  responsibility: Responsibility;
  requirements: string | null;
  notRequired: boolean;
  budget: PackageBudget | null;
  smallFa: SmallFaConfig | null;
}>;

export const updatePackage = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      packageId: number;
      requestId: string;
      baseRevision: number;
      patch: PackagePatch;
      reason?: string | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "change a vendor package",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const p = await ownedPackage(data.packageId);
    const x = data.patch ?? {};
    const set: Record<string, unknown> = {};
    if (x.label !== undefined) set.label = str(x.label, 160) ?? p.label;
    if (x.csi !== undefined) {
      const c = str(x.csi, 20);
      if (!c || !/^[0-9 .]{4,12}$/.test(c))
        throw new Error("CSI must be a section number, e.g. 26 51 00.");
      set.csi = c;
    }
    if (x.csiTitle !== undefined) set.csiTitle = str(x.csiTitle, 200);
    if (x.csiSource !== undefined)
      set.csiSource =
        x.csiSource === "project_spec" ? "project_spec" : "suggested";
    const arr = (v: unknown, n: number) =>
      JSON.stringify(
        (Array.isArray(v) ? v : [])
          .map((s) => str(s, 120))
          .filter(Boolean)
          .slice(0, n),
      );
    if (x.buildings !== undefined) set.buildings = arr(x.buildings, 50);
    if (x.scopes !== undefined) set.scopes = arr(x.scopes, 50);
    if (x.lineIds !== undefined) set.lineIds = arr(x.lineIds, 5000);
    if (x.responsibility !== undefined) {
      const ok = ["candela", "vendor", "owner", "others", null];
      const r = x.responsibility;
      for (const k of ["furnish", "install", "connect", "program"] as const)
        if (!ok.includes(r?.[k] ?? null))
          throw new Error(`Invalid responsibility for ${k}.`);
      set.responsibility = JSON.stringify({
        furnish: r.furnish ?? null,
        install: r.install ?? null,
        connect: r.connect ?? null,
        program: r.program ?? null,
      });
    }
    if (x.requirements !== undefined)
      set.requirements = str(x.requirements, 4000);
    if (x.notRequired !== undefined) {
      const why = str(data.reason, 500);
      if (x.notRequired && !why)
        throw new Error("Give a reason for marking the package not required.");
      set.lifecycle = x.notRequired ? "not_required" : "needs_quote";
      set.disposition = x.notRequired
        ? JSON.stringify({
            kind: "not_required",
            reason: why,
            by: a.name ?? a.id,
            at: new Date().toISOString(),
          })
        : null;
    }
    if (x.budget !== undefined)
      set.budget =
        x.budget === null ? null : JSON.stringify(validBudget(x.budget));
    if (x.smallFa !== undefined) {
      if (x.smallFa === null) set.smallFa = null;
      else {
        const { DEFAULT_SMALL_FA } = await import("@/lib/vendor/budgets");
        const tri = (b: unknown) => (b === true || b === false ? b : null);
        const s = x.smallFa;
        const rate =
          s.supplyRatePerDevice === null
            ? null
            : money(s.supplyRatePerDevice, "Device supply rate");
        set.smallFa = JSON.stringify({
          ...DEFAULT_SMALL_FA,
          enabled: s.enabled === true,
          maxDevices: Math.min(Math.max(Number(s.maxDevices) || 3, 0), 3),
          newPanel: tri(s.newPanel),
          compatibilityConfirmed: tri(s.compatibilityConfirmed),
          programmingResolved: tri(s.programmingResolved),
          supplyRatePerDevice: rate,
          reviewedBy: a.name ?? a.id,
          reviewedAt: new Date().toISOString(),
          systemId: str(s.systemId, 80),
          systemReviewedBy: str(s.systemId, 80) ? (a.name ?? a.id) : null,
        });
      }
    }
    if (!Object.keys(set).length) return { status: "noop" as const };
    const { db, S, eq, and, sql } = await deps();
    const res = await runBatch([
      guardRev({ db, sql }, "vendor_packages", p.id, data.baseRevision),
      db
        .update(S.vendorPackages)
        .set({ ...set, revision: data.baseRevision + 1, updatedAt: new Date() })
        .where(
          and(
            eq(S.vendorPackages.id, p.id),
            eq(S.vendorPackages.revision, data.baseRevision),
          ),
        ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "package.update",
          projectId: p.projectId,
          packageId: p.id,
          reason: str(data.reason, 500),
          payload: { changed: Object.keys(set), after: set },
          result: { status: "saved" },
        }),
      ),
    ]);
    if (res === "duplicate") return duplicateResult(requestId, {});
    return { status: "saved" as const };
  });

function validBudget(b: PackageBudget): PackageBudget {
  const source = str((b as { source?: string }).source, 300);
  if (!source) throw new Error("A budget needs a source.");
  const date = isDate((b as { date?: string }).date);
  if (b.kind === "estimator") {
    const allocations = (b.allocations ?? []).map((x) => ({
      building: str(x.building, 40) ?? "",
      scope: str(x.scope, 40) ?? "BASE",
      amount: money(x.amount, "Budget amount"),
    }));
    if (!allocations.length)
      throw new Error("Enter the budget amount per building/scope.");
    return {
      kind: "estimator",
      allocations,
      source,
      date,
      calc: str(b.calc, 300),
    };
  }
  if (b.kind === "profile")
    return {
      kind: "profile",
      profileId: "lumen-lighting-supply-historical@1",
      source,
      date,
    };
  if (b.kind === "cost_book") return { kind: "cost_book", source, date };
  throw new Error("Unknown budget kind.");
}

export const setPackageSuppliers = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      packageId: number;
      requestId: string;
      baseRevision: number;
      entries: {
        supplierId: number | null;
        customName: string | null;
        role: "preferred" | "alternate";
      }[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "select package suppliers",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const p = await ownedPackage(data.packageId);
    const entries = (data.entries ?? []).slice(0, 20).map((e) => {
      const role = e.role === "preferred" ? "preferred" : "alternate";
      const customName = str(e.customName, 160);
      if (!e.supplierId && !customName)
        throw new Error("Choose a supplier or enter a project-specific name.");
      return {
        packageId: p.id,
        supplierId: e.supplierId ?? null,
        customName: e.supplierId ? null : customName,
        role: role as "preferred" | "alternate",
        createdByKey: a.id,
      };
    });
    if (entries.filter((e) => e.role === "preferred").length > 1)
      throw new Error("Choose one preferred supplier; others are alternates.");
    const { db, S, eq, and, sql } = await deps();
    const stmts: unknown[] = [
      guardRev({ db, sql }, "vendor_packages", p.id, data.baseRevision),
      db
        .update(S.vendorPackages)
        .set({ revision: data.baseRevision + 1, updatedAt: new Date() })
        .where(
          and(
            eq(S.vendorPackages.id, p.id),
            eq(S.vendorPackages.revision, data.baseRevision),
          ),
        ),
      db
        .delete(S.vendorPackageSuppliers)
        .where(eq(S.vendorPackageSuppliers.packageId, p.id)),
    ];
    if (entries.length)
      stmts.push(db.insert(S.vendorPackageSuppliers).values(entries));
    stmts.push(
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "package.suppliers",
          projectId: p.projectId,
          packageId: p.id,
          payload: entries,
          result: { status: "saved" },
        }),
      ),
    );
    if ((await runBatch(stmts)) === "duplicate")
      return duplicateResult(requestId, {});
    return { status: "saved" as const };
  });

export const recordPackageDecision = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      packageId: number;
      requestId: string;
      kind: "budget_exception" | "clear_budget_exception" | "resolve_issue";
      issueId?: string | null;
      decision?: string | null;
      reason: string;
      /** Optional; the server always guards on the revision it read. */
      baseRevision?: number | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "record a package decision",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const p = await ownedPackage(data.packageId);
    const reason = str(data.reason, 1000);
    if (!reason) throw new Error("A reason is required.");
    const by = a.name ?? a.id;
    const at = new Date().toISOString();
    const set: Record<string, unknown> = {};
    if (data.kind === "budget_exception") {
      if (!p.budget)
        throw new Error(
          "Select a budget before accepting a final budget exception.",
        );
      set.budgetException = JSON.stringify({ reason, by, at });
    } else if (data.kind === "clear_budget_exception")
      set.budgetException = null;
    else {
      const issueId = str(data.issueId, 40);
      if (!issueId || !/^vi_[a-z0-9]+$/.test(issueId))
        throw new Error("Unknown issue.");
      // Only acknowledgeable (non-financial) issues of the CURRENT
      // prepared estimate can be resolved; money issues need data repair.
      const report = await currentReport(p.projectId);
      const found = report?.issues.find((i) => i.id === issueId);
      if (!found) throw new Error("That issue is no longer current — reload.");
      if (!found.acknowledgeable)
        throw new Error(
          "This issue affects the priced amount and cannot be acknowledged — fix the quote allocation, normalization, coverage or responsibility instead.",
        );
      const list = JSON.parse(p.resolutions) as Resolution[];
      set.resolutions = JSON.stringify([
        ...list.filter((r) => r.issueId !== issueId),
        {
          issueId,
          decision: str(data.decision, 200) ?? "accepted exception",
          reason,
          by,
          at,
        },
      ]);
    }
    const { db, S, eq, and, sql } = await deps();
    const expected = data.baseRevision ?? p.revision;
    const res = await runBatch([
      guardRev({ db, sql }, "vendor_packages", p.id, expected),
      db
        .update(S.vendorPackages)
        .set({ ...set, revision: expected + 1, updatedAt: new Date() })
        .where(
          and(
            eq(S.vendorPackages.id, p.id),
            eq(S.vendorPackages.revision, expected),
          ),
        ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: `package.${data.kind}`,
          projectId: p.projectId,
          packageId: p.id,
          reason,
          payload: { issueId: data.issueId ?? null },
          result: { status: "saved" },
        }),
      ),
    ]);
    if (res === "duplicate") return duplicateResult(requestId, {});
    return { status: "saved" as const };
  });

export const saveVendorProjectSettings = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      requestId: string;
      legacySubcontracts: "unrelated_keep" | "replaced_by_quotes" | null;
      alternateSharedCosts: "excluded_confirmed" | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "record vendor decisions",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const ls = ["unrelated_keep", "replaced_by_quotes", null].includes(
      data.legacySubcontracts,
    )
      ? data.legacySubcontracts
      : null;
    const alt =
      data.alternateSharedCosts === "excluded_confirmed"
        ? "excluded_confirmed"
        : null;
    const { db, S } = await deps();
    await runBatch([
      db
        .insert(S.vendorProjectSettings)
        .values({
          projectId: data.projectId,
          legacySubcontracts: ls,
          alternateSharedCosts: alt,
          decidedByKey: a.id,
          decidedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: S.vendorProjectSettings.projectId,
          set: {
            legacySubcontracts: ls,
            alternateSharedCosts: alt,
            decidedByKey: a.id,
            decidedAt: new Date(),
          },
        }),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "project.vendor_settings",
          projectId: data.projectId,
          payload: { legacySubcontracts: ls, alternateSharedCosts: alt },
          result: { status: "saved" },
        }),
      ),
    ]);
    return { status: "saved" as const };
  });

// ─── quotes ───────────────────────────────────────────────────────────────

export type QuoteInput = {
  supplierId: number | null;
  supplierName: string | null;
  contact: string | null;
  quoteNumber: string | null;
  quoteDate: string | null;
  validUntil: string | null;
  currency: string;
  amountRaw: string;
  firm: boolean;
  normalization: QuoteNormalization;
  coverage: { lineId: string; components: Component[] }[];
  allocations: Allocation[];
  included: string | null;
  excluded: string | null;
  alternatives: string | null;
  vendorItems: VendorItem[];
  subcontractTreatment:
    | "material_base"
    | "direct_adjustment"
    | "after_markup"
    | null;
  status: "rfq_prepared" | "requested" | "received";
};

async function validQuote(x: QuoteInput) {
  const { evaluateCell } = await import("@/lib/numericExpression");
  const pk = await loadPk();
  const amt = evaluateCell(String(x.amountRaw ?? ""), {
    unit: "usd",
    label: "Quote amount",
    nullable: true,
    min: 0,
    max: 1e10,
    decimals: 2,
    suffix: "$",
  });
  if (!amt.ok) throw new Error(amt.error);
  const currency = (str(x.currency, 3) ?? "USD").toUpperCase();
  if (currency !== "USD")
    throw new Error(
      "Only USD quotes are priced in this version; record the converted USD amount and keep the original as evidence.",
    );
  const taxStatuses = [
    "excluded",
    "included_itemized",
    "included_not_itemized",
    "not_applicable",
    "unknown",
  ];
  const n = x.normalization ?? { components: [], taxStatus: "unknown" };
  if (!taxStatuses.includes(n.taxStatus))
    throw new Error("Choose the tax treatment.");
  const components = (n.components ?? []).map((c) => {
    if (!pk.COMPONENTS.includes(c.component))
      throw new Error("Unknown cost component.");
    return {
      component: c.component,
      amount: money(c.amount, "Component amount"),
    };
  });
  const coverage = (x.coverage ?? [])
    .slice(0, 5000)
    .map((c) => ({
      lineId: str(c.lineId, 200) ?? "",
      components: [
        ...new Set(
          (c.components ?? []).filter((k) => pk.COMPONENTS.includes(k)),
        ),
      ],
    }))
    .filter((c) => c.lineId && c.components.length);
  const allocations = (x.allocations ?? []).slice(0, 200).map((al) => ({
    building: str(al.building, 40) ?? "",
    scope: str(al.scope, 40) ?? "BASE",
    amount: money(al.amount, "Allocation"),
  }));
  const treat = [
    null,
    "material_base",
    "direct_adjustment",
    "after_markup",
  ].includes(x.subcontractTreatment)
    ? x.subcontractTreatment
    : null;
  return {
    supplierId: x.supplierId ?? null,
    contact: str(x.contact, 200),
    quoteNumber: str(x.quoteNumber, 80),
    quoteDate: isDate(x.quoteDate),
    validUntil: isDate(x.validUntil),
    currency,
    amount: amt.stored as number | null,
    amountRaw: amt.raw || null,
    firm: x.firm !== false,
    normalization: JSON.stringify({
      components,
      taxStatus: n.taxStatus,
      note: str(n.note, 500),
    }),
    coverage: JSON.stringify(coverage),
    allocations: JSON.stringify(allocations),
    included: str(x.included, 4000),
    excluded: str(x.excluded, 4000),
    alternatives: str(x.alternatives, 4000),
    vendorItems: JSON.stringify(
      (x.vendorItems ?? []).slice(0, 2000).map((it) => ({
        item: str(it.item, 40),
        description: str(it.description, 300) ?? "",
        qty:
          typeof it.qty === "number" && Number.isFinite(it.qty) ? it.qty : null,
        unit: str(it.unit, 10),
        manufacturer: str(it.manufacturer, 120),
        model: str(it.model, 120),
        building: str(it.building, 40),
      })),
    ),
    subcontractTreatment: treat,
  };
}

/** Create a quote, or a new REVISION of an existing quote (same group). */
export const saveQuote = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      packageId: number;
      requestId: string;
      reviseQuoteId?: number | null;
      quote: QuoteInput;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "record a vendor quote",
    );
    const requestId = validRequestId(data.requestId);
    const done = await alreadyDone(requestId);
    if (done)
      return {
        status: "duplicate" as const,
        id: (done.result.id as number | undefined) ?? done.quoteId,
        revisionNo: (done.result.revisionNo as number | undefined) ?? null,
      };
    const p = await ownedPackage(data.packageId);
    const v = await validQuote(data.quote);
    const { db, S, eq, sql } = await deps();
    let supplierName = str(data.quote.supplierName, 160);
    if (v.supplierId) {
      const [s] = await db
        .select()
        .from(S.vendorSuppliers)
        .where(eq(S.vendorSuppliers.id, v.supplierId));
      if (!s) throw new Error("That supplier no longer exists.");
      supplierName = s.name;
    }
    if (!supplierName)
      throw new Error(
        "Choose a supplier or enter a project-specific supplier name.",
      );
    let quoteGroup = `qg_${requestId}`;
    if (data.reviseQuoteId) {
      const prev = await ownedQuote(data.reviseQuoteId);
      if (prev.packageId !== p.id)
        throw new Error("That quote belongs to another package.");
      quoteGroup = prev.quoteGroup;
    }
    const status: QuoteStatus = [
      "rfq_prepared",
      "requested",
      "received",
    ].includes(data.quote.status)
      ? data.quote.status
      : "received";
    // Revision number assigned inside the transaction; the unique
    // (group, revision) index turns a concurrent revision into a retry,
    // never a duplicate version.
    const newQuote = sql`currval(pg_get_serial_sequence('vendor_quotes', 'id'))`;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await runBatch([
          db
            .insert(S.vendorQuotes)
            .values({
              ...v,
              supplierName,
              packageId: p.id,
              projectId: p.projectId,
              quoteGroup,
              revisionNo: sql`(SELECT coalesce(max(revision_no), 0) + 1 FROM vendor_quotes WHERE quote_group = ${quoteGroup})`,
              status,
              createdByKey: a.id,
              createdByName: a.name,
            })
            .returning({
              id: S.vendorQuotes.id,
              revisionNo: S.vendorQuotes.revisionNo,
            }),
          db.insert(S.vendorEvents).values({
            ...eventRow({
              requestId,
              actor: a,
              action: data.reviseQuoteId ? "quote.revise" : "quote.create",
              projectId: p.projectId,
              packageId: p.id,
              toStatus: status,
              payload: { ...v, supplierName, quoteGroup },
            }),
            quoteId: sql<number>`${newQuote}`,
            result: sql<string>`json_build_object('status', 'saved', 'id', ${newQuote}, 'revisionNo', (SELECT revision_no FROM vendor_quotes WHERE id = ${newQuote}))::text`,
          }),
        ]);
        if (res === "duplicate")
          return duplicateResult(requestId, {
            id: null as number | null,
            revisionNo: null as number | null,
          });
        const [row] = res[0] as { id: number; revisionNo: number }[];
        return {
          status: "saved" as const,
          id: row.id as number | null,
          revisionNo: row.revisionNo as number | null,
        };
      } catch (e) {
        const m = `${(e as Error)?.message ?? ""} ${String((e as { cause?: { message?: string } })?.cause?.message ?? "")}`;
        if (attempt < 4 && /vendor_quotes_group_rev_idx/.test(m)) continue;
        throw e;
      }
    }
  });

/** Edit a NOT-yet-accepted quote's reviewed record (accepted → revise). */
export const updateQuote = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      requestId: string;
      baseRevision: number;
      quote: QuoteInput;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor("edit a vendor quote");
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const q = await ownedQuote(data.quoteId);
    if (["accepted", "superseded"].includes(q.status))
      throw new Error(
        "Accepted/superseded quotes are frozen — record a new revision instead.",
      );
    const v = await validQuote(data.quote);
    const { db, S, eq, and, notInArray, sql } = await deps();
    const rest = v;
    const res = await runBatch([
      guardRev({ db, sql }, "vendor_quotes", q.id, data.baseRevision),
      db
        .update(S.vendorQuotes)
        .set({
          ...rest,
          supplierId: q.supplierId,
          revision: data.baseRevision + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(S.vendorQuotes.id, q.id),
            eq(S.vendorQuotes.revision, data.baseRevision),
            notInArray(S.vendorQuotes.status, ["accepted", "superseded"]),
          ),
        ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "quote.update",
          projectId: q.projectId,
          packageId: q.packageId,
          quoteId: q.id,
          payload: {
            before: {
              amount: q.amount,
              normalization: q.normalization,
              coverage: q.coverage,
              allocations: q.allocations,
            },
            after: rest,
          },
          result: { status: "saved" },
        }),
      ),
    ]);
    if (res === "duplicate") return duplicateResult(requestId, {});
    return { status: "saved" as const };
  });

export const transitionQuote = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      requestId: string;
      baseRevision: number;
      to: QuoteStatus;
      reason?: string | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "change a quote status",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const pk = await loadPk();
    const q = await ownedQuote(data.quoteId);
    if (data.to === "accepted")
      throw new Error("Use Accept (with allocations) to accept a quote.");
    if (!pk.canTransition(q.status, data.to))
      throw new Error(
        `A ${pk.LIFECYCLE_LABEL[q.status]} quote cannot move to ${pk.LIFECYCLE_LABEL[data.to]}.`,
      );
    const reason = str(data.reason, 1000);
    if ((data.to === "declined" || data.to === "superseded") && !reason)
      throw new Error("Give a reason.");
    const { db, S, eq, and, sql } = await deps();
    const stmts: unknown[] = [
      guardRev({ db, sql }, "vendor_quotes", q.id, data.baseRevision, {
        status: q.status,
      }),
      db
        .update(S.vendorQuotes)
        .set({
          status: data.to,
          revision: data.baseRevision + 1,
          updatedAt: new Date(),
          ...(data.to === "declined" || data.to === "superseded"
            ? {
                reviewerKey: a.id,
                decisionReason: reason,
                decidedAt: new Date(),
              }
            : {}),
        })
        .where(
          and(
            eq(S.vendorQuotes.id, q.id),
            eq(S.vendorQuotes.revision, data.baseRevision),
            eq(S.vendorQuotes.status, q.status),
          ),
        ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          result: { status: "saved" },
          action: "quote.status",
          projectId: q.projectId,
          packageId: q.packageId,
          quoteId: q.id,
          fromStatus: q.status,
          toStatus: data.to,
          reason,
        }),
      ),
    ];
    if (data.to === "superseded")
      stmts.push(
        db
          .delete(S.vendorCoverageLocks)
          .where(eq(S.vendorCoverageLocks.quoteId, q.id)),
      );
    if ((await runBatch(stmts)) === "duplicate")
      return duplicateResult(requestId, {});
    return { status: "saved" as const };
  });

const lockKeysOf = (q: { packageId: number; coverage: string }) => {
  const cov = JSON.parse(q.coverage) as {
    lineId: string;
    components: Component[];
  }[];
  if (!cov.length) return [`P:${q.packageId}|*`];
  return cov.flatMap((c) => c.components.map((k) => `L:${c.lineId}|${k}`));
};

/**
 * Accept a reviewed quote. Prior revisions of the same quote and any
 * accepted quotes named in `replaceQuoteIds` are superseded in the SAME
 * transaction; any other overlap is refused (and the unique lock index
 * refuses concurrent overlap the pre-check could not see).
 */
export const acceptQuote = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      requestId: string;
      baseRevision: number;
      reason: string;
      replaceQuoteIds?: number[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "accept a vendor quote",
    );
    const requestId = validRequestId(data.requestId);
    const done = await alreadyDone(requestId);
    if (done)
      return {
        status: "duplicate" as const,
        superseded: (done.result.superseded as number[] | undefined) ?? [],
      };
    const q = await ownedQuote(data.quoteId);
    if (q.status === "accepted")
      return { status: "noop" as const, superseded: [] as number[] };
    if (q.status !== "under_review")
      throw new Error(
        "Move the quote to Under review before accepting it — a received quote is not accepted by default.",
      );
    const reason = str(data.reason, 1000);
    if (!reason) throw new Error("Give an acceptance reason.");
    const { normalizationProblems } = await import("@/lib/vendor/apply");
    const n = JSON.parse(q.normalization) as QuoteNormalization;
    const probs = normalizationProblems(q.amount, n);
    if (probs.length)
      throw new Error(
        `Review the quote normalization first: ${probs.join("; ")}.`,
      );
    // Freeze the covered scope (line identity, qty, unit, product, spec,
    // takeoff version) so a later scope change is detected as stale.
    const fingerprints = await freezeCoverage(q.projectId, q.coverage);
    const { db, S, eq, and, sql, inArray } = await deps();
    const accepted = await db
      .select()
      .from(S.vendorQuotes)
      .where(
        and(
          eq(S.vendorQuotes.packageId, q.packageId),
          eq(S.vendorQuotes.status, "accepted"),
        ),
      );
    const keys = new Set(lockKeysOf(q));
    const replace = new Set(data.replaceQuoteIds ?? []);
    const supersede: typeof accepted = [];
    for (const o of accepted) {
      const overlap = lockKeysOf(o).some(
        (k) =>
          keys.has(k) ||
          k.startsWith("P:") ||
          [...keys].some((x) => x.startsWith("P:")),
      );
      if (o.quoteGroup === q.quoteGroup || replace.has(o.id)) supersede.push(o);
      else if (overlap)
        throw new Error(
          `Accepted quote #${o.id} (${o.supplierName}) already covers part of this scope. Competing quotes never add up — choose to replace it, or narrow the coverage to non-overlapping lines with explicit allocations.`,
        );
    }
    const stmts: unknown[] = [
      guardRev({ db, sql }, "vendor_quotes", q.id, data.baseRevision, {
        status: "under_review",
      }),
      ...supersede.map((o) =>
        guardRev({ db, sql }, "vendor_quotes", o.id, o.revision, {
          status: "accepted",
        }),
      ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "quote.accept",
          projectId: q.projectId,
          packageId: q.packageId,
          quoteId: q.id,
          fromStatus: q.status,
          toStatus: "accepted",
          reason,
          payload: {
            supersedes: supersede.map((s) => s.id),
            amount: q.amount,
            allocations: JSON.parse(q.allocations),
            coverage: JSON.parse(q.coverage),
            fingerprints: fingerprints.length,
          },
          result: { status: "saved", superseded: supersede.map((s) => s.id) },
        }),
      ),
    ];
    if (supersede.length) {
      const ids = supersede.map((s) => s.id);
      stmts.push(
        db
          .delete(S.vendorCoverageLocks)
          .where(inArray(S.vendorCoverageLocks.quoteId, ids)),
        db
          .update(S.vendorQuotes)
          .set({
            status: "superseded",
            decisionReason: `superseded by quote #${q.id}: ${reason}`,
            reviewerKey: a.id,
            decidedAt: new Date(),
            updatedAt: new Date(),
            revision: sql`${S.vendorQuotes.revision} + 1`,
          })
          .where(
            and(
              inArray(S.vendorQuotes.id, ids),
              eq(S.vendorQuotes.status, "accepted"),
            ),
          ),
      );
      for (const s of supersede)
        stmts.push(
          db.insert(S.vendorEvents).values(
            eventRow({
              requestId: `${requestId}:sup:${s.id}`,
              actor: a,
              action: "quote.supersede",
              projectId: q.projectId,
              packageId: q.packageId,
              quoteId: s.id,
              fromStatus: "accepted",
              toStatus: "superseded",
              reason: `replaced by #${q.id}`,
            }),
          ),
        );
    }
    stmts.push(
      db.insert(S.vendorCoverageLocks).values(
        [...keys].map((k) => ({
          projectId: q.projectId,
          lockKey: k,
          quoteId: q.id,
        })),
      ),
      db
        .update(S.vendorQuotes)
        .set({
          status: "accepted",
          reviewerKey: a.id,
          decisionReason: reason,
          decidedAt: new Date(),
          revision: data.baseRevision + 1,
          scopeFingerprints: JSON.stringify(fingerprints),
          scopeConfirmation: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(S.vendorQuotes.id, q.id),
            eq(S.vendorQuotes.revision, data.baseRevision),
            eq(S.vendorQuotes.status, "under_review"),
          ),
        ),
      db
        .update(S.vendorPackages)
        .set({ lifecycle: "accepted", updatedAt: new Date() })
        .where(eq(S.vendorPackages.id, q.packageId)),
    );
    if ((await runBatch(stmts)) === "duplicate")
      return duplicateResult(requestId, { superseded: [] as number[] });
    return { status: "saved" as const, superseded: supersede.map((s) => s.id) };
  });

/**
 * Current fingerprints of a quote's covered lines (latest takeoff of the
 * project). Refuses coverage of lines no longer in the reviewed scope.
 */
async function freezeCoverage(projectId: number, coverageJson: string) {
  const cov = JSON.parse(coverageJson) as { lineId: string }[];
  if (!cov.length) return [];
  const run = await latestRun(projectId);
  const prep = run
    ? await (await import("@/server/estimating")).preparedForRun(run)
    : null;
  const { fingerprintLine } = await import("@/lib/vendor/apply");
  const byId = new Map((prep?.scopeLines ?? []).map((l) => [l.id ?? "", l]));
  const version = run
    ? `takeoff ${run.id}@${run.updatedAt.toISOString()}`
    : null;
  const missing = cov.filter((c) => !byId.has(c.lineId));
  if (missing.length)
    throw new Error(
      `Coverage references ${missing.length} line(s) no longer in the reviewed scope (${missing
        .slice(0, 3)
        .map((m) => m.lineId)
        .join(", ")}) — revise the quote coverage first.`,
    );
  return cov.map((c) =>
    fingerprintLine(
      byId.get(c.lineId) as NonNullable<ReturnType<typeof byId.get>>,
      version,
    ),
  );
}

/**
 * Re-confirm an accepted quote against the CURRENT scope after a scope
 * change (persisted action with reason). The accepted amount is unchanged;
 * re-freezing records that the estimator confirmed the vendor's price
 * still covers the changed scope. Otherwise record a quote revision.
 */
export const reconfirmQuoteScope = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      requestId: string;
      baseRevision: number;
      reason: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "re-confirm accepted quote scope",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return duplicateResult(requestId, {});
    const q = await ownedQuote(data.quoteId);
    if (q.status !== "accepted")
      throw new Error("Only an accepted quote's scope can be re-confirmed.");
    const reason = str(data.reason, 1000);
    if (!reason)
      throw new Error(
        "Give the reason the accepted price still covers the changed scope.",
      );
    const fingerprints = await freezeCoverage(q.projectId, q.coverage);
    const before = q.scopeFingerprints
      ? (JSON.parse(q.scopeFingerprints) as unknown[])
      : null;
    const { db, S, eq, and, sql } = await deps();
    const res = await runBatch([
      guardRev({ db, sql }, "vendor_quotes", q.id, data.baseRevision, {
        status: "accepted",
      }),
      db
        .update(S.vendorQuotes)
        .set({
          scopeFingerprints: JSON.stringify(fingerprints),
          scopeConfirmation: JSON.stringify({
            reason,
            by: a.name ?? a.id,
            at: new Date().toISOString(),
          }),
          revision: data.baseRevision + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(S.vendorQuotes.id, q.id),
            eq(S.vendorQuotes.revision, data.baseRevision),
          ),
        ),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "quote.reconfirm_scope",
          projectId: q.projectId,
          packageId: q.packageId,
          quoteId: q.id,
          reason,
          payload: { before, after: fingerprints },
          result: { status: "saved" },
        }),
      ),
    ]);
    if (res === "duplicate") return duplicateResult(requestId, {});
    return { status: "saved" as const };
  });

export const uploadQuoteEvidence = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      quoteId: number;
      requestId: string;
      fileName: string;
      base64: string;
      contentType: string;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor(
      "attach quote evidence",
    );
    const requestId = validRequestId(data.requestId);
    if (await alreadyDone(requestId)) return { status: "duplicate" as const };
    const q = await ownedQuote(data.quoteId);
    const bytes = Uint8Array.from(
      Buffer.from(String(data.base64 ?? ""), "base64"),
    );
    if (!bytes.length) throw new Error("The file is empty.");
    if (bytes.length > 25 * 1024 * 1024)
      throw new Error("Attachments are limited to 25 MB.");
    const { createHash } = await import("node:crypto");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const name = (str(data.fileName, 160) ?? "quote").replace(
      /[^A-Za-z0-9._ -]/g,
      "_",
    );
    const allowed = [
      "application/pdf",
      "text/plain",
      "image/png",
      "image/jpeg",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "message/rfc822",
    ];
    const ct = allowed.includes(data.contentType)
      ? data.contentType
      : "application/octet-stream";
    const key = `uploads/vendor-quotes/${q.projectId}/${q.id}/${sha256.slice(0, 16)}-${name}`;
    const { uploadFile } = await import("@/server/s3/client");
    await uploadFile(key, bytes, { contentType: ct });
    const entry = {
      name,
      sha256,
      key,
      contentType: ct,
      size: bytes.length,
      by: a.id,
      at: new Date().toISOString(),
    };
    const { db, S, eq, sql } = await deps();
    // Merge inside the UPDATE (row-locked), so concurrent uploads append
    // instead of overwriting each other's read-modify-write.
    const res = await runBatch([
      db
        .update(S.vendorQuotes)
        .set({
          evidence: sql`(SELECT (coalesce(jsonb_agg(e), '[]'::jsonb) || jsonb_build_array(${JSON.stringify(entry)}::jsonb))::text FROM jsonb_array_elements(coalesce(nullif(${S.vendorQuotes.evidence}, ''), '[]')::jsonb) e WHERE e->>'sha256' IS DISTINCT FROM ${sha256})`,
          updatedAt: new Date(),
        })
        .where(eq(S.vendorQuotes.id, q.id)),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "quote.evidence",
          projectId: q.projectId,
          packageId: q.packageId,
          quoteId: q.id,
          payload: { name, sha256, size: bytes.length },
          result: { status: "saved", sha256 },
        }),
      ),
    ]);
    if (res === "duplicate") return duplicateResult(requestId, { sha256 });
    return { status: "saved" as const, sha256 };
  });

export const quoteEvidenceUrl = createServerFn({ method: "GET" })
  .inputValidator((input: { quoteId: number; sha256: string }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("open quote evidence");
    const q = await ownedQuote(data.quoteId);
    const ev = (
      JSON.parse(q.evidence) as { sha256: string; key: string }[]
    ).find((e) => e.sha256 === data.sha256);
    if (!ev?.key?.startsWith(`uploads/vendor-quotes/${q.projectId}/${q.id}/`))
      throw new Error("Attachment not found.");
    const { getPresignedUrl } = await import("@/server/s3/client");
    return { url: await getPresignedUrl(ev.key, { expiresIn: 300 }) };
  });

// ─── project view, comparison, RFQ ────────────────────────────────────────

export const getProjectVendor = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view vendor packages");
    const run = await ownedRun(data.projectId, data.takeoffId);
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    const { db, S, eq, desc, inArray } = await deps();
    const pkgs = await db
      .select()
      .from(S.vendorPackages)
      .where(eq(S.vendorPackages.projectId, run.projectId))
      .orderBy(S.vendorPackages.id);
    const ids = pkgs.map((p) => p.id);
    const quotes = ids.length
      ? await db
          .select()
          .from(S.vendorQuotes)
          .where(inArray(S.vendorQuotes.packageId, ids))
          .orderBy(desc(S.vendorQuotes.createdAt))
      : [];
    const sups = ids.length
      ? await db
          .select()
          .from(S.vendorPackageSuppliers)
          .where(inArray(S.vendorPackageSuppliers.packageId, ids))
      : [];
    const events = await db
      .select()
      .from(S.vendorEvents)
      .where(eq(S.vendorEvents.projectId, run.projectId))
      .orderBy(desc(S.vendorEvents.createdAt))
      .limit(300);
    const rfqs = await db
      .select({
        id: S.vendorRfqs.id,
        version: S.vendorRfqs.version,
        draft: S.vendorRfqs.draft,
        packageIds: S.vendorRfqs.packageIds,
        fileSha256: S.vendorRfqs.fileSha256,
        createdByKey: S.vendorRfqs.createdByKey,
        createdAt: S.vendorRfqs.createdAt,
      })
      .from(S.vendorRfqs)
      .where(eq(S.vendorRfqs.projectId, run.projectId))
      .orderBy(desc(S.vendorRfqs.createdAt));
    const [settings] = await db
      .select()
      .from(S.vendorProjectSettings)
      .where(eq(S.vendorProjectSettings.projectId, run.projectId));
    const { compareQuote } = await import("@/lib/vendor/compare");
    const asOf = new Date().toISOString().slice(0, 10);
    const scope = prep?.scopeLines ?? [];
    const { packageTypeOfLine } = await loadPk();
    return {
      asOf,
      buildings: [...new Set(scope.map((l) => l.building))],
      scopes: [...new Set(scope.map((l) => l.scope))],
      legacySubcontracts: prep?.st.subcontracts.value ?? null,
      settings: settings
        ? {
            legacySubcontracts: settings.legacySubcontracts,
            alternateSharedCosts: settings.alternateSharedCosts,
          }
        : { legacySubcontracts: null, alternateSharedCosts: null },
      lines: scope.map((l) => ({
        id: l.id ?? "",
        building: l.building,
        scope: l.scope,
        description: l.description,
        qty: l.qty,
        unit: l.unit,
        manufacturer: l.manufacturer ?? null,
        model: l.model ?? null,
        packageType: packageTypeOfLine(l),
        dwg: l.dwg,
      })),
      report: (prep?.vendor ?? null) as VendorReport | null,
      trace: prep?.trace ?? null,
      packages: pkgs.map((p) => ({
        ...p,
        buildings: JSON.parse(p.buildings) as string[],
        scopes: JSON.parse(p.scopes) as string[],
        lineIds: JSON.parse(p.lineIds) as string[],
        responsibility: JSON.parse(p.responsibility) as Responsibility,
        budget: p.budget ? (JSON.parse(p.budget) as PackageBudget) : null,
        budgetException: p.budgetException
          ? (JSON.parse(p.budgetException) as {
              reason: string;
              by: string | null;
              at: string;
            })
          : null,
        smallFa: p.smallFa ? (JSON.parse(p.smallFa) as SmallFaConfig) : null,
        resolutions: JSON.parse(p.resolutions) as Resolution[],
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
        suppliers: sups
          .filter((s) => s.packageId === p.id)
          .map((s) => ({
            id: s.id,
            supplierId: s.supplierId,
            customName: s.customName,
            role: s.role,
          })),
      })),
      quotes: quotes.map((q) => {
        const pkg = pkgs.find((p) => p.id === q.packageId);
        const allocations = JSON.parse(q.allocations) as Allocation[];
        return {
          ...q,
          normalization: JSON.parse(q.normalization) as QuoteNormalization,
          coverage: JSON.parse(q.coverage) as {
            lineId: string;
            components: Component[];
          }[],
          allocations,
          vendorItems: JSON.parse(q.vendorItems) as VendorItem[],
          evidence: JSON.parse(q.evidence) as {
            name: string;
            sha256: string;
            size?: number;
            by?: string;
            at?: string;
          }[],
          createdAt: q.createdAt.toISOString(),
          updatedAt: q.updatedAt.toISOString(),
          decidedAt: q.decidedAt?.toISOString() ?? null,
          discrepancies: compareQuote({
            scope,
            lineIds: pkg ? (JSON.parse(pkg.lineIds) as string[]) : [],
            items: JSON.parse(q.vendorItems),
            validUntil: q.validUntil,
            asOf,
            amount: q.amount,
            allocations,
          }),
        };
      }),
      events: events.map((e) => ({
        ...e,
        createdAt: e.createdAt.toISOString(),
      })),
      rfqs: rfqs.map((r) => ({
        ...r,
        packageIds: JSON.parse(r.packageIds) as number[],
        createdAt: r.createdAt.toISOString(),
      })),
    };
  });

/**
 * Build the vendor-facing RFQ workbook from the reviewed scope (the same
 * `scopeLines` pricing uses), record it, and mark packages RFQ PREPARED.
 * Nothing is sent: delivery is a separate, explicit user action.
 */
export const prepareRfq = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      takeoffId: number;
      requestId: string;
      packageIds: number[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { a, validRequestId } = await sessionActorFor("prepare an RFQ");
    const requestId = validRequestId(data.requestId);
    // A retried request returns the SAME stored file/version/hash — checked
    // before anything is rebuilt.
    const stored = await storedRfq(requestId);
    if (stored) return stored;
    const run = await ownedRun(data.projectId, data.takeoffId);
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    if (!prep) throw new Error("This takeoff has no reviewed scope yet.");
    const { db, S, eq, and, inArray, sql } = await deps();
    const ids = (data.packageIds ?? []).filter(Number.isInteger);
    if (!ids.length) throw new Error("Choose at least one package.");
    const pkgs = await db
      .select()
      .from(S.vendorPackages)
      .where(
        and(
          eq(S.vendorPackages.projectId, run.projectId),
          inArray(S.vendorPackages.id, ids),
        ),
      );
    if (pkgs.length !== ids.length)
      throw new Error("A selected package belongs to another project.");
    const ps = await db
      .select()
      .from(S.vendorPackageSuppliers)
      .where(inArray(S.vendorPackageSuppliers.packageId, ids));
    const supIds = ps.map((s) => s.supplierId).filter((x): x is number => !!x);
    const sups = supIds.length
      ? await db
          .select()
          .from(S.vendorSuppliers)
          .where(inArray(S.vendorSuppliers.id, supIds))
      : [];
    const { buildRfqSheets, RFQ_FORMAT_VERSION } = await import(
      "@/lib/vendor/rfq"
    );
    const { writeXlsx } = await import("@/lib/takeoff/xlsxWriter");
    const unresolved = [
      ...new Set(
        prep.scopeLines
          .filter((l) => l.scope === "UNRESOLVED" || l.qty === null)
          .map(
            (l) =>
              `"${l.description}" ${l.qty === null ? "quantity unknown" : "BASE/alternate unresolved"}`,
          ),
      ),
      ...pkgs
        .filter((p) => {
          const r = JSON.parse(p.responsibility) as Record<string, unknown>;
          return ["furnish", "install", "connect", "program"].some(
            (k) => !r?.[k],
          );
        })
        .map(
          (p) =>
            `${p.label}: furnish/install/connect/program responsibility not yet confirmed`,
        ),
    ];
    const [project] = await db
      .select({ name: S.projects.name })
      .from(S.projects)
      .where(eq(S.projects.id, run.projectId));
    const generatedAt = new Date().toISOString();
    const { createHash } = await import("node:crypto");
    const projectName = project?.name ?? `Project ${run.projectId}`;
    const pkgInputs = pkgs.map((p) => ({
      id: p.id,
      type: p.packageType as PackageType,
      label: p.label,
      csi: p.csi,
      csiTitle: p.csiTitle,
      lineIds: JSON.parse(p.lineIds),
      responsibility: JSON.parse(p.responsibility),
      requirements: p.requirements,
      // Vendor-facing name and role ONLY — internal supplier notes,
      // preference notes and historical prices never enter an RFQ.
      suppliers: ps
        .filter((s) => s.packageId === p.id)
        .map((s) => ({
          name: s.supplierId
            ? (sups.find((x) => x.id === s.supplierId)?.name ?? "Supplier")
            : (s.customName ?? "Supplier"),
          role: s.role,
        })),
    }));
    for (let attempt = 0; ; attempt++) {
      const [last] = await db
        .select({ v: sql<number>`coalesce(max(${S.vendorRfqs.version}), 0)` })
        .from(S.vendorRfqs)
        .where(eq(S.vendorRfqs.projectId, run.projectId));
      const version = Number(last?.v ?? 0) + 1;
      const { sheets, rows } = buildRfqSheets({
        projectName,
        addenda: prep.st.addenda,
        version,
        generatedAt,
        draft: unresolved.length > 0,
        draftReasons: unresolved,
        scope: prep.scopeLines,
        packages: pkgInputs,
      });
      const bytes = writeXlsx(sheets, {
        title: `RFQ v${version}`,
        creator: "",
      });
      const fileSha256 = createHash("sha256").update(bytes).digest("hex");
      const scopeHash = createHash("sha256")
        .update(JSON.stringify(rows))
        .digest("hex");
      const fileName = `RFQ-v${version}-${projectName.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}.xlsx`;
      const base64 = Buffer.from(bytes).toString("base64");
      const result = {
        fileName,
        version,
        rows: rows.length,
        draft: unresolved.length > 0,
        sent: false,
        fileSha256,
      };
      try {
        const res = await runBatch([
          db.insert(S.vendorRfqs).values({
            projectId: run.projectId,
            takeoffId: run.id,
            packageIds: JSON.stringify(ids),
            version,
            draft: unresolved.length > 0,
            scopeHash,
            fileSha256,
            rows: JSON.stringify(rows),
            requestId,
            fileName,
            fileBase64: base64,
            generatedAt,
            createdByKey: a.id,
          }),
          db
            .update(S.vendorPackages)
            .set({ lifecycle: "rfq_prepared", updatedAt: new Date() })
            .where(
              and(
                inArray(S.vendorPackages.id, ids),
                eq(S.vendorPackages.lifecycle, "needs_quote"),
              ),
            ),
          db.insert(S.vendorEvents).values(
            eventRow({
              requestId,
              actor: a,
              action: "rfq.prepare",
              projectId: run.projectId,
              payload: {
                version,
                packageIds: ids,
                rows: rows.length,
                fileSha256,
                format: RFQ_FORMAT_VERSION,
                sent: false,
              },
              result,
            }),
          ),
        ]);
        if (res === "duplicate") {
          const again = await storedRfq(requestId);
          if (again) return again;
          throw new Error("This request was already applied.");
        }
        return { ...result, base64 };
      } catch (e) {
        const m = `${(e as Error)?.message ?? ""} ${String((e as { cause?: { message?: string } })?.cause?.message ?? "")}`;
        if (attempt < 4 && /vendor_rfqs_project_version_idx/.test(m)) continue;
        throw e;
      }
    }
  });

/** The stored artifact of an already-prepared RFQ request (identical bytes). */
async function storedRfq(requestId: string) {
  const { db, S, eq } = await deps();
  const [r] = await db
    .select()
    .from(S.vendorRfqs)
    .where(eq(S.vendorRfqs.requestId, requestId));
  if (!r?.fileBase64) return null;
  return {
    fileName: r.fileName ?? `RFQ-v${r.version}.xlsx`,
    base64: r.fileBase64,
    version: r.version,
    rows: (JSON.parse(r.rows) as unknown[]).length,
    draft: r.draft,
    sent: false as const,
    fileSha256: r.fileSha256,
  };
}

export const vendorDashboard = createServerFn({ method: "GET" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view the vendor dashboard");
    const { db, S, eq } = await deps();
    const pkgs = await db
      .select({ p: S.vendorPackages, projectName: S.projects.name })
      .from(S.vendorPackages)
      .innerJoin(S.projects, eq(S.projects.id, S.vendorPackages.projectId));
    const quotes = await db.select().from(S.vendorQuotes);
    const ps = await db.select().from(S.vendorPackageSuppliers);
    const sups = await db
      .select({ id: S.vendorSuppliers.id, name: S.vendorSuppliers.name })
      .from(S.vendorSuppliers);
    const takeoffs = await db
      .select({
        id: S.lightingTakeoffs.id,
        projectId: S.lightingTakeoffs.projectId,
      })
      .from(S.lightingTakeoffs);
    const asOf = new Date().toISOString().slice(0, 10);
    // Readiness comes from THE prepared estimate (same as the detailed
    // view): stale, partially accepted, superseded, unallocated or
    // responsibility-blocked packages never look complete here.
    const reports = new Map<number, VendorReport | null>();
    for (const pid of new Set(pkgs.map((x) => x.p.projectId))) {
      try {
        reports.set(pid, await currentReport(pid));
      } catch {
        reports.set(pid, null);
      }
    }
    return pkgs.map(({ p, projectName }) => {
      const report = reports.get(p.projectId) ?? null;
      const rp = report?.packages.find((x) => x.id === p.id) ?? null;
      const pIssues = (report?.issues ?? []).filter(
        (i) =>
          i.packageId === p.id && i.severity === "blocker" && !i.resolution,
      );
      const qs = quotes.filter((q) => q.packageId === p.id);
      const acc = qs.filter((q) => q.status === "accepted");
      const pending = qs.filter(
        (q) => q.status === "received" || q.status === "under_review",
      );
      const expired = acc.filter((q) => q.validUntil && q.validUntil < asOf);
      const budget = p.budget ? (JSON.parse(p.budget) as PackageBudget) : null;
      const budgetAmt =
        budget?.kind === "estimator"
          ? budget.allocations.reduce((s, x) => s + x.amount, 0)
          : null;
      const issues: string[] = [];
      if (!report)
        issues.push(
          "readiness unknown — no prepared estimate for this project",
        );
      for (const i of pIssues) issues.push(i.category.replace(/_/g, " "));
      if (p.lifecycle !== "not_required" && !acc.length)
        issues.push(
          budget ? "budget only — no accepted quote" : "missing quote",
        );
      if (expired.length) issues.push("expired accepted quote");
      if (pending.length)
        issues.push(`${pending.length} quote(s) pending decision`);
      for (const q of acc) {
        const al = JSON.parse(q.allocations) as Allocation[];
        if (
          al.length &&
          Math.round(al.reduce((s, x) => s + x.amount, 0) * 100) !==
            Math.round((q.amount ?? 0) * 100)
        )
          issues.push("allocation mismatch");
      }
      const ready = rp?.ready === true;
      const stale = pIssues.some((i) => i.category === "stale_coverage");
      const next =
        p.lifecycle === "not_required" && ready
          ? "—"
          : stale
            ? "Re-confirm scope or revise quote"
            : acc.length && !ready
              ? "Fix blocking vendor issues"
              : expired.length
                ? "Re-confirm or re-quote"
                : acc.length
                  ? "Check coverage"
                  : pending.length
                    ? "Review & accept"
                    : qs.some((q) => q.status === "requested")
                      ? "Await vendor"
                      : p.lifecycle === "rfq_prepared"
                        ? "Send RFQ (outside the app) and mark requested"
                        : "Prepare RFQ";
      const run = takeoffs
        .filter((t) => t.projectId === p.projectId)
        .sort((x, y) => y.id - x.id)[0];
      return {
        id: p.id,
        projectId: p.projectId,
        projectName,
        takeoffId: run?.id ?? null,
        label: p.label,
        packageType: p.packageType,
        buildings: JSON.parse(p.buildings) as string[],
        scopes: JSON.parse(p.scopes) as string[],
        lifecycle: p.lifecycle,
        suppliers: ps
          .filter((s) => s.packageId === p.id)
          .map(
            (s) =>
              `${s.supplierId ? (sups.find((x) => x.id === s.supplierId)?.name ?? "?") : s.customName} (${s.role})`,
          ),
        ready,
        openBlockers: rp?.openBlockers ?? null,
        basis: rp
          ? rp.basis === "accepted" && !ready
            ? "accepted (not ready)"
            : rp.basis.replace(/_/g, " ")
          : acc.length
            ? "accepted (readiness unknown)"
            : budget
              ? p.budgetException
                ? "budget (final exception)"
                : "budget (provisional)"
              : p.lifecycle === "not_required"
                ? "not required"
                : "unknown",
        amount: acc.length
          ? acc.reduce((s, q) => s + (q.amount ?? 0), 0)
          : budgetAmt,
        validUntil:
          acc
            .map((q) => q.validUntil)
            .filter(Boolean)
            .sort()[0] ?? null,
        issues: [...new Set(issues)],
        next,
        fictional: p.fictional,
      };
    });
  },
);
