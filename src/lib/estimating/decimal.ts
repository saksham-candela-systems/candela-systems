/**
 * Decimal-safe money arithmetic for the pricing policy trace: values are
 * BigInt micro-units (1e-8), so 1000 × 0.2848 is exactly 284.8 and rounding
 * happens only where the policy declares it (final currency, half away from
 * zero). null = unknown and propagates; 0 is a real zero.
 */
const SCALE = 100_000_000n;
const DIGITS = 8;

export type Dec = bigint;

export function dec(v: number): Dec {
  if (!Number.isFinite(v)) throw new Error("Not a finite number.");
  const [i, f = ""] = Math.abs(v)
    .toFixed(DIGITS + 2)
    .split(".");
  const frac = f.slice(0, DIGITS);
  const extra = Number(f.slice(DIGITS, DIGITS + 1) || "0");
  let out = BigInt(i) * SCALE + BigInt(frac.padEnd(DIGITS, "0"));
  if (extra >= 5) out += 1n;
  return v < 0 ? -out : out;
}
export const toNum = (d: Dec): number => Number(d) / Number(SCALE);
export const add = (...xs: Dec[]): Dec => xs.reduce((a, b) => a + b, 0n);
export function mul(a: Dec, b: Dec): Dec {
  const p = a * b;
  const q = p / SCALE;
  const r = p % SCALE;
  const half = SCALE / 2n;
  if (r >= half) return q + 1n;
  if (r <= -half) return q - 1n;
  return q;
}
/** Round half away from zero to `places` decimals. */
export function round(a: Dec, places: number): Dec {
  const unit = 10n ** BigInt(DIGITS - places);
  const q = a / unit;
  const r = a % unit;
  const adj = (r < 0n ? -r : r) * 2n >= unit ? (a < 0n ? -1n : 1n) : 0n;
  return (q + adj) * unit;
}
export const max = (a: Dec, b: Dec): Dec => (a > b ? a : b);

/** Nullable helpers. */
export const nMul = (a: Dec | null, b: Dec | null) =>
  a === null || b === null ? null : mul(a, b);
export const nAdd = (...xs: (Dec | null)[]) =>
  xs.some((x) => x === null) ? null : add(...(xs as Dec[]));
export const nDec = (v: number | null | undefined) =>
  v === null || v === undefined ? null : dec(v);
export const nNum = (d: Dec | null) => (d === null ? null : toNum(d));
