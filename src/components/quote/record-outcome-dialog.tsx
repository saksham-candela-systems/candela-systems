/**
 * src/components/quote/record-outcome-dialog.tsx
 *
 * "What did the customer say?" — the one control that closes the loop.
 *
 * ## Why it lives next to Send
 *
 * Because that is the page somebody is already on when they hear the news,
 * and three columns do not create a habit — one click from where you
 * already are might. The Manager View deliberately does NOT offer this:
 * that page reads, and recording an outcome is a judgement about one
 * customer's one job made by the person who spoke to them.
 *
 * ## Why Lost gets a list and Won does not
 *
 * "Why do we lose" is the question the field exists to answer, and free
 * text alone cannot be counted. So Lost offers the five reasons we are
 * reasonably confident about — and still takes free text, because a fixed
 * list written by us is a guess at somebody else's vocabulary and the
 * wrong list is worse than none: people pick the nearest option and the
 * real reason goes unrecorded. Anything typed instead lands in "Other"
 * with its words kept, which is how the list gets better.
 *
 * Won takes an optional note and nothing more. Nobody needs a taxonomy of
 * winning.
 *
 * ## Re-openable
 *
 * A quote marked lost that comes back six weeks later has to be
 * changeable, so the dialog opens on whatever is already recorded and
 * offers "Clear". The server keeps the original `decidedAt` when only the
 * reason changes — correcting a typo is not a new decision.
 */

import { useEffect, useRef, useState } from "react";
import {
  IconCheck,
  IconCircleCheck,
  IconCircleX,
  IconClockQuestion,
  IconLoader2,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  composeLossReason,
  LOSS_REASON_SEPARATOR,
  LOSS_REASONS,
  normaliseLossReason,
  OUTCOME_LABEL,
  type QuoteOutcome,
} from "@/lib/managerReport";
import { cn } from "@/lib/utils";

const CHOICES: {
  id: QuoteOutcome;
  icon: typeof IconCircleCheck;
  hint: string;
  tone: string;
}[] = [
  {
    id: "won",
    icon: IconCircleCheck,
    hint: "The customer accepted this price.",
    tone: "data-[on=true]:border-status-good-border data-[on=true]:bg-status-good-bg data-[on=true]:text-status-good",
  },
  {
    id: "lost",
    icon: IconCircleX,
    hint: "They told us no.",
    tone: "data-[on=true]:border-status-critical-border data-[on=true]:bg-status-critical-bg data-[on=true]:text-status-critical",
  },
  {
    id: "no_decision",
    icon: IconClockQuestion,
    hint: "They went quiet. This is a real answer, not a gap.",
    tone: "data-[on=true]:border-status-warning-border data-[on=true]:bg-status-warning-bg data-[on=true]:text-status-warning",
  },
];

export type RecordOutcomeDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quoteNumber: string;
  current: {
    outcome: QuoteOutcome | null;
    reason: string | null;
  };
  saving: boolean;
  onSave: (next: {
    outcome: QuoteOutcome | null;
    reason: string | null;
  }) => void;
};

/** Split a stored reason back into the button that was pressed and the note. */
function splitReason(reason: string | null): {
  reasonId: string | null;
  note: string;
} {
  if (!reason) return { reasonId: null, note: "" };
  const id = normaliseLossReason(reason);
  if (id === "other") return { reasonId: null, note: reason };
  const [, ...rest] = reason.split(LOSS_REASON_SEPARATOR);
  return { reasonId: id, note: rest.join(LOSS_REASON_SEPARATOR) };
}

export function RecordOutcomeDialog({
  open,
  onOpenChange,
  quoteNumber,
  current,
  saving,
  onSave,
}: RecordOutcomeDialogProps) {
  const [outcome, setOutcome] = useState<QuoteOutcome | null>(current.outcome);
  const [reasonId, setReasonId] = useState<string | null>(null);
  const [note, setNote] = useState("");

  /**
   * What is saved on the quote right now, read through a ref.
   *
   * The seeding effect below must run when the dialog OPENS and at no other
   * time, so it must not depend on `current` — but it does need the latest
   * value at that moment. A ref gives both, and without a lint suppression:
   * the alternative is listing `current` as a dependency and re-running the
   * effect whenever a background refetch returns the same quote, which
   * would wipe whatever the user had typed mid-sentence. (The same trap the
   * intake form's document seeding hit.)
   */
  const saved = useRef(current);
  saved.current = current;

  useEffect(() => {
    if (!open) return;
    const split = splitReason(saved.current.reason);
    setOutcome(saved.current.outcome);
    setReasonId(split.reasonId);
    setNote(split.note);
  }, [open]);

  const isLost = outcome === "lost";
  const composed = isLost
    ? composeLossReason(reasonId, note)
    : note.trim() || null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>What happened to {quoteNumber}?</DialogTitle>
          <DialogDescription>
            This records the customer's decision. It does not change the price,
            the line items or the costing sheet.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {CHOICES.map((choice) => {
              const Icon = choice.icon;
              const on = outcome === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  data-on={on}
                  aria-pressed={on}
                  onClick={() => setOutcome(on ? null : choice.id)}
                  className={cn(
                    "flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors",
                    "border-border hover:border-primary/40",
                    choice.tone,
                  )}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <Icon className="size-4 shrink-0" />
                    {OUTCOME_LABEL[choice.id]}
                    {/* A tick as well as the fill, so the chosen one is not
                        identified by colour alone. */}
                    {on && <IconCheck className="size-3.5" />}
                  </span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {choice.hint}
                  </span>
                </button>
              );
            })}
          </div>

          {isLost && (
            <div className="space-y-2">
              <Label className="text-xs font-semibold">
                Why did we lose it?
              </Label>
              <div className="flex flex-wrap gap-1.5">
                {LOSS_REASONS.map((reason) => {
                  const on = reasonId === reason.id;
                  return (
                    <button
                      key={reason.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setReasonId(on ? null : reason.id)}
                      className={cn(
                        "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                        on
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
                      )}
                    >
                      {reason.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Pick the closest one, and say more below if it matters. If none
                of them fits, just type it — those get read, and the list gets
                better.
              </p>
            </div>
          )}

          {outcome !== null && (
            <div className="space-y-1.5">
              <Label htmlFor="outcome-note" className="text-xs font-semibold">
                {isLost ? "Anything more?" : "Note"}{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </Label>
              <Textarea
                id="outcome-note"
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  isLost
                    ? "e.g. 20% over the competitor on materials"
                    : "e.g. starting the first week of November"
                }
                className="text-xs"
              />
            </div>
          )}

          {outcome === null && current.outcome !== null && (
            <p className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-[11px] text-foreground">
              Saving now clears the recorded outcome and puts this quote back to
              undecided. It will reappear in "awaiting a decision" on the
              Manager View.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            className="gap-1.5"
            disabled={saving}
            onClick={() => onSave({ outcome, reason: composed })}
          >
            {saving && <IconLoader2 className="size-4 animate-spin" />}
            {saving
              ? "Saving…"
              : outcome === null
                ? "Clear outcome"
                : `Record as ${OUTCOME_LABEL[outcome]}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
