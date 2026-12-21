/**
 * Display-only recognition of rate provenance strings written by the retired
 * Rate Catalogue ("NEE27-00123 · NEE 2027 preview · PDF p18 (supplied
 * estimating input)"). Rows that carry one keep their copied values; nothing
 * here looks up or applies rates.
 */
export function isLegacyCatalogueRateSource(
  rateSource: string | null | undefined,
): boolean {
  return (
    !!rateSource &&
    /^\S+-\d+ · .*\(supplied estimating input\)$/.test(rateSource)
  );
}
