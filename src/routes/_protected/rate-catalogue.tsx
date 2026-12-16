/**
 * Rate Catalogue — the shared, workspace-wide reference rates (read-only).
 * Rates are per ONE unit and are historical or sample estimating inputs,
 * not supplier quotes.
 */
import { useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { IconSearch, IconUpload } from "@tabler/icons-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  getRateCatalogueFilters,
  type ImportReport,
  importRateCatalogue,
  listRateCatalogue,
} from "@/services/db/rateCatalogueService";

export const Route = createFileRoute("/_protected/rate-catalogue")({
  component: RateCataloguePage,
});

const PAGE_SIZE = 50;

const fmt = (n: number | null, digits: number) =>
  n === null
    ? "—"
    : n.toLocaleString(undefined, {
        minimumFractionDigits: digits,
        maximumFractionDigits: Math.max(digits, 4),
      });

function RateCataloguePage() {
  const queryClient = useQueryClient();
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const enabled = caps?.databaseEnabled === true;
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [section, setSection] = useState("");
  const [unit, setUnit] = useState("");
  const [edition, setEdition] = useState("");
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<ImportReport | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const filters = useQuery({
    queryKey: ["rate-catalogue-filters"],
    queryFn: () => getRateCatalogueFilters(),
    enabled,
  });
  const list = useQuery({
    queryKey: [
      "rate-catalogue",
      search,
      sourceId,
      section,
      unit,
      edition,
      page,
    ],
    queryFn: () =>
      listRateCatalogue({
        data: {
          search,
          sourceId: sourceId ? Number(sourceId) : null,
          section: section || null,
          unit: unit || null,
          editionYear: edition ? Number(edition) : null,
          page,
          pageSize: PAGE_SIZE,
        },
      }),
    enabled,
    placeholderData: keepPreviousData,
  });
  const importMut = useMutation({
    mutationFn: (files: File[]) => {
      const fd = new FormData();
      for (const f of files) fd.append("files", f);
      return importRateCatalogue({ data: fd });
    },
    onSuccess: (r) => {
      setReport(r);
      toast.success(
        `Import finished: ${r.inserted} added, ${r.updated} updated, ${r.unchanged} unchanged`,
      );
      queryClient.invalidateQueries({ queryKey: ["rate-catalogue"] });
      queryClient.invalidateQueries({ queryKey: ["rate-catalogue-filters"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Import failed"),
  });

  if (capsLoading) return <Skeleton className="h-64 w-full" />;
  if (!enabled) return <p>Database not configured.</p>;

  const f = filters.data;
  const totalPages = list.data
    ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize))
    : 1;
  const onFilter = (set: (v: string) => void) => (v: string) => {
    set(v);
    setPage(1);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Rate Catalogue</h1>
          <p className="text-sm text-muted-foreground">
            Shared priced items from estimating books, available to every
            drawing takeoff. {f ? `${f.total.toLocaleString()} items` : ""}
          </p>
        </div>
        <div>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".xlsx,.xlsm,.json"
            className="hidden"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) importMut.mutate(files);
            }}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={importMut.isPending}
            onClick={() => fileRef.current?.click()}
          >
            <IconUpload className="size-4" />
            {importMut.isPending ? "Importing…" : "Import seed file"}
          </Button>
        </div>
      </div>

      <Alert>
        <AlertTitle>Not supplier quotes</AlertTitle>
        <AlertDescription>
          These are historical or sample estimating inputs. All rates are per
          one unit. Check current pricing before quoting.
        </AlertDescription>
      </Alert>

      {report && (
        <Alert>
          <AlertTitle>Import report</AlertTitle>
          <AlertDescription>
            <p>
              Rows read {report.rowsRead.toLocaleString()} · added{" "}
              {report.inserted.toLocaleString()} · updated{" "}
              {report.updated.toLocaleString()} · unchanged{" "}
              {report.unchanged.toLocaleString()} · skipped{" "}
              {report.skipped.toLocaleString()}
            </p>
            <p>
              Sources: {report.sources.inserted} added, {report.sources.updated}{" "}
              updated, {report.sources.unchanged} unchanged · Crosswalk:{" "}
              {report.crosswalk.inserted} added, {report.crosswalk.unchanged}{" "}
              unchanged, {report.crosswalk.skipped} skipped
            </p>
            {Object.entries(report.skippedReasons).map(([reason, n]) => (
              <p key={reason}>
                Skipped {n} × {reason}
              </p>
            ))}
          </AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <IconSearch className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="Search description or item code"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <NativeSelect
          value={sourceId}
          onChange={(e) => onFilter(setSourceId)(e.target.value)}
        >
          <NativeSelectOption value="">All sources</NativeSelectOption>
          {f?.sources.map((s) => (
            <NativeSelectOption key={s.id} value={String(s.id)}>
              {s.code} — {s.title}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          value={section}
          onChange={(e) => onFilter(setSection)(e.target.value)}
        >
          <NativeSelectOption value="">All sections</NativeSelectOption>
          {f?.sections.map((s) => (
            <NativeSelectOption key={s} value={s}>
              {s}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          value={unit}
          onChange={(e) => onFilter(setUnit)(e.target.value)}
        >
          <NativeSelectOption value="">All units</NativeSelectOption>
          {f?.units.map((s) => (
            <NativeSelectOption key={s} value={s}>
              {s}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          value={edition}
          onChange={(e) => onFilter(setEdition)(e.target.value)}
        >
          <NativeSelectOption value="">All editions</NativeSelectOption>
          {f?.editions.map((y) => (
            <NativeSelectOption key={y} value={String(y)}>
              {y}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      {list.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Section</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">$/unit</TableHead>
                <TableHead className="text-right">Hours/unit</TableHead>
                <TableHead>Source</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data?.rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="py-8 text-center text-muted-foreground"
                  >
                    {f?.total === 0
                      ? "The catalogue is empty. Import the seed file to fill it."
                      : "No items match these filters."}
                  </TableCell>
                </TableRow>
              )}
              {list.data?.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs whitespace-nowrap">
                    {r.itemCode}
                  </TableCell>
                  <TableCell className="max-w-md whitespace-normal">
                    {r.description}
                  </TableCell>
                  <TableCell className="text-xs">{r.section ?? "—"}</TableCell>
                  <TableCell>
                    {r.unit ?? "—"}
                    {r.originalUnit &&
                    r.unitsInBasis &&
                    r.unitsInBasis !== 1 ? (
                      <span className="block text-xs text-muted-foreground">
                        from per {r.unitsInBasis} {r.originalUnit}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {fmt(r.materialRate, 2)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {fmt(r.laborHours, 3)}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <Badge variant="outline">{r.sourceCode}</Badge>
                      {r.editionYear && (
                        <Badge variant="outline">{r.editionYear}</Badge>
                      )}
                      {r.rateType && (
                        <Badge variant="secondary">{r.rateType}</Badge>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {list.data
            ? `${list.data.total.toLocaleString()} matching items`
            : ""}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </Button>
          <span>
            Page {page} of {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
