/**
 * Project system scope: which systems the estimate covers. Excluding a
 * system needs a recorded reason; a selected system with unread content
 * blocks the complete bid. Rebuild the takeoff after a change.
 */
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
import { Skeleton } from "@/components/ui/skeleton";
import {
  getSystemScope,
  SCOPE_SYSTEMS,
  type ScopeSystem,
  setSystemScope,
} from "@/services/db/systemScopeService";

const LABEL: Record<ScopeSystem, string> = {
  electrical: "Electrical",
  lighting: "Lighting",
  fire_alarm: "Fire alarm",
  communications: "Communications / data",
  security: "Security",
  av: "AV",
  theatrical: "Theatrical",
  rigging: "Rigging",
};

export function SystemScopeCard({ projectId }: { projectId: number }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["system-scope", projectId],
    queryFn: () => getSystemScope({ data: projectId }),
  });
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (v: { system: ScopeSystem; included: boolean }) =>
      setSystemScope({
        data: { projectId, ...v, reason: reasons[v.system] ?? null },
      }),
    onSuccess: () => {
      toast.success("Scope saved. Rebuild the takeoff to apply it.");
      qc.invalidateQueries({ queryKey: ["system-scope", projectId] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Not saved."),
  });
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle className="text-base font-medium">
          Project system scope
        </CardTitle>
        <CardDescription>
          {q.data?.length
            ? "Confirmed per system. Excluded systems need a reason."
            : "Not confirmed yet — every system found in the drawings is treated as selected."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {q.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          SCOPE_SYSTEMS.map((sys) => {
            const row = q.data?.find((r) => r.system === sys);
            return (
              <div
                key={sys}
                className="flex flex-wrap items-center gap-2 text-sm"
              >
                <span className="w-48">{LABEL[sys]}</span>
                {row ? (
                  <Badge variant={row.included ? "default" : "outline"}>
                    {row.included ? "In scope" : `Excluded: ${row.reason}`}
                  </Badge>
                ) : (
                  <Badge variant="secondary">Not confirmed</Badge>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={() => save.mutate({ system: sys, included: true })}
                >
                  Include
                </Button>
                <Input
                  className="h-8 max-w-64"
                  placeholder="Reason to exclude"
                  value={reasons[sys] ?? ""}
                  onChange={(e) =>
                    setReasons({ ...reasons, [sys]: e.target.value })
                  }
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={save.isPending || !(reasons[sys] ?? "").trim()}
                  onClick={() => save.mutate({ system: sys, included: false })}
                >
                  Exclude
                </Button>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
