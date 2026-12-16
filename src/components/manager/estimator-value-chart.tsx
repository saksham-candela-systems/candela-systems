/**
 * src/components/manager/estimator-value-chart.tsx
 *
 * Open value by estimator.
 *
 * ## Why bars, and why horizontal
 *
 * The job is comparing one magnitude across a handful of identities, and
 * length on a common baseline is the only encoding people read accurately —
 * which is also why this is never a pie. A pie of five estimators asks the
 * reader to compare angles, and the answer to "who is carrying the most" is
 * exactly the comparison it makes hardest.
 *
 * Horizontal because the categories are people's names and email addresses.
 * Vertical bars would either truncate "shubhamc_x@aisquared.ai" or rotate it
 * 45°, and a chart you have to tilt your head to read is a chart nobody
 * reads twice.
 *
 * One measure, one axis. Open value and project count are different scales
 * and would need a second axis, so the count lives in the tooltip and the
 * table instead — never as a second y-axis.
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
  type EstimatorRow,
  formatAgo,
  formatDays,
  formatUsd,
  formatUsdCompact,
  mergeNote,
} from "@/lib/managerReport";

const config = {
  openValue: { label: "Open value" },
} satisfies ChartConfig;

/** Names are long; a bar under ~28px of height is not a bar, it is a line. */
const ROW_HEIGHT = 34;
const MIN_HEIGHT = 160;

export function EstimatorValueChart({
  rows,
  onSelect,
}: {
  rows: EstimatorRow[];
  /** Clicking a bar filters the projects list to that estimator. */
  onSelect?: (row: EstimatorRow) => void;
}) {
  const data = rows.map((row) => ({
    key: row.key,
    /* Where two people share a display name the axis has to say which is
       which, or the chart has two identical labels and no way to read it. */
    name: row.keyHint ? `${row.displayName} · ${row.keyHint}` : row.displayName,
    openValue: row.openValue,
    openProjects: row.openProjects,
    fill: categoricalVarFor(row.key),
  }));

  const total = rows.reduce((sum, r) => sum + r.openValue, 0);

  return (
    <ChartFrame
      title="Open value by estimator"
      description="Σ of the stored quote total for every project not yet sent, grouped by the person named on the quote. Click a bar for their list."
      meta={`${formatUsd(total)} open`}
      rows={rows}
      rowKey={(r) => r.key}
      /* Read aloud in plot order, which here is open value descending —
         so the label opens with whoever is carrying the most. */
      describeRow={(r) =>
        `${r.displayName}${r.keyHint ? ` (${r.keyHint})` : ""} ${formatUsd(r.openValue)}`
      }
      columns={[
        {
          header: "Estimator",
          total: () => "Total",
          cell: (r) => {
            const note = mergeNote(r);
            return (
              <span>
                {r.displayName}
                {/* Literal spaces, not just the margin. A margin separates
                    these visually and does nothing for the text: read out,
                    or copied into an email, "Shubham" and its key ran
                    together as "Shubhamshubhamc_x@aisquared.ai". */}
                {r.keyHint && (
                  <>
                    {" "}
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {r.keyHint}
                    </span>
                  </>
                )}
                {note && (
                  <>
                    {" "}
                    <span className="text-[10px] text-muted-foreground">
                      ({note})
                    </span>
                  </>
                )}
              </span>
            );
          },
        },
        {
          header: "Open",
          cell: (r) => r.openProjects,
          align: "right",
          total: (all) => all.reduce((s, r) => s + r.openProjects, 0),
        },
        {
          header: "Open value",
          cell: (r) => formatUsd(r.openValue),
          align: "right",
          /* The bar chart's implied total, and the figure a manager checks
             against the Open pipeline tile. Summed from the same numbers
             the bars are drawn from, so it cannot disagree with them. */
          total: (all) => formatUsd(all.reduce((s, r) => s + r.openValue, 0)),
        },
        {
          header: "Flagged",
          cell: (r) => r.flagged,
          align: "right",
          total: (all) => all.reduce((s, r) => s + r.flagged, 0),
        },
        {
          header: "Sent",
          cell: (r) => r.sentInRange,
          align: "right",
          total: (all) => all.reduce((s, r) => s + r.sentInRange, 0),
        },
        {
          header: "Untouched",
          cell: (r) => formatDays(r.oldestUntouchedDays),
          align: "right",
          /* No total. Adding up "days since last touched" across five
             people produces a number with no referent. */
        },
        {
          header: "Last activity",
          cell: (r) => (r.lastActivityAt ? formatAgo(r.lastActivityAt) : "—"),
          align: "right",
        },
      ]}
      empty="No open work in this range."
    >
      <ChartContainer
        config={config}
        className="aspect-auto w-full"
        style={{
          height: Math.max(MIN_HEIGHT, data.length * ROW_HEIGHT + 32),
        }}
      >
        <BarChart
          accessibilityLayer
          data={data}
          layout="vertical"
          margin={{ left: 4, right: 16, top: 4, bottom: 4 }}
        >
          <CartesianGrid {...GRID_PROPS} horizontal={false} />
          <XAxis
            type="number"
            {...AXIS_PROPS}
            tickFormatter={(v: number) => formatUsdCompact(v)}
          />
          <YAxis
            type="category"
            dataKey="name"
            width={132}
            {...AXIS_PROPS}
            /* The long ones are truncated with an ellipsis rather than
               shrinking the plot: the full name is in the tooltip and in the
               table, and a 300px axis leaves no room for the bars. */
            tickFormatter={(v: string) =>
              v.length > 20 ? `${v.slice(0, 19)}…` : v
            }
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", fillOpacity: 0.4 }}
            content={
              <ChartTooltipContent
                hideIndicator={false}
                labelKey="name"
                formatter={(value, _name, item) => (
                  <div className="flex flex-1 justify-between gap-4">
                    <span className="text-muted-foreground">Open value</span>
                    <span className="font-medium tabular-nums">
                      {formatUsd(Number(value))}
                      <span className="ml-1.5 font-normal text-muted-foreground">
                        ({item?.payload?.openProjects} project
                        {item?.payload?.openProjects === 1 ? "" : "s"})
                      </span>
                    </span>
                  </div>
                )}
              />
            }
          />
          <Bar
            dataKey="openValue"
            radius={[0, 3, 3, 0]}
            barSize={16}
            onClick={(entry: { key?: string }) => {
              const found = rows.find((r) => r.key === entry?.key);
              if (found) onSelect?.(found);
            }}
            className={onSelect ? "cursor-pointer" : undefined}
          >
            {/* Colour per entity, so filtering one out leaves the rest
                exactly as they were. See `categoricalVarFor`. */}
            {data.map((entry) => (
              <Cell key={entry.key} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </ChartFrame>
  );
}
