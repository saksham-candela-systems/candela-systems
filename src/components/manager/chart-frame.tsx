/**
 * src/components/manager/chart-frame.tsx
 *
 * The card every chart on the Manager View sits in, and the table behind it.
 *
 * ## Why the table is not optional
 *
 * A chart encodes a number as a length or a colour, and both of those are
 * approximations: you can see that Scott has more open work than Todd, and
 * you cannot read $412,900 off a bar. You also cannot read a colour at all if
 * you are one of the ~8% of men who is colour-blind, or if the page has been
 * printed, or if you are trying to paste the figures into an email — which is
 * the single most likely thing Todd does with this page.
 *
 * So every chart here ships with its numbers one click away, from the same
 * data, in the same order. Not a fallback for when the chart fails: a second
 * view of the same thing, for the times a reader wants to read rather than
 * compare.
 *
 * ## Three reading paths, not one
 *
 * 1. **The plot**, for comparing magnitudes at a glance.
 * 2. **The table**, one click away, for reading the figures — and for
 *    pasting them into an email, which is the single most likely thing Todd
 *    does with this page.
 * 3. **The same table again, visually hidden, right after the plot.** A
 *    screen-reader user should not have to find and operate a toggle to
 *    reach numbers that are already on the page. The plot itself is
 *    `role="img"` with a label built from the data, so it announces its
 *    headline instead of leaking a few hundred unlabelled `<path>` nodes.
 *
 * None of the three depends on colour, and only the first depends on a
 * mouse.
 *
 * ## Why it is one component
 *
 * Four charts each rolling their own toggle is four chances for one of them
 * to be missing it, and four slightly different tables. `ChartFrame` takes
 * the rows and the columns and renders all three, so a chart cannot be added
 * to this page without its numbers coming along.
 */

import { type ReactNode, useId, useState } from "react";
import { IconChartBar, IconTable } from "@tabler/icons-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

export type ChartFrameColumn<Row> = {
  /** Header text. */
  header: string;
  /** The cell. Returns a string so the table stays readable without colour. */
  cell: (row: Row) => ReactNode;
  align?: "left" | "right";
  /**
   * The column's total, where the chart implies one.
   *
   * Given all the rows rather than a list of cell values, so a total is
   * computed from the same numbers the chart plots and never by re-parsing
   * formatted strings. Omit it for a column that has no meaningful total:
   * **a median column must not have one** — the sum of twelve monthly
   * medians is not a figure about anything, and printing it under a column
   * of days would invite somebody to divide it by twelve and believe the
   * answer.
   */
  total?: (rows: Row[]) => ReactNode;
};

/**
 * How many rows the plot's spoken label names before it summarises.
 *
 * Five is about as much as anybody retains from a label read aloud, and the
 * ones that matter are at the top: the charts that are sorted put the
 * largest first, and the ones that are not are in a reading order (workflow
 * stage, month, week) where the first five are still the natural opening.
 * The rest are counted, not dropped, so the label never implies the chart
 * has fewer bars than it does — and the table underneath has all of them.
 */
const ARIA_LABEL_ROWS = 5;

type ChartFrameProps<Row> = {
  title: string;
  /**
   * What this section counts, in one sentence.
   *
   * Required, not optional. Every number on this page is a count of something
   * specific — "projects created in range", "change sets, not audit rows" —
   * and a chart whose definition lives only in the developer's head is a
   * chart somebody will read as meaning whatever they expected.
   */
  description: string;
  /** Shown to the right of the title — a total, a sample size, a caveat. */
  meta?: ReactNode;
  rows: Row[];
  columns: ChartFrameColumn<Row>[];
  rowKey: (row: Row) => string;
  /**
   * One row as a spoken fragment — "Scott Bell $21,700", "Sep 2026 8 days".
   *
   * These are joined into the plot's `aria-label`, so they must read aloud
   * as a phrase and must use the same formatters as the table. Keep them
   * short: this is a list being read out, not a sentence.
   *
   * **Return `null` for a row not worth naming** — a week in which nothing
   * happened, say. Those rows are still counted in the "and N others" tail,
   * so nothing is hidden, but they do not consume one of the five slots.
   * Without this the activity chart opened with "Jun 29 none, Jul 6 none,
   * Jul 13 none…" and the five weeks that actually had activity fell off
   * the end of the label.
   */
  describeRow: (row: Row) => string | null;
  /** Rendered when there is nothing to draw. */
  empty?: ReactNode;
  children: ReactNode;
  className?: string;
};

/**
 * "Open value by estimator: Scott Bell $21,700, … and 3 others."
 *
 * Built from the data on every render rather than written once per chart,
 * so a filtered chart describes what it is actually showing. Filter an
 * estimator out and they leave the label with their bar.
 */
export function buildPlotLabel(
  title: string,
  described: (string | null)[],
): string {
  const named = described.filter((d): d is string => Boolean(d));
  if (named.length === 0) return `${title}: no data.`;
  const shown = named.slice(0, ARIA_LABEL_ROWS);
  /* Everything not read out: the rows past the cap, plus the rows that
     declined to name themselves. Counted together, because to somebody
     listening they are the same thing — "there is more here than I just
     said" — and the table immediately after has all of it. */
  const hidden = described.length - shown.length;
  const tail =
    hidden > 0 ? `, and ${hidden} other${hidden === 1 ? "" : "s"}` : "";
  return `${title}: ${shown.join(", ")}${tail}.`;
}

export function ChartFrame<Row>({
  title,
  description,
  meta,
  rows,
  columns,
  rowKey,
  describeRow,
  empty,
  children,
  className,
}: ChartFrameProps<Row>) {
  /**
   * Per frame, in component state — so a manager who prefers numbers can put
   * one chart into Table without the other four following, and a refresh
   * puts every chart back to its plot. Persisting this would be a
   * preference, which is a different feature and a different conversation.
   */
  const [view, setView] = useState<"chart" | "table">("chart");
  const panelId = useId();
  const hasData = rows.length > 0;
  const plotLabel = buildPlotLabel(title, rows.map(describeRow));

  return (
    <Card className={cn("shadow-none gap-0", className)}>
      <CardHeader className="pb-3 gap-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
              {description}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {meta && (
              <span className="text-[11px] text-muted-foreground tabular-nums hidden sm:inline">
                {meta}
              </span>
            )}
            {/* Two buttons rather than a switch: the labels say which view
                you get, and a switch would need one anyway.
                No `role="group"` wrapper — each button carries the section's
                name in its own accessible label, so a screen reader hears
                "Show Pipeline by stage as a table" without having to have
                heard the group label first. */}
            <div className="inline-flex rounded-md border border-border p-0.5">
              <ViewButton
                active={view === "chart"}
                onClick={() => setView("chart")}
                controls={panelId}
                label="Chart"
                describedAs={`Show ${title} as a chart`}
                icon={<IconChartBar className="size-3" />}
              />
              <ViewButton
                active={view === "table"}
                onClick={() => setView("table")}
                controls={panelId}
                label="Table"
                describedAs={`Show ${title} as a table of numbers`}
                icon={<IconTable className="size-3" />}
              />
            </div>
          </div>
        </div>
      </CardHeader>
      <CardContent id={panelId} className="pt-1">
        {!hasData ? (
          <div className="flex min-h-[140px] items-center justify-center rounded-md border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
            {empty ?? "Nothing to show for this range."}
          </div>
        ) : view === "chart" ? (
          <>
            {/*
              `role="img"` collapses the plot to one labelled object. Without
              it a screen reader walks several hundred unlabelled <path> and
              <text> nodes — recharts emits a text node per axis tick — which
              is not a reading path, it is an obstacle.
            */}
            <div role="img" aria-label={plotLabel}>
              {children}
            </div>
            {/*
              The same numbers, for assistive tech, immediately after the
              plot they describe. Outside the role="img" element on purpose:
              anything inside it is hidden from the accessibility tree.

              Hidden visually rather than not rendered, so reaching the
              figures never depends on finding and operating the toggle.
            */}
            <div className="sr-only">
              <DataTable
                rows={rows}
                columns={columns}
                rowKey={rowKey}
                caption={`${title}. ${description}`}
              />
            </div>
          </>
        ) : (
          <div className="max-h-[320px] overflow-auto rounded-md border border-border">
            <DataTable rows={rows} columns={columns} rowKey={rowKey} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The numbers behind a chart.
 *
 * One component rendered in two places — visibly in table view, and
 * visually-hidden after the plot in chart view — so the two can never show
 * different figures or a different number of columns.
 */
function DataTable<Row>({
  rows,
  columns,
  rowKey,
  caption,
}: {
  rows: Row[];
  columns: ChartFrameColumn<Row>[];
  rowKey: (row: Row) => string;
  /** Only supplied for the hidden copy, which has no visible heading. */
  caption?: string;
}) {
  const hasTotals = columns.some((col) => col.total);

  return (
    <Table>
      {caption && <caption className="sr-only">{caption}</caption>}
      <TableHeader>
        <TableRow className="bg-muted/40">
          {columns.map((col) => (
            <TableHead
              key={col.header}
              scope="col"
              className={cn(
                "text-[11px] font-semibold uppercase tracking-wide",
                col.align === "right" && "text-right",
              )}
            >
              {col.header}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={rowKey(row)}>
            {columns.map((col, i) => (
              <TableCell
                key={col.header}
                /* The first cell names the row, so it is the row's header —
                   which is what lets a screen reader say "Scott Bell, open
                   value, $21,700" instead of reading a bare number. */
                {...(i === 0 ? { scope: "row" as const } : {})}
                className={cn(
                  "text-xs",
                  col.align === "right" &&
                    "text-right tabular-nums font-medium",
                )}
              >
                {col.cell(row)}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
      {hasTotals && (
        <TableFooter>
          <TableRow>
            {columns.map((col, i) => (
              <TableCell
                key={col.header}
                className={cn(
                  "text-xs font-semibold",
                  col.align === "right" && "text-right tabular-nums",
                )}
              >
                {col.total
                  ? col.total(rows)
                  : i === 0
                    ? "Total"
                    : /* A column with no `total` is left blank rather than
                         zeroed: an empty cell says "this does not add up",
                         a 0 says "it adds up to nothing". */
                      ""}
              </TableCell>
            ))}
          </TableRow>
        </TableFooter>
      )}
    </Table>
  );
}

function ViewButton({
  active,
  onClick,
  controls,
  label,
  describedAs,
  icon,
}: {
  active: boolean;
  onClick: () => void;
  controls: string;
  label: string;
  describedAs: string;
  icon: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-controls={controls}
      aria-label={describedAs}
      title={describedAs}
      className={cn(
        "inline-flex items-center gap-1 rounded-sm px-2 py-1 text-[11px] font-medium transition-colors",
        active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

/**
 * Shared recharts styling.
 *
 * Thin marks, recessive grid, axis text in an ink token rather than the
 * series colour — the data should be the only saturated thing in the frame.
 * Exported as constants so four charts cannot drift into four weights of
 * gridline.
 */
export const AXIS_PROPS = {
  stroke: "var(--border)",
  tickLine: false,
  axisLine: false,
  tick: { fill: "var(--muted-foreground)", fontSize: 11 },
} as const;

export const GRID_PROPS = {
  stroke: "var(--border)",
  strokeOpacity: 0.6,
  strokeDasharray: "3 3",
} as const;
