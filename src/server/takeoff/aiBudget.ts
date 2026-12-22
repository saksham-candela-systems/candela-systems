/**
 * Server-only: the run-level AI budget of a lighting takeoff — real provider
 * attempts across every page task, stage, split and retry, plus a wall-clock
 * deadline for the automatic pass. Attempts are RESERVED atomically before a
 * request starts and unused ones refunded, so parallel reads cannot overspend.
 * At either limit, the automatic pass ends with a partial draft; "Continue
 * reading" opens a new pass deliberately.
 */
import "@tanstack/react-start/server-only";

/** Attempts one request may reserve (first try + one corrective retry). */
export const MAX_RESERVE = 2;
/** Attempts added by one deliberate "Continue reading". */
export const CONTINUE_CALLS = Number(process.env.TAKEOFF_AI_CALL_LIMIT) || 30;

export type AiBudgetState = {
  used: number;
  limit: number;
  deadlineMs: number;
  startedAt: string | null;
  /** Remaining attempts in this pass (0 when the deadline passed). */
  calls: number;
  deadlineAt: number | null;
  exhausted: boolean;
  reason: string | null;
};

let mods: Promise<
  [
    typeof import("@/lib/db"),
    typeof import("@/server/db/schema"),
    typeof import("drizzle-orm"),
  ]
> | null = null;
async function deps() {
  // Resolved once: parallel reservations share one import.
  mods ??= Promise.all([
    import("@/lib/db"),
    import("@/server/db/schema"),
    import("drizzle-orm"),
  ]);
  const [{ getDb }, S, { eq }] = await mods;
  return { db: await getDb(), S, eq };
}

export const DEFAULT_LIMIT = 30;
export const DEFAULT_DEADLINE_MS = 5 * 60_000;

export function budgetState(
  raw: {
    aiCalls?: number | null;
    aiCallLimit?: number | null;
    aiDeadlineMs?: number | null;
    aiStartedAt?: Date | string | null;
  },
  now = Date.now(),
): AiBudgetState {
  const row = {
    aiCalls: Number(raw.aiCalls ?? 0),
    aiCallLimit: Number(raw.aiCallLimit ?? DEFAULT_LIMIT),
    aiDeadlineMs: Number(raw.aiDeadlineMs ?? DEFAULT_DEADLINE_MS),
    aiStartedAt: raw.aiStartedAt ? new Date(raw.aiStartedAt) : null,
  };
  const deadlineAt = row.aiStartedAt
    ? row.aiStartedAt.getTime() + row.aiDeadlineMs
    : null;
  const overTime = deadlineAt !== null && now >= deadlineAt;
  const calls = overTime ? 0 : Math.max(0, row.aiCallLimit - row.aiCalls);
  return {
    used: row.aiCalls,
    limit: row.aiCallLimit,
    deadlineMs: row.aiDeadlineMs,
    startedAt: row.aiStartedAt?.toISOString() ?? null,
    calls,
    deadlineAt,
    exhausted: calls <= 0,
    reason:
      calls > 0
        ? null
        : overTime
          ? `AI time limit reached (${Math.round(row.aiDeadlineMs / 60000)} min)`
          : `AI attempt limit reached (${row.aiCalls} of ${row.aiCallLimit})`,
  };
}

export async function aiBudgetLeft(takeoffId: number): Promise<AiBudgetState> {
  const { db, S, eq } = await deps();
  const [row] = await db
    .select({
      aiCalls: S.lightingTakeoffs.aiCalls,
      aiCallLimit: S.lightingTakeoffs.aiCallLimit,
      aiDeadlineMs: S.lightingTakeoffs.aiDeadlineMs,
      aiStartedAt: S.lightingTakeoffs.aiStartedAt,
    })
    .from(S.lightingTakeoffs)
    .where(eq(S.lightingTakeoffs.id, takeoffId));
  if (!row) throw new Error("That takeoff no longer exists.");
  return budgetState(row);
}

/**
 * Reserves up to `want` attempts; returns how many were granted (0 = the
 * budget or deadline is exhausted) and the pass deadline. Optimistic
 * compare-and-set on the used counter, so parallel reads cannot overspend.
 */
export async function reserveAiCalls(
  takeoffId: number,
  want: number,
): Promise<{ granted: number; deadlineAt: number }> {
  const { db, S, eq } = await deps();
  const { and } = await (mods as NonNullable<typeof mods>).then((m) => m[2]);
  const T = S.lightingTakeoffs;
  for (let attempt = 0; attempt < 20; attempt++) {
    const [row] = await db
      .select({
        aiCalls: T.aiCalls,
        aiCallLimit: T.aiCallLimit,
        aiDeadlineMs: T.aiDeadlineMs,
        aiStartedAt: T.aiStartedAt,
      })
      .from(T)
      .where(eq(T.id, takeoffId));
    if (!row) return { granted: 0, deadlineAt: 0 };
    const st = budgetState(row);
    if (st.exhausted) return { granted: 0, deadlineAt: 0 };
    const k = Math.min(Math.max(1, want), st.calls);
    const startedAt = row.aiStartedAt ? new Date(row.aiStartedAt) : new Date();
    const done = await db
      .update(T)
      .set({ aiCalls: st.used + k, aiStartedAt: startedAt })
      .where(and(eq(T.id, takeoffId), eq(T.aiCalls, row.aiCalls)))
      .returning({ id: T.id });
    if (done.length)
      return { granted: k, deadlineAt: startedAt.getTime() + st.deadlineMs };
  }
  return { granted: 0, deadlineAt: 0 };
}

async function adjust(takeoffId: number, f: (n: number) => number) {
  const { db, S, eq } = await deps();
  const { and } = await (mods as NonNullable<typeof mods>).then((m) => m[2]);
  const T = S.lightingTakeoffs;
  for (let attempt = 0; attempt < 20; attempt++) {
    const [row] = await db
      .select({ aiCalls: T.aiCalls })
      .from(T)
      .where(eq(T.id, takeoffId));
    if (!row) return;
    const done = await db
      .update(T)
      .set({ aiCalls: f(Number(row.aiCalls ?? 0)) })
      .where(and(eq(T.id, takeoffId), eq(T.aiCalls, row.aiCalls)))
      .returning({ id: T.id });
    if (done.length) return;
  }
}

/** Returns reserved attempts that were not used. */
export async function refundAiCalls(takeoffId: number, n: number) {
  if (n > 0) await adjust(takeoffId, (c) => Math.max(0, c - n));
}

/** Deliberate continuation: a new pass with fresh attempts and time. */
export async function continueAiBudget(takeoffId: number) {
  const { db, S, eq } = await deps();
  const T = S.lightingTakeoffs;
  const [row] = await db
    .select({ aiCalls: T.aiCalls })
    .from(T)
    .where(eq(T.id, takeoffId));
  if (!row) return;
  await db
    .update(T)
    .set({
      aiCallLimit: Number(row.aiCalls ?? 0) + CONTINUE_CALLS,
      aiStartedAt: null,
    })
    .where(eq(T.id, takeoffId));
}
