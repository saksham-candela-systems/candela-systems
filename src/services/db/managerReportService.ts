/**
 * src/services/db/managerReportService.ts
 *
 * One server call behind the whole Manager View.
 *
 * ## One function, not six
 *
 * Six endpoints would mean six round trips, six loading states and six
 * chances for the tiles and the table beneath them to be looking at different
 * moments — which on a page whose entire job is "these numbers agree" is not
 * a performance question, it is a correctness one. `getManagerReport` returns
 * one typed payload and the page renders it.
 *
 * ## Money comes from the stored totals
 *
 * `quotes.grandTotal` / `materialTotal` / `laborTotal` / `equipmentTotal` are
 * refreshed by `recomputeTotals` on every sheet write, so they are current.
 * They are also the only way to add up a hundred quotes without re-pricing a
 * hundred quotes: `getDashboardStats` calls `computeQuote` per project, which
 * is fine for a list of twenty and is not a pattern to copy into a report
 * that aggregates a date range.
 *
 * The ONE place this file prices anything is the quality pass, which is
 * asking per-line questions (is this line's wattage missing, is this quote
 * under its markup target) that no stored total can answer. It uses
 * `computeQuote(items, effectivePricingSettings(settings, project), model)`
 * like every other caller — never a third pricing path.
 *
 * ## Why aggregation is split between SQL and one pure fold
 *
 * Counts, sums, histograms and per-quote maxima are `count()`, `sum()` and
 * `groupBy` in SQL, as they should be. The estimator table is not: its key is
 * a coalesce over three free-text columns with a literal fallback, and
 * writing that rule twice — once as `estimatorKey()` and once as a SQL
 * expression — is how the table and the tile above it would start disagreeing
 * about who owns what. So one compact row per project (ten scalar columns, no
 * line items, no pricing) is folded by `buildEstimatorRows`, which is pure
 * and unit-tested. That is a pass over tens of rows, not a re-price.
 */

import { createServerFn } from "@tanstack/react-start";
import type {
  ManagerReport,
  ManagerProjectRow,
  ProjectStatus,
  QualityFinding,
} from "@/lib/managerReport";

/**
 * What `getManagerReport` says when the workspace has the Manager View
 * switched off.
 *
 * A plain sentence, because that is what the page prints. Exported so a
 * caller can recognise the refusal without matching on prose.
 */
export const MANAGER_VIEW_OFF_MESSAGE =
  "The Manager View is switched off for this workspace. Turn it back on under Manager View in Settings.";

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export type ManagerReportInput = {
  /** Inclusive ISO date, `YYYY-MM-DD`. */
  from: string;
  /** Inclusive ISO date, `YYYY-MM-DD`. */
  to: string;
  /** An `estimatorKey`, or omitted for everyone. */
  estimator?: string;
  /** A project status, or omitted for all of them. */
  status?: ProjectStatus;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 90 days back, which is the page's default range. */
function defaultFrom(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 90);
  return d.toISOString().slice(0, 10);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The range, made safe.
 *
 * A junk or reversed range is repaired rather than refused: this is a read,
 * the filters live in the URL where they can be shared and mistyped, and a
 * report that throws on a bad query string is worse than one that shows the
 * default ninety days.
 */
function normaliseInput(input: ManagerReportInput | undefined): {
  from: string;
  to: string;
  estimator: string | null;
  status: ProjectStatus | null;
} {
  const rawFrom =
    input?.from && ISO_DATE.test(input.from) ? input.from : defaultFrom();
  const rawTo = input?.to && ISO_DATE.test(input.to) ? input.to : today();
  const [from, to] = rawFrom <= rawTo ? [rawFrom, rawTo] : [rawTo, rawFrom];
  const estimator = input?.estimator?.trim().toLowerCase() || null;
  const status = input?.status ?? null;
  return { from, to, estimator, status };
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export const getManagerReport = createServerFn({ method: "GET" })
  .inputValidator((input: ManagerReportInput) => input)
  .handler(async ({ data }): Promise<ManagerReport> => {
    const { requireViewer } = await import("@/server/viewer");
    await requireViewer("see the manager view");

    const { getDb } = await import("@/server/dbHandle");
    const {
      projects,
      quotes,
      lineItems,
      approvals,
      projectDrafts,
      quoteAuditLog,
      pricingSettings,
    } = await import("@/server/db/schema");
    const { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } =
      await import("drizzle-orm");
    const {
      belowMarkupTarget,
      buildActivityWeeks,
      buildEstimatorRows,
      buildLossReasons,
      canSeeManagerView,
      classifyExpiry,
      countsWattageGap,
      daysBetween,
      estimatorKey,
      isStaleUndecided,
      median,
      money,
      monthKey,
      monthLabel,
      QUALITY_FINDINGS,
      roundMoney,
      rollUpByStatus,
      showsTrends,
      winRate,
    } = await import("@/lib/managerReport");
    const { computeQuote, effectivePricingSettings } = await import(
      "@/lib/pricing"
    );
    const { findDuplicateMaterial } = await import("@/lib/duplicateMaterial");
    const { isCreditWordCharge } = await import("@/lib/sheetInsights");

    const db = await getDb();

    // ── The gate ─────────────────────────────────────────────────────────
    //
    // This is the boundary. The sidebar hides a link and the route guard
    // redirects, but both run in the browser and neither stops a direct call
    // to this function — so the workspace switch is read FIRST, before a
    // single aggregate, and the report is refused rather than computed and
    // then withheld. The settings row is needed by the quality pass further
    // down anyway, so the gate costs no extra query.
    //
    // `canSeeManagerView` is the same function the sidebar and the route
    // ask, so the three can never disagree about what "off" means, and a
    // role check added there is inherited here for free.
    const settingsRow = (await db.select().from(pricingSettings).limit(1))[0];
    if (!canSeeManagerView(settingsRow)) {
      throw new Error(MANAGER_VIEW_OFF_MESSAGE);
    }

    const { from, to, estimator, status } = normaliseInput(data);
    const generatedAt = new Date().toISOString();
    /**
     * Every "as of" figure on the page reads from ONE instant. Calling
     * `new Date()` per section would let an ageing figure and the timestamp
     * that explains it disagree by milliseconds — harmless until a run
     * straddles midnight and a tile says "1 day" beside "as of today".
     */
    const asOf = new Date(generatedAt);

    /**
     * The range as timestamps. `to` is inclusive of its whole last day —
     * a manager who types today's date means "up to now", not "up to
     * midnight this morning", and the latter silently hides everything done
     * today.
     */
    const fromTs = new Date(`${from}T00:00:00.000Z`);
    const toTs = new Date(`${to}T23:59:59.999Z`);

    /**
     * What "in range" means, stated once: the project was CREATED in the
     * window. Every section says what it counts, and this is the sentence
     * behind all of them — a project is in the report because the work
     * started in the period being reviewed.
     */
    const inRange = and(
      gte(projects.createdAt, fromTs),
      lte(projects.createdAt, toTs),
    );

    // ── One compact row per project ──────────────────────────────────────
    //
    // Left join to quotes: a project without one is rare but real (a
    // half-finished delete leaves them behind — see the Settings → Advanced
    // repairs card) and dropping it here would make the report quietly
    // disagree with the projects list.
    //
    // `lastActivity` is a correlated max rather than a join to the audit log,
    // so a quote with four hundred audit rows contributes one value and not
    // four hundred rows to de-duplicate in JS.
    const projectRows = await db
      .select({
        projectId: projects.id,
        referenceCode: projects.referenceCode,
        name: projects.name,
        status: projects.status,
        model: projects.model,
        createdBy: projects.createdBy,
        marginTargetPct: projects.marginTargetPct,
        sheetReconciledAt: projects.sheetReconciledAt,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
        quoteId: quotes.id,
        quoteNumber: quotes.quoteNumber,
        quoteStatus: quotes.status,
        estimatorName: quotes.estimatorName,
        estimatorEmail: quotes.estimatorEmail,
        grandTotal: quotes.grandTotal,
        materialTotal: quotes.materialTotal,
        laborTotal: quotes.laborTotal,
        equipmentTotal: quotes.equipmentTotal,
        validUntil: quotes.validUntil,
        sentAt: quotes.sentAt,
        outcome: quotes.outcome,
        outcomeReason: quotes.outcomeReason,
        decidedAt: quotes.decidedAt,
        energyRatePerKwh: projects.energyRatePerKwh,
        annualOperatingHours: projects.annualOperatingHours,
        incentivePerWatt: projects.incentivePerWatt,
        salesTaxPct: projects.salesTaxPct,
        taxMode: projects.taxMode,
        lastActivityAt: sql<string | null>`(
          select max(${quoteAuditLog.createdAt})
          from ${quoteAuditLog}
          where ${quoteAuditLog.quoteId} = ${quotes.id}
        )`,
      })
      .from(projects)
      .leftJoin(quotes, eq(quotes.projectId, projects.id))
      .where(inRange)
      .orderBy(desc(projects.createdAt));

    // Filters are applied AFTER the estimator key is derived, because the key
    // is not a column — see the header. Status is a column and could be
    // filtered in SQL, but it is applied here too so that both filters narrow
    // exactly the same row set and every section below sees one population.
    const withKeys = projectRows.map((r) => ({
      row: r,
      key: estimatorKey(
        { estimatorName: r.estimatorName, estimatorEmail: r.estimatorEmail },
        { createdBy: r.createdBy },
      ),
    }));
    const selected = withKeys.filter(
      ({ row, key }) =>
        (estimator == null || key === estimator) &&
        (status == null || row.status === status),
    );

    const managerRows: ManagerProjectRow[] = selected.map(({ row, key }) => ({
      projectId: row.projectId,
      quoteId: row.quoteId,
      referenceCode: row.referenceCode,
      name: row.name,
      status: row.status as ProjectStatus,
      grandTotal: roundMoney(money(row.grandTotal)),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      sentAt: row.sentAt ? row.sentAt.toISOString() : null,
      validUntil: row.validUntil ?? null,
      outcome: row.outcome ?? null,
      outcomeReason: row.outcomeReason ?? null,
      decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
      estimatorKey: key,
      // The best-cased name is resolved across the whole set by
      // `buildEstimatorRows`; this is just one sighting.
      estimatorDisplayName: row.estimatorName ?? row.createdBy ?? null,
      lastActivityAt: row.lastActivityAt
        ? new Date(row.lastActivityAt).toISOString()
        : null,
    }));

    const selectedProjectIds = managerRows.map((r) => r.projectId);
    const selectedQuoteIds = selected
      .map(({ row }) => row.quoteId)
      .filter((id): id is number => id != null);

    // ── Tiles 1, 2 and 4, plus the pipeline chart ────────────────────────
    //
    // All four read the same `managerRows`, which is what makes the page's
    // own claim true: every estimator's open value sums to the open pipeline
    // tile, and the status bars sum to the total. Derived from two separate
    // queries they would agree almost always, and the exception would be
    // invisible.
    const pipeline = rollUpByStatus(managerRows);

    const openRows = managerRows.filter((r) => r.status !== "sent");
    const openPipeline = {
      count: openRows.length,
      value: roundMoney(openRows.reduce((s, r) => s + r.grandTotal, 0)),
    };

    // "Sent in range" uses `quotes.sentAt` as the date, which is a DIFFERENT
    // window from the rest of the page (those are by project creation). A
    // quote created in January and sent in March belongs in March's sent
    // figure — that is what the tile means — so it is counted here off the
    // full project set rather than the created-in-range one.
    const sentRows = await db
      .select({
        quoteId: quotes.id,
        projectId: projects.id,
        grandTotal: quotes.grandTotal,
        sentAt: quotes.sentAt,
        createdAt: projects.createdAt,
        estimatorName: quotes.estimatorName,
        estimatorEmail: quotes.estimatorEmail,
        createdBy: projects.createdBy,
        status: projects.status,
      })
      .from(quotes)
      .innerJoin(projects, eq(quotes.projectId, projects.id))
      .where(
        and(
          isNotNull(quotes.sentAt),
          gte(quotes.sentAt, fromTs),
          lte(quotes.sentAt, toTs),
        ),
      );

    const sentSelected = sentRows.filter((r) => {
      const key = estimatorKey(
        { estimatorName: r.estimatorName, estimatorEmail: r.estimatorEmail },
        { createdBy: r.createdBy },
      );
      return (
        (estimator == null || key === estimator) &&
        (status == null || r.status === status)
      );
    });

    const sentInRange = {
      count: sentSelected.length,
      value: roundMoney(
        sentSelected.reduce((s, r) => s + money(r.grandTotal), 0),
      ),
    };

    // Expiring / expired. Deliberately NOT limited to the date range: a quote
    // that expires next Tuesday is this week's problem whichever month its
    // project was created in, and a manager filtering to "last 90 days" is
    // not asking to be kept in the dark about older quotes going stale.
    const expiryRows = await db
      .select({
        quoteId: quotes.id,
        projectId: projects.id,
        grandTotal: quotes.grandTotal,
        validUntil: quotes.validUntil,
        quoteStatus: quotes.status,
        projectStatus: projects.status,
        estimatorName: quotes.estimatorName,
        estimatorEmail: quotes.estimatorEmail,
        createdBy: projects.createdBy,
      })
      .from(quotes)
      .innerJoin(projects, eq(quotes.projectId, projects.id))
      .where(isNotNull(quotes.validUntil));

    let expiringCount = 0;
    let expiringValue = 0;
    let expiredCount = 0;
    let expiredValue = 0;
    for (const r of expiryRows) {
      const key = estimatorKey(
        { estimatorName: r.estimatorName, estimatorEmail: r.estimatorEmail },
        { createdBy: r.createdBy },
      );
      if (estimator != null && key !== estimator) continue;
      if (status != null && r.projectStatus !== status) continue;
      // Either status saying "sent" takes it out: the quote row is the
      // authority, the project row is what the list shows, and a quote that
      // has left the building by either measure is not the desk's problem.
      const state = classifyExpiry(
        r.validUntil,
        asOf,
        r.quoteStatus === "sent" || r.projectStatus === "sent"
          ? "sent"
          : "open",
      );
      if (state === "expiring") {
        expiringCount += 1;
        expiringValue += money(r.grandTotal);
      } else if (state === "expired") {
        expiredCount += 1;
        expiredValue += money(r.grandTotal);
      }
    }

    // ── Outcomes ─────────────────────────────────────────────────────────
    //
    // Dated by `decidedAt`, which is a DIFFERENT window from the rest of the
    // page (those are by project creation, and "sent" is by `sentAt`). A
    // quote created in January, sent in March and won in May belongs in
    // May's win rate — that is what a rate over a period means. Each tile
    // says which date it uses, because three windows on one page is exactly
    // the sort of thing that gets misread.
    const decidedRows = await db
      .select({
        quoteId: quotes.id,
        projectId: projects.id,
        grandTotal: quotes.grandTotal,
        outcome: quotes.outcome,
        outcomeReason: quotes.outcomeReason,
        sentAt: quotes.sentAt,
        decidedAt: quotes.decidedAt,
        estimatorName: quotes.estimatorName,
        estimatorEmail: quotes.estimatorEmail,
        createdBy: projects.createdBy,
        status: projects.status,
      })
      .from(quotes)
      .innerJoin(projects, eq(quotes.projectId, projects.id))
      .where(
        and(
          isNotNull(quotes.decidedAt),
          isNotNull(quotes.outcome),
          gte(quotes.decidedAt, fromTs),
          lte(quotes.decidedAt, toTs),
        ),
      );

    const matchesFilters = (r: {
      estimatorName: string | null;
      estimatorEmail: string | null;
      createdBy: string | null;
      status: string;
    }) => {
      const key = estimatorKey(
        { estimatorName: r.estimatorName, estimatorEmail: r.estimatorEmail },
        { createdBy: r.createdBy },
      );
      return (
        (estimator == null || key === estimator) &&
        (status == null || r.status === status)
      );
    };

    const decided = decidedRows.filter(matchesFilters);
    const wonRows = decided.filter((r) => r.outcome === "won");
    const lostRows = decided.filter((r) => r.outcome === "lost");
    const noDecisionRows = decided.filter((r) => r.outcome === "no_decision");

    // How long the customer sat on the price. Negative spans are dropped
    // rather than clamped: a decision dated before the send is a data entry
    // error, and averaging it in would drag the median towards a fiction.
    const decisionDays = decided
      .map((r) => daysBetween(r.sentAt, r.decidedAt))
      .filter((d): d is number => d != null && d >= 0);

    // ── Sent, and nobody has said what happened ──────────────────────────
    //
    // Deliberately NOT limited to the date range, for the same reason the
    // expiry tile is not: a quote sent in January that nobody has closed out
    // is still open business in September, and a manager filtering to the
    // last 90 days is not asking to stop being told about it.
    const undecidedRows = await db
      .select({
        projectId: projects.id,
        grandTotal: quotes.grandTotal,
        sentAt: quotes.sentAt,
        estimatorName: quotes.estimatorName,
        estimatorEmail: quotes.estimatorEmail,
        createdBy: projects.createdBy,
        status: projects.status,
      })
      .from(quotes)
      .innerJoin(projects, eq(quotes.projectId, projects.id))
      .where(and(isNotNull(quotes.sentAt), isNull(quotes.outcome)));

    const awaiting = undecidedRows.filter(matchesFilters);
    const stale = awaiting.filter((r) =>
      isStaleUndecided(r.sentAt, null, asOf),
    );

    // ── Approvals ────────────────────────────────────────────────────────
    const [pendingApprovals, resolvedApprovals] = await Promise.all([
      db
        .select({ id: approvals.id, createdAt: approvals.createdAt })
        .from(approvals)
        .where(eq(approvals.status, "pending")),
      db
        .select({
          createdAt: approvals.createdAt,
          resolvedAt: approvals.resolvedAt,
        })
        .from(approvals)
        .where(
          and(
            isNotNull(approvals.resolvedAt),
            gte(approvals.resolvedAt, fromTs),
            lte(approvals.resolvedAt, toTs),
          ),
        ),
    ]);

    const oldestPendingDays = pendingApprovals.length
      ? Math.max(
          ...pendingApprovals.map((a) => daysBetween(a.createdAt, asOf) ?? 0),
        )
      : null;

    const turnaroundDays = resolvedApprovals
      .map((a) => daysBetween(a.createdAt, a.resolvedAt))
      .filter((d): d is number => d != null);

    // ── Drafts never converted ───────────────────────────────────────────
    //
    // `project_drafts`, not `projects` with status "draft" — they are a
    // different thing entirely (an unfinished intake form, stored as JSON
    // because a project's customer/address/city are NOT NULL). Nothing in
    // the app surfaces the age of these today, which is the point: this is
    // work that was started and abandoned.
    const draftRows = await db
      .select({ id: projectDrafts.id, updatedAt: projectDrafts.updatedAt })
      .from(projectDrafts);
    const draftAges = draftRows
      .map((d) => daysBetween(d.updatedAt, asOf))
      .filter((d): d is number => d != null);

    // ── Flow: median days from created to sent, by month ─────────────────
    const byMonth = new Map<string, number[]>();
    for (const r of sentSelected) {
      const days = daysBetween(r.createdAt, r.sentAt);
      if (days == null || days < 0) continue;
      const key = monthKey(r.sentAt as Date);
      byMonth.set(key, [...(byMonth.get(key) ?? []), days]);
    }
    const daysToSentByMonth = [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, days]) => ({
        month,
        label: monthLabel(month),
        medianDays: median(days) ?? 0,
        sample: days.length,
      }));

    // ── Activity: change-sets per week, by source ────────────────────────
    //
    // Counted as DISTINCT change sets, not audit rows. One approval that
    // rewrote forty line items writes forty rows and is one thing somebody
    // did; counting rows would make a single bulk edit look like a week of
    // work. Grouped in SQL — this is the largest table in the workspace.
    const activityRows = await db
      .select({
        weekStart: sql<string>`to_char(date_trunc('week', ${quoteAuditLog.createdAt}), 'YYYY-MM-DD')`,
        source: quoteAuditLog.source,
        changeSets: sql<number>`count(distinct ${quoteAuditLog.changeSetId})::int`,
      })
      .from(quoteAuditLog)
      .where(
        and(
          gte(quoteAuditLog.createdAt, fromTs),
          lte(quoteAuditLog.createdAt, toTs),
          // Only the quotes this report is about, so filtering to one
          // estimator narrows the activity chart too rather than leaving it
          // showing the whole workspace beside their filtered table.
          selectedQuoteIds.length > 0
            ? inArray(quoteAuditLog.quoteId, selectedQuoteIds)
            : sql`false`,
        ),
      )
      .groupBy(
        sql`date_trunc('week', ${quoteAuditLog.createdAt})`,
        quoteAuditLog.source,
      );

    const activity = buildActivityWeeks(
      activityRows.map((r) => ({
        weekStart: r.weekStart,
        source: r.source,
        changeSets: Number(r.changeSets),
      })),
      fromTs,
      toTs,
    );

    // ── Quality and risk ─────────────────────────────────────────────────
    //
    // The one section that reads line items, because every question in it is
    // about a LINE: is this line's wattage missing, is this quote's realised
    // markup under its target, is this charge the grid's material billed
    // again. One query for all of them, then the existing pure helpers.
    // `settingsRow` was already read by the gate at the top.

    const items = selectedQuoteIds.length
      ? await db
          .select()
          .from(lineItems)
          .where(inArray(lineItems.quoteId, selectedQuoteIds))
      : [];

    const itemsByQuote = new Map<number, typeof items>();
    for (const item of items) {
      const list = itemsByQuote.get(item.quoteId);
      if (list) list.push(item);
      else itemsByQuote.set(item.quoteId, [item]);
    }

    type Bucket = { projectIds: number[]; value: number };
    const bucket = (): Bucket => ({ projectIds: [], value: 0 });
    const missingWattage = bucket();
    const belowTarget = bucket();
    const duplicateMaterial = bucket();
    const creditAsCharge = bucket();
    const sheetAdjustment = bucket();
    const reconciled = bucket();
    const hit = (b: Bucket, projectId: number, value: number) => {
      b.projectIds.push(projectId);
      b.value += value;
    };

    for (const { row, key: _key } of selected) {
      if (row.quoteId == null) continue;
      const quoteItems = itemsByQuote.get(row.quoteId) ?? [];
      const value = money(row.grandTotal);

      // A project whose sheet was rebuilt from its quote. A column, not a
      // calculation — but it belongs in this list because it is the one
      // finding here that says "somebody's costing sheet was overwritten",
      // and nothing else in the app reports it across the workspace.
      if (row.sheetReconciledAt) hit(reconciled, row.projectId, value);

      if (quoteItems.length === 0) continue;

      // A sheet formula that priced a line away from the standard
      // calculation. Checked on the stored column rather than on the
      // computed adjustment, so it reports the lines that CARRY an override
      // rather than the ones whose override happens to net to zero.
      if (
        quoteItems.some(
          (i) => i.unitPriceOverride != null && i.unitPriceOverride !== "",
        )
      ) {
        hit(sheetAdjustment, row.projectId, value);
      }

      if (settingsRow) {
        const summary = computeQuote(
          quoteItems as never,
          effectivePricingSettings(settingsRow, {
            energyRatePerKwh: row.energyRatePerKwh,
            annualOperatingHours: row.annualOperatingHours,
            incentivePerWatt: row.incentivePerWatt,
            salesTaxPct: row.salesTaxPct,
            taxMode: row.taxMode,
          }),
          row.model,
        );
        if (countsWattageGap(summary)) {
          hit(missingWattage, row.projectId, value);
        }
        if (belowMarkupTarget(summary.markupPct, row.marginTargetPct)) {
          hit(belowTarget, row.projectId, value);
        }
      }

      // Job-wide charges: the equipment lines ARE the projection of the
      // sheet's budgets and additional items, labelled exactly as the quote
      // prints them, so the same two rules that run on the form's sheet run
      // here on stored data without a second definition of "a charge".
      const charges = quoteItems
        .filter((i) => i.kind === "equipment")
        .map((i) => ({
          id: String(i.id),
          label: i.description,
          amount: money(i.unitPrice) * Number(i.qty ?? 1),
        }));

      if (charges.some((c) => isCreditWordCharge(c.label, c.amount))) {
        hit(creditAsCharge, row.projectId, value);
      }

      // Zero on a labor-only job, exactly as `sheetInsights` does it: the
      // grid charges no material there, so a materials line is the only
      // place it is billed and is not a duplicate at all.
      const materialTotal =
        row.model === "labor"
          ? 0
          : quoteItems
              .filter((i) => i.kind === "fixture")
              .reduce(
                (s, i) => s + money(i.materialCostPer) * Number(i.qty ?? 0),
                0,
              );
      /**
       * FIXTURE rows only, exactly as `sheetInsights` and `quoteAnalyzer`
       * call it.
       *
       * This used to pass every line, equipment included — and the charges
       * being tested against that list ARE the equipment lines, so each
       * budget's label matched itself by containment and every project with
       * a budget and any material on the grid was reported as billing its
       * material twice. A finding that fires on almost everything is a
       * finding nobody reads.
       */
      const findings = findDuplicateMaterial(
        charges,
        materialTotal,
        quoteItems
          .filter((i) => i.kind === "fixture")
          .flatMap((i) => [i.description, i.ledRetrofit]),
      );
      if (findings.length > 0) hit(duplicateMaterial, row.projectId, value);
    }

    // Labels, wording, tone and ORDER all come from `QUALITY_FINDINGS`; this
    // only supplies the numbers. Adding a check means adding it there and
    // here, and forgetting either is a type error rather than a silent gap.
    const buckets: Record<QualityFinding["id"], Bucket> = {
      "missing-wattage": missingWattage,
      "below-markup": belowTarget,
      "duplicate-material": duplicateMaterial,
      "credit-as-charge": creditAsCharge,
      "sheet-adjustment": sheetAdjustment,
      reconciled,
    };

    const quality: QualityFinding[] = QUALITY_FINDINGS.map((declared) => {
      const b = buckets[declared.id];
      return {
        ...declared,
        count: b.projectIds.length,
        value: roundMoney(b.value),
        projectIds: b.projectIds,
      };
    });

    return {
      generatedAt,
      range: { from, to },
      filters: { estimator, status },
      projectsInRange: managerRows.length,
      showTrends: showsTrends(managerRows.length),
      tiles: {
        openPipeline,
        sentInRange,
        wonValue: {
          count: wonRows.length,
          value: roundMoney(
            wonRows.reduce((s, r) => s + money(r.grandTotal), 0),
          ),
        },
        winRate: {
          // Null, never 0, when nothing has been decided — see `winRate`.
          rate: winRate(wonRows.length, lostRows.length),
          won: wonRows.length,
          lost: lostRows.length,
          noDecision: noDecisionRows.length,
          decided: wonRows.length + lostRows.length,
          awaitingDecision: awaiting.length,
        },
        awaitingApproval: {
          count: pendingApprovals.length,
          oldestDays: oldestPendingDays,
        },
        expiring: {
          count: expiringCount,
          value: roundMoney(expiringValue),
          expiredCount,
          expiredValue: roundMoney(expiredValue),
        },
        staleUndecided: {
          count: stale.length,
          value: roundMoney(stale.reduce((s, r) => s + money(r.grandTotal), 0)),
          oldestDays: stale.length
            ? Math.max(...stale.map((r) => daysBetween(r.sentAt, asOf) ?? 0))
            : null,
          projectIds: stale.map((r) => r.projectId),
        },
      },
      estimators: buildEstimatorRows(managerRows, asOf),
      pipeline,
      flow: {
        daysToSentByMonth,
        sentToDecision: {
          medianDays: median(decisionDays),
          sample: decisionDays.length,
        },
        approvals: {
          medianTurnaroundDays: median(turnaroundDays),
          resolvedSample: turnaroundDays.length,
          pending: pendingApprovals.length,
          oldestPendingDays,
        },
        staleDrafts: {
          count: draftRows.length,
          medianAgeDays: median(draftAges),
          oldestAgeDays: draftAges.length ? Math.max(...draftAges) : null,
        },
      },
      quality,
      qualityScanned: selectedProjectIds.length,
      lossReasons: buildLossReasons(
        lostRows.map((r) => ({
          reason: r.outcomeReason,
          value: money(r.grandTotal),
        })),
      ),
      activity,
    };
  });
