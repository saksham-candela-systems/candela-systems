/**
 * A small, dependency-light .xlsx (Office Open XML) writer.
 *
 * Why not SheetJS: the bundled community `xlsx` build writes formulas but not
 * cell styles, frozen panes or print titles, which a reviewable estimate
 * needs. This writes the package directly and zips it with `fflate` (already
 * a dependency).
 *
 * Safety: every text cell is written as an INLINE STRING. Excel never parses
 * an inline string as a formula, so imported or model-generated text such as
 * `=HYPERLINK(...)` stays inert text. Formulas only come from `formula` cells,
 * which only this app's export code creates. No external links, no macros.
 */
import { strToU8, zipSync } from "fflate";

export type CellStyle =
  | "default"
  | "header"
  | "wrap"
  | "money"
  | "decimal"
  | "unknown"
  | "totalMoney"
  | "percent"
  | "inputDecimal"
  | "inputMoney"
  | "title"
  | "bold"
  | "note"
  | "totalDecimal"
  | "hours"
  | "inputHours";

const STYLE_INDEX: Record<CellStyle, number> = {
  default: 0,
  header: 1,
  wrap: 2,
  money: 3,
  decimal: 4,
  unknown: 5,
  totalMoney: 6,
  percent: 7,
  inputDecimal: 8,
  inputMoney: 9,
  title: 10,
  bold: 11,
  note: 12,
  totalDecimal: 13,
  hours: 14,
  inputHours: 15,
};

export type Cell =
  | { t: "s"; v: string; s?: CellStyle }
  | { t: "n"; v: number; s?: CellStyle }
  /** Styled but empty (e.g. a yellow input cell awaiting a value). */
  | { t: "b"; s?: CellStyle }
  | {
      t: "f";
      /** Formula WITHOUT the leading "=". */
      f: string;
      /** Cached result so viewers that don't recalc still show it. */
      cached?: number | string | null;
      s?: CellStyle;
    }
  | null;

export type Sheet = {
  name: string;
  rows: Cell[][];
  colWidths?: number[];
  /** Freeze everything above this 1-based row (e.g. 2 freezes row 1). */
  freezeRow?: number;
  /** A1-style autofilter range, e.g. "A4:L40". */
  autoFilter?: string;
  /** 1-based header row repeated on every printed page. */
  printTitleRow?: number;
  landscape?: boolean;
  /** Printed page header/footer (Excel &-codes allowed, e.g. "&P of &N"). */
  header?: string;
  footer?: string;
  /**
   * Row heights in points by 1-based row. Rows not listed that contain a
   * wrapped text cell get an estimated height from the column width.
   */
  rowHeights?: Record<number, number>;
};

export function colName(i: number): string {
  let n = i + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function ref(col: number, row1: number): string {
  return `${colName(col)}${row1}`;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping XML-illegal chars is the point
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function xmlEscape(s: string): string {
  return s
    .replace(XML_ILLEGAL, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Excel's hard cell limit. */
const MAX_CELL_TEXT = 32_767;

/**
 * Unique Excel-legal sheet names (≤31 chars, no []:*?/\\, case-insensitive
 * unique). Names that collide after truncation get a numbered suffix.
 */
export function uniqueSheetNames(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((n) => sanitizeSheetName(n, taken));
}

export function sanitizeSheetName(name: string, taken: Set<string>): string {
  let base =
    name
      .replace(/[\\/?*[\]:]/g, " ")
      .replace(/^'+|'+$/g, "")
      .trim()
      .slice(0, 31) || "Sheet";
  let candidate = base;
  let i = 2;
  while (taken.has(candidate.toLowerCase())) {
    const suffix = ` (${i++})`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
  }
  base = candidate;
  taken.add(base.toLowerCase());
  return base;
}

function cellXml(cell: Cell, r: string): string {
  if (!cell) return "";
  const s = STYLE_INDEX[cell.s ?? "default"];
  const sAttr = s ? ` s="${s}"` : "";
  if (cell.t === "b") return sAttr ? `<c r="${r}"${sAttr}/>` : "";
  if (cell.t === "s") {
    const text = xmlEscape(String(cell.v ?? "").slice(0, MAX_CELL_TEXT));
    return `<c r="${r}" t="inlineStr"${sAttr}><is><t xml:space="preserve">${text}</t></is></c>`;
  }
  if (cell.t === "n") {
    if (!Number.isFinite(cell.v)) {
      throw new Error(`Non-finite number at ${r}`);
    }
    return `<c r="${r}"${sAttr}><v>${cell.v}</v></c>`;
  }
  if (!cell.f.trim()) throw new Error(`Empty formula at ${r}`);
  const f = `<f>${xmlEscape(cell.f)}</f>`;
  if (typeof cell.cached === "number" && Number.isFinite(cell.cached)) {
    return `<c r="${r}"${sAttr}>${f}<v>${cell.cached}</v></c>`;
  }
  if (typeof cell.cached === "string") {
    return `<c r="${r}" t="str"${sAttr}>${f}<v>${xmlEscape(cell.cached)}</v></c>`;
  }
  return `<c r="${r}"${sAttr}>${f}</c>`;
}

/** Estimated wrapped-row height (points) from text length and col width. */
export function estimateRowHeight(
  row: Cell[],
  colWidths: number[] | undefined,
): number | null {
  if (!colWidths?.length) return null;
  let lines = 1;
  row.forEach((c, ci) => {
    if (!c || c.t !== "s" || (c.s !== "wrap" && c.s !== "note")) return;
    const w = Math.max(4, (colWidths[ci] ?? 10) - 1);
    const n = String(c.v ?? "")
      .split("\n")
      .reduce((a, part) => a + Math.max(1, Math.ceil(part.length / w)), 0);
    lines = Math.max(lines, n);
  });
  return lines > 1 ? Math.min(409, lines * 12.75 + 2) : null;
}

function sheetXml(sheet: Sheet): string {
  const rowsXml = sheet.rows
    .map((row, ri) => {
      const r1 = ri + 1;
      const cells = row.map((c, ci) => cellXml(c, ref(ci, r1))).join("");
      const ht =
        sheet.rowHeights?.[r1] ?? estimateRowHeight(row, sheet.colWidths);
      const hAttr = ht ? ` ht="${ht}" customHeight="1"` : "";
      return `<row r="${r1}"${hAttr}>${cells}</row>`;
    })
    .join("");
  const cols = sheet.colWidths?.length
    ? `<cols>${sheet.colWidths
        .map(
          (w, i) =>
            `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`,
        )
        .join("")}</cols>`
    : "";
  const pane =
    sheet.freezeRow && sheet.freezeRow > 1
      ? `<pane ySplit="${sheet.freezeRow - 1}" topLeftCell="A${sheet.freezeRow}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>`
      : "";
  const views = `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`;
  const filter = sheet.autoFilter
    ? `<autoFilter ref="${sheet.autoFilter}"/>`
    : "";
  const setup = `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup orientation="${sheet.landscape === false ? "portrait" : "landscape"}" fitToWidth="1" fitToHeight="0"/>${
    sheet.header || sheet.footer
      ? `<headerFooter>${sheet.header ? `<oddHeader>${xmlEscape(sheet.header)}</oddHeader>` : ""}${sheet.footer ? `<oddFooter>${xmlEscape(sheet.footer)}</oddFooter>` : ""}</headerFooter>`
      : ""
  }`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>${views}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rowsXml}</sheetData>${filter}${setup}</worksheet>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="4"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0.####"/><numFmt numFmtId="166" formatCode="0.00%"/><numFmt numFmtId="167" formatCode="#,##0.0000&quot; h&quot;"/></numFmts>
<fonts count="5"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><color rgb="FF9C0006"/><name val="Arial"/></font><font><b/><sz val="13"/><name val="Arial"/></font><font><i/><sz val="9"/><color rgb="FF555555"/><name val="Arial"/></font></fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="16">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center" horizontal="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="164" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="166" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="165" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="164" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="165" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="167" fontId="0" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export type WorkbookMeta = { title?: string; creator?: string };

export function writeXlsx(
  sheets: Sheet[],
  meta: WorkbookMeta = {},
): Uint8Array {
  if (sheets.length === 0)
    throw new Error("A workbook needs at least one sheet.");
  const taken = new Set<string>();
  const named = sheets.map((s) => ({
    ...s,
    name: sanitizeSheetName(s.name, taken),
  }));

  const files: Record<string, Uint8Array> = {};
  files["[Content_Types].xml"] =
    strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${named
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join("")}</Types>`);
  files["_rels/.rels"] =
    strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  files["docProps/core.xml"] =
    strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEscape(meta.title ?? "Estimate")}</dc:title><dc:creator>${xmlEscape(meta.creator ?? "")}</dc:creator></cp:coreProperties>`);

  const definedNames = named
    .map((s, i) =>
      s.printTitleRow
        ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${s.name.replace(/'/g, "''")}'!$${s.printTitleRow}:$${s.printTitleRow}</definedName>`
        : "",
    )
    .concat(
      named.map((s, i) =>
        s.autoFilter
          ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${s.name.replace(/'/g, "''")}'!${s.autoFilter
              .split(":")
              .map((p) => p.replace(/^([A-Z]+)(\d+)$/, "$$$1$$$2"))
              .join(":")}</definedName>`
          : "",
      ),
    )
    .join("");
  files["xl/workbook.xml"] =
    strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${named
      .map(
        (s, i) =>
          `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
      )
      .join(
        "",
      )}</sheets>${definedNames ? `<definedNames>${definedNames}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
  files["xl/_rels/workbook.xml.rels"] =
    strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${named
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join(
        "",
      )}<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  files["xl/styles.xml"] = strToU8(STYLES_XML);
  named.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s));
  });
  return zipSync(files, { level: 6 });
}
