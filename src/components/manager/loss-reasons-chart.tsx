/**
 * src/components/manager/loss-reasons-chart.tsx
 *
 * Why we lose, biggest first.
 *
 * The question the outcome field exists to answer, and the one the app
 * could not answer at all until Todd approved the three columns. Ordered by
 * count rather than by the declared vocabulary: the top bar is the thing to
 * go and fix.
 *
 * Horizontal for the same reason as the estimator chart — "Lost to a
 * competitor" and "Project cancelled" are long labels, and a chart you have
 * to tilt your head to read is one nobody reads twice.
 *
 * "Other" always sits at the bottom however big it is. It is not a reason,
 * it is the absence of one, and ranking it by size would bury the reasons
 * somebody can act on. Its table view carries the actual words people
 * typed, because that pile is how the fixed list gets better — which is the
 * whole argument for the list being provisional in the first place.
 */

import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";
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
  categoricalVarFor,
  formatUsd,
  type LossReasonRow,
  OTHER_LOSS_REASON,
} from "@/lib/managerReport";

const config = {
  count: { label: "Quotes lost" },
} satisfies ChartConfig;

const ROW_HEIGHT = 34;
const MIN_HEIGHT = 150;

export function LossReasonsChart({ rows }: { rows: LossReasonRow[] }) {
  const data = rows.map((row) => ({
    ...row,
    /* Colour by the reason's own identity, so adding a sixth reason next
       quarter does not repaint the five that were already there. */
    fill: categoricalVarFor(row.id),
  }));
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  const totalValue = rows.reduce((sum, r) => sum + r.value, 0);

  return (
    <ChartFrame
      title="Why we lost"
      description="Quotes marked lost, dated by when the outcome was recorded, grouped by the reason given. Anything typed instead of picked lands in Other — with its words kept."
      meta={total > 0 ? `${total} lost · ${formatUsd(totalValue)}` : undefined}
      rows={rows}
      rowKey={(r) => r.id}
      describeRow={(r) =>
        `${r.label} ${r.count} quote${r.count === 1 ? "" : "s"}, ${formatUsd(r.value)}`
      }
      columns={[
        {
          header: "Reason",
          cell: (r) => (
            <span>
              {r.label}
              {r.sample.length > 0 && (
                <>
                  {" "}
                  <span className="text-[10px] text-muted-foreground">
                    ({r.sample.join("; ")})
                  </span>
                </>
              )}
            </span>
          ),
          total: () => "Total",
        },
        {
          header: "Quotes",
          cell: (r) => r.count,
          align: "right",
          total: (all) => all.reduce((s, r) => s + r.count, 0),
        },
        {
          header: "Value",
          cell: (r) => formatUsd(r.value),
          align: "right",
          total: (all) => formatUsd(all.reduce((s, r) => s + r.value, 0)),
        },
      ]}
      empty="No quotes have been marked lost in this range. Record outcomes on the quote page and this fills in."
    >
      <ChartContainer
        config={config}
        className="aspect-auto w-full"
        style={{ height: Math.max(MIN_HEIGHT, data.length * ROW_HEIGHT + 32) }}
      >
        <BarChart
          accessibilityLayer
          data={data}
          layout="vertical"
          margin={{ left: 4, right: 20, top: 4, bottom: 4 }}
        >
          <CartesianGrid {...GRID_PROPS} horizontal={false} />
          <XAxis type="number" {...AXIS_PROPS} allowDecimals={false} />
          <YAxis
            type="category"
            dataKey="label"
            width={128}
            {...AXIS_PROPS}
            tickFormatter={(v: string) =>
              v.length > 19 ? `${v.slice(0, 18)}…` : v
            }
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", fillOpacity: 0.4 }}
            content={
              <ChartTooltipContent
                labelKey="label"
                formatter={(value, _name, item) => (
                  <div className="grid flex-1 gap-0.5">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Quotes</span>
                      <span className="font-medium tabular-nums">{value}</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Value</span>
                      <span className="font-medium tabular-nums">
                        {formatUsd(item?.payload?.value)}
                      </span>
                    </div>
                  </div>
                )}
              />
            }
          />
          <Bar dataKey="count" radius={[0, 3, 3, 0]} barSize={16}>
            {data.map((entry) => (
              <Cell
                key={entry.id}
                fill={entry.fill}
                /* Other is drawn muted as well as sorted last, so it reads
                   as a residual rather than as a sixth finding. */
                fillOpacity={entry.id === OTHER_LOSS_REASON ? 0.45 : 1}
              />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </ChartFrame>
  );
}
