/**
 * src/lib/quoteBoilerplate.ts
 *
 * The standard wording of a quote: the Terms & Conditions a quote falls back
 * to, and the Scope of Work narrative generated for one that has none written.
 *
 * Why this is one module rather than two helpers in the route file: both are
 * painted by THREE renderers — the on-screen document, the one-page Proposal
 * Summary and `buildQuotePdf` for both downloads — and the terms had already
 * drifted. The screen fell back to five clauses while the PDF fell back to the
 * single sentence "Standard Candela Systems terms apply.", so every quote
 * with no terms of its own showed the estimator five clauses and sent the
 * customer one. Nothing could notice, because the two fallbacks were literals
 * in different functions.
 *
 * Never put a fallback, or a clause, in a renderer.
 */

/**
 * The terms a quote carries when nobody has written its own.
 *
 * Clauses are separated by a blank line — `TermsSection` splits on
 * `\n+(?=\d+\.\s)` so a dollar figure like "$2,000,000. " inside a clause
 * cannot be mistaken for the start of the next one.
 */
export const DEFAULT_TERMS = `1. This quote is valid for 90 days from the date of issue. Prices are subject to change after expiration. ComEd incentive amounts are estimates and subject to final program approval.

2. A deposit is required upon contract signing. Balance is due within 30 days of project completion.

3. Any changes to the scope of work must be agreed upon in writing prior to commencement. Change orders will be priced at current labor and material rates.

4. Candela Systems carries General Liability ($2M per occurrence), Workers' Compensation, and Auto Liability insurance. Certificates available upon request.

5. Warranty: All LED products carry the manufacturer's warranty (typically 5 years). Installation labor is warranted for 1 year from the date of completion.`;

/**
 * The terms to print, from whatever the quote stored.
 *
 * ONE semantic, used by every renderer: blank means "none written", so the
 * standard terms apply. Three reasons for that rather than letting an empty
 * string print nothing:
 *
 *  - The editor already coerces an empty textarea to null on save
 *    (`termsText: editedTerms || null`), so "deliberately empty" is not
 *    expressible through the UI. The other semantic would define behaviour
 *    only a direct database write could reach.
 *  - This is a document a customer signs. Silently printing no terms at all
 *    is a worse failure than printing the standard ones.
 *  - Whitespace left behind by a paste would otherwise blank the section.
 *
 * If a quote ever needs to print no terms, that wants an explicit visibility
 * flag like the summary rows have — discoverable and reversible — not an
 * empty string that looks identical to an accident.
 */
export function resolveTermsText(stored: string | null | undefined): string {
  return stored?.trim() || DEFAULT_TERMS;
}

/**
 * The compliance sentence appended to a generated Scope of Work.
 *
 * It used to be hardcoded into both templates, which asserted
 * Illinois-licensed electricians and NEC 2023 for every job regardless of
 * where the site was — project 12's site is in India. It is a workspace
 * setting now (`pricing_settings.scope_jurisdiction_clause`), defaulting to
 * exactly the wording that shipped, so nothing reads differently until
 * somebody edits it.
 */
export const DEFAULT_JURISDICTION_CLAUSE =
  "All electrical work will be performed by Illinois-licensed electricians in accordance with NFPA 70 (NEC 2023) and local jurisdiction requirements.";

/** Only the project fields the narrative is built from. */
export type ScopeProject = {
  name?: string | null;
  model?: string | null;
};

/**
 * The standard Scope of Work narrative for a project with none written.
 *
 * The jurisdiction clause is appended as its own sentence in both templates
 * — a clause the workspace can rewrite has to be a whole sentence, or an
 * edit would have to fit a grammatical slot nobody told the editor about. A
 * cleared clause appends nothing rather than leaving a stray space.
 */
export function buildScopeText(
  project: ScopeProject,
  jurisdictionClause: string = DEFAULT_JURISDICTION_CLAUSE,
): string {
  const name = project.name ?? "the above-referenced property";
  const clause = jurisdictionClause.trim();
  const body =
    project.model === "labor"
      ? `Candela Systems proposes to provide professional LED lighting ` +
        `installation services at ${name}. The scope of this contract includes ` +
        `removal and responsible recycling of all existing lamp and ballast ` +
        `assemblies, installation of LED retrofit products furnished by the ESCO ` +
        `or customer, and verification of proper operation upon completion. All ` +
        `LED fixtures and components are to be supplied by others.`
      : `Candela Systems proposes to furnish and install high-efficiency LED ` +
        `lighting at ${name}. The scope of this contract includes removal and ` +
        `responsible recycling of all existing fluorescent and HID fixtures, ` +
        `supply and installation of premium LED products as specified in the ` +
        `Fixture Schedule below, and verification of proper operation upon ` +
        `completion.`;
  return clause ? `${body} ${clause}` : body;
}

/**
 * The Scope of Work to print.
 *
 * A narrative written by hand (or by the AI content generator) always wins,
 * so an existing quote keeps reading exactly as it did and the setting only
 * affects text generated from now on.
 */
export function resolveScopeText(
  project: ScopeProject,
  scopeText?: string | null,
  jurisdictionClause?: string,
): string {
  return scopeText?.trim() || buildScopeText(project, jurisdictionClause);
}
