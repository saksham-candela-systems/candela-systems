/**
 * Rate picker for one estimate line (opened from its Source cell).
 *
 * Ranked Rate Catalogue candidates with edition, rate type, $/unit and
 * hrs/unit. For a drawing line the choice goes through the takeoff (and is
 * logged to its corrections); for a typed line it fills the cells directly.
 * Catalogue rates are historical or sample inputs, not supplier quotes.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  EstimateLine,
  EstimateSourceRow,
  RateStatus,
} from "@/lib/estimate/model";
import {
  type CatalogueCandidate,
  catalogueRateSourceString,
} from "@/lib/takeoff/catalogueRates";
import {
  chooseCatalogueRate,
  getTakeoffRowEvidence,
  searchCatalogueCandidates,
} from "@/services/db/takeoffService";

export type PickedRate = {
  materialRate: number | null;
  laborHours: number | null;
  rateSource: string | null;
  status: RateStatus;
};

type DrawingRef = { runId: number; rowId: string };

export function drawingRef(
  drawingSource: string | null | undefined,
): DrawingRef | null {
  if (!drawingSource) return null;
  try {
    const d = JSON.parse(drawingSource) as { runId?: number; rowId?: string };
    return typeof d.runId === "number" && typeof d.rowId === "string"
      ? { runId: d.runId, rowId: d.rowId }
      : null;
  } catch {
    return null;
  }
}

export function EstimateRatePicker({
  line,
  source,
  scopeId,
  otherEditions,
  onClose,
  onPick,
}: {
  line: EstimateLine;
  source: EstimateSourceRow | null;
  scopeId: number | null;
  otherEditions: number[];
  onClose: () => void;
  onPick: (p: PickedRate) => void;
}) {
  const ref = scopeId !== null ? drawingRef(source?.drawingSource) : null;
  const candidates = useQuery({
    queryKey: [
      "estimate-rate-candidates",
      ref?.runId,
      ref?.rowId,
      line.description,
      line.unit,
      line.tab,
    ],
    queryFn: async (): Promise<CatalogueCandidate[]> =>
      ref
        ? (
            await getTakeoffRowEvidence({
              data: {
                projectId: scopeId as number,
                runId: ref.runId,
                rowId: ref.rowId,
              },
            })
          ).candidates
        : searchCatalogueCandidates({
            data: {
              description: line.description,
              unit: line.unit,
              tab: line.tab,
            },
          }),
  });
  const choose = useMutation({
    mutationFn: async (c: CatalogueCandidate): Promise<PickedRate> => {
      if (ref) {
        const r = await chooseCatalogueRate({
          data: {
            projectId: scopeId as number,
            runId: ref.runId,
            rowId: ref.rowId,
            catalogueItemId: c.rateId,
          },
        });
        return {
          materialRate: r.materialRate,
          laborHours: r.laborHours,
          rateSource: r.rateSource,
          status: "matched",
        };
      }
      return {
        materialRate: c.materialRate,
        laborHours: c.laborHours,
        rateSource: catalogueRateSourceString({
          itemCode: c.catalogue.itemCode,
          sourceCode: c.catalogue.sourceCode,
          editionYear: c.catalogue.editionYear,
          rateType: c.catalogue.rateType,
          pageRef: c.catalogue.pageRef,
        }),
        status: "matched",
      };
    },
    onSuccess: (p) => onPick(p),
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not use that rate"),
  });

  const list = candidates.data ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            Rate for “{line.description || "this line"}”
          </DialogTitle>
          <DialogDescription>
            Rate Catalogue candidates, best first. These are historical or
            sample estimating inputs, not supplier quotes — check current
            pricing. Rates are per one {line.unit}.
          </DialogDescription>
        </DialogHeader>
        {candidates.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No catalogue item matches this description. Type $/Unit mat and Unit
            hrs in the grid instead (the line is then marked Manual).
          </p>
        ) : (
          <div className="flex max-h-[55vh] flex-col gap-2 overflow-auto">
            {list.map((c) => {
              const mixed =
                c.catalogue.editionYear !== null &&
                otherEditions.length > 0 &&
                !otherEditions.includes(c.catalogue.editionYear);
              return (
                <div
                  key={c.rateId}
                  className="flex items-start justify-between gap-3 rounded-md border p-2 text-sm"
                >
                  <div className="flex flex-col gap-1">
                    <span>{c.description}</span>
                    <span className="tabular-nums text-muted-foreground">
                      ${c.materialRate ?? "—"} / {c.unit ?? "unit"} ·{" "}
                      {c.laborHours ?? "—"} hrs / {c.unit ?? "unit"}
                    </span>
                    <span className="flex flex-wrap gap-1">
                      <Badge variant="outline">{c.catalogue.itemCode}</Badge>
                      <Badge variant="outline">
                        Edition {c.catalogue.editionYear ?? "unknown"}
                      </Badge>
                      <Badge variant="outline">
                        {c.catalogue.rateType ?? "type unknown"}
                      </Badge>
                      <Badge variant="outline">
                        {c.catalogue.sourceTitle ?? c.catalogue.sourceCode}
                      </Badge>
                      {c.recommended && (
                        <Badge variant="secondary">best match</Badge>
                      )}
                      {!c.unitCompatible && (
                        <Badge variant="destructive">unit differs</Badge>
                      )}
                      {mixed && (
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-amber-800"
                        >
                          different edition from other lines
                        </Badge>
                      )}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={choose.isPending}
                    onClick={() => choose.mutate(c)}
                  >
                    Use
                  </Button>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              onPick({
                materialRate: line.matUnit,
                laborHours: line.unitHours,
                rateSource: "Entered by estimator",
                status: "manual",
              })
            }
          >
            Mark as entered by hand
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
