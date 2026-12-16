import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { Discipline } from "@/lib/takeoff/types";
import {
  getDisciplineRates,
  setDisciplineRate,
} from "@/services/db/catalogueService";
import { DISCIPLINE_OPTIONS, parseOptionalNumber } from "./library-format";

/** Hourly labour rate per discipline — kept separate from installation hours. */
export function DisciplineRatesCard({
  projectId,
}: {
  projectId: number | null;
}) {
  const qc = useQueryClient();
  const key = ["discipline-rates", projectId];
  const rates = useQuery({
    queryKey: key,
    queryFn: () => getDisciplineRates({ data: { projectId } }),
  });
  const [draft, setDraft] = useState<Record<string, string>>({});
  useEffect(() => {
    if (rates.data)
      setDraft(
        Object.fromEntries(
          Object.entries(rates.data).map(([k, v]) => [k, String(v.rate)]),
        ),
      );
  }, [rates.data]);
  const save = useMutation({
    mutationFn: (v: { discipline: Discipline; hourlyRate: number | null }) =>
      setDisciplineRate({ data: { projectId, ...v } }),
    onSuccess: (d) => {
      qc.setQueryData(key, d);
      toast.success("Rate saved");
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base font-medium">
          Hourly labour rates
        </CardTitle>
        <CardDescription>
          {projectId ? "This project's rates." : "Workspace defaults."} Labour
          cost = labour-hours × the item's discipline rate.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {DISCIPLINE_OPTIONS.map(([d, label]) => {
          const r = rates.data?.[d];
          return (
            <Field key={d}>
              <FieldLabel className="flex items-center gap-2">
                {label}
                {r && (
                  <Badge
                    variant={r.scope === "default" ? "outline" : "secondary"}
                  >
                    {r.scope}
                  </Badge>
                )}
              </FieldLabel>
              <div className="flex gap-2">
                <Input
                  inputMode="decimal"
                  value={draft[d] ?? ""}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, [d]: e.target.value }))
                  }
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={save.isPending}
                  onClick={() => {
                    const n = parseOptionalNumber(draft[d] ?? "");
                    if (n !== null && (Number.isNaN(n) || n < 0))
                      return toast.error("Enter a valid rate.");
                    save.mutate({ discipline: d, hourlyRate: n });
                  }}
                >
                  Save
                </Button>
              </div>
              <FieldDescription>
                {r ? `$${r.rate}/h · ${r.source}` : "…"}
              </FieldDescription>
            </Field>
          );
        })}
      </CardContent>
    </Card>
  );
}
