/**
 * Builds the takeoff Excel workbook from one saved run revision.
 *
 * Every computed cell is a real formula (with a cached value equal to what
 * `computeTakeoffEstimate` returns), so an estimator can change a quantity or
 * rate in Excel and the totals follow. Unknown quantities/rates are written as
 * visible text ("UNKNOWN", "NO RATE", "QUOTE PENDING"); the formulas use
 * COUNT() guards, so an unknown produces a blank result — never a 0 — and the
 * subtotal is labelled as the PRICED portion with a count of what is missing.
 */
import {
  computeTakeoffEstimate,
  type EstimateRowInput,
  isActiveRow,
  rowResult,
  type TakeoffAdjustment,
} from "./estimate";
import { type LaborRates, rateFor } from "./estimate";
import {
  QTY_BASIS_LABEL,
  type QtyBasis,
  REVIEW_REASON_LABEL,
  type ReviewReason,
} from "./types";
import { DISCIPLINE_LABEL, DISCIPLINES, type Discipline } from "./types";
import {
  type Cell,
  type CellStyle,
  type Sheet,
  ref,
  writeXlsx,
} from "./xlsxWriter";

export type ExportRow = {
  id: string;
  tab: Discipline;
  dwg: string | null;
  details: string | null;
  csi: string | null;
  description: string;
  manufacturer: string | null;
  model: string | null;
  spec: string | null;
  qty: number | null;
  calcText: string | null;
  unit: string;
  materialRate: number | null;
  laborHours: number | null;
  rateSource: string | null;
  rateStatus: string;
  qtyBasis: string;
  reviewStatus: string;
  reviewReasons: string[];
  referenceQty: number | null;
  assumptions: string | null;
};

export type ExportEvidence = {
  rowId: string | null;
  tab: Discipline;
  sheetLabel: string | null;
  pageNumber: number;
  filename: string;
  region: string | null;
  tag: string | null;
  qty: number | null;
  unit: string;
  basis: string;
  locator: string | null;
  excludedReason: string | null;
  note: string | null;
};

export type ExportSheetInfo = {
  filename: string;
  fileHash: string;
  pageNumber: number;
  sheetLabel: string | null;
  title: string | null;
  discipline: string | null;
  kind: string | null;
  floor: string | null;
  revision: string | null;
  revisionDate: string | null;
  scaleText: string | null;
  status: string;
  error: string | null;
  provenance?: string;
};

export type ExportSymbol = {
  tag: string;
  description: string;
  discipline: string;
  manufacturer: string | null;
  model: string | null;
  rating: string | null;
  mounting: string | null;
  condition: string;
  sourceSheet: string | null;
};

export type ExportIssue = {
  severity: string;
  kind: string;
  message: string;
  sheetLabel: string | null;
  rowId: string | null;
};

export type TakeoffExportData = {
  projectName: string;
  customer: string | null;
  runId: number;
  runRevision: number;
  exportVersion: number;
  generatedAt: string;
  parserVersion: string;
  /** One rate for all scopes, or one per discipline. */
  laborRate: LaborRates;
  processingComplete: boolean;
  /**
   * Set when the run did not extract drawing quantities (failed/blocked).
   * The workbook is then a diagnostic FAILURE REPORT, never an estimate.
   */
  failure?: string | null;
  rateSourceLabel: string | null;
  adjustments: TakeoffAdjustment[];
  rows: ExportRow[];
  evidence: ExportEvidence[];
  sheets: ExportSheetInfo[];
  symbols: ExportSymbol[];
  issues: ExportIssue[];
};

const TAB_HEADERS = [
  "SR",
  "DWG",
  "DETAILS",
  "CSI NO",
  "DESCRIPTION",
  "QTY.",
  "Calc.",
  "UNIT",
  "$/UNIT MAT.",
  "$/TOTAL MAT.",
  "UNIT LAB. (hrs)",
  "TOTAL LAB. (hrs)",
  "Qty basis",
  "Review status",
  "Review items",
  "Rate source",
  "Reference qty",
  "Row ID",
];
const TAB_WIDTHS = [
  6, 12, 22, 10, 44, 10, 34, 7, 12, 14, 11, 12, 22, 12, 36, 24, 11, 14,
];
const HEADER_ROW = 4;
const FIRST_DATA_ROW = 5;

const s = (v: string | null | undefined, style: CellStyle = "wrap"): Cell =>
  v === null || v === undefined || v === "" ? null : { t: "s", v, s: style };
const n = (
  v: number,
  style: "decimal" | "money" | "inputDecimal" | "inputMoney" = "decimal",
): Cell => ({ t: "n", v, s: style });

export type TabLayout = {
  tab: Discipline;
  sheetName: string;
  firstRow: number;
  lastRow: number;
  /** Row holding the priced material / labour hour sums. */
  totalRow: number;
};

function reasonsText(reasons: string[]): string {
  return reasons
    .map((r) => REVIEW_REASON_LABEL[r as ReviewReason] ?? r)
    .join("; ");
}

function buildTab(
  data: TakeoffExportData,
  tab: Discipline,
): { sheet: Sheet; layout: TabLayout } {
  const rows = data.rows.filter((r) => r.tab === tab && isActiveRow(r));
  const out: Cell[][] = [];
  out.push([
    { t: "s", v: `${DISCIPLINE_LABEL[tab]} — drawing takeoff`, s: "title" },
  ]);
  out.push([
    {
      t: "s",
      v: `${data.projectName} · Run #${data.runId} rev ${data.runRevision} · Export v${data.exportVersion} · Rates are supplied estimating inputs, not verified quotations.`,
      s: "note",
    },
  ]);
  out.push([]);
  out.push(TAB_HEADERS.map((h) => ({ t: "s", v: h, s: "header" }) as Cell));

  rows.forEach((r, i) => {
    const R = FIRST_DATA_ROW + i;
    const res = rowResult(r as EstimateRowInput, data.laborRate);
    const desc = [
      r.description,
      [r.manufacturer, r.model].filter(Boolean).join(" "),
      r.spec,
    ]
      .filter(Boolean)
      .join(" — ");
    const qtyCell: Cell =
      r.qty === null
        ? { t: "s", v: "UNKNOWN", s: "unknown" }
        : n(r.qty, "inputDecimal");
    const matCell: Cell =
      r.materialRate !== null
        ? n(r.materialRate, "inputMoney")
        : {
            t: "s",
            v: r.rateStatus === "placeholder" ? "QUOTE PENDING" : "NO RATE",
            s: "unknown",
          };
    const labCell: Cell =
      r.laborHours !== null
        ? n(r.laborHours, "inputDecimal")
        : { t: "s", v: "NO RATE", s: "unknown" };
    out.push([
      n(i + 1),
      s(r.dwg),
      s(r.details),
      s(r.csi),
      s(desc),
      qtyCell,
      s(
        [r.calcText, r.assumptions ? `Assumption: ${r.assumptions}` : null]
          .filter(Boolean)
          .join(" · ") || null,
      ),
      s(r.unit, "default"),
      matCell,
      {
        t: "f",
        f: `IF(COUNT(${ref(5, R)},${ref(8, R)})<2,"",${ref(5, R)}*${ref(8, R)})`,
        cached: res.materialTotal ?? "",
        s: "money",
      },
      labCell,
      {
        t: "f",
        f: `IF(COUNT(${ref(5, R)},${ref(10, R)})<2,"",${ref(5, R)}*${ref(10, R)})`,
        cached: res.laborHoursTotal ?? "",
        s: "decimal",
      },
      s(QTY_BASIS_LABEL[r.qtyBasis as QtyBasis] ?? r.qtyBasis),
      s(r.reviewStatus),
      s(reasonsText(r.reviewReasons)),
      s(r.rateSource),
      r.referenceQty === null ? null : n(r.referenceQty),
      s(r.id, "default"),
    ]);
  });

  const last = FIRST_DATA_ROW + Math.max(rows.length, 1) - 1;
  if (rows.length === 0)
    out.push([
      null,
      null,
      null,
      null,
      { t: "s", v: "No rows for this scope.", s: "note" },
    ]);
  out.push([]);
  const totalRow = out.length + 1;
  const res = rows.map((r) => rowResult(r as EstimateRowInput, data.laborRate));
  const pricedMat = res.reduce((a, x) => a + (x.materialTotal ?? 0), 0);
  const pricedHrs = res.reduce((a, x) => a + (x.laborHoursTotal ?? 0), 0);
  const unpricedMat = res.filter((x) => x.materialTotal === null).length;
  const unpricedHrs = res.filter((x) => x.laborHoursTotal === null).length;
  out.push([
    null,
    null,
    null,
    null,
    {
      t: "s",
      v: "PRICED SUBTOTAL (rows with a known quantity and rate only)",
      s: "bold",
    },
    null,
    null,
    null,
    null,
    {
      t: "f",
      f: `SUM(J${FIRST_DATA_ROW}:J${last})`,
      cached: pricedMat,
      s: "totalMoney",
    },
    null,
    {
      t: "f",
      f: `SUM(L${FIRST_DATA_ROW}:L${last})`,
      cached: pricedHrs,
      s: "totalDecimal",
    },
  ]);
  out.push([
    null,
    null,
    null,
    null,
    { t: "s", v: "Rows NOT priced (unknown quantity or rate)", s: "bold" },
    null,
    null,
    null,
    null,
    rows.length
      ? {
          t: "f",
          f: `COUNTBLANK(J${FIRST_DATA_ROW}:J${last})`,
          cached: unpricedMat,
          s: "decimal",
        }
      : n(0),
    null,
    rows.length
      ? {
          t: "f",
          f: `COUNTBLANK(L${FIRST_DATA_ROW}:L${last})`,
          cached: unpricedHrs,
          s: "decimal",
        }
      : n(0),
  ]);

  const sheetName = DISCIPLINE_LABEL[tab];
  return {
    sheet: {
      name: sheetName,
      rows: out,
      colWidths: TAB_WIDTHS,
      freezeRow: FIRST_DATA_ROW,
      autoFilter: `A${HEADER_ROW}:R${Math.max(last, FIRST_DATA_ROW)}`,
      printTitleRow: HEADER_ROW,
    },
    layout: {
      tab,
      sheetName,
      firstRow: FIRST_DATA_ROW,
      lastRow: last,
      totalRow,
    },
  };
}

function q(name: string) {
  return `'${name.replace(/'/g, "''")}'`;
}

function buildSummary(data: TakeoffExportData, layouts: TabLayout[]): Sheet {
  const totals = computeTakeoffEstimate(
    data.rows as EstimateRowInput[],
    data.laborRate,
    data.adjustments,
    { processingComplete: data.processingComplete },
  );
  const out: Cell[][] = [];
  const push = (...cells: Cell[]) => out.push(cells);
  const lab = (v: string) => s(v, "bold");
  push({
    t: "s",
    v: data.failure
      ? "Drawing takeoff — FAILURE REPORT (not an estimate)"
      : "Drawing takeoff estimate — Summary",
    s: "title",
  });
  if (data.failure)
    push(lab("Failure"), { t: "s", v: data.failure, s: "unknown" });
  push(lab("Project"), s(data.projectName));
  push(lab("Customer"), s(data.customer));
  push(lab("Takeoff run"), s(`#${data.runId}, revision ${data.runRevision}`));
  push(
    lab("Export version"),
    s(`v${data.exportVersion} — generated ${data.generatedAt}`),
  );
  push(lab("Parser version"), s(data.parserVersion));
  push(
    lab("Rate source"),
    s(data.rateSourceLabel ?? "None — rates entered manually"),
  );
  const counts = new Map<string, number>();
  for (const r of data.rows)
    counts.set(r.reviewStatus, (counts.get(r.reviewStatus) ?? 0) + 1);
  push(
    lab("Review status"),
    s([...counts].map(([k, v]) => `${k}: ${v}`).join(", ") || "no rows"),
  );
  push(
    lab("Status"),
    totals.complete
      ? s("All rows quantified and priced; all sheets read.")
      : {
          t: "s",
          v: `INCOMPLETE — ${totals.incompleteReasons.join("; ")}`,
          s: "unknown",
        },
  );
  if (data.failure && data.rows.length === 0) {
    push(
      lab("Quantities"),
      s(
        "Not extracted — unknown, not zero. See Sheet Inventory and Assumptions and Review Items.",
      ),
    );
    return {
      name: "Summary",
      rows: out,
      colWidths: [44, 80],
      landscape: false,
    };
  }
  push();
  push(
    ...[
      "Scope",
      "Priced material $",
      "Priced labour hrs",
      "Rows",
      "Not priced (material)",
      "Not priced (labour)",
      "Labour rate $/hr (input)",
      "Labour cost = hrs × rate",
    ].map((h) => ({ t: "s", v: h, s: "header" }) as Cell),
  );
  const firstTabRow = out.length + 1;
  for (const l of layouts) {
    const t = totals.tabs.find((x) => x.tab === l.tab);
    const sh = q(l.sheetName);
    const R = out.length + 1;
    const tabRate = rateFor(data.laborRate, l.tab);
    push(
      s(l.sheetName, "default"),
      {
        t: "f",
        f: `${sh}!J${l.totalRow}`,
        cached: t?.pricedMaterial ?? 0,
        s: "money",
      },
      {
        t: "f",
        f: `${sh}!L${l.totalRow}`,
        cached: t?.pricedLaborHours ?? 0,
        s: "decimal",
      },
      n(t?.rows ?? 0),
      {
        t: "f",
        f: `${sh}!J${l.totalRow + 1}`,
        cached: data.rows.filter(
          (r) =>
            r.tab === l.tab &&
            isActiveRow(r) &&
            rowResult(r as EstimateRowInput, data.laborRate).materialTotal ===
              null,
        ).length,
        s: "decimal",
      },
      {
        t: "f",
        f: `${sh}!L${l.totalRow + 1}`,
        cached: data.rows.filter(
          (r) =>
            r.tab === l.tab &&
            isActiveRow(r) &&
            rowResult(r as EstimateRowInput, data.laborRate).laborHoursTotal ===
              null,
        ).length,
        s: "decimal",
      },
      tabRate === null
        ? { t: "s", v: "NOT SET", s: "unknown" }
        : n(tabRate, "inputMoney"),
      {
        t: "f",
        f: `IF(COUNT(G${R})=0,"",C${R}*G${R})`,
        cached: tabRate === null ? "" : (t?.pricedLaborHours ?? 0) * tabRate,
        s: "money",
      },
    );
  }
  const lastTabRow = out.length;
  push();
  const matRow = out.length + 1;
  push(lab("Priced material"), {
    t: "f",
    f: `SUM(B${firstTabRow}:B${lastTabRow})`,
    cached: totals.material,
    s: "money",
  });
  push(lab("Priced labour hours"), {
    t: "f",
    f: `SUM(C${firstTabRow}:C${lastTabRow})`,
    cached: totals.laborHours,
    s: "decimal",
  });
  const labRow = out.length + 1;
  push(lab("Labour cost = Σ scope hours × scope rate"), {
    t: "f",
    f: `IF(COUNTBLANK(H${firstTabRow}:H${lastTabRow})=0,SUM(H${firstTabRow}:H${lastTabRow}),"")`,
    cached: totals.laborCost ?? "",
    s: "money",
  });
  const directRow = out.length + 1;
  push(lab("Direct cost = material + labour"), {
    t: "f",
    f: `IF(B${labRow}="","",B${matRow}+B${labRow})`,
    cached: totals.direct ?? "",
    s: "money",
  });
  push();
  push(
    ...[
      "Adjustment",
      "Amount",
      "Rate (input)",
      "Basis",
      "Running subtotal",
      "Source / note",
    ].map((h) => ({ t: "s", v: h, s: "header" }) as Cell),
  );
  let prevRunning = `B${directRow}`;
  let running: number | null = totals.direct;
  data.adjustments.forEach((a, i) => {
    const R = out.length + 1;
    const pctCell: Cell =
      a.pct === null
        ? { t: "s", v: "UNKNOWN", s: "unknown" }
        : { t: "n", v: a.pct, s: "percent" };
    const baseRef =
      a.basis === "material"
        ? `B${matRow}`
        : a.basis === "labor_cost"
          ? `B${labRow}`
          : a.basis === "direct"
            ? `B${directRow}`
            : a.basis === "running_subtotal"
              ? prevRunning
              : null;
    const amt = totals.adjustments[i]?.amount ?? null;
    const amountCell: Cell = baseRef
      ? {
          t: "f",
          f: `IF(OR(${baseRef}="",COUNT(C${R})=0),"",${baseRef}*C${R})`,
          cached: amt ?? "",
          s: "money",
        }
      : { t: "s", v: "NOT APPLIED — basis unknown", s: "unknown" };
    if (amt !== null && running !== null) running += amt;
    push(
      s(a.label, "default"),
      amountCell,
      pctCell,
      s(a.basis === "unknown" ? "unknown" : a.basis.replace("_", " ")),
      {
        t: "f",
        f: baseRef
          ? `IF(${prevRunning}="","",IF(B${R}="",${prevRunning},${prevRunning}+B${R}))`
          : `${prevRunning}`,
        cached: running ?? "",
        s: "money",
      },
      s(a.source),
    );
    prevRunning = `E${R}`;
  });
  if (data.adjustments.length === 0) push(s("No markups configured", "note"));
  push();
  push(
    {
      t: "s",
      v: totals.complete
        ? "TOTAL"
        : "PRICED TOTAL — NOT A COMPLETE PROJECT TOTAL (see Review Items)",
      s: totals.complete ? "bold" : "unknown",
    },
    {
      t: "f",
      f: `${prevRunning}`,
      cached: totals.pricedTotal ?? "",
      s: "totalMoney",
    },
  );
  return {
    name: "Summary",
    rows: out,
    colWidths: [44, 18, 16, 14, 18, 60, 18, 20],
    landscape: false,
  };
}

function buildEvidence(data: TakeoffExportData): Sheet {
  const headers = [
    "Estimate tab",
    "Row ID",
    "Row description",
    "Drawing",
    "PDF page",
    "Source file",
    "Location / region",
    "Symbol / tag",
    "Qty contribution",
    "Unit",
    "Evidence status",
    "Locator",
    "Included?",
    "Review note",
  ];
  const desc = new Map(data.rows.map((r) => [r.id, r.description]));
  const rows: Cell[][] = [
    headers.map((h) => ({ t: "s", v: h, s: "header" }) as Cell),
  ];
  for (const e of data.evidence) {
    rows.push([
      s(DISCIPLINE_LABEL[e.tab], "default"),
      s(e.rowId, "default"),
      s(e.rowId ? (desc.get(e.rowId) ?? null) : null),
      s(e.sheetLabel, "default"),
      n(e.pageNumber),
      s(e.filename),
      s(e.region),
      s(e.tag, "default"),
      e.qty === null ? { t: "s", v: "UNKNOWN", s: "unknown" } : n(e.qty),
      s(e.unit, "default"),
      s(QTY_BASIS_LABEL[e.basis as QtyBasis] ?? e.basis),
      s(e.locator ?? "Page-level only (no location box)", "note"),
      s(e.excludedReason ? `Excluded: ${e.excludedReason}` : "Included"),
      s(e.note),
    ]);
  }
  // Calculated rows (feeders, manual) have no detections — their basis lives on the row.
  for (const r of data.rows.filter(
    (x) => !data.evidence.some((e) => e.rowId === x.id),
  )) {
    rows.push([
      s(DISCIPLINE_LABEL[r.tab], "default"),
      s(r.id, "default"),
      s(r.description),
      s(r.dwg, "default"),
      null,
      null,
      null,
      null,
      r.qty === null ? { t: "s", v: "UNKNOWN", s: "unknown" } : n(r.qty),
      s(r.unit, "default"),
      s(QTY_BASIS_LABEL[r.qtyBasis as QtyBasis] ?? r.qtyBasis),
      s("No plan detection — see calculation", "note"),
      s(isActiveRow(r) ? "Included" : `Excluded: ${r.reviewStatus}`),
      s([r.calcText, r.assumptions].filter(Boolean).join(" · ") || null),
    ]);
  }
  return {
    name: "Takeoff Evidence",
    rows,
    colWidths: [14, 14, 36, 10, 8, 26, 24, 10, 10, 6, 24, 22, 26, 40],
    freezeRow: 2,
    autoFilter: `A1:N${Math.max(rows.length, 2)}`,
    printTitleRow: 1,
  };
}

function buildReview(data: TakeoffExportData): Sheet {
  const rows: Cell[][] = [];
  const header = (hs: string[]) =>
    rows.push(hs.map((h) => ({ t: "s", v: h, s: "header" }) as Cell));
  rows.push([{ t: "s", v: "Assumptions and review items", s: "title" }]);
  rows.push([]);
  header(["Severity", "Kind", "Issue", "Drawing", "Row ID"]);
  for (const i of data.issues) {
    rows.push([
      s(i.severity, i.severity === "blocker" ? "unknown" : "default"),
      s(i.kind, "default"),
      s(i.message),
      s(i.sheetLabel, "default"),
      s(i.rowId, "default"),
    ]);
  }
  if (!data.issues.length) rows.push([s("No open issues", "note")]);
  rows.push([]);
  header(["Row ID", "Tab", "Description", "Unresolved", "Assumption"]);
  for (const r of data.rows.filter(
    (x) =>
      isActiveRow(x) &&
      (x.reviewReasons.length ||
        x.assumptions ||
        x.reviewStatus === "proposed"),
  )) {
    rows.push([
      s(r.id, "default"),
      s(DISCIPLINE_LABEL[r.tab], "default"),
      s(r.description),
      s(
        [
          r.reviewStatus === "proposed" ? "Not yet reviewed" : null,
          reasonsText(r.reviewReasons),
        ]
          .filter(Boolean)
          .join("; ") || null,
      ),
      s(r.assumptions),
    ]);
  }
  rows.push([]);
  header([
    "Row ID",
    "Description",
    "Derived qty",
    "Reference qty",
    "Difference",
  ]);
  for (const r of data.rows.filter((x) => x.referenceQty !== null)) {
    rows.push([
      s(r.id, "default"),
      s(r.description),
      r.qty === null ? { t: "s", v: "UNKNOWN", s: "unknown" } : n(r.qty),
      n(r.referenceQty as number),
      r.qty === null
        ? s("—", "default")
        : n((r.qty ?? 0) - (r.referenceQty as number)),
    ]);
  }
  rows.push([
    s(
      "Reference quantities are comparison data from the imported template, not verification of the drawing counts.",
      "note",
    ),
  ]);
  return {
    name: "Assumptions and Review Items",
    rows,
    colWidths: [14, 22, 60, 30, 40],
    landscape: true,
  };
}

function buildInventory(data: TakeoffExportData): Sheet {
  const rows: Cell[][] = [];
  const header = (hs: string[]) =>
    rows.push(hs.map((h) => ({ t: "s", v: h, s: "header" }) as Cell));
  header([
    "Source file",
    "File hash",
    "PDF page",
    "Sheet",
    "Title",
    "Discipline",
    "Kind",
    "Floor / area",
    "Revision",
    "Date",
    "Scale",
    "Read status",
    "Failure",
    "Stage models and prompt fingerprints",
  ]);
  for (const p of data.sheets) {
    rows.push([
      s(p.filename),
      s(p.fileHash.slice(0, 12), "default"),
      n(p.pageNumber),
      s(p.sheetLabel, "default"),
      s(p.title),
      s(p.discipline, "default"),
      s(p.kind, "default"),
      s(p.floor),
      s(p.revision, "default"),
      s(p.revisionDate, "default"),
      s(p.scaleText),
      s(p.status, p.status === "complete" ? "default" : "unknown"),
      s(p.error),
      s(p.provenance ?? "Not recorded by the earlier parser"),
    ]);
  }
  rows.push([]);
  header([
    "Symbol / tag",
    "Description",
    "Discipline",
    "Manufacturer",
    "Model",
    "Rating / size",
    "Mounting",
    "Condition",
    "Source sheet",
  ]);
  for (const y of data.symbols) {
    rows.push([
      s(y.tag, "default"),
      s(y.description),
      s(y.discipline, "default"),
      s(y.manufacturer),
      s(y.model),
      s(y.rating),
      s(y.mounting),
      s(y.condition, "default"),
      s(y.sourceSheet, "default"),
    ]);
  }
  return {
    name: "Sheet Inventory",
    rows,
    colWidths: [26, 14, 8, 10, 36, 14, 10, 16, 10, 12, 18, 12, 40, 60],
    freezeRow: 2,
    printTitleRow: 1,
  };
}

export function buildTakeoffSheets(data: TakeoffExportData): {
  sheets: Sheet[];
  layouts: TabLayout[];
} {
  const tabs = DISCIPLINES.map((d) => buildTab(data, d));
  const layouts = tabs.map((t) => t.layout);
  return {
    sheets: [
      buildSummary(data, layouts),
      ...tabs.map((t) => t.sheet),
      buildEvidence(data),
      buildReview(data),
      buildInventory(data),
    ],
    layouts,
  };
}

export function buildTakeoffWorkbook(data: TakeoffExportData): Uint8Array {
  return writeXlsx(buildTakeoffSheets(data).sheets, {
    title: `${data.projectName} — drawing takeoff`,
  });
}
