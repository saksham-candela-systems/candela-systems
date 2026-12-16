/**
 * src/components/manager/estimator-table.tsx
 *
 * Who is working on what — the core of the page.
 *
 * One row per estimator KEY, not per spelling. Where several spellings
 * collapsed onto one key the row says so ("3 spellings merged") rather than
 * quietly presenting the normalised result as fact: somebody eventually
 * reconciles this against a payroll list, and a merge they cannot see is a
 * merge they cannot check. `estimatorKey` in `@/lib/managerReport` owns the
 * rule; this only reports it.
 *
 * Sortable, defaulting to open value descending — "what is my team working
 * on" is first a question about money. The sort is presentational and lives
 * here; nothing about the data changes.
 */

import { useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconChevronDown,
  IconChevronUp,
  IconUsers,
} from "@tabler/icons-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ageingBucket,
  type EstimatorRow,
  formatAgo,
  formatDays,
  formatUsd,
  mergeNote,
} from "@/lib/managerReport";
import { cn } from "@/lib/utils";

type SortKey =
  | "displayName"
  | "openProjects"
  | "openValue"
  | "flagged"
  | "sentInRange"
  | "won"
  | "lost"
  | "undecided"
  | "oldestUntouchedDays"
  | "lastActivityAt";

const COLUMNS: {
  key: SortKey;
  header: string;
  align: "left" | "right";
  /** Shown as the column's `title`, so a header is never a bare noun. */
  hint: string;
}[] = [
  {
    key: "displayName",
    header: "Estimator",
    align: "left",
    hint: "From the quote's estimator email, else its estimator name, else who created the project.",
  },
  {
    key: "openProjects",
    header: "Open",
    align: "right",
    hint: "Projects not yet sent.",
  },
  {
    key: "openValue",
    header: "Open value",
    align: "right",
    hint: "Σ of the stored quote total across their open projects.",
  },
  {
    key: "flagged",
    header: "Flagged",
    align: "right",
    hint: "Projects currently awaiting approval.",
  },
  {
    key: "sentInRange",
    header: "Sent",
    align: "right",
    hint: "Quotes sent inside the selected date range.",
  },
  {
    key: "won",
    header: "Won",
    align: "right",
    hint: "Quotes the customer accepted, among their projects created in this range.",
  },
  {
    key: "lost",
    header: "Lost",
    align: "right",
    hint: "Quotes the customer declined, among their projects created in this range.",
  },
  {
    key: "undecided",
    header: "Undecided",
    align: "right",
    hint: "Sent, with no outcome recorded yet. Not a loss — nobody has said.",
  },
  {
    key: "oldestUntouchedDays",
    header: "Oldest untouched",
    align: "right",
    hint: "Days since their least-recently-updated open project last changed.",
  },
  {
    key: "lastActivityAt",
    header: "Last activity",
    align: "right",
    hint: "The most recent entry in any of their quotes' history.",
  },
];

export function EstimatorTable({
  rows,
  onSelect,
}: {
  rows: EstimatorRow[];
  onSelect?: (row: EstimatorRow) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "openValue",
    desc: true,
  });

  const sorted = useMemo(() => {
    const dir = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      // Nulls always sort last, whichever direction is chosen. An estimator
      // with no recorded activity is not "the most recent" just because the
      // arrow is pointing the other way.
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") {
        return (av - bv) * dir;
      }
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [rows, sort]);

  const toggle = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, desc: !current.desc }
        : // Numbers open biggest-first, names A–Z. Clicking "Open value" and
          // getting the smallest is never what anybody wanted.
          { key, desc: key !== "displayName" },
    );

  const anyMerged = rows.some((r) => r.spellings.length > 1);

  return (
    <Card className="shadow-none gap-0">
      <CardHeader className="pb-3 gap-0">
        <div className="flex items-start gap-2">
          <IconUsers className="size-4 mt-0.5 shrink-0 text-muted-foreground" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Who is working on what
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
              One row per estimator. Grouped by the email on the quote where
              there is one, otherwise the typed name, otherwise whoever created
              the project. Work with none of those is shown as Unassigned rather
              than dropped. Won, Lost and Undecided count this person's projects
              created in the range — the same population as every other column
              here, and deliberately not the same one as the Win rate tile
              above, which counts decisions made in the range.
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-1">
        {rows.length === 0 ? (
          <div className="flex min-h-[120px] items-center justify-center rounded-md border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
            No projects were created in this range.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  {COLUMNS.map((col) => (
                    <TableHead
                      key={col.key}
                      title={col.hint}
                      className={cn(
                        "text-[11px] font-semibold uppercase tracking-wide p-0",
                        col.align === "right" && "text-right",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggle(col.key)}
                        className={cn(
                          "inline-flex w-full items-center gap-1 px-2 py-2 hover:text-foreground transition-colors",
                          col.align === "right" && "justify-end",
                        )}
                        aria-label={`Sort by ${col.header}`}
                      >
                        {col.header}
                        {sort.key === col.key &&
                          (sort.desc ? (
                            <IconChevronDown className="size-3" />
                          ) : (
                            <IconChevronUp className="size-3" />
                          ))}
                      </button>
                    </TableHead>
                  ))}
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((row) => {
                  const note = mergeNote(row);
                  const bucket = ageingBucket(row.oldestUntouchedDays);
                  return (
                    <TableRow
                      key={row.key}
                      className={cn(
                        onSelect && "cursor-pointer hover:bg-muted/30",
                      )}
                      onClick={() => onSelect?.(row)}
                    >
                      <TableCell className="whitespace-normal">
                        <span className="text-sm font-medium text-foreground">
                          {row.displayName}
                        </span>
                        {/* Only rendered when another row has the same name.
                            Two rows reading "Shubham" with nothing to tell
                            them apart is worse than showing the raw key.

                            The `{" "}` is load-bearing: a margin separates
                            these visually and does nothing for the text, so
                            read aloud or copied out they ran together as
                            "Shubhamshubhamc_x@aisquared.ai". */}
                        {row.keyHint && (
                          <>
                            {" "}
                            <span
                              className="font-mono text-[10px] text-muted-foreground"
                              title="Another estimator has the same display name. This is the key these projects were grouped on."
                            >
                              {row.keyHint}
                            </span>
                          </>
                        )}
                        {note && (
                          <>
                            {" "}
                            <span
                              className="ml-0.5 inline-flex items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-bg px-1.5 py-0.5 text-[10px] font-medium text-status-warning align-middle"
                              title={`These spellings were treated as one person: ${row.spellings.join(", ")}`}
                            >
                              <IconAlertTriangle className="size-2.5" />
                              {note}
                            </span>
                          </>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {row.openProjects}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm font-medium">
                        {formatUsd(row.openValue)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {row.flagged > 0 ? (
                          <span className="inline-flex items-center gap-1 text-status-serious font-medium">
                            <IconAlertTriangle className="size-3" />
                            {row.flagged}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {row.sentInRange}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {row.won > 0 ? (
                          <span
                            className="font-medium text-status-good"
                            title={`${formatUsd(row.wonValue)} won`}
                          >
                            {row.won}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {row.lost > 0 ? (
                          <span className="font-medium text-status-critical">
                            {row.lost}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </TableCell>
                      <TableCell
                        className="text-right tabular-nums text-sm"
                        title={
                          row.undecided > 0
                            ? "Sent, and nobody has recorded what the customer said."
                            : undefined
                        }
                      >
                        {row.undecided > 0 ? (
                          <span className="font-medium text-status-warning">
                            {row.undecided}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "text-right tabular-nums text-sm",
                          // Ageing is a health state, so it takes the status
                          // palette — and only past the boundary where it
                          // means something.
                          bucket === "stale" &&
                            "text-status-critical font-medium",
                          bucket === "month" && "text-status-serious",
                        )}
                        title={
                          row.oldestUntouchedDays == null
                            ? "No open projects."
                            : `Their least-recently-updated open project last changed ${formatDays(row.oldestUntouchedDays)} ago.`
                        }
                      >
                        {row.openProjects === 0
                          ? "—"
                          : formatDays(row.oldestUntouchedDays)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                        {row.lastActivityAt
                          ? formatAgo(row.lastActivityAt)
                          : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {onSelect && (
                          <IconArrowUpRight className="size-3.5 text-muted-foreground" />
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        {anyMerged && (
          <p className="mt-2 text-[11px] text-muted-foreground leading-snug">
            A "spellings merged" note means several different strings were
            treated as one person. Nothing has been corrected in the data — the
            note is there so the untidiness is visible.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
