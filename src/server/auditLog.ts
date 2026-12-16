/**
 * src/server/auditLog.ts
 *
 * Writing to `quote_audit_log`, for the paths that are not a costing-sheet
 * write.
 *
 * ---------------------------------------------------------------------------
 * Why this is `src/server/` and not a service
 * ---------------------------------------------------------------------------
 *
 * These are plain exported functions called from inside other server
 * functions, not `createServerFn`s. A server function has its handler
 * stripped from the client bundle; a plain exported function does NOT, so its
 * `@/lib/db` import follows it into the browser and the build fails outright
 * — even though the import is dynamic, because a lazy chunk is still a client
 * chunk. Same rule as `@/server/aiSuggestionLog` and `@/server/documentReader`.
 * **The build catches this; `tsc` does not.**
 *
 * ---------------------------------------------------------------------------
 * Rules
 * ---------------------------------------------------------------------------
 *
 *  - **Never throws.** A history that cannot be written must not undo the
 *    change it was describing, and must not fail a project somebody just
 *    created. Every failure is logged to the server console and swallowed.
 *  - **`userName` is resolved here, from the session** — never accepted from
 *    a request body. An audit trail a caller can sign with a colleague's name
 *    is not an audit trail.
 *  - **One change-set per action.** Fifteen entries from one save are one
 *    group, because it was one decision.
 */

import type { AuditDraft } from "@/lib/auditEntries";

export type AuditSource = "lumen" | "manual" | "form" | "system";

export type WriteAuditInput = {
  quoteId: number;
  source: AuditSource;
  entries: AuditDraft[];
  /** Groups these with entries written elsewhere in the same action. */
  changeSetId?: string;
  /** The chat instruction behind the change, for a Lumen group's heading. */
  instruction?: string | null;
  /**
   * Who to credit.
   *
   * Omitted, the session is asked. `null` means deliberately nobody — the
   * app acting on its own, which must not borrow the name of whoever
   * happened to have the page open.
   */
  userName?: string | null;
};

/**
 * Appends a change-set. Returns the id it used, so a caller writing in two
 * places can group both halves.
 */
export async function writeAuditChangeSet(
  input: WriteAuditInput,
): Promise<string | null> {
  const changeSetId = input.changeSetId ?? crypto.randomUUID();
  if (input.entries.length === 0) return changeSetId;

  try {
    const userName =
      input.userName !== undefined ? input.userName : await resolveUserName();

    const { getDb } = await import("@/lib/db");
    const { quoteAuditLog } = await import("@/server/db/schema");
    const db = await getDb();

    await db.insert(quoteAuditLog).values(
      input.entries.map((entry) => ({
        quoteId: input.quoteId,
        changeSetId,
        source: input.source,
        instruction: input.instruction ?? null,
        userName,
        opType: entry.opType,
        targetId: null,
        field: entry.field,
        oldValue: entry.oldValue,
        newValue: entry.newValue,
        description: entry.description,
      })),
    );
    return changeSetId;
  } catch (err) {
    console.error("[auditLog] could not write change-set", err);
    return null;
  }
}

/**
 * The acting user, from the session.
 *
 * Resolves to `null` rather than throwing when the platform cannot name the
 * caller: an unattributed entry is a far better outcome than no entry, and
 * the caller has already been authorised by whoever let them this far.
 */
async function resolveUserName(): Promise<string | null> {
  try {
    const { getViewerIdentity } = await import("@/server/viewer");
    const viewer = await getViewerIdentity();
    return viewer?.name ?? null;
  } catch {
    return null;
  }
}
