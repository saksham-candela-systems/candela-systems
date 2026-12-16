/**
 * The lighting estimate workbook in the estimator's house format, written
 * with the existing `writeXlsx`. Every total is a live formula; every rate
 * and percentage sits in an input cell so editing it recomputes the stack.
 */
import {
  type Cell,
  type CellStyle,
  colName,
  type Sheet,
  writeXlsx,
} from "../xlsxWriter";
import { compareSheets, pricedLines, typesWithPseudo } from "./build";
import {
  CONDITION_LABEL,
  type LightingResult,
  type LightingSettings,
  type PackageFile,
} from "./types";

export const HEADER_ROW = 22;
export const BANNER_ROW = 23;
export const FIRST_LINE_ROW = 24;

const s = (v: string, st?: CellStyle): Cell => ({ t: "s", v, s: st });
const n = (v: number, st?: CellStyle): Cell => ({ t: "n", v, s: st });
const f = (
  formula: string,
  cached: number | string | null,
  st?: CellStyle,
): Cell => ({ t: "f", f: formula, cached, s: st });

export type StackRows = {
  subtotal: number;
  total: number;
  laborRate: number;
  total2: number;
  overheads: number;
  profit: number;
  gl: number;
  pm: number;
  bonding: number;
  grand: number;
};

export type StackValues = Record<keyof StackRows, number>;

/** Same arithmetic as the sheet formulas — the cached values. */
export function computeStack(
  lines: {
    qty: number | null;
    materialRate: number | null;
    laborHours: number;
  }[],
  st: LightingSettings,
): StackValues & { subtotalK: number; subtotalM: number } {
  const subtotalK = lines.reduce(
    (a, l) => a + (l.qty ?? 0) * (l.materialRate ?? 0),
    0,
  );
  const subtotalM = lines.reduce((a, l) => a + (l.qty ?? 0) * l.laborHours, 0);
  const laborCost = subtotalM * st.laborRatePerHour;
  const total2 = subtotalK + laborCost;
  const overheads = total2 * st.overheadPct;
  const profit =
    (st.profitBase === "total" ? total2 : total2 + overheads) * st.profitPct;
  const gl = total2 * st.glWorkersCompPct;
  const pm = total2 * st.pmFeesPct;
  const bonding = (total2 + overheads + profit + pm) * st.bondingPct;
  return {
    subtotalK,
    subtotalM,
    subtotal: subtotalM,
    total: subtotalM,
    laborRate: laborCost,
    total2,
    overheads,
    profit,
    gl,
    pm,
    bonding,
    grand: total2 + overheads + profit + gl + pm + bonding,
  };
}

const COLS = 14; // A..N
const blank = (): Cell[] => Array.from({ length: COLS }, () => null);

export function electricalSheet(
  result: LightingResult,
  settings: LightingSettings,
): { sheet: Sheet; stack: StackRows; lastLineRow: number } {
  const rows: Cell[][] = [];
  const put = (r1: number, c: number, cell: Cell) => {
    while (rows.length < r1) rows.push(blank());
    rows[r1 - 1][c] = cell;
  };
  const h = result.header;
  put(1, 1, s("ELECTRICAL ESTIMATE — LIGHTING FIXTURES", "title"));
  const facts: [string, keyof typeof h.sources | string, string | null][] = [
    ["Project", "projectName", h.projectName],
    ["Owner", "owner", h.owner],
    ["Architect", "architect", h.architect],
    ["Bid date", "bidDate", h.bidDate],
    ["Project ID", "projectId", h.projectId],
  ];
  facts.forEach(([label, key, v], i) => {
    put(3 + i, 1, s(label, "bold"));
    put(3 + i, 3, v ? s(v) : s("Not found in the drawings", "unknown"));
    if (v && h.sources[key])
      put(3 + i, 6, s(`Source: ${h.sources[key]}`, "note"));
  });
  put(9, 1, s("Scope", "bold"));
  put(
    9,
    3,
    s(
      "Lighting fixtures only (Division 26 51 00). Power, fire alarm, communications, AV, rigging, theatrical, panels, feeders and controls are excluded.",
    ),
  );
  put(10, 1, s("Prepared", "bold"));
  put(10, 3, s(result.builtAt.slice(0, 10)));
  put(11, 1, s("Basis", "bold"));
  put(
    11,
    3,
    s(
      "Quantities counted from the latest issue of each drawing sheet; DWG shows the sheets. Yellow cells are editable rates. See the Review sheet for open items.",
      "note",
    ),
  );

  const head = [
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
    "UNIT LAB.",
    "TOTAL LAB.",
    "Review note",
  ];
  head.forEach((t, i) => {
    put(HEADER_ROW, i + 1, s(t, "header"));
  });
  put(BANNER_ROW, 4, s("260000", "bold"));
  put(BANNER_ROW, 5, s("DIVISION 26 - ELECTRICAL", "bold"));

  const lines = pricedLines(result.lines, settings);
  let r = FIRST_LINE_ROW;
  for (const l of lines) {
    put(
      r,
      1,
      f(
        `IF(TRIM(I${r})<>"",COUNTA($I$${FIRST_LINE_ROW}:I${r})&"","")`,
        String(r - FIRST_LINE_ROW + 1),
      ),
    );
    put(r, 2, s(l.dwg, "wrap"));
    put(r, 3, s(l.details, "wrap"));
    put(r, 4, s(l.kind === "new" ? "265100" : "260505", "wrap"));
    put(r, 5, s(l.description, "wrap"));
    put(r, 6, l.qty === null ? s("UNKNOWN", "unknown") : n(l.qty, "decimal"));
    put(r, 8, s("EA", "wrap"));
    put(r, 9, l.materialRate === null ? null : n(l.materialRate, "inputMoney"));
    put(r, 10, f(`J${r}*G${r}`, (l.materialRate ?? 0) * (l.qty ?? 0), "money"));
    put(r, 11, n(l.laborHours, "inputDecimal"));
    put(r, 12, f(`L${r}*G${r}`, l.laborHours * (l.qty ?? 0), "decimal"));
    if (l.flag) put(r, 13, s(l.flag, "note"));
    r++;
  }
  const last = Math.max(FIRST_LINE_ROW, r - 1);
  const v = computeStack(lines, settings);
  r++;
  const stack: StackRows = {
    subtotal: r,
    total: r + 1,
    laborRate: r + 2,
    total2: r + 3,
    overheads: r + 4,
    profit: r + 5,
    gl: r + 6,
    pm: r + 7,
    bonding: r + 8,
    grand: r + 9,
  };
  const S = stack;
  const label = (row: number, t: string) => put(row, 5, s(t, "bold"));
  const note = (row: number, t: string) =>
    put(row, 13, s(`${t} Confirm with estimator.`, "note"));

  label(S.subtotal, "Subtotal");
  put(
    S.subtotal,
    10,
    f(`SUM(K${FIRST_LINE_ROW}:K${last})`, v.subtotalK, "totalMoney"),
  );
  put(
    S.subtotal,
    12,
    f(`SUM(M${FIRST_LINE_ROW}:M${last})`, v.subtotalM, "totalDecimal"),
  );
  note(S.subtotal, "K = material $; M = labour HOURS.");

  label(S.total, "Total");
  put(S.total, 10, f(`K${S.subtotal}`, v.subtotalK, "totalMoney"));
  put(S.total, 12, f(`M${S.subtotal}`, v.subtotalM, "totalDecimal"));
  note(S.total, "Single total = Subtotal (no double counting).");

  label(S.laborRate, "Labor per hour");
  put(S.laborRate, 11, n(settings.laborRatePerHour, "inputMoney"));
  put(
    S.laborRate,
    12,
    f(`M${S.subtotal}*L${S.laborRate}`, v.laborRate, "money"),
  );
  note(
    S.laborRate,
    `Labour cost $ = Subtotal hours (M${S.subtotal}) × rate (L${S.laborRate}).`,
  );

  label(S.total2, "Total");
  put(
    S.total2,
    12,
    f(`K${S.subtotal}+M${S.laborRate}`, v.total2, "totalMoney"),
  );
  note(
    S.total2,
    `Material $ (K${S.subtotal}) + labour cost $ (M${S.laborRate}).`,
  );

  label(S.overheads, "Overheads");
  put(S.overheads, 11, n(settings.overheadPct, "percent"));
  put(S.overheads, 12, f(`M${S.total2}*L${S.overheads}`, v.overheads, "money"));
  note(S.overheads, `Base: Total (M${S.total2}).`);

  label(S.profit, "Profit");
  put(S.profit, 11, n(settings.profitPct, "percent"));
  put(
    S.profit,
    12,
    f(
      settings.profitBase === "total"
        ? `M${S.total2}*L${S.profit}`
        : `(M${S.total2}+M${S.overheads})*L${S.profit}`,
      v.profit,
      "money",
    ),
  );
  note(
    S.profit,
    settings.profitBase === "total"
      ? `Base: Total (M${S.total2}) — set in the app settings.`
      : `Base: Total + Overheads (M${S.total2}+M${S.overheads}) — set in the app settings.`,
  );

  label(S.gl, "GL & Worker's Comp. (5%)");
  put(S.gl, 11, n(settings.glWorkersCompPct, "percent"));
  put(S.gl, 12, f(`M${S.total2}*L${S.gl}`, v.gl, "money"));
  note(S.gl, `Base: Total (M${S.total2}). Default 0%; label says 5%.`);

  label(S.pm, "PM fees (10%)");
  put(S.pm, 11, n(settings.pmFeesPct, "percent"));
  put(S.pm, 12, f(`M${S.total2}*L${S.pm}`, v.pm, "money"));
  note(S.pm, `Base: Total (M${S.total2}).`);

  label(S.bonding, "Bonding (3.65%)");
  put(S.bonding, 11, n(settings.bondingPct, "percent"));
  put(
    S.bonding,
    12,
    f(
      `(M${S.total2}+M${S.overheads}+M${S.profit}+M${S.pm})*L${S.bonding}`,
      v.bonding,
      "money",
    ),
  );
  note(
    S.bonding,
    "Base: Total + Overheads + Profit + PM fees (GL not included).",
  );

  label(S.grand, "Grand Total");
  put(
    S.grand,
    12,
    f(
      `M${S.total2}+M${S.overheads}+M${S.profit}+M${S.gl}+M${S.pm}+M${S.bonding}`,
      v.grand,
      "totalMoney",
    ),
  );
  note(S.grand, "Total + Overheads + Profit + GL + PM fees + Bonding.");

  return {
    sheet: {
      name: "Electrical",
      rows,
      colWidths: [3, 6, 16, 22, 9, 52, 9, 8, 6, 11, 13, 10, 12, 44],
      freezeRow: HEADER_ROW + 1,
      printTitleRow: HEADER_ROW,
      landscape: true,
    },
    stack,
    lastLineRow: last,
  };
}

export function scheduleCountSheet(result: LightingResult): Sheet {
  const sheetCols = [
    ...new Set(result.counts.flatMap((c) => Object.keys(c.perSheet))),
  ].sort(compareSheets);
  const fixed = [
    "Tag",
    "Family",
    "Description",
    "Manufacturer / model",
    "Mounting",
    "Voltage / wattage",
    "Condition",
  ];
  const tail = ["Total", "Source sheet", "Revision", "Evidence"];
  const rows: Cell[][] = [
    [
      s(
        "Fixture Schedule Count — latest issue of the lighting fixture schedule",
        "title",
      ),
    ],
    [s("Blank = not read (unknown), never zero. Totals are formulas.", "note")],
    [...fixed, ...sheetCols, ...tail].map((t) => s(t, "header")),
  ];
  const first = fixed.length;
  const totalCol = first + sheetCols.length;
  for (const t of typesWithPseudo(result)) {
    const cs = result.counts.filter((c) => c.tag === t.tag);
    const list = cs.length ? cs : [null];
    for (const c of list) {
      const r1 = rows.length + 1;
      const row: Cell[] = [
        s(t.tag, "bold"),
        s(t.family),
        s(t.description, "wrap"),
        s([t.manufacturer, t.model].filter(Boolean).join(" / "), "wrap"),
        s(t.mounting ?? "", "wrap"),
        s([t.voltage, t.wattage].filter(Boolean).join(" / "), "wrap"),
        s(
          c ? CONDITION_LABEL[c.condition] : "Not found on plans",
          c ? "wrap" : "unknown",
        ),
      ];
      for (const sh of sheetCols) {
        const v = c?.perSheet[sh];
        row.push(
          v === undefined
            ? null
            : v === null
              ? s("?", "unknown")
              : n(v, "decimal"),
        );
      }
      row.push(
        c
          ? f(
              `SUM(${colName(first)}${r1}:${colName(totalCol - 1)}${r1})`,
              c.total ?? null,
              "totalDecimal",
            )
          : s("", "unknown"),
      );
      row.push(s(t.sourceSheet), s(t.sourceIssue));
      row.push(
        s(
          c
            ? result.groups
                .filter((g) => g.tag === t.tag && g.condition === c.condition)
                .map(
                  (g) =>
                    `${g.sheet} p.${g.page} (${g.fileName}) ${g.region}: ${g.qty ?? "?"} [${g.basis}]`,
                )
                .join("; ")
            : "",
          "wrap",
        ),
      );
      rows.push(row);
    }
  }
  return {
    name: "Fixture Schedule Count",
    rows,
    colWidths: [
      8,
      7,
      40,
      28,
      14,
      16,
      22,
      ...sheetCols.map(() => 8),
      9,
      10,
      14,
      60,
    ],
    freezeRow: 4,
    autoFilter: `A3:${colName(totalCol + 3)}${rows.length}`,
  };
}

export function reviewSheet(result: LightingResult): Sheet {
  const rows: Cell[][] = [
    [s("Review — items that need a person", "title")],
    ["Severity", "Topic", "Message", "Sheet", "File", "Page"].map((t) =>
      s(t, "header"),
    ),
  ];
  const order = { blocker: 0, review: 1, info: 2 } as const;
  for (const fl of [...result.flags].sort(
    (a, b) => order[a.severity] - order[b.severity],
  ))
    rows.push([
      s(fl.severity.toUpperCase(), fl.severity === "info" ? "wrap" : "unknown"),
      s(fl.topic, "wrap"),
      s(fl.message, "wrap"),
      s(fl.sheet ?? "", "wrap"),
      s(fl.fileName ?? "", "wrap"),
      fl.page === null ? null : n(fl.page),
    ]);
  return {
    name: "Review",
    rows,
    colWidths: [10, 20, 80, 16, 30, 6],
    freezeRow: 3,
    autoFilter: `A2:F${rows.length}`,
  };
}

export function runLogSheet(
  result: LightingResult,
  files: PackageFile[],
): Sheet {
  const rows: Cell[][] = [
    [s("Run log — file classification and sheet index", "title")],
    ["File", "Classified as", "Reason", "Pages", "SHA-256", "Duplicates"].map(
      (t) => s(t, "header"),
    ),
  ];
  for (const fl of files)
    rows.push([
      s(fl.path, "wrap"),
      s(
        fl.kind === "admin" || fl.kind === "unsupported"
          ? `${fl.kind} (ignored)`
          : (fl.kind ?? "unclassified"),
      ),
      s(fl.reason ?? "", "wrap"),
      fl.pageCount === null ? null : n(fl.pageCount),
      s(fl.sha256.slice(0, 16)),
      s(fl.duplicates.join(", "), "wrap"),
    ]);
  rows.push([]);
  rows.push(
    ["Sheet", "Title", "Kind", "Issue", "File / page", "Status"].map((t) =>
      s(t, "header"),
    ),
  );
  for (const sh of result.sheets.filter((x) => x.kind !== "other"))
    rows.push([
      s(sh.sheet),
      s(sh.title ?? "", "wrap"),
      s(sh.kind),
      s(sh.issue),
      s(`${sh.fileName} p.${sh.page}`, "wrap"),
      s(sh.superseded ? "Superseded" : "Current"),
    ]);
  rows.push([]);
  for (const l of result.log) rows.push([s(l, "note")]);
  return { name: "Run Log", rows, colWidths: [40, 18, 40, 8, 18, 40] };
}

export function buildLightingWorkbook(
  result: LightingResult,
  settings: LightingSettings,
  files: PackageFile[],
): Uint8Array {
  return writeXlsx(
    [
      electricalSheet(result, settings).sheet,
      scheduleCountSheet(result),
      reviewSheet(result),
      runLogSheet(result, files),
    ],
    { title: `Lighting estimate — ${result.header.projectName ?? "project"}` },
  );
}
