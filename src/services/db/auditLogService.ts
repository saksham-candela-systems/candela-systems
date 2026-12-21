/**
 * src/services/db/auditLogService.ts
 *
 * Read access to the quote_audit_log table.
 */

import { createServerFn } from "@tanstack/react-start";

export type AuditEntry = {
  id: number;
  quoteId: number;
  changeSetId: string;
  source: "lumen" | "manual" | "form" | "system";
  instruction: string | null;
  userName: string | null;
  opType: string;
  targetId: number | null;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  description: string;
  createdAt: string;
};

/**
 * The query key, as a PREFIX.
 *
 * Every writer invalidates `["audit-log"]` rather than `["audit-log", id]`:
 * react-query matches on prefix, so one call covers whichever quote's panel
 * happens to be open and a caller cannot invalidate the wrong id or forget
 * which one it is holding. This is what makes the panel update itself the
 * moment a save lands, with nothing to press.
 */
export const AUDIT_LOG_KEY = ["audit-log"] as const;

export const auditLogKey = (quoteId: number) =>
  [...AUDIT_LOG_KEY, quoteId] as const;

export const getAuditLog = createServerFn({ method: "GET" })
  .inputValidator((quoteId: number) => quoteId)
  .handler(async ({ data: quoteId }): Promise<AuditEntry[]> => {
    const { getDb } = await import("@/server/dbHandle");
    const { quoteAuditLog } = await import("@/server/db/schema");
    const { asc, desc, eq } = await import("drizzle-orm");
    const db = await getDb();
    const rows = await db
      .select()
      .from(quoteAuditLog)
      .where(eq(quoteAuditLog.quoteId, quoteId))
      /**
       * Newest change-set first, but insertion order WITHIN one.
       *
       * Every row of a change-set is written by a single INSERT and so
       * shares a timestamp to the microsecond. Ordering by time alone left
       * their order up to the database, which put the headline somewhere in
       * the middle and made one save read as a shuffled list. The id is the
       * only thing that records what was written first.
       */
      .orderBy(desc(quoteAuditLog.createdAt), asc(quoteAuditLog.id));
    return rows.map((r) => ({
      id: r.id,
      quoteId: r.quoteId,
      changeSetId: r.changeSetId,
      source: r.source as "lumen" | "manual" | "form" | "system",
      instruction: r.instruction,
      userName: r.userName,
      opType: r.opType,
      targetId: r.targetId,
      field: r.field,
      oldValue: r.oldValue,
      newValue: r.newValue,
      description: r.description,
      createdAt: r.createdAt.toISOString(),
    }));
  });
