/**
 * Historical supplier list import (preview / apply) and company per-package
 * supplier preferences. Sends no email and creates no quotes. Every change
 * is attributed to the session actor and recorded in vendor_events.
 */
import { createServerFn } from "@tanstack/react-start";

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

const STALE =
  "This preference was changed by someone else after you opened it. Nothing was saved — reload and try again.";

async function actorFor(
  actor: import("@/server/cellEdits").Actor,
  rawRequestId: string,
) {
  const { validRequestId } = await import("@/server/cellEdits");
  const requestId = validRequestId(rawRequestId);
  const { db, S, eq } = await deps();
  const [done] = await db
    .select({ id: S.vendorEvents.id })
    .from(S.vendorEvents)
    .where(eq(S.vendorEvents.requestId, requestId));
  return { actor, requestId, duplicate: !!done };
}

type AuditInput = {
  requestId: string;
  actor: { id: string | null; name: string | null };
  action: string;
  supplierId?: number | null;
  payload: unknown;
};
const auditRow = (o: AuditInput) => ({
  requestId: o.requestId,
  action: o.action,
  supplierId: o.supplierId ?? null,
  payload: JSON.stringify(o.payload).slice(0, 20_000),
  actorKey: o.actor.id,
  actorName: o.actor.name,
});
async function audit(o: AuditInput) {
  const { db, S } = await deps();
  await db.insert(S.vendorEvents).values(auditRow(o));
}

export const previewSupplierImport = createServerFn({ method: "GET" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("preview the supplier import");
    const { planSuppliers } = await import("@/server/company/supplierImport");
    const { plan, alreadyImported, company, emptyPackages } =
      await planSuppliers();
    return {
      alreadyImported,
      company,
      emptyPackages,
      counts: plan.counts,
      conflicts: plan.conflicts,
      suppliers: plan.suppliers.map((s) => ({
        name: s.name,
        action: s.action,
        packageTypes: s.packageTypes,
      })),
      preferences: plan.preferences.map((p) => ({
        packageType: p.packageType,
        rank: p.rank,
        name: p.name,
        note: p.note,
        action: p.action,
      })),
    };
  },
);

export const applySupplierImport = createServerFn({ method: "POST" })
  .inputValidator((input: { requestId: string }) => input)
  .handler(async ({ data }) => {
    const { actor, requestId, duplicate } = await actorFor(
      await (await import("@/server/cellEdits")).sessionActor(
        "import the supplier list",
      ),
      data.requestId,
    );
    if (duplicate) return { status: "duplicate" as const };
    const { applySuppliers } = await import("@/server/company/supplierImport");
    const res = await applySuppliers({ key: actor.id, name: actor.name });
    await audit({
      requestId,
      actor,
      action: "company.supplier_import",
      payload: res,
    });
    return res;
  });

export const listCompanyPreferences = createServerFn({ method: "GET" })
  .inputValidator((input: { packageType?: string | null }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view supplier preferences");
    const { companyPreferencesFor } = await import(
      "@/server/company/supplierPrefs"
    );
    return companyPreferencesFor(data.packageType ?? null);
  });

/** Sets the rank order of a package's preferences (ids in new order). */
export const reorderPreferences = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      requestId: string;
      packageType: string;
      order: { id: number; revision: number }[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { actor, requestId, duplicate } = await actorFor(
      await (await import("@/server/cellEdits")).sessionActor(
        "change supplier preferences",
      ),
      data.requestId,
    );
    if (duplicate) return { status: "duplicate" as const };
    const { db, S, eq, and, sql } = await deps();
    const rows = await db
      .select()
      .from(S.vendorSupplierPreferences)
      .where(
        and(
          eq(S.vendorSupplierPreferences.workspaceKey, "default"),
          eq(S.vendorSupplierPreferences.packageType, data.packageType),
        ),
      );
    if (
      rows.length !== data.order.length ||
      !data.order.every((o) => rows.some((r) => r.id === o.id))
    )
      throw new Error(STALE);
    const stmts: unknown[] = [];
    data.order.forEach((o, i) => {
      stmts.push(
        db.execute(
          sql`SELECT 1 / (SELECT count(*)::int FROM vendor_supplier_preferences WHERE id = ${o.id} AND revision = ${o.revision}) AS ok`,
        ),
        db
          .update(S.vendorSupplierPreferences)
          .set({
            rank: i + 1,
            userEdited: true,
            revision: o.revision + 1,
            updatedAt: new Date(),
          })
          .where(eq(S.vendorSupplierPreferences.id, o.id)),
      );
    });
    stmts.push(
      db.insert(S.vendorEvents).values(
        auditRow({
          requestId,
          actor,
          action: "company.preference_reorder",
          payload: {
            packageType: data.packageType,
            before: rows.map((r) => ({ id: r.id, rank: r.rank })),
            after: data.order.map((o, i) => ({ id: o.id, rank: i + 1 })),
          },
        }),
      ),
    );
    await runBatch(stmts);
    return { status: "saved" as const };
  });

export const addPreference = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      requestId: string;
      packageType: string;
      supplierId: number;
      note: string | null;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { actor, requestId, duplicate } = await actorFor(
      await (await import("@/server/cellEdits")).sessionActor(
        "change supplier preferences",
      ),
      data.requestId,
    );
    if (duplicate) return { status: "duplicate" as const };
    const { isPackageType } = await import("@/lib/vendor/packages");
    if (!isPackageType(data.packageType))
      throw new Error("Unknown package type.");
    const { db, S, eq, and, max } = await deps();
    const [sup] = await db
      .select({ id: S.vendorSuppliers.id })
      .from(S.vendorSuppliers)
      .where(eq(S.vendorSuppliers.id, data.supplierId));
    if (!sup) throw new Error("That supplier no longer exists.");
    const [{ m }] = await db
      .select({ m: max(S.vendorSupplierPreferences.rank) })
      .from(S.vendorSupplierPreferences)
      .where(
        and(
          eq(S.vendorSupplierPreferences.workspaceKey, "default"),
          eq(S.vendorSupplierPreferences.packageType, data.packageType),
        ),
      );
    const note = data.note?.trim().slice(0, 1000) || null;
    const [row] = await db
      .insert(S.vendorSupplierPreferences)
      .values({
        packageType: data.packageType,
        supplierId: data.supplierId,
        rank: (m ?? 0) + 1,
        note,
        origin: "user",
        userEdited: true,
      })
      .onConflictDoNothing()
      .returning({ id: S.vendorSupplierPreferences.id });
    if (!row)
      throw new Error("That supplier is already listed for this package.");
    await audit({
      requestId,
      actor,
      action: "company.preference_add",
      supplierId: data.supplierId,
      payload: { id: row.id, packageType: data.packageType, note },
    });
    return { status: "saved" as const, id: row.id };
  });

export const removePreference = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { requestId: string; id: number; revision: number }) => input,
  )
  .handler(async ({ data }) => {
    const { actor, requestId, duplicate } = await actorFor(
      await (await import("@/server/cellEdits")).sessionActor(
        "change supplier preferences",
      ),
      data.requestId,
    );
    if (duplicate) return { status: "duplicate" as const };
    const { db, S, eq, and } = await deps();
    const [before] = await db
      .select()
      .from(S.vendorSupplierPreferences)
      .where(eq(S.vendorSupplierPreferences.id, data.id));
    if (!before || before.revision !== data.revision) throw new Error(STALE);
    const del = await db
      .delete(S.vendorSupplierPreferences)
      .where(
        and(
          eq(S.vendorSupplierPreferences.id, data.id),
          eq(S.vendorSupplierPreferences.revision, data.revision),
        ),
      )
      .returning({ id: S.vendorSupplierPreferences.id });
    if (!del.length) throw new Error(STALE);
    await audit({
      requestId,
      actor,
      action: "company.preference_remove",
      supplierId: before.supplierId,
      payload: {
        before: { ...before, createdAt: undefined, updatedAt: undefined },
      },
    });
    return { status: "saved" as const };
  });

async function runBatch(stmts: unknown[]) {
  const { db } = await deps();
  try {
    await db.batch(stmts as unknown as Parameters<typeof db.batch>[0]);
  } catch (e) {
    const x = e as { message?: string; cause?: { message?: string } };
    if (/division by zero/i.test(`${x?.message} ${x?.cause?.message ?? ""}`))
      throw new Error(STALE);
    throw e;
  }
}
