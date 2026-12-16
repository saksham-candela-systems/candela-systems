/**
 * Reads one consistent snapshot of a takeoff run for export. All reads happen
 * together and the run revision is recorded with the export, so the workbook
 * states exactly which review state it reflects.
 */
import type { TakeoffAdjustment } from "@/lib/takeoff/estimate";
import type { Discipline } from "@/lib/takeoff/types";
import type { TakeoffExportData } from "@/lib/takeoff/workbook";

export async function buildExportData(
  runId: number,
  exportVersion: number,
): Promise<TakeoffExportData> {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const { asc, eq, inArray } = await import("drizzle-orm");
  const db = await getDb();
  const [run] = await db
    .select()
    .from(S.takeoffRuns)
    .where(eq(S.takeoffRuns.id, runId));
  if (!run) throw new Error("That takeoff no longer exists.");
  const [project] = await db
    .select()
    .from(S.projects)
    .where(eq(S.projects.id, run.projectId ?? 0));
  const [sheets, rows, detections, issues, symbols] = await Promise.all([
    db
      .select()
      .from(S.takeoffSheets)
      .where(eq(S.takeoffSheets.runId, run.id))
      .orderBy(asc(S.takeoffSheets.fileId), asc(S.takeoffSheets.pageNumber)),
    db
      .select()
      .from(S.takeoffRows)
      .where(eq(S.takeoffRows.runId, run.id))
      .orderBy(asc(S.takeoffRows.tab), asc(S.takeoffRows.sortOrder)),
    db
      .select()
      .from(S.takeoffDetections)
      .where(eq(S.takeoffDetections.runId, run.id)),
    db.select().from(S.takeoffIssues).where(eq(S.takeoffIssues.runId, run.id)),
    db
      .select()
      .from(S.takeoffSymbols)
      .where(eq(S.takeoffSymbols.runId, run.id)),
  ]);
  const fileIds = [...new Set(sheets.map((s) => s.fileId))];
  const files = fileIds.length
    ? await db
        .select({ id: S.files.id, filename: S.files.filename })
        .from(S.files)
        .where(inArray(S.files.id, fileIds))
    : [];
  const fname = new Map(files.map((f) => [f.id, f.filename]));
  const sheetById = new Map(sheets.map((s) => [s.id, s]));
  const rowTab = new Map(rows.map((r) => [r.id, r.tab]));

  const sheetStatus = (s: (typeof sheets)[number]) => {
    if ([s.indexStatus, s.legendStatus, s.planStatus].includes("failed"))
      return "failed";
    if ([s.indexStatus, s.legendStatus, s.planStatus].includes("blocked"))
      return "not attempted (earlier stage failed)";
    if ([s.indexStatus, s.legendStatus, s.planStatus].includes("pending"))
      return "unread";
    if (s.planStatus === "done" && s.error) return "partial";
    return "complete";
  };
  const processingComplete =
    ["ready"].includes(run.status) &&
    sheets.every((s) => sheetStatus(s) === "complete");
  let rateSourceLabel: string | null = null;
  if (run.rateSource === "template" && run.templateFileId) {
    const [t] = await db
      .select()
      .from(S.files)
      .where(eq(S.files.id, run.templateFileId));
    rateSourceLabel = t
      ? `${t.filename} (uploaded ${t.uploadedAt.toISOString().slice(0, 10)}) — supplied estimating rates, not verified quotations`
      : null;
  }

  return {
    projectName: project?.name ?? `Project ${run.projectId}`,
    customer: project?.customer ?? null,
    runId: run.id,
    runRevision: run.revision,
    exportVersion,
    generatedAt: new Date().toISOString().replace("T", " ").slice(0, 16),
    parserVersion: `${run.parserVersion} · ${run.model ?? "model unknown"}`,
    // An explicit run rate wins; otherwise each discipline's project /
    // workspace rate (reference workbook: Electrical $81, FA & Comms $77.67).
    laborRate:
      run.laborRate ??
      Object.fromEntries(
        Object.entries(
          await (
            await import("@/services/db/catalogueService")
          ).resolveDisciplineRates(run.projectId ?? null),
        ).map(([k, v]) => [k, v.rate]),
      ),
    processingComplete,
    failure: ["failed", "blocked"].includes(run.status)
      ? (run.error ?? "The takeoff did not extract drawing quantities.")
      : null,
    rateSourceLabel,
    adjustments: JSON.parse(run.adjustments) as TakeoffAdjustment[],
    rows: rows.map((r) => ({
      id: r.id,
      tab: r.tab,
      dwg: r.dwg,
      details: r.details,
      csi: r.csi,
      description: r.description,
      manufacturer: r.manufacturer,
      model: r.model,
      spec: r.spec,
      qty: r.qty,
      calcText: r.calcText,
      unit: r.unit,
      materialRate: r.materialRate,
      laborHours: r.laborHours,
      rateSource: r.rateSource,
      rateStatus: r.rateStatus,
      qtyBasis: r.qtyBasis,
      reviewStatus: r.reviewStatus,
      reviewReasons: JSON.parse(r.reviewReasons) as string[],
      referenceQty: r.referenceQty,
      assumptions: r.assumptions,
    })),
    evidence: detections.map((d) => {
      const s = sheetById.get(d.sheetId);
      return {
        rowId: d.rowId,
        tab:
          (d.rowId ? rowTab.get(d.rowId) : null) ??
          (d.discipline as Discipline),
        sheetLabel: s?.sheetLabel ?? null,
        pageNumber: s?.pageNumber ?? 0,
        filename: s ? (fname.get(s.fileId) ?? "") : "",
        region: d.region,
        tag: d.tag,
        qty: d.qty,
        unit: d.unit,
        basis: d.basis,
        locator: d.locator,
        excludedReason: d.excludedReason,
        note: [d.note, d.reviewReason].filter(Boolean).join(" · ") || null,
      };
    }),
    sheets: sheets.map((s) => ({
      filename: fname.get(s.fileId) ?? "",
      fileHash: s.fileHash,
      pageNumber: s.pageNumber,
      sheetLabel: s.sheetLabel,
      title: s.title,
      discipline: s.discipline,
      kind: s.kind,
      floor: s.floor,
      revision: s.revision,
      revisionDate: s.revisionDate,
      scaleText: s.scaleNone
        ? `${s.scaleText ?? ""} (Scale: None — not measurable)`.trim()
        : s.scaleText,
      status: sheetStatus(s),
      error: s.error,
      provenance: s.provenance,
    })),
    symbols: symbols.map((y) => ({
      tag: y.tag,
      description: y.description,
      discipline: y.discipline,
      manufacturer: y.manufacturer,
      model: y.model,
      rating: y.rating,
      mounting: y.mounting,
      condition: y.condition,
      sourceSheet: y.sheetId
        ? (sheetById.get(y.sheetId)?.sheetLabel ?? null)
        : null,
    })),
    issues: issues
      .filter((i) => !i.resolved)
      .map((i) => ({
        severity: i.severity,
        kind: i.kind,
        message: i.message,
        sheetLabel: i.sheetId
          ? (sheetById.get(i.sheetId)?.sheetLabel ?? null)
          : null,
        rowId: i.rowId,
      })),
  };
}
