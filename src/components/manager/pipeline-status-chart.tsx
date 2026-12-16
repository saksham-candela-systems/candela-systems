/**
 * src/components/manager/pipeline-status-chart.tsx
 *
 * Count and value per project status.
 *
 * ## Categorical colour, not the status palette
 *
 * `new`, `draft`, `flagged`, `in_progress` and `sent` are WORKFLOW STAGES.
 * They are not health states: a project sitting in `draft` is not "warning",
 * it is early. So they take the categorical ramp, and the good/warning/
 * serious/critical palette stays reserved for the attention flags in the
 * tiles and in Quality and risk.
 *
 * That separation is the whole rule: on one page a colour may mean exactly
 * one thing. If amber meant both "expiring in 14 days" and "in progress",
 * neither would mean anything.
 *
 * ## Two measures, two charts
 *
 * Count and value are different scales — five quotes can be worth more than
 * fifty — so they get a bar each rather than a second y-axis. A dual-axis
 * chart lets the author choose where the two series cross, which means the
 * reader is looking at a decision rather than at the data.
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
  formatUsdCompact,
  PROJECT_STATUS_ORDER,
  type StatusRollupResult,
} from "@/lib/managerReport";

const config = {
  value: { label: "Value" },
  count: { label: "Projects" },
} satisfies ChartConfig;

type Measure = "value" | "count";

export function PipelineStatusChart({
  pipeline,
  measure,
  onSelect,
}: {
  pipeline: StatusRollupResult;
  measure: Measure;
  onSelect?: (status: string) => void;
}) {
  const data = pipeline.byStatus.map((row) => ({
    ...row,
    fill: categoricalVarFor(row.status, PROJECT_STATUS_ORDER),
  }));

  const isValue = measure === "value";

  return (
    <ChartFrame
      title={isValue ? "Pipeline value by stage" : "Projects by stage"}
      description={
        isValue
          ? "Σ of the stored quote total for every project created in range, by the stage it is in now. Stages are shown in workflow order, not by size."
          : "How many projects created in range sit at each stage. Stages are shown in workflow order, not by size."
      }
      meta={
        isValue
          ? formatUsd(pipeline.totalValue)
          : `${pipeline.totalCount} project${pipeline.totalCount === 1 ? "" : "s"}`
      }
      /* Every stage is always present so an empty one still shows — but
         when they are ALL empty there is nothing to draw, and a bar chart
         of five zeros on a 0-to-0 axis reads as broken rather than as
         "nothing happened here". */
      rows={pipeline.totalCount > 0 ? pipeline.byStatus : []}
      rowKey={(r) => r.status}
      /* Only the measure this chart is plotting, so the two charts do not
         read out the same pair of numbers twice. */
      describeRow={(r) =>
        isValue
          ? `${r.label} ${formatUsd(r.value)}`
          : `${r.label} ${r.count} project${r.count === 1 ? "" : "s"}`
      }
      columns={[
        { header: "Stage", cell: (r) => r.label, total: () => "Total" },
        {
          header: "Projects",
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
      empty="No projects were created in this range."
    >
      <ChartContainer config={config} className="aspect-auto h-[220px] w-full">
        <BarChart
          accessibilityLayer
          data={data}
          margin={{ left: 4, right: 8, top: 8, bottom: 4 }}
        >
          <CartesianGrid {...GRID_PROPS} vertical={false} />
          <XAxis
            dataKey="label"
            {...AXIS_PROPS}
            interval={0}
            tickFormatter={(v: string) =>
              v.length > 14 ? `${v.slice(0, 13)}…` : v
            }
          />
          <YAxis
            {...AXIS_PROPS}
            width={isValue ? 56 : 36}
            allowDecimals={false}
            tickFormatter={(v: number) =>
              isValue ? formatUsdCompact(v) : String(v)
            }
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", fillOpacity: 0.4 }}
            content={
              <ChartTooltipContent
                labelKey="label"
                formatter={(_value, _name, item) => (
                  <div className="grid flex-1 gap-0.5">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Projects</span>
                      <span className="font-medium tabular-nums">
                        {item?.payload?.count}
                      </span>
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
          <Bar
            dataKey={measure}
            radius={[3, 3, 0, 0]}
            maxBarSize={56}
            onClick={(entry: { status?: string }) => {
              if (entry?.status) onSelect?.(entry.status);
            }}
            className={onSelect ? "cursor-pointer" : undefined}
          >
            {data.map((entry) => (
              <Cell key={entry.status} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </ChartFrame>
  );
}
