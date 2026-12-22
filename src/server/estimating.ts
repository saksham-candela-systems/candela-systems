/**
 * Server-only: the prepared estimate for a lighting/bid takeoff, priced with
 * the project's selected Price Book (assembly constituents included).
 * Plain module — import dynamically from server-function handlers only.
 */
import "@tanstack/react-start/server-only";
import type { RateLookup } from "@/lib/estimating/assemblies";

export async function rateLookupFor(projectId: number): Promise<{
  lookup: RateLookup;
  ref: string | null;
}> {
  const book = await (await import("@/server/costBook/store")).projectCostBook(
    projectId,
  );
  if (!book) return { lookup: () => null, ref: null };
  const { applicableOverride } = await import("@/lib/costBook/resolve");
  const asOf = new Date().toISOString().slice(0, 10);
  return {
    ref: book.set.code,
    lookup: (key) => {
      const entry = book.entries.find((e) => e.key === key);
      if (!entry) return null;
      const ov = applicableOverride(
        key,
        {
          unit: entry.unitNormalized,
          system: entry.system,
          action: entry.action,
          description: entry.description,
          asOf,
          projectId,
        },
        book.company,
        entry,
      );
      return {
        material: ov ? ov.material : entry.material,
        laborHours: ov ? ov.laborHours : entry.laborHours,
        ref: `${book.set.code}:${key}${ov ? `+company@v${ov.version}` : ""}`,
      };
    },
  };
}

export async function loadLineEdits(
  takeoffId: number,
): Promise<import("@/lib/takeoff/est/lineEdits").LineEdit[]> {
  const { getDb } = await import("@/lib/db");
  const { takeoffLineEdits } = await import("@/server/db/schema");
  const { eq, asc } = await import("drizzle-orm");
  const db = await getDb();
  const rows = await db
    .select()
    .from(takeoffLineEdits)
    .where(eq(takeoffLineEdits.takeoffId, takeoffId))
    .orderBy(asc(takeoffLineEdits.id));
  const num = (v: string | null) => (v === null ? null : Number(v));
  return rows.map((r) => ({
    id: r.id,
    lineId: r.lineId,
    field: r.field,
    expression: r.expression,
    value: num(r.value),
    prevExpression: r.prevExpression,
    prevValue: num(r.prevValue),
    actor: r.actor,
    at: r.createdAt.toISOString(),
  }));
}

export async function preparedForRun(
  run: {
    id?: number;
    projectId: number;
    result: string | null;
    settings: string;
  },
  opts: {
    /**
     * Screen reads: a failing enrichment source (Price Book, vendor quotes,
     * line edits) is reported in `enrichmentErrors` and left out instead of
     * failing the whole read. Export / issue stay strict (default).
     */
    tolerant?: boolean;
  } = {},
) {
  const result = run.result ? JSON.parse(run.result) : null;
  if (!result?.bid) return null;
  const saved = JSON.parse(run.settings || "{}");
  const enrichmentErrors: string[] = [];
  const soft = async <T>(label: string, fn: () => Promise<T>, empty: T) => {
    if (!opts.tolerant) return fn();
    try {
      return await fn();
    } catch (e) {
      console.error(`[takeoff ${run.id ?? "?"}] ${label} failed`, e);
      enrichmentErrors.push(
        `${label}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return empty;
    }
  };
  const { lookup, ref } = await soft(
    "Price Book",
    () => rateLookupFor(run.projectId),
    { lookup: (() => null) as RateLookup, ref: null as string | null },
  );
  const { prepareEstimateLines } = await import("@/lib/estimating/prepare");
  const { estimateLinesFromBid, estimateSettingsFromBid } = await import(
    "@/lib/takeoff/est/fromBid"
  );
  const { applyLineEdits } = await import("@/lib/takeoff/est/lineEdits");
  const vendor = await soft(
    "Vendor quotes",
    async () =>
      (await import("@/server/vendor/store")).loadVendorInput(run.projectId),
    null,
  );
  // Workbook edits apply to the base lines BEFORE assemblies, vendor
  // allocation and policy, so every output (screen, export, snapshot,
  // RFQ) sees the same edited quantities — applied once.
  const edits = run.id
    ? await soft("Workbook edits", () => loadLineEdits(run.id as number), [])
    : [];
  const prepared = prepareEstimateLines(
    applyLineEdits(estimateLinesFromBid(result.bid), edits),
    estimateSettingsFromBid(result.bid, saved, []),
    saved,
    lookup,
    vendor,
  );
  // A missing required pricing source is a typed readiness blocker, so the
  // complete Bid Total stays blank (screen, workbook and export agree).
  if (enrichmentErrors.length)
    prepared.st = {
      ...prepared.st,
      blockers: [
        ...(prepared.st.blockers ?? []),
        ...enrichmentErrors.map((m) => ({
          kind: "rate" as const,
          building: null,
          message: `Pricing source unavailable — ${m}. Totals are provisional until it loads.`,
          source: m.split(":")[0] ?? null,
        })),
      ],
    };
  return {
    ...prepared,
    costBookRef: ref,
    edits,
    enrichmentErrors,
  };
}

const SUMMARY_CACHE = new Map<
  string,
  import("@/lib/takeoff/est/workbook").EstimateSummary
>();

/**
 * The estimate summary for prepared lines/settings, cached by the content
 * that determines it (result, settings, Price Book, quotes and edits all
 * flow into `lines`/`st`), so the view and workbook getters do not repeat
 * the workbook calculation. No .xlsx is produced here.
 */
export async function summaryFor(prep: {
  lines: import("@/lib/takeoff/est/workbook").EstimateLine[];
  st: import("@/lib/takeoff/est/workbook").EstimateSettings;
}) {
  const { createHash } = await import("node:crypto");
  const key = createHash("sha256")
    .update(JSON.stringify([prep.lines, prep.st]))
    .digest("hex");
  const hit = SUMMARY_CACHE.get(key);
  if (hit) return hit;
  const { summarizeEstimate } = await import("@/lib/takeoff/est/workbook");
  const s = summarizeEstimate(prep.lines, prep.st);
  SUMMARY_CACHE.set(key, s);
  if (SUMMARY_CACHE.size > 20)
    SUMMARY_CACHE.delete(SUMMARY_CACHE.keys().next().value as string);
  return s;
}

export function __clearSummaryCacheForTests() {
  SUMMARY_CACHE.clear();
}
