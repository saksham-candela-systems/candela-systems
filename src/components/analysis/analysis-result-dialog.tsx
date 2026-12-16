/**
 * src/components/analysis/analysis-result-dialog.tsx
 *
 * What a finished analysis job actually found, before any of it is used.
 *
 * This is the "held for review" half of the queue: a job never writes to a
 * quote on its own, so everything it extracted has to be legible and
 * individually rejectable first. Each line has a checkbox, and the footer
 * counts exactly what will be added.
 *
 * `onApply` is optional on purpose. On the intake form there is a costing sheet
 * to add rows to, so the dialog can apply. On the quote page there isn't — the
 * sheet lives in the intake form — so the dialog reads out the findings and
 * points at the form instead of offering a button that would quietly do
 * nothing.
 */

import { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconHelpCircle,
  IconSparkles,
} from "@tabler/icons-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AnalysisJobView } from "@/services/db/analysisJobService";
import type {
  ScannedCost,
  ScannedLine,
  ScannedProjectFields,
} from "@/services/db/sheetScanService";

export type AnalysisApplyPayload = {
  lines: ScannedLine[];
  costs: ScannedCost[];
  project: ScannedProjectFields;
  suggestionId: number | null;
};

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
});

export function AnalysisResultDialog({
  job,
  onClose,
  onApply,
  /** Shown instead of an Apply button when the host can't add rows. */
  applyHint,
}: {
  job: AnalysisJobView | null;
  onClose: () => void;
  onApply?: (payload: AnalysisApplyPayload) => void;
  applyHint?: string;
}) {
  const result = job?.result ?? null;
  const [excludedLines, setExcludedLines] = useState<Set<number>>(new Set());
  const [excludedCosts, setExcludedCosts] = useState<Set<number>>(new Set());

  // Start from "everything included" each time a different job is opened.
  useEffect(() => {
    setExcludedLines(new Set());
    setExcludedCosts(new Set());
  }, []);

  const lines = result?.lines ?? [];
  const costs = result?.costs ?? [];
  const questions = result?.questions ?? [];

  const chosen = useMemo(
    () => ({
      lines: lines.filter((_, i) => !excludedLines.has(i)),
      costs: costs.filter((_, i) => !excludedCosts.has(i)),
    }),
    [lines, costs, excludedLines, excludedCosts],
  );

  const toggle = (set: Set<number>, i: number) => {
    const next = new Set(set);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    return next;
  };

  const statedFields = Object.entries(result?.project ?? {}).filter(
    ([, v]) => v != null && v !== "",
  ) as [string, string][];

  return (
    <Dialog open={Boolean(job)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2 text-base font-medium">
            <IconSparkles className="size-4 text-muted-foreground" />
            What we found in {job?.filename}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {result?.documentType ? `Read as: ${result.documentType}. ` : null}
            Nothing has been added yet — untick anything that shouldn't be.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-4">
          {result?.isQuoteSource === false && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3">
              <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <p className="text-xs text-amber-900">
                This doesn't look like a document to price from — it may be a
                job log or a blank template. Check anything you take from it.
              </p>
            </div>
          )}

          {questions.length > 0 && (
            <div className="rounded-md border p-3">
              <p className="flex items-center gap-1.5 text-xs font-medium">
                <IconHelpCircle className="size-3.5 text-muted-foreground" />
                Things the document doesn't say
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                These affect the price. Answer them in the sheet, or re-read the
                document through Scan to give the answers back to the AI.
              </p>
              <ul className="mt-2 flex flex-col gap-1">
                {questions.map((q) => (
                  <li
                    key={q}
                    className="text-xs before:mr-1 before:content-['•']"
                  >
                    {q}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Fixture lines ({lines.length})
            </p>
            {lines.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No fixture lines were found in this document.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-8" />
                    <TableHead>Existing fixture</TableHead>
                    <TableHead>Retrofit</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead className="text-right">Min/fixture</TableHead>
                    <TableHead className="text-right">Material</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((line, i) => (
                    <TableRow
                      // biome-ignore lint/suspicious/noArrayIndexKey: extracted lines have no id, two rows can legitimately read identically ("2x4 Troffer" twice), and this list never reorders — position IS the identity, and it is what `excludedLines` keys on.
                      key={i}
                      className={excludedLines.has(i) ? "opacity-40" : ""}
                    >
                      <TableCell>
                        <Checkbox
                          checked={!excludedLines.has(i)}
                          aria-label={`Include ${line.description || "line"}`}
                          onCheckedChange={() =>
                            setExcludedLines((s) => toggle(s, i))
                          }
                        />
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {line.description || "—"}
                        {line.notes && (
                          <span className="block text-[11px] text-muted-foreground">
                            {line.notes}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {line.ledRetrofit || "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {line.qty}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {line.laborMinutes}
                        {line.laborMinutesDerived && (
                          <span
                            className="ml-1 text-[10px] text-muted-foreground"
                            title="Worked out from a labour cost in the document, not stated directly."
                          >
                            est.
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {USD.format(line.materialCost)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>

          {costs.length > 0 && (
            <div>
              <Separator className="mb-4" />
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Other costs ({costs.length})
              </p>
              <Table>
                <TableBody>
                  {costs.map((cost, i) => (
                    <TableRow
                      // biome-ignore lint/suspicious/noArrayIndexKey: same as the fixture rows above — extracted costs have no id and the list is fixed for the life of the dialog.
                      key={i}
                      className={excludedCosts.has(i) ? "opacity-40" : ""}
                    >
                      <TableCell className="w-8">
                        <Checkbox
                          checked={!excludedCosts.has(i)}
                          aria-label={`Include ${cost.label}`}
                          onCheckedChange={() =>
                            setExcludedCosts((s) => toggle(s, i))
                          }
                        />
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {cost.label}
                        {cost.notes && (
                          <span className="block text-[11px] text-muted-foreground">
                            {cost.notes}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {USD.format(cost.amount)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {statedFields.length > 0 && (
            <div>
              <Separator className="mb-4" />
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Project details the document states
              </p>
              <p className="mb-2 text-[11px] text-muted-foreground">
                These only ever fill fields you've left blank — they never
                overwrite something you typed.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {statedFields.map(([key, value]) => (
                  <Badge key={key} variant="secondary" className="text-[11px]">
                    {key}: {value}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {result?.notes && (
            <p className="text-[11px] text-muted-foreground">
              Reader's note: {result.notes}
            </p>
          )}
        </div>

        <DialogFooter className="shrink-0 items-center gap-2 border-t px-6 py-3 sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {onApply
              ? `${chosen.lines.length} line${chosen.lines.length === 1 ? "" : "s"}` +
                (chosen.costs.length
                  ? ` and ${chosen.costs.length} other cost${chosen.costs.length === 1 ? "" : "s"}`
                  : "") +
                " will be added."
              : (applyHint ??
                "Open the project's form to add these to the costing sheet.")}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              Close
            </Button>
            {onApply && (
              <Button
                size="sm"
                disabled={
                  chosen.lines.length === 0 && chosen.costs.length === 0
                }
                onClick={() => {
                  onApply({
                    lines: chosen.lines,
                    costs: chosen.costs,
                    project:
                      result?.project ??
                      ({
                        customer: null,
                        address: null,
                        city: null,
                        state: null,
                        buildingType: null,
                        utilityCompany: null,
                        scope: null,
                        suggestedModel: null,
                      } as ScannedProjectFields),
                    suggestionId: result?.suggestionId ?? null,
                  });
                  onClose();
                }}
              >
                <IconCheck className="size-4" />
                Add to the sheet
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
