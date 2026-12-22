/**
 * The estimate workbook for one takeoff: the same structured cell model the
 * Excel export writes, plus validated cell edits with history.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";

export type WorkbookState =
  | "reading"
  | "stopped"
  | "complete"
  | "draft"
  | "pricing_failed"
  | "calculation_failed";

export type WorkbookStageError = {
  stage: "pricing" | "calculation" | "workbook";
  message: string;
};

/** One saved quantity row (read-only fallback grid; same line ids). */
export type SavedQuantityRow = {
  id: string;
  building: string;
  dwg: string;
  description: string;
  action: string;
  qty: number | null;
  unit: string;
  /** "minimum" = verified at-least count; "unknown" = no quantity yet. */
  qtyStatus: "counted" | "minimum" | "unknown";
  source: string;
  edited: boolean;
};

export type WorkbookView = {
  takeoffId: number;
  projectId: number;
  name: string;
  status: string;
  state: WorkbookState;
  /** Current workbook, or the last-good one when `stale` is set. */
  workbook: import("@/lib/takeoff/est/bidWorkbook").Workbook | null;
  /** Set when `workbook` is a last-good copy (calculation is failing now). */
  stale: { builtAt: string; status: string } | null;
  /** Saved quantities (always present when the takeoff has a result). */
  savedLines: SavedQuantityRow[];
  stageErrors: WorkbookStageError[];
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

function statusLabel(
  runStatus: string,
  complete: boolean,
  sourcesMissing: boolean,
) {
  if (runStatus === "stopped" || runStatus === "failed")
    return `Reading ${runStatus} — draft from pages read so far`;
  if (runStatus !== "ready")
    return `Reading in progress (${runStatus}) — partial results`;
  if (sourcesMissing) return "Draft — pricing sources unavailable";
  return complete ? "Complete" : "Draft — incomplete";
}

/** Server-only builder shared by the screen and the export route (strict). */
export const workbookForRun = createServerOnlyFn(
  async (
    run: {
      id: number;
      projectId: number;
      status: string;
      result: string | null;
      settings: string;
    },
    opts: { tolerant?: boolean } = {},
  ) => {
    const est = await import("@/server/estimating");
    const prep = await est.preparedForRun(run, {
      tolerant: opts.tolerant === true,
    });
    if (!prep) return null;
    const { readinessOf } = await import("@/lib/takeoff/est/workbook");
    const { buildBidWorkbook } = await import("@/lib/takeoff/est/bidWorkbook");
    const bid = JSON.parse(run.result as string).bid;
    const summary = await est.summaryFor(prep);
    const blockers = readinessOf(prep.lines, prep.st);
    const sourcesMissing = prep.enrichmentErrors.length > 0;
    const status = statusLabel(
      run.status,
      summary.complete && !sourcesMissing,
      sourcesMissing,
    );
    const workbook = buildBidWorkbook({
      bid,
      lines: prep.lines,
      st: prep.st,
      summary,
      blockers,
      costBookRef: prep.costBookRef,
      status,
    });
    if (sourcesMissing) {
      workbook.complete = false;
      workbook.bidTotal = null;
    }
    return { workbook, status, bid, prep };
  },
);

/** Last-good workbook per takeoff (this server process). */
const LAST_GOOD = new Map<
  number,
  {
    workbook: import("@/lib/takeoff/est/bidWorkbook").Workbook;
    status: string;
    builtAt: string;
  }
>();

export function __clearLastGoodForTests() {
  LAST_GOOD.clear();
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The screen read. The base read (takeoff exists, belongs to the project,
 * database reachable) fails loudly; every later stage (pricing sources,
 * calculation, workbook) is reported as a typed stage error with the saved
 * quantities still returned.
 */
export const workbookViewForRun = createServerOnlyFn(
  async (run: {
    id: number;
    projectId: number;
    status: string;
    result: string | null;
    settings: string;
  }): Promise<WorkbookView | null> => {
    if (!run.result) return null;
    const result = JSON.parse(run.result);
    const bid = result?.bid;
    if (!bid) return null;
    const stageErrors: WorkbookStageError[] = [];
    const est = await import("@/server/estimating");
    const { estimateLinesFromBid } = await import("@/lib/takeoff/est/fromBid");
    const { applyLineEdits } = await import("@/lib/takeoff/est/lineEdits");
    // Saved quantities: reader lines + estimator edits, no pricing involved.
    let edits: import("@/lib/takeoff/est/lineEdits").LineEdit[] = [];
    let editsError: string | null = null;
    try {
      edits = await est.loadLineEdits(run.id);
    } catch (e) {
      editsError = msg(e);
    }
    const editedIds = new Set(edits.map((e) => e.lineId));
    const baseLines = estimateLinesFromBid(bid);
    let shown = baseLines;
    try {
      shown = applyLineEdits(baseLines, edits);
    } catch (e) {
      editsError = editsError ?? msg(e);
    }
    const actionOf = new Map<string, string>(
      ((bid.lines ?? []) as { id: string; scope?: string }[]).map((b) => [
        b.id,
        b.scope ?? "",
      ]),
    );
    const savedLines: SavedQuantityRow[] = shown.map((l, i) => ({
      id: l.id ?? `row-${i}`,
      building: l.building,
      dwg: l.dwg,
      description: l.description,
      action: actionOf.get((l.id ?? "").split("@")[0]) || l.section,
      qty: l.qty,
      unit: l.unit,
      qtyStatus:
        l.qty === null
          ? "unknown"
          : l.qtyComplete === false
            ? "minimum"
            : "counted",
      source: l.source,
      edited: !!l.id && editedIds.has(l.id),
    }));
    const name = bid.header?.projectName ?? `Bid takeoff #${run.id}`;
    const costBook = {
      ref: null as string | null,
      title: bid.costBook?.title ?? null,
      label: bid.costBook?.label ?? null,
    };
    const base = {
      takeoffId: run.id,
      projectId: run.projectId,
      name,
      savedLines,
      costBook,
    };
    let built: Awaited<ReturnType<typeof workbookForRun>>;
    try {
      built = await workbookForRun(run, { tolerant: true });
    } catch (e) {
      console.error(`[takeoff ${run.id}] workbook build failed`, e);
      stageErrors.push({
        stage: "calculation",
        message: `The estimate workbook could not be calculated: ${msg(e)}`,
      });
      if (editsError)
        stageErrors.push({
          stage: "pricing",
          message: `Workbook edits could not be loaded: ${editsError}`,
        });
      const last = LAST_GOOD.get(run.id);
      return {
        ...base,
        status:
          run.status === "ready"
            ? "Calculation failed — saved quantities shown"
            : statusLabel(run.status, false, false),
        state:
          run.status === "ready"
            ? "calculation_failed"
            : run.status === "stopped" || run.status === "failed"
              ? "stopped"
              : "reading",
        workbook: last?.workbook ?? null,
        stale: last ? { builtAt: last.builtAt, status: last.status } : null,
        stageErrors,
        enrichmentErrors: editsError ? [`Workbook edits: ${editsError}`] : [],
      };
    }
    if (!built) return null;
    const errs = built.prep.enrichmentErrors;
    if (errs.length)
      stageErrors.push({
        stage: "pricing",
        message: `Required pricing sources are unavailable — ${errs.join("; ")}. Quantities are kept; totals are provisional and not final.`,
      });
    else
      LAST_GOOD.set(run.id, {
        workbook: built.workbook,
        status: built.status,
        builtAt: new Date().toISOString(),
      });
    const state: WorkbookState =
      run.status === "stopped" || run.status === "failed"
        ? "stopped"
        : run.status !== "ready"
          ? "reading"
          : errs.length
            ? "pricing_failed"
            : built.workbook.complete
              ? "complete"
              : "draft";
    return {
      ...base,
      costBook: { ...costBook, ref: built.prep.costBookRef },
      status: built.status,
      state,
      workbook: built.workbook,
      stale: null,
      stageErrors,
      enrichmentErrors: errs,
    };
  },
);

export const getTakeoffWorkbook = createServerFn({ method: "GET" })
  .inputValidator((input: { projectId: number; takeoffId: number }) => input)
  .handler(async ({ data }): Promise<WorkbookView | null> => {
    await (await import("@/server/viewer")).requireViewer("view takeoffs");
    const run = await loadRun(data.projectId, data.takeoffId);
    return workbookViewForRun(run);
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
