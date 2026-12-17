/**
 * The selected estimate row: its source evidence, editable values, rate
 * candidates, feeder inputs and correction history. Evidence entries open the
 * source sheet in the drawing viewer.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconCheck,
  IconCut,
  IconDeviceFloppy,
  IconRotate,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import {
  type TakeoffRowData,
  type TakeoffWorkspace,
  useInvalidateTakeoff,
} from "@/hooks/useTakeoff";
import type { FeederCalc, LengthBasis } from "@/lib/takeoff/quantities";
import type { CatalogueCandidate } from "@/lib/takeoff/catalogueRates";
import { editionLabel } from "@/lib/takeoff/catalogueRates";
import type { RateCandidate } from "@/lib/takeoff/rates";
import {
  QTY_BASES,
  QTY_BASIS_LABEL,
  REVIEW_REASON_LABEL,
  type ReviewReason,
  TAKEOFF_UNITS,
} from "@/lib/takeoff/types";
import {
  chooseCatalogueRate,
  chooseTakeoffRate,
  getRunCatalogueEditions,
  reviewTakeoffRows,
  splitTakeoffRow,
  updateFeeder,
  updateTakeoffRow,
} from "@/services/db/takeoffService";

/** Blank → null (unknown). Never turns blank into 0. */
function parseNullable(v: string): number | null | "invalid" {
  const t = v.trim();
  if (t === "") return null;
  const n = Number(t.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : "invalid";
}
const show = (n: number | null) => (n === null ? "" : String(n));

export function TakeoffRowPanel({
  ws,
  row,
  projectId,
  onOpenSheet,
}: {
  ws: TakeoffWorkspace;
  row: TakeoffRowData;
  projectId: number;
  onOpenSheet: (sheetId: number, locator: string | null) => void;
}) {
  const invalidate = useInvalidateTakeoff(projectId, ws.run.id);
  const runId = ws.run.id;
  const [form, setForm] = useState({
    description: row.description,
    qty: show(row.qty),
    unit: row.unit,
    qtyBasis: row.qtyBasis,
    materialRate: show(row.materialRate),
    laborHours: show(row.laborHours),
    spec: row.spec ?? "",
    assumptions: row.assumptions ?? "",
  });
  useEffect(() => {
    setForm({
      description: row.description,
      qty: show(row.qty),
      unit: row.unit,
      qtyBasis: row.qtyBasis,
      materialRate: show(row.materialRate),
      laborHours: show(row.laborHours),
      spec: row.spec ?? "",
      assumptions: row.assumptions ?? "",
    });
  }, [row]);

  const onErr = (e: unknown) =>
    toast.error(e instanceof Error ? e.message : "Could not save");
  const save = useMutation({
    mutationFn: () => {
      const qty = parseNullable(form.qty);
      const mr = parseNullable(form.materialRate);
      const lh = parseNullable(form.laborHours);
      if (qty === "invalid" || mr === "invalid" || lh === "invalid")
        throw new Error("Numbers must be non-negative, or blank for unknown.");
      const patch: Record<string, unknown> = {};
      if (form.description !== row.description)
        patch.description = form.description;
      if (qty !== row.qty) patch.qty = qty;
      if (form.unit !== row.unit) patch.unit = form.unit;
      if (form.qtyBasis !== row.qtyBasis) patch.qtyBasis = form.qtyBasis;
      if (mr !== row.materialRate) patch.materialRate = mr;
      if (lh !== row.laborHours) patch.laborHours = lh;
      if (form.spec !== (row.spec ?? "")) patch.spec = form.spec || null;
      if (form.assumptions !== (row.assumptions ?? ""))
        patch.assumptions = form.assumptions || null;
      return updateTakeoffRow({
        data: { projectId, runId, rowId: row.id, patch },
      });
    },
    onSuccess: () => {
      toast.success("Saved — original extraction kept");
      invalidate();
    },
    onError: onErr,
  });
  const review = useMutation({
    mutationFn: (action: "accept" | "reject" | "reopen") =>
      reviewTakeoffRows({
        data: { projectId, runId, rowIds: [row.id], action },
      }),
    onSuccess: invalidate,
    onError: onErr,
  });
  const choose = useMutation({
    mutationFn: (rateId: number) =>
      chooseTakeoffRate({ data: { projectId, runId, rowId: row.id, rateId } }),
    onSuccess: invalidate,
    onError: onErr,
  });

  const usesCatalogue = ws.run.rateSource === "catalogue";
  const queryClient = useQueryClient();
  const editionsKey = ["takeoff-catalogue-editions", projectId, runId];
  const editions = useQuery({
    queryKey: editionsKey,
    queryFn: () => getRunCatalogueEditions({ data: { projectId, runId } }),
    enabled: usesCatalogue,
  });
  const chooseCatalogue = useMutation({
    mutationFn: (catalogueItemId: number) =>
      chooseCatalogueRate({
        data: { projectId, runId, rowId: row.id, catalogueItemId },
      }),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: editionsKey });
    },
    onError: onErr,
  });

  const evidence = ws.detections.filter((d) => d.rowId === row.id);
  const excluded = ws.detections.filter(
    (d) =>
      !d.rowId &&
      d.excludedReason &&
      row.rowKey.startsWith(`${d.discipline}|${d.symbolKey}|`),
  );
  const sheetById = new Map(ws.sheets.map((s) => [s.id, s]));
  const reasons = JSON.parse(row.reviewReasons) as ReviewReason[];
  const candidates = JSON.parse(row.rateCandidates) as RateCandidate[];
  const history = ws.corrections.filter((c) => c.rowId === row.id);
  const original = JSON.parse(row.original) as {
    qty?: number | null;
    description?: string;
    materialRate?: number | null;
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{row.reviewStatus}</Badge>
        <Badge variant="secondary">
          {QTY_BASIS_LABEL[row.qtyBasis as keyof typeof QTY_BASIS_LABEL] ??
            row.qtyBasis}
        </Badge>
        {row.changeKind && row.changeKind !== "unchanged" && (
          <Badge>{row.changeKind} since previous revision</Badge>
        )}
        <div className="ml-auto flex gap-1">
          <Button
            size="sm"
            onClick={() => review.mutate("accept")}
            disabled={review.isPending}
          >
            <IconCheck className="size-4" /> Accept
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => review.mutate("reject")}
            disabled={review.isPending}
          >
            <IconX className="size-4" /> Reject
          </Button>
          {row.reviewStatus !== "proposed" && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => review.mutate("reopen")}
            >
              <IconRotate className="size-4" /> Reopen
            </Button>
          )}
        </div>
      </div>

      {reasons.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-destructive/40 p-2">
          {reasons.map((r) => (
            <p key={r} className="text-xs">
              {REVIEW_REASON_LABEL[r] ?? r}
            </p>
          ))}
        </div>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Source evidence</h3>
        {row.calcText && (
          <p className="text-xs text-muted-foreground">How: {row.calcText}</p>
        )}
        {evidence.length === 0 && (
          <p className="text-xs text-muted-foreground">
            No plan detections — this row is{" "}
            {row.calc
              ? "calculated from feeder inputs"
              : row.qtyBasis === "reference"
                ? "a provisional allowance from the reference estimate"
                : "manually entered"}
            .
          </p>
        )}
        {evidence.map((d) => {
          const s = sheetById.get(d.sheetId);
          return (
            <button
              type="button"
              key={d.id}
              onClick={() => onOpenSheet(d.sheetId, d.locator)}
              className="flex items-start justify-between gap-2 rounded-md border p-2 text-left text-xs transition-colors hover:bg-muted"
            >
              <span>
                <span className="font-medium">
                  {s?.sheetLabel ?? `page ${s?.pageNumber}`}
                </span>{" "}
                · p{s?.pageNumber} · {d.region ?? "region not named"} · tag{" "}
                {d.tag}
                {d.note ? ` · ${d.note}` : ""}
                {!d.locator && (
                  <span className="text-muted-foreground">
                    {" "}
                    · page-level only
                  </span>
                )}
              </span>
              <span className="shrink-0 font-medium">
                {d.qty === null ? "unknown" : d.qty}
              </span>
            </button>
          );
        })}
        {excluded.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary>{excluded.length} sighting(s) not counted</summary>
            {excluded.map((d) => (
              <p key={d.id}>
                {sheetById.get(d.sheetId)?.sheetLabel ?? "?"} · {d.region}:{" "}
                {d.excludedReason}
              </p>
            ))}
          </details>
        )}
      </section>

      <FieldGroup>
        <Field>
          <FieldLabel>Description</FieldLabel>
          <Input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field>
            <FieldLabel>Quantity</FieldLabel>
            <Input
              inputMode="decimal"
              placeholder="Unknown"
              value={form.qty}
              onChange={(e) => setForm({ ...form, qty: e.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel>Unit</FieldLabel>
            <NativeSelect
              className="w-full"
              value={form.unit}
              onChange={(e) => setForm({ ...form, unit: e.target.value })}
            >
              {TAKEOFF_UNITS.map((u) => (
                <NativeSelectOption key={u} value={u}>
                  {u}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>Basis</FieldLabel>
            <NativeSelect
              className="w-full"
              value={form.qtyBasis}
              onChange={(e) => setForm({ ...form, qtyBasis: e.target.value })}
            >
              {QTY_BASES.map((b) => (
                <NativeSelectOption key={b} value={b}>
                  {QTY_BASIS_LABEL[b]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field>
            <FieldLabel>Material $/unit</FieldLabel>
            <Input
              inputMode="decimal"
              placeholder="No rate"
              value={form.materialRate}
              onChange={(e) =>
                setForm({ ...form, materialRate: e.target.value })
              }
            />
          </Field>
          <Field>
            <FieldLabel>Labour hours/unit</FieldLabel>
            <Input
              inputMode="decimal"
              placeholder="No rate"
              value={form.laborHours}
              onChange={(e) => setForm({ ...form, laborHours: e.target.value })}
            />
          </Field>
        </div>
        <FieldDescription>
          Blank means unknown — it is never priced as zero. Rate source:{" "}
          {row.rateSource ?? "none"}.
        </FieldDescription>
        <Field>
          <FieldLabel>Specification</FieldLabel>
          <Input
            value={form.spec}
            onChange={(e) => setForm({ ...form, spec: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel>Assumptions</FieldLabel>
          <Textarea
            rows={2}
            value={form.assumptions}
            onChange={(e) => setForm({ ...form, assumptions: e.target.value })}
          />
        </Field>
        <div className="flex gap-2">
          <Button
            size="sm"
            onClick={() => save.mutate()}
            disabled={save.isPending}
          >
            <IconDeviceFloppy className="size-4" /> Save changes
          </Button>
          <SplitButton
            row={row}
            projectId={projectId}
            runId={runId}
            onDone={invalidate}
          />
        </div>
      </FieldGroup>

      {row.calc && (
        <FeederEditor
          row={row}
          projectId={projectId}
          runId={runId}
          onDone={invalidate}
        />
      )}

      {usesCatalogue && (editions.data?.editions.length ?? 0) > 1 && (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
          Mixed editions: the chosen catalogue rates in this takeoff come from{" "}
          {editions.data?.editions.join(", ")}. Check that this is intended.
        </p>
      )}

      {usesCatalogue && candidates.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Rate catalogue candidates</h3>
          <p className="text-xs text-muted-foreground">
            Historical or sample estimating inputs, not supplier quotes. Rates
            are per one unit. Nothing is applied until you choose.
          </p>
          {(candidates as CatalogueCandidate[]).map((c) => (
            <div
              key={c.rateId}
              className="flex items-center justify-between gap-2 rounded-md border p-2 text-xs"
            >
              <span>
                {c.description} · {c.unit ?? "no unit"} · $
                {c.materialRate ?? "—"}/unit · {c.laborHours ?? "—"} h/unit{" "}
                {c.recommended && <Badge variant="secondary">best match</Badge>}{" "}
                {!c.unitCompatible && (
                  <Badge variant="destructive">unit differs</Badge>
                )}
                {c.catalogue && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    <Badge variant="outline">{c.catalogue.itemCode}</Badge>
                    <Badge variant="outline">
                      Edition {c.catalogue.editionYear ?? "unknown"}
                    </Badge>
                    <Badge variant="outline">
                      {c.catalogue.rateType ?? "unknown type"}
                    </Badge>
                    <Badge variant="outline">
                      {c.catalogue.sourceTitle ?? editionLabel(c.catalogue)}
                    </Badge>
                  </span>
                )}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={chooseCatalogue.isPending}
                onClick={() => chooseCatalogue.mutate(c.rateId)}
              >
                Use
              </Button>
            </div>
          ))}
        </section>
      )}

      {!usesCatalogue && candidates.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Rate candidates</h3>
          {candidates.map((c) => (
            <div
              key={c.rateId}
              className="flex items-center justify-between gap-2 rounded-md border p-2 text-xs"
            >
              <span>
                {c.description} · {c.unit ?? "no unit"} · $
                {c.materialRate ?? "—"} / {c.laborHours ?? "—"} h{" "}
                {!c.unitCompatible && (
                  <Badge variant="destructive">unit differs</Badge>
                )}
                <span className="block text-muted-foreground">
                  {c.sourceLabel}
                </span>
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => choose.mutate(c.rateId)}
              >
                Use
              </Button>
            </div>
          ))}
        </section>
      )}

      <section className="flex flex-col gap-1 text-xs text-muted-foreground">
        <h3 className="text-sm font-medium text-foreground">History</h3>
        <p>
          As extracted: {original.description ?? row.description} — qty{" "}
          {original.qty === undefined ? "n/a" : (original.qty ?? "unknown")}
        </p>
        {history.map((h) => (
          <p key={h.id}>
            {new Date(h.createdAt).toLocaleString()} · {h.userName ?? "?"} ·{" "}
            {h.action}
            {h.field
              ? ` ${h.field}: ${h.oldValue ?? "∅"} → ${h.newValue ?? "∅"}`
              : ""}
          </p>
        ))}
      </section>
    </div>
  );
}

function SplitButton({
  row,
  projectId,
  runId,
  onDone,
}: {
  row: TakeoffRowData;
  projectId: number;
  runId: number;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [parts, setParts] = useState([
    { key: 1, description: row.description, qty: "" },
    { key: 2, description: row.description, qty: "" },
  ]);
  const split = useMutation({
    mutationFn: () =>
      splitTakeoffRow({
        data: {
          projectId,
          runId,
          rowId: row.id,
          parts: parts.map((p) => {
            const q = parseNullable(p.qty);
            if (q === "invalid")
              throw new Error("Quantities must be non-negative or blank.");
            return { description: p.description, qty: q };
          }),
        },
      }),
    onSuccess: () => {
      setOpen(false);
      onDone();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not split"),
  });
  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <IconCut className="size-4" /> Split
      </Button>
    );
  return (
    <div className="flex w-full flex-col gap-2 rounded-md border p-2">
      {parts.map((p, i) => (
        <div key={p.key} className="flex gap-2">
          <Input
            value={p.description}
            onChange={(e) =>
              setParts(
                parts.map((x, j) =>
                  j === i ? { ...x, description: e.target.value } : x,
                ),
              )
            }
          />
          <Input
            className="w-24"
            placeholder="qty"
            value={p.qty}
            onChange={(e) =>
              setParts(
                parts.map((x, j) =>
                  j === i ? { ...x, qty: e.target.value } : x,
                ),
              )
            }
          />
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        Parts must add up to {row.qty ?? "the row's quantity"}.
      </p>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            setParts([
              ...parts,
              { key: Date.now(), description: row.description, qty: "" },
            ])
          }
        >
          Add part
        </Button>
        <Button
          size="sm"
          onClick={() => split.mutate()}
          disabled={split.isPending}
        >
          Split row
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function FeederEditor({
  row,
  projectId,
  runId,
  onDone,
}: {
  row: TakeoffRowData;
  projectId: number;
  runId: number;
  onDone: () => void;
}) {
  const calc = JSON.parse(row.calc as string) as FeederCalc;
  const [f, setF] = useState({
    sets: show(calc.sets),
    conductorsPerSet: show(calc.conductorsPerSet),
    groundsPerSet: show(calc.groundsPerSet),
    routeLengthFt: show(calc.routeLengthFt),
    lengthBasis: calc.lengthBasis,
    allowanceFt: String(calc.allowanceFt),
    allowanceNote: calc.allowanceNote ?? "",
    routeSheet: calc.route?.sheetLabel ?? "",
    routeScale: calc.route?.scaleLabel ?? "",
    routeVertices: (calc.route?.vertices ?? [])
      .map((v) => `${v.x},${v.y}`)
      .join("; "),
  });
  const save = useMutation({
    mutationFn: () => {
      const n = (v: string) => {
        const x = parseNullable(v);
        if (x === "invalid")
          throw new Error(
            "Feeder inputs must be non-negative numbers or blank.",
          );
        return x;
      };
      const route = n(f.routeLengthFt);
      // Drawn route: "x,y; x,y; …" in PDF points of the source sheet.
      const vertices = f.routeVertices
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const [x, y] = p.split(",").map((v) => Number(v.trim()));
          if (!Number.isFinite(x) || !Number.isFinite(y))
            throw new Error(`Route vertex "${p}" is not "x,y" in PDF points.`);
          return { x, y };
        });
      if (vertices.length && (vertices.length < 2 || !f.routeSheet.trim()))
        throw new Error(
          "A measured route needs a sheet and at least two vertices.",
        );
      return updateFeeder({
        data: {
          projectId,
          runId,
          rowId: row.id,
          calc: {
            ...calc,
            sets: n(f.sets),
            conductorsPerSet: n(f.conductorsPerSet),
            groundsPerSet: n(f.groundsPerSet),
            routeLengthFt: route,
            lengthBasis: route === null ? "unknown" : f.lengthBasis,
            allowanceFt: n(f.allowanceFt) ?? 0,
            allowanceNote: f.allowanceNote || null,
            route: vertices.length
              ? {
                  sheetLabel: f.routeSheet.trim(),
                  scaleLabel: f.routeScale.trim() || null,
                  vertices,
                }
              : null,
          },
        },
      });
    },
    onSuccess: onDone,
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save feeder"),
  });
  return (
    <section className="flex flex-col gap-2 rounded-md border p-3">
      <h3 className="text-sm font-medium">
        Feeder {calc.from ?? "?"} → {calc.to ?? "?"}
      </h3>
      <p className="text-xs text-muted-foreground">
        {calc.conductorSize ?? "size ?"} {calc.conductorMaterial ?? ""} · ground{" "}
        {calc.groundSize ?? "none stated"} · conduit {calc.conduitSize ?? "?"}{" "}
        {calc.conduitType ?? ""}
        {calc.sourceScaleNone &&
          " · source sheet is “Scale: None” — length cannot be measured from it"}
      </p>
      <div className="grid grid-cols-3 gap-2">
        <Field>
          <FieldLabel>Parallel sets</FieldLabel>
          <Input
            value={f.sets}
            onChange={(e) => setF({ ...f, sets: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel>Conductors/set</FieldLabel>
          <Input
            value={f.conductorsPerSet}
            onChange={(e) => setF({ ...f, conductorsPerSet: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel>Grounds/set</FieldLabel>
          <Input
            value={f.groundsPerSet}
            onChange={(e) => setF({ ...f, groundsPerSet: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel>Route length (ft)</FieldLabel>
          <Input
            placeholder="Unknown"
            value={f.routeLengthFt}
            onChange={(e) => setF({ ...f, routeLengthFt: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel>Length basis</FieldLabel>
          <NativeSelect
            className="w-full"
            value={f.lengthBasis}
            onChange={(e) =>
              setF({ ...f, lengthBasis: e.target.value as LengthBasis })
            }
          >
            <NativeSelectOption value="stated">
              Stated on drawing
            </NativeSelectOption>
            <NativeSelectOption
              value="measured"
              disabled={calc.sourceScaleNone}
            >
              Measured (calibrated)
            </NativeSelectOption>
            <NativeSelectOption value="assumed">
              Assumed — routing not shown
            </NativeSelectOption>
            <NativeSelectOption value="unknown">Unknown</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel>Allowance (ft)</FieldLabel>
          <Input
            value={f.allowanceFt}
            onChange={(e) => setF({ ...f, allowanceFt: e.target.value })}
          />
        </Field>
      </div>
      <Field>
        <FieldLabel>Allowance reason</FieldLabel>
        <Input
          placeholder="e.g. 2 × 10 ft vertical rises"
          value={f.allowanceNote}
          onChange={(e) => setF({ ...f, allowanceNote: e.target.value })}
        />
      </Field>
      <div className="grid grid-cols-3 gap-2">
        <Field>
          <FieldLabel>Route sheet</FieldLabel>
          <Input
            placeholder="e.g. AMS-E311"
            value={f.routeSheet}
            onChange={(e) => setF({ ...f, routeSheet: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel>View scale</FieldLabel>
          <Input
            placeholder='e.g. 1/8" = 1&apos;-0"'
            value={f.routeScale}
            onChange={(e) => setF({ ...f, routeScale: e.target.value })}
          />
        </Field>
        <Field className="col-span-3">
          <FieldLabel>Route vertices (PDF points, x,y; x,y; …)</FieldLabel>
          <Input
            placeholder="100,200; 820,200; 820,640"
            value={f.routeVertices}
            onChange={(e) => setF({ ...f, routeVertices: e.target.value })}
          />
        </Field>
      </div>
      {calc.route?.why && (
        <p className="text-xs text-muted-foreground">
          Measured route evidence: {calc.route.why}
          {calc.route.feet === null
            ? " — length unresolved"
            : ` → ${calc.route.feet} ft`}
        </p>
      )}
      <FieldDescription>
        Conductor LF = sets × conductors × (route + allowance); conduit LF =
        sets × (route + allowance). A drawn route is measured under that sheet's
        scale; NTS or unknown scale stays unresolved.
      </FieldDescription>
      <Button
        size="sm"
        className="self-start"
        onClick={() => save.mutate()}
        disabled={save.isPending}
      >
        Recalculate feeder
      </Button>
    </section>
  );
}
