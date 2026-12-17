/** Server-only: a project's recorded system scope (empty = not confirmed). */
import "@tanstack/react-start/server-only";
import type { SystemScopeRow } from "@/services/db/systemScopeService";

export async function loadSystemScope(
  projectId: number,
): Promise<SystemScopeRow[]> {
  const { getDb } = await import("@/lib/db");
  const S = await import("@/server/db/schema");
  const { eq } = await import("drizzle-orm");
  const db = await getDb();
  const rows = await db
    .select()
    .from(S.projectSystemScopes)
    .where(eq(S.projectSystemScopes.projectId, projectId));
  return rows.map((r) => ({
    system: r.system as SystemScopeRow["system"],
    included: r.included,
    reason: r.reason,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt.toISOString(),
  }));
}
