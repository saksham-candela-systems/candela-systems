/**
 * Upload → cell grid with source coordinates. CSV keeps its line numbers;
 * XLSX keeps the worksheet row number of each record (first sheet).
 */
import { parseCsv } from "./parse";

export async function gridFromUpload(
  fileName: string,
  bytes: Uint8Array,
): Promise<{ cells: string[]; line: number }[]> {
  if (/\.csv$/i.test(fileName))
    return parseCsv(new TextDecoder().decode(bytes));
  if (/\.xlsx?$/i.test(fileName)) {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(bytes, { type: "array" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    if (!ws) throw new Error("The workbook has no sheets.");
    const range = XLSX.utils.decode_range(ws["!ref"] ?? "A1:A1");
    const out: { cells: string[]; line: number }[] = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const cells: string[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        cells.push(
          cell
            ? String(
                typeof cell.v === "number" ? cell.v : (cell.w ?? cell.v ?? ""),
              )
            : "",
        );
      }
      if (cells.some((x) => x !== "")) out.push({ cells, line: r + 1 });
    }
    return out;
  }
  throw new Error("Only .csv and .xlsx Price Book files are supported.");
}
