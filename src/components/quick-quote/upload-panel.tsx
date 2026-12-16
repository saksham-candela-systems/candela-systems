/**
 * "Upload photo / scan" inside Quick Quote.
 *
 * Stores the file privately (owner-scoped key), reads it with the same
 * document reader as the New Project form's Scan, and shows what it found for
 * review. Nothing reaches the intake until the user clicks Apply; values the
 * document leaves out stay empty and are listed, and a value that differs
 * from one already on screen is shown as a conflict to resolve.
 */

import {
  IconAlertTriangle,
  IconCamera,
  IconCheck,
  IconFileText,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { type Dispatch, type SetStateAction, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { useCapabilities } from "@/hooks/useCapabilities";
import type { QuickQuoteAttachment, QuickQuoteIntake } from "@/lib/quickQuote";
import {
  UPLOAD_ACCEPT,
  type UploadDecisions,
  type UploadReading,
  applyUpload,
  planUpload,
  readingSummary,
  uploadTypeError,
} from "@/lib/quickQuoteUpload";
import {
  readQuickQuoteAttachment,
  removeQuickQuoteAttachment,
  uploadQuickQuoteAttachment,
} from "@/services/db/quickQuoteAttachmentService";

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve(s.slice(s.indexOf(",") + 1));
    };
    r.onerror = () => reject(new Error(`Couldn't read “${file.name}”.`));
    r.readAsDataURL(file);
  });
}

const errText = (e: unknown, fallback: string) =>
  e instanceof Error && e.message ? e.message : fallback;

export function UploadPanel({
  attachments,
  setAttachments,
  intake,
  onApply,
  onChanged,
  disabled,
  compact,
}: {
  attachments: QuickQuoteAttachment[];
  setAttachments: Dispatch<SetStateAction<QuickQuoteAttachment[]>>;
  /** Null on the request screen: readings are listed, applied after Continue. */
  intake: QuickQuoteIntake | null;
  onApply?: (next: QuickQuoteIntake, attachmentId: string) => void;
  /** Called after an upload or reading finishes, so the draft can be saved. */
  onChanged?: (next: QuickQuoteAttachment[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const caps = useCapabilities();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const storageOff = caps.data ? !caps.data.s3Enabled : false;

  // A mirror of the list, so async steps compute the next list themselves
  // rather than reading a value back out of a state updater (which React
  // does not run synchronously).
  const current = useRef(attachments);
  current.current = attachments;
  const commit = (next: QuickQuoteAttachment[]) => {
    current.current = next;
    setAttachments(next);
    return next;
  };
  const patch = (id: string, p: Partial<QuickQuoteAttachment>) =>
    commit(current.current.map((a) => (a.id === id ? { ...a, ...p } : a)));

  const read = async (a: QuickQuoteAttachment) => {
    patch(a.id, { status: "processing", error: null });
    try {
      const result = await readQuickQuoteAttachment({
        data: { s3Key: a.s3Key, filename: a.filename },
      });
      const next = patch(a.id, {
        status: result.failed ? "failed" : "read",
        error: result.failed ? result.failureReason : null,
        result,
      });
      onChanged?.(next);
      if (!result.failed && intake) setReviewing(a.id);
    } catch (e) {
      const next = patch(a.id, {
        status: "failed",
        error: errText(
          e,
          "This document couldn't be read. Try again, or type the details in by hand.",
        ),
      });
      onChanged?.(next);
    }
  };

  const upload = async (files: FileList | null) => {
    setError(null);
    const list = Array.from(files ?? []);
    if (input.current) input.current.value = "";
    for (const file of list) {
      const problem = uploadTypeError(file.name, file.size);
      if (problem) {
        setError(problem);
        continue;
      }
      setBusy(true);
      try {
        const base64 = await toBase64(file);
        const stored = await uploadQuickQuoteAttachment({
          data: { filename: file.name, mimeType: file.type, base64 },
        });
        commit([...current.current, stored]);
        setBusy(false);
        await read(stored);
      } catch (e) {
        setError(
          `${errText(e, `“${file.name}” couldn't be uploaded.`)} You can keep typing the details in by hand.`,
        );
      } finally {
        setBusy(false);
      }
    }
  };

  const remove = async (a: QuickQuoteAttachment) => {
    if (
      !window.confirm(
        `Remove “${a.filename}” from this Quick Quote? Values already applied stay.`,
      )
    )
      return;
    onChanged?.(commit(current.current.filter((x) => x.id !== a.id)));
    try {
      await removeQuickQuoteAttachment({ data: { s3Key: a.s3Key } });
    } catch {
      // The reference is gone; a leftover object is listed by the storage check.
    }
  };

  return (
    <div
      className="space-y-2 rounded-md border border-dashed p-3"
      data-testid="qq-upload-panel"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={disabled || busy || storageOff}
          onClick={() => input.current?.click()}
        >
          {busy ? (
            <Spinner className="size-4" />
          ) : (
            <IconCamera className="size-4" />
          )}
          Upload photo / scan
        </Button>
        <input
          ref={input}
          type="file"
          accept={UPLOAD_ACCEPT}
          multiple
          className="hidden"
          aria-label="Upload photo or scan"
          onChange={(e) => void upload(e.target.files)}
        />
        <span className="text-xs text-muted-foreground">
          {compact
            ? "PNG, JPG, WEBP or PDF, up to 10 MB."
            : "A photo of a fixture count, a hand-written takeoff or a PDF scan. PNG, JPG, WEBP or PDF, up to 10 MB. Nothing is applied until you review it."}
        </span>
      </div>
      {storageOff && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          Uploads aren't available because file storage isn't set up for this
          app. Ask an admin to enable storage — you can still type everything in
          by hand.
        </p>
      )}
      {error && (
        <p className="flex items-start gap-1.5 text-xs text-destructive">
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {error}
        </p>
      )}
      {attachments.length > 0 && (
        <ul className="space-y-2">
          {attachments.map((a) => (
            <li
              key={a.id}
              className="rounded-md border bg-background p-2 text-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <IconFileText className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {a.filename}
                </span>
                <AttachmentStatus a={a} />
                {(a.status === "failed" ||
                  a.status === "read" ||
                  a.status === "uploaded") && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={disabled}
                    onClick={() => void read(a)}
                  >
                    <IconRefresh className="size-3.5" />
                    {a.status === "read"
                      ? "Read again"
                      : a.status === "failed"
                        ? "Retry"
                        : "Read"}
                  </Button>
                )}
                {intake &&
                  a.status === "read" &&
                  a.result &&
                  !a.result.failed && (
                    <Button
                      type="button"
                      size="sm"
                      variant={reviewing === a.id ? "secondary" : "default"}
                      className="h-7 px-2 text-xs"
                      disabled={disabled}
                      onClick={() =>
                        setReviewing(reviewing === a.id ? null : a.id)
                      }
                    >
                      {reviewing === a.id
                        ? "Hide review"
                        : a.appliedAt
                          ? "Review again"
                          : "Review & apply"}
                    </Button>
                  )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`Remove ${a.filename}`}
                  disabled={disabled || a.status === "processing"}
                  onClick={() => void remove(a)}
                >
                  <IconTrash className="size-3.5" />
                </Button>
              </div>
              {a.status === "failed" && a.error && (
                <p className="mt-1 text-xs text-destructive">{a.error}</p>
              )}
              {a.status === "read" && a.result && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {readingSummary(a.result)}
                  {a.result.documentType ? ` · ${a.result.documentType}` : ""}
                  {!intake &&
                    " — you can review and apply it on the next screen."}
                </p>
              )}
              {intake && reviewing === a.id && a.result && onApply && (
                <UploadReview
                  attachment={a}
                  reading={a.result}
                  intake={intake}
                  onCancel={() => setReviewing(null)}
                  onApply={(next) => {
                    const stamped = patch(a.id, {
                      appliedAt: new Date().toISOString(),
                    });
                    onApply(next, a.id);
                    onChanged?.(stamped);
                    setReviewing(null);
                    toast.success(
                      `Applied “${a.filename}”. Review the values, then save.`,
                    );
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AttachmentStatus({ a }: { a: QuickQuoteAttachment }) {
  if (a.status === "processing")
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <Spinner className="size-3.5" /> Reading…
      </span>
    );
  if (a.status === "failed")
    return (
      <Badge
        variant="outline"
        className="border-destructive/40 text-[10px] text-destructive"
      >
        Couldn't read
      </Badge>
    );
  if (a.status === "read")
    return a.appliedAt ? (
      <Badge
        variant="outline"
        className="border-emerald-500/40 text-[10px] text-emerald-700 dark:text-emerald-400"
      >
        <IconCheck className="size-3" /> Applied
      </Badge>
    ) : (
      <Badge
        variant="outline"
        className="border-sky-500/40 text-[10px] text-sky-700 dark:text-sky-400"
      >
        Ready to review
      </Badge>
    );
  return (
    <Badge variant="outline" className="text-[10px]">
      Uploaded
    </Badge>
  );
}

function UploadReview({
  attachment,
  reading,
  intake,
  onApply,
  onCancel,
}: {
  attachment: QuickQuoteAttachment;
  reading: UploadReading;
  intake: QuickQuoteIntake;
  onApply: (next: QuickQuoteIntake) => void;
  onCancel: () => void;
}) {
  const origin = { attachmentId: attachment.id, filename: attachment.filename };
  const plan = planUpload(intake, reading, origin);
  const [decisions, setDecisions] = useState<UploadDecisions>({
    conflicts: {},
    skip: [],
  });
  const allConflicts = [
    ...plan.fields.conflicts,
    ...plan.lines.flatMap((l) => l.conflicts),
    ...plan.costs.flatMap((c) => c.conflicts),
  ];
  const toggle = (key: string, on: boolean) =>
    setDecisions((d) => ({
      ...d,
      skip: on ? d.skip.filter((k) => k !== key) : [...d.skip, key],
    }));
  const nothing =
    plan.lines.length === 0 &&
    plan.costs.length === 0 &&
    plan.fields.fills.length === 0 &&
    plan.fields.conflicts.length === 0;

  return (
    <div
      className="mt-2 space-y-3 rounded-md border border-sky-500/30 bg-sky-500/5 p-3"
      data-testid="qq-upload-review"
    >
      <p className="text-xs text-muted-foreground">
        From{" "}
        <span className="font-medium text-foreground">
          {attachment.filename}
        </span>
        . Values marked “From upload” after applying. Your typed request and
        edits are kept; differences are listed below for you to choose.
      </p>
      {nothing && (
        <p className="text-sm">
          The document didn't contain fixture lines or costs to apply.
        </p>
      )}
      {plan.fields.fills.length > 0 && (
        <p className="text-sm">
          Fills empty fields: {plan.fields.fills.join(", ")}
        </p>
      )}
      {plan.lines.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">
            Fixture lines
          </p>
          {plan.lines.map((l) => {
            const u = reading.lines.find((x) => x.key === l.key);
            return (
              <div key={l.key} className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={!decisions.skip.includes(l.key)}
                  onCheckedChange={(v) => toggle(l.key, v === true)}
                  aria-label={`Apply ${l.name}`}
                />
                <span className="flex-1">
                  <span className="font-medium">{l.name}</span>
                  {u?.existingFixture && u.product
                    ? ` (replacing ${u.existingFixture})`
                    : ""}{" "}
                  — {u?.quantity ?? "qty unclear"} × material{" "}
                  {u?.materialPerFixture != null
                    ? `$${u.materialPerFixture}/fixture`
                    : "unclear"}
                  , labor{" "}
                  {u?.laborPerFixture != null
                    ? `$${u.laborPerFixture}/fixture`
                    : "unclear"}
                  <span className="text-xs text-muted-foreground">
                    {" "}
                    ·{" "}
                    {l.kind === "add"
                      ? "new line"
                      : "updates the matching line"}
                    {l.fills.length ? ` · fills ${l.fills.join(", ")}` : ""}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {plan.costs.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">
            Additional costs (not fixture lines)
          </p>
          {plan.costs.map((c) => (
            <div key={c.key} className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={!decisions.skip.includes(c.key)}
                onCheckedChange={(v) => toggle(c.key, v === true)}
                aria-label={`Apply ${c.name}`}
              />
              <span className="flex-1">
                <span className="font-medium">{c.name}</span> — {c.total}
                <span className="text-xs text-muted-foreground">
                  {" "}
                  ·{" "}
                  {c.kind === "add"
                    ? "new additional cost"
                    : "updates the matching cost"}
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
      {allConflicts.length > 0 && (
        <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/5 p-2">
          <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
            Differs from what's already here — choose which to keep
          </p>
          {allConflicts.map((c) => (
            <div
              key={c.key}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <span className="min-w-40 flex-1">{c.label}</span>
              <NativeSelect
                aria-label={`Resolve ${c.label}`}
                className="h-7"
                value={decisions.conflicts[c.key] ?? "keep"}
                onChange={(e) =>
                  setDecisions((d) => ({
                    ...d,
                    conflicts: {
                      ...d.conflicts,
                      [c.key]: e.target.value as "keep" | "document",
                    },
                  }))
                }
              >
                <NativeSelectOption value="keep">
                  Keep current: {c.current}
                </NativeSelectOption>
                <NativeSelectOption value="document">
                  Use document: {c.fromDocument}
                </NativeSelectOption>
              </NativeSelect>
            </div>
          ))}
        </div>
      )}
      {reading.unclear.length > 0 && (
        <div className="text-xs">
          <p className="font-medium text-muted-foreground">
            Not stated or unreadable in the document — left empty for you to
            fill in:
          </p>
          <ul className="list-disc pl-5 text-muted-foreground">
            {reading.unclear.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </div>
      )}
      {(reading.questions.length > 0 || reading.notes) && (
        <div className="text-xs text-muted-foreground">
          {reading.notes && <p>Reader's note: {reading.notes}</p>}
          {reading.questions.map((q) => (
            <p key={q}>Question from the document: {q}</p>
          ))}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={nothing}
          onClick={() =>
            onApply(applyUpload(intake, reading, origin, decisions))
          }
        >
          Apply to Quick Quote
        </Button>
      </div>
    </div>
  );
}
