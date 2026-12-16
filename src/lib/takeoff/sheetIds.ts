/**
 * Drawing sheet identifiers are written many ways — "E201", "E.201", "E-201",
 * "e 201". Matching uses the normalised key; the UI and the workbook always
 * show the label exactly as the drawing printed it.
 */
export function normalizeSheetId(label: string | null | undefined): string {
  if (!label) return "";
  return label
    .toUpperCase()
    .replace(/[\s.\-_/]+/g, "")
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * Pulls sheet-like references ("E.101", "AX100", "LS101", "A109") out of free
 * text such as a DWG column. Deliberately conservative: 1–3 letters followed
 * by 2–4 digits, optional dot/dash between.
 */
export function extractSheetRefs(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  const re = /\b([A-Z]{1,3})[.\-\s]?(\d{2,4}(?:\.\d{1,2})?)\b/gi;
  for (const m of text.matchAll(re)) {
    out.add(`${m[1].toUpperCase()}${m[2]}`);
  }
  return [...out];
}

/**
 * Expands a written range like "AX100-AX104" into its members. Anything that
 * isn't a clean same-prefix range is returned as-is.
 */
export function expandSheetRange(text: string): string[] {
  const m = text
    .trim()
    .match(
      /^([A-Z]{1,3})[.-]?(\d{2,4})\s*(?:-|–|to)\s*(?:([A-Z]{1,3})[.-]?)?(\d{2,4})$/i,
    );
  if (!m) return [text.trim()];
  const prefix = m[1].toUpperCase();
  if (m[3] && m[3].toUpperCase() !== prefix) return [text.trim()];
  const a = Number(m[2]);
  const b = Number(m[4]);
  if (!(b >= a) || b - a > 50) return [text.trim()];
  const width = m[2].length;
  const out: string[] = [];
  for (let i = a; i <= b; i++)
    out.push(`${prefix}${String(i).padStart(width, "0")}`);
  return out;
}

/** References whose normalised key is not among the supplied sheets. */
export function missingReferences(
  references: string[],
  suppliedLabels: string[],
): string[] {
  const have = new Set(suppliedLabels.map(normalizeSheetId));
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const ref of references.flatMap(expandSheetRange)) {
    const key = normalizeSheetId(ref);
    if (!key || have.has(key) || seen.has(key)) continue;
    seen.add(key);
    missing.push(ref);
  }
  return missing;
}
