/** Validation of the bundled Lumen starter book against its known profile. */
import { LUMEN_SET, type ParseResult } from "./parse";

export const LUMEN_PROFILE = {
  rows: 156,
  trades: { Electrical: 145, AV: 5, "Theatrical Lighting": 5, Rigging: 1 },
  units: { EA: 101, LF: 49, LS: 6 },
} as const;

export function countBy<T>(list: T[], f: (t: T) => string) {
  const m: Record<string, number> = {};
  for (const x of list) m[f(x)] = (m[f(x)] ?? 0) + 1;
  return m;
}

/**
 * Field-level checks always run; the byte hash is reported but only fails
 * when given and the parsed values also differ from the profile (line-ending
 * normalisation can change the hash of an otherwise identical file).
 */
export function validateLumen(parsed: ParseResult, sha256?: string) {
  const problems: string[] = [];
  if (parsed.errors.length)
    problems.push(...parsed.errors.map((e) => `line ${e.line}: ${e.message}`));
  if (parsed.duplicates.length)
    problems.push(
      `duplicate keys: ${parsed.duplicates.map((d) => d.key).join(", ")}`,
    );
  if (parsed.entries.length !== LUMEN_PROFILE.rows)
    problems.push(
      `expected ${LUMEN_PROFILE.rows} rows, got ${parsed.entries.length}`,
    );
  const trades = countBy(parsed.entries, (e) => e.trade);
  const units = countBy(parsed.entries, (e) => e.unit);
  for (const [k, v] of Object.entries(LUMEN_PROFILE.trades))
    if (trades[k] !== v)
      problems.push(`trade ${k}: expected ${v}, got ${trades[k] ?? 0}`);
  for (const [k, v] of Object.entries(LUMEN_PROFILE.units))
    if (units[k] !== v)
      problems.push(`unit ${k}: expected ${v}, got ${units[k] ?? 0}`);
  return {
    ok: problems.length === 0,
    problems,
    hashMatches:
      sha256 === undefined ? null : sha256 === LUMEN_SET.sourceSha256,
    trades,
    units,
  };
}
