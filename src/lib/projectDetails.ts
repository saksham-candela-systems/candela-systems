/**
 * src/lib/projectDetails.ts
 *
 * Which of the quote's customer-facing details a form save should write.
 *
 * Contact, Email, Building type, Utility and Scope are project-level: none
 * of them is in `SHEET_FIELDS`, so `projectColumnsFromSheet` does not write
 * them and the sheet cannot clobber them. That also means the form's save
 * has to write them itself — and it cannot simply write its own copy,
 * because the quote page edits the same five fields. A form opened before a
 * quote-side edit would revert it.
 *
 * So this is a three-way merge with the stored intake snapshot as the common
 * ancestor: a field is written only where the form's value differs from the
 * value the form was LOADED with. Unchanged in the form means whatever the
 * quote says now wins.
 *
 * Pure and here rather than inline in the handler so the rule can be tested
 * without a database — it is the kind of thing that is silently wrong.
 */

export const PROJECT_DETAIL_FIELDS = [
  "contactPerson",
  "contactEmail",
  "buildingType",
  "utilityCompany",
  "scope",
] as const;

export type ProjectDetailField = (typeof PROJECT_DETAIL_FIELDS)[number];

type DetailSource = Partial<Record<ProjectDetailField, string | null>>;

/**
 * The fields to write, trimmed, with a cleared field as `null`.
 *
 * @param payload  the form being saved
 * @param prior    the snapshot the form was loaded from, or null for a
 *                 legacy project that had none — in which case the form was
 *                 reconstructed from these very columns, so writing them all
 *                 back is a no-op unless the estimator typed something.
 */
export function changedProjectDetails(
  payload: DetailSource,
  prior: DetailSource | null,
): Partial<Record<ProjectDetailField, string | null>> {
  const out: Partial<Record<ProjectDetailField, string | null>> = {};
  for (const field of PROJECT_DETAIL_FIELDS) {
    const next = (payload[field] ?? "").trim();
    const before = (prior?.[field] ?? "").trim();
    if (prior && next === before) continue;
    out[field] = next || null;
  }
  return out;
}
