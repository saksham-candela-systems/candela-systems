/**
 * Project system scope: which systems the estimate covers. Every call
 * requires a signed-in workspace member and an existing project. Excluding
 * a system requires a reason; nothing is excluded by default.
 */
import { createServerFn } from "@tanstack/react-start";

export const SCOPE_SYSTEMS = [
  "electrical",
  "lighting",
  "fire_alarm",
  "communications",
  "security",
  "av",
  "theatrical",
  "rigging",
] as const;
export type ScopeSystem = (typeof SCOPE_SYSTEMS)[number];

export type SystemScopeRow = {
  system: ScopeSystem;
  included: boolean;
  reason: string | null;
  decidedBy: string | null;
  decidedAt: string;
};

async function deps() {
  const { getDb } = await import("@/server/dbHandle");
  const S = await import("@/server/db/schema");
  const o = await import("drizzle-orm");
  return { db: await getDb(), S, ...o };
}

export const getSystemScope = createServerFn({ method: "GET" })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }): Promise<SystemScopeRow[]> => {
    await (await import("@/server/viewer")).requireViewer("view system scope");
    const { loadSystemScope } = await import("@/server/systemScope");
    return loadSystemScope(projectId);
  });

export const setSystemScope = createServerFn({ method: "POST" })
  .inputValidator(
    (input: {
      projectId: number;
      system: ScopeSystem;
      included: boolean;
      reason?: string | null;
    }) => {
      if (!SCOPE_SYSTEMS.includes(input.system))
        throw new Error("Unknown system.");
      if (!input.included && !input.reason?.trim())
        throw new Error("Give a reason for excluding a system from scope.");
      return input;
    },
  )
  .handler(async ({ data }) => {
    const v = await (await import("@/server/viewer")).requireViewer(
      "change system scope",
    );
    const { db, S, eq } = await deps();
    const [p] = await db
      .select({ id: S.projects.id })
      .from(S.projects)
      .where(eq(S.projects.id, data.projectId));
    if (!p) throw new Error("That project does not exist.");
    const row = {
      projectId: data.projectId,
      system: data.system,
      included: data.included,
      reason: data.reason?.trim() || null,
      decidedBy: v.name ?? v.email ?? null,
      decidedAt: new Date(),
    };
    await db
      .insert(S.projectSystemScopes)
      .values(row)
      .onConflictDoUpdate({
        target: [S.projectSystemScopes.projectId, S.projectSystemScopes.system],
        set: {
          included: row.included,
          reason: row.reason,
          decidedBy: row.decidedBy,
          decidedAt: row.decidedAt,
        },
      });
    return { ok: true };
  });
