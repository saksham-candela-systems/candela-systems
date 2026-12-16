/**
 * src/components/sheet/sheet-scan-dialog.tsx
 *
 * "Read documents" for the Job Costing sheet: hand it a whole job's paperwork —
 * photos of hand-written audits, PDFs, spreadsheets, an emailed scope — have it
 * read, then **review what was read** before any of it reaches the sheet.
 *
 * The review step is deliberate. Reading handwriting is the least reliable
 * input this app has, and the numbers land straight in a customer's price —
 * so nothing is added until someone has looked at it and ticked the lines they
 * want.
 *
 * When the documents don't say something that changes the price, the reader
 * asks rather than guesses ("is this labor-only?"). Answering and re-reading
 * refines the result; the answers are recorded with the suggestion.
 */

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  IconAlertTriangle,
  IconCamera,
  IconFileText,
  IconHelpCircle,
  IconLoader2,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  scanIntoSheet,
  type ScannedCost,
  type ScannedLine,
  type ScannedProjectFields,
  type SheetScanResult,
} from "@/services/db/sheetScanService";
import { recordSuggestionDecision } from "@/services/db/aiSuggestionService";
import { getStoredFileBytes } from "@/services/db/fileService";
import { cn } from "@/lib/utils";
import {
  type DrawingApplied,
  DrawingReadPanel,
} from "@/components/takeoff/drawing-read-panel";
import { uploadAuditFile, listFilesByProject } from "@/services/db/fileService";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

/**
 * What the AI can actually read. Outlook `.msg` and Word `.docx` are here
 * because a job's scope routinely arrives as a forwarded email or a letter.
 */
const READABLE_EXTS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "pdf",
  "xlsx",
  "xls",
  "csv",
  "tsv",
  "txt",
  "md",
  "docx",
  "msg",
];

const ACCEPTED = `${READABLE_EXTS.map((e) => `.${e}`).join(",")},image/*`;

function isReadableDocument(file: File): boolean {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return READABLE_EXTS.includes(ext) || file.type.startsWith("image/");
}

/**
 * A reviewable copy of a scanned line: editable, and included or not.
 *
 * `key` is generated here rather than derived from the contents, because the
 * contents are editable — keying on the description would remount the row (and
 * lose the cursor) on every keystroke, and a scan can legitimately return two
 * identical descriptions.
 */
type ReviewLine = ScannedLine & { include: boolean; key: string };

/** A reviewable copy of a non-fixture cost. */
type ReviewCost = ScannedCost & { include: boolean; key: string };

/** What the estimator accepted, handed back to the form. */
export type ScanAddPayload = {
  lines: ScannedLine[];
  costs: ScannedCost[];
  project: ScannedProjectFields;
  /**
   * The logged suggestion these came from (`ai_suggestions.id`), so the form can
   * tie the project it eventually creates back to what the AI proposed.
   */
  suggestionId: number | null;
};

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const r = reader.result as string;
      resolve(r.split(",")[1] ?? r);
    };
    reader.onerror = () => reject(new Error(`Could not read "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

export function SheetScanDialog({
  projectId,
  baseRevision,
  onDrawingApplied,
  open,
  onClose,
  laborRate,
  onAdd,
  initialFiles,
  initialStoredFiles,
  userName,
  draft,
}: {
  projectId?: number;
  baseRevision?: number;
  onDrawingApplied?: (result: DrawingApplied) => Promise<void> | void;
  /**
   * New-project form: there is no project yet, so drawings are read against
   * the form's draft. `ensure` saves the draft (uploading any picked files)
   * and returns its id and stored attachments.
   */
  draft?: {
    ensure: () => Promise<{
      id: number;
      attachedFiles: { s3Key: string | null; filename: string }[];
    } | null>;
  };
  open: boolean;
  onClose: () => void;
  /** Used to work out minutes when the page only states a labor cost. */
  laborRate: number;
  onAdd: (payload: ScanAddPayload) => void;
  /**
   * Documents already attached to the form. Offered as the starting selection
   * so the estimator doesn't have to pick the same files twice.
   */
  initialFiles?: File[];
  /**
   * Attachments the form has already uploaded (its auto-save moves picked files
   * to storage and drops the browser `File` objects, so these would otherwise
   * be invisible here). Read back from storage by key when the scan runs.
   */
  initialStoredFiles?: { s3Key: string; filename: string }[];
  userName?: string | null;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const projectFiles = useQuery({
    queryKey: ["project-files", projectId],
    queryFn: () => listFilesByProject({ data: projectId! }),
    enabled: open && !!projectId,
    staleTime: 0,
  });
  const [drawingKey, setDrawingKey] = useState("");
  const [draftScope, setDraftScope] = useState<number>();
  const [preparingDraft, setPreparingDraft] = useState(false);
  /** Positive = project, negative = the form's draft (see `runScope`). */
  const scopeId = projectId ?? (draftScope ? -draftScope : undefined);
  const [drawingFileId, setDrawingFileId] = useState<number>();
  const uploadDrawing = useMutation({
    mutationFn: async (file: File) =>
      uploadAuditFile({
        data: {
          projectId: projectId!,
          filename: file.name,
          type: "audit",
          base64: await readAsBase64(file),
          mimeType: "application/pdf",
        },
      }),
    onSuccess: (file, source) => {
      setDrawingFileId(file.id);
      setDrawingKey(file.s3Key ?? "");
      void qc.invalidateQueries({ queryKey: ["project-files", projectId] });
      setFiles((current) => current.filter((f) => f !== source));
      if (file.s3Key)
        setStoredFiles((current) => [
          ...current.filter((f) => f.s3Key !== file.s3Key),
          { s3Key: file.s3Key!, filename: source.name },
        ]);
    },
    onError: (e) => toast.error(e.message),
  });
  const [files, setFiles] = useState<File[]>([]);
  /** Already-uploaded attachments included in the read, by S3 key. */
  const [storedFiles, setStoredFiles] = useState<
    { s3Key: string; filename: string }[]
  >([]);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!open || !projectFiles.data) return;
    setStoredFiles((current) => [
      ...current,
      ...projectFiles.data
        .filter((f) => f.s3Key && !current.some((s) => s.s3Key === f.s3Key))
        .map((f) => ({ s3Key: f.s3Key!, filename: f.filename })),
    ]);
  }, [open, projectFiles.data]);
  /** The drawing PDF is read by the drawing reader only — never twice. */
  const drawingActive =
    !!drawingFileId || (!!drawingKey && !drawingKey.startsWith("local:"));
  const otherStoredFiles = storedFiles.filter(
    (f) => !drawingActive || f.s3Key !== drawingKey,
  );
  const [result, setResult] = useState<SheetScanResult | null>(null);
  const [lines, setLines] = useState<ReviewLine[]>([]);
  const [costs, setCosts] = useState<ReviewCost[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  // Seed from whatever is attached to the form when the dialog opens.
  //
  // Deliberately keyed on `open` alone. The intake form's auto-save uploads
  // picked files and clears its `File` list a couple of seconds later, so
  // re-running this on every prop change would empty the selection out from
  // under the user mid-review. The uploaded copies come through
  // `initialStoredFiles` instead.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional — see above.
  useEffect(() => {
    if (!open) return;
    setFiles(initialFiles && initialFiles.length > 0 ? [...initialFiles] : []);
    const seeded = (initialStoredFiles ?? []).filter((f) => Boolean(f.s3Key));
    setStoredFiles([
      ...seeded,
      ...(projectFiles.data ?? [])
        .filter((f) => f.s3Key && !seeded.some((s) => s.s3Key === f.s3Key))
        .map((f) => ({ s3Key: f.s3Key!, filename: f.filename })),
    ]);
  }, [open]);

  const reset = () => {
    setFiles([]);
    setStoredFiles([]);
    setDragging(false);
    setResult(null);
    setLines([]);
    setCosts([]);
    setAnswers({});
  };

  const close = () => {
    reset();
    onClose();
  };

  const scanMut = useMutation({
    mutationFn: async (opts: { docs: File[]; withAnswers: boolean }) => {
      const documents = await Promise.all(
        opts.docs.map(async (f) => ({
          base64: await readAsBase64(f),
          filename: f.name,
          mimeType: f.type || "application/octet-stream",
        })),
      );
      // Attachments the form already uploaded: fetch their bytes back by key.
      // One that can't be read is skipped with a toast rather than failing the
      // whole read — the other documents are still worth reading.
      for (const stored of otherStoredFiles) {
        const bytes = await getStoredFileBytes({ data: stored.s3Key });
        if (bytes.available) {
          documents.push({
            base64: bytes.base64,
            // The stored key is prefixed with a timestamp; show and record the
            // name the user actually attached.
            filename: stored.filename,
            mimeType: bytes.mimeType,
          });
        } else {
          toast.warning(`Skipped "${stored.filename}"`, {
            description: bytes.reason,
          });
        }
      }
      if (documents.length === 0) {
        throw new Error("There are no readable documents to read.");
      }
      return scanIntoSheet({
        data: {
          documents,
          laborRate,
          userName: userName ?? null,
          answers: opts.withAnswers
            ? Object.entries(answers)
                .filter(([, a]) => a.trim() !== "")
                .map(([question, answer]) => ({ question, answer }))
            : [],
        },
      });
    },
    onSuccess: (r) => {
      setResult(r);
      setLines(
        r.lines.map((l, i) => ({ ...l, include: true, key: `scan-${i}` })),
      );
      setCosts(
        r.costs.map((c, i) => ({ ...c, include: true, key: `cost-${i}` })),
      );
      if (r.lines.length === 0 && r.costs.length === 0) {
        toast.info("Nothing to add from those documents.", {
          description: r.notes ?? undefined,
        });
      }
    },
    onError: (err) => {
      toast.error("Couldn't read those documents", {
        description: err instanceof Error ? err.message : "Please try again.",
      });
    },
  });

  /** Adds to the selection and de-dupes, so picking twice can't read a file twice. */
  const addFiles = (picked: FileList | File[] | null | undefined) => {
    if (!picked) return;
    const all = Array.from(picked);
    if (all.length === 0) return;
    /**
     * Drag-and-drop bypasses the file picker's `accept` list entirely, so a
     * dropped file of any type used to reach the parser and come back as
     * unreadable binary — which then surfaced as canned demo data. Reject it
     * here, by name, and say which ones.
     */
    const incoming = all.filter(isReadableDocument);
    const rejected = all.filter((f) => !isReadableDocument(f));
    if (rejected.length > 0) {
      toast.error(
        rejected.length === 1
          ? `Can't read ${rejected[0].name}`
          : `Can't read ${rejected.length} of those files`,
        {
          description: `Skipped ${rejected.map((f) => f.name).join(", ")}. Supported: PDF, images, Excel, CSV, text, Word and Outlook emails.`,
        },
      );
    }
    if (incoming.length === 0) return;
    setFiles((prev) => {
      const seen = new Set(
        prev.map((f) => `${f.name}|${f.size}|${f.lastModified}`),
      );
      const merged = [...prev];
      for (const f of incoming) {
        const key = `${f.name}|${f.size}|${f.lastModified}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(f);
        }
      }
      return merged;
    });
    setResult(null);
    setLines([]);
    setCosts([]);
    // Without this the native input never re-fires onChange for the same
    // filename, so removing a file and re-picking it appears to do nothing.
    if (inputRef.current) inputRef.current.value = "";
  };

  const removeFileAt = (index: number) =>
    setFiles((prev) => prev.filter((_, i) => i !== index));

  const update = (index: number, patch: Partial<ReviewLine>) =>
    setLines((prev) =>
      prev.map((l, i) => (i === index ? { ...l, ...patch } : l)),
    );

  const updateCost = (index: number, patch: Partial<ReviewCost>) =>
    setCosts((prev) =>
      prev.map((c, i) => (i === index ? { ...c, ...patch } : c)),
    );

  const chosen = lines.filter((l) => l.include);
  const chosenCosts = costs.filter((c) => c.include);
  const totalFixtures = chosen.reduce((sum, l) => sum + (l.qty || 0), 0);
  const answeredCount = Object.values(answers).filter(
    (a) => a.trim() !== "",
  ).length;
  const totalDocs = files.length + otherStoredFiles.length;

  const add = () => {
    if (chosen.length === 0 && chosenCosts.length === 0) return;
    const payload: ScanAddPayload = {
      lines: chosen.map(({ include: _i, key: _k, ...rest }) => rest),
      costs: chosenCosts.map(({ include: _i, key: _k, ...rest }) => rest),
      suggestionId: result?.suggestionId ?? null,
      project: result?.project ?? {
        customer: null,
        address: null,
        city: null,
        state: null,
        buildingType: null,
        utilityCompany: null,
        scope: null,
        suggestedModel: null,
      },
    };
    onAdd(payload);
    // Record what was actually accepted against what was proposed — the pair is
    // the training signal. Fire and forget: instrumentation must never block.
    if (result?.suggestionId) {
      void recordSuggestionDecision({
        data: {
          suggestionId: result.suggestionId,
          decision: "applied",
          appliedValue: payload,
        },
      });
    }
    close();
  };

  const discard = () => {
    if (result?.suggestionId) {
      void recordSuggestionDecision({
        data: { suggestionId: result.suggestionId, decision: "discarded" },
      });
    }
    close();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent
        className="flex flex-col p-0"
        style={{
          width: "min(95vw, 900px)",
          maxWidth: "min(95vw, 900px)",
          maxHeight: "88vh",
        }}
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle className="flex items-center gap-2 text-base">
            <IconCamera className="size-4" />
            Read documents into the sheet
          </DialogTitle>
          <DialogDescription>
            Photos of hand-written audits, PDFs, spreadsheets, an emailed scope
            — add as many as the job has. You'll see what was read and choose
            what to add; nothing goes in until you say so.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {(projectId || draft) && (
            <div className="mb-4 flex flex-col gap-2 rounded border p-3">
              <p className="text-sm font-medium">Drawing PDF</p>
              <NativeSelect
                aria-label="Select drawing PDF"
                value={drawingKey}
                disabled={uploadDrawing.isPending || preparingDraft}
                onChange={async (e) => {
                  let key = e.target.value;
                  // No project yet: save the form as a draft first, so the
                  // PDF is stored and the read has somewhere to live.
                  if (!projectId && draft && key) {
                    setPreparingDraft(true);
                    try {
                      const saved = await draft.ensure();
                      if (!saved)
                        throw new Error("The form couldn't be saved.");
                      setDraftScope(saved.id);
                      const stored = saved.attachedFiles.filter(
                        (f): f is { s3Key: string; filename: string } =>
                          Boolean(f.s3Key),
                      );
                      setStoredFiles((current) => [
                        ...current,
                        ...stored.filter(
                          (f) => !current.some((c) => c.s3Key === f.s3Key),
                        ),
                      ]);
                      // Picked files were just uploaded with the draft.
                      setFiles((current) =>
                        current.filter(
                          (f) => !stored.some((s) => s.filename === f.name),
                        ),
                      );
                      if (key.startsWith("local:")) {
                        const name = files[Number(key.slice(6))]?.name;
                        const match = stored
                          .filter((f) => f.filename === name)
                          .at(-1);
                        if (!match)
                          throw new Error(
                            `"${name}" couldn't be saved with the form.`,
                          );
                        key = match.s3Key;
                      }
                    } catch (err) {
                      toast.error("Couldn't prepare this drawing", {
                        description:
                          err instanceof Error ? err.message : "Try again.",
                      });
                      return;
                    } finally {
                      setPreparingDraft(false);
                    }
                  }
                  setDrawingKey(key);
                  setDrawingFileId(undefined);
                  // A previous general read may have included this PDF; drop
                  // it so the same items never show in two tables.
                  setResult(null);
                  setLines([]);
                  setCosts([]);
                  if (projectId && key.startsWith("local:")) {
                    const file = files[Number(key.slice(6))];
                    if (file) uploadDrawing.mutate(file);
                  }
                }}
              >
                <NativeSelectOption value="">
                  Select a PDF to read drawings
                </NativeSelectOption>
                {storedFiles
                  .filter((f) => f.filename.toLowerCase().endsWith(".pdf"))
                  .map((f) => (
                    <NativeSelectOption key={f.s3Key} value={f.s3Key}>
                      {f.filename}
                    </NativeSelectOption>
                  ))}
                {files.map((f, i) =>
                  f.name.toLowerCase().endsWith(".pdf") ? (
                    <NativeSelectOption
                      key={`${f.name}-${f.lastModified}`}
                      value={`local:${i}`}
                    >
                      {f.name}
                    </NativeSelectOption>
                  ) : null,
                )}
              </NativeSelect>
              {(uploadDrawing.isPending || preparingDraft) && (
                <p className="text-sm">
                  {preparingDraft
                    ? "Saving the form so the drawing can be read…"
                    : "Saving this PDF to the project…"}
                </p>
              )}
              {!projectId && (
                <p className="text-xs text-muted-foreground">
                  Items you add go straight into this form's sheet. The drawing
                  read moves to the project when you create it.
                </p>
              )}
              {open &&
                scopeId !== undefined &&
                (drawingFileId ||
                  (drawingKey && !drawingKey.startsWith("local:"))) && (
                  <DrawingReadPanel
                    key={drawingFileId ?? drawingKey}
                    projectId={scopeId}
                    baseRevision={baseRevision}
                    fileId={drawingFileId}
                    s3Key={drawingFileId ? undefined : drawingKey}
                    onApplied={onDrawingApplied}
                  />
                )}
            </div>
          )}
          {/* ── Pick the documents ──────────────────────────────────────── */}
          {!result && (
            <div className="flex flex-col gap-3">
              {drawingActive && (
                <p className="text-sm font-medium">
                  Other documents (photos, spreadsheets, emails)
                </p>
              )}
              <button
                type="button"
                className={cn(
                  "flex w-full flex-col items-center gap-1 rounded-lg border-2 border-dashed p-8 text-center transition-colors",
                  dragging
                    ? "border-primary bg-primary/5"
                    : "border-border hover:border-primary/50",
                  scanMut.isPending && "pointer-events-none opacity-60",
                )}
                onClick={() => inputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  addFiles(e.dataTransfer.files);
                }}
              >
                {scanMut.isPending ? (
                  <>
                    <IconLoader2 className="size-7 animate-spin text-primary" />
                    <span className="text-sm font-medium">
                      Reading {totalDocs}{" "}
                      {totalDocs === 1 ? "document" : "documents"}…
                    </span>
                    <span className="text-xs text-muted-foreground">
                      A photo takes a few seconds; a large workbook can take up
                      to a minute each.
                    </span>
                  </>
                ) : (
                  <>
                    <IconCamera className="size-7 text-muted-foreground" />
                    <span className="text-sm font-medium text-muted-foreground">
                      {totalDocs > 0
                        ? "Drop more documents or click to add"
                        : "Click or drop photos, PDFs or spreadsheets"}
                    </span>
                    <span className="text-xs text-muted-foreground/70">
                      Photos of hand-written notes and whiteboards work
                    </span>
                  </>
                )}
              </button>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={ACCEPTED}
                className="hidden"
                onChange={(e) => addFiles(e.target.files)}
              />

              {totalDocs > 0 && (
                <>
                  <ul className="flex flex-col gap-1">
                    {otherStoredFiles.map((f) => (
                      <li
                        key={`stored-${f.s3Key}`}
                        className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm"
                      >
                        <IconFileText className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{f.filename}</span>
                        <Badge
                          variant="secondary"
                          className="shrink-0 px-1.5 py-0 text-[10px]"
                        >
                          Saved
                        </Badge>
                        <button
                          type="button"
                          className="ml-auto shrink-0"
                          onClick={() =>
                            setStoredFiles((prev) =>
                              prev.filter((p) => p.s3Key !== f.s3Key),
                            )
                          }
                          aria-label={`Remove ${f.filename}`}
                          disabled={scanMut.isPending}
                        >
                          <IconX className="size-4 text-muted-foreground hover:text-destructive" />
                        </button>
                      </li>
                    ))}
                    {files.map((f, i) => (
                      <li
                        key={`${f.name}-${f.size}-${f.lastModified}`}
                        className="flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm"
                      >
                        <IconFileText className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{f.name}</span>
                        <button
                          type="button"
                          className="ml-auto shrink-0"
                          onClick={() => removeFileAt(i)}
                          aria-label={`Remove ${f.name}`}
                          disabled={scanMut.isPending}
                        >
                          <IconX className="size-4 text-muted-foreground hover:text-destructive" />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div>
                    <Button
                      onClick={() =>
                        scanMut.mutate({ docs: files, withAnswers: false })
                      }
                      disabled={scanMut.isPending}
                    >
                      {scanMut.isPending ? (
                        <IconLoader2 className="size-4 animate-spin" />
                      ) : (
                        <IconSparkles className="size-4" />
                      )}
                      Read {totalDocs}{" "}
                      {totalDocs === 1 ? "document" : "documents"}
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── Review what came back ───────────────────────────────────── */}
          {result && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2">
                {result.documents.map((doc) => (
                  <div
                    key={doc.filename}
                    className="flex flex-col gap-1 rounded-md border px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <IconFileText className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-sm font-medium">
                        {doc.filename}
                      </span>
                      {doc.failed ? (
                        <Badge variant="destructive" className="text-[10px]">
                          Not readable
                        </Badge>
                      ) : (
                        <>
                          {doc.documentType && (
                            <Badge variant="secondary" className="text-[10px]">
                              {doc.documentType}
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-[10px]">
                            {doc.lineCount} line
                            {doc.lineCount === 1 ? "" : "s"}
                          </Badge>
                          <Badge variant="outline" className="text-[10px]">
                            {doc.costCount} other cost
                            {doc.costCount === 1 ? "" : "s"}
                          </Badge>
                          {!doc.isQuoteSource && (
                            <Badge variant="secondary" className="text-[10px]">
                              Not a quote source
                            </Badge>
                          )}
                        </>
                      )}
                    </div>
                    {(doc.failureReason ?? doc.notes) && (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {doc.failureReason ?? doc.notes}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* The two failure modes that are real, and worth saying plainly. */}
              {result.isDemo && (
                <Notice tone="warn">
                  {result.demoReason === "no_key"
                    ? "The AI assistant isn't configured on this app, so nothing could be read. No sample data has been added — enter the lines by hand, or ask for the assistant to be switched on."
                    : "None of these documents could be read. Nothing has been added — try again, or enter the lines by hand."}
                  {result.notes ? ` ${result.notes}` : ""}
                </Notice>
              )}
              {!result.isDemo &&
                !result.isQuoteSource &&
                result.lines.length === 0 &&
                result.costs.length === 0 && (
                  <Notice tone="warn">
                    None of these documents look like a source of quote lines —
                    the reason is shown against each one above. Answer the
                    questions below and re-read, or enter the lines by hand.
                  </Notice>
                )}
              {/* `notes` is already shown against the document it came from,
                  just above — repeating it here as its own notice said the same
                  sentence twice. Only the two genuine problem cases above get a
                  standalone notice. */}

              {/* ── What the documents don't say ─────────────────────── */}
              {result.questions.length > 0 && (
                <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
                  <div>
                    <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <IconHelpCircle className="size-3.5" />
                      Questions before this is priced
                    </p>
                    <p className="text-xs text-muted-foreground">
                      The documents don't answer these. Answer what you can and
                      re-read — your answers are used instead of a guess.
                    </p>
                  </div>
                  {result.questions.map((q) => (
                    <div key={q} className="flex flex-col gap-1">
                      <Label className="text-sm font-normal leading-snug">
                        {q}
                      </Label>
                      <Input
                        value={answers[q] ?? ""}
                        onChange={(e) =>
                          setAnswers((prev) => ({
                            ...prev,
                            [q]: e.target.value,
                          }))
                        }
                        placeholder="Your answer…"
                        className="h-8 text-sm"
                      />
                    </div>
                  ))}
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        scanMut.mutate({ docs: files, withAnswers: true })
                      }
                      disabled={answeredCount === 0 || scanMut.isPending}
                    >
                      {scanMut.isPending ? (
                        <IconLoader2 className="size-4 animate-spin" />
                      ) : (
                        <IconSparkles className="size-4" />
                      )}
                      Re-read with my answers
                    </Button>
                  </div>
                </div>
              )}

              {lines.length > 0 && (
                <>
                  <div className="overflow-hidden rounded-lg border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10" />
                          <TableHead>Existing fixture</TableHead>
                          <TableHead>Proposed</TableHead>
                          <TableHead className="w-20">Qty</TableHead>
                          <TableHead className="w-24">Labor min</TableHead>
                          <TableHead className="w-28">Material $</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {lines.map((line, i) => (
                          <TableRow
                            key={line.key}
                            className={cn(!line.include && "opacity-40")}
                          >
                            <TableCell>
                              <Checkbox
                                checked={line.include}
                                onCheckedChange={(v) =>
                                  update(i, { include: v === true })
                                }
                                aria-label={`Include ${line.description || "line"}`}
                              />
                            </TableCell>
                            <TableCell className="whitespace-normal align-top">
                              <Input
                                value={line.description}
                                onChange={(e) =>
                                  update(i, { description: e.target.value })
                                }
                                className="h-8 text-xs"
                              />
                              {line.notes && (
                                <span className="mt-1 block text-[11px] text-muted-foreground">
                                  {line.notes}
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="whitespace-normal align-top">
                              <Input
                                value={line.ledRetrofit}
                                onChange={(e) =>
                                  update(i, { ledRetrofit: e.target.value })
                                }
                                className="h-8 text-xs"
                              />
                            </TableCell>
                            <TableCell className="align-top">
                              <Input
                                inputMode="decimal"
                                value={String(line.qty)}
                                onChange={(e) =>
                                  update(i, {
                                    qty: Math.max(
                                      0,
                                      Math.round(Number(e.target.value) || 0),
                                    ),
                                  })
                                }
                                className="h-8 text-right text-xs tabular-nums"
                              />
                            </TableCell>
                            <TableCell className="align-top">
                              <Input
                                inputMode="decimal"
                                value={String(line.laborMinutes)}
                                onChange={(e) =>
                                  update(i, {
                                    laborMinutes: Math.max(
                                      0,
                                      Math.round(Number(e.target.value) || 0),
                                    ),
                                  })
                                }
                                className="h-8 text-right text-xs tabular-nums"
                                title={
                                  line.laborMinutesDerived
                                    ? "Worked out from the labor cost on the page, not read from it"
                                    : undefined
                                }
                              />
                              {line.laborMinutesDerived && (
                                <span className="mt-0.5 block text-[10px] text-muted-foreground">
                                  derived
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="align-top">
                              <Input
                                inputMode="decimal"
                                value={String(line.materialCost)}
                                onChange={(e) =>
                                  update(i, {
                                    materialCost: Number(e.target.value) || 0,
                                  })
                                }
                                className="h-8 text-right text-xs tabular-nums"
                              />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Check anything before adding it — everything here is
                    editable, and it all lands in ordinary sheet cells you can
                    change afterwards.
                  </p>
                </>
              )}

              {/* ── Non-fixture costs ────────────────────────────────── */}
              {costs.length > 0 && (
                <>
                  <Separator />
                  <div className="flex flex-col gap-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Other costs found ({costs.length})
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Lifts, dumpsters, samples, storage, credits. These are
                      added to the project's overall items, not to a fixture
                      line.
                    </p>
                  </div>
                  {costs.map((cost, i) => (
                    <div
                      key={cost.key}
                      className={cn(
                        "flex items-start gap-2 rounded-md border px-3 py-2",
                        !cost.include && "opacity-40",
                      )}
                    >
                      <Checkbox
                        checked={cost.include}
                        onCheckedChange={(v) =>
                          updateCost(i, { include: v === true })
                        }
                        aria-label={`Include ${cost.label}`}
                        className="mt-1"
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <Input
                          value={cost.label}
                          onChange={(e) =>
                            updateCost(i, { label: e.target.value })
                          }
                          className="h-8 text-xs"
                        />
                        {cost.notes && (
                          <span className="text-[11px] text-muted-foreground">
                            {cost.notes}
                          </span>
                        )}
                      </div>
                      <Input
                        inputMode="decimal"
                        value={String(cost.amount)}
                        onChange={(e) =>
                          updateCost(i, {
                            amount: Number(e.target.value) || 0,
                          })
                        }
                        className="h-8 w-28 shrink-0 text-right text-xs tabular-nums"
                      />
                    </div>
                  ))}
                </>
              )}

              {/* ── Project details it picked up ─────────────────────── */}
              {Object.values(result.project).some(Boolean) && (
                <>
                  <Separator />
                  <div className="flex flex-col gap-1">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Project details found
                    </p>
                    <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs md:grid-cols-3">
                      {(
                        [
                          ["Customer", result.project.customer],
                          ["Address", result.project.address],
                          ["City", result.project.city],
                          ["State", result.project.state],
                          ["Building type", result.project.buildingType],
                          ["Utility", result.project.utilityCompany],
                          ["Scope", result.project.scope],
                          [
                            "Model",
                            result.project.suggestedModel === "labor"
                              ? "Labor only"
                              : result.project.suggestedModel === "turnkey"
                                ? "Material supply + labor"
                                : null,
                          ],
                        ] as [string, string | null][]
                      )
                        .filter(([, value]) => Boolean(value))
                        .map(([label, value]) => (
                          <div key={label}>
                            <span className="text-muted-foreground">
                              {label}:{" "}
                            </span>
                            <span className="text-foreground">{value}</span>
                          </div>
                        ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Only fields you've left blank get filled in.
                    </p>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 items-center border-t px-6 py-3 sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {result && (lines.length > 0 || costs.length > 0)
              ? `${chosen.length} of ${lines.length} lines · ${totalFixtures} fixtures` +
                (costs.length > 0
                  ? ` · ${chosenCosts.length} of ${costs.length} other costs`
                  : "")
              : ""}
          </span>
          <div className="flex items-center gap-2">
            {result && (
              <Button variant="ghost" size="sm" onClick={reset}>
                <IconX className="size-4" />
                Start over
              </Button>
            )}
            <Button variant="outline" onClick={result ? discard : close}>
              {result ? "Discard" : "Cancel"}
            </Button>
            <Button
              onClick={add}
              disabled={
                !result || (chosen.length === 0 && chosenCosts.length === 0)
              }
              title={
                chosen.length === 0 && chosenCosts.length === 0
                  ? "Nothing selected to add"
                  : undefined
              }
            >
              <IconSparkles className="size-4" />
              {chosen.length + chosenCosts.length > 0
                ? `Add ${chosen.length + chosenCosts.length} item${chosen.length + chosenCosts.length === 1 ? "" : "s"}`
                : "Add to sheet"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: "warn" | "info";
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-xs leading-relaxed",
        tone === "warn"
          ? "border-amber-500/30 bg-amber-500/5"
          : "border-border bg-muted/50 text-muted-foreground",
      )}
    >
      <IconAlertTriangle
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          tone === "warn" ? "text-amber-600" : "text-muted-foreground",
        )}
      />
      <span>{children}</span>
    </div>
  );
}
