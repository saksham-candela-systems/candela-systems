/**
 * Project Estimating Policy / Adjustments / Assemblies for a bid takeoff.
 * Every rate shows its base; historical presets are proposals until the
 * wage and bond are confirmed for this job. Saving recalculates the same
 * estimate the summary, the Excel export and issued snapshots use.
 */
import { IconDownload, IconFileCheck } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { TableHistoryButton } from "@/components/editable/change-history";
import { ExpressionCell } from "@/components/editable/expression-cell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import type { RuleConfig, RuleState } from "@/lib/estimating/adjustments";
import type { AssemblyId } from "@/lib/estimating/assemblies";
import { AssemblyScopeForms } from "./assembly-scope-forms";
import type { EstimatingConfig } from "@/lib/estimating/config";
import {
  BASE_LABEL,
  type Base,
  type PolicyRate,
  type PresetId,
  policyFromPreset,
} from "@/lib/estimating/policy";
import { evaluateCell, type NumericFieldSpec } from "@/lib/numericExpression";
import {
  getEstimating,
  issueEstimateSnapshot,
  saveEstimating,
} from "@/services/db/estimatingService";
import { lightingTakeoffKey } from "@/hooks/useLightingTakeoff";

const PCT: NumericFieldSpec = {
  unit: "percent",
  label: "Rate",
  nullable: true,
  min: 0,
  max: 500,
  decimals: 4,
  storeAsFraction: true,
};
const USD: NumericFieldSpec = {
  unit: "usd",
  label: "Wage",
  nullable: true,
  min: 0,
  max: 10_000,
  decimals: 4,
  suffix: "$",
};
const HRS: NumericFieldSpec = {
  unit: "hours",
  label: "Hours",
  nullable: true,
  min: 0,
  max: 10_000,
  decimals: 4,
  suffix: "h",
};
const money = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
const pctText = (n: number | null) =>
  n === null ? "blank" : `${+(n * 100).toFixed(4)}%`;
const rid = () => crypto.randomUUID().replace(/-/g, "");
const key = (p: number, t: number) => ["estimating", p, t];

const RATE_ROWS: [string, string][] = [
  ["materialTax", "Material tax"],
  ["laborTax", "Labor tax"],
  ["overhead", "Overhead"],
  ["profit", "Profit"],
  ["pm", "PM fee"],
  ["gl", "GL / workers' comp"],
];

export function EstimatingPanel({
  projectId,
  takeoffId,
}: {
  projectId: number;
  takeoffId: number;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: key(projectId, takeoffId),
    queryFn: () => getEstimating({ data: { projectId, takeoffId } }),
  });
  const [draft, setDraft] = useState<EstimatingConfig | null>(null);
  const [rev, setRev] = useState(0);
  const [snapLabel, setSnapLabel] = useState("");
  useEffect(() => {
    if (q.data) {
      setDraft(structuredClone(q.data.config));
      setRev(q.data.revision);
    }
  }, [q.data]);
  const dirty =
    !!q.data &&
    !!draft &&
    JSON.stringify(draft) !== JSON.stringify(q.data.config);
  const save = useMutation({
    mutationFn: () =>
      saveEstimating({
        data: {
          projectId,
          takeoffId,
          requestId: rid(),
          baseRevision: rev,
          config: draft,
        },
      }),
    onSuccess: () => {
      toast.success(
        "Estimating policy saved — the estimate and export are recalculated.",
      );
      qc.invalidateQueries({ queryKey: key(projectId, takeoffId) });
      qc.invalidateQueries({
        queryKey: lightingTakeoffKey(projectId, takeoffId),
      });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  const issue = useMutation({
    mutationFn: () =>
      issueEstimateSnapshot({
        data: { projectId, takeoffId, requestId: rid(), label: snapLabel },
      }),
    onSuccess: () => {
      setSnapLabel("");
      toast.success("Estimate issued — this snapshot will not change.");
      qc.invalidateQueries({ queryKey: key(projectId, takeoffId) });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not issue."),
  });

  if (q.isLoading || !draft || !q.data)
    return <Skeleton className="h-64 w-full" />;
  if (q.error)
    return <p className="text-sm text-destructive">{String(q.error)}</p>;
  const d = q.data;
  const pol = draft.policy;
  const setPol = (f: (p: NonNullable<EstimatingConfig["policy"]>) => void) =>
    setDraft((c) => {
      if (!c?.policy) return c;
      const n = structuredClone(c);
      f(n.policy as NonNullable<EstimatingConfig["policy"]>);
      return n;
    });
  const setRule = (id: string, patch: Partial<RuleConfig>) =>
    setDraft((c) =>
      c
        ? {
            ...c,
            rules: c.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
          }
        : c,
    );
  const asm = draft.assemblies;
  const setAsm = (patch: Partial<EstimatingConfig["assemblies"]>) =>
    setDraft((c) =>
      c ? { ...c, assemblies: { ...c.assemblies, ...patch } } : c,
    );
  const trace = d.prepared?.trace ?? null;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base font-medium">
              Estimating policy
            </CardTitle>
            <CardDescription>
              One pricing policy for this estimate. Preset values are historical
              reference configurations — confirm the wage and bond for this job.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TableHistoryButton
              target={{ table: "estimating_config", projectId, takeoffId }}
            />
            <Button
              size="sm"
              disabled={!dirty || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending
                ? "Saving…"
                : dirty
                  ? "Save & recalculate"
                  : "Saved"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1 text-xs font-medium">
              Policy
              <NativeSelect
                aria-label="Pricing policy"
                value={pol ? pol.presetId : ""}
                onChange={(e) => {
                  const v = e.target.value;
                  setDraft((c) =>
                    c
                      ? {
                          ...c,
                          policy: v ? policyFromPreset(v as PresetId) : null,
                        }
                      : c,
                  );
                }}
              >
                <NativeSelectOption value="">
                  No policy (legacy recap semantics)
                </NativeSelectOption>
                {d.presets.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.label} v{p.version}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {pol && (
              <p className="max-w-xl pb-1 text-xs text-muted-foreground">
                {pol.provenance}
              </p>
            )}
          </div>
          {pol && (
            <>
              <div className="grid gap-3 md:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium">
                    Project wage ($/h)
                  </span>
                  <ExpressionCell
                    label="Project wage"
                    value={pol.wage.value}
                    raw={pol.wage.raw ?? null}
                    spec={USD}
                    onCommit={async (raw) => {
                      const r = evaluateCell(raw, USD);
                      if (!r.ok) throw new Error(r.error);
                      setPol((p) => {
                        p.wage.value = r.stored;
                        p.wage.raw = r.isExpression ? r.raw : null;
                        p.wage.confirmed = false;
                        p.wage.source = "project override";
                      });
                    }}
                  />
                  <span className="text-[11px] text-muted-foreground">
                    {pol.wage.source}
                  </span>
                  <div className="flex items-center gap-2 text-xs">
                    <Checkbox
                      aria-label="Wage confirmed for this job"
                      checked={pol.wage.confirmed}
                      onCheckedChange={(v) =>
                        setPol((p) => {
                          p.wage.confirmed = v === true;
                        })
                      }
                    />
                    Confirmed applicable to this job
                    {pol.wage.confirmed && pol.wage.confirmedBy && (
                      <span className="text-muted-foreground">
                        ({pol.wage.confirmedBy})
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium">Bond</span>
                  <NativeSelect
                    aria-label="Bond requirement"
                    value={
                      pol.bond.required === null
                        ? ""
                        : pol.bond.required
                          ? "yes"
                          : "no"
                    }
                    onChange={(e) =>
                      setPol((p) => {
                        p.bond.required =
                          e.target.value === ""
                            ? null
                            : e.target.value === "yes";
                      })
                    }
                  >
                    <NativeSelectOption value="">
                      Not decided (blocks total)
                    </NativeSelectOption>
                    <NativeSelectOption value="yes">
                      Required — {pctText(pol.bond.rate)} of subtotal before
                      bond
                    </NativeSelectOption>
                    <NativeSelectOption value="no">
                      Confirmed not required (0)
                    </NativeSelectOption>
                  </NativeSelect>
                  {pol.bond.decidedBy && (
                    <span className="text-[11px] text-muted-foreground">
                      Decided by {pol.bond.decidedBy}
                    </span>
                  )}
                </div>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-1">Item</th>
                    <th className="py-1">Rate (%)</th>
                    <th className="py-1">Base</th>
                    <th className="py-1">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {RATE_ROWS.map(([k, label]) => {
                    const pr = pol[k as "overhead"] as PolicyRate;
                    return (
                      <tr key={k} className="border-b">
                        <td className="py-1 pr-2">{label}</td>
                        <td className="w-32 py-1 pr-2">
                          <ExpressionCell
                            label={`${label} rate`}
                            value={pr.rate}
                            raw={pr.raw ?? null}
                            spec={{ ...PCT, label }}
                            onCommit={async (raw) => {
                              const r = evaluateCell(raw, { ...PCT, label });
                              if (!r.ok) throw new Error(r.error);
                              setPol((p) => {
                                const x = p[k as "overhead"] as PolicyRate;
                                x.rate = r.stored;
                                x.raw = r.isExpression ? r.raw : null;
                              });
                            }}
                          />
                        </td>
                        <td className="py-1 pr-2">
                          <NativeSelect
                            aria-label={`${label} base`}
                            value={pr.base}
                            onChange={(e) =>
                              setPol((p) => {
                                (p[k as "overhead"] as PolicyRate).base = e
                                  .target.value as Base;
                              })
                            }
                          >
                            {(Object.keys(BASE_LABEL) as Base[])
                              .filter(
                                (b) =>
                                  !(
                                    k === "overhead" &&
                                    b === "direct_plus_overhead"
                                  ),
                              )
                              .map((b) => (
                                <NativeSelectOption key={b} value={b}>
                                  {BASE_LABEL[b]}
                                </NativeSelectOption>
                              ))}
                          </NativeSelect>
                        </td>
                        <td className="py-1 text-xs text-muted-foreground">
                          {pr.note}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {pol.referenceAllowance && (
                <div className="rounded-md border p-3 text-xs">
                  <div className="flex items-center gap-2 font-medium">
                    <Checkbox
                      aria-label="Use reference allowance"
                      checked={pol.referenceAllowance.enabled}
                      onCheckedChange={(v) =>
                        setPol((p) => {
                          if (p.referenceAllowance)
                            p.referenceAllowance.enabled = v === true;
                        })
                      }
                    />
                    Include the historical{" "}
                    {money(pol.referenceAllowance.amount)} reference-comparison
                    allowance (not drawing scope)
                  </div>
                  {pol.referenceAllowance.enabled && (
                    <div className="mt-2 flex flex-wrap gap-3">
                      {(["markedUp", "bonded"] as const).map((f) => (
                        <div key={f} className="flex items-center gap-1">
                          {f === "markedUp" ? "Marked up" : "Bonded"}
                          <NativeSelect
                            aria-label={f}
                            value={
                              pol.referenceAllowance?.[f] === null
                                ? ""
                                : pol.referenceAllowance?.[f]
                                  ? "yes"
                                  : "no"
                            }
                            onChange={(e) =>
                              setPol((p) => {
                                if (p.referenceAllowance)
                                  p.referenceAllowance[f] =
                                    e.target.value === ""
                                      ? null
                                      : e.target.value === "yes";
                              })
                            }
                          >
                            <NativeSelectOption value="">
                              Choose…
                            </NativeSelectOption>
                            <NativeSelectOption value="yes">
                              Yes
                            </NativeSelectOption>
                            <NativeSelectOption value="no">
                              No
                            </NativeSelectOption>
                          </NativeSelect>
                        </div>
                      ))}
                      <div className="flex items-center gap-1">
                        Tax %
                        <Input
                          aria-label="Reference allowance tax"
                          className="h-7 w-20"
                          defaultValue={
                            pol.referenceAllowance.taxRate === null
                              ? ""
                              : String(pol.referenceAllowance.taxRate * 100)
                          }
                          onBlur={(e) =>
                            setPol((p) => {
                              const r = evaluateCell(e.target.value, PCT);
                              if (p.referenceAllowance && r.ok)
                                p.referenceAllowance.taxRate = r.stored;
                            })
                          }
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          {dirty && (
            <Alert>
              <AlertTitle>Unsaved changes</AlertTitle>
              <AlertDescription>
                The trace and totals below are the saved estimate. Save to
                recalculate.
              </AlertDescription>
            </Alert>
          )}
          {trace && (
            <div>
              <h4 className="mb-1 font-medium">
                Calculation trace ({trace.version})
              </h4>
              <table className="w-full text-sm">
                <tbody>
                  {trace.steps.map((s) => (
                    <tr key={s.key} className="border-b">
                      <td className="py-1 pr-2">{s.label}</td>
                      <td className="py-1 pr-2 text-xs text-muted-foreground">
                        {s.formula}
                      </td>
                      <td className="py-1 text-right tabular-nums">
                        {s.key === "H"
                          ? s.amount === null
                            ? "—"
                            : `${s.amount} h`
                          : money(s.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {trace.missing.length > 0 && (
                <p className="mt-2 text-xs text-amber-700">
                  Complete total blank: {trace.missing.join("; ")}. Known
                  portions are shown above.
                </p>
              )}
            </div>
          )}
          {!pol && (
            <p className="text-xs text-muted-foreground">
              No policy selected: this estimate keeps the recap semantics it was
              saved with (overhead and profit from Rates &amp; markups).
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            Labor & job adjustments
          </CardTitle>
          <CardDescription>
            Historical estimating assumptions — never drawing measurements.
            Percentages use the frozen baseline of extracted lines (generated
            rows never enter a base). BASE scope, per building.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-1">Rule</th>
                <th className="py-1">State</th>
                <th className="py-1">%</th>
                <th className="py-1">Min h</th>
                <th className="py-1">Reason / evidence</th>
                <th className="py-1">Result (saved)</th>
              </tr>
            </thead>
            <tbody>
              {draft.rules.map((r) => {
                const def = d.ruleDefs.find((x) => x.id === r.id);
                const rep =
                  d.prepared?.rules.filter((x) => x.id === r.id) ?? [];
                return (
                  <tr key={r.id} className="border-b align-top">
                    <td className="py-1 pr-2">
                      <div className="font-medium">{def?.label}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {def?.basis}
                      </div>
                    </td>
                    <td className="py-1 pr-2">
                      <NativeSelect
                        aria-label={`${def?.label} state`}
                        value={r.state}
                        onChange={(e) =>
                          setRule(r.id, { state: e.target.value as RuleState })
                        }
                      >
                        <NativeSelectOption value="disabled">
                          Disabled
                        </NativeSelectOption>
                        <NativeSelectOption value="enabled">
                          Enabled
                        </NativeSelectOption>
                        <NativeSelectOption value="replaced">
                          Replaced by detailed scope
                        </NativeSelectOption>
                      </NativeSelect>
                    </td>
                    <td className="w-24 py-1 pr-2">
                      {r.pct !== null || def?.kind !== "line_minimum" ? (
                        r.id === "lift" ? (
                          <span className="text-xs">months × $/mo</span>
                        ) : (
                          <ExpressionCell
                            label={`${def?.label} percent`}
                            value={r.pct}
                            raw={null}
                            spec={{ ...PCT, max: 100 }}
                            onCommit={async (raw) => {
                              const x = evaluateCell(raw, { ...PCT, max: 100 });
                              if (!x.ok) throw new Error(x.error);
                              setRule(r.id, { pct: x.stored });
                            }}
                          />
                        )
                      ) : null}
                    </td>
                    <td className="w-24 py-1 pr-2">
                      {r.id === "lift" ? (
                        <div className="flex gap-1">
                          <ExpressionCell
                            label="Lift months"
                            value={r.months ?? null}
                            raw={null}
                            spec={{ ...HRS, label: "Months", suffix: "mo" }}
                            onCommit={async (raw) => {
                              const x = evaluateCell(raw, HRS);
                              if (!x.ok) throw new Error(x.error);
                              setRule(r.id, { months: x.stored });
                            }}
                          />
                          <ExpressionCell
                            label="Lift $/month"
                            value={r.monthly ?? null}
                            raw={null}
                            spec={{ ...USD, label: "$/month", max: 1_000_000 }}
                            onCommit={async (raw) => {
                              const x = evaluateCell(raw, {
                                ...USD,
                                max: 1_000_000,
                              });
                              if (!x.ok) throw new Error(x.error);
                              setRule(r.id, { monthly: x.stored });
                            }}
                          />
                        </div>
                      ) : r.minHours !== null ||
                        def?.kind === "line_minimum" ? (
                        <ExpressionCell
                          label={`${def?.label} minimum hours`}
                          value={r.minHours}
                          raw={null}
                          spec={HRS}
                          onCommit={async (raw) => {
                            const x = evaluateCell(raw, HRS);
                            if (!x.ok) throw new Error(x.error);
                            setRule(r.id, { minHours: x.stored });
                          }}
                        />
                      ) : null}
                    </td>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={`${def?.label} reason`}
                        className="h-8"
                        placeholder={
                          r.state === "replaced"
                            ? "Required: which detailed scope"
                            : "Optional"
                        }
                        value={r.reason ?? ""}
                        onChange={(e) =>
                          setRule(r.id, { reason: e.target.value })
                        }
                      />
                    </td>
                    <td className="py-1 text-xs">
                      {rep.map((x) => (
                        <div key={`${x.id}-${x.building}`}>
                          {x.building ? (
                            <Badge variant="outline" className="mr-1">
                              {x.building}
                            </Badge>
                          ) : null}
                          {x.addedHours ? `+${x.addedHours} h · ` : ""}
                          {x.addedCost !== null
                            ? `+${money(x.addedCost)} · `
                            : ""}
                          {x.note}
                          {x.warnings.map((w) => (
                            <div key={w} className="text-amber-700">
                              {w}
                            </div>
                          ))}
                        </div>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            Branch & cabling assemblies
          </CardTitle>
          <CardDescription>
            Lumen PRELIMINARY ALLOWANCE profile — disabled until selected.
            Quantities are assumed allowances, never measured; wire/conduit are
            historical templates, not engineered sizing. Rates come from the
            project's selected Price Book.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <div className="flex items-center gap-2">
            <Checkbox
              aria-label="Use preliminary allowance profile"
              checked={asm.enabled}
              onCheckedChange={(v) => setAsm({ enabled: v === true })}
            />
            Use the preliminary allowance profile for this project
          </div>
          {asm.enabled && (
            <div className="grid gap-2 md:grid-cols-2">
              {d.assemblyDefs.map((a) => (
                <div key={a.id} className="rounded-md border p-2">
                  <div className="flex items-center gap-2 font-medium">
                    <Checkbox
                      aria-label={`Assembly ${a.label}`}
                      checked={asm.active.includes(a.id as AssemblyId)}
                      onCheckedChange={(v) =>
                        setAsm({
                          active: v
                            ? [...asm.active, a.id as AssemblyId]
                            : asm.active.filter((x) => x !== a.id),
                        })
                      }
                    />
                    {a.label}
                  </div>
                  <ul className="mt-1 text-xs text-muted-foreground">
                    {a.constituents.map((c) => (
                      <li key={c.id} className="flex items-center gap-2">
                        {c.optional && (
                          <Checkbox
                            aria-label={`Optional ${c.label}`}
                            checked={asm.optionalOn.includes(c.id)}
                            onCheckedChange={(v) =>
                              setAsm({
                                optionalOn: v
                                  ? [...asm.optionalOn, c.id]
                                  : asm.optionalOn.filter((x) => x !== c.id),
                              })
                            }
                          />
                        )}
                        {c.label}: {asm.overrides[c.id]?.perPoint ?? c.perPoint}{" "}
                        FT/point ·
                        <Input
                          aria-label={`${c.label} Price Book item`}
                          className="h-6 w-36 text-xs"
                          placeholder="Price Book key"
                          defaultValue={
                            asm.overrides[c.id]?.key === undefined
                              ? (c.key ?? "")
                              : (asm.overrides[c.id]?.key ?? "")
                          }
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v === (c.key ?? "")) return;
                            setAsm({
                              overrides: {
                                ...asm.overrides,
                                [c.id]: {
                                  ...asm.overrides[c.id],
                                  key: v || null,
                                },
                              },
                            });
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {asm.enabled && (
            <AssemblyScopeForms
              asm={asm}
              setAsm={setAsm}
              buildings={[
                ...new Set(
                  (d.prepared?.assemblies ?? []).map((a) => a.building),
                ),
              ]}
            />
          )}
          {(d.prepared?.assemblies.length ?? 0) > 0 && (
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th>Assembly</th>
                  <th>Building / scope</th>
                  <th>Points</th>
                  <th>Constituent: installed → purchase (stock)</th>
                  <th>Issues</th>
                </tr>
              </thead>
              <tbody>
                {d.prepared?.assemblies.map((a) => (
                  <tr
                    key={`${a.assembly}-${a.building}-${a.scope}`}
                    className="border-b align-top"
                  >
                    <td>{a.assembly}</td>
                    <td>
                      {a.building} / {a.scope}
                    </td>
                    <td>
                      {a.points}
                      {a.suppressed
                        ? ` (${a.suppressed} covered by measured runs)`
                        : ""}
                    </td>
                    <td>
                      {a.constituents.map((c) => (
                        <div key={c.label}>
                          {c.label}: {c.installedFt} FT → {c.purchaseFt ?? "—"}{" "}
                          FT
                          {c.stockPieces !== null
                            ? ` (${c.stockPieces} sticks)`
                            : ""}{" "}
                          · {c.rate}
                        </div>
                      ))}
                    </td>
                    <td className="text-amber-700">{a.issues.join(" ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            Export & issued estimates
          </CardTitle>
          <CardDescription>
            The workbook uses the same saved policy, adjustments and assemblies.
            An issued estimate is frozen: later rate or default edits do not
            change it.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <a
              className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted"
              href={`/api/lighting-export/${takeoffId}`}
            >
              <IconDownload className="size-4" /> Export current estimate
            </a>
            <Input
              aria-label="Issued estimate name"
              className="h-8 w-56"
              placeholder="e.g. Bid issue 1"
              value={snapLabel}
              onChange={(e) => setSnapLabel(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!snapLabel.trim() || dirty || issue.isPending}
              onClick={() => issue.mutate()}
            >
              <IconFileCheck className="size-4" /> Issue snapshot
            </Button>
          </div>
          {d.snapshots.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No issued estimates yet.
            </p>
          ) : (
            <ul className="text-xs">
              {d.snapshots.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center gap-2 border-b py-1"
                >
                  <span className="font-medium">{s.label}</span>
                  <span>{money(s.baseBid)}</span>
                  <span className="text-muted-foreground">
                    {new Date(s.createdAt).toLocaleString()} ·{" "}
                    {s.createdByName ??
                      s.createdByKey ??
                      "identity unavailable"}{" "}
                    · {s.calcVersion}
                  </span>
                  <a
                    className="text-primary underline"
                    href={`/api/lighting-export/${takeoffId}?snapshot=${s.id}`}
                  >
                    Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
