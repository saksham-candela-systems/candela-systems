/**
 * Vendor packages for a bid takeoff: scope/coverage, suppliers, budgets,
 * competing quotes, acceptance with allocations, RFQ preparation, review
 * issues and history. Every number shown comes from the server's prepared
 * estimate (the same one the policy trace, workbook and snapshots use).
 */
import { PackageSupplierProposal } from "@/components/company/package-supplier-proposal";
import {
  IconAlertTriangle,
  IconCheck,
  IconDownload,
  IconFileUpload,
  IconHistory,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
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
import { Label } from "@/components/ui/label";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { lightingTakeoffKey } from "@/hooks/useLightingTakeoff";
import { evaluateCell } from "@/lib/numericExpression";
import type { Allocation, TaxStatus } from "@/lib/vendor/apply";
import {
  type Component,
  COMPONENT_LABEL,
  COMPONENTS,
  LIFECYCLE_LABEL,
  PACKAGE_DEFS,
  PACKAGE_TYPES,
  type PackageType,
  QUOTE_TRANSITIONS,
  type QuoteStatus,
} from "@/lib/vendor/packages";
import {
  acceptQuote,
  createPackage,
  getProjectVendor,
  listSuppliers,
  prepareRfq,
  quoteEvidenceUrl,
  recordPackageDecision,
  saveQuote,
  saveVendorProjectSettings,
  setPackageSuppliers,
  reconfirmQuoteScope,
  transitionQuote,
  updatePackage,
  uploadQuoteEvidence,
  type QuoteInput,
} from "@/services/db/vendorService";

type Data = Awaited<ReturnType<typeof getProjectVendor>>;
type Pkg = Data["packages"][number];
type Quote = Data["quotes"][number];
type Supplier = Awaited<ReturnType<typeof listSuppliers>>[number];

const rid = () => crypto.randomUUID().replace(/-/g, "");
const uid = () => crypto.randomUUID();
const money = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "unknown"
    : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const USD = {
  unit: "usd" as const,
  label: "Amount",
  nullable: true,
  min: 0,
  max: 1e10,
  decimals: 2,
  suffix: "$",
};
const statusVariant = (s: string) =>
  s === "accepted"
    ? "default"
    : s === "declined" || s === "superseded"
      ? "outline"
      : "secondary";

export function VendorPackagesPanel({
  projectId,
  takeoffId,
}: {
  projectId: number;
  takeoffId: number;
}) {
  const qc = useQueryClient();
  const key = ["vendor", projectId, takeoffId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => getProjectVendor({ data: { projectId, takeoffId } }),
  });
  const sups = useQuery({
    queryKey: ["suppliers"],
    queryFn: () => listSuppliers(),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ["estimating", projectId, takeoffId] });
    qc.invalidateQueries({
      queryKey: lightingTakeoffKey(projectId, takeoffId),
    });
    qc.invalidateQueries({ queryKey: ["vendor-dashboard"] });
  };
  const onErr = (e: unknown) =>
    toast.error(e instanceof Error ? e.message : "Could not save.");

  const [newType, setNewType] = useState<PackageType>("lighting");
  const [newBuildings, setNewBuildings] = useState<string[]>([]);
  const [newScopes, setNewScopes] = useState<string[]>([]);
  const create = useMutation({
    mutationFn: () =>
      createPackage({
        data: {
          projectId,
          takeoffId,
          requestId: rid(),
          packageType: newType,
          buildings: newBuildings,
          scopes: newScopes,
        },
      }),
    onSuccess: (r) => {
      toast.success(
        `Package created with ${"lineCount" in r ? r.lineCount : 0} suggested line(s). Review its coverage.`,
      );
      refresh();
    },
    onError: onErr,
  });
  const [rfqSel, setRfqSel] = useState<number[]>([]);
  const rfq = useMutation({
    mutationFn: () =>
      prepareRfq({
        data: { projectId, takeoffId, requestId: rid(), packageIds: rfqSel },
      }),
    onSuccess: (r) => {
      const bin = atob(r.base64);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(
        new Blob([buf], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = r.fileName;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(
        `RFQ v${r.version} prepared (${r.rows} item rows${r.draft ? ", DRAFT" : ""}). Nothing was sent to any vendor.`,
      );
      refresh();
    },
    onError: onErr,
  });
  const settings = useMutation({
    mutationFn: (s: Data["settings"]) =>
      saveVendorProjectSettings({
        data: {
          projectId,
          requestId: rid(),
          legacySubcontracts: s.legacySubcontracts as never,
          alternateSharedCosts: s.alternateSharedCosts as never,
        },
      }),
    onSuccess: refresh,
    onError: onErr,
  });

  if (q.isLoading) return <Skeleton className="h-48 w-full" />;
  if (q.error || !q.data)
    return (
      <Alert variant="destructive">
        <AlertTitle>Vendor packages unavailable</AlertTitle>
        <AlertDescription>
          {q.error instanceof Error ? q.error.message : "Could not load."}
        </AlertDescription>
      </Alert>
    );
  const d = q.data;
  const projectIssues = (d.report?.issues ?? []).filter(
    (i) => i.packageId === null,
  );

  return (
    <Card data-testid="vendor-packages">
      <CardHeader>
        <CardTitle>Vendor packages &amp; quotes</CardTitle>
        <CardDescription>
          Accepted quotes enter the selected pricing policy's material/direct
          bases once. Budgets stay provisional; competing quotes never add up.
          RFQ preparation never sends anything.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field className="w-64">
            <FieldLabel>New package</FieldLabel>
            <NativeSelect
              value={newType}
              onChange={(e) => setNewType(e.target.value as PackageType)}
              aria-label="Package type"
            >
              {PACKAGE_TYPES.map((t) => (
                <NativeSelectOption key={t} value={t}>
                  {PACKAGE_DEFS[t].label} ({PACKAGE_DEFS[t].csi})
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <MultiCheck
            label="Buildings"
            all={d.buildings}
            value={newBuildings}
            onChange={setNewBuildings}
          />
          <MultiCheck
            label="BASE / alternates"
            all={d.scopes}
            value={newScopes}
            onChange={setNewScopes}
          />
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            <IconPlus className="size-4" /> Create package
          </Button>
        </div>

        {(d.legacySubcontracts ?? 0) !== 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
            <span>
              Legacy "Sub-contracts / quotations" entry:{" "}
              <b>{money(d.legacySubcontracts)}</b>
            </span>
            <NativeSelect
              aria-label="Legacy subcontracts decision"
              value={d.settings.legacySubcontracts ?? ""}
              onChange={(e) =>
                settings.mutate({
                  ...d.settings,
                  legacySubcontracts: e.target.value || null,
                })
              }
            >
              <NativeSelectOption value="">Not decided</NativeSelectOption>
              <NativeSelectOption value="unrelated_keep">
                Unrelated allowance — keep
              </NativeSelectOption>
              <NativeSelectOption value="replaced_by_quotes">
                Replaced by linked quotes (field kept, not priced)
              </NativeSelectOption>
            </NativeSelect>
          </div>
        )}
        {projectIssues.some((i) => i.category === "alternate_shared_costs") && (
          <div className="flex items-center gap-2 text-sm">
            <Checkbox
              id="altshared"
              checked={d.settings.alternateSharedCosts === "excluded_confirmed"}
              onCheckedChange={(c) =>
                settings.mutate({
                  ...d.settings,
                  alternateSharedCosts: c ? "excluded_confirmed" : null,
                })
              }
            />
            <Label htmlFor="altshared">
              Confirm alternates exclude job-level cost adjustments
            </Label>
          </div>
        )}
        <IssueList issues={projectIssues} />

        {d.packages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No vendor packages yet. Package supply stays a readiness blocker
            until a package is set up and a quote is accepted.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 rounded-md border p-3">
              <span className="text-sm font-medium">RFQ workbook:</span>
              {d.packages.map((p) => (
                <span key={p.id} className="flex items-center gap-1 text-sm">
                  <Checkbox
                    id={`rfq-${p.id}`}
                    checked={rfqSel.includes(p.id)}
                    onCheckedChange={(c) =>
                      setRfqSel((s) =>
                        c ? [...s, p.id] : s.filter((x) => x !== p.id),
                      )
                    }
                  />
                  <Label htmlFor={`rfq-${p.id}`}>{p.label}</Label>
                </span>
              ))}
              <Button
                variant="outline"
                size="sm"
                disabled={!rfqSel.length || rfq.isPending}
                onClick={() => rfq.mutate()}
              >
                <IconDownload className="size-4" /> Prepare &amp; download RFQ
              </Button>
              {d.rfqs[0] && (
                <span className="text-xs text-muted-foreground">
                  Last: v{d.rfqs[0].version}
                  {d.rfqs[0].draft ? " (draft)" : ""} by{" "}
                  {d.rfqs[0].createdByKey ?? "unknown user"} ·{" "}
                  {d.rfqs[0].createdAt.slice(0, 16).replace("T", " ")} · not
                  sent
                </span>
              )}
            </div>
            {d.packages.map((p) => (
              <PackageCard
                key={p.id}
                pkg={p}
                data={d}
                suppliers={sups.data ?? []}
                onChanged={refresh}
              />
            ))}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function MultiCheck({
  label,
  all,
  value,
  onChange,
}: {
  label: string;
  all: string[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">
        {label} (none = all)
      </span>
      <div className="flex flex-wrap gap-2">
        {all.map((b) => (
          <span key={b} className="flex items-center gap-1 text-sm">
            <Checkbox
              id={`${label}-${b}`}
              checked={value.includes(b)}
              onCheckedChange={(c) =>
                onChange(c ? [...value, b] : value.filter((x) => x !== b))
              }
            />
            <Label htmlFor={`${label}-${b}`}>{b}</Label>
          </span>
        ))}
      </div>
    </div>
  );
}

type Issue = NonNullable<Data["report"]>["issues"][number];
function IssueList({
  issues,
  onResolve,
}: {
  issues: Issue[];
  onResolve?: (i: Issue) => void;
}) {
  if (!issues.length) return null;
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {issues.map((i) => (
        <li key={i.id} className="flex items-start gap-2">
          <IconAlertTriangle
            className={
              i.severity === "blocker" && !i.resolution
                ? "mt-0.5 size-4 shrink-0 text-destructive"
                : "mt-0.5 size-4 shrink-0 text-muted-foreground"
            }
          />
          <span className="flex-1">
            <Badge variant="outline" className="mr-1">
              {i.category.replace(/_/g, " ")}
            </Badge>
            {i.message}
            {i.impact !== null && (
              <span className="text-muted-foreground">
                {" "}
                · impact {money(i.impact)}
              </span>
            )}
            {i.resolution && (
              <span className="text-muted-foreground">
                {" "}
                · resolved by {i.resolution.by ?? "?"}: {i.resolution.reason}
              </span>
            )}
          </span>
          {onResolve && !i.resolution && i.acknowledgeable && (
            <Button size="sm" variant="ghost" onClick={() => onResolve(i)}>
              Record review
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function PackageCard({
  pkg,
  data,
  suppliers,
  onChanged,
}: {
  pkg: Pkg;
  data: Data;
  suppliers: Supplier[];
  onChanged: () => void;
}) {
  const onErr = (e: unknown) =>
    toast.error(e instanceof Error ? e.message : "Could not save.");
  const rep = data.report?.packages.find((x) => x.id === pkg.id);
  const issues = (data.report?.issues ?? []).filter(
    (i) => i.packageId === pkg.id,
  );
  const quotes = data.quotes.filter((q) => q.packageId === pkg.id);
  const rows = (data.report?.rows ?? []).filter((r) => r.packageId === pkg.id);
  const patch = useMutation({
    mutationFn: (v: {
      patch: Parameters<typeof updatePackage>[0]["data"]["patch"];
      reason?: string;
    }) =>
      updatePackage({
        data: {
          packageId: pkg.id,
          requestId: rid(),
          baseRevision: pkg.revision,
          patch: v.patch,
          reason: v.reason ?? null,
        },
      }),
    onSuccess: onChanged,
    onError: onErr,
  });
  const decide = useMutation({
    mutationFn: (v: {
      kind: "budget_exception" | "clear_budget_exception" | "resolve_issue";
      issueId?: string;
      reason: string;
    }) =>
      recordPackageDecision({
        data: { packageId: pkg.id, requestId: rid(), ...v },
      }),
    onSuccess: onChanged,
    onError: onErr,
  });
  const [quoteOpen, setQuoteOpen] = useState<{ revise: Quote | null } | null>(
    null,
  );
  const [accept, setAccept] = useState<Quote | null>(null);
  const supName = (s: Pkg["suppliers"][number]) =>
    s.supplierId
      ? (suppliers.find((x) => x.id === s.supplierId)?.name ?? "?")
      : (s.customName ?? "?");

  return (
    <Card data-testid={`package-${pkg.id}`}>
      <CardHeader className="pb-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {pkg.label}
          <Badge variant="outline">
            CSI {pkg.csi}
            {pkg.csiTitle ? ` ${pkg.csiTitle}` : ""} ·{" "}
            {pkg.csiSource === "project_spec" ? "project spec" : "suggested"}
          </Badge>
          <Badge variant={statusVariant(pkg.lifecycle)}>
            {LIFECYCLE_LABEL[pkg.lifecycle]}
          </Badge>
          {rep && (
            <Badge variant={rep.basis === "accepted" ? "default" : "secondary"}>
              basis: {rep.basis.replace(/_/g, " ")}
              {rep.accepted !== null
                ? ` · accepted ${money(rep.accepted)}`
                : ""}
              {rep.budget !== null
                ? ` · budget ${money(rep.budget)} (provisional)`
                : ""}
            </Badge>
          )}
          {pkg.fictional && <Badge variant="outline">test fixture</Badge>}
        </CardTitle>
        <CardDescription>
          {pkg.buildings.join(", ") || "all buildings"} ·{" "}
          {pkg.scopes.join(", ") || "all scopes"} · {pkg.lineIds.length} covered
          line(s){rep ? ` · ${rep.uncoveredLines} without accepted supply` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="quotes">
          <TabsList>
            <TabsTrigger value="quotes">Quotes ({quotes.length})</TabsTrigger>
            <TabsTrigger value="scope">Scope &amp; responsibility</TabsTrigger>
            <TabsTrigger value="suppliers">Suppliers</TabsTrigger>
            <TabsTrigger value="budget">Budget</TabsTrigger>
            <TabsTrigger value="issues">
              Issues (
              {
                issues.filter((i) => i.severity === "blocker" && !i.resolution)
                  .length
              }
              )
            </TabsTrigger>
            <TabsTrigger value="history">
              <IconHistory className="size-4" /> History
            </TabsTrigger>
          </TabsList>

          <TabsContent value="quotes" className="flex flex-col gap-3">
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setQuoteOpen({ revise: null })}>
                <IconPlus className="size-4" /> Enter quote
              </Button>
            </div>
            {quotes.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Supplier / quote</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead>Valid until</TableHead>
                    <TableHead>Review findings</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {quotes.map((q) => (
                    <QuoteRow
                      key={q.id}
                      q={q}
                      asOf={data.asOf}
                      onChanged={onChanged}
                      onAccept={() => setAccept(q)}
                      onRevise={() => setQuoteOpen({ revise: q })}
                    />
                  ))}
                </TableBody>
              </Table>
            )}
            {rows.length > 0 && (
              <div className="rounded-md border p-3">
                <p className="mb-2 text-sm font-medium">
                  Normalized cost components in the estimate
                </p>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Quote</TableHead>
                      <TableHead>Bucket</TableHead>
                      <TableHead>Component</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Policy base</TableHead>
                      <TableHead>Explanation</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow
                        key={`${r.quoteId}-${r.component}-${r.building}-${r.scope}-${r.base}`}
                      >
                        <TableCell>
                          #{r.quoteId} r{r.revisionNo}
                        </TableCell>
                        <TableCell>
                          {r.building} {r.scope}
                        </TableCell>
                        <TableCell>{COMPONENT_LABEL[r.component]}</TableCell>
                        <TableCell className="text-right">
                          {money(r.amount)}
                        </TableCell>
                        <TableCell>{r.base}</TableCell>
                        <TableCell className="max-w-96 whitespace-normal text-xs">
                          {r.explanation}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="scope">
            <ScopeEditor
              pkg={pkg}
              data={data}
              onSave={(p, reason) => patch.mutate({ patch: p, reason })}
            />
          </TabsContent>

          <TabsContent value="suppliers">
            <SupplierPicker
              pkg={pkg}
              suppliers={suppliers}
              supName={supName}
              onChanged={onChanged}
            />
          </TabsContent>

          <TabsContent value="budget">
            <BudgetEditor
              pkg={pkg}
              data={data}
              onSave={(budget) => patch.mutate({ patch: { budget } })}
              onSmallFa={(smallFa) => patch.mutate({ patch: { smallFa } })}
              smallFaResult={rep?.smallFa ?? null}
              onException={(reason) =>
                decide.mutate({ kind: "budget_exception", reason })
              }
              onClearException={() =>
                decide.mutate({
                  kind: "clear_budget_exception",
                  reason: "cleared",
                })
              }
            />
          </TabsContent>

          <TabsContent value="issues">
            {issues.length ? (
              <IssueList
                issues={issues}
                onResolve={(i) => {
                  const reason = window.prompt(
                    `Record the review for: ${i.message}`,
                  );
                  if (reason)
                    decide.mutate({
                      kind: "resolve_issue",
                      issueId: i.id,
                      reason,
                    });
                }}
              />
            ) : (
              <p className="text-sm text-muted-foreground">No open issues.</p>
            )}
          </TabsContent>

          <TabsContent value="history">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.events
                  .filter((e) => e.packageId === pkg.id)
                  .map((e) => (
                    <TableRow key={e.id}>
                      <TableCell className="text-xs">
                        {e.createdAt.slice(0, 19).replace("T", " ")}
                      </TableCell>
                      <TableCell className="text-xs">
                        {e.actorName ?? e.actorKey ?? "unknown (no profile)"}
                      </TableCell>
                      <TableCell className="text-xs">
                        {e.action}
                        {e.quoteId ? ` #${e.quoteId}` : ""}
                      </TableCell>
                      <TableCell className="text-xs">
                        {e.fromStatus ? `${e.fromStatus} → ` : ""}
                        {e.toStatus ?? ""}
                      </TableCell>
                      <TableCell className="max-w-80 whitespace-normal text-xs">
                        {e.reason ?? ""}
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </TabsContent>
        </Tabs>
      </CardContent>
      {quoteOpen && (
        <QuoteDialog
          pkg={pkg}
          data={data}
          suppliers={suppliers}
          revise={quoteOpen.revise}
          onClose={() => setQuoteOpen(null)}
          onSaved={() => {
            setQuoteOpen(null);
            onChanged();
          }}
        />
      )}
      {accept && (
        <AcceptDialog
          q={accept}
          others={quotes.filter(
            (x) => x.status === "accepted" && x.id !== accept.id,
          )}
          onClose={() => setAccept(null)}
          onDone={() => {
            setAccept(null);
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

function QuoteRow({
  q,
  asOf,
  onChanged,
  onAccept,
  onRevise,
}: {
  q: Quote;
  asOf: string;
  onChanged: () => void;
  onAccept: () => void;
  onRevise: () => void;
}) {
  const move = useMutation({
    mutationFn: (v: { to: QuoteStatus; reason?: string | null }) =>
      transitionQuote({
        data: {
          quoteId: q.id,
          requestId: rid(),
          baseRevision: q.revision,
          to: v.to,
          reason: v.reason ?? null,
        },
      }),
    onSuccess: onChanged,
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  const upload = useMutation({
    mutationFn: async (f: File) => {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i += 0x8000)
        bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return uploadQuoteEvidence({
        data: {
          quoteId: q.id,
          requestId: rid(),
          fileName: f.name,
          base64: btoa(bin),
          contentType: f.type,
        },
      });
    },
    onSuccess: () => {
      toast.success(
        "Attachment stored as evidence (not read as instructions).",
      );
      onChanged();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Upload failed."),
  });
  const expired = q.validUntil !== null && q.validUntil < asOf;
  const nexts = QUOTE_TRANSITIONS[q.status].filter((s) => s !== "accepted");
  return (
    <TableRow data-testid={`quote-${q.id}`}>
      <TableCell className="whitespace-normal">
        <div className="font-medium">{q.supplierName}</div>
        <div className="text-xs text-muted-foreground">
          #{q.id} · {q.quoteNumber ?? "no number"} · rev {q.revisionNo} ·{" "}
          {q.firm ? "firm" : "not firm"} · tax{" "}
          {q.normalization.taxStatus.replace(/_/g, " ")}
        </div>
        {q.evidence.map((e) => (
          <button
            type="button"
            key={e.sha256}
            className="block text-xs underline"
            onClick={async () => {
              try {
                const r = await quoteEvidenceUrl({
                  data: { quoteId: q.id, sha256: e.sha256 },
                });
                window.open(r.url, "_blank", "noopener");
              } catch (err) {
                toast.error(
                  err instanceof Error ? err.message : "Could not open.",
                );
              }
            }}
          >
            {e.name} · sha256 {e.sha256.slice(0, 10)}…
          </button>
        ))}
        {q.decisionReason && (
          <div className="text-xs text-muted-foreground">
            Decision: {q.decisionReason} ({q.reviewerKey ?? "?"}
            {q.decidedAt
              ? `, ${q.decidedAt.slice(0, 16).replace("T", " ")}`
              : ""}
            )
          </div>
        )}
      </TableCell>
      <TableCell>
        <Badge variant={statusVariant(q.status)}>
          {LIFECYCLE_LABEL[q.status]}
        </Badge>
        {expired && (
          <Badge variant="destructive" className="ml-1">
            expired
          </Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        {money(q.amount)}
        {q.amountRaw && q.amountRaw !== String(q.amount) && (
          <div className="text-xs text-muted-foreground">= {q.amountRaw}</div>
        )}
      </TableCell>
      <TableCell>{q.validUntil ?? "—"}</TableCell>
      <TableCell className="max-w-80 whitespace-normal text-xs">
        {q.discrepancies.length ? (
          <ul className="list-disc pl-4">
            {q.discrepancies.map((x) => (
              <li key={`${x.kind}-${x.message}`}>
                <b>{x.kind.replace(/_/g, " ")}</b>: {x.message}
              </li>
            ))}
          </ul>
        ) : (
          "No discrepancy flagged (review evidence; not authoritative)"
        )}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex flex-wrap justify-end gap-1">
          {nexts.map((s) => (
            <Button
              key={s}
              size="sm"
              variant="outline"
              disabled={move.isPending}
              onClick={() => {
                const needs = s === "declined" || s === "superseded";
                const reason = needs
                  ? window.prompt(`Reason for ${LIFECYCLE_LABEL[s]}`)
                  : null;
                if (needs && !reason) return;
                move.mutate({ to: s, reason });
              }}
            >
              {LIFECYCLE_LABEL[s]}
            </Button>
          ))}
          {q.status === "accepted" && (
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const reason = window.prompt(
                  "Why does the accepted price still cover the current scope?",
                );
                if (!reason) return;
                try {
                  await reconfirmQuoteScope({
                    data: {
                      quoteId: q.id,
                      requestId: rid(),
                      baseRevision: q.revision,
                      reason,
                    },
                  });
                  onChanged();
                } catch (e) {
                  toast.error(
                    e instanceof Error ? e.message : "Could not save.",
                  );
                }
              }}
            >
              Re-confirm scope
            </Button>
          )}
          {q.status === "under_review" && (
            <Button size="sm" onClick={onAccept}>
              <IconCheck className="size-4" /> Accept…
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onRevise}>
            New revision
          </Button>
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 text-xs hover:bg-accent">
            <IconFileUpload className="size-4" /> Attach
            <input
              type="file"
              className="sr-only"
              accept=".pdf,.txt,.png,.jpg,.jpeg,.xlsx,.eml"
              onChange={(e) =>
                e.target.files?.[0] && upload.mutate(e.target.files[0])
              }
            />
          </label>
        </div>
      </TableCell>
    </TableRow>
  );
}

function AcceptDialog({
  q,
  others,
  onClose,
  onDone,
}: {
  q: Quote;
  others: Quote[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [replace, setReplace] = useState<number[]>([]);
  const [requestId] = useState(rid);
  const m = useMutation({
    mutationFn: () =>
      acceptQuote({
        data: {
          quoteId: q.id,
          requestId,
          baseRevision: q.revision,
          reason,
          replaceQuoteIds: replace,
        },
      }),
    onSuccess: (r) => {
      toast.success(
        r.status === "duplicate"
          ? "Already accepted (retry ignored)."
          : `Accepted${r.superseded.length ? `; superseded #${r.superseded.join(", #")}` : ""}. The estimate was repriced.`,
      );
      onDone();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not accept."),
  });
  const alloc = q.allocations.reduce((s, a) => s + a.amount, 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Accept {q.supplierName} quote #{q.id}
          </DialogTitle>
          <DialogDescription>
            {money(q.amount)} · allocated {money(alloc)}
            {Math.round(alloc * 100) !== Math.round((q.amount ?? 0) * 100)
              ? ` — ${money((q.amount ?? 0) - alloc)} unallocated will block complete totals`
              : " — reconciles"}
          </DialogDescription>
        </DialogHeader>
        <Table>
          <TableBody>
            {q.allocations.map((a) => (
              <TableRow key={`${a.building}-${a.scope}`}>
                <TableCell>{a.building}</TableCell>
                <TableCell>{a.scope}</TableCell>
                <TableCell className="text-right">{money(a.amount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {others.length > 0 && (
          <div className="flex flex-col gap-1 text-sm">
            <span>Replace currently accepted coverage (supersede):</span>
            {others.map((o) => (
              <span key={o.id} className="flex items-center gap-2">
                <Checkbox
                  id={`rep-${o.id}`}
                  checked={replace.includes(o.id)}
                  onCheckedChange={(c) =>
                    setReplace((s) =>
                      c ? [...s, o.id] : s.filter((x) => x !== o.id),
                    )
                  }
                />
                <Label htmlFor={`rep-${o.id}`}>
                  #{o.id} {o.supplierName} {money(o.amount)}
                </Label>
              </span>
            ))}
          </div>
        )}
        <Field>
          <FieldLabel>Acceptance reason</FieldLabel>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-label="Acceptance reason"
          />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!reason.trim() || m.isPending}
            onClick={() => m.mutate()}
          >
            Accept quote
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function QuoteDialog({
  pkg,
  data,
  suppliers,
  revise,
  onClose,
  onSaved,
}: {
  pkg: Pkg;
  data: Data;
  suppliers: Supplier[];
  revise: Quote | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const r = revise;
  const [supplierId, setSupplierId] = useState<number | null>(
    r?.supplierId ??
      pkg.suppliers.find((s) => s.role === "preferred")?.supplierId ??
      null,
  );
  const [custom, setCustom] = useState(
    r && !r.supplierId ? r.supplierName : "",
  );
  const [num, setNum] = useState(r?.quoteNumber ?? "");
  const [qdate, setQdate] = useState(r?.quoteDate ?? "");
  const [valid, setValid] = useState(r?.validUntil ?? "");
  const [amountRaw, setAmountRaw] = useState(r?.amountRaw ?? "");
  const [firm, setFirm] = useState(r?.firm ?? true);
  const [tax, setTax] = useState<TaxStatus>(
    r?.normalization.taxStatus ?? "unknown",
  );
  const [comps, setComps] = useState<
    { k: string; component: Component; raw: string }[]
  >(
    r?.normalization.components.map((c) => ({
      k: uid(),
      component: c.component,
      raw: String(c.amount),
    })) ?? [{ k: uid(), component: "supply", raw: "" }],
  );
  const lineSet = useMemo(() => new Set(pkg.lineIds), [pkg.lineIds]);
  const pkgLines = data.lines.filter((l) => lineSet.has(l.id));
  const [covered, setCovered] = useState<string[]>(
    r ? r.coverage.map((c) => c.lineId) : pkgLines.map((l) => l.id),
  );
  const [allocs, setAllocs] = useState<
    { k: string; building: string; scope: string; raw: string }[]
  >(
    r?.allocations.map((a) => ({ ...a, k: uid(), raw: String(a.amount) })) ??
      [],
  );
  const [items, setItems] = useState(
    r?.vendorItems
      .map((i) =>
        [i.item, i.description, i.qty, i.unit, i.manufacturer, i.model]
          .map((x) => x ?? "")
          .join(" | "),
      )
      .join("\n") ?? "",
  );
  const [included, setIncluded] = useState(r?.included ?? "");
  const [excluded, setExcluded] = useState(r?.excluded ?? "");
  const [treat, setTreat] = useState<string>(r?.subcontractTreatment ?? "");
  const [status, setStatus] = useState<
    "received" | "requested" | "rfq_prepared"
  >("received");
  const [requestId] = useState(rid);
  const amt = evaluateCell(amountRaw, USD);
  const compVals = comps.map((c) => evaluateCell(c.raw, USD));
  const compSum = compVals.reduce(
    (s, v) => s + (v.ok && v.stored !== null ? v.stored : 0),
    0,
  );
  const allocVals = allocs.map((a) => evaluateCell(a.raw, USD));
  const allocSum = allocVals.reduce(
    (s, v) => s + (v.ok && v.stored !== null ? v.stored : 0),
    0,
  );
  const total = amt.ok ? amt.stored : null;
  const coveredComps = [...new Set(comps.map((c) => c.component))];
  const m = useMutation({
    mutationFn: () => {
      const bad = [...compVals, ...allocVals].find((v) => !v.ok);
      if (bad && !bad.ok) throw new Error(bad.error);
      const quote: QuoteInput = {
        supplierId,
        supplierName: supplierId ? null : custom,
        contact: null,
        quoteNumber: num || null,
        quoteDate: qdate || null,
        validUntil: valid || null,
        currency: "USD",
        amountRaw,
        firm,
        normalization: {
          components: comps.map((c, i) => ({
            component: c.component,
            amount: (compVals[i].ok && compVals[i].stored) || 0,
          })),
          taxStatus: tax,
        },
        coverage: covered.map((lineId) => ({
          lineId,
          components: coveredComps,
        })),
        allocations: allocs.map((a, i) => ({
          building: a.building,
          scope: a.scope,
          amount: (allocVals[i].ok && allocVals[i].stored) || 0,
        })) as Allocation[],
        included: included || null,
        excluded: excluded || null,
        alternatives: null,
        vendorItems: items
          .split("\n")
          .map((l) => l.split("|").map((x) => x.trim()))
          .filter((p) => p.some(Boolean))
          .map(([item, description, qty, unit, manufacturer, model]) => ({
            item: item || null,
            description: description ?? "",
            qty: qty && Number.isFinite(Number(qty)) ? Number(qty) : null,
            unit: unit || null,
            manufacturer: manufacturer || null,
            model: model || null,
            building: null,
          })),
        subcontractTreatment: (treat ||
          null) as QuoteInput["subcontractTreatment"],
        status,
      };
      return saveQuote({
        data: {
          packageId: pkg.id,
          requestId,
          reviseQuoteId: r?.id ?? null,
          quote,
        },
      });
    },
    onSuccess: () => {
      toast.success("Quote recorded (received — not accepted).");
      onSaved();
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  const buckets = [
    ...new Set(
      pkgLines
        .filter((l) => covered.includes(l.id))
        .map((l) => `${l.building}|${l.scope}`),
    ),
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {r ? `New revision of quote #${r.id}` : "Enter vendor quote"} —{" "}
            {pkg.label}
          </DialogTitle>
          <DialogDescription>
            Manual reviewed entry. Record what the vendor's document says; any
            attachment is evidence only.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel>Supplier</FieldLabel>
              <NativeSelect
                aria-label="Supplier"
                value={supplierId ?? ""}
                onChange={(e) =>
                  setSupplierId(e.target.value ? Number(e.target.value) : null)
                }
              >
                <NativeSelectOption value="">
                  Project-specific supplier…
                </NativeSelectOption>
                {suppliers.map((s) => (
                  <NativeSelectOption key={s.id} value={s.id}>
                    {s.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {!supplierId && (
              <Field>
                <FieldLabel>Project-specific supplier name</FieldLabel>
                <Input
                  aria-label="Custom supplier"
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                />
              </Field>
            )}
            <Field>
              <FieldLabel>Quote number</FieldLabel>
              <Input
                aria-label="Quote number"
                value={num}
                onChange={(e) => setNum(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Quote date</FieldLabel>
              <Input
                type="date"
                aria-label="Quote date"
                value={qdate}
                onChange={(e) => setQdate(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Valid until</FieldLabel>
              <Input
                type="date"
                aria-label="Valid until"
                value={valid}
                onChange={(e) => setValid(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Quoted total (USD, arithmetic allowed)</FieldLabel>
              <Input
                aria-label="Quote amount"
                value={amountRaw}
                onChange={(e) => setAmountRaw(e.target.value)}
              />
              <span className="text-xs text-muted-foreground">
                {amt.ok ? `= ${money(amt.stored)}` : amt.error}
              </span>
            </Field>
            <Field>
              <FieldLabel>Sales tax</FieldLabel>
              <NativeSelect
                aria-label="Tax status"
                value={tax}
                onChange={(e) => setTax(e.target.value as TaxStatus)}
              >
                <NativeSelectOption value="unknown">
                  Not decided
                </NativeSelectOption>
                <NativeSelectOption value="excluded">
                  Excluded (policy tax applies)
                </NativeSelectOption>
                <NativeSelectOption value="included_itemized">
                  Included and itemized
                </NativeSelectOption>
                <NativeSelectOption value="included_not_itemized">
                  Included, not itemized (blocks)
                </NativeSelectOption>
                <NativeSelectOption value="not_applicable">
                  Not applicable
                </NativeSelectOption>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel>Initial status</FieldLabel>
              <NativeSelect
                aria-label="Initial status"
                value={status}
                onChange={(e) => setStatus(e.target.value as typeof status)}
              >
                <NativeSelectOption value="received">
                  Received
                </NativeSelectOption>
                <NativeSelectOption value="requested">
                  Requested (awaiting)
                </NativeSelectOption>
                <NativeSelectOption value="rfq_prepared">
                  RFQ prepared (not sent)
                </NativeSelectOption>
              </NativeSelect>
            </Field>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Checkbox
              id="firm"
              checked={firm}
              onCheckedChange={(c) => setFirm(c === true)}
            />
            <Label htmlFor="firm">
              Firm quote (excluded from optional escalation)
            </Label>
          </div>
          <div>
            <p className="text-sm font-medium">
              What the amount covers (must reconcile)
            </p>
            {comps.map((c, i) => (
              <div key={c.k} className="mt-1 flex items-center gap-2">
                <NativeSelect
                  aria-label={`Component ${i + 1}`}
                  value={c.component}
                  onChange={(e) =>
                    setComps((s) =>
                      s.map((x, j) =>
                        j === i
                          ? { ...x, component: e.target.value as Component }
                          : x,
                      ),
                    )
                  }
                >
                  {COMPONENTS.map((k) => (
                    <NativeSelectOption key={k} value={k}>
                      {COMPONENT_LABEL[k]}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Input
                  aria-label={`Component ${i + 1} amount`}
                  className="w-40"
                  value={c.raw}
                  onChange={(e) =>
                    setComps((s) =>
                      s.map((x, j) =>
                        j === i ? { ...x, raw: e.target.value } : x,
                      ),
                    )
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setComps((s) => s.filter((_, j) => j !== i))}
                >
                  Remove
                </Button>
              </div>
            ))}
            <div className="mt-1 flex items-center gap-3 text-xs">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setComps((s) => [
                    ...s,
                    { k: uid(), component: "freight", raw: "" },
                  ])
                }
              >
                Add component
              </Button>
              <span
                className={
                  total !== null &&
                  Math.round(compSum * 100) !== Math.round(total * 100)
                    ? "text-destructive"
                    : "text-muted-foreground"
                }
              >
                components {money(compSum)} / quote {money(total)}
              </span>
            </div>
          </div>
          {coveredComps.some((c) =>
            [
              "installation",
              "connections",
              "programming",
              "supporting_work",
              "subcontract",
            ].includes(c),
          ) && (
            <Field>
              <FieldLabel>Vendor work — policy treatment</FieldLabel>
              <NativeSelect
                aria-label="Subcontract treatment"
                value={treat}
                onChange={(e) => setTreat(e.target.value)}
              >
                <NativeSelectOption value="">
                  Not chosen (blocks)
                </NativeSelectOption>
                <NativeSelectOption value="material_base">
                  Material base (tax/markups per policy)
                </NativeSelectOption>
                <NativeSelectOption value="direct_adjustment">
                  Direct cost, untaxed (BASE only)
                </NativeSelectOption>
                <NativeSelectOption value="after_markup">
                  After markups, before bond (BASE only)
                </NativeSelectOption>
              </NativeSelect>
            </Field>
          )}
          <div>
            <p className="text-sm font-medium">
              Covered lines ({covered.length}/{pkgLines.length}) — uncovered
              lines keep needing a quote
            </p>
            <div className="max-h-40 overflow-y-auto rounded-md border p-2">
              {pkgLines.map((l) => (
                <div key={l.id} className="flex items-center gap-2 text-xs">
                  <Checkbox
                    id={`cov-${l.id}`}
                    checked={covered.includes(l.id)}
                    onCheckedChange={(c) =>
                      setCovered((s) =>
                        c ? [...s, l.id] : s.filter((x) => x !== l.id),
                      )
                    }
                  />
                  <Label
                    htmlFor={`cov-${l.id}`}
                    className="text-xs font-normal"
                  >
                    {l.building} {l.scope} · {l.description} · {l.qty ?? "?"}{" "}
                    {l.unit}
                  </Label>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="text-sm font-medium">
              Allocation by building / BASE-alternate (required when the quote
              spans more than one)
            </p>
            {allocs.map((a, i) => (
              <div key={a.k} className="mt-1 flex items-center gap-2">
                <NativeSelect
                  aria-label={`Allocation ${i + 1} building`}
                  value={a.building}
                  onChange={(e) =>
                    setAllocs((s) =>
                      s.map((x, j) =>
                        j === i ? { ...x, building: e.target.value } : x,
                      ),
                    )
                  }
                >
                  {data.buildings.map((b) => (
                    <NativeSelectOption key={b} value={b}>
                      {b}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label={`Allocation ${i + 1} scope`}
                  value={a.scope}
                  onChange={(e) =>
                    setAllocs((s) =>
                      s.map((x, j) =>
                        j === i ? { ...x, scope: e.target.value } : x,
                      ),
                    )
                  }
                >
                  {data.scopes.map((b) => (
                    <NativeSelectOption key={b} value={b}>
                      {b}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Input
                  aria-label={`Allocation ${i + 1} amount`}
                  className="w-40"
                  value={a.raw}
                  onChange={(e) =>
                    setAllocs((s) =>
                      s.map((x, j) =>
                        j === i ? { ...x, raw: e.target.value } : x,
                      ),
                    )
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setAllocs((s) => s.filter((_, j) => j !== i))}
                >
                  Remove
                </Button>
              </div>
            ))}
            <div className="mt-1 flex items-center gap-3 text-xs">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const [b, s] = (
                    buckets[allocs.length] ??
                    buckets[0] ??
                    `${data.buildings[0] ?? ""}|BASE`
                  ).split("|");
                  setAllocs((x) => [
                    ...x,
                    { k: uid(), building: b, scope: s, raw: "" },
                  ]);
                }}
              >
                Add allocation
              </Button>
              <span
                className={
                  allocs.length &&
                  total !== null &&
                  Math.round(allocSum * 100) !== Math.round(total * 100)
                    ? "text-destructive"
                    : "text-muted-foreground"
                }
              >
                allocated {money(allocSum)} / {money(total)}
                {!allocs.length && buckets.length === 1
                  ? " (single bucket — allocated automatically)"
                  : ""}
              </span>
            </div>
          </div>
          <Field>
            <FieldLabel>
              Vendor item list — one per line: type | description | qty | unit |
              manufacturer | model
            </FieldLabel>
            <Textarea
              aria-label="Vendor items"
              rows={3}
              value={items}
              onChange={(e) => setItems(e.target.value)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel>Included (as stated)</FieldLabel>
              <Textarea
                aria-label="Included"
                value={included}
                onChange={(e) => setIncluded(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel>Excluded (as stated)</FieldLabel>
              <Textarea
                aria-label="Excluded"
                value={excluded}
                onChange={(e) => setExcluded(e.target.value)}
              />
            </Field>
          </div>
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={m.isPending || !amt.ok} onClick={() => m.mutate()}>
            Save quote
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ScopeEditor({
  pkg,
  data,
  onSave,
}: {
  pkg: Pkg;
  data: Data;
  onSave: (
    p: Parameters<typeof updatePackage>[0]["data"]["patch"],
    reason?: string,
  ) => void;
}) {
  const [csi, setCsi] = useState(pkg.csi);
  const [title, setTitle] = useState(pkg.csiTitle ?? "");
  const [resp, setResp] = useState(pkg.responsibility);
  const [req, setReq] = useState(pkg.requirements ?? "");
  const [lines, setLines] = useState(pkg.lineIds);
  const candidates = data.lines.filter(
    (l) => l.packageType === pkg.packageType || pkg.lineIds.includes(l.id),
  );
  const parties = ["", "candela", "vendor", "owner", "others"];
  return (
    <FieldGroup>
      <div className="grid grid-cols-3 gap-3">
        <Field>
          <FieldLabel>CSI section (project spec)</FieldLabel>
          <Input
            aria-label="CSI"
            value={csi}
            onChange={(e) => setCsi(e.target.value)}
          />
        </Field>
        <Field className="col-span-2">
          <FieldLabel>Specification title</FieldLabel>
          <Input
            aria-label="CSI title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
      </div>
      <div className="grid grid-cols-4 gap-3">
        {(["furnish", "install", "connect", "program"] as const).map((k) => (
          <Field key={k}>
            <FieldLabel className="capitalize">
              {k === "program" ? "program / test" : k}
            </FieldLabel>
            <NativeSelect
              aria-label={`Responsibility ${k}`}
              value={resp[k] ?? ""}
              onChange={(e) =>
                setResp({ ...resp, [k]: (e.target.value || null) as never })
              }
            >
              {parties.map((p) => (
                <NativeSelectOption key={p} value={p}>
                  {p || "not set"}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        ))}
      </div>
      <Field>
        <FieldLabel>Requirements / inclusions for vendors</FieldLabel>
        <Textarea
          aria-label="Requirements"
          value={req}
          onChange={(e) => setReq(e.target.value)}
        />
      </Field>
      <div>
        <p className="text-sm font-medium">Package lines ({lines.length})</p>
        <div className="max-h-48 overflow-y-auto rounded-md border p-2">
          {candidates.map((l) => (
            <div key={l.id} className="flex items-center gap-2 text-xs">
              <Checkbox
                id={`pl-${pkg.id}-${l.id}`}
                checked={lines.includes(l.id)}
                onCheckedChange={(c) =>
                  setLines((s) =>
                    c ? [...s, l.id] : s.filter((x) => x !== l.id),
                  )
                }
              />
              <Label
                htmlFor={`pl-${pkg.id}-${l.id}`}
                className="text-xs font-normal"
              >
                {l.building} {l.scope} · {l.description} · {l.qty ?? "?"}{" "}
                {l.unit}
                {l.model
                  ? ` · ${l.manufacturer ?? ""} ${l.model}`
                  : " · no model"}
              </Label>
            </div>
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() =>
            onSave({
              csi,
              csiTitle: title || null,
              csiSource:
                title ||
                csi !== PACKAGE_DEFS[pkg.packageType as PackageType].csi
                  ? "project_spec"
                  : "suggested",
              responsibility: resp,
              requirements: req || null,
              lineIds: lines,
            })
          }
        >
          Save scope
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            if (pkg.lifecycle === "not_required")
              return onSave({ notRequired: false });
            const reason = window.prompt(
              "Why is no vendor quote required for this package?",
            );
            if (reason) onSave({ notRequired: true }, reason);
          }}
        >
          {pkg.lifecycle === "not_required"
            ? "Mark required"
            : "Mark not required…"}
        </Button>
      </div>
    </FieldGroup>
  );
}

function SupplierPicker({
  pkg,
  suppliers,
  supName,
  onChanged,
}: {
  pkg: Pkg;
  suppliers: Supplier[];
  supName: (s: Pkg["suppliers"][number]) => string;
  onChanged: () => void;
}) {
  const [sel, setSel] = useState<string>("");
  const [custom, setCustom] = useState("");
  const m = useMutation({
    mutationFn: (
      entries: {
        supplierId: number | null;
        customName: string | null;
        role: "preferred" | "alternate";
      }[],
    ) =>
      setPackageSuppliers({
        data: {
          packageId: pkg.id,
          requestId: rid(),
          baseRevision: pkg.revision,
          entries,
        },
      }),
    onSuccess: onChanged,
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  const cur = pkg.suppliers.map((s) => ({
    supplierId: s.supplierId,
    customName: s.customName,
    role: s.role,
  }));
  const eligible = suppliers.filter(
    (s) =>
      !s.packageTypes.length ||
      s.packageTypes.includes(pkg.packageType as PackageType),
  );
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1 text-sm">
        {pkg.suppliers.map((s, i) => (
          <li key={s.id} className="flex items-center gap-2">
            <Badge variant={s.role === "preferred" ? "default" : "outline"}>
              {s.role}
            </Badge>
            {supName(s)}{" "}
            {!s.supplierId && (
              <span className="text-xs text-muted-foreground">
                (project-specific)
              </span>
            )}
            {s.role !== "preferred" && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  m.mutate(
                    cur.map((c, j) => ({
                      ...c,
                      role: j === i ? "preferred" : "alternate",
                    })),
                  )
                }
              >
                Make preferred
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => m.mutate(cur.filter((_, j) => j !== i))}
            >
              Remove
            </Button>
          </li>
        ))}
        {!pkg.suppliers.length && (
          <li className="text-muted-foreground">No supplier selected.</li>
        )}
      </ul>
      <div className="flex flex-wrap items-end gap-2">
        <NativeSelect
          aria-label="Add supplier"
          value={sel}
          onChange={(e) => setSel(e.target.value)}
        >
          <NativeSelectOption value="">Company supplier…</NativeSelectOption>
          {eligible.map((s) => (
            <NativeSelectOption key={s.id} value={s.id}>
              {s.name}
              {s.preferredRank ? ` (rank ${s.preferredRank})` : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Input
          aria-label="Project-specific supplier"
          placeholder="or project-specific name"
          className="w-56"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
        />
        <Button
          size="sm"
          disabled={(!sel && !custom.trim()) || m.isPending}
          onClick={() => {
            m.mutate([
              ...cur,
              {
                supplierId: sel ? Number(sel) : null,
                customName: sel ? null : custom.trim(),
                role: cur.some((c) => c.role === "preferred")
                  ? "alternate"
                  : "preferred",
              },
            ]);
            setSel("");
            setCustom("");
          }}
        >
          Add
        </Button>
      </div>
      <PackageSupplierProposal
        packageType={pkg.packageType}
        selectedSupplierIds={pkg.suppliers.flatMap((s) =>
          s.supplierId ? [s.supplierId] : [],
        )}
      />
      <p className="text-xs text-muted-foreground">
        Each supplier receives an alternative RFQ for the same package; their
        quotes never add together.
      </p>
    </div>
  );
}

function BudgetEditor({
  pkg,
  data,
  onSave,
  onSmallFa,
  smallFaResult,
  onException,
  onClearException,
}: {
  pkg: Pkg;
  data: Data;
  onSave: (b: Pkg["budget"]) => void;
  onSmallFa: (s: Pkg["smallFa"]) => void;
  smallFaResult: { eligible: boolean; reasons: string[] } | null;
  onException: (reason: string) => void;
  onClearException: () => void;
}) {
  const b = pkg.budget;
  const [kind, setKind] = useState<string>(b?.kind ?? "");
  const [source, setSource] = useState(b?.source ?? "");
  const [allocs, setAllocs] = useState<
    { k: string; building: string; scope: string; raw: string }[]
  >(
    b?.kind === "estimator"
      ? b.allocations.map((a) => ({ ...a, k: uid(), raw: String(a.amount) }))
      : [
          {
            k: uid(),
            building: data.buildings[0] ?? "",
            scope: "BASE",
            raw: "",
          },
        ],
  );
  const fa = pkg.smallFa;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        A budget is provisional and shown separately from firm quotes. It never
        clears the missing-quote blocker. Unknown is not $0.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <NativeSelect
          aria-label="Budget kind"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <NativeSelectOption value="">
            No budget (amount unknown)
          </NativeSelectOption>
          <NativeSelectOption value="estimator">
            Estimator budget
          </NativeSelectOption>
          <NativeSelectOption value="cost_book">
            Cost-book package budgets
          </NativeSelectOption>
          {pkg.packageType === "lighting" && (
            <NativeSelectOption value="profile">
              Historical Lumen lighting profile (activate)
            </NativeSelectOption>
          )}
        </NativeSelect>
        {kind && (
          <Input
            aria-label="Budget source"
            placeholder="source / basis"
            className="w-72"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
        )}
      </div>
      {kind === "estimator" &&
        allocs.map((a, i) => (
          <div key={a.k} className="flex items-center gap-2">
            <NativeSelect
              aria-label={`Budget ${i + 1} building`}
              value={a.building}
              onChange={(e) =>
                setAllocs((s) =>
                  s.map((x, j) =>
                    j === i ? { ...x, building: e.target.value } : x,
                  ),
                )
              }
            >
              {data.buildings.map((x) => (
                <NativeSelectOption key={x} value={x}>
                  {x}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label={`Budget ${i + 1} scope`}
              value={a.scope}
              onChange={(e) =>
                setAllocs((s) =>
                  s.map((x, j) =>
                    j === i ? { ...x, scope: e.target.value } : x,
                  ),
                )
              }
            >
              {data.scopes.map((x) => (
                <NativeSelectOption key={x} value={x}>
                  {x}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Input
              aria-label={`Budget ${i + 1} amount`}
              className="w-40"
              value={a.raw}
              onChange={(e) =>
                setAllocs((s) =>
                  s.map((x, j) =>
                    j === i ? { ...x, raw: e.target.value } : x,
                  ),
                )
              }
            />
          </div>
        ))}
      {kind === "estimator" && (
        <Button
          size="sm"
          variant="outline"
          className="w-fit"
          onClick={() =>
            setAllocs((s) => [
              ...s,
              {
                k: uid(),
                building: data.buildings[0] ?? "",
                scope: "BASE",
                raw: "",
              },
            ])
          }
        >
          Add bucket
        </Button>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() => {
            if (!kind) return onSave(null);
            const date = new Date().toISOString().slice(0, 10);
            if (kind === "estimator") {
              const vals = allocs.map((a) => evaluateCell(a.raw, USD));
              const bad = vals.find((v) => !v.ok || v.stored === null);
              if (bad) return toast.error("Enter every budget amount.");
              onSave({
                kind: "estimator",
                source,
                date,
                calc: allocs.map((a) => a.raw).join(" ; "),
                allocations: allocs.map((a, i) => ({
                  building: a.building,
                  scope: a.scope,
                  amount: (vals[i] as { stored: number }).stored,
                })),
              });
            } else if (kind === "profile")
              onSave({
                kind: "profile",
                profileId: "lumen-lighting-supply-historical@1",
                source:
                  source ||
                  "historical Lumen profile — not a current supplier price",
                date,
              });
            else
              onSave({
                kind: "cost_book",
                source: source || "selected cost book package budgets",
                date,
              });
          }}
        >
          Save budget
        </Button>
        {b && !pkg.budgetException && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const reason = window.prompt(
                "Final BUDGET exception (stays labeled budget, not a quote). Reason:",
              );
              if (reason) onException(reason);
            }}
          >
            Accept as final budget exception…
          </Button>
        )}
        {pkg.budgetException && (
          <Button size="sm" variant="ghost" onClick={onClearException}>
            Clear exception ({pkg.budgetException.by ?? "?"}:{" "}
            {pkg.budgetException.reason})
          </Button>
        )}
      </div>
      {pkg.packageType === "fire_alarm" && (
        <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
          <p className="font-medium">
            Historical small-FA rule (≤ 3 devices in the whole selected FA
            scope)
          </p>
          <SmallFaForm value={fa} onSave={onSmallFa} />
          {smallFaResult && (
            <p className="text-xs">
              {smallFaResult.eligible
                ? "Qualifies: priced in-house with the reviewed rate."
                : `Does not qualify: ${smallFaResult.reasons.join("; ")}`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SmallFaForm({
  value,
  onSave,
}: {
  value: Pkg["smallFa"];
  onSave: (s: Pkg["smallFa"]) => void;
}) {
  const [v, setV] = useState({
    enabled: value?.enabled ?? false,
    newPanel: value?.newPanel ?? null,
    compatibilityConfirmed: value?.compatibilityConfirmed ?? null,
    programmingResolved: value?.programmingResolved ?? null,
    rate:
      value?.supplyRatePerDevice === null ||
      value?.supplyRatePerDevice === undefined
        ? ""
        : String(value.supplyRatePerDevice),
  });
  const tri = (
    k: "newPanel" | "compatibilityConfirmed" | "programmingResolved",
    label: string,
  ) => (
    <Field className="w-48">
      <FieldLabel>{label}</FieldLabel>
      <NativeSelect
        aria-label={label}
        value={v[k] === null ? "" : String(v[k])}
        onChange={(e) =>
          setV({
            ...v,
            [k]: e.target.value === "" ? null : e.target.value === "true",
          })
        }
      >
        <NativeSelectOption value="">Unknown</NativeSelectOption>
        <NativeSelectOption value="true">Yes</NativeSelectOption>
        <NativeSelectOption value="false">No</NativeSelectOption>
      </NativeSelect>
    </Field>
  );
  return (
    <div className="flex flex-wrap items-end gap-3">
      <span className="flex items-center gap-2">
        <Checkbox
          id="sfa"
          checked={v.enabled}
          onCheckedChange={(c) => setV({ ...v, enabled: c === true })}
        />
        <Label htmlFor="sfa">Enable</Label>
      </span>
      {tri("newPanel", "New FA panel needed")}
      {tri("compatibilityConfirmed", "Compatibility confirmed")}
      {tri("programmingResolved", "Programming resolved")}
      <Field className="w-40">
        <FieldLabel>Reviewed $/device</FieldLabel>
        <Input
          aria-label="Reviewed device rate"
          value={v.rate}
          onChange={(e) => setV({ ...v, rate: e.target.value })}
        />
      </Field>
      <Button
        size="sm"
        onClick={() => {
          const r = evaluateCell(v.rate, USD);
          if (!r.ok) return toast.error(r.error);
          onSave({
            enabled: v.enabled,
            maxDevices: 3,
            newPanel: v.newPanel,
            compatibilityConfirmed: v.compatibilityConfirmed,
            programmingResolved: v.programmingResolved,
            supplyRatePerDevice: r.stored,
          });
        }}
      >
        Save rule
      </Button>
    </div>
  );
}
