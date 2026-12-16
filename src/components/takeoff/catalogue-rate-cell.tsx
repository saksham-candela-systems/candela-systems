import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { TakeoffRowData } from "@/hooks/useTakeoff";
import {
  type CatalogueCandidate,
  isCatalogueRateSource,
} from "@/lib/takeoff/catalogueRates";
import { chooseCatalogueRate } from "@/services/db/takeoffService";

function parseCandidates(raw: string | null | undefined): CatalogueCandidate[] {
  try {
    const list = JSON.parse(raw ?? "[]") as CatalogueCandidate[];
    return Array.isArray(list) ? list.filter((c) => c.catalogue) : [];
  } catch {
    return [];
  }
}

/** Compact rate-catalogue picker for one drawing row. */
export function CatalogueRateCell({
  row,
  projectId,
  runId,
  onChanged,
  disabled,
}: {
  row: TakeoffRowData;
  projectId: number;
  runId: number;
  onChanged: () => Promise<unknown>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const candidates = parseCandidates(row.rateCandidates);
  const choose = useMutation({
    mutationFn: (catalogueItemId: number) =>
      chooseCatalogueRate({
        data: { projectId, runId, rowId: row.id, catalogueItemId },
      }),
    onSuccess: async () => {
      setOpen(false);
      await onChanged();
    },
    onError: (e) => toast.error(e.message),
  });

  const chosen = isCatalogueRateSource(row.rateSource);
  if (chosen)
    return (
      <div className="flex flex-col gap-0.5 text-xs">
        <span className="tabular-nums">
          ${row.materialRate ?? "—"}/unit · {row.laborHours ?? "—"} h/unit
        </span>
        <span className="text-muted-foreground break-words">
          {row.rateSource}
        </span>
      </div>
    );
  if (!candidates.length)
    return (
      <span className="text-xs text-muted-foreground">No catalogue match</span>
    );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        className="inline-flex w-fit items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
      >
        {candidates[0].recommended ? "Best match ready" : "Choose rate"} (
        {candidates.length})
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 gap-2">
        <p className="text-muted-foreground">
          Rate catalogue — historical or sample estimating inputs, not supplier
          quotes. Rates are per one unit.
        </p>
        {candidates.map((c) => (
          <div
            key={c.rateId}
            className="flex items-start justify-between gap-2 rounded-md border p-2"
          >
            <div className="flex flex-col gap-1">
              <span className="break-words">{c.description}</span>
              <span className="tabular-nums">
                ${c.materialRate ?? "—"}/{c.unit ?? "unit"} ·{" "}
                {c.laborHours ?? "—"} h
              </span>
              <span className="flex flex-wrap gap-1">
                <Badge variant="outline">{c.catalogue.itemCode}</Badge>
                <Badge variant="outline">
                  {c.catalogue.editionYear ?? "edition ?"}
                </Badge>
                <Badge variant="outline">
                  {c.catalogue.rateType ?? "type ?"}
                </Badge>
                {c.recommended && <Badge variant="secondary">best</Badge>}
                {!c.unitCompatible && (
                  <Badge variant="destructive">unit differs</Badge>
                )}
              </span>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={choose.isPending}
              onClick={() => choose.mutate(c.rateId)}
            >
              Use
            </Button>
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
