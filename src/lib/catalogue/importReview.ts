/**
 * Turns rates read from an estimate workbook into REVIEW lines for the shared
 * library. Nothing here activates a rate: the reviewer decides per line, and
 * flagged lines are stored as provisional / quote-required even when applied.
 */
import { isQuotePlaceholder } from "@/lib/takeoff/rates";
import type { ImportedRate } from "@/lib/takeoff/templateImport";
import type { CatalogueCategory, ImportLineFlag } from "@/server/db/schema";

export function guessCategory(
  description: string,
  discipline: string | null,
): CatalogueCategory {
  const d = description.toUpperCase();
  if (/\b(MC|AC|NM|ROMEX)\s*CABLE\b|\bCAT\s?\d|\bCABLE\b/.test(d))
    return "cable";
  if (/\bAWG\b|\bKCMIL\b|\bTHHN\b|\bXHHW\b|\bWIRE\b/.test(d)) return "wire";
  if (/\bEMT\b|\bRGS\b|\bPVC\b|\bCONDUIT\b|\d"\s*C\b/.test(d)) return "conduit";
  if (/\bFITTING|COUPLING|CONNECTOR|STRAP|HANGER|BOX\b/.test(d))
    return "fitting";
  if (/\bFIXTURE|TROFFER|LUMINAIRE|DOWNLIGHT|EXIT\b|\bLED\b/.test(d))
    return "fixture";
  if (discipline === "fire_alarm") return "fire_alarm";
  if (discipline === "communications") return "communications";
  if (
    /\bPANEL|BREAKER|TRANSFORMER|SWITCHBOARD|DISCONNECT|RECEPTACLE|SWITCH\b/.test(
      d,
    )
  )
    return "electrical_equipment";
  return "other";
}

const norm = (s: string) => s.toUpperCase().replace(/\s+/g, " ").trim();

export type StagedLine = {
  sheet: string;
  sourceRow: number;
  discipline: "electrical" | "fire_alarm" | "communications" | null;
  description: string;
  unit: string | null;
  unitCost: number | null;
  hoursPerUnit: number | null;
  historicalQty: number | null;
  flags: ImportLineFlag[];
  category: CatalogueCategory;
  csiRaw: string | null;
  sortOrder: number;
};

export function stageLines(
  rates: ImportedRate[],
  libraryDescriptions: string[],
): StagedLine[] {
  const counts = new Map<string, number>();
  for (const r of rates)
    counts.set(norm(r.description), (counts.get(norm(r.description)) ?? 0) + 1);
  const lib = new Set(libraryDescriptions.map(norm));
  return rates.map((r, i) => {
    const flags: ImportLineFlag[] = [];
    if (r.isPlaceholder || isQuotePlaceholder(r.description))
      flags.push("quote_placeholder");
    if (r.materialRate === null) flags.push("missing_price");
    if (r.laborHours === null) flags.push("missing_labor");
    if (!r.unit) flags.push("missing_unit");
    if ((counts.get(norm(r.description)) ?? 0) > 1)
      flags.push("duplicate_in_file");
    if (lib.has(norm(r.description))) flags.push("duplicate_in_library");
    if (/\bVERIFY\b|\bTBD\b|\bAPPROX|\?/i.test(r.description))
      flags.push("uncertain_price");
    if (/\bMISC|ALLOWANCE|ASSUM/i.test(r.description)) flags.push("assumption");
    return {
      sheet: r.sheetName,
      sourceRow: r.sourceRow,
      discipline: r.tab,
      description: r.description,
      unit: r.unit,
      unitCost: r.materialRate,
      hoursPerUnit: r.laborHours,
      historicalQty: r.referenceQty,
      flags: [...new Set(flags)],
      category: guessCategory(r.description, r.tab),
      csiRaw: r.csi,
      sortOrder: i,
    };
  });
}

/** Status a price gets when an import line is applied. */
export function importedPriceStatus(
  flags: ImportLineFlag[],
  unitCost: number | null,
) {
  if (flags.includes("quote_placeholder") || unitCost === null)
    return "quote_required" as const;
  if (
    flags.some(
      (f) =>
        f === "uncertain_price" ||
        f === "assumption" ||
        f === "duplicate_in_file",
    )
  )
    return "provisional" as const;
  return "approved" as const;
}

export function importedLaborStatus(flags: ImportLineFlag[]) {
  return flags.some(
    (f) =>
      f === "uncertain_price" ||
      f === "assumption" ||
      f === "duplicate_in_file",
  )
    ? ("provisional" as const)
    : ("approved" as const);
}
