import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useRef } from "react";
import { toast } from "sonner";
import {
  IconFiles,
  IconUpload,
  IconTrash,
  IconEye,
  IconDownload,
  IconArrowUpRight,
  IconLoader2,
  IconX,
  IconAlertTriangle,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  listAllFiles,
  uploadAuditFile,
  deleteAuditFile,
  getFileDownloadUrl,
} from "@/services/db/fileService";
import { listProjects } from "@/services/db/projectService";
import { FilePreviewModal } from "@/components/FilePreviewModal";
import { StorageCheckCard } from "@/components/documents/storage-check-card";
import { FileTypeIcon } from "@/components/documents/file-type-icon";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_protected/audits")({
  component: AuditsPage,
});

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Stable keys for the fixed-length loading skeleton rows. */
const SKELETON_ROWS = ["s1", "s2", "s3", "s4"] as const;

function fmtBytes(b: number): string {
  if (b === 0) return "—";
  return b < 1_000_000
    ? `${Math.round(b / 1000)} KB`
    : `${(b / 1_000_000).toFixed(1)} MB`;
}

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Upload dialog
// ─────────────────────────────────────────────────────────────────────────────

function UploadDialog({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { data: caps } = useCapabilities();
  const qc = useQueryClient();

  const { data: projects = [] } = useQuery({
    queryKey: ["projects-list"],
    queryFn: () => listProjects(),
    enabled: open,
  });

  const [file, setFile] = useState<File | null>(null);
  const [projectId, setProjectId] = useState<string>("");
  const [fileType, setFileType] = useState<"audit" | "esco">("audit");
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFile(null);
    setProjectId("");
    setFileType("audit");
  };

  const uploadMut = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("A file is required.");
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const r = reader.result as string;
          resolve(r.split(",")[1] ?? r);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      return uploadAuditFile({
        data: {
          projectId: projectId ? Number(projectId) : null,
          filename: file.name,
          type: fileType,
          base64,
          mimeType: file.type || "application/octet-stream",
        },
      });
    },
    onSuccess: (uploaded) => {
      toast.success("File uploaded", {
        description: `"${uploaded.filename}" is ready to use.`,
      });
      qc.invalidateQueries({ queryKey: ["files"] });
      // Prefix match — refreshes the Documents card on whichever quote page
      // this file was just linked to.
      qc.invalidateQueries({ queryKey: ["project-files"] });
      reset();
      onSuccess();
      onClose();
    },
    onError: (err) => {
      toast.error(
        `Upload failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      );
    },
  });

  const canUpload = caps?.s3Enabled || caps?.databaseEnabled;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          reset();
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Upload file</DialogTitle>
          <DialogDescription>
            Attach an audit spreadsheet, ESCO list, or site photo to a project.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Drop zone */}
          <section
            aria-label="File to upload"
            className={cn(
              "border-2 border-dashed rounded-lg text-center transition-colors",
              dragging
                ? "border-primary bg-primary/5"
                : "border-border hover:border-primary/50",
              file && "border-primary/50 bg-primary/5",
            )}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files[0];
              if (f) setFile(f);
            }}
          >
            <input
              ref={inputRef}
              type="file"
              className="hidden"
              accept=".xlsx,.xls,.csv,.pdf,.png,.jpg,.jpeg,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setFile(f);
              }}
            />
            {file ? (
              <div className="flex items-center justify-center gap-2 p-6">
                <FileTypeIcon filename={file.name} className="size-5" />
                <span className="text-sm font-medium truncate max-w-xs">
                  {file.name}
                </span>
                <button
                  type="button"
                  aria-label="Remove selected file"
                  onClick={() => setFile(null)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <IconX className="size-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="w-full space-y-1 p-6 cursor-pointer"
              >
                <IconUpload className="size-6 mx-auto text-muted-foreground" />
                <span className="block text-sm font-medium text-muted-foreground">
                  Click or drag a file here
                </span>
                <span className="block text-xs text-muted-foreground/60">
                  Excel, CSV, PDF, images supported
                </span>
              </button>
            )}
          </section>

          {/* Project selector */}
          <div className="space-y-1.5">
            <label htmlFor="audit-project" className="text-sm font-medium">
              Link to project{" "}
              <span className="text-muted-foreground font-normal">
                (optional)
              </span>
            </label>
            <select
              id="audit-project"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">Select a project…</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} — {p.customer}
                </option>
              ))}
            </select>
          </div>

          {/* File type */}
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">File type</legend>
            <div className="flex gap-3">
              {(["audit", "esco"] as const).map((t) => (
                <label
                  key={t}
                  className="flex items-center gap-2 text-sm cursor-pointer"
                >
                  <input
                    type="radio"
                    name="filetype"
                    value={t}
                    checked={fileType === t}
                    onChange={() => setFileType(t)}
                  />
                  {t === "audit" ? "Lighting audit" : "ESCO material list"}
                </label>
              ))}
            </div>
          </fieldset>

          {!canUpload && (
            <p className="text-xs text-muted-foreground bg-muted rounded-md px-3 py-2">
              File metadata will be saved. Enable S3 storage to persist file
              content.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button
            onClick={() => uploadMut.mutate()}
            disabled={!file || uploadMut.isPending}
          >
            {uploadMut.isPending && (
              <IconLoader2 className="size-4 animate-spin mr-1.5" />
            )}
            Upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

function AuditsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [previewFilename, setPreviewFilename] = useState<string | undefined>();
  const [deleteConfirmFile, setDeleteConfirmFile] = useState<{
    id: number;
    filename: string;
  } | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  const { data: files = [], isLoading: filesLoading } = useQuery({
    queryKey: ["files"],
    queryFn: () => listAllFiles(),
    enabled: caps?.databaseEnabled === true,
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteAuditFile({ data: id }),
    onSuccess: (_, _id) => {
      const f = deleteConfirmFile;
      toast.success("File removed", {
        description: f ? `"${f.filename}" has been deleted.` : undefined,
      });
      setDeleteConfirmFile(null);
      qc.invalidateQueries({ queryKey: ["files"] });
      qc.invalidateQueries({ queryKey: ["project-files"] });
    },
    onError: () =>
      toast.error("Failed to remove file", {
        description: "Please try again.",
      }),
  });

  const openPreview = (id: number, filename: string) => {
    setPreviewId(id);
    setPreviewFilename(filename);
  };

  const handleDownload = async (id: number) => {
    setDownloadingId(id);
    try {
      const result = await getFileDownloadUrl({ data: id });
      if (!result.available) {
        toast.error("Download unavailable", { description: result.reason });
        return;
      }
      // Trigger a real browser download (not just navigation) with the
      // original filename + extension preserved via the `download` attribute.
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

  const isLoading = capsLoading || filesLoading;
  const { isError } = useQuery({
    queryKey: ["files"],
    queryFn: () => listAllFiles(),
    enabled: caps?.databaseEnabled === true,
  });

  if (isError)
    return (
      <div className="page-enter flex flex-col items-center justify-center py-24 text-center">
        <IconAlertTriangle className="size-8 text-destructive mb-3" />
        <p className="text-sm font-medium">Failed to load files</p>
        <p className="text-xs text-muted-foreground mt-1">
          Refresh the page to try again.
        </p>
      </div>
    );

  return (
    <div className="space-y-6 max-w-screen-xl page-enter">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Audits &amp; Files
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Uploaded lighting audits, floor plans, and supporting documents.
          </p>
        </div>
        <Button
          size="sm"
          className="gap-1.5"
          onClick={() => setUploadOpen(true)}
          disabled={!caps?.databaseEnabled}
        >
          <IconUpload className="size-4" />
          Upload File
        </Button>
      </div>

      {/* Reconciles this list against what's actually in storage. Quiet when
          everything is accounted for. */}
      <StorageCheckCard />

      <Card className="shadow-none">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <IconFiles className="size-4 text-muted-foreground" />
            All files
            {files.length > 0 && (
              <Badge variant="secondary" className="text-[11px]">
                {files.length}
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading && (
            <div className="divide-y">
              {SKELETON_ROWS.map((rowKey) => (
                <div
                  key={rowKey}
                  className="flex items-center gap-4 px-4 py-3.5"
                >
                  <Skeleton className="size-7 rounded-md shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-48" />
                    <Skeleton className="h-3 w-28" />
                  </div>
                  <Skeleton className="h-5 w-14 rounded-full hidden sm:block" />
                  <Skeleton className="h-4 w-16 hidden md:block" />
                  <Skeleton className="h-4 w-20 hidden md:block" />
                  <div className="flex gap-1.5">
                    <Skeleton className="size-7 rounded-md" />
                    <Skeleton className="size-7 rounded-md" />
                    <Skeleton className="size-7 rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {!isLoading && files.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
              <div className="size-12 rounded-full bg-muted flex items-center justify-center">
                <IconFiles className="size-6 text-muted-foreground" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">
                  No files uploaded yet
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Upload audits and ESCO lists to link them to projects.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={() => setUploadOpen(true)}
              >
                <IconUpload className="size-4" />
                Upload first file
              </Button>
            </div>
          )}

          {!isLoading && files.length > 0 && (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-6">File</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Project</TableHead>
                    <TableHead>Size</TableHead>
                    <TableHead>Uploaded</TableHead>
                    <TableHead className="w-32 sticky right-0 bg-card shadow-[-8px_0_8px_-4px_rgba(0,0,0,0.04)]" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {files.map((f) => (
                    <TableRow key={f.id} className="group">
                      <TableCell className="pl-6">
                        <div className="flex items-center gap-2.5">
                          <FileTypeIcon
                            filename={f.filename}
                            className="size-4 shrink-0"
                          />
                          <button
                            type="button"
                            onClick={() => openPreview(f.id, f.filename)}
                            className="text-sm font-medium text-foreground hover:text-primary truncate max-w-xs text-left"
                          >
                            {f.filename}
                          </button>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className="text-[10px] capitalize"
                        >
                          {f.type}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {f.projectName ? (
                          <button
                            type="button"
                            onClick={() =>
                              navigate({
                                to: "/quote/$projectId",
                                params: { projectId: String(f.projectId) },
                              })
                            }
                            className="text-sm text-muted-foreground hover:text-foreground flex items-center gap-1 group/link"
                          >
                            {f.projectName}
                            <IconArrowUpRight className="size-3 opacity-0 group-hover/link:opacity-100 transition-opacity" />
                          </button>
                        ) : (
                          <span className="text-muted-foreground text-sm">
                            —
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {fmtBytes(f.size)}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {fmtDate(f.uploadedAt)}
                      </TableCell>
                      <TableCell className="sticky right-0 bg-card shadow-[-8px_0_8px_-4px_rgba(0,0,0,0.04)]">
                        <div className="flex items-center gap-1 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7"
                            onClick={() => openPreview(f.id, f.filename)}
                            title="Preview"
                          >
                            <IconEye className="size-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7"
                            disabled={downloadingId === f.id || !f.s3Key}
                            onClick={() => handleDownload(f.id)}
                            title={
                              f.s3Key ? "Download" : "File content not stored"
                            }
                          >
                            {downloadingId === f.id ? (
                              <Spinner className="size-3.5" />
                            ) : (
                              <IconDownload className="size-3.5" />
                            )}
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7 text-destructive hover:text-destructive"
                            disabled={
                              deleteMut.isPending &&
                              deleteMut.variables === f.id
                            }
                            onClick={() =>
                              setDeleteConfirmFile({
                                id: f.id,
                                filename: f.filename,
                              })
                            }
                            title="Delete"
                          >
                            {deleteMut.isPending &&
                            deleteMut.variables === f.id ? (
                              <Spinner className="size-3.5 text-destructive" />
                            ) : (
                              <IconTrash className="size-3.5" />
                            )}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <UploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSuccess={() => {}}
      />

      <FilePreviewModal
        fileId={previewId}
        filename={previewFilename}
        onClose={() => {
          setPreviewId(null);
          setPreviewFilename(undefined);
        }}
      />

      {/* Delete confirm dialog */}
      <Dialog
        open={!!deleteConfirmFile}
        onOpenChange={(v) => {
          if (!v) setDeleteConfirmFile(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove file?</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">
                "{deleteConfirmFile?.filename}"
              </span>{" "}
              will be permanently deleted. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteConfirmFile(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="gap-1.5"
              disabled={deleteMut.isPending}
              onClick={() => {
                if (deleteConfirmFile) deleteMut.mutate(deleteConfirmFile.id);
              }}
            >
              {deleteMut.isPending ? (
                <Spinner className="size-4 text-white" />
              ) : (
                <IconTrash className="size-4" />
              )}
              {deleteMut.isPending ? "Removing…" : "Remove file"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
