import type { SheetOp } from "@/lib/sheetModel";
import type { TakeoffRow } from "@/server/db/schema";
import type { DraftGridRow } from "@/services/db/draftService";
import type { DraftIssue } from "@/lib/draftIntake";
import { type CatalogueSelection, hoursToMinutes } from "@/lib/catalogue/match";
import { isLegacyCatalogueRateSource } from "@/lib/takeoff/legacyRateSource";
import { normaliseCsi, placeLine, sectionPathFor } from "@/lib/estimate/model";

/** A reviewer-confirmed library selection, or null. */
export function confirmedSelection(row: TakeoffRow): CatalogueSelection | null {
  if (!row.catalogueMatch) return null;
  try {
    const sel = JSON.parse(row.catalogueMatch) as CatalogueSelection;
    return sel.confirmed ? sel : null;
  } catch {
    return null;
  }
}

/**
 * The material cost and labour hours a drawing row may carry onto the sheet,
 * each independently. Sources, in order: a value the estimator typed
 * (`manual`), then a rate already copied onto the row (a Price Book match,
 * or one chosen earlier from the retired Rate Catalogue), then a reviewer-confirmed library snapshot. Anything else is
 * `null` = unresolved — never a silent zero.
 */
export function transferableRates(row: TakeoffRow): {
  materialCost: number | null;
  laborHours: number | null;
  selection: CatalogueSelection | null;
} {
  if (row.rateStatus === "manual")
    return {
      materialCost: row.materialRate,
      laborHours: row.laborHours,
      selection: null,
    };
  // A rate copied earlier from the retired Rate Catalogue keeps its values
  // and provenance (display only — nothing is looked up again).
  if (
    (row.rateStatus === "matched" || row.rateStatus === "ambiguous") &&
    isLegacyCatalogueRateSource(row.rateSource)
  )
    return {
      materialCost: row.materialRate,
      laborHours: row.laborHours,
      selection: null,
    };
  const sel = confirmedSelection(row);
  return {
    materialCost: sel?.price?.unitCost ?? null,
    laborHours: sel?.labor?.hoursPerUnit ?? null,
    selection: sel,
  };
}

export function drawingPricingIssues(rows: DraftGridRow[]): DraftIssue[] {
  return rows.flatMap((row) =>
    row.drawingSource
      ? (["materialCost", "laborMinutes"] as const)
          .filter(
            (field) =>
              row.unresolvedRates?.split(",").includes(field) && !row[field],
          )
          .map(
            (field): DraftIssue => ({
              id: `drawing-rate:${row.id}:${field}`,
              kind: "missing",
              severity: "blocking",
              affectsPrice: true,
              label: `${row.description}: ${field === "materialCost" ? "material rate" : "labor time"}`,
              message: `Complete the ${field === "materialCost" ? "material rate" : "labor time"} for this drawing item on the costing sheet.`,
              question: `What is the ${field === "materialCost" ? "material rate" : "labor time"} for ${row.description}?`,
              target: { type: "row", rowId: row.id, field },
              answer: field === "materialCost" ? "money" : "minutes",
              status: "open",
            }),
          )
      : [],
  );
}

export function quantityReady(row: { qty: number | null; unit: string }) {
  return (
    row.qty !== null &&
    Number.isFinite(row.qty) &&
    row.qty > 0 &&
    (row.unit !== "EA" || Number.isInteger(row.qty))
  );
}

/**
 * The row's real description for the estimate. "Unmapped symbol “G”" is the
 * reader's placeholder for a symbol missing from the legend: say what is
 * known about it instead.
 */
export function estimateDescription(row: TakeoffRow): string {
  const m = /^Unmapped symbol “(.+?)”(.*)$/.exec(row.description);
  if (!m) return row.description;
  const known = [
    row.fixtureType,
    row.manufacturer,
    row.model,
    row.spec,
    row.details,
  ]
    .filter((v): v is string => !!v && !!v.trim())
    .join(", ");
  return `Symbol “${m[1]}”${m[2]} — not in the drawing legend${known ? `: ${known}` : ""}`;
}

/** Estimate-layout fields of a drawing row: tab, CSI section, source, status. */
export function estimateFields(
  row: TakeoffRow,
  rates: { materialCost: number | null; laborHours: number | null },
): Record<string, string | null> {
  const place = placeLine({
    tab: row.tab,
    csi: row.csi,
    sectionPath: null,
    description: `${row.description} ${row.fixtureType ?? ""} ${row.itemKind === "fixture" ? "lighting fixture" : ""}`,
  });
  const priced = rates.materialCost !== null || rates.laborHours !== null;
  const status = priced
    ? row.rateStatus === "manual"
      ? "manual"
      : row.rateStatus === "ambiguous"
        ? "ambiguous"
        : "matched"
    : row.rateStatus === "matched"
      ? "unmatched"
      : row.rateStatus;
  return {
    tab: row.tab,
    csi: normaliseCsi(row.csi) ?? place.csi,
    dwg: row.dwg,
    details: row.details,
    calcText: row.calcText,
    rateSource: priced ? (row.rateSource ?? null) : null,
    rateStatus: status,
    sectionPath: sectionPathFor(place),
  };
}

/** No imported price is selected implicitly. New equipment has no retrofit pair. */
export function drawingRowOp(row: TakeoffRow, fileIds: number[]): SheetOp {
  if (!quantityReady(row))
    throw new Error(
      `Correct the quantity for “${row.description}” before adding it.`,
    );
  const rates = transferableRates(row);
  const sel = rates.selection;
  return {
    type: "add_row",
    ifAbsent: true,
    rowId: row.sheetRowId ?? `drawing-${row.id}`,
    values: {
      description: estimateDescription(row),
      ledRetrofit: "",
      qty: row.qty!,
      ...estimateFields(row, rates),
      unit: row.unit,
      itemKind: row.itemKind,
      // The sheet cell needs a number; `unresolvedRates` is what marks a
      // 0 here as UNKNOWN rather than free.
      materialCost: rates.materialCost ?? 0,
      laborMinutes:
        rates.laborHours === null ? 0 : hoursToMinutes(rates.laborHours),
      unresolvedRates: [
        rates.materialCost === null ? "materialCost" : "",
        rates.laborHours === null ? "laborMinutes" : "",
      ]
        .filter(Boolean)
        .join(","),
      drawingSource: JSON.stringify({
        runId: row.runId,
        rowId: row.id,
        fileIds,
        sheet: row.dwg,
        tag: row.rowKey,
        manufacturer: row.manufacturer,
        model: row.model,
        fixtureType: row.fixtureType,
        spec: row.spec,
        rateSource: row.rateSource,
        discipline: row.tab,
        workStatus: row.workStatus,
        qtyKind: row.qtyKind,
        catalogue: sel,
      }),
      notes: [
        row.dwg && `Source sheet: ${row.dwg}`,
        row.manufacturer,
        row.model,
        row.fixtureType && `Fixture type: ${row.fixtureType}`,
        row.spec,
        row.details,
        row.assumptions && `Assumption: ${row.assumptions}`,
        row.workStatus !== "new" && `Work: ${row.workStatus}`,
        sel &&
          `Library ${sel.code}${sel.price ? ` · price #${sel.price.id}${sel.price.sourceRef ? ` (${sel.price.sourceRef})` : ""}` : ""}${sel.labor ? ` · install ${sel.labor.hoursPerUnit} h/${sel.labor.unit}${sel.labor.sourceRef ? ` (${sel.labor.sourceRef})` : ""}` : ""}`,
        isLegacyCatalogueRateSource(row.rateSource) &&
          `Earlier Rate Catalogue rate (retired): ${row.rateSource} — historical/sample input, not a supplier quote`,
        `Drawing read #${row.runId} · ${fileIds.map((id) => `/api/files/${id}`).join(", ")}`,
        (rates.materialCost === null || rates.laborHours === null) &&
          "Complete unresolved rates on the costing sheet.",
      ]
        .filter(Boolean)
        .join(" · "),
    },
  };
}
