/**
 * Library pricing for one drawing item, inside the Read drawings review.
 *
 * Shows the matched library item, unit material cost, labour-hours per unit,
 * the discipline's hourly rate and the resulting totals. Suggestions made by
 * the matcher are NOT used until the reviewer confirms them; unknown values
 * are shown as unknown, never as $0.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CatalogueSelection, ItemCandidate } from "@/lib/catalogue/match";
import {
  hoursToMinutes,
  lineCost,
  specAttributes,
  specConflicts,
  unitsMatch,
} from "@/lib/catalogue/match";
import type { CatalogueCategory } from "@/server/db/schema";
import type { TakeoffRowData } from "@/hooks/useTakeoff";
import {
  addRowToLibrary,
  type DisciplineRates,
  listLibrary,
  selectLibraryMatch,
} from "@/services/db/catalogueService";
import {
  CATEGORY_LABEL,
  hours,
  money,
  parseOptionalNumber,
} from "./library-format";

type StoredMatch = Partial<CatalogueSelection> & {
  confirmed?: boolean;
  candidates?: ItemCandidate[];
  priceIssue?: string | null;
  laborIssue?: string | null;
};

export function parseMatch(row: {
  catalogueMatch: string | null;
}): StoredMatch | null {
  if (!row.catalogueMatch) return null;
  try {
    return JSON.parse(row.catalogueMatch) as StoredMatch;
  } catch {
    return null;
  }
}

export function LibraryMatchCell({
  row,
  projectId,
  runId,
  rates,
  onChanged,
  disabled,
}: {
  row: TakeoffRowData;
  projectId: number;
  runId: number;
  rates: DisciplineRates | undefined;
  onChanged: () => Promise<unknown>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const m = parseMatch(row);
  const confirmMut = useMutation({
    mutationFn: () =>
      selectLibraryMatch({
        data: { projectId, runId, rowId: row.id, itemId: m?.itemId ?? null },
      }),
    onSuccess: () => onChanged(),
    onError: (e) => toast.error(e.message),
  });
  const rate = rates?.[row.tab]?.rate ?? null;

  if (row.rateStatus === "manual")
    return (
      <span className="text-xs text-muted-foreground">
        Rates entered by hand
      </span>
    );

  const unitCost = m?.price?.unitCost ?? null;
  const h = m?.labor?.hoursPerUnit ?? null;
  const cost = lineCost(row.qty, unitCost, h, rate);

  return (
    <div className="flex flex-col gap-1 text-xs">
      {m?.itemId !== undefined && m.code ? (
        <>
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant={m.confirmed ? "default" : "outline"}>
              {m.confirmed ? m.code : `Suggested ${m.code}`}
            </Badge>
            {m.scope === "project" && (
              <Badge variant="secondary">Project only</Badge>
            )}
          </div>
          <span className="line-clamp-1 text-muted-foreground">
            {m.description}
          </span>
          <span className="tabular-nums">
            {money(unitCost)} / {row.unit}
            {m.price?.status === "approved"
              ? ""
              : m.price
                ? ` (${m.price.status})`
                : ""}{" "}
            ·{" "}
            {h === null
              ? "install time unknown"
              : `${hours(h)} (${hoursToMinutes(h)} min)`}
          </span>
          {m.confirmed && (
            <span className="tabular-nums text-muted-foreground">
              Material {money(cost.materialTotal)} · {cost.laborHours ?? "?"} h
              × ${rate ?? "?"}/h = {money(cost.laborCost)}
            </span>
          )}
          {!m.price && (
            <span className="text-destructive">
              {m.priceIssue ?? "Material price unknown"}
            </span>
          )}
          {!m.labor && (
            <span className="text-destructive">
              {m.laborIssue ?? "Installation time unknown"}
            </span>
          )}
        </>
      ) : m ? (
        <span className="text-muted-foreground">
          {m.candidates?.length
            ? `${m.candidates.length} possible library items — choose one`
            : "Not in library — prices unknown"}
        </span>
      ) : (
        <span className="text-muted-foreground">Not matched yet</span>
      )}
      <div className="flex gap-1">
        {m?.code && !m.confirmed && (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || confirmMut.isPending}
            onClick={() => confirmMut.mutate()}
          >
            Confirm
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || !!row.sheetRowId}
          onClick={() => setOpen(true)}
        >
          {m?.code ? "Change" : "Choose…"}
        </Button>
      </div>
      {open && (
        <ChooseDialog
          row={row}
          match={m}
          projectId={projectId}
          runId={runId}
          onClose={() => setOpen(false)}
          onChanged={async () => {
            await onChanged();
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function ChooseDialog({
  row,
  match,
  projectId,
  runId,
  onClose,
  onChanged,
}: {
  row: TakeoffRowData;
  match: StoredMatch | null;
  projectId: number;
  runId: number;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const lib = useQuery({
    queryKey: ["equipment-library", false],
    queryFn: () => listLibrary({ data: {} }),
  });
  const [search, setSearch] = useState(row.description);
  const [itemId, setItemId] = useState<number | null>(
    match?.itemId && match.itemId > 0 ? match.itemId : null,
  );
  const [priceId, setPriceId] = useState<string>("");
  const [laborId, setLaborId] = useState<string>("");
  const [nf, setNf] = useState({
    unitCost: "",
    hours: "",
    category: "other" as CatalogueCategory,
  });

  const rowAttrs = specAttributes(
    [row.description, row.manufacturer, row.model, row.spec]
      .filter(Boolean)
      .join(" "),
  );
  const list = useMemo(() => {
    const q = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const cand = new Set((match?.candidates ?? []).map((c) => c.itemId));
    return (lib.data ?? [])
      .map((i) => ({
        item: i,
        conflicts: specConflicts(
          rowAttrs,
          specAttributes(
            [
              i.description,
              i.manufacturer,
              i.model,
              i.material,
              i.size,
              i.ratings,
            ]
              .filter(Boolean)
              .join(" "),
          ),
        ),
        unitOk: unitsMatch(i.unit, row.unit),
        hit: cand.has(i.id)
          ? 2
          : q.filter((w) =>
              [i.code, i.description, i.model, ...i.aliases]
                .join(" ")
                .toLowerCase()
                .includes(w),
            ).length / Math.max(1, q.length),
      }))
      .filter((x) => x.hit > 0.3)
      .sort((a, b) => b.hit - a.hit)
      .slice(0, 12);
  }, [lib.data, search, match, row.unit, rowAttrs]);
  const chosen = lib.data?.find((i) => i.id === itemId);

  const select = useMutation({
    mutationFn: () =>
      selectLibraryMatch({
        data: {
          projectId,
          runId,
          rowId: row.id,
          itemId,
          priceId:
            priceId === ""
              ? undefined
              : priceId === "none"
                ? null
                : Number(priceId),
          laborId:
            laborId === ""
              ? undefined
              : laborId === "none"
                ? null
                : Number(laborId),
        },
      }),
    onSuccess: onChanged,
    onError: (e) => toast.error(e.message),
  });
  const create = useMutation({
    mutationFn: (scope: "library" | "project") => {
      const unitCost = parseOptionalNumber(nf.unitCost);
      const h = parseOptionalNumber(nf.hours);
      if (
        (unitCost !== null && Number.isNaN(unitCost)) ||
        (h !== null && Number.isNaN(h))
      )
        throw new Error("Enter numbers, or leave a value blank if unknown.");
      return addRowToLibrary({
        data: {
          projectId,
          runId,
          rowId: row.id,
          scope,
          category: nf.category,
          unitCost,
          hoursPerUnit: h,
        },
      });
    },
    onSuccess: onChanged,
    onError: (e) => toast.error(e.message),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-screen overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Price this drawing item</DialogTitle>
          <DialogDescription>
            {row.description} · {row.qty ?? "?"} {row.unit} ·{" "}
            {row.dwg ?? "no sheet"}
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="library">
          <TabsList>
            <TabsTrigger value="library">From library</TabsTrigger>
            <TabsTrigger value="new">New item</TabsTrigger>
          </TabsList>
          <TabsContent value="library" className="flex flex-col gap-3 pt-3">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search the library"
            />
            <div className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border p-1">
              {list.length === 0 && (
                <p className="p-2 text-sm text-muted-foreground">
                  No library items found.
                </p>
              )}
              {list.map(({ item, conflicts, unitOk }) => {
                const blocked = conflicts.length > 0 || !unitOk;
                return (
                  <button
                    type="button"
                    key={item.id}
                    disabled={blocked}
                    onClick={() => {
                      setItemId(item.id);
                      setPriceId("");
                      setLaborId("");
                    }}
                    className={`flex flex-col items-start rounded px-2 py-1 text-left text-sm transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 ${itemId === item.id ? "bg-muted" : ""}`}
                  >
                    <span>
                      <span className="text-xs text-muted-foreground">
                        {item.code}
                      </span>{" "}
                      {item.description} ({item.unit})
                    </span>
                    {blocked && (
                      <span className="text-xs text-destructive">
                        {!unitOk ? `Unit ${item.unit} ≠ ${row.unit}` : ""}{" "}
                        {conflicts.join("; ")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {chosen && (
              <FieldGroup className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel>Material price</FieldLabel>
                  <NativeSelect
                    className="w-full"
                    value={priceId}
                    onChange={(e) => setPriceId(e.target.value)}
                  >
                    <NativeSelectOption value="">
                      Newest approved
                    </NativeSelectOption>
                    {chosen.prices
                      .filter(
                        (p) =>
                          p.status === "approved" &&
                          unitsMatch(p.unit, row.unit),
                      )
                      .map((p) => (
                        <NativeSelectOption key={p.id} value={String(p.id)}>
                          {money(p.unitCost)} / {p.unit} ·{" "}
                          {p.supplier ?? p.source ?? ""} {p.effectiveDate ?? ""}
                        </NativeSelectOption>
                      ))}
                    <NativeSelectOption value="none">
                      Leave unknown
                    </NativeSelectOption>
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel>Installation standard</FieldLabel>
                  <NativeSelect
                    className="w-full"
                    value={laborId}
                    onChange={(e) => setLaborId(e.target.value)}
                  >
                    <NativeSelectOption value="">
                      Only approved standard
                    </NativeSelectOption>
                    {chosen.labor
                      .filter(
                        (l) =>
                          l.status === "approved" &&
                          unitsMatch(l.unit, row.unit),
                      )
                      .map((l) => (
                        <NativeSelectOption key={l.id} value={String(l.id)}>
                          {l.task}
                          {l.method ? ` (${l.method})` : ""} ·{" "}
                          {hours(l.hoursPerUnit)}/{l.unit}
                        </NativeSelectOption>
                      ))}
                    <NativeSelectOption value="none">
                      Leave unknown
                    </NativeSelectOption>
                  </NativeSelect>
                </Field>
              </FieldGroup>
            )}
            <DialogFooter>
              {match && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    selectLibraryMatch({
                      data: { projectId, runId, rowId: row.id, itemId: null },
                    }).then(onChanged)
                  }
                >
                  Clear match
                </Button>
              )}
              <Button
                disabled={!itemId || select.isPending}
                onClick={() => select.mutate()}
              >
                Use this item
              </Button>
            </DialogFooter>
          </TabsContent>
          <TabsContent value="new" className="flex flex-col gap-3 pt-3">
            <FieldGroup className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel>Unit material cost (per {row.unit})</FieldLabel>
                <Input
                  inputMode="decimal"
                  value={nf.unitCost}
                  onChange={(e) =>
                    setNf((s) => ({ ...s, unitCost: e.target.value }))
                  }
                  placeholder="Blank = unknown"
                />
              </Field>
              <Field>
                <FieldLabel>Labour-hours per {row.unit}</FieldLabel>
                <Input
                  inputMode="decimal"
                  value={nf.hours}
                  onChange={(e) =>
                    setNf((s) => ({ ...s, hours: e.target.value }))
                  }
                  placeholder="Blank = unknown"
                />
                <FieldDescription>
                  Hours, not minutes — e.g. 0.029
                </FieldDescription>
              </Field>
              <Field className="col-span-2">
                <FieldLabel>Category</FieldLabel>
                <NativeSelect
                  className="w-full"
                  value={nf.category}
                  onChange={(e) =>
                    setNf((s) => ({
                      ...s,
                      category: e.target.value as CatalogueCategory,
                    }))
                  }
                >
                  {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                    <NativeSelectOption key={k} value={k}>
                      {v}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={create.isPending}
                onClick={() => create.mutate("project")}
              >
                Use for this project only
              </Button>
              <Button
                disabled={create.isPending}
                onClick={() => create.mutate("library")}
              >
                Add to library and use
              </Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
