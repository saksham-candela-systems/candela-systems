/**
 * The five-sheet electrical estimate: Bid Recap & Summary, one detail tab
 * and one material list per building. Columns A–Q follow the row-7 house
 * template; R carries status/source. Unknown inputs are blank NUMERIC
 * cells and every dependent result is guarded with ISNUMBER, so a blank
 * never prices as zero. Section and building totals are "priced portion"
 * plus a count of lines still outstanding; a complete total is shown only
 * when nothing is outstanding.
 */
import { Recalc, recalcCheck } from "../bid/recalc";
import { type Blocker, dedupeBlockers, lineBlockers } from "./readiness";
import {
  type Cell,
  type CellStyle,
  type Sheet,
  writeXlsx,
} from "../xlsxWriter";

export type EstimateLine = {
  building: string;
  /** "BASE" or an alternate id ("EC-1", "ALT-1"). */
  scope: string;
  section: string;
  dwg: string;
  detail: string;
  csi: string;
  description: string;
  qty: number | null;
  unit: string;
  waste: number | null;
  materialRate: number | null;
  hoursPerUnit: number | null;
  responsibility: "included" | "quoted" | "by_others" | "existing";
  status: string;
  source: string;
  /** Product identity (building + schedule + tag + issue); never merged. */
  definitionKey?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  /** Cost-book trace, e.g. "lumen-historical-v1:light_fixture". */
  rateRef?: string | null;
  /** Supply by a package awaiting a vendor quote (budget is provisional). */
  awaitingQuote?: { package: string; budgetPerUnit: number | null } | null;
};

export type Input<T> = { value: T | null; source: string };

export type EstimateSettings = {
  projectName: string;
  addenda: string;
  date: string;
  scopeLabel: string;
  laborRate: Input<number>;
  materialTax: Input<number>;
  laborTax: Input<number>;
  overhead: Input<number>;
  profit: Input<number>;
  profitBase: "direct" | "direct_plus_overhead";
  bond: Input<number>;
  allowance: Input<number>;
  mobilization: Input<number>;
  subcontracts: Input<number>;
  bidSecurity: Input<number>;
  supervisionPct: Input<number>;
  manLoad: Input<number>;
  prevailingWage: Input<number>;
  buildings: {
    code: string;
    tab: string;
    materialTab: string;
    name: string;
    address: string;
    area: Input<number>;
  }[];
  alternates: { id: string; label: string; semantics: string }[];
  /**
   * Readiness blockers from the package/bid (coverage, systems, sheet
   * issues, observations, responsibilities). Line-level blockers (quotes,
   * unresolved scope, unknown building) are added from the lines.
   */
  blockers?: Blocker[];
};

export const SECTION_ORDER = [
  "DISTRIBUTION",
  "CONDUITS",
  "CONDUCTORS",
  "GROUNDING",
  "DISCONNECT SWITCHES",
  "BREAKERS",
  "PANELS",
  "EQUIPMENT",
  "MISCELLANEOUS",
  "BRANCH WIRING",
  "CONDUITS/CONDUCTORS – LIGHTING",
  "CONDUITS/CONDUCTORS – POWER",
  "WIRING DEVICES",
  "LIGHTING FIXTURES",
  "LIGHTING CONTROLS",
  "LOW VOLTAGE SYSTEM",
  "AUDIO/VISUAL",
  "FIRE ALARM SYSTEM",
  "SECURITY SYSTEM",
  "DEMOLITION, RELOCATION & RE-INSTALLATION",
  "THEATRE",
  "TEMPORARY POWER ALLOWANCES",
  "UNRESOLVED – REVIEW CLASSIFICATION",
] as const;

const RECAP = "Bid Recap & Summary";
const READINESS = "Readiness";
const s = (v: string, st?: CellStyle): Cell => ({ t: "s", v, s: st });
const n = (v: number, st?: CellStyle): Cell => ({ t: "n", v, s: st });
const b = (st: CellStyle): Cell => ({ t: "b", s: st });
const f = (x: string, st?: CellStyle): Cell => ({ t: "f", f: x, s: st });
const inp = (v: number | null, st: CellStyle) =>
  v === null ? b(st) : n(v, st);
const guard = (refs: string[], expr: string) =>
  `IF(AND(${refs.map((r) => `ISNUMBER(${r})`).join(",")}),${expr},"")`;

class Grid {
  rows: Cell[][] = [];
  put(r: number, c: number, cell: Cell) {
    while (this.rows.length < r) this.rows.push([]);
    const row = this.rows[r - 1];
    while (row.length <= c) row.push(null);
    row[c] = cell;
  }
}

type Totals = { mat: number; lab: number; hrs: number; out: number };

export function buildEstimateSheets(
  lines: EstimateLine[],
  st: EstimateSettings,
): Sheet[] {
  const recap = new Grid();
  // inputs on the recap first, so detail tabs can link to fixed cells
  const inputs: [keyof EstimateSettings, string, CellStyle][] = [
    ["laborRate", "Electrician labor rate ($/hour)", "inputMoney"],
    ["prevailingWage", "Prevailing wage rate ($/hour)", "inputMoney"],
    ["materialTax", "Material sales tax rate", "percent"],
    ["laborTax", "Labor tax rate", "percent"],
    ["overhead", "Overhead rate (on direct cost)", "percent"],
    [
      "profit",
      st.profitBase === "direct"
        ? "Profit rate (on direct cost)"
        : "Profit rate (on direct cost + overhead)",
      "percent",
    ],
    ["bond", "Bond premium rate", "percent"],
    ["allowance", "Allowances ($)", "inputMoney"],
    ["mobilization", "Mobilization / demobilization ($)", "inputMoney"],
    ["subcontracts", "Sub-contracts / quotations ($)", "inputMoney"],
    ["bidSecurity", "Bid security ($)", "inputMoney"],
    ["supervisionPct", "Supervision (% of manhours)", "percent"],
    ["manLoad", "Man load (crew size)", "inputDecimal"],
  ];
  const IN: Record<string, string> = {};
  const inRow0 = 60;
  recap.put(
    inRow0 - 1,
    1,
    s(
      "RATES & INPUTS — every value names its source; blank = not stated, estimator to confirm",
      "bold",
    ),
  );
  inputs.forEach(([k, label, style], i) => {
    const r = inRow0 + i;
    const v = st[k] as Input<number>;
    recap.put(r, 1, s(label));
    recap.put(r, 3, inp(v.value, style));
    recap.put(
      r,
      4,
      s(
        v.value === null
          ? `not stated — estimator to confirm (${v.source})`
          : v.source,
        "note",
      ),
    );
    IN[k] = `'${RECAP}'!$D$${r}`;
  });
  const areaRow: Record<string, string> = {};
  st.buildings.forEach((bd, i) => {
    const r = inRow0 + inputs.length + i;
    recap.put(r, 1, s(`Building area — ${bd.name} (SF)`));
    recap.put(r, 3, inp(bd.area.value, "inputDecimal"));
    recap.put(
      r,
      4,
      s(
        bd.area.value === null
          ? `not stated — estimator to confirm (${bd.area.source})`
          : bd.area.source,
        "note",
      ),
    );
    areaRow[bd.code] = `$D$${r}`;
  });
  // Readiness: one count cell that every complete total depends on.
  const blockers = readinessOf(lines, st);
  const blR = inRow0 + inputs.length + st.buildings.length;
  recap.put(blR, 1, s("Open readiness blockers (count)"));
  recap.put(blR, 3, n(blockers.length, "inputDecimal"));
  recap.put(
    blR,
    4,
    s(
      blockers.length
        ? `complete bid blank until resolved — see the "${READINESS}" sheet`
        : "none",
      "note",
    ),
  );
  const BL = `'${RECAP}'!$D$${blR}`;

  const tabs: Sheet[] = [];
  const mats: Sheet[] = [];
  const grand: Record<string, Totals> = {};
  const altTot: Record<string, Record<string, Totals>> = {};

  for (const bd of st.buildings) {
    const g = new Grid();
    const mine = lines.filter((l) => l.building === bd.code);
    g.put(
      1,
      0,
      s(`ELECTRICAL + LV + FA ESTIMATE — ${bd.name.toUpperCase()}`, "title"),
    );
    const hdr: [string, string][] = [
      ["PROJECT NAME", st.projectName],
      ["PROJECT LOCATION", bd.address],
      ["Project Scope", st.scopeLabel],
      ["Addendum", st.addenda],
      ["Date", st.date],
    ];
    hdr.forEach(([k, v], i) => {
      g.put(i + 1, 4, s(k, "bold"));
      g.put(i + 1, 5, s(v, "wrap"));
    });
    const heads = [
      "SR. NO.",
      "DWG. NO.",
      "DETAIL NO.",
      "CSI NO.",
      "DESCRIPTION",
      "QUANTITY",
      "UNIT",
      "WASTAGE",
      "QTY WITH WASTAGE",
      "UNIT MATERIAL COST",
      "MATERIAL COST",
      "MANHOUR RATE",
      "UNIT MANHOURS",
      "TOTAL MANHOURS",
      "MANHOURS COST",
      "UNIT COST",
      "TOTAL COST",
      "STATUS / SOURCE",
    ];
    heads.forEach((h, c) => {
      g.put(7, c, s(h, "header"));
    });
    let r = 8;
    let sr = 0;
    const matRows: { row: number; l: EstimateLine }[] = [];
    const section = (
      title: string,
      list: EstimateLine[],
      emptyNote: string,
    ): Totals => {
      g.put(r, 0, s(title, "bold"));
      g.put(r, 4, s(title, "bold"));
      r++;
      const first = r;
      for (const l of list) {
        sr++;
        const R = r;
        g.put(R, 0, n(sr));
        g.put(R, 1, s(l.dwg));
        g.put(R, 2, s(l.detail, "wrap"));
        g.put(R, 3, s(l.csi));
        g.put(R, 4, s(l.description, "wrap"));
        g.put(R, 5, inp(l.qty, "inputDecimal"));
        g.put(R, 6, s(l.unit));
        g.put(R, 7, inp(l.waste, "percent"));
        g.put(R, 8, f(guard([`F${R}`], `F${R}*(1+N(H${R}))`), "decimal"));
        g.put(
          R,
          9,
          inp(
            l.responsibility === "included" ? l.materialRate : null,
            "inputMoney",
          ),
        );
        g.put(R, 10, f(guard([`I${R}`, `J${R}`], `I${R}*J${R}`), "money"));
        g.put(R, 11, f(IN.laborRate, "money"));
        g.put(R, 12, inp(l.hoursPerUnit, "inputDecimal"));
        g.put(R, 13, f(guard([`I${R}`, `M${R}`], `I${R}*M${R}`), "decimal"));
        g.put(R, 14, f(guard([`N${R}`, `L${R}`], `N${R}*L${R}`), "money"));
        g.put(
          R,
          15,
          f(guard([`J${R}`, `M${R}`, `L${R}`], `J${R}+M${R}*L${R}`), "money"),
        );
        g.put(R, 16, f(guard([`K${R}`, `O${R}`], `K${R}+O${R}`), "money"));
        g.put(R, 17, s(`${l.status} | ${l.source}`, "note"));
        if (l.responsibility === "included" && !/^DEMOLITION/.test(l.section))
          matRows.push({ row: R, l });
        r++;
      }
      if (!list.length) {
        g.put(r, 4, s(emptyNote, "wrap"));
        g.put(
          r,
          17,
          s(
            "NO ITEMS — evidence of inspection given in the description",
            "note",
          ),
        );
        r++;
      }
      const last = Math.max(first, r - 1);
      const t: Totals = { mat: r, lab: r + 1, hrs: r + 2, out: r + 3 };
      g.put(t.mat, 4, s("TOTAL MATERIAL COST (priced portion)", "bold"));
      g.put(t.mat, 10, f(`SUM(K${first}:K${last})`, "totalMoney"));
      g.put(t.lab, 4, s("TOTAL LABOR COST (priced portion)", "bold"));
      g.put(t.lab, 14, f(`SUM(O${first}:O${last})`, "totalMoney"));
      g.put(t.hrs, 4, s("TOTAL LABOR HOURS (priced portion)", "bold"));
      g.put(t.hrs, 13, f(`SUM(N${first}:N${last})`, "totalDecimal"));
      g.put(t.out, 4, s("LINES NOT FULLY PRICED (outstanding)", "bold"));
      g.put(
        t.out,
        16,
        f(`${list.length}-COUNT(Q${first}:Q${last})`, "totalDecimal"),
      );
      r += 5;
      return t;
    };
    const base = mine.filter((l) => l.scope === "BASE");
    const secT: Totals[] = [];
    for (const sec of SECTION_ORDER) {
      const list = base.filter((l) => l.section === sec);
      secT.push(
        section(
          sec,
          list,
          `No ${sec} items extracted for ${bd.name}. Sheets inspected: ${[...new Set(mine.map((l) => l.dwg))].join(", ") || "none produced lines — see page coverage"}.`,
        ),
      );
    }
    const others = base.filter(
      (l) =>
        !SECTION_ORDER.includes(l.section as (typeof SECTION_ORDER)[number]),
    );
    if (others.length)
      secT.push(section("OTHER (unclassified section)", others, ""));
    const G: Totals = { mat: r, lab: r + 1, hrs: r + 2, out: r + 3 };
    const plus = (col: string, key: keyof Totals) =>
      secT.map((t) => `${col}${t[key]}`).join("+");
    g.put(G.mat, 4, s("BASE — TOTAL MATERIAL COST (priced portion)", "bold"));
    g.put(G.mat, 10, f(plus("K", "mat"), "totalMoney"));
    g.put(G.lab, 4, s("BASE — TOTAL LABOR COST (priced portion)", "bold"));
    g.put(G.lab, 14, f(plus("O", "lab"), "totalMoney"));
    g.put(G.hrs, 4, s("BASE — TOTAL LABOR HOURS (priced portion)", "bold"));
    g.put(G.hrs, 13, f(plus("N", "hrs"), "totalDecimal"));
    g.put(G.out, 4, s("BASE — LINES OUTSTANDING", "bold"));
    g.put(G.out, 16, f(plus("Q", "out"), "totalDecimal"));
    grand[bd.code] = G;
    r += 6;
    altTot[bd.code] = {};
    for (const a of st.alternates) {
      const list = mine.filter((l) => l.scope === a.id);
      if (!list.length) continue;
      altTot[bd.code][a.id] = section(
        `${a.label} (${a.semantics.toUpperCase()})`,
        list,
        "",
      );
    }
    // M1:O5 links to the recap
    const rr = 5 + st.buildings.indexOf(bd);
    [
      "PROJECT COST",
      "OVERHEAD COST",
      "PROFIT COST",
      "ADDITIONAL COST",
      "TOTAL BID COST",
    ].forEach((k, i) => {
      g.put(i + 1, 12, s(k, "bold"));
      g.put(
        i + 1,
        14,
        f(
          ["G", "H", "I", "M", "J"].map((c) => `'${RECAP}'!${c}${rr}`)[i],
          "money",
        ),
      );
    });
    tabs.push({
      name: bd.tab,
      rows: g.rows,
      freezeRow: 8,
      printTitleRow: 7,
      landscape: true,
      colWidths: [
        7, 12, 22, 9, 60, 10, 6, 9, 10, 11, 12, 10, 10, 10, 12, 11, 12, 70,
      ],
    });

    // material list
    const m = new Grid();
    m.put(
      1,
      0,
      s(
        `MATERIAL LIST — ${bd.name} (derived from ${bd.tab}; not additional scope)`,
        "title",
      ),
    );
    [
      "SR. NO.",
      "DWG. NO.",
      "SECTION",
      "SCOPE",
      "DESCRIPTION",
      "INSTALLED QTY",
      "WASTAGE",
      "PURCHASE QTY",
      "UNIT",
      "UNIT MATERIAL COST",
      "MATERIAL COST",
      "NOTE",
    ].forEach((h, c) => {
      m.put(3, c, s(h, "header"));
    });
    matRows.forEach(({ row, l }, i) => {
      const R = 4 + i;
      m.put(R, 0, n(i + 1));
      m.put(R, 1, s(l.dwg));
      m.put(R, 2, s(l.section));
      m.put(R, 3, s(l.scope));
      m.put(R, 4, s(l.description, "wrap"));
      m.put(R, 5, f(`'${bd.tab}'!F${row}`, "decimal"));
      m.put(R, 6, f(`'${bd.tab}'!H${row}`, "percent"));
      m.put(R, 7, f(`'${bd.tab}'!I${row}`, "decimal"));
      m.put(R, 8, s(l.unit));
      m.put(R, 9, f(`'${bd.tab}'!J${row}`, "money"));
      m.put(R, 10, f(guard([`H${R}`, `J${R}`], `H${R}*J${R}`), "money"));
      m.put(
        R,
        11,
        s(
          l.unit === "FT"
            ? "installed feet incl. waste; stock length/rounding not applied"
            : l.status,
          "note",
        ),
      );
    });
    const lastM = 3 + Math.max(1, matRows.length);
    m.put(lastM + 2, 4, s("TOTAL MATERIAL (priced portion)", "bold"));
    m.put(lastM + 2, 10, f(`SUM(K4:K${lastM})`, "totalMoney"));
    mats.push({
      name: bd.materialTab,
      rows: m.rows,
      freezeRow: 4,
      colWidths: [7, 12, 26, 8, 60, 12, 9, 12, 6, 12, 13, 40],
    });
  }

  // ─── recap body ─────────────────────────────────────────────────────────
  recap.put(1, 1, s(`BID RECAP & SUMMARY — ${st.projectName}`, "title"));
  recap.put(
    2,
    1,
    s(
      "Totals are COMPLETE only when no line is outstanding; otherwise the complete column is blank and the priced portion is shown below.",
      "note",
    ),
  );
  [
    "BUILDING",
    "MATERIAL COST",
    "LABOR COST",
    "MATERIAL TAX",
    "LABOR TAX",
    "TOTAL COST (DIRECT)",
    "OVERHEADS",
    "PROFIT",
    "TOTAL PRICE",
    "COST / SF",
    "LINES OUTSTANDING",
    "ADDITIONAL COST",
  ].forEach((h, c) => {
    recap.put(4, 1 + c, s(h, "header"));
  });
  st.buildings.forEach((bd, i) => {
    const R = 5 + i;
    const G = grand[bd.code];
    const tab = `'${bd.tab}'`;
    recap.put(R, 1, s(bd.name));
    recap.put(R, 11, f(`${tab}!Q${G.out}`, "decimal"));
    recap.put(R, 2, f(`IF(AND(L${R}=0,${BL}=0),${tab}!K${G.mat},"")`, "money"));
    recap.put(R, 3, f(`IF(AND(L${R}=0,${BL}=0),${tab}!O${G.lab},"")`, "money"));
    recap.put(
      R,
      4,
      f(guard([`C${R}`, IN.materialTax], `C${R}*${IN.materialTax}`), "money"),
    );
    recap.put(
      R,
      5,
      f(guard([`D${R}`, IN.laborTax], `D${R}*${IN.laborTax}`), "money"),
    );
    recap.put(
      R,
      6,
      f(
        guard([`C${R}`, `D${R}`, `E${R}`, `F${R}`], `C${R}+D${R}+E${R}+F${R}`),
        "money",
      ),
    );
    recap.put(
      R,
      7,
      f(guard([`G${R}`, IN.overhead], `G${R}*${IN.overhead}`), "money"),
    );
    const pb = st.profitBase === "direct" ? `G${R}` : `(G${R}+H${R})`;
    recap.put(
      R,
      8,
      f(guard([`G${R}`, `H${R}`, IN.profit], `${pb}*${IN.profit}`), "money"),
    );
    recap.put(
      R,
      9,
      f(guard([`G${R}`, `H${R}`, `I${R}`], `G${R}+H${R}+I${R}`), "money"),
    );
    recap.put(
      R,
      10,
      f(
        guard(
          [`J${R}`, `'${RECAP}'!${areaRow[bd.code]}`],
          `J${R}/'${RECAP}'!${areaRow[bd.code]}`,
        ),
        "money",
      ),
    );
    recap.put(R, 12, f(guard([`E${R}`, `F${R}`], `E${R}+F${R}`), "money"));
  });
  const nB = st.buildings.length;
  const totR = 5 + nB;
  const span = `5:${4 + nB}`;
  recap.put(totR, 1, s("TOTALS", "bold"));
  for (const c of ["C", "D", "E", "F", "G", "H", "I", "J"]) {
    const refs = st.buildings.map((_, i) => `${c}${5 + i}`);
    recap.put(
      totR,
      "ABCDEFGHIJ".indexOf(c),
      f(guard(refs, refs.join("+")), "totalMoney"),
    );
  }
  void span;
  const ppR = totR + 2;
  recap.put(
    ppR,
    1,
    s(
      "PRICED PORTION (incomplete totals — shown so known work is visible)",
      "bold",
    ),
  );
  st.buildings.forEach((bd, i) => {
    const G = grand[bd.code];
    const R = ppR + 1 + i;
    recap.put(R, 1, s(`${bd.name} — priced portion`));
    recap.put(R, 2, f(`'${bd.tab}'!K${G.mat}`, "money"));
    recap.put(R, 3, f(`'${bd.tab}'!O${G.lab}`, "money"));
    recap.put(R, 4, f(`'${bd.tab}'!N${G.hrs}`, "decimal"));
    recap.put(R, 5, s("material / labor / hours", "note"));
  });

  // alternates
  const altR0 = ppR + nB + 3;
  recap.put(altR0, 1, s("ALTERNATES", "bold"));
  [
    "ALTERNATE",
    "BUILDING",
    "MATERIAL (priced)",
    "LABOR (priced)",
    "OUTSTANDING",
    "DIRECT COST",
    "WITH OH & P",
    "ADD / DEDUCT",
  ].forEach((h, c) => {
    recap.put(altR0 + 1, 1 + c, s(h, "header"));
  });
  let ar = altR0 + 2;
  const altRows: Record<string, number[]> = {};
  for (const a of st.alternates)
    for (const bd of st.buildings) {
      const t = altTot[bd.code]?.[a.id];
      if (!t) continue;
      const tab = `'${bd.tab}'`;
      recap.put(ar, 1, s(a.label, "wrap"));
      recap.put(ar, 2, s(bd.name));
      recap.put(ar, 3, f(`${tab}!K${t.mat}`, "money"));
      recap.put(ar, 4, f(`${tab}!O${t.lab}`, "money"));
      recap.put(ar, 5, f(`${tab}!Q${t.out}`, "decimal"));
      recap.put(
        ar,
        6,
        f(
          `IF(F${ar}=0,${guard([IN.materialTax, IN.laborTax], `D${ar}*(1+${IN.materialTax})+E${ar}*(1+${IN.laborTax})`)},"")`,
          "money",
        ),
      );
      const ohp =
        st.profitBase === "direct"
          ? `G${ar}*(1+${IN.overhead}+${IN.profit})`
          : `G${ar}*(1+${IN.overhead})*(1+${IN.profit})`;
      recap.put(
        ar,
        7,
        f(guard([`G${ar}`, IN.overhead, IN.profit], ohp), "money"),
      );
      recap.put(ar, 8, s(a.semantics));
      altRows[a.id] = [...(altRows[a.id] ?? []), ar];
      ar++;
    }
  if (ar === altR0 + 2) {
    recap.put(ar, 1, s("No alternate scope extracted.", "note"));
    ar++;
  }

  // bid summary
  const bs = ar + 2;
  recap.put(bs, 1, s("BID SUMMARY", "bold"));
  const rows: [string, string][] = [
    ["TOTAL MATERIAL COST", `C${totR}`],
    ["MATERIAL SALES TAX", `E${totR}`],
    ["TOTAL LABOR COST", `D${totR}`],
    ["LABOR TAX", `F${totR}`],
    ["TOTAL COST (DIRECT)", `G${totR}`],
    ["OVERHEADS", `H${totR}`],
    ["PROFIT", `I${totR}`],
    ["TOTAL COST WITH OVERHEADS + PROFIT", `J${totR}`],
  ];
  rows.forEach(([k, x], i) => {
    recap.put(bs + 1 + i, 2, s(k));
    recap.put(bs + 1 + i, 4, f(x, "money"));
  });
  const w = bs + rows.length;
  const extras: [string, string][] = [
    ["BID SECURITY", IN.bidSecurity],
    ["ALLOWANCES", IN.allowance],
    ["MOBILIZATION / DEMOBILIZATION", IN.mobilization],
    ["SUB-CONTRACTS / QUOTATIONS", IN.subcontracts],
  ];
  extras.forEach(([k, x], i) => {
    recap.put(w + 1 + i, 2, s(k));
    recap.put(w + 1 + i, 4, f(x, "money"));
  });
  const bondR = w + extras.length + 1;
  recap.put(bondR, 2, s("BOND PREMIUM (rate × total with OH & P)"));
  recap.put(
    bondR,
    4,
    f(guard([`E${w}`, IN.bond], `E${w}*${IN.bond}`), "money"),
  );
  const baseR = bondR + 1;
  const parts = [
    `E${w}`,
    ...extras.map((_, i) => `E${w + 1 + i}`),
    `E${bondR}`,
  ];
  recap.put(baseR, 2, s("BASE BID PRICE", "bold"));
  recap.put(
    baseR,
    4,
    f(`IF(${BL}=0,${guard(parts, parts.join("+"))},"")`, "totalMoney"),
  );
  recap.put(
    baseR,
    5,
    s(
      blockers.length
        ? `INCOMPLETE — ${blockers.length} readiness blocker(s) open; see the priced portion and the "${READINESS}" sheet`
        : "blank until every line, rate, allowance and markup input is known",
      "note",
    ),
  );
  let ab = baseR + 1;
  for (const a of st.alternates) {
    const rs = altRows[a.id];
    if (!rs) continue;
    const sign = a.semantics === "deduct" ? "-" : "+";
    const sum = rs.map((x) => `H${x}`);
    recap.put(ab, 2, s(`BASE BID ${sign === "+" ? "PLUS" : "LESS"} ${a.id}`));
    recap.put(
      ab,
      4,
      f(
        guard(
          [`E${baseR}`, ...sum, IN.bond],
          `E${baseR}${sign}(${sum.join("+")})*(1+${IN.bond})`,
        ),
        "money",
      ),
    );
    ab++;
  }

  // manhours
  const mh = ab + 2;
  recap.put(mh, 1, s("MANHOUR ANALYSIS", "bold"));
  const hrs = st.buildings
    .map((bd) => `'${bd.tab}'!N${grand[bd.code].hrs}`)
    .join("+");
  const man: [string, string, CellStyle][] = [
    ["Total manhours (priced portion)", hrs, "decimal"],
    [
      "Total manhours with supervision",
      guard(
        [`D${mh + 1}`, IN.supervisionPct],
        `D${mh + 1}*(1+${IN.supervisionPct})`,
      ),
      "decimal",
    ],
    ["Man-days (8 h)", guard([`D${mh + 2}`], `D${mh + 2}/8`), "decimal"],
    [
      "Duration in working days at man load",
      guard([`D${mh + 3}`, IN.manLoad], `D${mh + 3}/${IN.manLoad}`),
      "decimal",
    ],
    ["Electrician rate", IN.laborRate, "money"],
    [
      "Composite labor rate (labor ÷ hours)",
      `IF(D${mh + 1}=0,"",D${totR}/D${mh + 1})`,
      "money",
    ],
    ["Prevailing wage rate", IN.prevailingWage, "money"],
  ];
  man.forEach(([k, x, style], i) => {
    recap.put(mh + 1 + i, 1, s(k));
    recap.put(mh + 1 + i, 3, f(x, style));
  });
  if (mh + man.length + 2 >= inRow0)
    throw new Error("Recap layout overlaps the inputs block");

  const rd = new Grid();
  rd.put(1, 0, s(`READINESS — ${st.projectName}`, "title"));
  rd.put(
    2,
    0,
    s(
      blockers.length
        ? `${blockers.length} open blocker(s): the complete bid is blank. This file is a DRAFT.`
        : "No open blockers.",
      "bold",
    ),
  );
  ["KIND", "BUILDING", "BLOCKER", "SOURCE"].forEach((h, c) => {
    rd.put(4, c, s(h, "header"));
  });
  blockers.forEach((bk, i) => {
    rd.put(5 + i, 0, s(bk.kind));
    rd.put(5 + i, 1, s(bk.building ?? "project"));
    rd.put(5 + i, 2, s(bk.message, "wrap"));
    rd.put(5 + i, 3, s(bk.source ?? ""));
  });

  const sheets: Sheet[] = [
    {
      name: RECAP,
      rows: recap.rows,
      colWidths: [3, 44, 30, 16, 16, 16, 16, 16, 16, 14, 14, 14, 14],
      landscape: true,
    },
    ...tabs,
    ...mats,
    { name: READINESS, rows: rd.rows, colWidths: [14, 12, 90, 30] },
  ];
  for (const sh of sheets)
    sh.rows = sh.rows.map((row) => row.map((c) => c ?? null));
  return sheets;
}

/** Fills cached values, verifies them independently, writes the .xlsx. */
export function writeEstimateWorkbook(
  lines: EstimateLine[],
  st: EstimateSettings,
) {
  const sheets = buildEstimateSheets(lines, st);
  const rc = new Recalc(sheets);
  for (const sh of sheets)
    sh.rows.forEach((row, ri) => {
      row.forEach((c, ci) => {
        if (c?.t === "f") c.cached = rc.value(sh.name, ci, ri + 1);
      });
    });
  const check = recalcCheck(sheets);
  if (check.problems.length)
    throw new Error(
      `Workbook recalculation failed: ${check.problems.slice(0, 5).join("; ")}`,
    );
  return {
    bytes: writeXlsx(sheets, {
      title: st.projectName,
      creator: "Candela Systems takeoff",
    }),
    sheets,
    formulas: check.formulas,
  };
}

export type EstimateSummary = {
  rows: { label: string; value: number | null }[];
  baseBid: number | null;
  /** Material + labor of the lines that are priced (known portion). */
  pricedPortion: number | null;
  missingInputs: string[];
  unpricedLines: number;
  /** Packages whose supply still awaits a vendor quote (totals incomplete). */
  awaitingQuotes?: string[];
  /** Typed readiness blockers (same list the workbook counts). */
  blockers: Blocker[];
  /** True only when the complete BASE BID PRICE is stated. */
  complete: boolean;
};

/**
 * The displayed estimate. Read from the SAME workbook build the export
 * writes (cached formula values), so screen and file cannot disagree.
 */
export function summarizeEstimate(
  lines: EstimateLine[],
  st: EstimateSettings,
): EstimateSummary {
  const { sheets } = writeEstimateWorkbook(lines, st);
  const recapSheet = sheets[0];
  const rows: { label: string; value: number | null }[] = [];
  let started = false;
  for (const row of recapSheet.rows) {
    const label = row[2];
    const val = row[4];
    if (label?.t === "s" && label.v === "TOTAL MATERIAL COST") started = true;
    if (!started || label?.t !== "s") continue;
    const cached = val && val.t === "f" ? val.cached : null;
    rows.push({
      label: String(label.v),
      value: typeof cached === "number" ? cached : null,
    });
    if (label.v === "BASE BID PRICE") break;
  }
  const get = (l: string) => rows.find((r) => r.label === l)?.value ?? null;
  const ins: [string, { value: number | null }][] = [
    ["labor rate", st.laborRate],
    ["material tax", st.materialTax],
    ["labor tax", st.laborTax],
    ["overhead", st.overhead],
    ["profit", st.profit],
    ["bond", st.bond],
    ["allowance", st.allowance],
    ["mobilization", st.mobilization],
    ["subcontracts", st.subcontracts],
    ["bid security", st.bidSecurity],
  ];
  // Known priced portion: the building sheets' per-line formulas
  // (qty × (1+waste) × rate; qty × (1+waste) × hours × labor rate) over the
  // base-scope lines that have every input, even when other lines do not.
  let mat: number | null = null;
  let lab: number | null = null;
  for (const l of lines) {
    if (l.scope !== "BASE" || l.qty === null) continue;
    const q = l.qty * (1 + (l.waste ?? 0));
    if (l.responsibility === "included" && l.materialRate !== null)
      mat = (mat ?? 0) + q * l.materialRate;
    if (l.hoursPerUnit !== null && st.laborRate.value !== null)
      lab = (lab ?? 0) + q * l.hoursPerUnit * st.laborRate.value;
  }
  return {
    rows,
    baseBid: get("BASE BID PRICE"),
    pricedPortion:
      mat === null && lab === null ? null : (mat ?? 0) + (lab ?? 0),
    missingInputs: ins.filter(([, v]) => v.value === null).map(([k]) => k),
    unpricedLines: lines.filter((l) => l.status !== "priced").length,
    awaitingQuotes: [
      ...new Set(
        lines.flatMap((l) =>
          l.awaitingQuote ? [l.awaitingQuote.package] : [],
        ),
      ),
    ].sort(),
    blockers: readinessOf(lines, st),
    complete: get("BASE BID PRICE") !== null,
  };
}

/** The exact blocker list the workbook counts. */
export function readinessOf(
  lines: EstimateLine[],
  st: EstimateSettings,
): Blocker[] {
  return dedupeBlockers([
    ...(st.blockers ?? []),
    ...lineBlockers(
      lines,
      st.buildings.map((bd) => bd.code),
    ),
  ]);
}
