/**
 * THE estimate workbook (pure): one structured cell model rendered on screen
 * AND written to .xlsx. Summary, one worksheet per trade with scope, then
 * supporting sheets (Review Flags, Takeoff, Sheets, Vendor RFQ,
 * Assumptions). Every total is a formula whose cached value is computed by
 * the same recalculation engine the export checks, so screen and file
 * cannot disagree.
 *
 * Trade sheets follow the house layout: project header rows 1–21, column
 * header row 22, data from row 23:
 *   SR | DWG | DETAILS | CSI NO | DESCRIPTION | QTY. | Calc. | UNIT |
 *   $/UNIT MAT. | $/TOTAL MAT. | UNIT LAB. | TOTAL LAB. | NOTES / SOURCE
 * UNIT LAB. is HOURS per unit; TOTAL LAB. is extended hours. Hours become
 * labor dollars once, in the trade's calculation block (× labor rate);
 * markups/policy are applied once, on the Summary (from the approved
 * pricing pipeline, with its trace).
 *
 * Unknown stays blank (never 0): a missing quantity or rate leaves its
 * extension blank, subtotals are the KNOWN portion and say how many lines
 * are outstanding, and the Bid Total is stated only when nothing blocks it.
 */
import { Recalc } from "../bid/recalc";
import type { BidResult } from "../bid/types";
import { TRADES } from "../bid/trades";
import {
  type Cell,
  type CellStyle,
  type Sheet,
  writeXlsx,
} from "../xlsxWriter";
import type { EditedLine } from "./lineEdits";
import type { Blocker } from "./readiness";
import type { EstimateSettings, EstimateSummary } from "./workbook";

export const HEADER_ROW = 22;
export const FIRST_DATA_ROW = 23;
export const TRADE_COLUMNS = [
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
  "NOTES / SOURCE",
] as const;
export const SUMMARY_SHEET = "Summary";
export const SUPPORT_SHEETS = [
  "Review Flags",
  "Takeoff",
  "Sheets",
  "Vendor RFQ",
  "Assumptions",
] as const;
/** Column index (0-based) of the editable cells on trade sheets. */
export const COL = {
  SR: 0,
  DWG: 1,
  DETAILS: 2,
  CSI: 3,
  DESC: 4,
  QTY: 5,
  CALC: 6,
  UNIT: 7,
  MAT: 8,
  MATX: 9,
  LAB: 10,
  LABX: 11,
  NOTES: 12,
} as const;
const L = "ABCDEFGHIJKLM";

export type RowKind =
  | "title"
  | "info"
  | "header"
  | "section"
  | "division"
  | "csi"
  | "line"
  | "subtotal"
  | "total"
  | "calc"
  | "flag";

export type RowMeta = {
  kind: RowKind;
  lineId?: string;
  /** Line status: priced / NO RATE / QUANTITY UNKNOWN / MINIMUM QUANTITY… */
  status?: string;
  /** Supply priced from a historical budget (no accepted vendor quote). */
  budget?: boolean;
  /** Known subtotal with outstanding lines (partial). */
  partial?: boolean;
  /** Review items attached to this row. */
  issues?: string[];
  /** Target of a link (trade name on Summary, affected line on Review). */
  link?: { sheet: string; lineId?: string };
  /** Saved expressions for editable cells (QTY / rates). */
  expressions?: Partial<
    Record<"qty" | "materialRate" | "hoursPerUnit", string>
  >;
  dwg?: string;
  source?: string;
};

export type WbSheet = {
  name: string;
  kind: "summary" | "trade" | "support";
  sheet: Sheet;
  meta: Record<number, RowMeta>;
  /** 1-based header row (frozen on screen). */
  headerRow: number;
};

export type Workbook = {
  sheets: WbSheet[];
  bidTotal: number | null;
  knownTotal: number | null;
  complete: boolean;
  reviewCount: number;
  /** Known base direct cost by trade (for reconciliation checks). */
  tradeTotals: {
    trade: string;
    material: number;
    hours: number;
    labor: number | null;
  }[];
};

export type WorkbookInput = {
  bid: BidResult;
  lines: EditedLine[];
  st: EstimateSettings;
  summary: EstimateSummary;
  blockers: Blocker[];
  costBookRef: string | null;
  status: string;
};

const s = (v: string, st?: CellStyle): Cell => ({ t: "s", v, s: st });
const n = (v: number, st?: CellStyle): Cell => ({ t: "n", v, s: st });
const b = (st?: CellStyle): Cell => ({ t: "b", s: st });
const f = (x: string, st?: CellStyle): Cell => ({
  t: "f",
  f: x,
  cached: null,
  s: st,
});
const q = (name: string) => `'${name.replace(/'/g, "''")}'`;

class Grid {
  rows: Cell[][] = [];
  meta: Record<number, RowMeta> = {};
  constructor(private width: number) {}
  put(r: number, c: number, cell: Cell) {
    while (this.rows.length < r)
      this.rows.push(Array.from({ length: this.width }, () => null));
    this.rows[r - 1][c] = cell;
  }
  row(r: number, cells: Cell[], meta?: RowMeta) {
    cells.forEach((c, i) => {
      this.put(r, i, c);
    });
    if (meta) this.meta[r] = meta;
  }
}

/** SUM over cells that may be blank text; blank when none is a number. */
const sumOf = (refs: string[]) =>
  refs.length
    ? `IF(COUNT(${refs.join(",")})=0,"",SUM(${refs.join(",")}))`
    : '""';
const tradeOf = (l: EditedLine) => l.trade ?? "electrical";
const tradeTab = (key: string) =>
  TRADES.find((t) => t.key === key)?.tab ??
  key
    .replace(/(^|_)(\w)/g, (_m, _p, c: string) => ` ${c.toUpperCase()}`)
    .trim();

function headerBlock(
  g: Grid,
  bid: BidResult,
  title: string,
  st: EstimateSettings,
) {
  const h = bid.header;
  g.row(1, [s(title, "title")], { kind: "title" });
  const facts: [string, string | null][] = [
    ["PROJECT NAME:", h.projectName ?? st.projectName ?? null],
    ["CLIENT:", h.client],
    ["BID DATE:", h.bidDate],
    ["ADDENDA REVIEWED:", h.addendaReviewed],
    ["PREPARED DATE:", h.preparedDate],
    ["PROJECT ID:", h.projectId ?? null],
  ];
  facts.forEach(([label, v], i) => {
    g.row(
      3 + i,
      [
        s(label, "bold"),
        null,
        null,
        null,
        s(v ?? "Not stated in the documents", v ? "default" : "note"),
      ],
      {
        kind: "info",
      },
    );
  });
  g.row(
    11,
    [
      s("BASIS:", "bold"),
      null,
      null,
      null,
      s(
        "Quantities from the latest issue of each sheet. Yellow cells are editable inputs. A blank quantity or rate means not determined — the reason is in NOTES / SOURCE. UNIT LAB. is hours per unit; TOTAL LAB. is extended hours.",
        "note",
      ),
    ],
    { kind: "info" },
  );
  g.row(
    13,
    [
      s("LABOR RATE:", "bold"),
      null,
      null,
      null,
      f(
        `IF(ISNUMBER(${q(SUMMARY_SHEET)}!C4),${q(SUMMARY_SHEET)}!C4,"")`,
        "money",
      ),
    ],
    { kind: "info" },
  );
}

type TradeBuild = {
  ws: WbSheet;
  matRef: string;
  hoursRef: string;
  laborRef: string;
  outstanding: number;
  minimums: number;
  budgets: number;
};

function tradeSheet(
  name: string,
  lines: EditedLine[],
  input: WorkbookInput,
  issuesFor: (l: EditedLine) => string[],
): TradeBuild {
  const g = new Grid(13);
  headerBlock(g, input.bid, `${name.toUpperCase()} TAKEOFF`, input.st);
  g.row(
    HEADER_ROW,
    TRADE_COLUMNS.map((c) => s(c, "header")),
    { kind: "header" },
  );
  let r = FIRST_DATA_ROW;
  let sr = 0;
  let outstanding = 0;
  let minimums = 0;
  let budgets = 0;
  // Building / alternate sections keep their distinctions.
  const sectionKey = (l: EditedLine) =>
    `${l.scope === "BASE" ? "0" : "1"}|${l.scope}|${l.building}`;
  const sections = [...new Set(lines.map(sectionKey))].sort();
  const baseTotals: { mat: string[]; hrs: string[] } = { mat: [], hrs: [] };
  const multi = sections.length > 1;
  for (const sk of sections) {
    const [, scope, building] = sk.split("|");
    const ls = lines.filter((l) => sectionKey(l) === sk);
    const secStart = r;
    if (multi || scope !== "BASE") {
      g.row(
        r,
        [
          null,
          null,
          null,
          null,
          s(
            `${building && building !== "UNASSIGNED" ? `BUILDING ${building}` : "PROJECT"} — ${scope === "BASE" ? "BASE BID" : scope === "UNRESOLVED" ? "SCOPE UNRESOLVED (not in base bid)" : `ALTERNATE ${scope} (not in base bid)`}`,
            "header",
          ),
        ],
        { kind: "section" },
      );
      r++;
    }
    const csiSubtotals: { mat: string; hrs: string }[] = [];
    const divisions = [
      ...new Set(ls.map((l) => (l.csi || "00").slice(0, 2))),
    ].sort();
    for (const div of divisions) {
      const dl = ls.filter((l) => (l.csi || "00").slice(0, 2) === div);
      g.row(
        r,
        [null, null, null, s(div, "bold"), s(`DIVISION ${div}`, "bold")],
        { kind: "division" },
      );
      r++;
      const csis = [...new Set(dl.map((l) => `${l.csi}|${l.section}`))].sort();
      for (const ck of csis) {
        const [csi, section] = ck.split("|");
        const cl = dl.filter((l) => `${l.csi}|${l.section}` === ck);
        g.row(
          r,
          [
            null,
            null,
            null,
            s(csi || "—", "bold"),
            s(section || "SECTION", "bold"),
          ],
          { kind: "csi" },
        );
        r++;
        const first = r;
        let open = 0;
        for (const l of cl) {
          sr++;
          const priced = l.status === "priced";
          if (!priced) open++;
          if (l.qtyComplete === false && l.qty !== null) minimums++;
          const budget = !!l.awaitingQuote;
          if (budget) budgets++;
          const supplied =
            l.responsibility === "included" || l.responsibility === "quoted";
          const qtyExpr = l.expressions?.qty;
          const qtyCell: Cell =
            l.qty === null
              ? b("inputDecimal")
              : qtyExpr && !/^\s*=?\s*[\d.]+\s*$/.test(qtyExpr)
                ? {
                    t: "f",
                    f: qtyExpr.replace(/^=/, ""),
                    cached: l.qty,
                    s: "inputDecimal",
                  }
                : n(l.qty, "inputDecimal");
          const calcText = qtyExpr ?? "";
          const notes = [
            l.qtyComplete === false && l.qty !== null
              ? `MINIMUM — at least ${l.qty ?? "?"} ${l.unit}; rest unread/ambiguous.`
              : "",
            l.status !== "priced" ? `${l.status}.` : "",
            budget
              ? `BUDGET — ${l.awaitingQuote?.package} supply has no accepted vendor quote.`
              : "",
            l.supply === "install_only"
              ? "Furnished by others — install only."
              : "",
            !supplied ? `Supply ${l.responsibility.replace("_", " ")}.` : "",
            l.source,
          ]
            .filter(Boolean)
            .join(" ");
          g.row(
            r,
            [
              n(sr),
              s(l.dwg, "wrap"),
              s(l.detail, "wrap"),
              s(l.csi),
              s(l.description, "wrap"),
              qtyCell,
              s(calcText, "note"),
              s(l.unit),
              !supplied
                ? n(0, "money")
                : l.materialRate === null
                  ? b("inputMoney")
                  : n(l.materialRate, "inputMoney"),
              f(
                `IF(AND(ISNUMBER(F${r}),ISNUMBER(I${r})),F${r}*I${r},"")`,
                "money",
              ),
              l.hoursPerUnit === null
                ? b("inputHours")
                : n(l.hoursPerUnit, "inputHours"),
              f(
                `IF(AND(ISNUMBER(F${r}),ISNUMBER(K${r})),F${r}*K${r},"")`,
                "hours",
              ),
              s(notes, "note"),
            ],
            {
              kind: "line",
              lineId: l.id,
              status: l.status,
              budget,
              partial: l.qtyComplete === false && l.qty !== null,
              issues: issuesFor(l),
              expressions: l.expressions,
              dwg: l.dwg,
              source: l.source,
            },
          );
          r++;
        }
        const last = r - 1;
        outstanding += open;
        g.row(
          r,
          [
            null,
            null,
            null,
            null,
            s(
              `Subtotal ${csi}${open ? ` — known portion, ${open} line(s) outstanding` : ""}`,
              "bold",
            ),
            null,
            null,
            null,
            null,
            f(
              `IF(COUNT(J${first}:J${last})=0,"",SUM(J${first}:J${last}))`,
              "totalMoney",
            ),
            null,
            f(
              `IF(COUNT(L${first}:L${last})=0,"",SUM(L${first}:L${last}))`,
              "totalDecimal",
            ),
            s(open ? `${open} line(s) without a complete price` : "", "note"),
          ],
          { kind: "subtotal", partial: open > 0 },
        );
        csiSubtotals.push({ mat: `J${r}`, hrs: `L${r}` });
        r++;
      }
    }
    const secOpen = ls.filter((l) => l.status !== "priced").length;
    g.row(
      r,
      [
        null,
        null,
        null,
        null,
        s(
          `TOTAL ${scope === "BASE" ? "BASE" : scope}${building && building !== "UNASSIGNED" ? ` · ${building}` : ""}${secOpen ? " (known portion)" : ""}`,
          "bold",
        ),
        null,
        null,
        null,
        null,
        f(sumOf(csiSubtotals.map((x) => x.mat)), "totalMoney"),
        null,
        f(sumOf(csiSubtotals.map((x) => x.hrs)), "totalDecimal"),
        s(secOpen ? `${secOpen} line(s) outstanding` : "", "note"),
      ],
      { kind: "total", partial: secOpen > 0 },
    );
    if (scope === "BASE") {
      baseTotals.mat.push(`J${r}`);
      baseTotals.hrs.push(`L${r}`);
    }
    r += 2;
    void secStart;
  }
  // Calculation block (base bid only): hours → labor $ once.
  g.row(r, [null, null, null, null, s("CALCULATION — BASE BID", "header")], {
    kind: "calc",
  });
  r++;
  const matRow = r;
  g.row(
    r,
    [
      null,
      null,
      null,
      null,
      s("Material + quotes $", "bold"),
      null,
      null,
      null,
      null,
      f(sumOf(baseTotals.mat), "totalMoney"),
    ],
    { kind: "calc" },
  );
  r++;
  const hrsRow = r;
  g.row(
    r,
    [
      null,
      null,
      null,
      null,
      s("Labor hours", "bold"),
      null,
      null,
      null,
      null,
      null,
      null,
      f(sumOf(baseTotals.hrs), "totalDecimal"),
    ],
    { kind: "calc" },
  );
  r++;
  const rateRow = r;
  g.row(
    r,
    [
      null,
      null,
      null,
      null,
      s("× Labor rate ($/hr, from Summary)", "bold"),
      null,
      null,
      null,
      null,
      f(
        `IF(ISNUMBER(${q(SUMMARY_SHEET)}!C4),${q(SUMMARY_SHEET)}!C4,"")`,
        "money",
      ),
    ],
    { kind: "calc" },
  );
  r++;
  const labRow = r;
  g.row(
    r,
    [
      null,
      null,
      null,
      null,
      s("Labor $", "bold"),
      null,
      null,
      null,
      null,
      f(
        `IF(AND(ISNUMBER(J${rateRow}),ISNUMBER(L${hrsRow})),L${hrsRow}*J${rateRow},"")`,
        "totalMoney",
      ),
    ],
    { kind: "calc" },
  );
  r++;
  g.row(
    r,
    [
      null,
      null,
      null,
      null,
      s(
        `Direct cost (material + labor)${outstanding ? " — known portion" : ""}`,
        "bold",
      ),
      null,
      null,
      null,
      null,
      f(
        `IF(AND(ISNUMBER(J${matRow}),ISNUMBER(J${labRow})),J${matRow}+J${labRow},"")`,
        "totalMoney",
      ),
      null,
      null,
      s(
        outstanding
          ? `${outstanding} line(s) outstanding; markups are applied once on the Summary.`
          : "Markups are applied once on the Summary.",
        "note",
      ),
    ],
    { kind: "calc", partial: outstanding > 0 },
  );
  const sheet: Sheet = {
    name,
    rows: g.rows,
    colWidths: [5, 14, 18, 9, 48, 10, 12, 6, 12, 14, 10, 12, 60],
    freezeRow: HEADER_ROW + 1,
    printTitleRow: HEADER_ROW,
    landscape: true,
  };
  return {
    ws: { name, kind: "trade", sheet, meta: g.meta, headerRow: HEADER_ROW },
    matRef: `${q(name)}!J${matRow}`,
    hoursRef: `${q(name)}!L${hrsRow}`,
    laborRef: `${q(name)}!J${labRow}`,
    outstanding,
    minimums,
    budgets,
  };
}

function supportSheet(
  name: string,
  header: string[],
  rows: (string | number | null)[][],
  meta?: (i: number) => RowMeta | undefined,
): WbSheet {
  const g = new Grid(header.length);
  g.row(
    1,
    header.map((h) => s(h, "header")),
    { kind: "header" },
  );
  rows.forEach((row, i) => {
    g.row(
      i + 2,
      row.map((v) =>
        v === null
          ? null
          : typeof v === "number"
            ? n(v, "decimal")
            : s(v, "wrap"),
      ),
      meta?.(i) ?? { kind: "flag" },
    );
  });
  return {
    name,
    kind: "support",
    sheet: {
      name,
      rows: g.rows,
      freezeRow: 2,
      colWidths: header.map((h) =>
        /message|description|notes|value|source/i.test(h) ? 60 : 16,
      ),
    },
    meta: g.meta,
    headerRow: 1,
  };
}

/** Fills every formula's cached value with the recalculated result. */
function recalc(sheets: WbSheet[]) {
  const rc = new Recalc(sheets.map((w) => w.sheet));
  for (const w of sheets)
    w.sheet.rows.forEach((row, ri) => {
      row.forEach((c, ci) => {
        if (c && c.t === "f") {
          const v = rc.value(w.name, ci, ri + 1);
          c.cached = v === "" ? null : (v as number | string | null);
        }
      });
    });
}

export function cachedNumber(c: Cell | undefined): number | null {
  if (!c) return null;
  if (c.t === "n") return c.v;
  if (c.t === "f" && typeof c.cached === "number") return c.cached;
  return null;
}

export function buildBidWorkbook(input: WorkbookInput): Workbook {
  const { lines, st, summary, blockers } = input;
  const issuesByLine = new Map<string, string[]>();
  const issuesFor = (l: EditedLine) => {
    const out = blockers
      .filter((bk) => bk.message.includes(`"${l.description}"`))
      .map((bk) => bk.message);
    if (l.id) issuesByLine.set(l.id, out);
    return out;
  };
  // Trade worksheets: only trades with actual lines, in the house order.
  const order: string[] = TRADES.map((t) => t.key);
  const present = [...new Set(lines.map(tradeOf))].sort(
    (a, c) => (order.indexOf(a) + 1 || 99) - (order.indexOf(c) + 1 || 99),
  );
  const trades = present.map((t) =>
    tradeSheet(
      tradeTab(t),
      lines.filter((l) => tradeOf(l) === t),
      input,
      issuesFor,
    ),
  );

  // Summary.
  const g = new Grid(6);
  g.row(1, [s("BID SUMMARY", "title")], { kind: "title" });
  g.row(
    2,
    [
      s("Project:", "bold"),
      s(input.bid.header.projectName ?? st.projectName ?? ""),
    ],
    { kind: "info" },
  );
  g.row(3, [s("Status:", "bold"), s(input.status)], { kind: "info" });
  g.row(
    4,
    [
      s("Labor rate ($/hr):", "bold"),
      null,
      st.laborRate.value === null
        ? b("inputMoney")
        : n(st.laborRate.value, "inputMoney"),
      s(st.laborRate.source, "note"),
    ],
    { kind: "info" },
  );
  const H = 6;
  g.row(
    H,
    [
      "Trade",
      "Labor hours",
      "Labor $",
      "Material + quotes $",
      "Grand Total $",
      "Status",
    ].map((h) => s(h, "header")),
    { kind: "header" },
  );
  let r = H + 1;
  const firstTrade = r;
  for (const t of trades) {
    const status = [
      t.outstanding
        ? `known portion — ${t.outstanding} line(s) outstanding`
        : "complete",
      t.minimums
        ? `${t.minimums} minimum quantit${t.minimums === 1 ? "y" : "ies"}`
        : "",
      t.budgets ? `${t.budgets} budget (no accepted quote)` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    g.row(
      r,
      [
        s(t.ws.name, "bold"),
        f(`IF(ISNUMBER(${t.hoursRef}),${t.hoursRef},"")`, "decimal"),
        f(`IF(ISNUMBER(${t.laborRef}),${t.laborRef},"")`, "money"),
        f(`IF(ISNUMBER(${t.matRef}),${t.matRef},"")`, "money"),
        f(`IF(AND(ISNUMBER(C${r}),ISNUMBER(D${r})),C${r}+D${r},"")`, "money"),
        s(status, "note"),
      ],
      {
        kind: "line",
        link: { sheet: t.ws.name },
        partial: t.outstanding > 0,
        budget: t.budgets > 0,
      },
    );
    r++;
  }
  const lastTrade = r - 1;
  const anyOpen = trades.some((t) => t.outstanding > 0);
  g.row(
    r,
    [
      s(anyOpen ? "Direct cost — known portion" : "Direct cost", "bold"),
      f(
        trades.length
          ? `IF(COUNT(B${firstTrade}:B${lastTrade})=0,"",SUM(B${firstTrade}:B${lastTrade}))`
          : "0",
        "totalDecimal",
      ),
      f(
        trades.length
          ? `IF(COUNT(C${firstTrade}:C${lastTrade})=${trades.length},SUM(C${firstTrade}:C${lastTrade}),"")`
          : "0",
        "totalMoney",
      ),
      f(
        trades.length
          ? `IF(COUNT(D${firstTrade}:D${lastTrade})=0,"",SUM(D${firstTrade}:D${lastTrade}))`
          : "0",
        "totalMoney",
      ),
      f(
        trades.length
          ? `IF(AND(ISNUMBER(C${r}),ISNUMBER(D${r})),C${r}+D${r},"")`
          : "0",
        "totalMoney",
      ),
      s(anyOpen ? "Includes only lines with a quantity and rate." : "", "note"),
    ],
    { kind: "subtotal", partial: anyOpen },
  );
  r += 2;
  // Markups / policy from the approved pricing pipeline — applied ONCE.
  g.row(
    r,
    [
      s("PRICING (approved policy — applied once)", "header"),
      null,
      null,
      null,
      s("Amount $", "header"),
      s("Source", "header"),
    ],
    { kind: "header" },
  );
  r++;
  for (const row of summary.rows) {
    if (row.label === "BASE BID PRICE") continue;
    g.row(
      r,
      [
        s(row.label),
        null,
        null,
        null,
        row.value === null ? b("money") : n(row.value, "money"),
        s(
          row.value === null
            ? "Blank — input missing or lines outstanding"
            : "Bid Recap & Summary (pricing policy)",
          "note",
        ),
      ],
      { kind: "calc" },
    );
    r++;
  }
  const openReview = blockers.length;
  g.row(
    r,
    [
      s("BID TOTAL", "title"),
      null,
      null,
      null,
      summary.baseBid === null
        ? b("totalMoney")
        : n(summary.baseBid, "totalMoney"),
      s(
        summary.baseBid === null
          ? `INCOMPLETE — ${openReview} open review item(s). Known priced portion: ${summary.pricedPortion === null ? "none" : `$${summary.pricedPortion.toFixed(2)}`} (provisional where marked budget).`
          : "Complete — no open blockers.",
        "note",
      ),
    ],
    { kind: "total", partial: summary.baseBid === null },
  );
  const summarySheet: WbSheet = {
    name: SUMMARY_SHEET,
    kind: "summary",
    sheet: {
      name: SUMMARY_SHEET,
      rows: g.rows,
      colWidths: [34, 14, 16, 20, 18, 70],
      freezeRow: H + 1,
    },
    meta: g.meta,
    headerRow: H,
  };

  // Supporting sheets.
  const unpriced = lines.filter((l) => l.status !== "priced");
  const flagRows: (string | number | null)[][] = [
    ...blockers.map((bk) => [
      bk.kind,
      bk.building ?? "project",
      bk.message,
      bk.source ?? "",
      "",
    ]),
    ...unpriced
      .filter((l) => !(issuesByLine.get(l.id ?? "") ?? []).length)
      .map((l) => [
        l.status === "QUANTITY UNKNOWN" ? "quantity" : "rate",
        l.building,
        `"${l.description}" — ${l.status}`,
        l.dwg,
        l.id ?? "",
      ]),
  ];
  const lineSheet = new Map<string, string>();
  for (const l of lines) if (l.id) lineSheet.set(l.id, tradeTab(tradeOf(l)));
  const linkFor = (msg: string, lineId: string): RowMeta["link"] => {
    const l = lineId
      ? lines.find((x) => x.id === lineId)
      : lines.find((x) => msg.includes(`"${x.description}"`));
    return l?.id
      ? { sheet: lineSheet.get(l.id) ?? SUMMARY_SHEET, lineId: l.id }
      : undefined;
  };
  const review = supportSheet(
    "Review Flags",
    ["Kind", "Building", "Message", "Source", "Line"],
    flagRows,
    (i) => ({
      kind: "flag",
      link: linkFor(String(flagRows[i][2]), String(flagRows[i][4] ?? "")),
    }),
  );
  const takeoff = supportSheet(
    "Takeoff",
    [
      "Trade",
      "Building",
      "Scope",
      "Description",
      "Qty",
      "Unit",
      "Per sheet",
      "Notes",
    ],
    input.bid.lines.map((l) => [
      tradeTab(l.trade),
      l.building ?? "",
      l.viewScope ?? "BASE",
      l.description,
      l.qty,
      l.unit,
      Object.entries(l.perSheet)
        .map(([k, v]) => `${k}: ${v ?? "?"}`)
        .join("; "),
      `${l.qtyAtLeast ? "MINIMUM. " : ""}${l.notes.join(" ")}`,
    ]),
  );
  const sheetsTab = supportSheet(
    "Sheets",
    [
      "Sheet",
      "Building",
      "Title",
      "Discipline",
      "Issue",
      "File",
      "Page",
      "Status",
    ],
    input.bid.index.map((x) => [
      x.sheet,
      x.building ?? "",
      x.title ?? "",
      x.discipline,
      x.issue,
      x.fileName,
      x.page,
      x.status,
    ]),
  );
  const pk = new Map<string, EditedLine[]>();
  for (const l of lines)
    if (l.awaitingQuote)
      pk.set(l.awaitingQuote.package, [
        ...(pk.get(l.awaitingQuote.package) ?? []),
        l,
      ]);
  const rfq = supportSheet(
    "Vendor RFQ",
    [
      "Package",
      "Lines",
      "Buildings",
      "Budget per unit (historical, provisional)",
      "Status",
    ],
    [...pk].map(([p, ls]) => [
      p,
      ls.length,
      [...new Set(ls.map((l) => l.building))].join(", "),
      ls[0].awaitingQuote?.budgetPerUnit ?? null,
      "Awaiting accepted vendor quote — budget is not a vendor price",
    ]),
  );
  const inputs: [string, { value: number | null; source: string }][] = [
    ["Labor rate ($/hr)", st.laborRate],
    ["Material tax", st.materialTax],
    ["Labor tax", st.laborTax],
    ["Overhead", st.overhead],
    ["Profit", st.profit],
    ["Bond", st.bond],
    ["Allowance", st.allowance],
    ["Mobilization", st.mobilization],
    ["Subcontracts", st.subcontracts],
    ["Bid security", st.bidSecurity],
  ];
  const assumptions = supportSheet(
    "Assumptions",
    ["Item", "Value", "Source"],
    [
      [
        "Price Book",
        input.costBookRef ?? "none selected",
        input.bid.costBook
          ? `${input.bid.costBook.title} — ${input.bid.costBook.label}`
          : "Select a Price Book in Settings",
      ],
      ...inputs.map(
        ([k, v]) => [k, v.value, v.source] as (string | number | null)[],
      ),
      ["Profit base", st.profitBase, "pricing policy"],
      [
        "Unknown values",
        "blank",
        "A blank quantity/rate is not determined and is never priced as zero.",
      ],
      [
        "Lengths",
        "stated only",
        "LF quantities are taken only when written on a drawing; never scaled from NTS views.",
      ],
      [
        "Furnished by others",
        "install only",
        "Supply not priced where drawings state furnished by others; installation labor priced.",
      ],
      [
        "Budgets",
        "provisional",
        "Historical package budgets are shown as BUDGET and never treated as accepted vendor prices.",
      ],
    ],
  );

  const sheets = [
    summarySheet,
    ...trades.map((t) => t.ws),
    review,
    takeoff,
    sheetsTab,
    rfq,
    assumptions,
  ];
  recalc(sheets);
  const tradeTotals = trades.map((t, i) => {
    const row = summarySheet.sheet.rows[firstTrade - 1 + i];
    return {
      trade: t.ws.name,
      hours: cachedNumber(row[1] ?? undefined) ?? 0,
      labor: cachedNumber(row[2] ?? undefined),
      material: cachedNumber(row[3] ?? undefined) ?? 0,
    };
  });
  return {
    sheets,
    bidTotal: summary.baseBid,
    knownTotal: summary.pricedPortion,
    complete: summary.baseBid !== null,
    reviewCount: flagRows.length,
    tradeTotals,
  };
}

export function writeBidWorkbook(wb: Workbook): Uint8Array {
  return writeXlsx(wb.sheets.map((w) => w.sheet));
}

export { L as COLUMN_LETTERS };
