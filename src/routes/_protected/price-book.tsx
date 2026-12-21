/**
 * Price Book — named, versioned historical rate sets (e.g. the Lumen starter
 * book). Browse, preview an entry with its company versions, try a match,
 * add company rates, import/export files and select a book for a project.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDownload, IconSearch, IconUpload } from "@tabler/icons-react";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChangeHistoryDialog,
  RowHistoryButton,
  TableHistoryButton,
} from "@/components/editable/change-history";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { EDITABLE_TABLES } from "@/lib/editableFields";
import { evaluateCell } from "@/lib/numericExpression";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  type CostBookEntryView,
  type CostBookImportPreview,
  commitCostBookImport,
  exportCostBookCsv,
  getProjectCostBook,
  importLumenStarter,
  listCompanyRateHistory,
  listCostBookEntries,
  listCostBookSets,
  previewCostBookImport,
  previewCostBookMatch,
  saveCompanyRate,
  selectProjectCostBook,
} from "@/services/db/costBookService";
import { listProjects } from "@/services/db/projectService";

export const Route = createFileRoute("/_protected/price-book")({
  validateSearch: (search: Record<string, unknown>): { retired?: string } =>
    typeof search.retired === "string" ? { retired: search.retired } : {},
  component: CostBooksPage,
});

const money = (n: number | null) =>
  n === null
    ? "—"
    : `$${n.toLocaleString(undefined, { maximumFractionDigits: 4 })}`;
const num = (n: number | null) => (n === null ? "—" : String(n));

function CostBooksPage() {
  const { retired } = Route.useSearch();
  const qc = useQueryClient();
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const enabled = caps?.databaseEnabled === true;
  const sets = useQuery({
    queryKey: ["cost-book-sets"],
    queryFn: () => listCostBookSets(),
    enabled,
  });
  const [setId, setSetId] = useState<number | null>(null);
  const activeId = setId ?? sets.data?.[0]?.id ?? null;
  const active = sets.data?.find((s) => s.id === activeId) ?? null;
  const [q, setQ] = useState("");
  const [trade, setTrade] = useState("");
  const [unit, setUnit] = useState("");
  const entries = useQuery({
    queryKey: ["cost-book-entries", activeId, q, trade, unit],
    queryFn: () =>
      listCostBookEntries({
        data: { setId: activeId as number, q, trade, unit },
      }),
    enabled: enabled && activeId !== null,
  });
  const [open, setOpen] = useState<CostBookEntryView | null>(null);
  const [historyRow, setHistoryRow] = useState<{
    id: string;
    label: string;
  } | null>(null);

  const seed = useMutation({
    mutationFn: () => importLumenStarter(),
    onSuccess: (r) => {
      toast.success(
        `Lumen starter book: ${r.created} added, ${r.unchanged} already present${r.conflicts.length ? `, ${r.conflicts.length} differ (not overwritten)` : ""}.`,
      );
      qc.invalidateQueries({ queryKey: ["cost-book-sets"] });
      qc.invalidateQueries({ queryKey: ["cost-book-entries"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Import failed."),
  });

  const download = async () => {
    if (!activeId) return;
    const r = await exportCostBookCsv({ data: activeId });
    const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = r.fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (capsLoading) return <Skeleton className="h-64 w-full" />;
  if (!enabled)
    return (
      <p className="text-sm text-muted-foreground">Database not configured.</p>
    );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Price Book</h1>
          <p className="text-sm text-muted-foreground">
            Named rate sets with material $/unit, labour hours per unit and
            package budgets. A book prices a project only after you select it
            for that project.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => seed.mutate()}
            disabled={seed.isPending}
          >
            <IconUpload className="size-4" />
            {seed.isPending ? "Importing…" : "Import Lumen starter book"}
          </Button>
          <Button variant="outline" onClick={download} disabled={!activeId}>
            <IconDownload className="size-4" /> Export CSV
          </Button>
        </div>
      </div>

      {retired === "rate-catalogue" && (
        <Alert>
          <AlertTitle>The Rate Catalogue has been retired</AlertTitle>
          <AlertDescription>
            Rates now come only from the Price Book selected for each project.
            Lines in a project without a Price Book stay unpriced until you
            select one or enter rates by hand. Rates already copied onto
            existing estimate lines are kept.
          </AlertDescription>
        </Alert>
      )}

      {sets.isLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : !sets.data?.length ? (
        <Alert>
          <AlertTitle>No Price Books yet</AlertTitle>
          <AlertDescription>
            Import the Lumen starter book or upload a CSV/XLSX file below.
          </AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {sets.data.map((s) => (
            <Button
              key={s.id}
              size="sm"
              variant={s.id === activeId ? "default" : "outline"}
              onClick={() => setSetId(s.id)}
            >
              {s.title} · {s.rowCount}
            </Button>
          ))}
        </div>
      )}

      {active && (
        <Alert>
          <AlertTitle className="flex items-center gap-2">
            {active.title} <Badge variant="secondary">{active.label}</Badge>
          </AlertTitle>
          <AlertDescription className="text-xs">
            Code {active.code} · {active.rowCount} entries · source{" "}
            {active.sourceFileName ?? "—"} · SHA-256{" "}
            {active.sourceSha256?.slice(0, 16) ?? "—"}… · imported{" "}
            {active.importedAt.slice(0, 10)} by {active.importedBy ?? "—"}.
            These are historical inputs, not verified current prices. Package
            budgets are provisional, never vendor quotes.
          </AlertDescription>
        </Alert>
      )}

      {active && <ProjectSelection setId={active.id} />}

      {active && (
        <Card>
          <CardHeader>
            <CardTitle>Entries</CardTitle>
            <CardDescription>
              Click a row to see its source, company versions and history.
            </CardDescription>
            <CardAction>
              <TableHistoryButton
                target={{ table: "cost_book_company_rates", setId: active.id }}
              />
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-64 flex-1">
                <IconSearch className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
                <Input
                  className="pl-8"
                  placeholder="Search key or description"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
              <NativeSelect
                value={trade}
                onChange={(e) => setTrade(e.target.value)}
              >
                <NativeSelectOption value="">All trades</NativeSelectOption>
                {["Electrical", "AV", "Theatrical Lighting", "Rigging"].map(
                  (t) => (
                    <NativeSelectOption key={t} value={t}>
                      {t}
                    </NativeSelectOption>
                  ),
                )}
              </NativeSelect>
              <NativeSelect
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
              >
                <NativeSelectOption value="">All units</NativeSelectOption>
                {["EA", "LF", "LS"].map((u) => (
                  <NativeSelectOption key={u} value={u}>
                    {u}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {entries.isLoading ? (
              <Skeleton className="h-64 w-full" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Key</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Trade</TableHead>
                    <TableHead>Unit</TableHead>
                    <TableHead className="text-right">Material</TableHead>
                    <TableHead className="text-right">Hours / unit</TableHead>
                    <TableHead>Package</TableHead>
                    <TableHead className="text-right">Budget</TableHead>
                    <TableHead className="w-8">
                      <span className="sr-only">History</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.data?.map((e) => (
                    <TableRow
                      key={e.id}
                      className="cursor-pointer transition-colors"
                      onClick={() => setOpen(e)}
                    >
                      <TableCell className="font-medium">
                        {e.key}
                        {e.company.length > 0 && (
                          <Badge variant="outline" className="ml-2">
                            company
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="max-w-80 truncate">
                        {e.description}
                      </TableCell>
                      <TableCell>{e.trade}</TableCell>
                      <TableCell>{e.unit}</TableCell>
                      <TableCell className="text-right">
                        {money(e.material)}
                      </TableCell>
                      <TableCell className="text-right">
                        {num(e.laborHours)}
                      </TableCell>
                      <TableCell>{e.package ?? "—"}</TableCell>
                      <TableCell className="text-right">
                        {e.budgetEquipment === null ? (
                          "—"
                        ) : (
                          <span title="Historical / provisional — not a vendor quote">
                            {money(e.budgetEquipment)}*
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <RowHistoryButton
                          label={e.key}
                          onClick={() =>
                            setHistoryRow({
                              id: `${active.id}:co:${e.key}`,
                              label: e.key,
                            })
                          }
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <p className="text-xs text-muted-foreground">
              * Package budget: historical and provisional, awaiting a vendor
              quote.
            </p>
          </CardContent>
        </Card>
      )}

      {active && <MatchPreview setId={active.id} />}
      <FileImport />

      {historyRow && active && (
        <ChangeHistoryDialog
          target={{ table: "cost_book_company_rates", setId: active.id }}
          row={historyRow}
          open={!!historyRow}
          onOpenChange={(o) => !o && setHistoryRow(null)}
        />
      )}

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {open && active && <EntryDetail entry={open} setId={active.id} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function ProjectSelection({ setId }: { setId: number }) {
  const qc = useQueryClient();
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => listProjects(),
  });
  const [projectId, setProjectId] = useState<number | null>(null);
  const current = useQuery({
    queryKey: ["project-cost-book", projectId],
    queryFn: () => getProjectCostBook({ data: projectId as number }),
    enabled: projectId !== null,
  });
  const save = useMutation({
    mutationFn: (sel: number | null) =>
      selectProjectCostBook({
        data: {
          projectId: projectId as number,
          setId: sel,
        },
      }),
    onSuccess: (r) => {
      if (r.repriceStatus === "failed")
        toast.error(
          `Saved, but repricing failed for ${r.failed} takeoff(s): ${r.repriceError ?? "unknown error"}. Use Reprice on the takeoff to retry.`,
        );
      else if (r.repriceStatus === "pending")
        toast.success(
          `Saved. ${r.repriced} takeoff(s) repriced; ${r.pending} still being read will use this Price Book when they finish.`,
        );
      else if (r.repriceStatus === "repriced")
        toast.success(`Saved. ${r.repriced} takeoff(s) repriced.`);
      else toast.success("Saved. No finished takeoffs to reprice yet.");
      qc.invalidateQueries({ queryKey: ["project-cost-book", projectId] });
      qc.invalidateQueries({ queryKey: ["lighting-takeoff"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Use for a project</CardTitle>
        <CardDescription>
          Selecting is explicit and per project. Existing projects keep their
          current rates until you choose.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <Field className="min-w-64">
          <FieldLabel>Project</FieldLabel>
          <NativeSelect
            value={projectId ?? ""}
            onChange={(e) =>
              setProjectId(e.target.value ? Number(e.target.value) : null)
            }
          >
            <NativeSelectOption value="">Choose a project…</NativeSelectOption>
            {projects.data?.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Button
          disabled={projectId === null || save.isPending}
          onClick={() => save.mutate(setId)}
        >
          Use this book
        </Button>
        <Button
          variant="outline"
          disabled={projectId === null || save.isPending || !current.data}
          onClick={() => save.mutate(null)}
        >
          Stop using a book
        </Button>
        {projectId !== null && (
          <p className="text-xs text-muted-foreground">
            {current.isLoading
              ? "Loading…"
              : current.data
                ? `Currently: ${current.data.title} (selected ${current.data.selectedAt.slice(0, 10)} by ${current.data.selectedBy ?? "—"}}). Labour rate is set in the takeoff's Rates & markups.`
                : "Currently: no Price Book selected — lines stay unpriced (NO RATE)"}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function EntryDetail({
  entry,
  setId,
}: {
  entry: CostBookEntryView;
  setId: number;
}) {
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: ["company-rate-history", setId, entry.key],
    queryFn: () =>
      listCompanyRateHistory({ data: { setId, rateKey: `co:${entry.key}` } }),
  });
  const [material, setMaterial] = useState("");
  const [hours, setHours] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const F = EDITABLE_TABLES.cost_book_company_rates.fields;
  const mEval = evaluateCell(material, F.material);
  const hEval = evaluateCell(hours, F.laborHours);
  const save = useMutation({
    mutationFn: () => {
      if (!mEval.ok) throw new Error(`Material: ${mEval.error}`);
      if (!hEval.ok) throw new Error(`Hours: ${hEval.error}`);
      const current = (history.data ?? []).filter(
        (h) => h.rateKey === `co:${entry.key}`,
      );
      return saveCompanyRate({
        data: {
          setId,
          seedKey: entry.key,
          // The server evaluates the raw entries; these are not trusted.
          material: null,
          laborHours: null,
          materialRaw: material,
          laborHoursRaw: hours,
          baseVersion: current.reduce((n, h) => Math.max(n, h.version), 0),
          requestId: crypto.randomUUID().replace(/-/g, ""),
          effectiveDate: date,
          reason,
        },
      });
    },
    onSuccess: (r) => {
      toast.success(
        `Saved company rate v${r.version}. The starter row is unchanged.`,
      );
      qc.invalidateQueries({
        queryKey: ["company-rate-history", setId, entry.key],
      });
      qc.invalidateQueries({ queryKey: ["cost-book-entries"] });
      setReason("");
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not save."),
  });
  return (
    <div className="flex flex-col gap-4 p-4">
      <SheetHeader className="p-0">
        <SheetTitle>{entry.key}</SheetTitle>
        <SheetDescription>{entry.description}</SheetDescription>
      </SheetHeader>
      <Table>
        <TableBody>
          {(
            [
              ["Trade / CSI", `${entry.trade} · ${entry.csi ?? "—"}`],
              ["System / action", `${entry.system} · ${entry.action}`],
              ["Unit", `${entry.unit} (internal ${entry.unitNormalized})`],
              ["Size", entry.size ?? "—"],
              ["Material", `${money(entry.material)} per ${entry.unit}`],
              ["Labour", `${num(entry.laborHours)} h per ${entry.unit}`],
              ["Package", entry.package ?? "—"],
              [
                "Budget equipment",
                entry.budgetEquipment === null
                  ? "— (blank)"
                  : `${money(entry.budgetEquipment)} — provisional`,
              ],
              ["Source", entry.source ?? "—"],
              ["Notes", entry.notes ?? "—"],
              ["Source row", `line ${entry.sourceRow}`],
            ] as const
          ).map(([k, v]) => (
            <TableRow key={k}>
              <TableCell className="text-muted-foreground">{k}</TableCell>
              <TableCell className="whitespace-normal">{v}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="flex flex-col gap-2">
        <h3 className="text-base font-medium">Company rate history</h3>
        {history.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : !history.data?.length ? (
          <p className="text-sm text-muted-foreground">
            No company rate. The starter values apply.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Ver.</TableHead>
                <TableHead>Material</TableHead>
                <TableHead>Hours</TableHead>
                <TableHead>Effective</TableHead>
                <TableHead>By / reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.data.map((h) => (
                <TableRow key={h.id}>
                  <TableCell>
                    v{h.version}{" "}
                    {h.supersededAt ? (
                      <Badge variant="outline">old</Badge>
                    ) : (
                      <Badge>active</Badge>
                    )}
                  </TableCell>
                  <TableCell
                    title={
                      h.materialRaw
                        ? `Calculated: ${money(h.material)}`
                        : undefined
                    }
                  >
                    {h.materialRaw ?? money(h.material)}
                    {h.materialRaw && (
                      <span className="block text-[11px] text-muted-foreground">
                        = {money(h.material)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell
                    title={
                      h.laborHoursRaw
                        ? `Calculated: ${num(h.laborHours)}`
                        : undefined
                    }
                  >
                    {h.laborHoursRaw ?? num(h.laborHours)}
                    {h.laborHoursRaw && (
                      <span className="block text-[11px] text-muted-foreground">
                        = {num(h.laborHours)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>{h.effectiveDate}</TableCell>
                  <TableCell className="whitespace-normal text-xs">
                    {h.author}: {h.reason}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <FieldGroup>
        <h3 className="text-base font-medium">New company version</h3>
        <div className="grid grid-cols-2 gap-3">
          <Field>
            <FieldLabel>Material $/{entry.unit}</FieldLabel>
            <Input
              inputMode="decimal"
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
              placeholder="blank = missing"
              aria-invalid={!mEval.ok || undefined}
            />
            <FieldDescription>
              {!mEval.ok ? (
                <span className="text-destructive">{mEval.error}</span>
              ) : mEval.isExpression ? (
                `Calculated: ${money(mEval.stored)}`
              ) : (
                "You can type arithmetic, e.g. 12.5+3"
              )}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel>Hours/{entry.unit}</FieldLabel>
            <Input
              inputMode="decimal"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              placeholder="blank = missing"
              aria-invalid={!hEval.ok || undefined}
            />
            <FieldDescription>
              {!hEval.ok ? (
                <span className="text-destructive">{hEval.error}</span>
              ) : hEval.isExpression ? (
                `Calculated: ${num(hEval.stored)} h`
              ) : null}
            </FieldDescription>
          </Field>
        </div>
        <Field>
          <FieldLabel>Effective date</FieldLabel>
          <Input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel>Reason</FieldLabel>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why this differs from the starter value"
          />
        </Field>
        <Button
          disabled={!reason.trim() || save.isPending || !mEval.ok || !hEval.ok}
          onClick={() => save.mutate()}
        >
          Save company version
        </Button>
        <p className="text-xs text-muted-foreground">
          Applies only to the same unit, system, action and size. Issued
          estimates keep the rates they were priced with.
        </p>
      </FieldGroup>
    </div>
  );
}

function MatchPreview({ setId }: { setId: number }) {
  const [description, setDescription] = useState("");
  const [unit, setUnit] = useState("EA");
  const [system, setSystem] = useState("electrical");
  const [action, setAction] = useState("install");
  const m = useMutation({
    mutationFn: () =>
      previewCostBookMatch({
        data: { setId, description, unit, system, action },
      }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Try a match</CardTitle>
        <CardDescription>
          Shows how a takeoff line resolves: unit, system and action first, then
          size/rating, then description.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-72 flex-1">
            <FieldLabel>Line description</FieldLabel>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Panelboard 200A"
            />
          </Field>
          <NativeSelect value={unit} onChange={(e) => setUnit(e.target.value)}>
            {["EA", "FT", "LS"].map((u) => (
              <NativeSelectOption key={u} value={u}>
                {u}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            value={system}
            onChange={(e) => setSystem(e.target.value)}
          >
            {[
              "electrical",
              "fire_alarm",
              "communications",
              "security",
              "av",
              "theatrical",
              "rigging",
            ].map((u) => (
              <NativeSelectOption key={u} value={u}>
                {u}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            value={action}
            onChange={(e) => setAction(e.target.value)}
          >
            {["install", "remove", "reinstall", "relocate"].map((u) => (
              <NativeSelectOption key={u} value={u}>
                {u}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            disabled={!description.trim() || m.isPending}
            onClick={() => m.mutate()}
          >
            Resolve
          </Button>
        </div>
        {m.data && (
          <Alert
            variant={m.data.status === "matched" ? "default" : "destructive"}
          >
            <AlertTitle>
              {m.data.status === "matched"
                ? `${m.data.ref} — ${money(m.data.material)} + ${num(m.data.laborHours)} h per ${m.data.unit}`
                : m.data.status === "ambiguous"
                  ? "Ambiguous — no rate applied"
                  : "Missing — no rate applied"}
            </AlertTitle>
            <AlertDescription>
              <ul className="list-disc pl-4 text-xs">
                {m.data.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

function FileImport() {
  const qc = useQueryClient();
  const [file, setFile] = useState<{ name: string; base64: string } | null>(
    null,
  );
  const [code, setCode] = useState("");
  const [title, setTitle] = useState("");
  const [preview, setPreview] = useState<CostBookImportPreview | null>(null);
  const read = async (f: File) => {
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    setFile({ name: f.name, base64: btoa(bin) });
    setPreview(null);
  };
  const check = useMutation({
    mutationFn: () =>
      previewCostBookImport({
        data: {
          fileName: file?.name ?? "",
          base64: file?.base64 ?? "",
          code: code || undefined,
        },
      }),
    onSuccess: setPreview,
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not read the file."),
  });
  const commit = useMutation({
    mutationFn: () =>
      commitCostBookImport({
        data: {
          fileName: file?.name ?? "",
          base64: file?.base64 ?? "",
          code,
          title,
        },
      }),
    onSuccess: (r) => {
      toast.success(
        `${r.setCode}: ${r.created} added, ${r.unchanged} unchanged, ${r.conflicts.length} differ (kept).`,
      );
      qc.invalidateQueries({ queryKey: ["cost-book-sets"] });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Import failed."),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Import a Price Book file</CardTitle>
        <CardDescription>
          CSV or XLSX with columns key, trade, csi, description, unit, material,
          labor_hours, package, budget_equipment, source, notes. Preview first;
          existing rows are never overwritten.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Input
            type="file"
            accept=".csv,.xlsx"
            className="max-w-xs"
            onChange={(e) => e.target.files?.[0] && read(e.target.files[0])}
          />
          <Input
            className="max-w-xs"
            placeholder="set code, e.g. company-2026-v1"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <Input
            className="max-w-xs"
            placeholder="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button
            variant="outline"
            disabled={!file || check.isPending}
            onClick={() => check.mutate()}
          >
            Preview
          </Button>
          <Button
            disabled={
              !preview ||
              !code ||
              !title ||
              preview.errors.length > 0 ||
              preview.duplicates.length > 0 ||
              commit.isPending
            }
            onClick={() => commit.mutate()}
          >
            Import
          </Button>
        </div>
        {preview && (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              {preview.rows} valid rows · {preview.errors.length} errors ·{" "}
              {preview.duplicates.length} duplicate keys
              {preview.versus &&
                ` · vs existing set: ${preview.versus.created} new, ${preview.versus.unchanged} unchanged, ${preview.versus.conflicts} differ`}{" "}
              · SHA-256 {preview.sha256.slice(0, 16)}…
            </p>
            {preview.errors.slice(0, 10).map((e) => (
              <p
                key={`${e.line}-${e.message}`}
                className="text-xs text-destructive"
              >
                line {e.line}: {e.message}
              </p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
