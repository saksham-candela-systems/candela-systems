/**
 * Spreadsheet → structured cell evidence (pure over an xlsx WorkBook).
 *
 * Every non-empty cell keeps its sheet, A1 coordinate, value and formula, so
 * a quantity read from a workbook can be traced to `Sheet!C12 (=A12*B12)`.
 * Large workbooks are split into bounded parts by sheet and row range (the
 * header row repeated) instead of being truncated; each part is labelled so
 * coverage is visible.
 */

export type CellEvidence = {
  sheet: string;
  ref: string;
  row: number;
  value: string;
  formula: string | null;
};

export type SheetEvidence = {
  name: string;
  rows: { row: number; cells: CellEvidence[]; text: string }[];
};

type XlsxLike = {
  utils: {
    decode_range: (r: string) => {
      s: { r: number; c: number };
      e: { r: number; c: number };
    };
    encode_cell: (c: { r: number; c: number }) => string;
  };
};
type WorkBookLike = {
  SheetNames: string[];
  Sheets: Record<
    string,
    Record<string, { v?: unknown; w?: string; f?: string } | unknown>
  >;
};

const quote = (s: string) =>
  /^-?\d+(\.\d+)?$/.test(s) ? s : JSON.stringify(s);

export function workbookEvidence(
  XLSX: XlsxLike,
  wb: WorkBookLike,
): SheetEvidence[] {
  const out: SheetEvidence[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name] as Record<string, unknown> & { "!ref"?: string };
    const sheet: SheetEvidence = { name, rows: [] };
    out.push(sheet);
    if (!ws?.["!ref"]) continue;
    const range = XLSX.utils.decode_range(ws["!ref"]);
    for (let r = range.s.r; r <= range.e.r; r++) {
      const cells: CellEvidence[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        const cell = ws[ref] as
          | { v?: unknown; w?: string; f?: string }
          | undefined;
        if (!cell || (cell.v === undefined && !cell.f)) continue;
        const value =
          typeof cell.v === "number"
            ? String(cell.v)
            : String(cell.w ?? cell.v ?? "");
        if (value === "" && !cell.f) continue;
        cells.push({
          sheet: name,
          ref,
          row: r + 1,
          value,
          formula: cell.f ? `=${cell.f}` : null,
        });
      }
      if (!cells.length) continue;
      sheet.rows.push({
        row: r + 1,
        cells,
        text: `R${r + 1}: ${cells.map((c) => `${c.ref}=${quote(c.value)}${c.formula ? ` (${c.formula})` : ""}`).join(" | ")}`,
      });
    }
  }
  return out;
}

export type EvidencePart = {
  label: string;
  text: string;
  sheet: string;
  fromRow: number;
  toRow: number;
};

/** Bounded parts; a sheet larger than `maxChars` is split by rows with its header repeated. */
export function chunkEvidence(
  sheets: SheetEvidence[],
  maxChars: number,
): EvidencePart[] {
  const parts: EvidencePart[] = [];
  for (const s of sheets) {
    if (!s.rows.length) continue;
    const header = s.rows[0];
    let buf: string[] = [];
    let from = header.row;
    let size = 0;
    const flush = (to: number) => {
      if (!buf.length) return;
      parts.push({
        label: `Sheet "${s.name}" rows ${from}–${to}`,
        sheet: s.name,
        fromRow: from,
        toRow: to,
        text: `## Sheet: ${s.name} (rows ${from}–${to}; cell references and formulas preserved)\n${from === header.row ? "" : `${header.text}\n`}${buf.join("\n")}`,
      });
      buf = [];
      size = 0;
    };
    let last = header.row;
    // Room for the part heading and the repeated header row.
    const budget = Math.max(1_000, maxChars - header.text.length - 200);
    for (const r of s.rows) {
      if (size + r.text.length + 1 > budget && buf.length) {
        flush(last);
        from = r.row;
      }
      buf.push(
        r.text.length > budget
          ? `${r.text.slice(0, budget - 40)} …[row too long, cut]`
          : r.text,
      );
      size += r.text.length + 1;
      last = r.row;
    }
    flush(last);
  }
  // Pack small sheets together up to the bound, preserving order.
  const packed: EvidencePart[] = [];
  for (const p of parts) {
    const prev = packed[packed.length - 1];
    if (prev && prev.text.length + p.text.length + 2 <= maxChars) {
      prev.text += `\n\n${p.text}`;
      prev.label += `; ${p.label}`;
      prev.toRow = p.toRow;
    } else packed.push({ ...p });
  }
  return packed;
}
