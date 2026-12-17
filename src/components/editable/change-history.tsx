/**
 * Read-only change history for an editable table (or one row): who changed
 * which field, when, from what to what — raw entries with their calculated
 * values side by side. Newest first, filterable, paginated.
 */
import { useQuery } from "@tanstack/react-query";
import { IconHistory } from "@tabler/icons-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  EDITABLE_TABLES,
  type EditableTable,
  fieldLabel,
  type TypedValue,
} from "@/lib/editableFields";
import { listTableHistory } from "@/services/db/cellEditService";

export type HistoryTarget = {
  table: EditableTable;
  projectId?: number;
  runId?: number;
  setId?: number;
  takeoffId?: number;
};

function fmtValue(v: TypedValue, unit: string | null): string {
  if (v === null) return "blank";
  if ("s" in v) return v.s;
  const n = Number(v.n.toFixed(4));
  if (unit === "USD")
    return `$${n.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  return `${n}${unit && unit !== "text" ? ` ${unit}` : ""}`;
}

function Side({
  raw,
  value,
  unit,
}: {
  raw: string | null;
  value: TypedValue;
  unit: string | null;
}) {
  const numeric = value !== null && "n" in value;
  if (!numeric)
    return (
      <span>{value === null ? <em>blank</em> : fmtValue(value, unit)}</span>
    );
  return (
    <span className="tabular-nums">
      {raw ?? <em className="text-muted-foreground">(no entry recorded)</em>} →{" "}
      {fmtValue(value, unit)}
    </span>
  );
}

/** Row-end history icon button. */
export function RowHistoryButton({
  onClick,
  label,
}: {
  onClick: () => void;
  label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        aria-label={`History for ${label}`}
        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        <IconHistory className="size-4" />
      </TooltipTrigger>
      <TooltipContent>History</TooltipContent>
    </Tooltip>
  );
}

export function ChangeHistoryDialog({
  target,
  row,
  open,
  onOpenChange,
}: {
  target: HistoryTarget;
  row: { id: string; label: string } | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const [page, setPage] = useState(1);
  const [actorId, setActorId] = useState("");
  const [field, setField] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const q = useQuery({
    queryKey: [
      "change-history",
      target,
      row?.id ?? null,
      page,
      actorId,
      field,
      from,
      to,
    ],
    enabled: open,
    queryFn: () =>
      listTableHistory({
        data: {
          ...target,
          rowId: row?.id ?? null,
          field: field || null,
          actorId: actorId || null,
          from: from ? new Date(`${from}T00:00:00`).toISOString() : null,
          to: to ? new Date(`${to}T23:59:59.999`).toISOString() : null,
          page,
          pageSize: 20,
        },
      }),
  });
  const fields = Object.entries(EDITABLE_TABLES[target.table].fields);
  const pages = q.data
    ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize))
    : 1;
  const who = (e: NonNullable<typeof q.data>["events"][number]) =>
    e.actorKind !== "user"
      ? `${e.actorKind === "rebuild" ? "Rebuild" : e.actorKind === "import" ? "Import" : e.actorKind === "ai" ? "AI" : "System"}${e.sourceRef ? ` (${e.sourceRef})` : ""}`
      : (e.actorName ??
        e.actorEmail ??
        "Signed-in user (identity unavailable)");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            History — {row ? row.label : EDITABLE_TABLES[target.table].label}
          </DialogTitle>
          <DialogDescription>
            Recorded changes, newest first. Times are in your time zone. Changes
            made before history was recorded are not listed.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <Field>
            <FieldLabel htmlFor="h-user">User</FieldLabel>
            <NativeSelect
              id="h-user"
              value={actorId}
              onChange={(e) => {
                setActorId(e.target.value);
                setPage(1);
              }}
            >
              <NativeSelectOption value="">Everyone</NativeSelectOption>
              {(q.data?.actors ?? [])
                .filter((a) => a.actorId)
                .map((a) => (
                  <NativeSelectOption
                    key={a.actorId as string}
                    value={a.actorId as string}
                  >
                    {a.actorName ?? a.actorId}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="h-field">Field</FieldLabel>
            <NativeSelect
              id="h-field"
              value={field}
              onChange={(e) => {
                setField(e.target.value);
                setPage(1);
              }}
            >
              <NativeSelectOption value="">All fields</NativeSelectOption>
              {fields.map(([k, f]) => (
                <NativeSelectOption key={k} value={k}>
                  {f.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor="h-from">From</FieldLabel>
            <Input
              id="h-from"
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="h-to">To</FieldLabel>
            <Input
              id="h-to"
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
            />
          </Field>
        </div>
        {q.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : q.isError ? (
          <p className="text-sm text-destructive">
            {q.error instanceof Error
              ? q.error.message
              : "Could not load history."}
          </p>
        ) : !q.data?.events.length ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No recorded changes</EmptyTitle>
              <EmptyDescription>
                No recorded changes exist{row ? " for this row" : ""}
                {actorId || field || from || to ? " with these filters" : ""}.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ol className="flex flex-col divide-y rounded-md border">
            {q.data.events.map((e) => (
              <li key={e.id} className="flex flex-col gap-1 p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{who(e)}</span>
                  <span>—</span>
                  <span>{fieldLabel(e.entityTable, e.field)}</span>
                  <span>—</span>
                  <time dateTime={e.at} className="text-muted-foreground">
                    {new Date(e.at).toLocaleString()}
                  </time>
                  {e.operation !== "update" && (
                    <Badge variant="outline">
                      {e.operation.replace("_", " ")}
                    </Badge>
                  )}
                </div>
                {!row && (
                  <p className="text-xs text-muted-foreground">
                    Row: {e.rowLabel ?? e.rowId}
                  </p>
                )}
                <p className="text-xs">
                  <span className="text-muted-foreground">Old: </span>
                  <Side raw={e.beforeRaw} value={e.beforeValue} unit={e.unit} />
                </p>
                <p className="text-xs">
                  <span className="text-muted-foreground">New: </span>
                  <Side raw={e.afterRaw} value={e.afterValue} unit={e.unit} />
                </p>
              </li>
            ))}
          </ol>
        )}
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            {q.data
              ? `${q.data.total} change${q.data.total === 1 ? "" : "s"}`
              : ""}
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Newer
            </Button>
            <span>
              Page {page} of {pages}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={page >= pages}
              onClick={() => setPage((p) => p + 1)}
            >
              Older
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Table-level History button + dialog. */
export function TableHistoryButton({ target }: { target: HistoryTarget }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <IconHistory data-icon="inline-start" />
        History
      </Button>
      {open && (
        <ChangeHistoryDialog
          target={target}
          row={null}
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}
