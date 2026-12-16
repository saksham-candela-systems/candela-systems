/**
 * src/components/lumen/create-draft-dialog.tsx
 *
 * "Create a draft quote?" — the ONE confirmation between dashboard Lumen and
 * an actual draft quote. Accepting authorises an internal, possibly
 * incomplete draft from exactly what is shown here: the (editable) request,
 * the earlier statements left ticked, the attached files and the pricing
 * choices. Nothing else — no other project, earlier job or AI suggestion —
 * is used as a supervisor fact. Cancelling creates nothing.
 *
 * Retries reuse the same creation-request id, so a double click, a network
 * retry or a second tab lands on the same draft. Opening the dialog again
 * for a new request gets a new id, so identical wording can still create a
 * separate draft on purpose.
 */

import {
  IconAlertTriangle,
  IconFile,
  IconLoader2,
  IconRefresh,
  IconTrash,
  IconUpload,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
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
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { FixtureReviewStep } from "@/components/lumen/fixture-review";
import { pasteTablePreservingStructure } from "@/components/lumen/table-paste";
import {
  type FixtureReview,
  hasCollapsedTable,
  reviewFromRequest,
  reviewProblems,
} from "@/lib/fixtureTable";
import {
  LUMEN_DRAFT_ACCEPT,
  LUMEN_DRAFT_FORMATS,
  lumenFileError,
} from "@/lib/lumenDraftFiles";
import { cn } from "@/lib/utils";
import {
  type CreateDraftResult,
  createLumenDraftQuote,
  getLumenDraftSetup,
  previewLumenTable,
  removeLumenDraftAttachment,
  uploadLumenDraftAttachment,
} from "@/services/db/lumenDraftService";

type PendingFile = {
  key: string;
  file: File;
  status: "uploading" | "uploaded" | "failed";
  id?: string;
  error?: string;
};

function newRequestId() {
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `ldr-${rand}`;
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () =>
      reject(new Error("Couldn't read the file from your device."));
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.readAsDataURL(file);
  });
}

const fmtSize = (n: number) =>
  n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;

export function CreateDraftDialog({
  request,
  earlier,
  onCancel,
  onCreated,
}: {
  request: string;
  /** The supervisor's own earlier statements that may matter. */
  earlier: string[];
  onCancel: (text: string) => void;
  onCreated: (r: CreateDraftResult) => void;
}) {
  const [requestId] = useState(newRequestId);
  const [text, setText] = useState(request);
  const [keep, setKeep] = useState<Set<string>>(() => new Set(earlier));
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const retries = useRef(0);
  /** The fixture table under review; null = the request step. */
  const [review, setReview] = useState<FixtureReview | null>(null);

  const { data: setup, isLoading: setupLoading } = useQuery({
    queryKey: ["lumen-draft-setup"],
    queryFn: () => getLumenDraftSetup(),
    staleTime: 60_000,
  });

  const upload = async (key: string, file: File) => {
    setFiles((fs) =>
      fs.map((f) =>
        f.key === key ? { ...f, status: "uploading", error: undefined } : f,
      ),
    );
    try {
      const base64 = await toBase64(file);
      const res = await uploadLumenDraftAttachment({
        data: {
          creationRequestId: requestId,
          filename: file.name,
          mimeType: file.type,
          base64,
        },
      });
      setFiles((fs) =>
        fs.map((f) =>
          f.key === key ? { ...f, status: "uploaded", id: res.id } : f,
        ),
      );
    } catch (e) {
      setFiles((fs) =>
        fs.map((f) =>
          f.key === key
            ? {
                ...f,
                status: "failed",
                error: e instanceof Error ? e.message : "Upload failed.",
              }
            : f,
        ),
      );
    }
  };

  const addFiles = (list: FileList | null) => {
    if (!list || !setup) return;
    const room = setup.limits.maxFiles - files.length;
    const picked = Array.from(list).slice(0, Math.max(0, room));
    const next: PendingFile[] = picked.map((file) => {
      const err = lumenFileError(file.name, file.size, setup.limits);
      return {
        key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
        file,
        status: err ? "failed" : "uploading",
        error: err ?? undefined,
      };
    });
    setFiles((fs) => [...fs, ...next]);
    for (const f of next)
      if (f.status === "uploading") void upload(f.key, f.file);
  };

  const remove = async (f: PendingFile) => {
    setFiles((fs) => fs.filter((x) => x.key !== f.key));
    if (f.id)
      await removeLumenDraftAttachment({ data: { id: f.id } }).catch(
        () => undefined,
      );
  };

  const context = earlier.filter((e) => keep.has(e));
  // A request with a fixture table is reviewed before anything is created.
  // Separated tables are read here; a table whose columns ran together is
  // read on the server, where the model only helps locate its rows.
  const preview = useMutation({
    mutationFn: async (): Promise<FixtureReview | null> => {
      if (!hasCollapsedTable(text)) return reviewFromRequest(text);
      const res = await previewLumenTable({ data: { request: text, context } });
      return res.review;
    },
    onSuccess: (r) => {
      if (r) setReview(r);
      else submit();
    },
  });

  // One submission at a time: a double click lands before React re-renders
  // with `isPending`, so a ref guards it (the server dedupes retries too).
  const inFlight = useRef(false);
  const submit = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    create.mutate();
  };

  const create = useMutation({
    onSettled: () => {
      inFlight.current = false;
    },
    mutationFn: () => {
      return createLumenDraftQuote({
        data: {
          creationRequestId: requestId,
          reviewedTable: review,
          request: text,
          context,
          attachmentIds: files
            .filter((f) => f.status === "uploaded" && f.id)
            .map((f) => f.id as string),
          // No defaults are applied: markup, labor rate and tax come only
          // from what the request or files say; Lumen asks for the rest.
          pricing: {
            markupSource: "none",
            markupPct: null,
            laborRateSource: "none",
            laborRate: null,
            salesTaxPct: null,
          },
        },
      });
    },
    onSuccess: onCreated,
    onError: (e) => {
      // Another tab is finishing the same request: wait and ask again.
      if (
        e instanceof Error &&
        /another tab/i.test(e.message) &&
        retries.current < 20
      ) {
        retries.current += 1;
        setTimeout(() => create.mutate(), 3000);
      }
    },
  });

  // Cancelling creates nothing and keeps nothing: uploaded files are removed.
  const cancel = () => {
    for (const f of files)
      if (f.id)
        void removeLumenDraftAttachment({ data: { id: f.id } }).catch(
          () => undefined,
        );
    onCancel(text);
  };

  const uploading = files.some((f) => f.status === "uploading");
  const failedFiles = files.filter((f) => f.status === "failed");
  const uploaded = files.filter((f) => f.status === "uploaded");
  const busy = create.isPending || preview.isPending;
  const canCreate =
    !busy && !uploading && (text.trim().length > 0 || uploaded.length > 0);
  const reviewOpen = review ? reviewProblems(review) : [];
  const canConfirm = canCreate && review !== null && reviewOpen.length === 0;
  const filesBlocked = setup ? !setup.storageReady : true;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
    >
      <DialogContent
        className={cn(
          "max-h-[90vh] overflow-y-auto",
          review ? "sm:max-w-6xl" : "sm:max-w-xl",
        )}
      >
        <DialogHeader>
          <DialogTitle>
            {review ? "Review your fixture table" : "Create a draft quote?"}
          </DialogTitle>
          <DialogDescription>
            {review
              ? "These values will be used exactly as shown. Settle anything highlighted, then confirm — the draft is created only after that."
              : "We’ll combine your instructions with any files you add, then open a pre-filled New Project form. You can complete missing details with Lumen there — nothing is created until you click Create Project."}
          </DialogDescription>
        </DialogHeader>

        {review && (
          <FixtureReviewStep
            review={review}
            onChange={setReview}
            disabled={busy}
            onRepaste={() => {
              // Back to the request with the run-together text selected
              // for replacing.
              setReview(null);
              requestAnimationFrame(() => {
                const el = document.getElementById(
                  "ldr-request",
                ) as HTMLTextAreaElement | null;
                const at = el ? el.value.indexOf(review.sourceText) : -1;
                if (el && at >= 0) {
                  el.focus();
                  el.setSelectionRange(at, at + review.sourceText.length);
                }
              });
            }}
          />
        )}

        <div className="flex flex-col gap-4">
          <div className={cn("flex flex-col gap-1.5", review && "hidden")}>
            <Label htmlFor="ldr-request">Your request</Label>
            <Textarea
              id="ldr-request"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => pasteTablePreservingStructure(e, setText)}
              rows={review ? 3 : 5}
              className="text-sm"
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">
              Correct anything before creating. Paste a table straight from a
              spreadsheet or web page and its rows and columns are kept.
            </p>
          </div>

          {earlier.length > 0 && !review && (
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-medium">Earlier in this chat</p>
              <div className="flex flex-col gap-1.5 rounded-md border bg-muted/30 p-2">
                {earlier.map((e) => (
                  <div key={e} className="flex items-start gap-2 text-xs">
                    <Checkbox
                      aria-label={`Use: ${e}`}
                      checked={keep.has(e)}
                      disabled={create.isPending}
                      onCheckedChange={(v) =>
                        setKeep((s) => {
                          const n = new Set(s);
                          if (v) n.add(e);
                          else n.delete(e);
                          return n;
                        })
                      }
                    />
                    <span className="line-clamp-2">{e}</span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Only ticked statements are used. Lumen’s replies are never used
                as facts.
              </p>
            </div>
          )}

          <div className={cn("flex flex-col gap-1.5", review && "hidden")}>
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">Files (optional)</p>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept={LUMEN_DRAFT_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>
            {setupLoading ? (
              <Skeleton className="h-8 w-full" />
            ) : (
              <p className="text-xs text-muted-foreground">
                {LUMEN_DRAFT_FORMATS.map((f) => f.label).join(" · ")}. Up to{" "}
                {setup?.limits.maxFiles} files,{" "}
                {Math.round((setup?.limits.maxFileBytes ?? 0) / 1024 / 1024)} MB
                each.
                {filesBlocked &&
                  " File storage isn't set up for this app, so files can't be attached."}
                {setup?.documentReadingOff &&
                  ` ${setup.documentReadingOff} Files will be saved with the draft but not read.`}
                {setup &&
                  !setup.aiConfigured &&
                  " AI reading isn't configured, so files and your request will be saved but not read automatically."}
              </p>
            )}
            {/* Drag-and-drop area — same checks as "Add files". */}
            <button
              type="button"
              data-testid="draft-dropzone"
              disabled={create.isPending || filesBlocked}
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                if (!filesBlocked) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (!create.isPending && !filesBlocked)
                  addFiles(e.dataTransfer.files);
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed px-4 py-6 text-center transition-colors disabled:opacity-50",
                dragOver
                  ? "border-primary bg-primary/5"
                  : "border-border hover:bg-muted/50",
              )}
            >
              <IconUpload className="size-5 text-muted-foreground" />
              <span className="text-sm font-medium">
                Drag files or photos here
              </span>
              <span className="text-xs text-muted-foreground">
                or click to browse
              </span>
            </button>
            {files.length > 0 && (
              <ul className="flex flex-col gap-1" data-testid="draft-files">
                {files.map((f) => (
                  <li
                    key={f.key}
                    className={cn(
                      "flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs",
                      f.status === "failed" &&
                        "border-destructive/40 bg-destructive/5",
                    )}
                  >
                    {f.status === "uploading" ? (
                      <IconLoader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
                    ) : f.status === "failed" ? (
                      <IconAlertTriangle className="size-3.5 shrink-0 text-destructive" />
                    ) : (
                      <IconFile className="size-3.5 shrink-0 text-primary" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {f.file.name}
                      </span>
                      <span className="block text-muted-foreground">
                        {f.status === "uploading"
                          ? "Uploading…"
                          : f.status === "failed"
                            ? f.error
                            : `${fmtSize(f.file.size)} · ready`}
                      </span>
                    </span>
                    {f.status === "failed" &&
                      !lumenFileError(
                        f.file.name,
                        f.file.size,
                        setup?.limits,
                      ) && (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-6"
                          aria-label={`Retry ${f.file.name}`}
                          onClick={() => void upload(f.key, f.file)}
                        >
                          <IconRefresh className="size-3.5" />
                        </Button>
                      )}
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-6"
                      aria-label={`Remove ${f.file.name}`}
                      disabled={create.isPending || f.status === "uploading"}
                      onClick={() => void remove(f)}
                    >
                      <IconTrash className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {failedFiles.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Files that failed won’t be used. Remove them or retry.
              </p>
            )}
          </div>

          {preview.isPending && (
            <div className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
              <IconLoader2 className="size-3.5 animate-spin" />
              <span>Reading the fixture table for review…</span>
            </div>
          )}
          {preview.isError && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              {preview.error instanceof Error
                ? preview.error.message
                : "Couldn't read the table."}
            </p>
          )}
          {create.isPending && (
            <div className="flex items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
              <IconLoader2 className="size-3.5 animate-spin" />
              <span>
                Reading{" "}
                {uploaded.length
                  ? `${uploaded.length} file${uploaded.length === 1 ? "" : "s"} and `
                  : ""}
                your request, then creating the draft… Keep this window open —
                work pauses if the app is closed and resumes when you try again.
              </span>
            </div>
          )}
          {create.isError &&
            !(
              create.error instanceof Error &&
              /another tab/i.test(create.error.message)
            ) && (
              <p
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              >
                {create.error instanceof Error
                  ? create.error.message
                  : "Couldn't create the draft."}
              </p>
            )}
        </div>

        <DialogFooter>
          {review ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setReview(null)}
            >
              Back to request
            </Button>
          ) : (
            <Button variant="outline" disabled={busy} onClick={cancel}>
              Continue chatting
            </Button>
          )}
          {review ? (
            <Button
              disabled={!canConfirm}
              onClick={submit}
              title={
                reviewOpen.length
                  ? `${reviewOpen.length} item${reviewOpen.length === 1 ? "" : "s"} to settle first`
                  : undefined
              }
            >
              {create.isPending && (
                <IconLoader2 className="size-4 animate-spin" />
              )}
              {create.isError ? "Try again" : "Confirm and create draft"}
            </Button>
          ) : (
            <Button disabled={!canCreate} onClick={() => preview.mutate()}>
              {busy && <IconLoader2 className="size-4 animate-spin" />}
              {create.isError ? "Try again" : "Create draft quote"}
            </Button>
          )}
        </DialogFooter>
        {uploading && (
          <p className="text-right text-xs text-muted-foreground">
            <Badge variant="secondary">
              {files.filter((f) => f.status === "uploaded").length} of{" "}
              {files.length} uploaded
            </Badge>
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
