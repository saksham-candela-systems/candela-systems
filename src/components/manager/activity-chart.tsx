/**
 * src/components/manager/activity-chart.tsx
 *
 * Change-sets per week, split by where the change came from.
 *
 * ## What it answers
 *
 * "Is anyone actually using Lumen", and "who is doing the work". Those are
 * both questions about the MIX, which is what a stacked bar is for: the
 * total height is the week's activity, and the bands inside it are where it
 * came from. Four separate lines would answer "is Lumen going up" and make
 * the total impossible to see.
 *
 * ## Change-sets, not audit rows
 *
 * One approved Lumen batch that rewrote forty line items writes forty audit
 * rows and is one thing a person did. Counting rows would make a single bulk
 * edit look like a week of work — and would make Lumen look enormously busy
 * precisely because it edits in batches.
 *
 * ## The 2px gap
 *
 * Segments are separated by a hairline of the surface colour, so two
 * adjacent bands read as two bands even when their hues are close and even
 * in greyscale. Without it a stack of four is one tall block with faint
 * seams.
 *
 * Four series, so this one gets a legend.
 */

import { Bar, BarChart, CartesianGrid, Legend, XAxis, YAxis } from "recharts";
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
import {
  type ActivityWeek,
  AUDIT_SOURCE_LABEL,
  AUDIT_SOURCE_ORDER,
  categoricalVarFor,
} from "@/lib/managerReport";

/**
 * Colour is bound to the source, in a fixed order.
 *
 * A week with no Lumen activity must not hand Lumen's colour to "Automatic",
 * or two weeks side by side would be telling different stories in the same
 * hues.
 */
const config = Object.fromEntries(
  AUDIT_SOURCE_ORDER.map((source) => [
    source,
    {
      label: AUDIT_SOURCE_LABEL[source],
      color: categoricalVarFor(source, AUDIT_SOURCE_ORDER),
    },
  ]),
) satisfies ChartConfig;

/**
 * A distinct outline per source, so the legend is not four identical
 * squares telling four colours apart.
 *
 * The honest limit, stated so nobody thinks this fixes more than it does:
 * the stack's segments are rectangles and stay rectangles, so a shape in
 * the legend helps a reader identify the ENTRIES — it does not let anybody
 * read the bars without colour. What does that is the 2px surface gap,
 * which keeps adjacent bands separable at any hue, the fixed source order,
 * which never changes week to week, and above all the table, which is one
 * key press away and also sits invisibly after the plot.
 */
const LEGEND_SHAPE: Record<
  (typeof AUDIT_SOURCE_ORDER)[number],
  { path: string; name: string }
> = {
  form: { path: "M2 2 H12 V12 H2 Z", name: "square" },
  manual: { path: "M7 2 A5 5 0 1 1 6.99 2 Z", name: "circle" },
  lumen: { path: "M7 2 L12 12 H2 Z", name: "triangle" },
  system: { path: "M7 1.5 L12.5 7 L7 12.5 L1.5 7 Z", name: "diamond" },
};

function SourceLegend({
  payload,
}: {
  payload?: { value?: string; dataKey?: string | number; color?: string }[];
}) {
  return (
    <ul className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-3">
      {(payload ?? []).map((entry) => {
        const source = String(
          entry.dataKey ?? entry.value,
        ) as (typeof AUDIT_SOURCE_ORDER)[number];
        const shape = LEGEND_SHAPE[source];
        if (!shape) return null;
        return (
          <li
            key={source}
            className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden="true"
              className="shrink-0"
            >
              <path
                d={shape.path}
                fill={entry.color}
                /* A thin surface-coloured edge, the same idea as the gap
                   between the stack's segments — it keeps the glyph legible
                   where two hues sit next to each other. */
                stroke="var(--card)"
                strokeWidth={1}
              />
            </svg>
            {/* Ink, not the series colour: the label is text about the
                data, not another instance of it. */}
            <span>{AUDIT_SOURCE_LABEL[source]}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function ActivityChart({ weeks }: { weeks: ActivityWeek[] }) {
  const totals = AUDIT_SOURCE_ORDER.map((source) => ({
    source,
    total: weeks.reduce((sum, w) => sum + w[source], 0),
  }));
  const grand = totals.reduce((sum, t) => sum + t.total, 0);
  const lumen = totals.find((t) => t.source === "lumen")?.total ?? 0;

  return (
    <ChartFrame
      title="Change-sets per week, by source"
      description="One count per batch of changes, not per field changed — so an approved Lumen batch of forty edits counts once. Form saves, quote edits, Lumen and the app acting on its own."
      meta={
        grand > 0
          ? `${grand} change-set${grand === 1 ? "" : "s"} · ${Math.round((lumen / grand) * 100)}% Lumen`
          : undefined
      }
      rows={weeks}
      rowKey={(w) => w.weekStart}
      /* Only weeks that had activity are named. A quarter is thirteen weeks
         and most of them are "0, 0, 0, 0" — reading those aloud buries the
         two weeks that actually say something. The count of quiet weeks is
         given instead, so nothing is hidden. */
      describeRow={(w) =>
        w.total === 0
          ? null
          : `${w.label} ${w.total} change-set${w.total === 1 ? "" : "s"}`
      }
      columns={[
        { header: "Week of", cell: (w) => w.label, total: () => "Total" },
        ...AUDIT_SOURCE_ORDER.map((source) => ({
          header: AUDIT_SOURCE_LABEL[source],
          cell: (w: ActivityWeek) => w[source],
          align: "right" as const,
          total: (all: ActivityWeek[]) =>
            all.reduce((s, w) => s + w[source], 0),
        })),
        {
          header: "Total",
          cell: (w: ActivityWeek) => w.total,
          align: "right" as const,
          /* A stacked bar's height IS a total, so this table has one too —
             and it is the figure behind the "N change-sets · N% Lumen"
             line in the header. */
          total: (all: ActivityWeek[]) => all.reduce((s, w) => s + w.total, 0),
        },
      ]}
      empty="Nothing was changed on any quote in this range."
    >
      <ChartContainer config={config} className="aspect-auto h-[240px] w-full">
        <BarChart
          accessibilityLayer
          data={weeks}
          margin={{ left: 4, right: 8, top: 8, bottom: 4 }}
        >
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis
            dataKey="label"
            {...AXIS_PROPS}
            /* A quarter is 13 weeks; every other label keeps the axis
               readable without rotating anything. */
            interval="preserveStartEnd"
            minTickGap={16}
          />
          <YAxis {...AXIS_PROPS} width={32} allowDecimals={false} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", fillOpacity: 0.4 }}
            content={<ChartTooltipContent labelKey="label" indicator="dot" />}
          />
          <Legend content={<SourceLegend />} verticalAlign="bottom" />
          {AUDIT_SOURCE_ORDER.map((source, index) => (
            <Bar
              key={source}
              dataKey={source}
              stackId="activity"
              fill={`var(--color-${source})`}
              maxBarSize={28}
              isAnimationActive={false}
              /* The 2px surface-coloured gap between segments. Applied as a
                 stroke on the segment rather than as a margin, because a
                 stacked bar has no space between its parts to give. */
              stroke="var(--card)"
              strokeWidth={2}
              radius={
                index === AUDIT_SOURCE_ORDER.length - 1
                  ? [3, 3, 0, 0]
                  : [0, 0, 0, 0]
              }
            />
          ))}
        </BarChart>
      </ChartContainer>
    </ChartFrame>
  );
}
