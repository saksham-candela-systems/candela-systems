/**
 * Server-only: atomic editable-table writes with change history.
 *
 * One call = one database transaction (Neon HTTP batch) containing, per
 * row: a revision guard (aborts the whole transaction when the editor's
 * base revision is stale), the domain write (numbers stay numbers), the raw
 * cell-entry upserts, the revision bump and the append-only change events.
 * Either all of it commits or none of it does, so data and history cannot
 * disagree. A retried request (same requestId) is detected and not applied
 * twice.
 *
 * Plain module (not a server function): import it dynamically from inside a
 * createServerFn handler only.
 */
import "@tanstack/react-start/server-only";
import type { TypedValue } from "@/lib/editableFields";

export type Actor = {
  kind: "user" | "system" | "ai" | "import" | "rebuild";
  /** Stable account identifier (lower-cased email) or source id; never a token. */
  id: string | null;
  name: string | null;
  email: string | null;
  sourceRef?: string | null;
};

/** The signed-in person, from the server session (never the request body). */
export async function sessionActor(action: string): Promise<Actor> {
  const { requireViewer } = await import("@/server/viewer");
  const v = await requireViewer(action);
  // Same rule as actorKeyOf: email, else the platform's stable subject id.
  const subject = (v as { subjectId?: string | null }).subjectId;
  return {
    kind: "user",
    id: v.email ?? (subject ? `subject:${subject}` : null),
    name: v.name ?? null,
    email: v.email ?? null,
  };
}

export class StaleEditError extends Error {
  constructor(
    public info: {
      rowId: string;
      currentRevision: number;
      changedBy: string | null;
      changedAt: string | null;
    },
  ) {
    super(
      `This row was changed by ${info.changedBy ?? "someone else"}${info.changedAt ? ` at ${info.changedAt}` : ""} after you opened it. Your edit was not saved — reload to see the current values, then edit again.`,
    );
    this.name = "StaleEditError";
  }
}

export type CellWrite = {
  field: string;
  /** null = remove the stored raw entry (plain value / cleared). */
  raw: string | null;
  value: number | null;
  unit: string;
};

export type EventDraft = {
  field: string;
  operation: "update" | "create" | "delete" | "status" | "bulk_update";
  beforeRaw: string | null;
  afterRaw: string | null;
  beforeValue: TypedValue;
  afterValue: TypedValue;
  unit: string | null;
};

export type RowCommit = {
  rowId: string;
  rowLabel: string;
  /** null = no revision check (system/rebuild writes). */
  baseRevision: number | null;
  domainWrite: PromiseLike<unknown> | PromiseLike<unknown>[] | null;
  cells: CellWrite[];
  events: EventDraft[];
};

const REQUEST_RE = /^[A-Za-z0-9_-]{8,80}$/;
export function validRequestId(id: unknown): string {
  if (typeof id !== "string" || !REQUEST_RE.test(id))
    throw new Error("Missing or invalid request id.");
  return id;
}

async function deps() {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

function isDivZero(e: unknown): boolean {
  const x = e as { code?: string; message?: string; cause?: unknown };
  if (x?.code === "22012" || /division by zero/i.test(String(x?.message ?? "")))
    return true;
  return x?.cause ? isDivZero(x.cause) : false;
}
function isUniqueViolation(e: unknown): boolean {
  const x = e as { code?: string; message?: string; cause?: unknown };
  if (
    x?.code === "23505" ||
    /duplicate key|unique constraint/i.test(String(x?.message ?? ""))
  )
    return true;
  return x?.cause ? isUniqueViolation(x.cause) : false;
}

export async function currentRevisions(
  entityTable: string,
  rowIds: string[],
): Promise<Record<string, number>> {
  if (!rowIds.length) return {};
  const { db, S, and, eq, inArray } = await deps();
  const rows = await db
    .select({
      rowId: S.editRevisions.rowId,
      revision: S.editRevisions.revision,
    })
    .from(S.editRevisions)
    .where(
      and(
        eq(S.editRevisions.entityTable, entityTable),
        inArray(S.editRevisions.rowId, rowIds),
      ),
    );
  const out: Record<string, number> = {};
  for (const id of rowIds) out[id] = 0;
  for (const r of rows) out[r.rowId] = r.revision;
  return out;
}

export async function cellInputsFor(entityTable: string, rowIds: string[]) {
  if (!rowIds.length) return [];
  const { db, S, and, eq, inArray } = await deps();
  return db
    .select()
    .from(S.cellInputs)
    .where(
      and(
        eq(S.cellInputs.entityTable, entityTable),
        inArray(S.cellInputs.rowId, rowIds),
      ),
    );
}

async function alreadyApplied(requestId: string): Promise<boolean> {
  const { db, S, eq } = await deps();
  const [hit] = await db
    .select({ id: S.changeEvents.id })
    .from(S.changeEvents)
    .where(eq(S.changeEvents.requestId, requestId))
    .limit(1);
  return !!hit;
}

export async function commitEdits(opts: {
  entityTable: string;
  scopeKey: string;
  projectId: number | null;
  requestId: string;
  actor: Actor;
  rows: RowCommit[];
}): Promise<{
  status: "saved" | "duplicate" | "noop";
  revisions: Record<string, number>;
}> {
  const { db, S, and, eq, sql } = await deps();
  if (await alreadyApplied(opts.requestId))
    return { status: "duplicate", revisions: {} };
  const rows = opts.rows.filter((r) => r.events.length > 0);
  if (!rows.length) return { status: "noop", revisions: {} };

  await db
    .insert(S.editRevisions)
    .values(
      rows.map((r) => ({ entityTable: opts.entityTable, rowId: r.rowId })),
    )
    .onConflictDoNothing();

  const batchId = `${opts.requestId}`;
  const stmts: unknown[] = [];
  for (const r of rows) {
    if (r.baseRevision !== null)
      stmts.push(
        db.execute(sql`
          SELECT 1 / (
            SELECT count(*)::int FROM (
              SELECT 1 FROM edit_revisions
              WHERE entity_table = ${opts.entityTable} AND row_id = ${r.rowId}
                AND revision = ${r.baseRevision}
              FOR UPDATE
            ) cur
          ) AS revision_ok`),
      );
    if (Array.isArray(r.domainWrite)) stmts.push(...r.domainWrite);
    else if (r.domainWrite) stmts.push(r.domainWrite);
    for (const c of r.cells) {
      if (c.raw === null)
        stmts.push(
          db
            .delete(S.cellInputs)
            .where(
              and(
                eq(S.cellInputs.entityTable, opts.entityTable),
                eq(S.cellInputs.rowId, r.rowId),
                eq(S.cellInputs.field, c.field),
              ),
            ),
        );
      else {
        const { EXPR_LANG_VERSION } = await import("@/lib/numericExpression");
        stmts.push(
          db
            .insert(S.cellInputs)
            .values({
              projectId: opts.projectId,
              entityTable: opts.entityTable,
              rowId: r.rowId,
              field: c.field,
              rawText: c.raw,
              evaluatedValue: c.value,
              unit: c.unit,
              langVersion: EXPR_LANG_VERSION,
              updatedByKey: opts.actor.id,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [
                S.cellInputs.entityTable,
                S.cellInputs.rowId,
                S.cellInputs.field,
              ],
              set: {
                rawText: c.raw,
                evaluatedValue: c.value,
                unit: c.unit,
                langVersion: EXPR_LANG_VERSION,
                updatedByKey: opts.actor.id,
                updatedAt: new Date(),
              },
            }),
        );
      }
    }
    stmts.push(
      db
        .update(S.editRevisions)
        .set({
          revision: sql`${S.editRevisions.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(S.editRevisions.entityTable, opts.entityTable),
            eq(S.editRevisions.rowId, r.rowId),
          ),
        ),
    );
  }
  const events = rows.flatMap((r) =>
    r.events.map((e) => ({
      projectId: opts.projectId,
      scopeKey: opts.scopeKey,
      entityTable: opts.entityTable,
      rowId: r.rowId,
      rowLabel: r.rowLabel.slice(0, 300),
      field: e.field,
      operation:
        rows.length > 1 && e.operation === "update"
          ? ("bulk_update" as const)
          : e.operation,
      beforeRaw: e.beforeRaw,
      afterRaw: e.afterRaw,
      beforeValue:
        e.beforeValue === null ? null : JSON.stringify(e.beforeValue),
      afterValue: e.afterValue === null ? null : JSON.stringify(e.afterValue),
      unit: e.unit,
      actorKind: opts.actor.kind,
      actorId: opts.actor.id,
      actorName: opts.actor.name,
      actorEmail: opts.actor.email,
      sourceRef: opts.actor.sourceRef ?? null,
      sourceRevision: r.baseRevision === null ? null : r.baseRevision + 1,
      batchId,
      requestId: opts.requestId,
    })),
  );
  stmts.push(db.insert(S.changeEvents).values(events));

  try {
    if (typeof (db as { batch?: unknown }).batch === "function")
      await db.batch(stmts as unknown as Parameters<typeof db.batch>[0]);
    // In-memory test doubles only (Neon HTTP always has batch).
    else for (const st of stmts) await (st as PromiseLike<unknown>);
  } catch (e) {
    if (isUniqueViolation(e)) {
      if (await alreadyApplied(opts.requestId))
        return { status: "duplicate", revisions: {} };
      throw new StaleEditError({
        rowId: rows[0].rowId,
        currentRevision: -1,
        changedBy: null,
        changedAt: null,
      });
    }
    if (isDivZero(e)) {
      if (await alreadyApplied(opts.requestId))
        return { status: "duplicate", revisions: {} };
      const stale = rows.find((r) => r.baseRevision !== null) as RowCommit;
      const revs = await currentRevisions(opts.entityTable, [stale.rowId]);
      const [last] = await db
        .select()
        .from(S.changeEvents)
        .where(
          and(
            eq(S.changeEvents.entityTable, opts.entityTable),
            eq(S.changeEvents.rowId, stale.rowId),
          ),
        )
        .orderBy(sql`${S.changeEvents.id} desc`)
        .limit(1);
      throw new StaleEditError({
        rowId: stale.rowId,
        currentRevision: revs[stale.rowId] ?? 0,
        changedBy: last?.actorName ?? last?.actorEmail ?? null,
        changedAt: last?.createdAt
          ? new Date(last.createdAt).toISOString()
          : null,
      });
    }
    throw e;
  }
  const revisions: Record<string, number> = {};
  for (const r of rows)
    if (r.baseRevision !== null) revisions[r.rowId] = r.baseRevision + 1;
  return { status: "saved", revisions };
}

export type HistoryFilter = {
  scopeKey: string;
  rowId?: string | null;
  field?: string | null;
  actorId?: string | null;
  from?: string | null;
  to?: string | null;
  page?: number;
  pageSize?: number;
};

export async function listHistory(f: HistoryFilter) {
  const { db, S, and, eq, gte, lte, desc, count } = await deps();
  const conds = [eq(S.changeEvents.scopeKey, f.scopeKey)];
  if (f.rowId) conds.push(eq(S.changeEvents.rowId, f.rowId));
  if (f.field) conds.push(eq(S.changeEvents.field, f.field));
  if (f.actorId === "__none__") {
    const { isNull } = await import("drizzle-orm");
    conds.push(isNull(S.changeEvents.actorId));
  } else if (f.actorId) conds.push(eq(S.changeEvents.actorId, f.actorId));
  const day = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;
  if (f.from && day.test(f.from))
    conds.push(gte(S.changeEvents.createdAt, new Date(f.from)));
  if (f.to && day.test(f.to))
    conds.push(lte(S.changeEvents.createdAt, new Date(f.to)));
  const where = and(...conds);
  const size = Math.min(100, Math.max(5, f.pageSize ?? 25));
  const page = Math.max(1, Math.floor(f.page ?? 1));
  const [{ n }] = await db
    .select({ n: count() })
    .from(S.changeEvents)
    .where(where);
  const events = await db
    .select()
    .from(S.changeEvents)
    .where(where)
    .orderBy(desc(S.changeEvents.createdAt), desc(S.changeEvents.id))
    .limit(size)
    .offset((page - 1) * size);
  const actors = await db
    .selectDistinct({
      actorId: S.changeEvents.actorId,
      actorName: S.changeEvents.actorName,
      actorKind: S.changeEvents.actorKind,
    })
    .from(S.changeEvents)
    .where(eq(S.changeEvents.scopeKey, f.scopeKey));
  const parse = (v: string | null) =>
    v ? (JSON.parse(v) as TypedValue) : null;
  return {
    total: Number(n),
    page,
    pageSize: size,
    actors,
    events: events.map((e) => ({
      id: e.id,
      at: new Date(e.createdAt).toISOString(),
      rowId: e.rowId,
      rowLabel: e.rowLabel,
      entityTable: e.entityTable,
      field: e.field,
      operation: e.operation,
      beforeRaw: e.beforeRaw,
      afterRaw: e.afterRaw,
      beforeValue: parse(e.beforeValue),
      afterValue: parse(e.afterValue),
      unit: e.unit,
      actorKind: e.actorKind,
      actorId: e.actorId,
      actorName: e.actorName,
      actorEmail: e.actorEmail,
      sourceRef: e.sourceRef,
      batchId: e.batchId,
    })),
  };
}
