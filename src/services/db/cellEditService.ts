/**
 * Editable-table saves with arithmetic entry and change history.
 *
 * Every save takes RAW cell text only; the server parses/evaluates it with
 * the shared grammar, writes the evaluated number to the domain column,
 * keeps the raw text in cell_inputs and appends change events — all in one
 * transaction, guarded by the row revision the editor started from.
 */
import { createServerFn } from "@tanstack/react-start";

type Edits = Record<string, string | null>;

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

async function takeoffRun(projectId: number, runId: number) {
  const { db, S, eq } = await deps();
  const [run] = await db
    .select()
    .from(S.takeoffRuns)
    .where(eq(S.takeoffRuns.id, runId));
  if (!run) throw new Error("That takeoff no longer exists.");
  const scope = run.projectId ?? (run.draftId ? -run.draftId : null);
  if (scope !== projectId)
    throw new Error("That takeoff belongs to another project.");
  return run;
}

const scopeOfRun = (runId: number) => `takeoff_rows:run:${runId}`;

function cleanEdits(e: unknown): Edits {
  if (!e || typeof e !== "object" || Array.isArray(e))
    throw new Error("Nothing to save.");
  const out: Edits = {};
  for (const [k, v] of Object.entries(e as Record<string, unknown>)) {
    if (!/^[a-zA-Z]{1,40}$/.test(k)) throw new Error("Unknown field.");
    if (v !== null && typeof v !== "string") throw new Error("Enter text.");
    out[k] = v as string | null;
  }
  return out;
}

type RowItem = { rowId: string; baseRevision: number; edits: Edits };

function cleanItems(items: unknown): RowItem[] {
  if (!Array.isArray(items) || !items.length)
    throw new Error("Nothing to save.");
  if (items.length > 500) throw new Error("Save at most 500 rows at once.");
  return items.map((i) => {
    const it = i as RowItem;
    if (typeof it.rowId !== "string" || !it.rowId)
      throw new Error("Row id missing.");
    if (!Number.isInteger(it.baseRevision) || it.baseRevision < 0)
      throw new Error("Row revision missing.");
    return {
      rowId: it.rowId,
      baseRevision: it.baseRevision,
      edits: cleanEdits(it.edits),
    };
  });
}

/**
 * Saves edits to one or more takeoff rows. Atomic: when any cell is invalid
 * nothing is saved and every rejected cell is reported.
 */
export const saveTakeoffRowCells = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      runId: number;
      requestId: string;
      items: RowItem[];
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("edit takeoff rows");
    const { sessionActor, commitEdits, validRequestId, cellInputsFor } =
      await import("@/server/cellEdits");
    const actor = await sessionActor("edit takeoff rows");
    const requestId = validRequestId(data.requestId);
    const items = cleanItems(data.items);
    const run = await takeoffRun(data.projectId, data.runId);
    const { db, S, and, eq, inArray } = await deps();
    const ids = [...new Set(items.map((i) => i.rowId))];
    const rows = await db
      .select()
      .from(S.takeoffRows)
      .where(
        and(eq(S.takeoffRows.runId, run.id), inArray(S.takeoffRows.id, ids)),
      );
    if (rows.length !== ids.length)
      throw new Error("Some rows are not part of this takeoff.");
    const cells = await cellInputsFor("takeoff_rows", ids);
    const { planRowEdit } = await import("@/lib/cellEditPlan");
    const rejected: { rowId: string; field: string; error: string }[] = [];
    const commits = [];
    for (const it of items) {
      const row = rows.find((r) => r.id === it.rowId) as (typeof rows)[number];
      const mine = Object.fromEntries(
        cells
          .filter((c) => c.rowId === row.id)
          .map((c) => [c.field, { raw: c.rawText, value: c.evaluatedValue }]),
      );
      const plan = planRowEdit("takeoff_rows", row, mine, it.edits);
      if (!plan.ok) {
        for (const [field, error] of Object.entries(plan.errors))
          rejected.push({ rowId: row.id, field, error });
        continue;
      }
      const set: Record<string, unknown> = { ...plan.set };
      const events = [...plan.events];
      // A hand-typed quantity is a manual quantity unless the basis is set.
      if ("qty" in set && it.edits.qtyBasis === undefined) {
        const basis = set.qty === null ? "unknown" : "manual";
        if (basis !== row.qtyBasis) {
          set.qtyBasis = basis;
          events.push({
            field: "qtyBasis",
            operation: "update",
            beforeRaw: row.qtyBasis,
            afterRaw: basis,
            beforeValue: { s: row.qtyBasis },
            afterValue: { s: basis },
            unit: null,
          });
        }
      }
      if ("materialRate" in set || "laborHours" in set) {
        set.rateStatus = "manual";
        set.rateSource = `Entered by ${actor.name ?? actor.email ?? "reviewer"}`;
      }
      if (events.length) {
        set.reviewStatus =
          row.reviewStatus === "rejected" ? "rejected" : "edited";
        set.updatedAt = new Date();
      }
      commits.push({
        rowId: row.id,
        rowLabel: row.description,
        baseRevision: it.baseRevision,
        domainWrite: Object.keys(set).length
          ? db
              .update(S.takeoffRows)
              .set(set)
              .where(eq(S.takeoffRows.id, row.id))
          : null,
        cells: plan.cells,
        events,
      });
    }
    if (rejected.length)
      return {
        ok: false as const,
        status: "rejected" as const,
        rejected,
        accepted: commits.map((c) => c.rowId),
        revisions: {} as Record<string, number>,
      };
    const r = await commitEdits({
      entityTable: "takeoff_rows",
      scopeKey: scopeOfRun(run.id),
      projectId: run.projectId ?? null,
      requestId,
      actor,
      rows: commits,
    });
    if (r.status === "saved") {
      await db
        .update(S.takeoffRuns)
        .set({ revision: run.revision + 1, updatedAt: new Date() })
        .where(eq(S.takeoffRuns.id, run.id));
    }
    return {
      ok: true as const,
      status: r.status,
      rejected: [],
      accepted: commits.map((c) => c.rowId),
      revisions: r.revisions,
    };
  });

/** Raw entries + row revisions for a takeoff's rows (for the editable cells). */
export const getTakeoffCellState = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; runId: number }) => input)
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view this takeoff");
    const run = await takeoffRun(data.projectId, data.runId);
    const { db, S, eq } = await deps();
    const rows = await db
      .select({ id: S.takeoffRows.id })
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.runId, run.id));
    const ids = rows.map((r) => r.id);
    const { cellInputsFor, currentRevisions } = await import(
      "@/server/cellEdits"
    );
    const [cells, revisions] = await Promise.all([
      cellInputsFor("takeoff_rows", ids),
      currentRevisions("takeoff_rows", ids),
    ]);
    return {
      revisions,
      cells: cells.map((c) => ({
        rowId: c.rowId,
        field: c.field,
        raw: c.rawText,
        value: c.evaluatedValue,
      })),
    };
  });

/** Read-only change history for one table (optionally one row). */
export const listTableHistory = createServerFn({ method: "GET" })
  .inputValidator(
    (input: {
      table:
        | "takeoff_rows"
        | "cost_book_company_rates"
        | "estimate_rows"
        | "estimating_config";
      takeoffId?: number;
      projectId?: number;
      runId?: number;
      setId?: number;
      rowId?: string | null;
      field?: string | null;
      actorId?: string | null;
      from?: string | null;
      to?: string | null;
      page?: number;
      pageSize?: number;
    }) => input,
  )
  .handler(async ({ data }) => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("view change history");
    let scopeKey: string;
    if (data.table === "takeoff_rows") {
      if (data.projectId === undefined || data.runId === undefined)
        throw new Error("Choose a takeoff.");
      // Same access rule as the rows themselves.
      const run = await takeoffRun(data.projectId, data.runId);
      scopeKey = scopeOfRun(run.id);
    } else if (data.table === "estimating_config") {
      const { db, S, eq } = await deps();
      const [run] = await db
        .select({
          id: S.lightingTakeoffs.id,
          projectId: S.lightingTakeoffs.projectId,
        })
        .from(S.lightingTakeoffs)
        .where(eq(S.lightingTakeoffs.id, Number(data.takeoffId)));
      if (!run || run.projectId !== data.projectId)
        throw new Error("That takeoff belongs to another project.");
      scopeKey = `estimating:takeoff:${run.id}`;
    } else if (data.table === "estimate_rows") {
      if (!Number.isInteger(data.projectId) || (data.projectId ?? 0) <= 0)
        throw new Error("Choose a project.");
      const { db, S, eq } = await deps();
      const [p] = await db
        .select({ id: S.projects.id })
        .from(S.projects)
        .where(eq(S.projects.id, data.projectId as number));
      if (!p) throw new Error("That project no longer exists.");
      const { sheetScopeKey } = await import("@/services/db/sheetWriteService");
      scopeKey = sheetScopeKey(p.id);
    } else {
      if (!Number.isInteger(data.setId))
        throw new Error("Choose a Price Book.");
      scopeKey = `cost_book:set:${data.setId}`;
    }
    const { listHistory } = await import("@/server/cellEdits");
    return listHistory({
      scopeKey,
      rowId: data.rowId ?? null,
      field: data.field ?? null,
      actorId: data.actorId ?? null,
      from: data.from ?? null,
      to: data.to ?? null,
      page: data.page,
      pageSize: data.pageSize,
    });
  });
