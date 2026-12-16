/**
 * src/components/documents/project-documents-card.tsx
 *
 * "Documents" card for a single project — the surface that makes files
 * attached during project intake (or added later) visible from the quote.
 *
 * Files are linked to the PROJECT (`files.project_id`), not to the quote row,
 * so this card is keyed by project id and shows everything attached to it,
 * whether it came from the intake form, a draft, or this card's own uploader.
 *
 * Usage:
 *   <ProjectDocumentsCard projectId={12} />
 */

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LightingPackageSetup } from "@/components/takeoff/lighting-package-setup";
import { toast } from "sonner";
import {
  IconAlertTriangle,
  IconDownload,
  IconEye,
  IconFolderOpen,
  IconFolderUp,
  IconLoader2,
  IconPaperclip,
  IconRulerMeasure,
  IconSparkles,
  IconTrash,
  IconUpload,
  IconX,
} from "@tabler/icons-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { AnalysisQueuePanel } from "@/components/analysis/analysis-queue-panel";
import { ANALYSIS_JOBS_KEY, useAnalysisJobs } from "@/hooks/useAnalysisQueue";
import { useDocumentSettings } from "@/hooks/useDocumentSettings";
import {
  enqueueAnalysisJobs,
  type AnalysisJobView,
} from "@/services/db/analysisJobService";
import {
  deleteAuditFile,
  reattachFileContent,
} from "@/services/db/fileService";
import { AnalysisResultDialog } from "@/components/analysis/analysis-result-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { FilePreviewModal } from "@/components/FilePreviewModal";
import {
  FileTypeIcon,
  fmtFileDate,
  fmtFileSize,
} from "@/components/documents/file-type-icon";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  getFileDownloadUrl,
  listFilesByProject,
  uploadAuditFile,
} from "@/services/db/fileService";
import { cn } from "@/lib/utils";

const ACCEPTED_FILES =
  ".xlsx,.xls,.csv,.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.md,.doc,.docx";

const TYPE_LABEL: Record<"audit" | "esco", string> = {
  audit: "Lighting audit",
  esco: "ESCO list",
};

/** Drawing-takeoff roles, shown instead of the lighting type when set. */
export const PURPOSE_LABEL: Record<
  "drawing" | "estimate_template" | "rate_source" | "specification",
  string
> = {
  drawing: "Engineering drawing",
  estimate_template: "Estimate template",
  rate_source: "Rate source",
  specification: "Specification",
};

export function projectFilesQueryKey(projectId: number) {
  return ["project-files", projectId] as const;
}

// ─────────────────────────────────────────────────────────────────────────────
// Upload dialog — multiple files at once, all linked to this project
// ─────────────────────────────────────────────────────────────────────────────

function fileKey(f: File) {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

export function readAsBase64(file: File): Promise<string> {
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

function AddDocumentsDialog({
  onUploadedPdf,
  projectId,
  open,
  onClose,
}: {
  onUploadedPdf: (file: { id: number; filename: string }) => void;
  projectId: number;
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();
  const inputRef = useRef<HTMLInputElement>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [fileType, setFileType] = useState<"audit" | "esco">("audit");
  const [dragging, setDragging] = useState(false);

  const reset = () => {
    setFiles([]);
    setFileType("audit");
    setDragging(false);
  };

  const close = () => {
    reset();
    onClose();
  };

  // Appends rather than replaces, and de-dupes, so picking twice accumulates.
  const addFiles = (picked: FileList | File[]) => {
    const incoming = Array.from(picked);
    if (incoming.length === 0) return;
    setFiles((prev) => {
      const seen = new Set(prev.map(fileKey));
      return [...prev, ...incoming.filter((f) => !seen.has(fileKey(f)))];
    });
    // Without this the native input never fires onChange again for the same
    // filename, so removing a file and re-picking it would appear to do nothing.
    if (inputRef.current) inputRef.current.value = "";
  };

  const removeAt = (idx: number) =>
    setFiles((prev) => prev.filter((_, i) => i !== idx));

  const uploadMut = useMutation({
    mutationFn: async () => {
      // Per-file fault isolation: one unreadable file must not lose the rest.
      const failed: string[] = [];
      // Keep the FIRST real reason. "Please try again" is actively wrong
      // advice when storage is down — trying again won't help, and the
      // estimator needs to know it's not their file.
      let reason: string | null = null;
      let uploaded = 0;
      let pdf: { id: number; filename: string } | null = null;
      for (const file of files) {
        try {
          const base64 = await readAsBase64(file);
          const saved = await uploadAuditFile({
            data: {
              projectId,
              filename: file.name,
              type: fileType,
              base64,
              mimeType: file.type || "application/octet-stream",
            },
          });
          uploaded += 1;
          if (!pdf && file.name.toLowerCase().endsWith(".pdf"))
            pdf = { id: saved.id, filename: file.name };
        } catch (err) {
          failed.push(file.name);
          reason ??= err instanceof Error ? err.message : null;
        }
      }
      return { uploaded, failed, reason, pdf };
    },
    onSuccess: ({ uploaded, failed, reason, pdf }) => {
      if (uploaded > 0) {
        toast.success(
          uploaded === 1 ? "Document added" : `${uploaded} documents added`,
          { description: "They're now listed on this quote." },
        );
        qc.invalidateQueries({ queryKey: projectFilesQueryKey(projectId) });
        qc.invalidateQueries({ queryKey: ["files"] });
        qc.invalidateQueries({ queryKey: ["dashboard"] });
      }
      if (failed.length > 0) {
        toast.error(
          failed.length === 1
            ? `Couldn't add "${failed[0]}"`
            : `Couldn't add ${failed.length} files`,
          {
            description: reason ?? "Please try those again.",
            duration: 10000,
          },
        );
      }
      if (uploaded > 0) close();
      if (pdf) onUploadedPdf(pdf);
    },
    onError: (err) => {
      toast.error("Upload failed", {
        description: err instanceof Error ? err.message : "Please try again.",
      });
    },
  });

  const totalBytes = files.reduce((s, f) => s + f.size, 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add documents</DialogTitle>
          <DialogDescription>
            Attach audit spreadsheets, ESCO lists, PDFs or site photos to this
            project. They'll appear on the quote right away.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {/* Drop zone */}
          <button
            type="button"
            className={cn(
              "flex flex-col items-center gap-1 rounded-lg border-2 border-dashed p-6 text-center transition-colors",
              dragging
                ? "border-primary bg-primary/5"
                : "border-border hover:border-primary/50",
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
            <IconUpload className="size-6 text-muted-foreground" />
            <span className="text-sm font-medium text-muted-foreground">
              Click or drag files here
            </span>
            <span className="text-xs text-muted-foreground/70">
              Excel, CSV, PDF, Word, images — several at once
            </span>
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            accept={ACCEPTED_FILES}
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
            }}
          />

          {/* Selected files */}
          {files.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">
                  {files.length} {files.length === 1 ? "file" : "files"} ·{" "}
                  {fmtFileSize(totalBytes)}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-auto px-2 py-1 text-xs"
                  onClick={() => setFiles([])}
                >
                  Clear all
                </Button>
              </div>
              <ul className="flex flex-col gap-1">
                {files.map((f, idx) => (
                  <li
                    key={fileKey(f)}
                    className="flex items-center gap-2 rounded-md border bg-muted/40 px-2 py-1.5"
                  >
                    <FileTypeIcon
                      filename={f.name}
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {f.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {fmtFileSize(f.size)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${f.name}`}
                      onClick={() => removeAt(idx)}
                      className="text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <IconX className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Document type */}
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Document type</span>
            <div className="flex gap-4">
              {(["audit", "esco"] as const).map((t) => (
                <label
                  key={t}
                  className="flex cursor-pointer items-center gap-2 text-sm"
                >
                  <input
                    type="radio"
                    name="document-type"
                    value={t}
                    checked={fileType === t}
                    onChange={() => setFileType(t)}
                  />
                  {t === "audit" ? "Lighting audit" : "ESCO material list"}
                </label>
              ))}
            </div>
          </div>

          {!caps?.s3Enabled && (
            <p className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              Storage isn't configured, so only the file name and size will be
              saved — the document itself won't be viewable or downloadable.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            onClick={() => uploadMut.mutate()}
            disabled={files.length === 0 || uploadMut.isPending}
          >
            {uploadMut.isPending && (
              <IconLoader2 className="mr-1.5 size-4 animate-spin" />
            )}
            {files.length > 1
              ? `Add ${files.length} documents`
              : "Add document"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Card
// ─────────────────────────────────────────────────────────────────────────────

export function ProjectDocumentsCard({ projectId }: { projectId: number }) {
  const { data: caps } = useCapabilities();
  const qc = useQueryClient();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [packageOpen, setPackageOpen] = useState(false);
  const navigate = useNavigate();

  const [previewId, setPreviewId] = useState<number | null>(null);
  const [previewName, setPreviewName] = useState<string>("");
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [reviewJob, setReviewJob] = useState<AnalysisJobView | null>(null);
  /** The name-only row currently being re-attached, if any. */
  const [reattachId, setReattachId] = useState<number | null>(null);
  const reattachInputRef = useRef<HTMLInputElement | null>(null);
  /** The row awaiting delete confirmation, if any. */
  const [deleteTarget, setDeleteTarget] = useState<{
    id: number;
    filename: string;
  } | null>(null);

  const {
    data: docs,
    isLoading,
    isError,
  } = useQuery({
    queryKey: projectFilesQueryKey(projectId),
    queryFn: () => listFilesByProject({ data: projectId }),
    enabled: caps?.databaseEnabled === true,
    // Documents can also be added/removed from Audits & Files, so the router's
    // global 5-minute staleTime is wrong for this list — it would keep serving a
    // cached copy that's missing files the user just uploaded elsewhere.
    staleTime: 0,
    refetchOnMount: "always",
  });

  // ── Document analysis ────────────────────────────────────────────────────
  // Scoped to this project so the panel can never show another job's files.
  const {
    jobs,
    isLoading: jobsLoading,
    byKey,
  } = useAnalysisJobs({ projectId });
  // Switched off for the workspace? Then the feature isn't here at all — no
  // buttons, no panel. See `@/lib/documentSettings`.
  const { aiEnabled, canAnalyseOnDemand } = useDocumentSettings();

  const enqueue = useMutation({
    mutationFn: (docs: { s3Key: string; filename: string; fileId: number }[]) =>
      enqueueAnalysisJobs({
        data: {
          documents: docs.map((d) => ({ ...d, projectId })),
        },
      }),
    onSuccess: (res, docs) => {
      qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
      if (res.queued === 0 && res.alreadyQueued > 0) {
        toast.info("Already queued", {
          description: "That document is already waiting to be read.",
        });
        return;
      }
      toast.success(
        res.queued === 1
          ? `Queued ${docs[0]?.filename ?? "1 document"}`
          : `Queued ${res.queued} documents`,
        {
          description:
            "They're read one at a time. Progress shows above the list.",
        },
      );
    },
    onError: () => toast.error("Couldn't queue that document for analysis."),
  });

  /**
   * Fills in a row that has no stored content — see `reattachFileContent`.
   * These rows exist because uploads used to fail silently.
   */
  const reattach = useMutation({
    mutationFn: async ({ id, file }: { id: number; file: File }) => {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(String(reader.result).split(",")[1] ?? "");
        reader.onerror = () => reject(new Error("Couldn't read that file."));
        reader.readAsDataURL(file);
      });
      return reattachFileContent({
        data: {
          id,
          filename: file.name,
          base64,
          mimeType: file.type || "application/octet-stream",
        },
      });
    },
    onSuccess: (_r, { file }) => {
      qc.invalidateQueries({ queryKey: projectFilesQueryKey(projectId) });
      qc.invalidateQueries({ queryKey: ["files"] });
      toast.success(`${file.name} attached`, {
        description: "It can now be previewed, downloaded and analysed.",
      });
    },
    onError: (err) =>
      toast.error("Couldn't attach that file", {
        description: err instanceof Error ? err.message : "Please try again.",
      }),
    onSettled: () => setReattachId(null),
  });

  /**
   * Removes the document everywhere: the stored file, its analysis jobs and
   * the row itself (see `deleteAuditFile`). Same behaviour as Audits & Files.
   */
  const remove = useMutation({
    mutationFn: (id: number) => deleteAuditFile({ data: id }),
    onSuccess: (_r, id) => {
      const gone = docs?.find((d) => d.id === id);
      qc.invalidateQueries({ queryKey: projectFilesQueryKey(projectId) });
      qc.invalidateQueries({ queryKey: ["files"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
      toast.success("Document removed", {
        description: gone
          ? `"${gone.filename}" has been deleted.`
          : "The document has been deleted.",
      });
      setDeleteTarget(null);
    },
    onError: (err) =>
      toast.error("Couldn't remove that document", {
        description: err instanceof Error ? err.message : "Please try again.",
      }),
  });

  const handleDownload = async (id: number) => {
    setDownloadingId(id);
    try {
      const result = await getFileDownloadUrl({ data: id });
      if (!result.available) {
        toast.error("Download unavailable", { description: result.reason });
        return;
      }
      const a = document.createElement("a");
      a.href = result.url;
      a.download = result.filename;
      a.rel = "noopener noreferrer";
      a.target = "_blank";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      toast.error("Download failed", {
        description: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setDownloadingId(null);
    }
  };

  const count = docs?.length ?? 0;

  return (
    <Card id="project-documents" className="mt-6 print:hidden">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base font-medium">
          <IconPaperclip className="size-4 text-muted-foreground" />
          Documents
          {count > 0 && (
            <Badge variant="secondary" className="ml-1">
              {count}
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Files attached to this project — uploaded with the intake form or
          added here.
        </CardDescription>
        <CardAction className="flex gap-2">
          <Link
            to="/takeoff/$projectId"
            params={{ projectId: String(projectId) }}
            search={{ run: undefined, setup: undefined }}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            <IconRulerMeasure className="size-4" />
            Drawing history
          </Link>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setUploadOpen(true)}
          >
            <IconUpload className="size-4" />
            Add documents
          </Button>
          <Button size="sm" onClick={() => setPackageOpen(true)}>
            <IconFolderUp className="size-4" />
            Upload bid package
          </Button>
        </CardAction>
        <Dialog open={packageOpen} onOpenChange={setPackageOpen}>
          <DialogContent className="max-h-screen overflow-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>Upload bid package</DialogTitle>
              <DialogDescription>
                Drop in the whole bid folder or its .zip. The lighting fixtures
                are counted from the drawings and you get the Excel estimate.
              </DialogDescription>
            </DialogHeader>
            <LightingPackageSetup
              bare
              projectId={projectId}
              onCreated={(id) => {
                setPackageOpen(false);
                navigate({
                  to: "/takeoff/$projectId",
                  params: { projectId: String(projectId) },
                  search: { lighting: id },
                });
              }}
            />
          </DialogContent>
        </Dialog>
      </CardHeader>

      <CardContent className={cn(count > 0 && !isLoading && !isError && "p-0")}>
        {/* Progress for anything being read right now. Rendered above the
            table so it reads as an update about these files, not a separate
            feature. */}
        {aiEnabled && (jobs.length > 0 || jobsLoading) && (
          <div
            className={cn(
              "mb-4",
              count > 0 && !isLoading && !isError && "px-6 pt-6",
            )}
          >
            <AnalysisQueuePanel
              jobs={jobs}
              isLoading={jobsLoading}
              onReview={setReviewJob}
            />
          </div>
        )}

        {isLoading && (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-3/4" />
          </div>
        )}

        {!isLoading && isError && (
          <p className="text-sm text-destructive">
            Couldn't load this project's documents. Please refresh the page.
          </p>
        )}

        {!isLoading && !isError && count === 0 && (
          <Empty className="border-0 py-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconFolderOpen />
              </EmptyMedia>
              <EmptyTitle>No documents yet</EmptyTitle>
              <EmptyDescription>
                Audits, ESCO lists, photos and PDFs attached to this project
                show up here.
              </EmptyDescription>
            </EmptyHeader>
            <Button size="sm" onClick={() => setUploadOpen(true)}>
              <IconUpload className="size-4" />
              Add documents
            </Button>
          </Empty>
        )}

        {!isLoading && !isError && count > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Document</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Size</TableHead>
                <TableHead>Added</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {docs?.map((doc) => {
                const stored = Boolean(doc.s3Key);
                const job = doc.s3Key ? byKey.get(doc.s3Key) : undefined;
                const analysing =
                  job?.status === "queued" || job?.status === "running";
                return (
                  <TableRow key={doc.id}>
                    <TableCell className="max-w-[320px] whitespace-normal align-top font-medium">
                      <span className="flex items-start gap-2">
                        <FileTypeIcon
                          filename={doc.filename}
                          className="mt-0.5 size-4 shrink-0"
                        />
                        <span className="break-words">{doc.filename}</span>
                      </span>
                      {!stored && (
                        <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          Name only — the file itself was never saved
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 gap-1 px-2 text-[11px]"
                            disabled={reattach.isPending}
                            onClick={() => {
                              setReattachId(doc.id);
                              reattachInputRef.current?.click();
                            }}
                          >
                            {reattach.isPending && reattachId === doc.id ? (
                              <IconLoader2 className="size-3 animate-spin" />
                            ) : (
                              <IconUpload className="size-3" />
                            )}
                            Attach the file
                          </Button>
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="align-top">
                      <Badge variant="outline">
                        {doc.purpose
                          ? PURPOSE_LABEL[doc.purpose]
                          : TYPE_LABEL[doc.type]}
                      </Badge>
                    </TableCell>
                    <TableCell className="align-top text-muted-foreground">
                      {fmtFileSize(doc.size)}
                    </TableCell>
                    <TableCell className="align-top text-muted-foreground">
                      {fmtFileDate(doc.uploadedAt)}
                    </TableCell>
                    <TableCell className="align-top text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!stored}
                          title={
                            stored
                              ? `Preview ${doc.filename}`
                              : "File content wasn't stored"
                          }
                          onClick={() => {
                            setPreviewName(doc.filename);
                            setPreviewId(doc.id);
                          }}
                        >
                          <IconEye className="size-4" />
                          Preview
                        </Button>
                        {canAnalyseOnDemand && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!stored || analysing}
                            title={
                              stored
                                ? analysing
                                  ? "Already being read"
                                  : `Read ${doc.filename} with AI`
                                : "File content wasn't stored"
                            }
                            onClick={() =>
                              enqueue.mutate([
                                {
                                  s3Key: doc.s3Key as string,
                                  filename: doc.filename,
                                  fileId: doc.id,
                                },
                              ])
                            }
                          >
                            {analysing ? (
                              <IconLoader2 className="size-4 animate-spin" />
                            ) : (
                              <IconSparkles className="size-4" />
                            )}
                            {analysing ? "Reading" : "Analyse"}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!stored || downloadingId === doc.id}
                          title={
                            stored
                              ? `Download ${doc.filename}`
                              : "File content wasn't stored"
                          }
                          onClick={() => void handleDownload(doc.id)}
                        >
                          {downloadingId === doc.id ? (
                            <IconLoader2 className="size-4 animate-spin" />
                          ) : (
                            <IconDownload className="size-4" />
                          )}
                          Download
                        </Button>
                        {/* Deleting is irreversible and takes the document's
                            analysis with it, which the confirmation says. */}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          disabled={
                            remove.isPending && remove.variables === doc.id
                          }
                          title={`Delete ${doc.filename}`}
                          onClick={() =>
                            setDeleteTarget({
                              id: doc.id,
                              filename: doc.filename,
                            })
                          }
                        >
                          {remove.isPending && remove.variables === doc.id ? (
                            <IconLoader2 className="size-4 animate-spin" />
                          ) : (
                            <IconTrash className="size-4" />
                          )}
                          Delete
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>

      {/* One picker for the whole table; `reattachId` says which row it's for. */}
      <input
        ref={reattachInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Reset first: without this, picking the same file twice never
          // fires onChange again.
          e.target.value = "";
          if (file && reattachId != null) {
            reattach.mutate({ id: reattachId, file });
          }
        }}
      />

      <AddDocumentsDialog
        onUploadedPdf={(file) => {
          setPreviewId(file.id);
          setPreviewName(file.filename);
        }}
        projectId={projectId}
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
      />

      <FilePreviewModal
        projectId={projectId}
        fileId={previewId}
        filename={previewName}
        onClose={() => setPreviewId(null)}
      />

      {/* Deleting a document is permanent — the stored file goes with it. */}
      <Dialog
        open={!!deleteTarget}
        onOpenChange={(v) => {
          if (!v && !remove.isPending) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this document?</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">
                "{deleteTarget?.filename}"
              </span>{" "}
              will be permanently removed from this project, along with anything
              the AI read from it. This can't be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={remove.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (deleteTarget) remove.mutate(deleteTarget.id);
              }}
            >
              {remove.isPending ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconTrash className="size-4" />
              )}
              {remove.isPending ? "Deleting…" : "Delete document"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* No Apply here: the costing sheet lives in the intake form, so this
          reads out the findings rather than offering a button that couldn't
          do anything. */}
      <AnalysisResultDialog
        job={reviewJob}
        onClose={() => setReviewJob(null)}
        applyHint="Open Edit Form to add these to the costing sheet."
      />
    </Card>
  );
}
