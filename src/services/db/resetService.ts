import { createServerFn } from "@tanstack/react-start";

/**
 * Wipes all project/quote data and resets pricing settings to factory defaults.
 *
 * ## It is checked here, not only hidden in the UI
 *
 * This is the most destructive thing in the app — a `TRUNCATE` of eleven
 * tables — and it once had no access check at all: the only barrier was a
 * confirmation word typed into a dialog, which guards against misclicking
 * rather than against not being signed in. A server function is reachable
 * without the button, so `requireViewer` runs here too.
 *
 * ## What it deliberately does not touch
 *
 * Nothing to do with accounts: people and passwords live in the AiSquared
 * workspace, and this app holds no copy of them to destroy.
 *
 * Uses TRUNCATE … RESTART IDENTITY CASCADE so PostgreSQL identity sequences
 * (projects.id, quotes.id, etc.) are reset to 1. This ensures the next project
 * created after a reset gets Q-00001, not Q-00006 (or whatever the old counter was).
 */
export const resetWorkspace = createServerFn({ method: "POST" }).handler(
  async () => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("reset the workspace");

    const { getDb } = await import("@/server/dbHandle");
    const { sql } = await import("drizzle-orm");
    const db = await getDb();

    // TRUNCATE with RESTART IDENTITY resets all serial/identity sequences.
    // CASCADE handles all FK-dependent tables automatically.
    await db.execute(sql`
    TRUNCATE TABLE
      projects,
      quotes,
      line_items,
      approvals,
      quote_snapshots,
      lumen_messages,
      files,
      pricing_settings,
      prompt_configs,
      quote_pending_changes,
      quote_audit_log
    RESTART IDENTITY CASCADE
  `);
  },
);
