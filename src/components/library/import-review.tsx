/**
 * Review of a workbook import before anything reaches the shared library.
 * Every line must be decided (add as new item, link to an existing item, or
 * skip). Flagged lines are applied as provisional / quote-required.
 */
import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconArrowLeft, IconCheck, IconLoader2 } from "@tabler/icons-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { hoursToMinutes } from "@/lib/catalogue/match";
import type { CatalogueCategory, ImportLineFlag } from "@/server/db/schema";
import {
  applyLibraryImport,
  decideImportLines,
  discardLibraryImport,
  getLibraryImport,
  listLibrary,
} from "@/services/db/catalogueService";
import { CATEGORY_LABEL, money } from "./library-format";

const FLAG_LABEL: Record<ImportLineFlag, string> = {
  quote_placeholder: "Quote placeholder",
  missing_price: "No price",
  missing_labor: "No install time",
  missing_unit: "No unit",
  duplicate_in_file: "Duplicate in workbook",
  duplicate_in_library: "Already in library",
  uncertain_price: "Uncertain price",
  assumption: "Assumption / allowance",
};

const DECISION_LABEL = {
  pending: "Undecided",
  create: "Add as new",
  link: "Link to existing",
  skip: "Skip",
} as const;

export function ImportReview({ importId }: { importId: number }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ["library-import", importId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getLibraryImport({ data: { importId } }),
  });
  const lib = useQuery({
    queryKey: ["equipment-library", false],
    queryFn: () => listLibrary({ data: {} }),
  });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState<"all" | "flagged" | "pending">("all");
  const [linkTo, setLinkTo] = useState("");

  const lines = useMemo(() => {
    const all = q.data?.lines ?? [];
    if (filter === "flagged") return all.filter((l) => l.flags.length);
    if (filter === "pending")
      return all.filter((l) => l.decision === "pending");
    return all;
  }, [q.data, filter]);

  const decide = useMutation({
    mutationFn: (v: {
      decision: "pending" | "create" | "link" | "skip";
      ids?: number[];
      category?: CatalogueCategory;
      matchItemId?: number;
    }) =>
      decideImportLines({
        data: {
          importId,
          lineIds: v.ids ?? [...selected],
          decision: v.decision,
          category: v.category,
          matchItemId: v.matchItemId,
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.error(e.message),
  });
  const apply = useMutation({
    mutationFn: () => applyLibraryImport({ data: { importId } }),
    onSuccess: (r) => {
      toast.success(`Added ${r.created} items and updated ${r.linked}.`);
      qc.invalidateQueries({ queryKey: ["equipment-library"] });
      qc.invalidateQueries({ queryKey: ["library-imports"] });
      navigate({ to: "/library/prices" });
    },
    onError: (e) => toast.error(e.message),
  });
  const discard = useMutation({
    mutationFn: () => discardLibraryImport({ data: { importId } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["library-imports"] });
      navigate({ to: "/library/prices" });
    },
  });

  if (q.isLoading) return <Skeleton className="h-64 w-full" />;
  if (!q.data)
    return (
      <p className="text-sm text-destructive">
        {(q.error as Error)?.message ?? "Import not found."}
      </p>
    );
  const { import: imp } = q.data;
  const all = q.data.lines;
  const pending = all.filter((l) => l.decision === "pending").length;
  const open = imp.status === "review";
  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            to="/library/prices"
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <IconArrowLeft className="size-3" /> Equipment library
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">
            Review import · {imp.filename}
          </h1>
          <p className="text-sm text-muted-foreground">
            {all.length} rows from{" "}
            {(imp.summary.sheets ?? []).map((s) => s.name).join(", ")}. UNIT LAB
            is read as hours per unit. Workbook quantities are kept for
            comparison only.
          </p>
        </div>
        {open && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => discard.mutate()}
            >
              Discard import
            </Button>
            <Button
              size="sm"
              disabled={pending > 0 || apply.isPending}
              onClick={() => apply.mutate()}
            >
              {apply.isPending ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconCheck className="size-4" />
              )}
              {pending ? `${pending} undecided` : "Apply to library"}
            </Button>
          </div>
        )}
      </div>

      {!open && (
        <Alert>
          <AlertTitle>This import was {imp.status}.</AlertTitle>
          <AlertDescription>It can no longer be changed.</AlertDescription>
        </Alert>
      )}

      {(imp.summary.laborRates?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">
              Hourly labour rates found
            </CardTitle>
            <CardDescription>
              Kept separate from installation hours. Applied as workspace
              defaults only where no rate is set yet.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-4 text-sm">
            {imp.summary.laborRates?.map((r) => (
              <span key={`${r.sheetName}${r.sourceRow}`}>
                <span className="font-medium">{r.sheetName}</span>: ${r.value}/h{" "}
                <span className="text-xs text-muted-foreground">
                  (row {r.sourceRow})
                </span>
              </span>
            ))}
          </CardContent>
        </Card>
      )}

      {open && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <NativeSelect
            value={filter}
            onChange={(e) => setFilter(e.target.value as typeof filter)}
          >
            <NativeSelectOption value="all">All rows</NativeSelectOption>
            <NativeSelectOption value="flagged">
              Flagged rows
            </NativeSelectOption>
            <NativeSelectOption value="pending">
              Undecided rows
            </NativeSelectOption>
          </NativeSelect>
          <span className="text-muted-foreground">
            {selected.size} selected
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!selected.size}
            onClick={() => decide.mutate({ decision: "create" })}
          >
            Add as new
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!selected.size}
            onClick={() => decide.mutate({ decision: "skip" })}
          >
            Skip
          </Button>
          <NativeSelect
            value={linkTo}
            onChange={(e) => setLinkTo(e.target.value)}
          >
            <NativeSelectOption value="">
              Link to existing item…
            </NativeSelectOption>
            {(lib.data ?? []).map((i) => (
              <NativeSelectOption key={i.id} value={String(i.id)}>
                {i.code} · {i.description} ({i.unit})
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            size="sm"
            variant="outline"
            disabled={!selected.size || !linkTo}
            onClick={() =>
              decide.mutate({ decision: "link", matchItemId: Number(linkTo) })
            }
          >
            Link
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              decide.mutate({
                decision: "create",
                ids: all
                  .filter(
                    (l) => l.decision === "pending" && l.flags.length === 0,
                  )
                  .map((l) => l.id),
              })
            }
          >
            Add all unflagged as new
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                {open && (
                  <TableHead className="w-8">
                    <Checkbox
                      checked={
                        lines.length > 0 &&
                        lines.every((l) => selected.has(l.id))
                      }
                      onCheckedChange={(c) =>
                        setSelected(
                          c ? new Set(lines.map((l) => l.id)) : new Set(),
                        )
                      }
                    />
                  </TableHead>
                )}
                <TableHead>Source</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">Material / unit</TableHead>
                <TableHead className="text-right">Hours / unit</TableHead>
                <TableHead className="text-right">Ref. qty</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Flags</TableHead>
                <TableHead>Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.id}>
                  {open && (
                    <TableCell>
                      <Checkbox
                        checked={selected.has(l.id)}
                        onCheckedChange={() => toggle(l.id)}
                      />
                    </TableCell>
                  )}
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {l.sheet} · row {l.sourceRow}
                  </TableCell>
                  <TableCell className="max-w-md whitespace-pre-line text-sm">
                    {l.description}
                  </TableCell>
                  <TableCell>
                    {l.unit ?? <span className="text-destructive">?</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(l.unitCost)}
                  </TableCell>
                  <TableCell
                    className="text-right tabular-nums"
                    title={
                      l.hoursPerUnit !== null
                        ? `${hoursToMinutes(l.hoursPerUnit)} min`
                        : ""
                    }
                  >
                    {l.hoursPerUnit ?? "Unknown"}
                  </TableCell>
                  <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                    {l.historicalQty ?? "—"}
                  </TableCell>
                  <TableCell>
                    {open ? (
                      <NativeSelect
                        size="sm"
                        value={l.category ?? "other"}
                        onChange={(e) =>
                          decide.mutate({
                            decision: l.decision,
                            ids: [l.id],
                            category: e.target.value as CatalogueCategory,
                            matchItemId: l.matchItemId ?? undefined,
                          })
                        }
                      >
                        {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                          <NativeSelectOption key={k} value={k}>
                            {v}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    ) : (
                      CATEGORY_LABEL[l.category ?? "other"]
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {l.flags.map((f) => (
                        <Badge
                          key={f}
                          variant={
                            f === "quote_placeholder" || f.startsWith("missing")
                              ? "destructive"
                              : "secondary"
                          }
                        >
                          {FLAG_LABEL[f] ?? f}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm">
                    <Badge
                      variant={
                        l.decision === "pending" ? "outline" : "secondary"
                      }
                    >
                      {DECISION_LABEL[l.decision]}
                    </Badge>
                    {l.decision === "link" && l.matchItemId && (
                      <span className="ml-1 text-xs text-muted-foreground">
                        {lib.data?.find((i) => i.id === l.matchItemId)?.code}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Link
        to="/library/prices"
        className={buttonVariants({ variant: "ghost", size: "sm" })}
      >
        Back to library
      </Link>
    </div>
  );
}
