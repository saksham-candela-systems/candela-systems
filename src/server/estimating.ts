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

export async function preparedForRun(run: {
  id?: number;
  projectId: number;
  result: string | null;
  settings: string;
}) {
  const result = run.result ? JSON.parse(run.result) : null;
  if (!result?.bid) return null;
  const saved = JSON.parse(run.settings || "{}");
  const { lookup, ref } = await rateLookupFor(run.projectId);
  const { prepareEstimateLines } = await import("@/lib/estimating/prepare");
  const { estimateLinesFromBid, estimateSettingsFromBid } = await import(
    "@/lib/takeoff/est/fromBid"
  );
  const { applyLineEdits } = await import("@/lib/takeoff/est/lineEdits");
  const vendor = await (await import("@/server/vendor/store")).loadVendorInput(
    run.projectId,
  );
  // Workbook edits apply to the base lines BEFORE assemblies, vendor
  // allocation and policy, so every output (screen, export, snapshot,
  // RFQ) sees the same edited quantities — applied once.
  const edits = run.id ? await loadLineEdits(run.id) : [];
  return {
    ...prepareEstimateLines(
      applyLineEdits(estimateLinesFromBid(result.bid), edits),
      estimateSettingsFromBid(result.bid, saved, []),
      saved,
      lookup,
      vendor,
    ),
    costBookRef: ref,
    edits,
  };
}
