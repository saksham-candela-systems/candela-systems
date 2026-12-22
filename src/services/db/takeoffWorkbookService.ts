/**
 * The estimate workbook for one takeoff: the same structured cell model the
 * Excel export writes, plus validated cell edits with history.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";

export type WorkbookView = {
  takeoffId: number;
  projectId: number;
  name: string;
  status: string;
  workbook: import("@/lib/takeoff/est/bidWorkbook").Workbook;
  costBook: { ref: string | null; title: string | null; label: string | null };
  /** Pricing sources that failed and were left out (quantities retained). */
  enrichmentErrors: string[];
};

async function loadRun(projectId: number, takeoffId: number) {
  const { getDb } = await import("@/lib/db");
  const { lightingTakeoffs } = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  const [run] = await db
    .select()
    .from(lightingTakeoffs)
    .where(eq(lightingTakeoffs.id, takeoffId));
  if (!run || run.projectId !== projectId)
    throw new Error("That takeoff was not found in this project.");
  return run;
}

/** Server-only builder shared by the screen and the export route. */
export const workbookForRun = createServerOnlyFn(
  async (run: {
    id: number;
    projectId: number;
    status: string;
    result: string | null;
    settings: string;
  },
  opts: { tolerant?: boolean } = {}) => {
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
      { tolerant: opts.tolerant === true },
    );
    if (!prep) return null;
    const { readinessOf } = await import(
      "@/lib/takeoff/est/workbook"
    );
    const { buildBidWorkbook } = await import("@/lib/takeoff/est/bidWorkbook");
    const bid = JSON.parse(run.result as string).bid;
    const summary = await (await import("@/server/estimating")).summaryFor(prep);
    const blockers = readinessOf(prep.lines, prep.st);
    const status =
      run.status !== "ready"
        ? `Reading in progress (${run.status}) — partial results`
        : summary.complete
          ? "Complete"
          : "Draft — incomplete";
    return {
      workbook: buildBidWorkbook({
        bid,
        lines: prep.lines,
        st: prep.st,
        summary,
        blockers,
        costBookRef: prep.costBookRef,
        status,
      }),
      status,
      bid,
      prep,
    };
  },
);

export const getTakeoffWorkbook = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }): Promise<WorkbookView | null> => {
    await (await import("@/server/viewer")).requireViewer("view takeoffs");
    const run = await loadRun(data.projectId, data.takeoffId);
    const built = await workbookForRun(run, { tolerant: true });
    if (!built) return null;
    return {
      takeoffId: run.id,
      projectId: run.projectId,
      name: built.bid.header.projectName ?? `Bid takeoff #${run.id}`,
      status: built.status,
      workbook: built.workbook,
      costBook: {
        ref: built.prep.costBookRef,
        title: built.bid.costBook?.title ?? null,
        label: built.bid.costBook?.label ?? null,
      },
      enrichmentErrors: built.prep.enrichmentErrors,
    };
  });

export type CellEditInput = {
  projectId: number;
  takeoffId: number;
  lineId: string;
  field: "qty" | "materialRate" | "hoursPerUnit";
  /** Exactly what was typed; "" reverts to the reader / Price Book value. */
  expression: string;
};

/**
 * Validates and saves one cell entry. An invalid expression is rejected and
 * never overwrites the last valid value.
 */
export const saveTakeoffCell = createServerFn({ method: "POST" })
  .inputValidator((input: CellEditInput) => {
    if (!["qty", "materialRate", "hoursPerUnit"].includes(input.field))
      throw new Error("That cell cannot be edited.");
    if (typeof input.lineId !== "string" || !input.lineId)
      throw new Error("Missing line.");
    return input;
  })
  .handler(async ({ data }) => {
    const viewer = await (await import("@/server/viewer")).requireViewer(
      "edit estimates",
    );
    const run = await loadRun(data.projectId, data.takeoffId);
    if (!run.result) throw new Error("This takeoff has no estimate yet.");
    const { evaluateCell } = await import("@/lib/numericExpression");
    const { EDIT_SPECS } = await import("@/lib/takeoff/est/lineEdits");
    const raw = String(data.expression ?? "").trim();
    let value: number | null = null;
    if (raw !== "") {
      const r = evaluateCell(raw, EDIT_SPECS[data.field]);
      if (!r.ok) return { ok: false as const, error: r.error };
      value = r.stored;
    }
    const prep = await (await import("@/server/estimating")).preparedForRun(
      run,
    );
    const line = prep?.lines.find((l) => l.id === data.lineId);
    if (!line)
      return { ok: false as const, error: "That line no longer exists." };
    const prevExpression =
      (line as { expressions?: Record<string, string> }).expressions?.[
        data.field
      ] ?? null;
    const { getDb } = await import("@/lib/db");
    const { takeoffLineEdits } = await import("@/server/db/schema");
    const db = await getDb();
    await db.insert(takeoffLineEdits).values({
      takeoffId: run.id,
      lineId: data.lineId,
      field: data.field,
      expression: raw,
      value: value === null ? null : String(value),
      prevExpression,
      prevValue: line[data.field] === null ? null : String(line[data.field]),
      actor:
        viewer.name ??
        viewer.email ??
        (await import("@/server/viewer")).actorKeyOf(viewer) ??
        null,
    });
    return { ok: true as const, value };
  });

export type CellHistoryEntry = {
  id: number;
  field: string;
  expression: string;
  value: number | null;
  prevExpression: string | null;
  prevValue: number | null;
  actor: string | null;
  at: string;
};

export const takeoffLineHistory = createServerFn({ method: "GET" })
  .inputValidator(
    (input: { projectId: number; takeoffId: number; lineId: string }) => input,
  )
  .handler(async ({ data }): Promise<CellHistoryEntry[]> => {
    await (await import("@/server/viewer")).requireViewer("view takeoffs");
    await loadRun(data.projectId, data.takeoffId);
    const { loadLineEdits } = await import("@/server/estimating");
    return (await loadLineEdits(data.takeoffId))
      .filter((e) => e.lineId === data.lineId)
      .reverse()
      .map((e) => ({
        id: e.id,
        field: e.field,
        expression: e.expression,
        value: e.value,
        prevExpression: e.prevExpression,
        prevValue: e.prevValue,
        actor: e.actor,
        at: e.at,
      }));
  });
