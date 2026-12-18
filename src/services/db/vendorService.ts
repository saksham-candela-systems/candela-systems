/**
 * Vendor packages, suppliers, quotes, RFQs (Part 4).
 *
 * Every mutation: session actor (never the request body), validated input,
 * idempotency key (vendor_events.request_id is unique — a retried request is
 * reported as a duplicate, not applied twice), and an append-only event.
 * Accept/supersede run as ONE Neon batch transaction with a revision guard;
 * accepted coverage is locked per (project, line|component) by a unique
 * index, so two concurrent acceptances cannot both hold the same scope.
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
  const { getDb } = await import("@/lib/db");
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
    })
    .from(S.vendorEvents)
    .where(eq(S.vendorEvents.requestId, requestId));
  return e ?? null;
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
  };
}

async function runBatch(stmts: unknown[]) {
  const { db } = await deps();
  try {
    await db.batch(stmts as unknown as Parameters<typeof db.batch>[0]);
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
    if (/vendor_events_request_idx/.test(msg + cause))
      throw new Error("This request was already applied.");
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
    if (done) return { status: "duplicate" as const, id: done.supplierId };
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
      const [row] = await db
        .insert(S.vendorSuppliers)
        .values({ ...v, createdByKey: a.id })
        .returning({ id: S.vendorSuppliers.id });
      await db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "supplier.create",
          supplierId: row.id,
          payload: v,
        }),
      );
      return { status: "saved" as const, id: row.id };
    }
    const [before] = await db
      .select()
      .from(S.vendorSuppliers)
      .where(eq(S.vendorSuppliers.id, data.id));
    if (!before) throw new Error("That supplier no longer exists.");
    await runBatch([
      db.execute(
        sql`SELECT 1 / (SELECT count(*)::int FROM vendor_suppliers WHERE id = ${data.id} AND revision = ${data.baseRevision ?? -1}) AS ok`,
      ),
      db
        .update(S.vendorSuppliers)
        .set({ ...v, revision: before.revision + 1, updatedAt: new Date() })
        .where(eq(S.vendorSuppliers.id, data.id)),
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
        }),
      ),
    ]);
    return { status: "saved" as const, id: data.id };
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
    if (done) return { status: "duplicate" as const, id: done.packageId };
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
    const [row] = await db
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
      .returning({ id: S.vendorPackages.id });
    await db.insert(S.vendorEvents).values(
      eventRow({
        requestId,
        actor: a,
        action: "package.create",
        projectId: run.projectId,
        packageId: row.id,
        payload: {
          packageType: data.packageType,
          buildings,
          scopes,
          lineIds,
        },
      }),
    );
    return { status: "saved" as const, id: row.id, lineCount: lineIds.length };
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
      if (x.notRequired && !str(data.reason, 500))
        throw new Error("Give a reason for marking the package not required.");
      set.lifecycle = x.notRequired ? "not_required" : "needs_quote";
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
        });
      }
    }
    if (!Object.keys(set).length) return { status: "noop" as const };
    const { db, S, eq, sql } = await deps();
    await runBatch([
      db.execute(
        sql`SELECT 1 / (SELECT count(*)::int FROM vendor_packages WHERE id = ${p.id} AND revision = ${data.baseRevision}) AS ok`,
      ),
      db
        .update(S.vendorPackages)
        .set({ ...set, revision: p.revision + 1, updatedAt: new Date() })
        .where(eq(S.vendorPackages.id, p.id)),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: "package.update",
          projectId: p.projectId,
          packageId: p.id,
          reason: str(data.reason, 500),
          payload: { changed: Object.keys(set), after: set },
        }),
      ),
    ]);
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
    const { db, S, eq } = await deps();
    const { sql } = await import("drizzle-orm");
    const stmts: unknown[] = [
      db.execute(
        sql`SELECT 1 / (SELECT count(*)::int FROM vendor_packages WHERE id = ${p.id} AND revision = ${data.baseRevision}) AS ok`,
      ),
      db
        .update(S.vendorPackages)
        .set({ revision: p.revision + 1, updatedAt: new Date() })
        .where(eq(S.vendorPackages.id, p.id)),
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
        }),
      ),
    );
    await runBatch(stmts);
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
    const { db, S, eq } = await deps();
    await runBatch([
      db
        .update(S.vendorPackages)
        .set({ ...set, revision: p.revision + 1, updatedAt: new Date() })
        .where(eq(S.vendorPackages.id, p.id)),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
          action: `package.${data.kind}`,
          projectId: p.projectId,
          packageId: p.id,
          reason,
          payload: { issueId: data.issueId ?? null },
        }),
      ),
    ]);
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
    if (done) return { status: "duplicate" as const, id: done.quoteId };
    const p = await ownedPackage(data.packageId);
    const v = await validQuote(data.quote);
    const { db, S, eq, desc } = await deps();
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
    let revisionNo = 1;
    if (data.reviseQuoteId) {
      const prev = await ownedQuote(data.reviseQuoteId);
      if (prev.packageId !== p.id)
        throw new Error("That quote belongs to another package.");
      quoteGroup = prev.quoteGroup;
      const [last] = await db
        .select({ r: S.vendorQuotes.revisionNo })
        .from(S.vendorQuotes)
        .where(eq(S.vendorQuotes.quoteGroup, quoteGroup))
        .orderBy(desc(S.vendorQuotes.revisionNo))
        .limit(1);
      revisionNo = (last?.r ?? 0) + 1;
    }
    const status: QuoteStatus = [
      "rfq_prepared",
      "requested",
      "received",
    ].includes(data.quote.status)
      ? data.quote.status
      : "received";
    const [row] = await db
      .insert(S.vendorQuotes)
      .values({
        ...v,
        supplierName,
        packageId: p.id,
        projectId: p.projectId,
        quoteGroup,
        revisionNo,
        status,
        createdByKey: a.id,
        createdByName: a.name,
      })
      .returning({ id: S.vendorQuotes.id });
    await db.insert(S.vendorEvents).values(
      eventRow({
        requestId,
        actor: a,
        action: data.reviseQuoteId ? "quote.revise" : "quote.create",
        projectId: p.projectId,
        packageId: p.id,
        quoteId: row.id,
        toStatus: status,
        payload: { ...v, supplierName, revisionNo },
      }),
    );
    return { status: "saved" as const, id: row.id, revisionNo };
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
    const { db, S, eq, sql } = await deps();
    const rest = v;
    await runBatch([
      db.execute(
        sql`SELECT 1 / (SELECT count(*)::int FROM vendor_quotes WHERE id = ${q.id} AND revision = ${data.baseRevision}) AS ok`,
      ),
      db
        .update(S.vendorQuotes)
        .set({
          ...rest,
          supplierId: q.supplierId,
          revision: q.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(S.vendorQuotes.id, q.id)),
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
        }),
      ),
    ]);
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
    const { db, S, eq, sql } = await deps();
    const stmts: unknown[] = [
      db.execute(
        sql`SELECT 1 / (SELECT count(*)::int FROM vendor_quotes WHERE id = ${q.id} AND revision = ${data.baseRevision} AND status = ${q.status}) AS ok`,
      ),
      db
        .update(S.vendorQuotes)
        .set({
          status: data.to,
          revision: q.revision + 1,
          updatedAt: new Date(),
          ...(data.to === "declined" || data.to === "superseded"
            ? {
                reviewerKey: a.id,
                decisionReason: reason,
                decidedAt: new Date(),
              }
            : {}),
        })
        .where(eq(S.vendorQuotes.id, q.id)),
      db.insert(S.vendorEvents).values(
        eventRow({
          requestId,
          actor: a,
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
    await runBatch(stmts);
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
      return { status: "duplicate" as const, superseded: [] as number[] };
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
      db.execute(
        sql`SELECT 1 / (SELECT count(*)::int FROM vendor_quotes WHERE id = ${q.id} AND revision = ${data.baseRevision} AND status = 'under_review') AS ok`,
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
          },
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
          .where(inArray(S.vendorQuotes.id, ids)),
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
          revision: q.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(S.vendorQuotes.id, q.id)),
      db
        .update(S.vendorPackages)
        .set({ lifecycle: "accepted", updatedAt: new Date() })
        .where(eq(S.vendorPackages.id, q.packageId)),
    );
    await runBatch(stmts);
    return { status: "saved" as const, superseded: supersede.map((s) => s.id) };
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
    const ev = JSON.parse(q.evidence) as {
      name: string;
      sha256: string | null;
      key: string | null;
    }[];
    const next = [
      ...ev.filter((e) => e.sha256 !== sha256),
      {
        name,
        sha256,
        key,
        contentType: ct,
        size: bytes.length,
        by: a.id,
        at: new Date().toISOString(),
      },
    ];
    const { db, S, eq } = await deps();
    await runBatch([
      db
        .update(S.vendorQuotes)
        .set({ evidence: JSON.stringify(next), updatedAt: new Date() })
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
        }),
      ),
    ]);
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
    const run = await ownedRun(data.projectId, data.takeoffId);
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    if (!prep) throw new Error("This takeoff has no reviewed scope yet.");
    const { db, S, eq, and, inArray, desc } = await deps();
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
    const [last] = await db
      .select({ v: S.vendorRfqs.version })
      .from(S.vendorRfqs)
      .where(eq(S.vendorRfqs.projectId, run.projectId))
      .orderBy(desc(S.vendorRfqs.version))
      .limit(1);
    const version = (last?.v ?? 0) + 1;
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
    const { sheets, rows } = buildRfqSheets({
      projectName: project?.name ?? `Project ${run.projectId}`,
      addenda: prep.st.addenda,
      version,
      generatedAt,
      draft: unresolved.length > 0,
      draftReasons: unresolved,
      scope: prep.scopeLines,
      packages: pkgs.map((p) => ({
        id: p.id,
        type: p.packageType as PackageType,
        label: p.label,
        csi: p.csi,
        csiTitle: p.csiTitle,
        lineIds: JSON.parse(p.lineIds),
        responsibility: JSON.parse(p.responsibility),
        requirements: p.requirements,
        suppliers: ps
          .filter((s) => s.packageId === p.id)
          .map((s) => ({
            name: s.supplierId
              ? (sups.find((x) => x.id === s.supplierId)?.name ?? "Supplier")
              : (s.customName ?? "Supplier"),
            role: s.role,
          })),
      })),
    });
    const bytes = writeXlsx(sheets, { title: `RFQ v${version}`, creator: "" });
    const { createHash } = await import("node:crypto");
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");
    const scopeHash = createHash("sha256")
      .update(JSON.stringify(rows))
      .digest("hex");
    const done = await alreadyDone(requestId);
    if (!done) {
      const stmts: unknown[] = [
        db.insert(S.vendorRfqs).values({
          projectId: run.projectId,
          takeoffId: run.id,
          packageIds: JSON.stringify(ids),
          version,
          draft: unresolved.length > 0,
          scopeHash,
          fileSha256,
          rows: JSON.stringify(rows),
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
          }),
        ),
      ];
      await runBatch(stmts);
    }
    return {
      fileName: `RFQ-v${version}-${(project?.name ?? "project").replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}.xlsx`,
      base64: Buffer.from(bytes).toString("base64"),
      version,
      rows: rows.length,
      draft: unresolved.length > 0,
      sent: false,
    };
  });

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
    return pkgs.map(({ p, projectName }) => {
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
      const next =
        p.lifecycle === "not_required"
          ? "—"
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
        basis: acc.length
          ? "accepted"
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
        issues,
        next,
        fictional: p.fictional,
      };
    });
  },
);
