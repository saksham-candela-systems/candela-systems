/**
 * src/components/manager/cycle-time-chart.tsx
 *
 * Median days from a project being created to its quote being sent, by month.
 *
 * ## One series, so no legend
 *
 * A legend for a single line is a box explaining that the only line is the
 * line. The title names the measure; that is the legend. A legend appears on
 * this page only where there are two or more series to tell apart — see the
 * activity chart.
 *
 * ## Direct-labelled at the last point only
 *
 * The question this chart answers is "are we getting faster or slower", and
 * the reader's eye ends at the right-hand end. Labelling that one point puts
 * the current figure in words without a hover; labelling all twelve turns the
 * line into a row of numbers and hides the shape, which is the only thing a
 * line chart is for.
 *
 * ## Median, not mean
 *
 * Two quotes that sat in a drawer for a year drag a mean far enough to make
 * a healthy month look broken. The median says what a typical job did — and
 * the sample size is in the tooltip, because a median of one is a number, not
 * a trend.
 */

import {
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  AXIS_PROPS,
  ChartFrame,
  GRID_PROPS,
} from "@/components/manager/chart-frame";
import { formatDays } from "@/lib/managerReport";

const config = {
  medianDays: { label: "Median days to send", color: "var(--cat-1)" },
} satisfies ChartConfig;

export type CycleTimePoint = {
  month: string;
  label: string;
  medianDays: number;
  sample: number;
};

export function CycleTimeChart({ points }: { points: CycleTimePoint[] }) {
  const last = points[points.length - 1];

  return (
    <ChartFrame
      title="Median days from project created to quote sent"
      description="One point per month, placed by the month the quote was sent. The median of every quote sent that month, so a couple of stale jobs cannot drag the line."
      meta={
        last ? `${formatDays(last.medianDays)} in ${last.label}` : undefined
      }
      rows={points}
      rowKey={(p) => p.month}
      describeRow={(p) => `${p.label} ${formatDays(p.medianDays)}`}
      columns={[
        { header: "Month", cell: (p) => p.label },
        {
          header: "Median days",
          cell: (p) => formatDays(p.medianDays),
          align: "right",
          /*
           * Deliberately no total, and this is the interesting one.
           *
           * Every other table here gets a totals row because its chart
           * implies one. A line of monthly medians does not: adding twelve
           * medians gives a number about nothing, and printing it under a
           * column of days invites somebody to divide by twelve and read
           * the result as "our average". The median of the medians would be
           * just as wrong — it is not the median of the underlying quotes,
           * because the months have different sample sizes.
           *
           * The sample column is a count of real quotes, so it could be
           * totalled honestly; it is left blank so the footer does not
           * appear at all, which is clearer than a footer with one figure
           * in it and a suggestive gap next to it.
           */
        },
        { header: "Quotes sent", cell: (p) => p.sample, align: "right" },
      ]}
      empty="No quotes were sent in this range, so there is nothing to time."
    >
      <ChartContainer config={config} className="aspect-auto h-[220px] w-full">
        <LineChart
          accessibilityLayer
          data={points}
          /* Right margin holds the direct label on the last point. */
          margin={{ left: 4, right: 56, top: 12, bottom: 4 }}
        >
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis dataKey="label" {...AXIS_PROPS} interval="preserveStartEnd" />
          <YAxis
            {...AXIS_PROPS}
            width={36}
            allowDecimals={false}
            tickFormatter={(v: number) => String(v)}
          />
          <ChartTooltip
            cursor={{ stroke: "var(--border)" }}
            content={
              <ChartTooltipContent
                labelKey="label"
                formatter={(value, _name, item) => (
                  <div className="grid flex-1 gap-0.5">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Median</span>
                      <span className="font-medium tabular-nums">
                        {formatDays(Number(value))}
                      </span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">From</span>
                      <span className="font-medium tabular-nums">
                        {item?.payload?.sample} quote
                        {item?.payload?.sample === 1 ? "" : "s"}
                      </span>
                    </div>
                  </div>
                )}
              />
            }
          />
          <Line
            dataKey="medianDays"
            type="monotone"
            stroke="var(--color-medianDays)"
            /* Thin. The mark carries the data; it does not need to shout. */
            strokeWidth={1.75}
            dot={{ r: 2.5, fill: "var(--color-medianDays)", strokeWidth: 0 }}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          >
            {/* Selective direct labelling: the last point and nothing else.
                `content` returns null for every other index, so recharts
                renders no node at all for them — a formatter returning ""
                still emits an empty <text> per point. */}
            <LabelList
              dataKey="medianDays"
              content={(props: {
                x?: string | number;
                y?: string | number;
                value?: string | number;
                index?: number;
              }) => {
                const { x, y, value, index } = props;
                if (index !== points.length - 1) return null;
                if (x == null || y == null || value == null) return null;
                return (
                  <text
                    x={Number(x) + 8}
                    y={Number(y)}
                    dy={4}
                    /* Ink, not the series colour: the label is text about
                       the data, not another instance of it. */
                    className="fill-foreground text-[11px] font-semibold"
                  >
                    {formatDays(Number(value))}
                  </text>
                );
              }}
            />
          </Line>
        </LineChart>
      </ChartContainer>
    </ChartFrame>
  );
}
