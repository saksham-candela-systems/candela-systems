/**
 * src/routes/_protected/manager.tsx
 *
 * The Manager View.
 *
 * What is my team working on, what is stuck, and what is it worth —
 * answerable without opening a single quote, and clickable into anything
 * that looks wrong.
 *
 * ## This file renders. It does not decide.
 *
 * Every threshold, every median, every ageing band, the estimator key and
 * the expiring/expired split live in `@/lib/managerReport`, which is pure
 * and unit-tested. Every number comes from one server call. If you find
 * yourself about to write a comparison here, it belongs in the lib.
 *
 * ## Read-only, deliberately
 *
 * No status changes, no reassigning an estimator, no approving. Those live
 * where they already live and the drill-through is how you get there —
 * a second place to approve a quote is a second place for the approval rules
 * to be slightly different.
 */

import { useMemo, useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconChartBar,
  IconClockPause,
  IconClockQuestion,
  IconFileOff,
  IconHourglass,
  IconInfoCircle,
  IconRefresh,
  IconSend,
  IconStack2,
  IconTargetArrow,
  IconTrophy,
  IconX,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCapabilities } from "@/hooks/useCapabilities";
import { PRICING_SETTINGS_KEY } from "@/hooks/useDocumentSettings";
import { getPricingSettings } from "@/services/db/pricingService";
import { ActivityChart } from "@/components/manager/activity-chart";
import { CycleTimeChart } from "@/components/manager/cycle-time-chart";
import { EstimatorTable } from "@/components/manager/estimator-table";
import { EstimatorValueChart } from "@/components/manager/estimator-value-chart";
import { LossReasonsChart } from "@/components/manager/loss-reasons-chart";
import { PipelineStatusChart } from "@/components/manager/pipeline-status-chart";
import { QualitySection } from "@/components/manager/quality-section";
import { StatTile } from "@/components/manager/stat-tile";
import {
  canSeeManagerView,
  type EstimatorRow,
  formatAgo,
  formatDays,
  formatRate,
  formatUsd,
  MIN_PROJECTS_FOR_TRENDS,
  PROJECT_STATUS_LABEL,
  PROJECT_STATUS_ORDER,
  type ProjectStatus,
  type QualityFinding,
  UNDECIDED_STALE_DAYS,
} from "@/lib/managerReport";
import { getManagerReport } from "@/services/db/managerReportService";

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

/** Ninety days back, which is the default range. */
function defaultFrom(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 90);
  return d.toISOString().slice(0, 10);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export const Route = createFileRoute("/_protected/manager")({
  /**
   * The workspace can switch this page off in Settings, and "off" has to
   * mean off — hiding the sidebar link is not enough, because anybody who
   * has ever been here has the URL, a bookmark and a back button.
   *
   * Checked before the page or its data load, and fails closed: settings we
   * cannot read count as off, so a failed fetch sends you to the projects
   * list rather than flashing the page up and then taking it away. Same
   * shape as the guard on `/prompt-configs`.
   *
   * This is a convenience, not the boundary. `getManagerReport` refuses on
   * its own before it runs a single aggregate.
   */
  beforeLoad: async () => {
    const settings = await getPricingSettings().catch(() => null);
    if (!canSeeManagerView(settings)) {
      throw redirect({ to: "/" });
    }
  },
  component: ManagerPage,
});

const SKELETON_TILES = ["t1", "t2", "t3", "t4"] as const;
const SKELETON_PANELS = ["p1", "p2"] as const;

/** A value the Select can hold; Base UI will not take `null`. */
const ALL = "__all__";

function ManagerPage() {
  const navigate = useNavigate();
  const { data: caps, isLoading: capsLoading } = useCapabilities();

  /**
   * The workspace switch, from the same cached row the sidebar reads.
   *
   * `beforeLoad` has already checked it, so this is the standing-on-the-page
   * case: somebody turns the Manager View off in another tab, the query is
   * invalidated, and the page steps aside instead of going on showing
   * numbers it is no longer allowed to.
   */
  const workspaceSettings = useQuery({
    queryKey: PRICING_SETTINGS_KEY,
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });

  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(today);
  const [estimator, setEstimator] = useState<string>(ALL);
  const [status, setStatus] = useState<string>(ALL);

  const params = useMemo(
    () => ({
      from,
      to,
      ...(estimator !== ALL ? { estimator } : {}),
      ...(status !== ALL ? { status: status as ProjectStatus } : {}),
    }),
    [from, to, estimator, status],
  );

  const report = useQuery({
    queryKey: ["manager-report", params],
    queryFn: () => getManagerReport({ data: params }),
    enabled: caps?.databaseEnabled === true,
    /**
     * Five minutes. This is a review page, not a monitor: the figures move
     * when somebody saves a sheet, and re-running six aggregates on every
     * navigation back to the tab buys nothing a manager would notice. The
     * "as of" line and the refresh button make the staleness visible and
     * fixable, which is the honest version of caching.
     */
    staleTime: 5 * 60 * 1000,
  });

  /**
   * The estimator list for the filter.
   *
   * Taken from the UNFILTERED report so that selecting a person does not
   * empty the dropdown they were selected from — the classic self-narrowing
   * filter bug. Same query key shape, so it is one extra cached call and not
   * one per keystroke.
   */
  const roster = useQuery({
    queryKey: ["manager-report", { from, to }],
    queryFn: () => getManagerReport({ data: { from, to } }),
    enabled: caps?.databaseEnabled === true,
    staleTime: 5 * 60 * 1000,
  });

  const data = report.data;

  // ── Drill-through ─────────────────────────────────────────────────────
  const openEstimator = (row: EstimatorRow) =>
    navigate({ to: "/", search: { estimator: row.key } });

  const openStatus = (value: string) =>
    navigate({ to: "/", search: { status: value as ProjectStatus } });

  const openFinding = (finding: QualityFinding) =>
    navigate({
      to: "/",
      search: {
        flag: finding.id,
        // The ids the server actually counted, so the list cannot show a
        // different number from the card that was clicked.
        ids: finding.projectIds.join(","),
      },
    });

  // ── Guards ────────────────────────────────────────────────────────────

  if (capsLoading) {
    return (
      <div className="space-y-6 max-w-screen-2xl page-enter">
        <Skeleton className="h-9 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {SKELETON_TILES.map((k) => (
            <Skeleton key={k} className="h-28 rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (!caps?.databaseEnabled) {
    return (
      <Notice
        title="Database not configured"
        body="The Manager View reads every project, quote and approval in the workspace, so it needs the database."
      />
    );
  }

  // `canSeeManagerView` is the one gate, asked here, in `beforeLoad` and on
  // the server. Nothing is shown until the workspace has answered — an empty
  // page for a moment beats a dashboard that appears and is then taken away.
  if (!workspaceSettings.isFetched) {
    return <LoadingBody />;
  }

  if (!canSeeManagerView(workspaceSettings.data)) {
    return (
      <Notice
        title="The Manager View is switched off"
        body="Somebody turned it off for this workspace. Turn it back on under Manager View in Settings."
      />
    );
  }

  return (
    <div className="space-y-5 max-w-screen-2xl page-enter">
      {/* ── Header ───────────────────────────────────────────────────── */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-foreground">
            <IconChartBar className="size-6 text-primary" />
            Manager View
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            What the team is working on, what is stuck, and what it is worth —
            without opening a quote.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {report.isFetching
              ? "Refreshing…"
              : data
                ? `as of ${formatAgo(data.generatedAt)}`
                : ""}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5"
            onClick={() => {
              void report.refetch();
              void roster.refetch();
            }}
            disabled={report.isFetching}
          >
            <IconRefresh
              className={
                report.isFetching ? "size-3.5 animate-spin" : "size-3.5"
              }
            />
            Refresh
          </Button>
        </div>
      </div>

      {/* ── Filters ──────────────────────────────────────────────────── */}
      <Card className="shadow-none">
        <CardContent className="flex flex-wrap items-end gap-3 py-3">
          <Field label="From">
            <Input
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
              className="h-8 w-[150px] text-xs"
            />
          </Field>
          <Field label="To">
            <Input
              type="date"
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
              className="h-8 w-[150px] text-xs"
            />
          </Field>
          <Field label="Estimator">
            {/* Base UI hands back `string | null`; `null` is "cleared",
                which for this filter means everyone. */}
            <Select
              value={estimator}
              onValueChange={(value) => setEstimator(value ?? ALL)}
            >
              <SelectTrigger className="h-8 w-[200px] text-xs">
                <SelectValue>
                  {(value: string) =>
                    value === ALL
                      ? "Everyone"
                      : (roster.data?.estimators.find((e) => e.key === value)
                          ?.displayName ?? value)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                alignItemWithTrigger={false}
                className="w-(--anchor-width) min-w-fit p-1"
              >
                <SelectItem value={ALL}>Everyone</SelectItem>
                {(roster.data?.estimators ?? []).map((row) => (
                  <SelectItem key={row.key} value={row.key}>
                    {row.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Status">
            <Select
              value={status}
              onValueChange={(value) => setStatus(value ?? ALL)}
            >
              <SelectTrigger className="h-8 w-[170px] text-xs">
                <SelectValue>
                  {(value: string) =>
                    value === ALL
                      ? "All stages"
                      : (PROJECT_STATUS_LABEL[value as ProjectStatus] ?? value)
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                alignItemWithTrigger={false}
                className="w-(--anchor-width) min-w-fit p-1"
              >
                <SelectItem value={ALL}>All stages</SelectItem>
                {PROJECT_STATUS_ORDER.map((value) => (
                  <SelectItem key={value} value={value}>
                    {PROJECT_STATUS_LABEL[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {(estimator !== ALL || status !== ALL) && (
            <Button
              size="sm"
              variant="ghost"
              className="h-8 gap-1 text-xs"
              onClick={() => {
                setEstimator(ALL);
                setStatus(ALL);
              }}
            >
              <IconX className="size-3" />
              Clear filters
            </Button>
          )}
          <p className="w-full text-[11px] text-muted-foreground sm:w-auto sm:ml-auto">
            A project is in range when it was <strong>created</strong> in the
            window. Sent, expiring and approval figures use their own dates —
            each tile says which.
          </p>
        </CardContent>
      </Card>

      {report.isError ? (
        <Notice
          tone="error"
          title="Couldn't build the report"
          body={
            report.error instanceof Error
              ? report.error.message
              : "Try refreshing."
          }
        />
      ) : report.isLoading || !data ? (
        <LoadingBody />
      ) : (
        <>
          {/*
            ── 1. The tiles ──────────────────────────────────────────────
            Two rows, because they answer two different questions. The first
            is the shape of the business — plain, no colour. The second is
            what needs somebody's attention this week, from the status
            palette. Keeping them in one row of seven would make everything
            look equally urgent, which is the same as nothing being urgent.
          */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 item-enter-stagger">
            <StatTile
              label="Open pipeline"
              icon={IconStack2}
              value={formatUsd(data.tiles.openPipeline.value)}
              sub={`${data.tiles.openPipeline.count} project${
                data.tiles.openPipeline.count === 1 ? "" : "s"
              } not yet sent`}
              onClick={() => navigate({ to: "/" })}
              clickHint="Open the projects list"
            />
            <StatTile
              label="Sent in range"
              icon={IconSend}
              value={String(data.tiles.sentInRange.count)}
              sub={`${formatUsd(data.tiles.sentInRange.value)} · dated by when the quote was sent`}
              onClick={() => openStatus("sent")}
              clickHint="Open the sent projects"
            />
            <StatTile
              label="Won value"
              icon={IconTrophy}
              value={formatUsd(data.tiles.wonValue.value)}
              sub={
                data.tiles.wonValue.count === 0
                  ? "No quotes marked won in this range"
                  : `${data.tiles.wonValue.count} quote${
                      data.tiles.wonValue.count === 1 ? "" : "s"
                    } · dated by when the outcome was recorded`
              }
            />
            <StatTile
              label="Win rate"
              icon={IconTargetArrow}
              /*
                "—", never "0%", when nothing has been decided. A workspace
                that has recorded no outcomes has not lost every job, and a
                tile reading 0% is a claim about performance the data does
                not support. `winRate` returns null for exactly this.
              */
              value={formatRate(data.tiles.winRate.rate)}
              sub={
                data.tiles.winRate.decided === 0 ? (
                  <>
                    Nothing decided in this range.{" "}
                    {data.tiles.winRate.awaitingDecision > 0 &&
                      `${data.tiles.winRate.awaitingDecision} sent and awaiting a decision.`}
                  </>
                ) : (
                  <>
                    {data.tiles.winRate.won} won of {data.tiles.winRate.decided}{" "}
                    decided
                    {data.tiles.winRate.noDecision > 0 &&
                      ` · ${data.tiles.winRate.noDecision} went quiet`}
                    {data.tiles.winRate.awaitingDecision > 0 &&
                      ` · ${data.tiles.winRate.awaitingDecision} still awaiting`}
                  </>
                )
              }
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
            <StatTile
              label="Awaiting approval"
              tone="warning"
              icon={IconHourglass}
              flag={
                data.tiles.awaitingApproval.count > 0 ? "Waiting" : undefined
              }
              value={String(data.tiles.awaitingApproval.count)}
              sub={
                data.tiles.awaitingApproval.oldestDays == null
                  ? "Nothing is waiting on an approver"
                  : `Oldest has been waiting ${formatDays(
                      data.tiles.awaitingApproval.oldestDays,
                    )}`
              }
              onClick={() => navigate({ to: "/approvals" })}
              clickHint="Open approvals"
            />
            <StatTile
              label="Expiring in 14 days"
              tone="serious"
              icon={IconClockPause}
              flag={
                data.tiles.expiring.expiredCount > 0
                  ? `${data.tiles.expiring.expiredCount} expired`
                  : undefined
              }
              value={String(data.tiles.expiring.count)}
              sub={
                <>
                  {formatUsd(data.tiles.expiring.value)} at risk
                  {data.tiles.expiring.expiredCount > 0 && (
                    <>
                      {" · "}
                      <span className="text-status-critical font-medium">
                        {data.tiles.expiring.expiredCount} already expired (
                        {formatUsd(data.tiles.expiring.expiredValue)})
                      </span>
                    </>
                  )}
                </>
              }
              onClick={() => navigate({ to: "/" })}
              clickHint="Open the projects list"
            />
            {/*
              The nag that keeps every outcome figure above it honest.
              Without it the habit lapses, the win rate ends up computed
              over whichever third of quotes somebody remembered to mark,
              and it is confidently wrong — which is worse than not being
              there at all.
            */}
            <StatTile
              label="No outcome recorded"
              tone="warning"
              icon={IconClockQuestion}
              flag={
                data.tiles.staleUndecided.count > 0
                  ? `${UNDECIDED_STALE_DAYS}+ days`
                  : undefined
              }
              value={String(data.tiles.staleUndecided.count)}
              sub={
                data.tiles.staleUndecided.count === 0
                  ? `Every quote sent over ${UNDECIDED_STALE_DAYS} days ago has been closed out`
                  : `Sent over ${UNDECIDED_STALE_DAYS} days ago · ${formatUsd(
                      data.tiles.staleUndecided.value,
                    )} · oldest ${formatDays(data.tiles.staleUndecided.oldestDays)}`
              }
              onClick={
                data.tiles.staleUndecided.count > 0
                  ? () =>
                      navigate({
                        to: "/",
                        search: {
                          flag: "no-outcome",
                          ids: data.tiles.staleUndecided.projectIds.join(","),
                        },
                      })
                  : undefined
              }
              clickHint="Open those quotes so somebody can close them out"
            />
          </div>

          {/* ── 2. Who is working on what ────────────────────────────── */}
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <EstimatorTable rows={data.estimators} onSelect={openEstimator} />
            <EstimatorValueChart
              rows={data.estimators}
              onSelect={openEstimator}
            />
          </div>

          {/* ── 3. Pipeline by status ────────────────────────────────── */}
          <div className="grid gap-4 xl:grid-cols-2">
            <PipelineStatusChart
              pipeline={data.pipeline}
              measure="value"
              onSelect={openStatus}
            />
            <PipelineStatusChart
              pipeline={data.pipeline}
              measure="count"
              onSelect={openStatus}
            />
          </div>

          {/* ── 4. Flow ──────────────────────────────────────────────── */}
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            {data.showTrends ? (
              <CycleTimeChart points={data.flow.daysToSentByMonth} />
            ) : (
              <SuppressedTrend count={data.projectsInRange} />
            )}
            <div className="grid gap-4 content-start">
              {/*
                Beside the created-to-sent chart, as a card rather than a
                second line on it. Not laziness: that chart buckets by the
                month a quote was SENT, and a decision belongs to the month
                it arrived. Two lines on one axis would be two different
                bucketings drawn as though they were comparable.
              */}
              <FlowCard
                icon={IconTargetArrow}
                title="Sent to decision"
                description="Median days from a quote going out to the customer's answer coming back, for outcomes recorded in this range."
                primary={
                  data.flow.sentToDecision.medianDays == null
                    ? "—"
                    : formatDays(data.flow.sentToDecision.medianDays)
                }
                lines={[
                  data.flow.sentToDecision.sample === 0
                    ? "No outcomes have been recorded in this range."
                    : `Median of ${data.flow.sentToDecision.sample} decided quote${
                        data.flow.sentToDecision.sample === 1 ? "" : "s"
                      }.`,
                  data.tiles.winRate.awaitingDecision === 0
                    ? "Nothing is still waiting on a customer."
                    : `${data.tiles.winRate.awaitingDecision} sent quote${
                        data.tiles.winRate.awaitingDecision === 1 ? "" : "s"
                      } still have no outcome recorded.`,
                ]}
                tone={
                  data.tiles.winRate.awaitingDecision > 0 ? "warning" : "plain"
                }
              />
              <FlowCard
                icon={IconHourglass}
                title="Approval turnaround"
                description="Median time from a quote being flagged to the approver resolving it, for approvals resolved in this range."
                primary={
                  data.flow.approvals.medianTurnaroundDays == null
                    ? "—"
                    : formatDays(data.flow.approvals.medianTurnaroundDays)
                }
                lines={[
                  data.flow.approvals.resolvedSample === 0
                    ? "No approvals were resolved in this range."
                    : `Median of ${data.flow.approvals.resolvedSample} resolved approval${
                        data.flow.approvals.resolvedSample === 1 ? "" : "s"
                      }.`,
                  data.flow.approvals.pending === 0
                    ? "Nothing pending."
                    : `${data.flow.approvals.pending} still pending, oldest ${formatDays(
                        data.flow.approvals.oldestPendingDays,
                      )} old.`,
                ]}
                tone={data.flow.approvals.pending > 0 ? "warning" : "plain"}
              />
              <FlowCard
                icon={IconFileOff}
                title="Drafts never converted"
                description="Unfinished intake forms in the workspace — work that was started and abandoned. Nothing else in the app surfaces these."
                primary={String(data.flow.staleDrafts.count)}
                lines={[
                  data.flow.staleDrafts.count === 0
                    ? "No unfinished forms."
                    : `Median age ${formatDays(data.flow.staleDrafts.medianAgeDays)}, oldest ${formatDays(
                        data.flow.staleDrafts.oldestAgeDays,
                      )}.`,
                  "Counted across the whole workspace, not just this date range.",
                ]}
                tone={data.flow.staleDrafts.count > 0 ? "warning" : "plain"}
                onClick={() => navigate({ to: "/drafts" })}
              />
            </div>
          </div>

          {/* ── 5. Quality and risk, and why we lose ─────────────────── */}
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <QualitySection
              findings={data.quality}
              scanned={data.qualityScanned}
              onSelect={openFinding}
            />
            <LossReasonsChart rows={data.lossReasons} />
          </div>

          {/* ── 6. Activity ──────────────────────────────────────────── */}
          {data.showTrends ? (
            <ActivityChart weeks={data.activity} />
          ) : (
            <SuppressedTrend count={data.projectsInRange} what="activity" />
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

function FlowCard({
  icon: Icon,
  title,
  description,
  primary,
  lines,
  tone,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  primary: string;
  lines: string[];
  tone: "plain" | "warning";
  onClick?: () => void;
}) {
  return (
    <Card className="shadow-none gap-0">
      <CardHeader className="pb-2 gap-0">
        <div className="flex items-start gap-2">
          <Icon
            className={
              tone === "warning"
                ? "size-4 mt-0.5 shrink-0 text-status-warning"
                : "size-4 mt-0.5 shrink-0 text-muted-foreground"
            }
          />
          <div>
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
              {description}
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-1">
        <p className="text-2xl font-bold tracking-tight tabular-nums text-foreground">
          {primary}
        </p>
        <ul className="mt-1 space-y-0.5">
          {lines.map((line) => (
            <li key={line} className="text-[11px] text-muted-foreground">
              {line}
            </li>
          ))}
        </ul>
        {onClick && (
          <Button
            size="sm"
            variant="outline"
            className="mt-2 h-7 text-xs"
            onClick={onClick}
          >
            Open drafts
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * What a young workspace sees instead of an empty axis.
 *
 * A median-days line drawn from two quotes is one point floating in an empty
 * grid, which reads as a broken chart rather than as a workspace that has
 * not done much yet. The tables above still render — three rows of real data
 * are useful — and this says plainly why the trend is missing and what would
 * bring it back.
 */
function SuppressedTrend({
  count,
  what = "trend",
}: {
  count: number;
  what?: "trend" | "activity";
}) {
  return (
    <Card className="shadow-none">
      <CardContent className="flex items-start gap-2 py-6">
        <IconInfoCircle className="size-4 mt-0.5 shrink-0 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium text-foreground">
            {what === "activity"
              ? "Activity over time isn't shown yet"
              : "Trend over time isn't shown yet"}
          </p>
          <p className="text-xs text-muted-foreground mt-1 leading-snug">
            This range has {count} project{count === 1 ? "" : "s"}. Below{" "}
            {MIN_PROJECTS_FOR_TRENDS} there is not enough to draw a line anybody
            should read — a chart built on two points looks like a trend and is
            not one. The tables above are complete; widen the date range or come
            back once there are a few more jobs.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function LoadingBody() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {SKELETON_TILES.map((k) => (
          <Skeleton key={k} className="h-28 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {SKELETON_PANELS.map((k) => (
          <Skeleton key={k} className="h-72 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

function Notice({
  title,
  body,
  tone = "info",
}: {
  title: string;
  body: string;
  tone?: "info" | "error";
}) {
  return (
    <div className="page-enter max-w-screen-2xl">
      <Card className="shadow-none">
        <CardContent className="flex items-start gap-3 py-8">
          {tone === "error" ? (
            <IconAlertTriangle className="size-5 shrink-0 text-destructive" />
          ) : (
            <IconInfoCircle className="size-5 shrink-0 text-muted-foreground" />
          )}
          <div>
            <p className="text-sm font-medium text-foreground">{title}</p>
            <p className="text-xs text-muted-foreground mt-1">{body}</p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
