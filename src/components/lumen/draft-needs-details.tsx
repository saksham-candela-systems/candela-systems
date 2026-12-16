/**
 * src/components/lumen/draft-needs-details.tsx
 *
 * The draft page's "Needs details" card: the saved, structured issues of a
 * Lumen-created draft — visible whether or not Lumen is open, and after its
 * chat is cleared. Shows what blocks a complete price, what blocks sending,
 * the original request and the source documents. Each answerable item can
 * be completed right here; the same validated write path as Lumen is used.
 */

import {
  IconAlertTriangle,
  IconBolt,
  IconChevronDown,
  IconCircleCheck,
  IconExternalLink,
  IconFile,
  IconInfoCircle,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createContext, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DraftIssue } from "@/lib/draftIntake";
import { cn } from "@/lib/utils";
import {
  type DraftStateView,
  getDraftState,
  getLumenDraftAttachmentUrl,
} from "@/services/db/lumenDraftService";

/** A draft's completeness target: a New Project form draft, or a quote. */
export type DraftTargetRef =
  | { kind: "form_draft"; draftId: number }
  | { kind: "quote"; projectId: number };

/** Query key; a bare number is a project id (the quote page). */
export const draftStateKey = (target: DraftTargetRef | number) =>
  typeof target === "number"
    ? (["draft-state", "quote", target] as const)
    : target.kind === "quote"
      ? (["draft-state", "quote", target.projectId] as const)
      : (["draft-state", "form_draft", target.draftId] as const);

/**
 * How the card completes an item on its surface. The quote writes through
 * the project's sheet path; the form applies operations to its own live
 * state and saves the draft. The card itself knows neither.
 */
export type NeedsDetailsController = {
  answer: (issue: DraftIssue, value: string | number) => Promise<void>;
  canEdit: boolean;
};

/** `${sheetRowId}:${lineItemField}` for cells whose stored number is not a value. */
export const UnknownCellsContext = createContext<Set<string>>(new Set());

const CELL_FIELD: Record<string, string> = {
  qty: "qty",
  materialCost: "materialCostPer",
  laborPerFixture: "laborCostPer",
  laborMinutes: "laborCostPer",
};

export function lineItemUnknownCells(
  state: DraftStateView | undefined,
): Set<string> {
  const out = new Set<string>();
  for (const k of state?.unknownCells ?? []) {
    const i = k.lastIndexOf(":");
    const field = CELL_FIELD[k.slice(i + 1)];
    if (field) out.add(`${k.slice(0, i)}:${field}`);
  }
  return out;
}

export function useDraftState(
  target: DraftTargetRef | number | null,
  enabled: boolean,
) {
  const t: DraftTargetRef | null =
    target == null
      ? null
      : typeof target === "number"
        ? { kind: "quote", projectId: target }
        : target;
  return useQuery({
    queryKey: t ? draftStateKey(t) : ["draft-state", "none"],
    queryFn: () => getDraftState({ data: t as DraftTargetRef }),
    enabled:
      enabled &&
      t != null &&
      Number.isFinite(t.kind === "quote" ? t.projectId : t.draftId),
    staleTime: 10_000,
  });
}

export function NotProvided() {
  return (
    <span
      className="text-xs italic text-muted-foreground"
      title="Not provided yet — not a confirmed zero"
    >
      Not provided
    </span>
  );
}

function IssueRow({
  issue,
  controller,
}: {
  issue: DraftIssue;
  controller: NeedsDetailsController;
}) {
  const canEdit = controller.canEdit;
  const [value, setValue] = useState("");
  const answer = useMutation({
    mutationFn: (v: string | number) => controller.answer(issue, v),
    onSuccess: () => setValue(""),
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Couldn't save that."),
  });
  const blocking = issue.severity === "blocking";
  const inputable = ["text", "money", "integer", "percent", "minutes"].includes(
    issue.answer,
  );
  return (
    <li className="flex flex-col gap-1.5 rounded-md border bg-background px-3 py-2">
      <div className="flex items-start gap-2">
        {blocking ? (
          <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        ) : (
          <IconInfoCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        )}
        <p className="min-w-0 flex-1 text-sm leading-snug">{issue.message}</p>
        {issue.kind === "conflict" && <Badge variant="outline">Conflict</Badge>}
      </div>
      {canEdit && issue.answer === "choice" && issue.choices?.length ? (
        <div className="flex flex-wrap gap-1.5 pl-5">
          {issue.choices.map((c) => (
            <Button
              key={String(c.value)}
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              disabled={answer.isPending}
              onClick={() => answer.mutate(c.value)}
            >
              {c.label}
            </Button>
          ))}
        </div>
      ) : null}
      {canEdit && inputable && (
        <form
          className="flex gap-1.5 pl-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) answer.mutate(value.trim());
          }}
        >
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={
              issue.answer === "money"
                ? "$ per fixture"
                : issue.answer === "percent"
                  ? "%"
                  : issue.answer === "minutes"
                    ? "minutes per fixture"
                    : issue.answer === "integer"
                      ? "quantity"
                      : "Type it here"
            }
            aria-label={issue.label}
            className="h-7 max-w-60 text-xs"
          />
          <Button
            type="submit"
            size="sm"
            className="h-7 text-xs"
            disabled={!value.trim() || answer.isPending}
          >
            Save
          </Button>
        </form>
      )}
    </li>
  );
}

export function DraftNeedsDetails({
  controller,
  state,
  onAskLumen,
  showIssues = true,
}: {
  controller: NeedsDetailsController;
  state: DraftStateView;
  onAskLumen: () => void;
  /** False on the quote page: open items show only in Lumen's insights there. */
  showIssues?: boolean;
}) {
  const [showAdvisory, setShowAdvisory] = useState(false);
  const [showRequest, setShowRequest] = useState(false);
  const { readiness } = state;
  const open = async (id: string) => {
    try {
      const r = await getLumenDraftAttachmentUrl({ data: { id } });
      window.open(r.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open the file.");
    }
  };

  const sources = (
    <div className="flex flex-col gap-2">
      {state.originalRequest && (
        <div>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setShowRequest((v) => !v)}
          >
            <IconChevronDown
              className={cn(
                "size-3.5 transition-transform",
                showRequest && "rotate-180",
              )}
            />
            Original request
          </button>
          {showRequest && (
            <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted/50 px-3 py-2 text-xs">
              {state.originalRequest}
            </p>
          )}
        </div>
      )}
      {state.attachments.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-muted-foreground">
            Source documents
          </p>
          <ul className="flex flex-wrap gap-1.5">
            {state.attachments.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => void open(a.id)}
                  title={
                    a.error ??
                    (a.unclear.length
                      ? `Unclear: ${a.unclear.join("; ")}`
                      : undefined)
                  }
                  className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-muted transition-colors"
                >
                  <IconFile className="size-3.5 text-primary" />
                  <span className="max-w-48 truncate">{a.filename}</span>
                  <Badge
                    variant={
                      a.status === "failed"
                        ? "destructive"
                        : a.status === "partial"
                          ? "outline"
                          : "secondary"
                    }
                  >
                    {a.status === "read"
                      ? "read"
                      : a.status === "partial"
                        ? "partly read"
                        : a.status === "failed"
                          ? "not read"
                          : a.status}
                  </Badge>
                  <IconExternalLink className="size-3 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  if (!showIssues) {
    if (!state.originalRequest && state.attachments.length === 0) return null;
    return (
      <section
        aria-label="Draft sources"
        className="mb-4 rounded-xl border bg-card p-4 print:hidden"
        data-testid="needs-details"
      >
        {sources}
      </section>
    );
  }

  return (
    <section
      aria-label="Needs details"
      className={cn(
        "mb-4 rounded-xl border p-4 print:hidden",
        readiness.ready ? "bg-card" : "border-destructive/30 bg-destructive/5",
      )}
      data-testid="needs-details"
    >
      <div className="flex flex-wrap items-center gap-2">
        {readiness.ready ? (
          <IconCircleCheck className="size-4 text-primary" />
        ) : (
          <IconAlertTriangle className="size-4 text-destructive" />
        )}
        <h2 className="text-sm font-semibold">
          {readiness.ready ? "Draft details complete" : "Needs details"}
        </h2>
        {!readiness.ready && (
          <Badge variant="destructive">
            {readiness.blocking.length} to resolve before sending
          </Badge>
        )}
        {!readiness.priceComplete && (
          <Badge variant="outline">Provisional pricing</Badge>
        )}
        <Button
          size="sm"
          variant="outline"
          className="ml-auto h-7 gap-1 text-xs"
          onClick={onAskLumen}
        >
          <IconBolt className="size-3.5" />
          Complete with Lumen
        </Button>
      </div>

      {!readiness.priceComplete && (
        <p className="mt-2 text-xs text-muted-foreground">
          Totals on this draft are provisional, not a complete price. Missing:{" "}
          {readiness.priceBlockers
            .slice(0, 4)
            .map((i) => i.label)
            .join("; ")}
          {readiness.priceBlockers.length > 4
            ? `; and ${readiness.priceBlockers.length - 4} more`
            : ""}
          .
        </p>
      )}

      {readiness.blocking.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {readiness.blocking.map((i) => (
            <IssueRow key={i.id} issue={i} controller={controller} />
          ))}
        </ul>
      )}

      {readiness.advisory.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setShowAdvisory((v) => !v)}
          >
            <IconChevronDown
              className={cn(
                "size-3.5 transition-transform",
                showAdvisory && "rotate-180",
              )}
            />
            {readiness.advisory.length} note
            {readiness.advisory.length === 1 ? "" : "s"} (won’t block sending)
          </button>
          {showAdvisory && (
            <ul className="mt-1.5 flex flex-col gap-1.5">
              {readiness.advisory.map((i) => (
                <IssueRow key={i.id} issue={i} controller={controller} />
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="mt-3 border-t pt-3">{sources}</div>
    </section>
  );
}

/** Printed on an incomplete draft so a preview/PDF can't pass for final. */
export function ProvisionalStamp() {
  return (
    <div className="rounded-md border border-destructive/40 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-destructive">
      Draft — provisional. Some details and prices are not yet provided; totals
      are incomplete.
    </div>
  );
}
