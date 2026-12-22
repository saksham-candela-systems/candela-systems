/**
 * One validated provider-concurrency setting for every reader path in this
 * process (package reader work queue AND the provider semaphore in ai.ts).
 *
 * `TAKEOFF_AI_CONCURRENCY` accepts an integer 1–10; anything else falls back
 * to the conservative default of 4 (with a warning). This is a PROCESS-LOCAL
 * bound: with several server replicas each replica may run this many
 * requests at once — it is not an account-wide provider limit. Raising it
 * does not reduce total model work; check the provider account's request /
 * token limits before using 6, 8 or 10 in production.
 */
export const DEFAULT_AI_CONCURRENCY = 4;
export const MAX_AI_CONCURRENCY = 10;

export function parseAiConcurrency(raw: string | undefined | null): {
  value: number;
  warning: string | null;
} {
  if (raw === undefined || raw === null || raw.trim() === "")
    return { value: DEFAULT_AI_CONCURRENCY, warning: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_AI_CONCURRENCY)
    return {
      value: DEFAULT_AI_CONCURRENCY,
      warning: `TAKEOFF_AI_CONCURRENCY="${raw}" is not an integer 1–${MAX_AI_CONCURRENCY}; using ${DEFAULT_AI_CONCURRENCY}.`,
    };
  return { value: n, warning: null };
}

let cached: number | null = null;
let override: number | null = null;

export function aiConcurrency(): number {
  if (override !== null) return override;
  if (cached === null) {
    const { value, warning } = parseAiConcurrency(
      typeof process !== "undefined"
        ? process.env.TAKEOFF_AI_CONCURRENCY
        : undefined,
    );
    if (warning) console.warn(`[takeoff-ai] ${warning}`);
    cached = value;
  }
  return cached;
}

/** Test hook (null = back to the environment setting). */
export function __setAiConcurrencyForTests(n: number | null) {
  override = n === null ? null : parseAiConcurrency(String(n)).value;
  cached = null;
}
