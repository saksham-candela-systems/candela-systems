/**
 * src/lib/copyNaming.ts
 *
 * Naming a copy, for both the display name and the reference code.
 *
 * One helper for both, because they have the same two requirements and had
 * neither: the old code appended `-COPY` unconditionally, so copying a copy
 * produced `ASA-2026-014-COPY-COPY`, and copying the original twice produced
 * two projects with the same reference code.
 *
 * The rules:
 *   1. Strip any suffix this function itself could have added, so the suffix
 *      never compounds. `-COPY`, `-COPY-2`, ` (Copy)` and ` (Copy 2)` are all
 *      recognised — the last two because that is what earlier versions wrote.
 *   2. Take the lowest free suffix, checked against what is ACTUALLY in the
 *      table. Not a count, not a timestamp: deleting a copy should free its
 *      name again, and two people copying at once must not collide.
 */

/** `-COPY`, `-COPY-3`, ` (Copy)`, ` (Copy 4)` — with or without spacing. */
const COPY_SUFFIX =
  /(?:\s*-\s*COPY(?:\s*-\s*(\d+))?|\s*\(\s*Copy(?:\s+(\d+))?\s*\))$/i;

/**
 * The name with any copy suffix removed, however many are stacked up.
 *
 * Repeated because a value that already went wrong once — `X-COPY-COPY` from
 * the old behaviour — should come back to `X`, not `X-COPY`.
 */
export function stripCopySuffix(value: string): string {
  let base = value.trim();
  while (COPY_SUFFIX.test(base)) {
    base = base.replace(COPY_SUFFIX, "").trim();
  }
  return base || value.trim();
}

/** Is this value a copy of something, by its name alone? */
export function hasCopySuffix(value: string): boolean {
  return COPY_SUFFIX.test(value.trim());
}

/**
 * The lowest free `-COPY` name for `source`.
 *
 * @param taken Everything already in use — the caller reads it from the table,
 *   so the answer is true at the moment it is used rather than derived from a
 *   count that drifts as projects are deleted.
 * @param separator `-` for reference codes (`ASA-2026-014-COPY`); the same
 *   shape is used for names so both entry points read alike.
 */
export function nextCopyName(
  source: string,
  taken: Iterable<string>,
  options: { separator?: string; suffix?: string; limit?: number } = {},
): string {
  const separator = options.separator ?? "-";
  const suffix = options.suffix ?? "COPY";
  const limit = options.limit ?? 500;

  const base = stripCopySuffix(source);
  // Compared case-insensitively: `il-1-copy` and `IL-1-COPY` are the same
  // code to a person reading a list of projects.
  const used = new Set(
    Array.from(taken, (value) => value.trim().toLowerCase()),
  );

  const candidate = (index: number) =>
    index === 1
      ? `${base}${separator}${suffix}`
      : `${base}${separator}${suffix}${separator}${index}`;

  for (let index = 1; index <= limit; index++) {
    const name = candidate(index);
    if (!used.has(name.toLowerCase())) return name;
  }

  /**
   * 500 copies of one project is not a real workspace, but returning
   * something colliding would be worse than something ugly: fall back to a
   * timestamp, which is unique by construction.
   */
  return `${base}${separator}${suffix}${separator}${Date.now()}`;
}
