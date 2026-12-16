/**
 * src/components/lumen/fixture-review.tsx
 *
 * The table review inside the quote-creation confirmation: which source
 * column feeds which quote field, each cell's value and how sure we are of
 * it, and everything that must be settled before "Confirm and create draft".
 * Edits produce a new `FixtureReview` — the same object the server checks,
 * stores and turns into the draft's lines.
 */

import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  cellStatus,
  type FixtureReview,
  MONEY_FIELDS,
  type ReviewCell,
  type ReviewColumn,
  reviewProblems,
} from "@/lib/fixtureTable";
import type { CostUnit } from "@/lib/quickQuote";
import { ROW_FIELD_LABEL, type RowField } from "@/lib/quickQuoteTables";
import { cn } from "@/lib/utils";

const FIELD_OPTIONS: { value: RowField | "index" | ""; label: string }[] = [
  { value: "", label: "Not used" },
  { value: "index", label: "Row number" },
  ...(Object.keys(ROW_FIELD_LABEL) as RowField[]).map((f) => ({
    value: f,
    label: ROW_FIELD_LABEL[f][0].toUpperCase() + ROW_FIELD_LABEL[f].slice(1),
  })),
];

const UNIT_LABEL: Record<Exclude<CostUnit, "unknown">, string> = {
  per_fixture: "per fixture",
  per_hour: "per hour",
  total: "total for the line",
};

const isMoney = (f: ReviewColumn["field"]) =>
  !!f && (MONEY_FIELDS as readonly string[]).includes(f);

const fmt = (v: number, money: boolean) =>
  money
    ? `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    : v.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function FixtureReviewStep({
  review,
  onChange,
  onRepaste,
  disabled,
}: {
  review: FixtureReview;
  onChange: (next: FixtureReview) => void;
  onRepaste: () => void;
  disabled?: boolean;
}) {
  const problems = reviewProblems(review);
  const open = (r: number, c: number) =>
    problems.some((p) => p.kind === "cell" && p.row === r && p.col === c);

  const setColumn = (i: number, patch: Partial<ReviewColumn>) => {
    const columns = review.columns.map((c, k) =>
      k === i ? { ...c, ...patch } : c,
    );
    // A new mapping re-reads every cell's status for that column.
    const rows =
      patch.field !== undefined
        ? review.rows.map((row) => ({
            ...row,
            cells: row.cells.map((cell, k) =>
              k !== i || cell.status === "user" || cell.status === "ambiguous"
                ? cell
                : {
                    ...cell,
                    status: cellStatus(cell.raw, patch.field ?? null),
                  },
            ),
          }))
        : review.rows;
    onChange({ ...review, columns, rows });
  };

  const setCell = (r: number, c: number, patch: Partial<ReviewCell>) =>
    onChange({
      ...review,
      rows: review.rows.map((row, k) =>
        k !== r
          ? row
          : {
              ...row,
              cells: row.cells.map((cell, j) =>
                j === c ? { ...cell, ...patch } : cell,
              ),
            },
      ),
    });

  const typeIn = (r: number, c: number, raw: string) =>
    setCell(r, c, {
      raw,
      status: raw.trim() ? "user" : "missing",
      acknowledged: false,
    });

  const leaveColumnBlanks = (c: number) =>
    onChange({
      ...review,
      rows: review.rows.map((row) => ({
        ...row,
        cells: row.cells.map((cell, j) =>
          j === c && !cell.raw.trim() && cell.status === "missing"
            ? { ...cell, acknowledged: true }
            : cell,
        ),
      })),
    });

  if (!review.rowsRecovered || review.columns.length === 0)
    return (
      <div
        role="alert"
        className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
        data-testid="fixture-review-unrecoverable"
      >
        <p className="flex items-center gap-2 font-medium">
          <IconAlertTriangle className="size-4 text-amber-600" />
          The table's rows couldn't be recovered reliably
        </p>
        <p className="text-xs text-muted-foreground">
          The pasted table lost its column separators, so its rows and columns
          can't be told apart with confidence. Nothing has been guessed. Paste
          the table again — copied straight from the spreadsheet or page, or as
          tab-separated, CSV or Markdown text — and its structure will be kept.
        </p>
        <p className="rounded bg-muted/50 px-2 py-1 font-mono text-[11px] break-all line-clamp-3">
          {review.sourceText}
        </p>
        <div>
          <Button size="sm" variant="outline" onClick={onRepaste}>
            Paste the table again
          </Button>
        </div>
      </div>
    );

  const cellProblems = problems.filter((p) => p.kind === "cell");
  const ambiguous = cellProblems.filter((p) => p.status === "ambiguous").length;
  const missing = cellProblems.filter((p) => p.status === "missing").length;
  const unreadable = cellProblems.filter(
    (p) => p.status === "unreadable",
  ).length;
  const other = problems.filter((p) => p.kind !== "cell");

  return (
    <div className="flex flex-col gap-3" data-testid="fixture-review">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">
          {review.rows.length} row{review.rows.length === 1 ? "" : "s"} found
          {review.kind === "collapsed"
            ? " in text whose columns ran together"
            : ""}
        </span>
        {problems.length === 0 ? (
          <Badge variant="secondary" className="gap-1">
            <IconCheck className="size-3" /> Ready to confirm
          </Badge>
        ) : (
          <>
            {ambiguous > 0 && (
              <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400">
                {ambiguous} unclear
              </Badge>
            )}
            {unreadable > 0 && (
              <Badge variant="destructive">{unreadable} not a number</Badge>
            )}
            {missing > 0 && (
              <Badge variant="outline">{missing} not supplied</Badge>
            )}
          </>
        )}
      </div>
      {other.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
          {other.map((p) => (
            <li key={p.message}>{p.message}</li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Check each column's mapping and fix any highlighted cell. Unclear cells
        show the pasted text and the values it could mean — pick one or type the
        right value. Cells left blank in your table can be marked “not
        available”; they stay unknown on the draft, never $0.
      </p>

      <div className="max-h-[55vh] overflow-auto rounded-md border">
        <Table className="text-xs">
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow>
              <TableHead className="w-16 align-top">Row</TableHead>
              {review.columns.map((col, i) => {
                const blanks = review.rows.some(
                  (r) =>
                    !r.cells[i].raw.trim() &&
                    r.cells[i].status === "missing" &&
                    !r.cells[i].acknowledged,
                );
                const unitMissing =
                  isMoney(col.field) && (!col.unit || col.unit === "unknown");
                return (
                  <TableHead
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional and never reorder
                    key={`${col.heading}-${i}`}
                    className="min-w-32 align-top py-2"
                  >
                    <div className="flex flex-col gap-1">
                      <span
                        className="truncate font-semibold text-foreground"
                        title={`Source column: ${col.heading}`}
                      >
                        {col.heading || `Column ${i + 1}`}
                      </span>
                      <NativeSelect
                        size="sm"
                        aria-label={`Quote field for column ${col.heading}`}
                        value={col.field ?? ""}
                        disabled={disabled}
                        onChange={(e) => {
                          const field = (e.target.value ||
                            null) as ReviewColumn["field"];
                          setColumn(i, {
                            field,
                            unit: isMoney(field) ? col.unit : null,
                          });
                        }}
                      >
                        {FIELD_OPTIONS.map((o) => (
                          <NativeSelectOption key={o.value} value={o.value}>
                            {o.label}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                      {isMoney(col.field) && (
                        <NativeSelect
                          size="sm"
                          aria-label={`Unit for column ${col.heading}`}
                          aria-invalid={unitMissing}
                          value={
                            col.unit && col.unit !== "unknown" ? col.unit : ""
                          }
                          disabled={disabled}
                          onChange={(e) =>
                            setColumn(i, {
                              unit: (e.target.value || null) as CostUnit | null,
                            })
                          }
                        >
                          <NativeSelectOption value="">
                            Unit?
                          </NativeSelectOption>
                          {(
                            (col.field === "labor"
                              ? ["per_fixture", "per_hour", "total"]
                              : ["per_fixture", "total"]) as Exclude<
                              CostUnit,
                              "unknown"
                            >[]
                          ).map((u) => (
                            <NativeSelectOption key={u} value={u}>
                              {UNIT_LABEL[u]}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      )}
                      {blanks && col.field && col.field !== "index" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 justify-start px-1 text-[11px] font-normal"
                          disabled={disabled}
                          onClick={() => leaveColumnBlanks(i)}
                        >
                          Mark blanks not available
                        </Button>
                      )}
                    </div>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {review.rows.map((row, r) => (
              <TableRow key={row.ref}>
                <TableCell className="align-top font-medium">
                  {row.ref}
                  {row.cells.find((x) => x.excerpt)?.excerpt && (
                    <span
                      className="mt-1 block max-w-40 font-mono text-[10px] font-normal text-muted-foreground break-all line-clamp-3"
                      title={row.cells.find((x) => x.excerpt)?.excerpt}
                    >
                      “{row.cells.find((x) => x.excerpt)?.excerpt}”
                    </span>
                  )}
                </TableCell>
                {row.cells.map((cell, c) => {
                  const col = review.columns[c];
                  const problem = open(r, c);
                  const money = isMoney(col.field);
                  return (
                    <TableCell
                      // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional and never reorder
                      key={`${row.ref}-${c}`}
                      className={cn(
                        "align-top",
                        problem &&
                          cell.status === "ambiguous" &&
                          "bg-amber-500/10",
                        problem &&
                          cell.status !== "ambiguous" &&
                          cell.raw.trim() &&
                          "bg-destructive/5",
                      )}
                    >
                      <div className="flex flex-col gap-1">
                        <Input
                          value={cell.raw}
                          aria-label={`${row.ref} ${col.heading}`}
                          aria-invalid={problem}
                          disabled={disabled || !col.field}
                          placeholder={
                            cell.status === "ambiguous"
                              ? "Unclear — choose"
                              : cell.acknowledged
                                ? "Not available"
                                : col.field
                                  ? "Not supplied"
                                  : ""
                          }
                          className="h-7 text-xs"
                          onChange={(e) => typeIn(r, c, e.target.value)}
                        />
                        {cell.status === "ambiguous" && !cell.raw && (
                          <div className="flex flex-wrap gap-1">
                            {(cell.candidates ?? []).map((v) => (
                              <Button
                                key={v}
                                size="sm"
                                variant="outline"
                                className="h-5 px-1.5 text-[10px]"
                                disabled={disabled}
                                onClick={() =>
                                  setCell(r, c, {
                                    raw: String(v),
                                    status: "user",
                                  })
                                }
                              >
                                {fmt(v, money)}
                              </Button>
                            ))}
                          </div>
                        )}
                        {cell.status === "user" && (
                          <span className="text-[10px] text-primary">
                            Confirmed by you
                          </span>
                        )}
                        {!cell.raw.trim() &&
                          cell.status === "missing" &&
                          col.field &&
                          col.field !== "index" && (
                            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
                              <Checkbox
                                aria-label={`${row.ref} ${col.heading} not available`}
                                checked={!!cell.acknowledged}
                                disabled={disabled}
                                onCheckedChange={(v) =>
                                  setCell(r, c, { acknowledged: !!v })
                                }
                              />
                              Not available
                            </span>
                          )}
                      </div>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
