/**
 * Save a reviewed unit rate from a priced takeoff line as a new company
 * version of its Price Book entry. The starter row is never edited and
 * already-issued estimates keep the rates they were priced with.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { BidLine } from "@/lib/takeoff/bid/types";
import {
  listCostBookSets,
  saveCompanyRate,
} from "@/services/db/costBookService";

export function SaveCompanyRateButton({
  line,
  projectId,
}: {
  line: BidLine;
  projectId?: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = line.costRef?.status === "matched" ? line.costRef : null;
  const seedKey = ref?.ref?.split(":")[1]?.split("+")[0] ?? null;
  const sets = useQuery({
    queryKey: ["cost-book-sets"],
    queryFn: () => listCostBookSets(),
    enabled: open,
  });
  const setId = sets.data?.find((s) => s.code === ref?.setCode)?.id ?? null;
  const [material, setMaterial] = useState(
    line.materialRate === null ? "" : String(line.materialRate),
  );
  const [hours, setHours] = useState(
    line.laborHours === null ? "" : String(line.laborHours),
  );
  const [reason, setReason] = useState("");
  const [projectOnly, setProjectOnly] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      saveCompanyRate({
        data: {
          setId: setId as number,
          seedKey,
          material: material === "" ? null : Number(material),
          laborHours: hours === "" ? null : Number(hours),
          effectiveDate: new Date().toISOString().slice(0, 10),
          reason,
          projectId: projectOnly ? (projectId ?? null) : null,
          fromLine: line.id,
        },
      }),
    onSuccess: (r) => {
      toast.success(`Saved company rate v${r.version}. Rebuild to reprice.`);
      setOpen(false);
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  if (!ref || !seedKey) return null;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Save rate
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save reviewed rate</DialogTitle>
            <DialogDescription>
              New company version of {seedKey} ({ref.setCode}). Applies only to
              the same unit, system, action and size.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel>Material $/{line.unit}</FieldLabel>
                <Input
                  inputMode="decimal"
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  placeholder="blank = missing"
                />
              </Field>
              <Field>
                <FieldLabel>Hours/{line.unit}</FieldLabel>
                <Input
                  inputMode="decimal"
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                  placeholder="blank = missing"
                />
              </Field>
            </div>
            <Field>
              <FieldLabel>Reason</FieldLabel>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why this rate was reviewed"
              />
            </Field>
            {projectId !== undefined && (
              <Field orientation="horizontal">
                <input
                  id={`proj-${line.id}`}
                  type="checkbox"
                  checked={projectOnly}
                  onChange={(e) => setProjectOnly(e.target.checked)}
                />
                <FieldLabel htmlFor={`proj-${line.id}`}>
                  Only for this project
                </FieldLabel>
              </Field>
            )}
          </FieldGroup>
          <DialogFooter>
            <Button
              disabled={!reason.trim() || setId === null || save.isPending}
              onClick={() => save.mutate()}
            >
              Save company version
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
