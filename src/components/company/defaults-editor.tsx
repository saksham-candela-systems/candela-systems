/**
 * "Company estimating defaults" — versioned editor. Saving creates a new
 * version with a reason; history shows what changed between versions.
 * Percentages are edited as % and stored once as fractions.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getCompanyDefaults,
  saveCompanyDefaults,
} from "@/services/db/companyDefaultsService";

type Data = Awaited<ReturnType<typeof getCompanyDefaults>>;
type Def = Data["defs"][number];
type Val = number | string | boolean | null;

const GROUPS: [Def["group"], string][] = [
  ["policy", "Pricing policy"],
  ["adjustments", "Review rules & adjustments"],
  ["wiring", "Wiring allowances (reference)"],
  ["lighting", "Lighting budgets per fixture (reference)"],
];

function fmt(d: Def, v: Val): string {
  if (v === null || v === undefined) return "not set";
  if (d.unit === "percent") return `${+(Number(v) * 100).toFixed(4)}%`;
  if (d.unit === "money" || d.unit === "money_month")
    return `$${Number(v).toLocaleString("en-US")}${d.unit === "money_month" ? "/month" : ""}`;
  if (d.unit === "basis") return v === "labor" ? "labor only" : "whole job";
  if (typeof v === "boolean") return v ? "yes" : "no";
  return `${v}${d.unit === "hours" ? " h" : d.unit === "feet" ? " FT" : ""}`;
}
const toInput = (d: Def, v: Val) =>
  v === null || v === undefined
    ? ""
    : d.unit === "percent"
      ? String(+(Number(v) * 100).toFixed(6))
      : String(v);
function fromInput(d: Def, s: string): Val {
  if (d.unit === "basis") return s;
  if (d.unit === "boolean") return s === "true";
  if (s.trim() === "") return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return Number.NaN;
  return d.unit === "percent" ? Number((n / 100).toFixed(10)) : n;
}

export function CompanyDefaultsEditor() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["company-defaults"],
    queryFn: () => getCompanyDefaults(),
  });
  const latest = q.data?.versions[0];
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [requestId, setRequestId] = useState(() =>
    crypto.randomUUID().replace(/-/g, ""),
  );
  useEffect(() => {
    if (q.data && latest)
      setDraft(
        Object.fromEntries(
          q.data.defs.map((d) => [d.path, toInput(d, latest.values[d.path])]),
        ),
      );
  }, [q.data, latest]);
  const changed = useMemo(() => {
    if (!q.data || !latest) return {} as Record<string, Val>;
    const out: Record<string, Val> = {};
    for (const d of q.data.defs) {
      if (!(d.path in draft)) continue;
      const v = fromInput(d, draft[d.path]);
      if (v !== (latest.values[d.path] ?? null)) out[d.path] = v;
    }
    return out;
  }, [draft, q.data, latest]);
  const save = useMutation({
    mutationFn: () =>
      saveCompanyDefaults({
        data: {
          requestId,
          baseVersion: latest?.version ?? 0,
          values: changed,
          reason,
        },
      }),
    onSuccess: (r) => {
      toast.success(`Saved company defaults version ${r.version}.`);
      setReason("");
      setRequestId(crypto.randomUUID().replace(/-/g, ""));
      qc.invalidateQueries({ queryKey: ["company-defaults"] });
      qc.invalidateQueries({ queryKey: ["company-knowledge"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  const nChanged = Object.keys(changed).length;
  const invalid = Object.values(changed).some(
    (v) => typeof v === "number" && Number.isNaN(v),
  );

  return (
    <Card id="company-defaults" className="scroll-mt-4">
      <CardHeader>
        <CardTitle>Company estimating defaults</CardTitle>
        <CardDescription>
          Starting values a project can adopt on its estimating settings — only
          the fields an estimator selects are applied, and only to the draft
          estimate. Wage and bond always require project confirmation. “App
          value” is what the app's built-in preset / rule default uses today.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {q.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : q.error ? (
          <p className="text-sm text-destructive">
            {q.error instanceof Error ? q.error.message : "Could not load."}
          </p>
        ) : q.data && latest ? (
          <>
            <p className="text-xs text-muted-foreground">
              Version {latest.version} · {latest.reason} ·{" "}
              {latest.actorName ?? latest.actorKey ?? "automatic import"} ·{" "}
              {new Date(latest.createdAt).toLocaleString()}
            </p>
            {GROUPS.map(([g, title]) => (
              <div key={g}>
                <h4 className="mb-1 text-sm font-semibold">{title}</h4>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Setting</TableHead>
                      <TableHead className="w-44">Company value</TableHead>
                      <TableHead>App value</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {q.data.defs
                      .filter((d) => d.group === g)
                      .map((d) => (
                        <TableRow key={d.path}>
                          <TableCell className="text-sm">
                            {d.label}
                            {d.requiresConfirmation && (
                              <Badge variant="outline" className="ml-2">
                                requires project confirmation
                              </Badge>
                            )}
                            {d.target === "reference" && (
                              <Badge variant="secondary" className="ml-2">
                                reference
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell>
                            {d.unit === "basis" ? (
                              <NativeSelect
                                value={draft[d.path] ?? ""}
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    [d.path]: e.target.value,
                                  }))
                                }
                              >
                                <NativeSelectOption value="labor">
                                  labor only
                                </NativeSelectOption>
                                <NativeSelectOption value="direct">
                                  whole job
                                </NativeSelectOption>
                              </NativeSelect>
                            ) : d.unit === "boolean" ? (
                              <NativeSelect
                                value={draft[d.path] === "true" ? "yes" : "no"}
                                onChange={(e) =>
                                  setDraft((p) => ({
                                    ...p,
                                    [d.path]:
                                      e.target.value === "yes"
                                        ? "true"
                                        : "false",
                                  }))
                                }
                              >
                                <NativeSelectOption value="yes">
                                  yes
                                </NativeSelectOption>
                                <NativeSelectOption value="no">
                                  no
                                </NativeSelectOption>
                              </NativeSelect>
                            ) : (
                              <div className="flex items-center gap-1">
                                <Input
                                  inputMode="decimal"
                                  className="h-8"
                                  value={draft[d.path] ?? ""}
                                  onChange={(e) =>
                                    setDraft((p) => ({
                                      ...p,
                                      [d.path]: e.target.value,
                                    }))
                                  }
                                />
                                {d.unit === "percent" && (
                                  <span className="text-xs">%</span>
                                )}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {fmt(d, d.codeValue as Val)}
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              </div>
            ))}
            <div className="flex flex-wrap items-end gap-2">
              <Input
                className="max-w-md"
                placeholder="Reason for this change (required)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <Button
                disabled={
                  !nChanged || invalid || !reason.trim() || save.isPending
                }
                onClick={() => save.mutate()}
              >
                {save.isPending
                  ? "Saving…"
                  : `Save as version ${latest.version + 1} (${nChanged} change${nChanged === 1 ? "" : "s"})`}
              </Button>
            </div>
            <History data={q.data} />
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

function History({ data }: { data: Data }) {
  return (
    <div>
      <h4 className="mb-1 text-sm font-semibold">Version history</h4>
      <ol className="flex flex-col gap-2 text-xs">
        {data.versions.map((v, i) => {
          const prev = data.versions[i + 1];
          const diffs = prev
            ? data.defs.filter(
                (d) =>
                  (v.values[d.path] ?? null) !== (prev.values[d.path] ?? null),
              )
            : [];
          return (
            <li key={v.id} className="rounded-md border p-2">
              <span className="font-medium">v{v.version}</span> ·{" "}
              {v.actorName ?? v.actorKey ?? "automatic import"} ·{" "}
              {new Date(v.createdAt).toLocaleString()} · {v.reason}
              <br />
              <span className="text-muted-foreground">Source: {v.source}</span>
              {diffs.map((d) => (
                <div key={d.path}>
                  {d.label}: {fmt(d, prev.values[d.path] ?? null)} →{" "}
                  {fmt(d, v.values[d.path] ?? null)}
                </div>
              ))}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
