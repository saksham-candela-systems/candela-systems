/**
 * Supplier directory extras: historical supplier-list import (preview →
 * apply) and the company's per-package supplier preferences (rank order).
 * Imported notes are historical internal notes, never current quotes.
 */
import {
  IconArrowDown,
  IconArrowUp,
  IconDatabaseImport,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { PACKAGE_DEFS, PACKAGE_TYPES } from "@/lib/vendor/packages";
import {
  addPreference,
  applySupplierImport,
  listCompanyPreferences,
  previewSupplierImport,
  removePreference,
  reorderPreferences,
} from "@/services/db/companySupplierService";
import { listSuppliers } from "@/services/db/vendorService";

const rid = () => crypto.randomUUID().replace(/-/g, "");
const HIST = "historical internal note — not a current quote";

export function SupplierImportCard() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const preview = useQuery({
    queryKey: ["supplier-import-preview"],
    queryFn: () => previewSupplierImport(),
    enabled: open,
  });
  const apply = useMutation({
    mutationFn: () => applySupplierImport({ data: { requestId: rid() } }),
    onSuccess: (r) => {
      if (r.status === "applied")
        toast.success(
          `Imported: ${r.created} created, ${r.linked} linked, ${r.unchanged} unchanged, ${r.conflicts.length} conflicts.`,
        );
      else toast.info("This supplier list was already imported.");
      for (const k of ["suppliers", "company-prefs", "supplier-import-preview"])
        qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Import failed."),
  });
  const p = preview.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Historical supplier list</CardTitle>
        <CardDescription>
          Adds the suppliers Candela used on past bids and who gets each
          package's RFQ first. Existing suppliers are linked by name; their
          contacts are never overwritten. Sends nothing and creates no quotes.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {!open ? (
          <Button
            variant="outline"
            className="w-fit gap-1.5"
            onClick={() => setOpen(true)}
          >
            <IconDatabaseImport className="size-4" /> Preview import
          </Button>
        ) : preview.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : preview.error ? (
          <p className="text-destructive">
            {preview.error instanceof Error
              ? preview.error.message
              : "Could not preview."}
          </p>
        ) : p ? (
          <>
            <p>
              {p.suppliers.length} suppliers: {p.counts.created} new,{" "}
              {p.counts.linked} to link, {p.counts.unchanged} unchanged.{" "}
              {p.preferences.length} package preferences:{" "}
              {p.counts.preferences.created} new, {p.counts.preferences.updated}{" "}
              updated, {p.counts.preferences.unchanged} unchanged.
            </p>
            {p.emptyPackages.length > 0 && (
              <p className="text-xs text-muted-foreground">
                No supplier in the source for: {p.emptyPackages.join(", ")}.
              </p>
            )}
            {p.conflicts.map((c) => (
              <p key={c} className="text-xs text-amber-700">
                Conflict: {c}
              </p>
            ))}
            <p className="text-xs text-muted-foreground">
              Source company: {p.company} (provenance only).
            </p>
            {p.alreadyImported ? (
              <Badge variant="secondary" className="w-fit">
                Already imported
              </Badge>
            ) : (
              <Button
                className="w-fit"
                disabled={apply.isPending}
                onClick={() => apply.mutate()}
              >
                {apply.isPending ? "Importing…" : "Apply import"}
              </Button>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function CompanyPreferencesCard() {
  const qc = useQueryClient();
  const prefs = useQuery({
    queryKey: ["company-prefs"],
    queryFn: () => listCompanyPreferences({ data: {} }),
  });
  const sups = useQuery({
    queryKey: ["suppliers"],
    queryFn: () => listSuppliers(),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["company-prefs"] });
  const onError = (e: unknown) =>
    toast.error(e instanceof Error ? e.message : "Could not save.");
  const reorder = useMutation({
    mutationFn: (v: {
      packageType: string;
      order: { id: number; revision: number }[];
    }) => reorderPreferences({ data: { requestId: rid(), ...v } }),
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: (v: { id: number; revision: number }) =>
      removePreference({ data: { requestId: rid(), ...v } }),
    onSuccess: refresh,
    onError,
  });
  const add = useMutation({
    mutationFn: (v: {
      packageType: string;
      supplierId: number;
      note: string;
    }) => addPreference({ data: { requestId: rid(), ...v } }),
    onSuccess: refresh,
    onError,
  });
  const [adding, setAdding] = useState<
    Record<string, { s: string; n: string }>
  >({});

  return (
    <Card>
      <CardHeader>
        <CardTitle>Package supplier preferences</CardTitle>
        <CardDescription>
          Company order of who gets each package's RFQ (1 = first, the rest are
          alternates). A supplier selected on a project overrides this for that
          project.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {prefs.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          PACKAGE_TYPES.map((pt) => {
            const list = (prefs.data ?? []).filter((p) => p.packageType === pt);
            const move = (i: number, d: -1 | 1) => {
              const next = [...list];
              [next[i], next[i + d]] = [next[i + d], next[i]];
              reorder.mutate({
                packageType: pt,
                order: next.map((x) => ({ id: x.id, revision: x.revision })),
              });
            };
            const a = adding[pt] ?? { s: "", n: "" };
            return (
              <div key={pt}>
                <p className="font-medium">{PACKAGE_DEFS[pt].label}</p>
                {!list.length && (
                  <p className="text-xs text-muted-foreground">
                    No company preference.
                  </p>
                )}
                <ol className="flex flex-col gap-1">
                  {list.map((p, i) => (
                    <li
                      key={p.id}
                      className="flex items-start justify-between gap-2 rounded-md border p-2"
                    >
                      <div>
                        <span className="font-medium">
                          {i + 1}. {p.supplierName}
                        </span>{" "}
                        {i === 0 ? (
                          <Badge>preferred</Badge>
                        ) : (
                          <Badge variant="outline">alternate</Badge>
                        )}{" "}
                        {!p.contactComplete && (
                          <Badge variant="secondary">contact incomplete</Badge>
                        )}{" "}
                        {p.userEdited && (
                          <Badge variant="outline">edited</Badge>
                        )}
                        {p.note && (
                          <p className="text-xs text-muted-foreground">
                            {p.note}{" "}
                            {p.origin === "seed" && (
                              <span className="italic">({HIST})</span>
                            )}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Move up"
                          disabled={i === 0 || reorder.isPending}
                          onClick={() => move(i, -1)}
                        >
                          <IconArrowUp className="size-4" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Move down"
                          disabled={i === list.length - 1 || reorder.isPending}
                          onClick={() => move(i, 1)}
                        >
                          <IconArrowDown className="size-4" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label="Remove"
                          disabled={remove.isPending}
                          onClick={() =>
                            remove.mutate({ id: p.id, revision: p.revision })
                          }
                        >
                          <IconTrash className="size-4" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="mt-1 flex flex-wrap gap-1">
                  <NativeSelect
                    size="sm"
                    value={a.s}
                    onChange={(e) =>
                      setAdding((x) => ({
                        ...x,
                        [pt]: { ...a, s: e.target.value },
                      }))
                    }
                  >
                    <NativeSelectOption value="">
                      Add supplier…
                    </NativeSelectOption>
                    {(sups.data ?? [])
                      .filter((s) => !list.some((p) => p.supplierId === s.id))
                      .map((s) => (
                        <NativeSelectOption key={s.id} value={String(s.id)}>
                          {s.name}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                  <Input
                    className="h-8 max-w-xs"
                    placeholder="Note (optional)"
                    value={a.n}
                    onChange={(e) =>
                      setAdding((x) => ({
                        ...x,
                        [pt]: { ...a, n: e.target.value },
                      }))
                    }
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!a.s || add.isPending}
                    onClick={() => {
                      add.mutate({
                        packageType: pt,
                        supplierId: Number(a.s),
                        note: a.n,
                      });
                      setAdding((x) => ({ ...x, [pt]: { s: "", n: "" } }));
                    }}
                  >
                    Add
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
