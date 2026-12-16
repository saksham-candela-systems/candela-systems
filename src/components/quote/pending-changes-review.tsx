/**
 * src/components/quote/pending-changes-review.tsx
 *
 * The approval area for Lumen's staged changes, as it appears inside the
 * chat.
 *
 * It used to be a banner above the quote document. On a long quote that put
 * the Accept button a screen and a half above whatever the estimator was
 * looking at, and it competed with the document for width. It now sits
 * directly above the composer in the chat panel — pinned, outside the message
 * history's scroll, so it is in the same place whether the conversation is
 * one message or forty.
 *
 * It lives under `components/quote/` rather than `components/lumen/` on
 * purpose: it talks to `pendingChangesService` and `applyProposalService`,
 * which are about quotes. `LumenChatPanel` takes it as an opaque `review`
 * node, so the shared chat still knows nothing about quotes — the form's
 * chat passes nothing and behaves exactly as it did.
 *
 * ## One op, one decision
 *
 * "Drop the troffer qty to 40, add a dumpster line, rename the subtotal row
 * and set the incentive to $0.90" is one request and four changes. Each is
 * listed and approved on its own; the request, Lumen's summary and the author
 * are shown once above the group they belong to, as shared context.
 */

import {
  IconChevronDown,
  IconChevronUp,
  IconCircleCheck,
  IconLoader2,
  IconSparkles,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  describeDependencyBlock,
  describePendingOp,
  flattenPendingChanges,
  isPresentationOp,
  type PendingChange,
  type PendingChangeBatch,
  type PendingChangeDependency,
  pendingChangeDependencies,
} from "@/lib/pendingOps";
import { cn } from "@/lib/utils";
import {
  applyAllProposals,
  applyPendingChange,
} from "@/services/db/applyProposalService";
import { AUDIT_LOG_KEY } from "@/services/db/auditLogService";
import {
  discardAllPending,
  discardPendingChange,
} from "@/services/db/pendingChangesService";

/**
 * A Discard button, everywhere one appears.
 *
 * Its own tinted surface rather than a ghost button: "Accept all" and
 * "Discard all" sat side by side in the amber header as a filled button and a
 * bare one, which reads as a primary action and a link rather than two
 * choices. Destructive tokens (not raw reds) so it stays legible in both
 * themes, and `focus-visible` is explicit because this is the one control in
 * the panel somebody might reach by keyboard and regret.
 */
const DISCARD_CLASSES = cn(
  "bg-destructive/10 text-destructive border border-destructive/30",
  "hover:bg-destructive/20 hover:text-destructive",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40 focus-visible:ring-offset-1",
  "disabled:opacity-50 disabled:cursor-not-allowed transition-colors",
);

/** The Accept twin, so the two read as a pair of choices rather than one. */
const ACCEPT_CLASSES = cn(
  "bg-amber-100 text-amber-900 border border-amber-300",
  "hover:bg-amber-200 hover:text-amber-900",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 focus-visible:ring-offset-1",
  "disabled:opacity-50 disabled:cursor-not-allowed transition-colors",
);

export function PendingChangesReview({
  batches,
  quoteId,
  userName,
  onAccepted,
  onDiscarded,
  accepting,
}: {
  batches: PendingChangeBatch[];
  quoteId: number;
  /** Kept for the legacy request shape; the server uses the session. */
  userName: string | null;
  onAccepted: () => void;
  onDiscarded: () => void;
  accepting: boolean;
}) {
  const qc = useQueryClient();
  const changes = useMemo(() => flattenPendingChanges(batches), [batches]);
  const byId = useMemo(() => new Map(changes.map((c) => [c.id, c])), [changes]);
  const dependencies = useMemo(
    () => pendingChangeDependencies(changes),
    [changes],
  );

  const [expanded, setExpanded] = useState(false);
  /**
   * Which changes have already been on screen.
   *
   * The area opens itself when something NEW is staged and then stays
   * wherever the estimator left it — a re-render caused by typing, by a
   * totals refresh or by the query refetching must not reopen a panel they
   * deliberately closed. Comparing ids rather than counts is what makes
   * "accepted one of four, then staged a fifth" still count as new.
   */
  const seenIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    const ids = changes.map((c) => c.id);
    if (seenIds.current === null) {
      // First render with changes already pending (a refresh, or reopening
      // the chat): show the count, don't force the detail open.
      seenIds.current = new Set(ids);
      return;
    }
    const fresh = ids.filter((id) => !seenIds.current?.has(id));
    seenIds.current = new Set(ids);
    if (fresh.length > 0) setExpanded(true);
  }, [changes]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["quote-page"] });
    qc.invalidateQueries({ queryKey: ["pending-changes", quoteId] });
    qc.invalidateQueries({ queryKey: AUDIT_LOG_KEY });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
  };

  /** The real reason, so a permission refusal doesn't read as a glitch. */
  const failed = (what: string) => (err: Error) =>
    toast.error(what, { description: err.message, duration: 8000 });

  const acceptAllMut = useMutation({
    mutationFn: () => applyAllProposals({ data: { quoteId, userName } }),
    onSuccess: (result) => {
      invalidate();
      toast.success(
        result?.applied === 1
          ? "Change applied to the quote."
          : "Changes applied to the quote.",
      );
      onAccepted();
    },
    onError: failed("Couldn't apply these changes"),
  });

  const acceptOneMut = useMutation({
    mutationFn: (changeId: string) =>
      applyPendingChange({ data: { quoteId, changeId } }),
    onSuccess: (result) => {
      invalidate();
      // `applied: 0` is a second click on a change that has already gone.
      // Saying so is better than a success message for work nobody did.
      toast.success(
        result?.applied
          ? "Change applied to the quote."
          : "That change was already resolved.",
      );
      onAccepted();
    },
    onError: failed("Couldn't apply this change"),
  });

  const discardAllMut = useMutation({
    mutationFn: () => discardAllPending({ data: quoteId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pending-changes", quoteId] });
      toast.success("All pending changes discarded.");
      onDiscarded();
    },
    onError: failed("Couldn't discard these changes"),
  });

  const discardOneMut = useMutation({
    mutationFn: (changeId: string) =>
      discardPendingChange({ data: { quoteId, changeId } }),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["pending-changes", quoteId] });
      toast.success(
        result?.discarded
          ? "Change discarded."
          : "That change was already resolved.",
      );
      onDiscarded();
    },
    onError: failed("Couldn't discard this change"),
  });

  /**
   * Any write in flight disables every other one. Two approvals racing on the
   * same quote would each recompute the totals from a sheet the other was
   * halfway through writing.
   */
  const busy =
    acceptAllMut.isPending ||
    acceptOneMut.isPending ||
    discardAllMut.isPending ||
    discardOneMut.isPending ||
    accepting;

  const runningId = acceptOneMut.isPending
    ? (acceptOneMut.variables ?? null)
    : discardOneMut.isPending
      ? (discardOneMut.variables ?? null)
      : null;

  if (changes.length === 0) return null;

  const priceOps = changes.filter((c) => !isPresentationOp(c.op)).length;
  const proposalOps = changes.length - priceOps;
  const where = [
    priceOps > 0 ? "highlighted on the quote" : null,
    proposalOps > 0 ? `${proposalOps} to the one-page proposal` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // Grouped only for the shared context line; the items are still individual.
  const groups: { batchId: number; changes: PendingChange[] }[] = [];
  for (const change of changes) {
    const last = groups[groups.length - 1];
    if (last && last.batchId === change.batchId) last.changes.push(change);
    else groups.push({ batchId: change.batchId, changes: [change] });
  }

  return (
    <div className="shrink-0 border-t border-amber-300 bg-amber-50 print:hidden">
      {/* Header — always visible, so the count and the two bulk actions are
          reachable without expanding anything. Wraps rather than truncates:
          the panel is 360px at `lg`. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2">
        <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-amber-500 text-white">
          <IconSparkles className="size-3" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-amber-900 leading-tight">
            {changes.length} change{changes.length !== 1 ? "s" : ""} pending
          </p>
          {where && (
            <p className="text-[10px] text-amber-700 leading-tight break-words">
              {where}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="sm"
            className="h-7 px-2.5 gap-1 text-[11px] bg-amber-600 hover:bg-amber-700 text-white"
            onClick={() => acceptAllMut.mutate()}
            disabled={busy}
          >
            {acceptAllMut.isPending ? (
              <IconLoader2 className="size-3 animate-spin" />
            ) : (
              <IconCircleCheck className="size-3" />
            )}
            Accept all
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={cn("h-7 px-2.5 gap-1 text-[11px]", DISCARD_CLASSES)}
            onClick={() => discardAllMut.mutate()}
            disabled={busy}
          >
            {discardAllMut.isPending && (
              <IconLoader2 className="size-3 animate-spin" />
            )}
            Discard all
          </Button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={
              expanded ? "Hide change details" : "Show change details"
            }
            className="size-7 flex items-center justify-center rounded text-amber-700 hover:bg-amber-100 transition-colors"
          >
            {expanded ? (
              <IconChevronUp className="size-4" />
            ) : (
              <IconChevronDown className="size-4" />
            )}
          </button>
        </div>
      </div>

      {/*
        The detail scrolls inside itself, capped at 40% of the viewport. A
        request that produced fifteen changes would otherwise push the
        composer — and the Accept all button above — off the bottom of a
        360px panel, which is exactly the problem moving this here was meant
        to solve.
      */}
      {expanded && (
        <div className="max-h-[40vh] overflow-y-auto border-t border-amber-200 divide-y divide-amber-200">
          {groups.map((group) => {
            const first = group.changes[0];
            return (
              <div key={group.batchId} className="px-3 py-2">
                <p className="text-[11px] font-medium text-amber-900 break-words">
                  "{first.instruction}"
                </p>
                {first.summary && (
                  <p className="text-[10px] text-amber-700 mt-0.5 break-words">
                    {first.summary}
                  </p>
                )}
                {first.createdBy && (
                  <p className="text-[10px] text-amber-600 mt-0.5">
                    by {first.createdBy}
                  </p>
                )}

                <ul className="mt-1.5 flex flex-col gap-1.5">
                  {group.changes.map((change) => (
                    <PendingChangeRow
                      key={change.id}
                      change={change}
                      dependencies={dependencies}
                      byId={byId}
                      busy={busy}
                      runningId={runningId}
                      onAccept={() => acceptOneMut.mutate(change.id)}
                      onDiscard={() => discardOneMut.mutate(change.id)}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * One reviewable change: what it does, and the two buttons that decide it.
 *
 * An action that cannot be taken alone is DISABLED and says why, rather than
 * being hidden or silently dragging its prerequisite along — the server
 * refuses the same case with the same sentence.
 */
function PendingChangeRow({
  change,
  dependencies,
  byId,
  busy,
  runningId,
  onAccept,
  onDiscard,
}: {
  change: PendingChange;
  dependencies: Map<string, PendingChangeDependency>;
  byId: Map<string, PendingChange>;
  busy: boolean;
  runningId: string | null;
  onAccept: () => void;
  onDiscard: () => void;
}) {
  const acceptBlock = describeDependencyBlock(
    "accept",
    change,
    dependencies,
    byId,
  );
  const discardBlock = describeDependencyBlock(
    "discard",
    change,
    dependencies,
    byId,
  );
  const running = runningId === change.id;

  return (
    <li className="flex items-start gap-2 rounded-md border border-amber-200 bg-white/70 px-2 py-1.5">
      <p className="flex-1 min-w-0 text-[11px] leading-snug text-amber-900 break-words">
        {describePendingOp(change.op)}
      </p>
      <div className="flex shrink-0 items-center gap-1">
        <ChangeAction
          label="Accept"
          blocked={acceptBlock}
          disabled={busy}
          running={running}
          onClick={onAccept}
          className={ACCEPT_CLASSES}
        />
        <ChangeAction
          label="Discard"
          blocked={discardBlock}
          disabled={busy}
          running={running}
          onClick={onDiscard}
          className={DISCARD_CLASSES}
        />
      </div>
    </li>
  );
}

function ChangeAction({
  label,
  blocked,
  disabled,
  running,
  onClick,
  className,
}: {
  label: string;
  blocked: string | null;
  disabled: boolean;
  running: boolean;
  onClick: () => void;
  className: string;
}) {
  const button = (
    <button
      type="button"
      disabled={disabled || !!blocked}
      onClick={onClick}
      aria-label={blocked ? `${label} — unavailable` : label}
      className={cn(
        "rounded px-1.5 py-0.5 text-[10px] font-medium leading-4",
        className,
      )}
    >
      {running ? <IconLoader2 className="size-3 animate-spin" /> : label}
    </button>
  );
  if (!blocked) return button;
  return (
    <UITooltip>
      {/* A disabled button swallows pointer events, so the explanation hangs
          off a wrapper rather than the control itself. */}
      <TooltipTrigger
        render={<span className="inline-flex cursor-not-allowed" />}
      >
        {button}
      </TooltipTrigger>
      <TooltipContent className="max-w-60 text-xs">{blocked}</TooltipContent>
    </UITooltip>
  );
}
