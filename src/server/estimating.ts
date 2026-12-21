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

export async function preparedForRun(run: {
  projectId: number;
  result: string | null;
  settings: string;
}) {
  const result = run.result ? JSON.parse(run.result) : null;
  if (!result?.bid) return null;
  const saved = JSON.parse(run.settings || "{}");
  const { lookup, ref } = await rateLookupFor(run.projectId);
  const { prepareEstimate } = await import("@/lib/estimating/prepare");
  const vendor = await (await import("@/server/vendor/store")).loadVendorInput(
    run.projectId,
  );
  return {
    ...prepareEstimate(result.bid, saved, lookup, vendor),
    costBookRef: ref,
  };
}
