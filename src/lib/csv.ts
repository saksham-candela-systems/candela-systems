/**
 * src/lib/csv.ts
 *
 * Tiny CSV writer + browser download helper, shared by every "Download CSV"
 * button in the app (the Job Costing grid on the intake form, and the saved
 * job-costing lines on a quote).
 *
 * Deliberately hand-rolled rather than pulling in a dependency: the whole
 * problem is quoting, and getting that right is ~10 lines.
 */

export type CsvCell = string | number | null | undefined;

/**
 * Quotes a single cell per RFC 4180.
 *
 * A value is wrapped in double quotes when it contains a comma, a quote, a line
 * break, or leading/trailing whitespace (which spreadsheets otherwise eat), and
 * any embedded quote is doubled. A leading `=`, `+`, `-` or `@` is prefixed
 * with a single quote so spreadsheet apps treat it as text instead of a formula.
 */
function escapeCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "number" ? String(value) : value;
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  const needsQuotes = /[",\r\n]/.test(text) || text !== text.trim();
  return needsQuotes ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Turns a grid of values into CSV text (CRLF line endings, as Excel expects). */
export function toCsv(rows: CsvCell[][]): string {
  return rows.map((row) => row.map(escapeCell).join(",")).join("\r\n");
}

/**
 * Saves CSV text as a file in the browser.
 *
 * The `\uFEFF` byte-order mark is what makes Excel open the file as UTF-8 —
 * without it, accented characters and the "—" used in budget labels arrive
 * mangled.
 */
export function downloadCsv(filename: string, csv: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([`\uFEFF${csv}`], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.toLowerCase().endsWith(".csv")
    ? filename
    : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoked on the next tick so the click has definitely been handled.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** "Acme Corp / Job Costing" ➜ "acme-corp-job-costing" — safe for a filename. */
export function slugify(...parts: (string | null | undefined)[]): string {
  const slug = parts
    .filter((p): p is string => Boolean(p?.trim()))
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "export";
}
