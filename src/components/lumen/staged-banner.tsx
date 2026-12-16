/**
 * src/components/lumen/staged-banner.tsx
 *
 * "Lumen wants to change these. Accept or discard — each one, or all of
 * them."
 *
 * The form's counterpart to the quote's pending-changes review, and
 * deliberately not a copy of it: the quote stages into
 * `quote_pending_changes` and this stages into component state, because the
 * project may never have been saved. What they share is the shape of the
 * decision — nothing is applied until somebody says so, and ONE request is
 * not one indivisible decision.
 *
 * That last part is why this is a list rather than a banner. "Set sales tax
 * to 18%, halve every quantity and drop the labour rate" is one sentence and
 * seven changes; an estimator who wants the tax and the labour rate but not
 * the quantities had to take all seven or none, and the grid underneath
 * showed the proposed quantities with no sign of what they had been — which
 * reads as a change that has already happened rather than one being offered.
 *
 * It describes CONSEQUENCES, not operations. "Qty on '2x2 Fluorescent Panel'
 * 20 → 10" is what the estimator is agreeing to; the op that produces it is
 * an implementation detail they never asked about. Everything here comes out
 * of `sheetDiff`, which gets it by running the ops — so this list, the grid
 * and the result of pressing Accept cannot disagree.
 */

import {
  IconArrowRight,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  dependenciesByTarget,
  describeBlockedAction,
} from "@/lib/changeDependencies";
import {
  describeSheetOps,
  type SheetDiff,
  sheetOpTargetKey,
} from "@/lib/sheetDiff";
import type { SheetOp } from "@/lib/sheetModel";
import { cn } from "@/lib/utils";
import type { DraftPayload } from "@/services/db/draftService";

/** "2 rows", "1 row" — the banner counts things out loud rather than "2 item(s)". */
function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Discard surface, matching the quote's.
 *
 * Its own tint rather than a bare ghost button: a filled Accept beside a
 * borderless Discard reads as an action and a link, not as two choices.
 * Destructive tokens, not raw reds, so it stays legible in both themes.
 */
const DISCARD_CLASSES = cn(
  "border border-destructive/30 bg-destructive/10 text-destructive",
  "hover:bg-destructive/20 hover:text-destructive",
  "focus-visible:ring-2 focus-visible:ring-destructive/40 focus-visible:ring-offset-1",
  "disabled:opacity-50 disabled:cursor-not-allowed transition-colors",
);

const ACCEPT_CLASSES = cn(
  "border border-primary/30 bg-primary/10 text-primary",
  "hover:bg-primary/20 hover:text-primary",
  "focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-1",
  "disabled:opacity-50 disabled:cursor-not-allowed transition-colors",
);

export function StagedBanner({
  summary,
  diff,
  sheet,
  ops,
  opIds,
  onAccept,
  onDiscard,
  onAcceptOne,
  onDiscardOne,
  disabled,
  compact = false,
}: {
  /** Lumen's own words for what it is proposing. */
  summary: string;
  diff: SheetDiff;
  /** The sheet as it stands, so each op can be described against it. */
  sheet: DraftPayload;
  /** The staged operations, in the order they were proposed. */
  ops: SheetOp[];
  /** One stable name per op, same order, same length. */
  opIds: string[];
  onAccept: () => void;
  onDiscard: () => void;
  /** Apply just this change, leaving the rest staged. */
  onAcceptOne: (id: string) => void;
  /** Drop just this change, leaving the rest staged. */
  onDiscardOne: (id: string) => void;
  /** True while the form is mid-save; accepting then would race it. */
  disabled?: boolean;
  /**
   * Rendered inside the chat panel rather than across the page.
   *
   * The panel is 360px at `lg`, so the padding tightens, the text wraps
   * instead of running on, and the change list gets a bounded scroll of its
   * own — otherwise a seven-change proposal would push the Accept all button
   * and the composer off the bottom, which is the whole reason this moved
   * into the chat.
   */
  compact?: boolean;
}) {
  const changes = useMemo(
    () => describeSheetOps(sheet, ops, opIds),
    [sheet, ops, opIds],
  );
  const links = useMemo(
    () => dependenciesByTarget(ops.map(sheetOpTargetKey)),
    [ops],
  );

  const [expanded, setExpanded] = useState(true);
  /**
   * Opens itself when something NEW is proposed, then stays wherever it was
   * left. Comparing ids rather than counts is what makes "accepted one of
   * seven, then asked for another" still count as new.
   */
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const signature = opIds.join("|");
    if (seen.current !== null && seen.current !== signature) {
      const previous = new Set(seen.current.split("|"));
      if (opIds.some((id) => !previous.has(id))) setExpanded(true);
    }
    seen.current = signature;
  }, [opIds]);

  const counts: string[] = [];
  if (diff.added.size > 0)
    counts.push(`${plural(diff.added.size, "row")} added`);
  if (diff.changed.size > 0)
    counts.push(`${plural(diff.changed.size, "row")} changed`);
  if (diff.removed.size > 0)
    counts.push(`${plural(diff.removed.size, "row")} removed`);
  if (diff.sheetFields.length > 0)
    counts.push(
      `${plural(diff.sheetFields.length, "project setting")} changed`,
    );

  return (
    <div
      className={cn(
        "border-primary/30 bg-primary/5 print:hidden",
        compact ? "shrink-0 border-t p-3" : "rounded-lg border p-4",
      )}
    >
      <div className={cn("flex items-start", compact ? "gap-2" : "gap-3")}>
        <div
          className={cn(
            "mt-0.5 flex shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary",
            compact ? "size-6" : "size-7",
          )}
        >
          <IconSparkles className={compact ? "size-3" : "size-4"} />
        </div>
        <div
          className={cn("min-w-0 flex-1", compact ? "space-y-2" : "space-y-3")}
        >
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p
                className={cn("font-semibold", compact ? "text-xs" : "text-sm")}
              >
                {plural(changes.length, "change")} proposed — nothing is applied
                yet
              </p>
              <p
                className={cn(
                  "mt-0.5 whitespace-pre-wrap break-words text-muted-foreground",
                  compact ? "text-[11px] leading-snug" : "text-sm",
                )}
              >
                {summary}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              aria-label={
                expanded ? "Hide the change list" : "Show the change list"
              }
              className="size-6 shrink-0 flex items-center justify-center rounded text-muted-foreground transition-colors hover:bg-primary/10"
            >
              {expanded ? (
                <IconChevronUp className="size-4" />
              ) : (
                <IconChevronDown className="size-4" />
              )}
            </button>
          </div>

          {counts.length > 0 && (
            <p
              className={cn(
                "font-medium text-primary break-words",
                compact ? "text-[10px]" : "text-xs",
              )}
            >
              {counts.join(" · ")} — previewed in the sheet
              {compact ? "" : " below"}, shown as was → becomes.
            </p>
          )}

          {diff.empty && (
            <p
              className={cn(
                "text-muted-foreground",
                compact ? "text-[10px]" : "text-xs",
              )}
            >
              Nothing on the sheet actually changes — accepting this will leave
              it exactly as it is.
            </p>
          )}

          {/*
            Every change, each decided on its own. Bounded and scrolling, so a
            long proposal can never push the two buttons below out of reach.
          */}
          {expanded && changes.length > 0 && (
            <ul
              className={cn(
                "space-y-1",
                compact
                  ? "max-h-56 overflow-y-auto pr-1"
                  : "max-h-80 overflow-y-auto",
              )}
            >
              {changes.map((change, i) => {
                const acceptBlock = describeBlockedAction(
                  "accept",
                  links[i].requires.map((j) => changes[j].label),
                );
                const discardBlock = describeBlockedAction(
                  "discard",
                  links[i].requiredBy.map((j) => changes[j].label),
                );
                return (
                  <li
                    key={change.id}
                    className={cn(
                      "flex items-start gap-2 rounded-md border border-primary/20 bg-background/70 px-2 py-1.5",
                      compact ? "text-[10px]" : "text-xs",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium break-words">{change.label}</p>
                      {change.before != null && change.after != null && (
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground line-through">
                            {change.before}
                          </span>
                          <IconArrowRight className="size-3 text-muted-foreground" />
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono font-medium text-emerald-900">
                            {change.after}
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <RowAction
                        label="Accept"
                        blocked={acceptBlock}
                        disabled={disabled}
                        onClick={() => onAcceptOne(change.id)}
                        className={ACCEPT_CLASSES}
                      />
                      <RowAction
                        label="Discard"
                        blocked={discardBlock}
                        disabled={disabled}
                        onClick={() => onDiscardOne(change.id)}
                        className={DISCARD_CLASSES}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex items-center gap-2 pt-0.5">
            <Button
              size="sm"
              onClick={onAccept}
              disabled={disabled}
              className={cn("gap-1.5", compact && "h-7 px-2.5 text-[11px]")}
            >
              <IconCheck className="size-3.5" />
              Accept all
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onDiscard}
              disabled={disabled}
              className={cn(
                "gap-1.5",
                DISCARD_CLASSES,
                compact && "h-7 px-2.5 text-[11px]",
              )}
            >
              <IconX className="size-3.5" />
              Discard all
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * One change's Accept or Discard.
 *
 * A blocked action is DISABLED and says why, rather than being hidden or
 * quietly dragging its prerequisite along with it.
 */
function RowAction({
  label,
  blocked,
  disabled,
  onClick,
  className,
}: {
  label: string;
  blocked: string | null;
  disabled?: boolean;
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
      {label}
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
