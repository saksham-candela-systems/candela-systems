import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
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
import { Textarea } from "@/components/ui/textarea";
import type {
  CatalogueCategory,
  CatalogueLaborStatus,
  CataloguePriceStatus,
} from "@/server/db/schema";
import type { Discipline } from "@/lib/takeoff/types";
import { hoursToMinutes } from "@/lib/catalogue/match";
import {
  type LibraryRow,
  saveLibraryItem,
  saveLibraryLabor,
  saveLibraryPrice,
} from "@/services/db/catalogueService";
import {
  CATEGORY_LABEL,
  DISCIPLINE_OPTIONS,
  parseOptionalNumber,
} from "./library-format";

const LIBRARY_KEY = ["equipment-library"];
const UNITS = ["EA", "LF", "SF", "CY", "LS", "C", "M"];

function useSave<T>(fn: (v: T) => Promise<unknown>, onClose: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: LIBRARY_KEY });
      toast.success("Saved");
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
}

function UnitSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <NativeSelect
      className="w-full"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {[...new Set([...UNITS, value])].map((u) => (
        <NativeSelectOption key={u} value={u}>
          {u}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

export function ItemDialog({
  item,
  onClose,
}: {
  item: LibraryRow | null;
  onClose: () => void;
}) {
  const [f, setF] = useState({
    description: item?.description ?? "",
    category: (item?.category ?? "other") as CatalogueCategory,
    discipline: (item?.discipline ?? "electrical") as string,
    manufacturer: item?.manufacturer ?? "",
    model: item?.model ?? "",
    material: item?.material ?? "",
    size: item?.size ?? "",
    ratings: item?.ratings ?? "",
    unit: item?.unit ?? "EA",
    aliases: (item?.aliases ?? []).join("\n"),
    notes: item?.notes ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((p) => ({ ...p, [k]: e.target.value }));
  const save = useSave(
    () =>
      saveLibraryItem({
        data: {
          id: item?.id,
          ...f,
          discipline: (f.discipline || null) as Discipline | null,
          aliases: f.aliases.split("\n"),
        },
      }),
    onClose,
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-screen overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {item ? `Edit ${item.code}` : "Add library item"}
          </DialogTitle>
          <DialogDescription>
            Specification fields are used to stop incompatible matches — e.g.
            copper vs aluminium, a different size or rating, weatherproof vs
            indoor, emergency vs standard.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup className="grid grid-cols-2 gap-3">
          <Field className="col-span-2">
            <FieldLabel>Description</FieldLabel>
            <Input
              value={f.description}
              onChange={set("description")}
              placeholder="e.g. 2#12 AWG MC Cable"
            />
          </Field>
          <Field>
            <FieldLabel>Category</FieldLabel>
            <NativeSelect
              className="w-full"
              value={f.category}
              onChange={set("category")}
            >
              {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                <NativeSelectOption key={k} value={k}>
                  {v}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>Discipline</FieldLabel>
            <NativeSelect
              className="w-full"
              value={f.discipline}
              onChange={set("discipline")}
            >
              <NativeSelectOption value="">Any</NativeSelectOption>
              {DISCIPLINE_OPTIONS.map(([k, v]) => (
                <NativeSelectOption key={k} value={k}>
                  {v}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>Manufacturer</FieldLabel>
            <Input value={f.manufacturer} onChange={set("manufacturer")} />
          </Field>
          <Field>
            <FieldLabel>Model</FieldLabel>
            <Input value={f.model} onChange={set("model")} />
          </Field>
          <Field>
            <FieldLabel>Material</FieldLabel>
            <Input
              value={f.material}
              onChange={set("material")}
              placeholder="e.g. Copper, Aluminium, EMT"
            />
          </Field>
          <Field>
            <FieldLabel>Size</FieldLabel>
            <Input
              value={f.size}
              onChange={set("size")}
              placeholder='e.g. #12 AWG, 3/4"'
            />
          </Field>
          <Field>
            <FieldLabel>Ratings</FieldLabel>
            <Input
              value={f.ratings}
              onChange={set("ratings")}
              placeholder="e.g. 20A 1P, 120V, WP, Emergency"
            />
          </Field>
          <Field>
            <FieldLabel>Unit</FieldLabel>
            <UnitSelect
              value={f.unit}
              onChange={(unit) => setF((p) => ({ ...p, unit }))}
            />
          </Field>
          <Field className="col-span-2">
            <FieldLabel>Aliases</FieldLabel>
            <Textarea
              rows={2}
              value={f.aliases}
              onChange={set("aliases")}
              placeholder="One per line — other names this item appears under"
            />
          </Field>
          <Field className="col-span-2">
            <FieldLabel>Notes</FieldLabel>
            <Input value={f.notes} onChange={set("notes")} />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(undefined)}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PriceDialog({
  item,
  priceId,
  onClose,
}: {
  item: LibraryRow;
  priceId?: number;
  onClose: () => void;
}) {
  const p = item.prices.find((x) => x.id === priceId);
  const [f, setF] = useState({
    unit: p?.unit ?? item.unit,
    unitCost:
      p?.unitCost === null || p?.unitCost === undefined
        ? ""
        : String(p.unitCost),
    supplier: p?.supplier ?? "",
    effectiveDate: p?.effectiveDate ?? new Date().toISOString().slice(0, 10),
    source: p?.source ?? "",
    status: (p?.status ?? "approved") as CataloguePriceStatus,
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.value }));
  const save = useSave(() => {
    const unitCost = parseOptionalNumber(f.unitCost);
    if (unitCost !== null && Number.isNaN(unitCost))
      throw new Error("Unit cost must be a number.");
    return saveLibraryPrice({
      data: { id: priceId, itemId: item.id, ...f, unitCost },
    });
  }, onClose);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-screen overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {p ? "Edit material price" : "Add material price"}
          </DialogTitle>
          <DialogDescription>
            {item.code} · {item.description}
          </DialogDescription>
        </DialogHeader>
        <FieldGroup className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel>Unit cost (USD)</FieldLabel>
            <Input
              inputMode="decimal"
              value={f.unitCost}
              onChange={set("unitCost")}
              placeholder="Leave blank if unknown"
            />
            <FieldDescription>
              Blank = unknown. Type 0 only if it is genuinely free.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Per</FieldLabel>
            <UnitSelect
              value={f.unit}
              onChange={(unit) => setF((s) => ({ ...s, unit }))}
            />
          </Field>
          <Field>
            <FieldLabel>Status</FieldLabel>
            <NativeSelect
              className="w-full"
              value={f.status}
              onChange={set("status")}
            >
              <NativeSelectOption value="approved">Approved</NativeSelectOption>
              <NativeSelectOption value="provisional">
                Provisional
              </NativeSelectOption>
              <NativeSelectOption value="quote_required">
                Quote required
              </NativeSelectOption>
            </NativeSelect>
            <FieldDescription>
              Only approved prices fill estimates automatically.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Effective date</FieldLabel>
            <Input
              type="date"
              value={f.effectiveDate}
              onChange={set("effectiveDate")}
            />
          </Field>
          <Field>
            <FieldLabel>Supplier</FieldLabel>
            <Input value={f.supplier} onChange={set("supplier")} />
          </Field>
          <Field>
            <FieldLabel>Source</FieldLabel>
            <Input
              value={f.source}
              onChange={set("source")}
              placeholder="e.g. Supplier quote #123"
            />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(undefined)}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LaborDialog({
  item,
  laborId,
  onClose,
}: {
  item: LibraryRow;
  laborId?: number;
  onClose: () => void;
}) {
  const l = item.labor.find((x) => x.id === laborId);
  const [f, setF] = useState({
    task: l?.task ?? "Install",
    method: l?.method ?? "",
    unit: l?.unit ?? item.unit,
    hoursPerUnit:
      l?.hoursPerUnit === null || l?.hoursPerUnit === undefined
        ? ""
        : String(l.hoursPerUnit),
    effectiveDate: l?.effectiveDate ?? new Date().toISOString().slice(0, 10),
    source: l?.source ?? "",
    status: (l?.status ?? "approved") as CatalogueLaborStatus,
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((s) => ({ ...s, [k]: e.target.value }));
  const h = parseOptionalNumber(f.hoursPerUnit);
  const save = useSave(() => {
    if (h !== null && Number.isNaN(h))
      throw new Error("Hours per unit must be a number.");
    return saveLibraryLabor({
      data: { id: laborId, itemId: item.id, ...f, hoursPerUnit: h },
    });
  }, onClose);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-screen overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {l ? "Edit installation time" : "Add installation time"}
          </DialogTitle>
          <DialogDescription>
            {item.code} · {item.description}. Add a separate standard for each
            installation method or condition.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel>Task</FieldLabel>
            <Input value={f.task} onChange={set("task")} />
          </Field>
          <Field>
            <FieldLabel>Method / conditions</FieldLabel>
            <Input
              value={f.method}
              onChange={set("method")}
              placeholder="e.g. Exposed, above 12 ft"
            />
          </Field>
          <Field>
            <FieldLabel>Labour-hours per unit</FieldLabel>
            <Input
              inputMode="decimal"
              value={f.hoursPerUnit}
              onChange={set("hoursPerUnit")}
              placeholder="e.g. 0.029"
            />
            <FieldDescription>
              {h !== null && !Number.isNaN(h)
                ? `= ${hoursToMinutes(h)} minutes per unit`
                : "Blank = unknown"}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Per</FieldLabel>
            <UnitSelect
              value={f.unit}
              onChange={(unit) => setF((s) => ({ ...s, unit }))}
            />
          </Field>
          <Field>
            <FieldLabel>Status</FieldLabel>
            <NativeSelect
              className="w-full"
              value={f.status}
              onChange={set("status")}
            >
              <NativeSelectOption value="approved">Approved</NativeSelectOption>
              <NativeSelectOption value="provisional">
                Provisional
              </NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>Effective date</FieldLabel>
            <Input
              type="date"
              value={f.effectiveDate}
              onChange={set("effectiveDate")}
            />
          </Field>
          <Field className="col-span-2">
            <FieldLabel>Source</FieldLabel>
            <Input
              value={f.source}
              onChange={set("source")}
              placeholder="e.g. NECA manual, company standard"
            />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate(undefined)}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
