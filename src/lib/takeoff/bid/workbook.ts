/**
 * The bid takeoff workbook in the house layout: Electrical, AV, Rigging,
 * Theatrical Lighting and Pricing. Header block rows 1–21 (project ID in
 * F19 only when the documents state one), line table header in row 22, lines from row 24, review
 * notes in column N, live formulas with cached values everywhere.
 */
import type { LightingSettings } from "../lighting/types";
import {
  type Cell,
  type CellStyle,
  type Sheet,
  writeXlsx,
} from "../xlsxWriter";
import { recalcCheck } from "./recalc";
import { TRADES, type TradeDef } from "./trades";
import type { BidLine, BidResult, VerifyCheck } from "./types";

/** Never hardcoded: shows an ID only when one was read from the documents. */
export function projectIdLabel(id: string | null | undefined): string {
  return id?.trim()
    ? `PROJECT ID: ${id.trim()}`
    : "PROJECT ID: (not stated in the documents)";
}
export const HEADER_ROW = 22;
export const FIRST_LINE_ROW = 24;
const COLS = 14; // A..N

const s = (v: string, st?: CellStyle): Cell => ({ t: "s", v, s: st });
const n = (v: number, st?: CellStyle): Cell => ({ t: "n", v, s: st });
const blank = (st: CellStyle): Cell => ({ t: "b", s: st });
const f = (formula: string, cached: number | string, st?: CellStyle): Cell => ({
  t: "f",
  f: formula,
  cached,
  s: st,
});

class Grid {
  rows: Cell[][] = [];
  put(r1: number, c: number, cell: Cell) {
    while (this.rows.length < r1)
      this.rows.push(Array.from({ length: COLS }, () => null));
    this.rows[r1 - 1][c] = cell;
  }
}

const C = {
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
  G: 6,
  H: 7,
  I: 8,
  J: 9,
  K: 10,
  L: 11,
  M: 12,
  N: 13,
};

export type TradeSheet = {
  sheet: Sheet;
  grandRow: number;
  lineRows: { line: BidLine; row: number }[];
  totals: { material: number; hours: number; grand: number };
};

function headerBlock(g: Grid, bid: BidResult, title: string, files: string) {
  const h = bid.header;
  g.put(1, C.B, s(title, "title"));
  const facts: [number, string, string | null, string | undefined][] = [
    [3, "PROJECT NAME:", h.projectName, h.sources.projectName],
    [4, "CLIENT:", h.client, h.sources.client],
    [5, "BID DATE:", h.bidDate, h.sources.bidDate],
    [6, "ADDENDA REVIEWED:", h.addendaReviewed, h.sources.addendaReviewed],
    [7, "PREPARED DATE:", h.preparedDate, "Date this takeoff was built"],
  ];
  for (const [r, label, v, src] of facts) {
    g.put(r, C.B, s(label, "bold"));
    g.put(r, C.D, v ? s(v) : null);
    if (v && src) g.put(r, C.J, s(`Source: ${src}`, "note"));
    if (!v)
      g.put(r, C.J, s("Not stated in the documents — left blank.", "note"));
  }
  g.put(9, C.B, s("DOCUMENTS:", "bold"));
  g.put(9, C.D, s(files, "note"));
  g.put(11, C.B, s("BASIS:", "bold"));
  g.put(
    11,
    C.D,
    s(
      "Counts from the latest issue of each sheet (addenda supersede). Per-sheet counts are in column N. Yellow cells are inputs. Blank quantity or price = not determined; the reason is in column N.",
      "note",
    ),
  );
  g.put(19, C.F, s(projectIdLabel(bid.header.projectId), "bold"));
}

function tradeSheet(
  bid: BidResult,
  trade: TradeDef,
  settings: LightingSettings,
  files: string,
): TradeSheet {
  const g = new Grid();
  headerBlock(g, bid, `${trade.tab.toUpperCase()} TAKEOFF`, files);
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
    g.put(HEADER_ROW, i + 1, s(t, "header"));
  });

  const lines = bid.lines.filter((l) => l.trade === trade.key);
  const sections = [...new Set(lines.map((l) => l.csi))].sort();
  let r = FIRST_LINE_ROW;
  let sr = 0;
  const lineRows: TradeSheet["lineRows"] = [];
  for (const csi of sections) {
    const ls = lines.filter((l) => l.csi === csi);
    const first = ls[0];
    for (let c = C.B; c <= C.N; c++) g.put(r, c, s("", "header"));
    g.put(r, C.E, s(csi, "header"));
    g.put(r, C.F, s(`SECTION ${csi} – ${first.csiTitle}`, "header"));
    g.put(
      r,
      C.N,
      s(
        first.csiFromSpecs
          ? "Section found in the provided specifications."
          : "Section number not found in the provided specs — default code used.",
        "header",
      ),
    );
    r++;
    for (const l of ls) {
      sr++;
      g.put(
        r,
        C.B,
        f(
          `IF(TRIM(I${r})<>"",COUNTA($I$${FIRST_LINE_ROW}:I${r})&"","")`,
          String(sr),
        ),
      );
      g.put(r, C.C, s(l.dwg, "wrap"));
      g.put(r, C.D, s(l.details, "wrap"));
      g.put(r, C.F, s(l.description, "wrap"));
      if (l.qty !== null) g.put(r, C.G, n(l.qty, "decimal"));
      const parts = Object.values(l.perSheet);
      if (l.qty !== null && parts.length > 1 && parts.every((v) => v !== null))
        g.put(r, C.H, f(parts.join("+"), l.qty, "decimal"));
      g.put(r, C.I, s(l.unit, "wrap"));
      g.put(
        r,
        C.J,
        l.materialRate === null
          ? blank("inputMoney")
          : n(l.materialRate, "inputMoney"),
      );
      g.put(
        r,
        C.K,
        f(`J${r}*G${r}`, (l.materialRate ?? 0) * (l.qty ?? 0), "money"),
      );
      g.put(
        r,
        C.L,
        l.laborHours === null
          ? blank("inputDecimal")
          : n(l.laborHours, "inputDecimal"),
      );
      g.put(
        r,
        C.M,
        f(`L${r}*G${r}`, (l.laborHours ?? 0) * (l.qty ?? 0), "decimal"),
      );
      g.put(r, C.N, s(l.notes.join(" "), "note"));
      lineRows.push({ line: l, row: r });
      r++;
    }
  }
  if (!lines.length) {
    g.put(
      r,
      C.F,
      s("No items found for this trade in the drawing set.", "unknown"),
    );
    g.put(r, C.N, s("See the Pricing tab notes and the open items.", "note"));
    r++;
  }
  const last = Math.max(FIRST_LINE_ROW, r - 1);
  const mat = lines.reduce(
    (a, l) => a + (l.materialRate ?? 0) * (l.qty ?? 0),
    0,
  );
  const hrs = lines.reduce((a, l) => a + (l.laborHours ?? 0) * (l.qty ?? 0), 0);
  const laborCost = hrs * settings.laborRatePerHour;
  const total = mat + laborCost;
  const oh = total * settings.overheadPct;
  const profit =
    (settings.profitBase === "total" ? total : total + oh) * settings.profitPct;
  const gl = total * settings.glWorkersCompPct;
  const pm = total * settings.pmFeesPct;
  const bond = (total + oh + profit + pm) * settings.bondingPct;
  const grand = total + oh + profit + gl + pm + bond;

  r++;
  const R = {
    mat: r,
    hrs: r + 1,
    lab: r + 2,
    total: r + 3,
    oh: r + 4,
    profit: r + 5,
    gl: r + 6,
    pm: r + 7,
    bond: r + 8,
    grand: r + 9,
  };
  const label = (row: number, t: string) => g.put(row, C.F, s(t, "bold"));
  const note = (row: number, t: string) => g.put(row, C.N, s(t, "note"));
  label(R.mat, "SUBTOTAL MATERIAL");
  g.put(R.mat, C.M, f(`SUM(K${FIRST_LINE_ROW}:K${last})`, mat, "totalMoney"));
  note(R.mat, `Sum of $/TOTAL MAT. (K${FIRST_LINE_ROW}:K${last}).`);
  label(R.hrs, "SUBTOTAL LABOR HOURS");
  g.put(R.hrs, C.M, f(`SUM(M${FIRST_LINE_ROW}:M${last})`, hrs, "totalDecimal"));
  note(R.hrs, `Sum of TOTAL LAB. hours (M${FIRST_LINE_ROW}:M${last}).`);
  label(R.lab, "LABOR $ (HOURS × RATE)");
  g.put(R.lab, C.L, n(settings.laborRatePerHour, "inputMoney"));
  g.put(R.lab, C.M, f(`M${R.hrs}*L${R.lab}`, laborCost, "money"));
  note(
    R.lab,
    "NOT FROM THE BID DOCUMENTS: rate per hour is the estimator's setting — confirm against the prevailing wage schedule in the specifications.",
  );
  label(R.total, "TOTAL (MATERIAL + LABOR)");
  g.put(R.total, C.M, f(`M${R.mat}+M${R.lab}`, total, "totalMoney"));
  label(R.oh, "OVERHEADS");
  g.put(R.oh, C.L, n(settings.overheadPct, "percent"));
  g.put(R.oh, C.M, f(`M${R.total}*L${R.oh}`, oh, "money"));
  note(
    R.oh,
    `Base: Total (M${R.total}). Rate NOT in the bid documents — estimator's setting, confirm.`,
  );
  label(R.profit, "PROFIT");
  g.put(R.profit, C.L, n(settings.profitPct, "percent"));
  g.put(
    R.profit,
    C.M,
    f(
      settings.profitBase === "total"
        ? `M${R.total}*L${R.profit}`
        : `(M${R.total}+M${R.oh})*L${R.profit}`,
      profit,
      "money",
    ),
  );
  note(
    R.profit,
    settings.profitBase === "total"
      ? "Base: Total."
      : "Base: Total + Overheads.",
  );
  label(R.gl, "GL & WORKER'S COMP");
  g.put(R.gl, C.L, n(settings.glWorkersCompPct, "percent"));
  g.put(R.gl, C.M, f(`M${R.total}*L${R.gl}`, gl, "money"));
  note(R.gl, `Base: Total (M${R.total}).`);
  label(R.pm, "PM FEES");
  g.put(R.pm, C.L, n(settings.pmFeesPct, "percent"));
  g.put(R.pm, C.M, f(`M${R.total}*L${R.pm}`, pm, "money"));
  note(R.pm, `Base: Total (M${R.total}).`);
  label(R.bond, "BONDING");
  g.put(R.bond, C.L, n(settings.bondingPct, "percent"));
  g.put(
    R.bond,
    C.M,
    f(`(M${R.total}+M${R.oh}+M${R.profit}+M${R.pm})*L${R.bond}`, bond, "money"),
  );
  note(R.bond, "Base: Total + Overheads + Profit + PM fees.");
  label(R.grand, "GRAND TOTAL");
  g.put(
    R.grand,
    C.M,
    f(
      `M${R.total}+M${R.oh}+M${R.profit}+M${R.gl}+M${R.pm}+M${R.bond}`,
      grand,
      "totalMoney",
    ),
  );
  note(R.grand, "Total + Overheads + Profit + GL & WC + PM fees + Bonding.");

  return {
    sheet: {
      name: trade.tab,
      rows: g.rows,
      colWidths: [2, 6, 18, 22, 9, 56, 8, 10, 6, 11, 13, 9, 12, 70],
      freezeRow: HEADER_ROW + 1,
      printTitleRow: HEADER_ROW,
      landscape: true,
    },
    grandRow: R.grand,
    lineRows,
    totals: { material: mat, hours: hrs, grand },
  };
}

const QUOTES = ["RKL", "Gear", "Generator", "Fire alarm"];

function pricingSheet(
  bid: BidResult,
  trades: { def: TradeDef; ts: TradeSheet }[],
  files: string,
  otherFiles: string[],
): Sheet {
  const g = new Grid();
  headerBlock(g, bid, "PRICING", files);
  const P = { B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7 };
  [
    "ITEM",
    "SOURCE",
    "AMOUNT",
    "MARKUP % / INCLUDE",
    "MARKUP $",
    "TOTAL",
    "NOTE",
  ].forEach((t, i) => {
    g.put(HEADER_ROW, P.B + i, s(t, "header"));
  });
  let r = FIRST_LINE_ROW;
  const section = (t: string) => {
    for (let c = P.B; c <= P.H; c++) g.put(r, c, s("", "header"));
    g.put(r, P.B, s(t, "header"));
    r++;
  };

  section("BASE — TRADE SUBTOTALS");
  const tradeRows: number[] = [];
  for (const { def, ts } of trades) {
    g.put(r, P.B, s(def.tab));
    g.put(r, P.C, s(`'${def.tab}'!M${ts.grandRow}`, "note"));
    g.put(r, P.D, f(`'${def.tab}'!M${ts.grandRow}`, ts.totals.grand, "money"));
    g.put(r, P.G, f(`D${r}`, ts.totals.grand, "money"));
    g.put(r, P.H, s("Linked to the trade tab grand total.", "note"));
    tradeRows.push(r);
    r++;
  }
  const tradeTotal = trades.reduce((a, t) => a + t.ts.totals.grand, 0);

  section("VENDOR / SUBCONTRACTOR QUOTES");
  const quoteRows: number[] = [];
  for (const q of QUOTES) {
    g.put(r, P.B, s(`${q} quote`));
    g.put(r, P.C, blank("inputDecimal"));
    g.put(r, P.D, blank("inputMoney"));
    g.put(r, P.E, blank("percent"));
    g.put(r, P.F, f(`N(D${r})*N(E${r})`, 0, "money"));
    g.put(r, P.G, f(`N(D${r})+F${r}`, 0, "money"));
    g.put(
      r,
      P.H,
      s(
        "No quote in the bid documents. Enter the quoted amount (D), its source (C) and markup (E). Not converted to unit prices.",
        "note",
      ),
    );
    quoteRows.push(r);
    r++;
  }
  if (otherFiles.length) {
    g.put(r, P.B, s("Other documents in the folder", "bold"));
    g.put(
      r,
      P.H,
      s(
        `${otherFiles.join("; ")} — not drawings or specs; check whether any is a vendor quote.`,
        "note",
      ),
    );
    r++;
  }

  section("BID SUBTOTAL");
  const subRow = r;
  g.put(r, P.B, s("Bid subtotal (trades + quotes)", "bold"));
  g.put(
    r,
    P.G,
    f(
      `SUM(G${tradeRows[0]}:G${tradeRows[tradeRows.length - 1]})+SUM(G${quoteRows[0]}:G${quoteRows[quoteRows.length - 1]})`,
      tradeTotal,
      "totalMoney",
    ),
  );
  r++;

  section("ALLOWANCES (SPEC 012100)");
  const allowRows: number[] = [];
  let allowCached = 0;
  for (const a of bid.allowances) {
    const ec = /\(EC\)|ELECTRICAL CONSTRUCTION/i.test(a.description);
    g.put(r, P.B, s(`${a.label}: ${a.description}`, "wrap"));
    g.put(r, P.C, s(a.source, "note"));
    g.put(
      r,
      P.D,
      a.amount === null ? blank("inputMoney") : n(a.amount, "inputMoney"),
    );
    g.put(r, P.E, n(ec ? 1 : 0, "inputDecimal"));
    g.put(r, P.G, f(`N(D${r})*N(E${r})`, ec ? (a.amount ?? 0) : 0, "money"));
    g.put(
      r,
      P.H,
      s(
        ec
          ? "Amount as stated in the spec. Included (E = 1) — this is the Electrical Construction allowance."
          : "Amount as stated in the spec for another contract. Not included (E = 0); set E to 1 to include.",
        "note",
      ),
    );
    if (ec) allowCached += a.amount ?? 0;
    allowRows.push(r);
    r++;
  }
  if (!bid.allowances.length) {
    g.put(r, P.B, s("No allowance schedule found in the specs."));
    g.put(r, P.G, n(0, "money"));
    allowRows.push(r);
    r++;
  }
  const allowTotalRow = r;
  g.put(r, P.B, s("Allowances included", "bold"));
  g.put(
    r,
    P.G,
    f(
      `SUM(G${allowRows[0]}:G${allowRows[allowRows.length - 1]})`,
      allowCached,
      "totalMoney",
    ),
  );
  r++;

  section("BASE BID");
  const baseRow = r;
  g.put(r, P.B, s("Base bid (subtotal + allowances)", "bold"));
  g.put(
    r,
    P.G,
    f(`G${subRow}+G${allowTotalRow}`, tradeTotal + allowCached, "totalMoney"),
  );
  r++;

  section("ALTERNATES (SPEC 012300)");
  const addRows: number[] = [];
  const dedRows: number[] = [];
  for (const a of bid.alternates) {
    g.put(r, P.B, s(`${a.label}: ${a.description}`, "wrap"));
    g.put(r, P.C, s(a.source, "note"));
    g.put(r, P.D, blank("inputMoney"));
    g.put(r, P.G, f(`N(D${r})`, 0, "money"));
    g.put(
      r,
      P.H,
      s(
        a.kind === "deduct"
          ? "DEDUCT: enter the credit as a positive amount; it is subtracted in the tier table."
          : a.kind === "add"
            ? "ADD: enter the added amount."
            : "Add or deduct not stated — confirm.",
        "note",
      ),
    );
    (a.kind === "deduct" ? dedRows : addRows).push(r);
    r++;
  }
  const sumOf = (rows: number[]) =>
    rows.length ? rows.map((x) => `G${x}`).join("+") : "0";
  const addRow = r;
  g.put(r, P.B, s("Add alternates total", "bold"));
  g.put(r, P.G, f(sumOf(addRows), 0, "totalMoney"));
  r++;
  const dedRow = r;
  g.put(r, P.B, s("Deduct alternates total", "bold"));
  g.put(r, P.G, f(sumOf(dedRows), 0, "totalMoney"));
  r++;

  section("BID TIERS");
  const base = tradeTotal + allowCached;
  const tiers: [string, string][] = [
    ["Tier 1 — Base bid", `G${baseRow}`],
    ["Tier 2 — Base bid + add alternates", `G${baseRow}+G${addRow}`],
    ["Tier 3 — Base bid − deduct alternates", `G${baseRow}-G${dedRow}`],
    ["Tier 4 — Base bid + adds − deducts", `G${baseRow}+G${addRow}-G${dedRow}`],
  ];
  for (const [t, fx] of tiers) {
    g.put(r, P.B, s(t, "bold"));
    g.put(r, P.G, f(fx, base, "totalMoney"));
    r++;
  }

  r++;
  section("NOTES — SUPERSEDED AND UNREADABLE PAGES");
  const sup = bid.index.filter((x) => x.status === "superseded");
  for (const x of sup) {
    g.put(r, P.B, s(`Superseded: ${x.sheet} (${x.issue})`, "wrap"));
    g.put(r, P.C, s(`${x.fileName} p.${x.page}`, "note"));
    g.put(
      r,
      P.H,
      s(
        `Replaced by ${x.supersededBy ?? "a later issue"}; not counted.`,
        "note",
      ),
    );
    r++;
  }
  for (const u of bid.unreadable) {
    g.put(r, P.B, s("Unreadable page", "unknown"));
    g.put(r, P.C, s(`${u.fileName} p.${u.page}`, "note"));
    g.put(r, P.H, s(u.reason, "note"));
    r++;
  }
  r++;
  section("NOTES — OPEN ITEMS AND CHECKS");
  for (const o of bid.openItems.filter(
    (x) => !x.startsWith("Unreadable page"),
  )) {
    g.put(r, P.B, s(o, "note"));
    r++;
  }
  for (const m of bid.mismatches) {
    g.put(r, P.B, s(`Schedule vs drawn: ${m}`, "note"));
    r++;
  }
  for (const c of bid.checks) {
    g.put(
      r,
      P.B,
      s(
        `${c.ok ? "PASS" : "CHECK"} — ${c.check}: ${c.detail}`,
        c.ok ? "note" : "unknown",
      ),
    );
    r++;
  }
  return {
    name: "Pricing",
    rows: g.rows,
    colWidths: [2, 70, 46, 14, 14, 12, 14, 70],
    freezeRow: HEADER_ROW + 1,
    landscape: true,
  };
}

export function bidSheets(
  bid: BidResult,
  settings: LightingSettings,
  fileNames: string[],
  otherFiles: string[],
): { sheets: Sheet[]; trades: { def: TradeDef; ts: TradeSheet }[] } {
  const files = fileNames.join("; ");
  const trades = TRADES.map((def) => ({
    def,
    ts: tradeSheet(bid, def, settings, files),
  }));
  return {
    sheets: [
      ...trades.map((t) => t.ts.sheet),
      pricingSheet(bid, trades, files, otherFiles),
    ],
    trades,
  };
}

/** Structural checks on the written cells (step 7). */
export function workbookChecks(
  bid: BidResult,
  built: ReturnType<typeof bidSheets>,
): VerifyCheck[] {
  const checks: VerifyCheck[] = [];
  let formulas = 0;
  let uncached = 0;
  let textQty = 0;
  for (const sh of built.sheets)
    sh.rows.forEach((row, i) => {
      row.forEach((c, j) => {
        if (c?.t === "f") {
          formulas++;
          if (c.cached === undefined || c.cached === null) uncached++;
        }
        if (
          sh.name !== "Pricing" &&
          j === C.G &&
          i + 1 >= FIRST_LINE_ROW &&
          c &&
          c.t === "s" &&
          c.v.trim()
        )
          textQty++;
      });
    });
  checks.push({
    check: "Formula cells have cached values",
    ok: uncached === 0,
    detail: `${formulas} formula cells, ${uncached} without a cached value.`,
  });
  const rc = recalcCheck(built.sheets);
  checks.push({
    check: "Formulas recalculate without error and match cached values",
    ok: rc.problems.length === 0,
    detail: rc.problems.length
      ? rc.problems.slice(0, 10).join("; ")
      : `All ${rc.formulas} formulas recalculated independently and match.`,
  });
  checks.push({
    check: "No quantity cell contains text",
    ok: textQty === 0,
    detail: textQty
      ? `${textQty} quantity cells contain text.`
      : "All quantity cells are numbers or blank.",
  });
  const sup = bid.index.filter((x) => x.status === "superseded").length;
  const pricing = built.sheets[built.sheets.length - 1];
  const listed = pricing.rows.filter(
    (r) => r[1]?.t === "s" && /^Superseded: |^Unreadable page$/.test(r[1].v),
  ).length;
  checks.push({
    check: "Superseded and unreadable pages listed in Pricing notes",
    ok: listed === sup + bid.unreadable.length,
    detail: `${sup} superseded + ${bid.unreadable.length} unreadable pages; ${listed} listed.`,
  });
  return checks;
}

export function buildBidWorkbook(
  bid: BidResult,
  settings: LightingSettings,
  fileNames: string[],
  otherFiles: string[],
): Uint8Array {
  const built = bidSheets(bid, settings, fileNames, otherFiles);
  return writeXlsx(built.sheets, {
    title: `Bid takeoff — ${bid.header.projectName ?? "project"}`,
  });
}
