import { createServerFn } from "@tanstack/react-start";

/**
 * Single server call that returns everything the Projects dashboard needs:
 *
 *   • `stats`        — KPI card values + summary-line counts
 *   • `projects`     — all projects sorted newest-first, each enriched with
 *                      the live computed `net` and `deposit` from the pricing
 *                      engine (computeQuote) so the table can show $ totals
 *                      without a second round-trip
 *   • `recentFiles`  — up to 5 most-recent uploaded files with project name
 */
export const getDashboardStats = createServerFn({ method: "GET" }).handler(
  async () => {
    const { getDb } = await import("@/server/dbHandle");
    const { projects, quotes, lineItems, pricingSettings, approvals, files } =
      await import("@/server/db/schema");
    const { eq, desc } = await import("drizzle-orm");
    const { computeQuote, effectivePricingSettings } = await import(
      "@/lib/pricing"
    );
    /**
     * `estimatorKey` — the same key the Manager View groups by.
     * `isOpenStatus` — the same "still on somebody's desk?" rule the Manager
     * View's Open pipeline tile applies.
     *
     * Both imported rather than reimplemented. The drill-through promises
     * that clicking an estimator's bar lands on a list with the same count,
     * and two copies of a coalesce-over-three-free-text-columns rule would
     * break that promise the first time one of them was edited.
     *
     * The same argument, learned the hard way, applies to the second: this
     * card and that tile are the only two places in the app that put a price
     * on "the pipeline", and they answered with different numbers — the card
     * summed all 13 projects ($529,620) while the tile summed the 5 still
     * open ($154,775). Two pipelines is one too many.
     */
    const { estimatorKey, isOpenStatus } = await import("@/lib/managerReport");
    const db = await getDb();

    // ── Fetch everything in one parallel batch ────────────────────────────
    const [
      allProjects,
      allQuotes,
      allLineItems,
      settingsRows,
      pendingApprovalRows,
      auditFileRows,
      recentFileRows,
    ] = await Promise.all([
      db.select().from(projects).orderBy(desc(projects.createdAt)),
      db.select().from(quotes),
      db.select().from(lineItems),
      db.select().from(pricingSettings).limit(1),
      db
        .select({ id: approvals.id })
        .from(approvals)
        .where(eq(approvals.status, "pending")),
      db.select({ id: files.id }).from(files).where(eq(files.type, "audit")),
      // Recent files joined with project name for display
      db
        .select({
          id: files.id,
          filename: files.filename,
          type: files.type,
          size: files.size,
          uploadedAt: files.uploadedAt,
          projectId: files.projectId,
          projectName: projects.name,
        })
        .from(files)
        .leftJoin(projects, eq(files.projectId, projects.id))
        .orderBy(desc(files.uploadedAt))
        .limit(5),
    ]);

    const settings = settingsRows[0];

    // ── Build lookup maps ─────────────────────────────────────────────────
    const quoteByProjectId = new Map(allQuotes.map((q) => [q.projectId, q]));

    const lineItemsByQuoteId = new Map<number, typeof allLineItems>();
    for (const item of allLineItems) {
      const arr = lineItemsByQuoteId.get(item.quoteId);
      if (arr) arr.push(item);
      else lineItemsByQuoteId.set(item.quoteId, [item]);
    }

    // ── Enrich every project with computed pricing values ─────────────────
    //
    // Every project is enriched — the table shows them all. Only the OPEN
    // ones are added to the pipeline: a quote the customer already answered
    // is money that has been decided, not money still to win, and counting
    // it made the card read as the workspace's lifetime total under a label
    // that promised the opposite.
    let pipeline = 0;
    let pipelineCount = 0;
    const enrichedProjects = allProjects.map((project) => {
      const quote = quoteByProjectId.get(project.id);
      const items = quote ? (lineItemsByQuoteId.get(quote.id) ?? []) : [];
      const summary = settings
        ? computeQuote(
            items,
            effectivePricingSettings(settings, project),
            project.model,
          )
        : null;
      const net = summary?.net ?? 0;
      const deposit = summary?.deposit ?? 0;
      if (isOpenStatus(project.status)) {
        pipeline += net;
        pipelineCount += 1;
      }
      return {
        ...project,
        net,
        deposit,
        /**
         * The quote the project's Lumen conversation is keyed to. Lumen's
         * history is stored per quote, so the dashboard chat needs it to
         * open the same conversation the quote and Lumen pages show.
         */
        quoteId: quote?.id ?? null,
        quoteNumber: quote?.quoteNumber ?? null,
        /** For the Manager View's drill-through. See the import above. */
        estimatorKey: estimatorKey(
          {
            estimatorName: quote?.estimatorName,
            estimatorEmail: quote?.estimatorEmail,
          },
          { createdBy: project.createdBy },
        ),
        estimatorName: quote?.estimatorName ?? project.createdBy ?? null,
      };
    });

    // ── Status counts ─────────────────────────────────────────────────────
    const counts: Record<string, number> = {};
    for (const p of allProjects) {
      counts[p.status] = (counts[p.status] ?? 0) + 1;
    }

    const depositPct = settings ? Number(settings.depositPct) * 100 : 30;

    return {
      // Per-project enriched data (used by the table)
      projects: enrichedProjects,

      // KPI cards
      stats: {
        open: (counts.new ?? 0) + (counts.draft ?? 0),
        inProgress: counts.in_progress ?? 0,
        // Wire to the actual approvals table (pending records), not just flagged projects
        awaitingApproval: pendingApprovalRows.length,
        sent: counts.sent ?? 0,
        total: allProjects.length,
        pipeline,
        /** How many projects the pipeline figure is made of, so the card can say so. */
        pipelineCount,
        // Summary line
        pendingApprovals: pendingApprovalRows.length,
        auditFiles: auditFileRows.length,
        depositPct,
      },

      // Recent files card
      recentFiles: recentFileRows,
    };
  },
);
