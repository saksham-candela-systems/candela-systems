/**
 * Shared equipment & materials library — the two connected tabs.
 *
 * "Equipment & Material Prices" and "Installation Time" are the same item list
 * seen through its price records or its installation standards. Everything is
 * stored in the database; nothing lives only in the browser.
 */
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconArchive,
  IconArchiveOff,
  IconFileSpreadsheet,
  IconLoader2,
  IconPencil,
  IconPlus,
  IconSearch,
  IconUpload,
} from "@tabler/icons-react";
import { toast } from "sonner";
import { readAsBase64 } from "@/components/documents/project-documents-card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCapabilities } from "@/hooks/useCapabilities";
import { uploadAuditFile } from "@/services/db/fileService";
import {
  type LibraryRow,
  archiveLibraryLabor,
  archiveLibraryPrice,
  listLibrary,
  listLibraryImports,
  setLibraryItemActive,
  stageLibraryImport,
} from "@/services/db/catalogueService";
import {
  CATEGORY_LABEL,
  DISCIPLINE_OPTIONS,
  money,
  hours,
} from "./library-format";
import { ItemDialog, LaborDialog, PriceDialog } from "./library-dialogs";
import { DisciplineRatesCard } from "./discipline-rates-card";

export const LIBRARY_KEY = ["equipment-library"] as const;

type View = "prices" | "labor";

const PRICE_BADGE = {
  approved: "default",
  provisional: "secondary",
  quote_required: "outline",
} as const;

export function LibraryPage({ view }: { view: View }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [discipline, setDiscipline] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [editItem, setEditItem] = useState<LibraryRow | "new" | null>(null);
  const [priceFor, setPriceFor] = useState<{
    item: LibraryRow;
    priceId?: number;
  } | null>(null);
  const [laborFor, setLaborFor] = useState<{
    item: LibraryRow;
    laborId?: number;
  } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const lib = useQuery({
    queryKey: [...LIBRARY_KEY, showArchived],
    queryFn: () => listLibrary({ data: { includeArchived: showArchived } }),
    enabled: caps?.databaseEnabled === true,
  });
  const imports = useQuery({
    queryKey: ["library-imports"],
    queryFn: () => listLibraryImports(),
    enabled: caps?.databaseEnabled === true,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: LIBRARY_KEY });
  const activeMut = useMutation({
    mutationFn: (v: { id: number; active: boolean }) =>
      setLibraryItemActive({ data: v }),
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });
  const archivePrice = useMutation({
    mutationFn: (v: { id: number; archived: boolean }) =>
      archiveLibraryPrice({ data: v }),
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });
  const archiveLabor = useMutation({
    mutationFn: (v: { id: number; archived: boolean }) =>
      archiveLibraryLabor({ data: v }),
    onSuccess: invalidate,
    onError: (e) => toast.error(e.message),
  });
  const importMut = useMutation({
    mutationFn: async (file: File) => {
      const base64 = await readAsBase64(file);
      const saved = await uploadAuditFile({
        data: {
          projectId: null,
          filename: file.name,
          type: "audit",
          base64,
          mimeType: file.type || "application/octet-stream",
          purpose: "rate_source",
        },
      });
      return stageLibraryImport({ data: { fileId: saved.id } });
    },
    onSuccess: (r) => {
      toast.success(
        `${r.lines} rows read — review them before anything is added.`,
      );
      qc.invalidateQueries({ queryKey: ["library-imports"] });
      navigate({
        to: "/library/import/$importId",
        params: { importId: String(r.importId) },
      });
    },
    onError: (e) => toast.error(e.message),
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (lib.data ?? []).filter((i) => {
      if (category && i.category !== category) return false;
      if (discipline && i.discipline !== discipline) return false;
      if (!q) return true;
      return [
        i.code,
        i.description,
        i.manufacturer,
        i.model,
        i.material,
        i.size,
        i.ratings,
        ...i.aliases,
      ]
        .filter(Boolean)
        .some((s) => String(s).toLowerCase().includes(q));
    });
  }, [lib.data, search, category, discipline]);

  const openImports = (imports.data ?? []).filter((i) => i.status === "review");

  if (capsLoading) return <Skeleton className="h-64 w-full" />;
  if (!caps?.databaseEnabled)
    return (
      <p className="text-sm text-muted-foreground">Database not configured.</p>
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Equipment library
          </h1>
          <p className="text-sm text-muted-foreground">
            Shared prices and installation times used to cost drawing takeoffs.
            Changing a record here never reprices an existing estimate.
          </p>
        </div>
        <div className="flex gap-2">
          <input
            ref={fileInput}
            type="file"
            hidden
            accept=".xlsx,.xls,.ods"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) importMut.mutate(f);
            }}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={importMut.isPending}
            onClick={() => fileInput.current?.click()}
          >
            {importMut.isPending ? (
              <IconLoader2 className="size-4 animate-spin" />
            ) : (
              <IconUpload className="size-4" />
            )}
            Import estimate workbook
          </Button>
          <Button size="sm" onClick={() => setEditItem("new")}>
            <IconPlus className="size-4" />
            Add item
          </Button>
        </div>
      </div>

      <Tabs
        value={view}
        onValueChange={(v) =>
          navigate({
            to:
              v === "prices" ? "/library/prices" : "/library/installation-time",
          })
        }
      >
        <TabsList>
          <TabsTrigger value="prices">
            Equipment &amp; Material Prices
          </TabsTrigger>
          <TabsTrigger value="labor">Installation Time</TabsTrigger>
        </TabsList>
      </Tabs>

      {openImports.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">
              Imports waiting for review
            </CardTitle>
            <CardDescription>
              Nothing from these workbooks is used until you review and apply
              it.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {openImports.map((i) => (
              <div
                key={i.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="flex items-center gap-2">
                  <IconFileSpreadsheet className="size-4 text-muted-foreground" />
                  {i.filename}
                  <span className="text-xs text-muted-foreground">
                    {i.lines} rows · {new Date(i.createdAt).toLocaleString()}
                  </span>
                </span>
                <Link
                  to="/library/import/$importId"
                  params={{ importId: String(i.id) }}
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                >
                  Review
                </Link>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {view === "labor" && <DisciplineRatesCard projectId={null} />}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <IconSearch className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder="Search description, model, alias, code…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <NativeSelect
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <NativeSelectOption value="">All categories</NativeSelectOption>
          {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
            <NativeSelectOption key={k} value={k}>
              {v}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          value={discipline}
          onChange={(e) => setDiscipline(e.target.value)}
        >
          <NativeSelectOption value="">All disciplines</NativeSelectOption>
          {DISCIPLINE_OPTIONS.map(([k, v]) => (
            <NativeSelectOption key={k} value={k}>
              {v}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch
            id="library-show-archived"
            checked={showArchived}
            onCheckedChange={setShowArchived}
          />
          <label htmlFor="library-show-archived">Show archived</label>
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {lib.isLoading ? (
            <div className="flex flex-col gap-3 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-3/4" />
            </div>
          ) : rows.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  {lib.data?.length ? "No items match" : "The library is empty"}
                </EmptyTitle>
                <EmptyDescription>
                  {lib.data?.length
                    ? "Try a different search or filter."
                    : "Add items one by one, or import an estimate workbook and review its rows."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-28">Code</TableHead>
                  <TableHead>Item</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Unit</TableHead>
                  {view === "prices" ? (
                    <>
                      <TableHead className="text-right">Unit cost</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Supplier · date</TableHead>
                    </>
                  ) : (
                    <>
                      <TableHead>Task / method</TableHead>
                      <TableHead className="text-right">Hours / unit</TableHead>
                      <TableHead>Status</TableHead>
                    </>
                  )}
                  <TableHead>Source</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.flatMap((item) => {
                  const records = view === "prices" ? item.prices : item.labor;
                  const head = (
                    <>
                      <TableCell className="text-xs text-muted-foreground">
                        {item.code}
                      </TableCell>
                      <TableCell>
                        <div className="font-medium">{item.description}</div>
                        <div className="text-xs text-muted-foreground">
                          {[
                            item.manufacturer,
                            item.model,
                            item.material,
                            item.size,
                            item.ratings,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                          {!item.active && " · archived"}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">
                        {CATEGORY_LABEL[item.category]}
                      </TableCell>
                    </>
                  );
                  const itemActions = (
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          view === "prices"
                            ? setPriceFor({ item })
                            : setLaborFor({ item })
                        }
                      >
                        <IconPlus className="size-4" />
                        {view === "prices" ? "Price" : "Time"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Edit item"
                        onClick={() => setEditItem(item)}
                      >
                        <IconPencil className="size-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        title={item.active ? "Archive item" : "Restore item"}
                        onClick={() =>
                          activeMut.mutate({
                            id: item.id,
                            active: !item.active,
                          })
                        }
                      >
                        {item.active ? (
                          <IconArchive className="size-4" />
                        ) : (
                          <IconArchiveOff className="size-4" />
                        )}
                      </Button>
                    </div>
                  );
                  if (records.length === 0)
                    return [
                      <TableRow key={`i${item.id}`}>
                        {head}
                        <TableCell>{item.unit}</TableCell>
                        <TableCell
                          colSpan={3}
                          className="text-sm text-muted-foreground"
                        >
                          {view === "prices"
                            ? "No price — unknown"
                            : "No installation time — unknown"}
                        </TableCell>
                        <TableCell />
                        <TableCell>{itemActions}</TableCell>
                      </TableRow>,
                    ];
                  return records.map((r, idx) => (
                    <TableRow
                      key={`i${item.id}r${r.id}`}
                      className={r.archived ? "opacity-60" : undefined}
                    >
                      {idx === 0 ? head : <TableCell colSpan={3} />}
                      <TableCell>{r.unit}</TableCell>
                      {view === "prices" && "unitCost" in r ? (
                        <>
                          <TableCell className="text-right tabular-nums">
                            {money(r.unitCost)}
                          </TableCell>
                          <TableCell>
                            <Badge variant={PRICE_BADGE[r.status]}>
                              {r.status.replace("_", " ")}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {[r.supplier, r.effectiveDate]
                              .filter(Boolean)
                              .join(" · ") || "—"}
                          </TableCell>
                        </>
                      ) : "hoursPerUnit" in r ? (
                        <>
                          <TableCell className="text-sm">
                            {r.task}
                            {r.method && (
                              <span className="text-xs text-muted-foreground">
                                {" "}
                                · {r.method}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {hours(r.hoursPerUnit)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                r.status === "approved"
                                  ? "default"
                                  : "secondary"
                              }
                            >
                              {r.status}
                            </Badge>
                          </TableCell>
                        </>
                      ) : null}
                      <TableCell
                        className="max-w-56 truncate text-xs text-muted-foreground"
                        title={r.sourceRef ?? r.source ?? ""}
                      >
                        {r.sourceRef ?? r.source ?? "—"}
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            title="Edit"
                            onClick={() =>
                              view === "prices"
                                ? setPriceFor({ item, priceId: r.id })
                                : setLaborFor({ item, laborId: r.id })
                            }
                          >
                            <IconPencil className="size-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            title={r.archived ? "Restore" : "Archive"}
                            onClick={() =>
                              (view === "prices"
                                ? archivePrice
                                : archiveLabor
                              ).mutate({ id: r.id, archived: !r.archived })
                            }
                          >
                            {r.archived ? (
                              <IconArchiveOff className="size-4" />
                            ) : (
                              <IconArchive className="size-4" />
                            )}
                          </Button>
                          {idx === 0 && itemActions}
                        </div>
                      </TableCell>
                    </TableRow>
                  ));
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {editItem && (
        <ItemDialog
          item={editItem === "new" ? null : editItem}
          onClose={() => setEditItem(null)}
        />
      )}
      {priceFor && (
        <PriceDialog
          item={priceFor.item}
          priceId={priceFor.priceId}
          onClose={() => setPriceFor(null)}
        />
      )}
      {laborFor && (
        <LaborDialog
          item={laborFor.item}
          laborId={laborFor.laborId}
          onClose={() => setLaborFor(null)}
        />
      )}
    </div>
  );
}
