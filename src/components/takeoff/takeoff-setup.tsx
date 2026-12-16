/**
 * Start a drawing takeoff: choose drawings, scope, an optional template and
 * the rate source. Each attachment's purpose is explicit — engineering
 * drawing, estimate template, rate source or supporting specification.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconFileSpreadsheet,
  IconLoader2,
  IconUpload,
} from "@tabler/icons-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  PURPOSE_LABEL,
  projectFilesQueryKey,
  readAsBase64,
} from "@/components/documents/project-documents-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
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
  DISCIPLINE_LABEL,
  DISCIPLINES,
  type Discipline,
} from "@/lib/takeoff/types";
import { listFilesByProject, uploadAuditFile } from "@/services/db/fileService";
import {
  createTakeoffRun,
  previewTemplateImport,
  setFilePurpose,
  type TakeoffFilePurpose,
} from "@/services/db/takeoffService";

const PURPOSES: TakeoffFilePurpose[] = [
  "drawing",
  "estimate_template",
  "rate_source",
  "specification",
];

export function TakeoffSetup({
  projectId,
  baseRunId,
  onCreated,
}: {
  projectId: number;
  baseRunId: number | null;
  onCreated: (runId: number) => void;
}) {
  const qc = useQueryClient();
  const files = useQuery({
    queryKey: projectFilesQueryKey(projectId),
    queryFn: () => listFilesByProject({ data: projectId }),
  });
  const [drawingIds, setDrawingIds] = useState<number[]>([]);
  const [disciplines, setDisciplines] = useState<Discipline[]>([
    ...DISCIPLINES,
  ]);
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [rateSource, setRateSource] = useState<
    "template" | "catalogue" | "none"
  >("none");
  const [laborRate, setLaborRate] = useState("");
  const [uploadPurpose, setUploadPurpose] =
    useState<TakeoffFilePurpose>("drawing");
  const fileInput = useRef<HTMLInputElement>(null);

  const pdfs = (files.data ?? []).filter(
    (f) => f.filename.toLowerCase().endsWith(".pdf") && f.s3Key,
  );
  const workbooks = (files.data ?? []).filter(
    (f) => /\.(xlsx|xls|ods)$/i.test(f.filename) && f.s3Key,
  );

  const preview = useQuery({
    queryKey: ["takeoff-template-preview", projectId, templateId],
    queryFn: () =>
      previewTemplateImport({
        data: { projectId, fileId: templateId as number },
      }),
    enabled: templateId !== null,
    retry: false,
  });

  const upload = useMutation({
    mutationFn: async (list: File[]) => {
      for (const file of list) {
        const base64 = await readAsBase64(file);
        await uploadAuditFile({
          data: {
            projectId,
            filename: file.name,
            type: "audit",
            base64,
            mimeType: file.type || "application/octet-stream",
            purpose: uploadPurpose,
          },
        });
      }
    },
    onSuccess: () => {
      toast.success("Uploaded");
      qc.invalidateQueries({ queryKey: projectFilesQueryKey(projectId) });
    },
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Upload failed"),
  });

  const relabel = useMutation({
    mutationFn: (v: { fileId: number; purpose: TakeoffFilePurpose | null }) =>
      setFilePurpose({ data: { projectId, ...v } }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: projectFilesQueryKey(projectId) }),
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Could not relabel"),
  });

  const create = useMutation({
    mutationFn: () => {
      const rate = laborRate.trim() === "" ? null : Number(laborRate);
      if (rate !== null && !(rate >= 0))
        throw new Error("Labour rate must be a number.");
      return createTakeoffRun({
        data: {
          projectId,
          drawingFileIds: drawingIds,
          disciplines,
          templateFileId: templateId,
          rateSource,
          baseRunId,
          laborRate: rate,
        },
      });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["takeoff-runs", projectId] });
      onCreated(r.runId);
    },
    onError: (e) =>
      toast.error(
        e instanceof Error ? e.message : "Could not start the takeoff",
      ),
  });

  const toggle = <T,>(list: T[], v: T) =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base font-medium">
            {baseRunId
              ? `Revised drawings for takeoff #${baseRunId}`
              : "New drawing takeoff"}
          </CardTitle>
          <CardDescription>
            {baseRunId
              ? "Select the revised drawing set. Unchanged pages reuse their earlier reading; your accepted corrections carry forward where the drawing did not change, and every difference is shown for review."
              : "Lumen reads the selected drawings sheet by sheet, maps symbols from the legends, counts devices on the plans and proposes estimate rows for you to review. Nothing is added to the costing sheet until you approve it."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <FieldSet>
              <FieldLegend>Project documents</FieldLegend>
              <FieldDescription>
                Tick the engineering drawing PDFs to read. Set each document's
                purpose so it is used correctly.
              </FieldDescription>
              {files.isLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : files.isError ? (
                <Alert variant="destructive">
                  <AlertTitle>Could not load documents</AlertTitle>
                </Alert>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">Read</TableHead>
                      <TableHead>File</TableHead>
                      <TableHead className="w-56">Purpose</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(files.data ?? []).length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={3}
                          className="text-sm text-muted-foreground"
                        >
                          No documents yet — upload drawings below.
                        </TableCell>
                      </TableRow>
                    )}
                    {(files.data ?? []).map((f) => {
                      const isPdf = pdfs.some((p) => p.id === f.id);
                      return (
                        <TableRow key={f.id}>
                          <TableCell>
                            <Checkbox
                              disabled={!isPdf}
                              checked={drawingIds.includes(f.id)}
                              onCheckedChange={() =>
                                setDrawingIds((l) => toggle(l, f.id))
                              }
                              aria-label={`Read ${f.filename}`}
                            />
                          </TableCell>
                          <TableCell className="text-sm">
                            {f.filename}
                            {!f.s3Key && (
                              <span className="ml-2 text-xs text-destructive">
                                content not stored
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <NativeSelect
                              className="w-full"
                              value={f.purpose ?? ""}
                              onChange={(e) =>
                                relabel.mutate({
                                  fileId: f.id,
                                  purpose: (e.target.value ||
                                    null) as TakeoffFilePurpose | null,
                                })
                              }
                            >
                              <NativeSelectOption value="">
                                Not set (lighting document)
                              </NativeSelectOption>
                              {PURPOSES.map((p) => (
                                <NativeSelectOption key={p} value={p}>
                                  {PURPOSE_LABEL[p]}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  value={uploadPurpose}
                  onChange={(e) =>
                    setUploadPurpose(e.target.value as TakeoffFilePurpose)
                  }
                >
                  {PURPOSES.map((p) => (
                    <NativeSelectOption key={p} value={p}>
                      Upload as: {PURPOSE_LABEL[p]}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  accept={
                    uploadPurpose === "drawing"
                      ? ".pdf"
                      : uploadPurpose === "specification"
                        ? ".pdf,.docx,.txt"
                        : ".xlsx,.xls,.ods"
                  }
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (list.length) upload.mutate(list);
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={upload.isPending}
                  onClick={() => fileInput.current?.click()}
                >
                  {upload.isPending ? (
                    <IconLoader2 className="size-4 animate-spin" />
                  ) : (
                    <IconUpload className="size-4" />
                  )}
                  Upload files
                </Button>
                <span className="text-xs text-muted-foreground">
                  PDF drawings up to 30 MB and 100 pages per file.
                </span>
              </div>
            </FieldSet>

            <FieldSet>
              <FieldLegend>Scope</FieldLegend>
              <div className="flex flex-wrap gap-4">
                {DISCIPLINES.map((d) => (
                  <Field key={d} orientation="horizontal" className="w-auto">
                    <Checkbox
                      checked={disciplines.includes(d)}
                      onCheckedChange={() =>
                        setDisciplines((l) => toggle(l, d))
                      }
                      id={`disc-${d}`}
                    />
                    <FieldLabel htmlFor={`disc-${d}`}>
                      {DISCIPLINE_LABEL[d] === "FA"
                        ? "Fire Alarm"
                        : DISCIPLINE_LABEL[d]}
                    </FieldLabel>
                  </Field>
                ))}
              </div>
            </FieldSet>

            <FieldSet>
              <FieldLegend>Template and rates</FieldLegend>
              <Field>
                <FieldLabel>Estimate template (optional)</FieldLabel>
                <NativeSelect
                  className="w-full max-w-md"
                  value={templateId ?? ""}
                  onChange={(e) => {
                    const v = e.target.value ? Number(e.target.value) : null;
                    setTemplateId(v);
                    if (v === null && rateSource === "template")
                      setRateSource("none");
                  }}
                >
                  <NativeSelectOption value="">None</NativeSelectOption>
                  {workbooks.map((w) => (
                    <NativeSelectOption key={w.id} value={w.id}>
                      {w.filename}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldDescription>
                  .xlsx or .ods. Its layout labels and rates are used; its
                  quantities are kept only for comparison.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel>Rate source</FieldLabel>
                <NativeSelect
                  className="w-full max-w-md"
                  value={rateSource}
                  onChange={(e) =>
                    setRateSource(
                      e.target.value as "template" | "catalogue" | "none",
                    )
                  }
                >
                  <NativeSelectOption value="none">
                    None — I'll enter rates during review
                  </NativeSelectOption>
                  <NativeSelectOption
                    value="template"
                    disabled={templateId === null}
                  >
                    Rates from the selected workbook
                  </NativeSelectOption>
                  <NativeSelectOption value="catalogue">
                    Shared rate catalogue — I'll choose from candidates
                  </NativeSelectOption>
                </NativeSelect>
                <FieldDescription>
                  Imported rates are supplied estimating inputs, not verified
                  current quotations. Catalogue rates are historical or sample
                  estimating inputs, not supplier quotes, and are never applied
                  without your choice.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel>Labour rate ($/hr)</FieldLabel>
                <Input
                  className="max-w-40"
                  inputMode="decimal"
                  placeholder={
                    preview.data?.laborRate
                      ? `Template: ${preview.data.laborRate.value}`
                      : "Unknown"
                  }
                  value={laborRate}
                  onChange={(e) => setLaborRate(e.target.value)}
                />
                <FieldDescription>
                  Leave blank to use the template's rate if it has one;
                  otherwise labour cost stays unknown until set.
                </FieldDescription>
              </Field>
              {templateId !== null && <TemplatePreview q={preview} />}
            </FieldSet>
          </FieldGroup>
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            disabled={
              create.isPending ||
              drawingIds.length === 0 ||
              disciplines.length === 0
            }
            onClick={() => create.mutate()}
          >
            {create.isPending && (
              <IconLoader2 className="size-4 animate-spin" />
            )}
            Start takeoff
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

function TemplatePreview({
  q,
}: {
  q: ReturnType<
    typeof useQuery<Awaited<ReturnType<typeof previewTemplateImport>>>
  >;
}) {
  if (q.isLoading) return <Skeleton className="h-32 w-full" />;
  if (q.isError)
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not read the template</AlertTitle>
        <AlertDescription>
          {q.error instanceof Error ? q.error.message : "Unknown error"}
        </AlertDescription>
      </Alert>
    );
  const t = q.data;
  if (!t) return null;
  const placeholders = t.rates.filter((r) => r.isPlaceholder);
  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <IconFileSpreadsheet className="size-4" /> Import preview
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Tab</TableHead>
            <TableHead>Scope</TableHead>
            <TableHead>Header row</TableHead>
            <TableHead>Mapped columns</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {t.sheets.map((s) => (
            <TableRow key={s.name}>
              <TableCell>{s.name}</TableCell>
              <TableCell>
                {s.tab ? (
                  <Badge variant="secondary">{DISCIPLINE_LABEL[s.tab]}</Badge>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    not an estimate tab
                  </span>
                )}
              </TableCell>
              <TableCell>{s.headerRow ?? "—"}</TableCell>
              <TableCell className="text-xs">
                {Object.keys(s.mapping).join(", ") || "none"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-sm">
        {t.rates.length} rate line(s) · {placeholders.length} quotation
        placeholder(s)
        {placeholders.length > 0 &&
          ` (${placeholders
            .map((p) => p.description)
            .slice(0, 4)
            .join(", ")}) — shown as “quote pending”, never $0`}
        {t.laborRate &&
          ` · labour rate $${t.laborRate.value}/hr (${t.laborRate.sheetName} row ${t.laborRate.sourceRow})`}
      </p>
      {t.markups.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Markup</TableHead>
              <TableHead>Rate</TableHead>
              <TableHead>Applies to</TableHead>
              <TableHead>Check</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {t.markups.map((m) => (
              <TableRow key={m.id}>
                <TableCell>{m.label}</TableCell>
                <TableCell>
                  {m.pct === null ? "unknown" : `${(m.pct * 100).toFixed(2)}%`}
                </TableCell>
                <TableCell>{m.basis.replace("_", " ")}</TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {m.warning ?? (m.formula ? `=${m.formula}` : "")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {t.drawingRefs.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Drawing references in the template: {t.drawingRefs.join(", ")} — any
          not in the selected set will be flagged as missing.
        </p>
      )}
      {t.warnings.map((w) => (
        <p key={w} className="text-xs text-muted-foreground">
          {w}
        </p>
      ))}
    </div>
  );
}
