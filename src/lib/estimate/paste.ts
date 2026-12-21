/**
 * Paste from Excel into the Estimate grid.
 *
 * When the first pasted row looks like headers, columns are mapped by header
 * name; otherwise by position in the grid's column order. Money text such as
 * "$1,234" and "11.00" becomes numbers. Rows that can't be read are reported,
 * never silently dropped.
 */
import { evaluateCell, isPlainNumber } from "@/lib/numericExpression";
import { ESTIMATE_SPECS } from "@/lib/sheetExpressions";
import { normaliseUnit, parseNumberCell } from "./model";

export type EstimateField =
  | "index"
  | "dwg"
  | "csi"
  | "description"
  | "qty"
  | "calcText"
  | "unit"
  | "matUnit"
  | "totalMat"
  | "unitHours"
  | "totalHrs"
  | "laborDollars"
  | "lineTotal"
  | "rateSource"
  | "rateStatus"
  | "evidence";

/** The grid's columns, left to right. */
export const ESTIMATE_COLUMNS: {
  field: EstimateField;
  label: string;
  computed: boolean;
}[] = [
  { field: "index", label: "#", computed: true },
  { field: "dwg", label: "DWG", computed: false },
  { field: "csi", label: "CSI no.", computed: false },
  { field: "description", label: "Description", computed: false },
  { field: "qty", label: "Qty", computed: false },
  { field: "calcText", label: "Calc", computed: false },
  { field: "unit", label: "Unit", computed: false },
  { field: "matUnit", label: "$/Unit mat", computed: false },
  { field: "totalMat", label: "$ Total mat", computed: true },
  { field: "unitHours", label: "Unit hrs", computed: false },
  { field: "totalHrs", label: "Total hrs", computed: true },
  { field: "laborDollars", label: "Labor $", computed: true },
  { field: "lineTotal", label: "Line total", computed: true },
  { field: "rateSource", label: "Source", computed: false },
  { field: "rateStatus", label: "Status", computed: true },
  { field: "evidence", label: "Evidence", computed: true },
];

const HEADER_ALIASES: Record<string, EstimateField> = {
  "#": "index",
  no: "index",
  item: "index",
  dwg: "dwg",
  drawing: "dwg",
  sheet: "dwg",
  csi: "csi",
  "csi no": "csi",
  "csi number": "csi",
  description: "description",
  "item description": "description",
  "existing fixture type": "description",
  qty: "qty",
  quantity: "qty",
  calc: "calcText",
  calculation: "calcText",
  unit: "unit",
  uom: "unit",
  "unit mat": "matUnit",
  "$ unit mat": "matUnit",
  "$/unit mat": "matUnit",
  "material unit": "matUnit",
  "unit material": "matUnit",
  "material cost": "matUnit",
  "mat unit": "matUnit",
  "total mat": "totalMat",
  "$ total mat": "totalMat",
  "unit hrs": "unitHours",
  "unit hours": "unitHours",
  "hrs unit": "unitHours",
  "labor hours": "unitHours",
  "total hrs": "totalHrs",
  "total hours": "totalHrs",
  "labor $": "laborDollars",
  labor: "laborDollars",
  "line total": "lineTotal",
  total: "lineTotal",
  source: "rateSource",
  "rate source": "rateSource",
  status: "rateStatus",
  evidence: "evidence",
};

const normHeader = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9#$/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function headerField(cell: string): EstimateField | null {
  const h = normHeader(cell);
  if (HEADER_ALIASES[h]) return HEADER_ALIASES[h];
  const loose = h.replace(/[$/]/g, " ").replace(/\s+/g, " ").trim();
  return HEADER_ALIASES[loose] ?? null;
}

export type PastedLine = {
  dwg?: string | null;
  csi?: string | null;
  description?: string;
  qty?: number | null;
  calcText?: string | null;
  unit?: string;
  matUnit?: number | null;
  unitHours?: number | null;
  rateSource?: string | null;
  /** Raw arithmetic exactly as pasted (e.g. "1+1"), kept beside the number. */
  rawInputs?: { qty?: string; matUnit?: string; unitHours?: string };
};

export type PasteResult = {
  lines: PastedLine[];
  byHeader: boolean;
  problems: { row: number; reason: string; text: string }[];
};

/** Split clipboard text (tab-separated, Excel quoting) into cells. */
export function splitClipboard(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * @param startField where a position-mapped paste begins (the focused column).
 */
export function parseEstimatePaste(
  text: string,
  startField: EstimateField = "dwg",
): PasteResult {
  const grid = splitClipboard(text);
  const problems: PasteResult["problems"] = [];
  if (!grid.length) return { lines: [], byHeader: false, problems };

  const headerHits = grid[0].map(headerField);
  const byHeader = headerHits.filter(Boolean).length >= 2;
  let fields: (EstimateField | null)[];
  let body: string[][];
  if (byHeader) {
    fields = headerHits;
    body = grid.slice(1);
  } else {
    const start = Math.max(
      0,
      ESTIMATE_COLUMNS.findIndex((c) => c.field === startField),
    );
    fields = grid[0].map((_, i) => ESTIMATE_COLUMNS[start + i]?.field ?? null);
    body = grid;
  }

  const lines: PastedLine[] = [];
  body.forEach((cells, i) => {
    const rowNo = i + (byHeader ? 2 : 1);
    const line: PastedLine = {};
    const bad: string[] = [];
    cells.forEach((raw, c) => {
      const f = fields[c];
      const v = raw.trim();
      if (!f || v === "") return;
      switch (f) {
        case "dwg":
        case "csi":
        case "calcText":
        case "rateSource":
          line[f] = v;
          break;
        case "description":
          line.description = v;
          break;
        case "unit": {
          const u = normaliseUnit(v);
          if (u) line.unit = u;
          else bad.push(`unit “${v}” is not EA, LF, SF, CY or LS`);
          break;
        }
        case "qty":
        case "matUnit":
        case "unitHours": {
          // Spreadsheet-formatted numbers ("$1,200", "(5)") stay plain
          // numbers; anything else goes through the shared safe grammar so
          // "1+1" keeps its raw text and stores 2. Never eval().
          const plain = parseNumberCell(v);
          const label =
            f === "qty" ? "Qty" : f === "matUnit" ? "$/Unit mat" : "Unit hrs";
          if (plain !== null && !/[*/^]|\d\s*[+]\s*\d/.test(v)) {
            if (plain < 0) bad.push(`${label} “${v}” must not be negative`);
            else line[f] = plain;
            break;
          }
          const r = evaluateCell(v, ESTIMATE_SPECS[f]);
          if (!r.ok) bad.push(`${label} “${v}”: ${r.error}`);
          else {
            line[f] = r.stored;
            if (!isPlainNumber(r.raw))
              line.rawInputs = { ...(line.rawInputs ?? {}), [f]: r.raw };
          }
          break;
        }
        default:
          // Computed columns (#, totals, status, evidence) are recalculated.
          break;
      }
    });
    const isSectionHeader =
      !line.description &&
      line.qty === undefined &&
      cells.some((c) => c.trim() !== "");
    if (bad.length) {
      problems.push({
        row: rowNo,
        reason: bad.join("; "),
        text: cells.join(" | "),
      });
    } else if (isSectionHeader && Object.keys(line).length === 0) {
      problems.push({
        row: rowNo,
        reason: "no description, quantity or price in a column the grid uses",
        text: cells.join(" | "),
      });
    }
    if (Object.keys(line).length) lines.push(line);
  });
  return { lines, byHeader, problems };
}
