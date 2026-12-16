/**
 * src/components/manager/quality-section.tsx
 *
 * Quality and risk — the section that finds money.
 *
 * Every row here is a per-project check that already existed and was only
 * ever visible one quote at a time: the missing-wattage count from
 * `computeQuote`, the markup-vs-target comparison, `findDuplicateMaterial`,
 * and the credit-word rule from `sheetInsights`. Run across the workspace
 * they stop being a note on one estimator's screen and become a number a
 * manager can act on.
 *
 * Each row is a count, a value at stake, and a way into the filtered list.
 * The value is the stored grand total of the quotes involved — it is not a
 * claim that the whole quote is wrong, it is the size of what is affected,
 * which is how anybody decides which of six findings to look at first.
 *
 * Findings use the status palette, because these genuinely ARE health
 * states. Nothing else on this page below the tiles does.
 */

import type { ComponentType } from "react";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconBolt,
  IconCircleCheck,
  IconCopy,
  IconMathFunction,
  IconReceipt2,
  IconRefreshAlert,
  IconTrendingDown,
} from "@tabler/icons-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  formatUsd,
  type QualityFinding,
  type QualityFindingId,
} from "@/lib/managerReport";
import { cn } from "@/lib/utils";

const ICON: Record<QualityFindingId, ComponentType<{ className?: string }>> = {
  "missing-wattage": IconBolt,
  "below-markup": IconTrendingDown,
  "duplicate-material": IconCopy,
  "credit-as-charge": IconReceipt2,
  "sheet-adjustment": IconMathFunction,
  reconciled: IconRefreshAlert,
};

const TONE: Record<
  QualityFinding["tone"],
  { text: string; border: string; bg: string; word: string }
> = {
  critical: {
    text: "text-status-critical",
    border: "border-status-critical-border",
    bg: "bg-status-critical-bg",
    word: "Check first",
  },
  serious: {
    text: "text-status-serious",
    border: "border-status-serious-border",
    bg: "bg-status-serious-bg",
    word: "Costing money",
  },
  warning: {
    text: "text-status-warning",
    border: "border-status-warning-border",
    bg: "bg-status-warning-bg",
    word: "Worth a look",
  },
  good: {
    text: "text-status-good",
    border: "border-status-good-border",
    bg: "bg-status-good-bg",
    word: "Fine",
  },
};

export function QualitySection({
  findings,
  scanned,
  onSelect,
}: {
  findings: QualityFinding[];
  scanned: number;
  onSelect: (finding: QualityFinding) => void;
}) {
  const clean = findings.every((f) => f.count === 0);

  return (
    <Card className="shadow-none gap-0">
      <CardHeader className="pb-3 gap-0">
        <div className="flex items-start gap-2">
          <IconAlertTriangle className="size-4 mt-0.5 shrink-0 text-muted-foreground" />
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Quality and risk
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">
              Every project created in the selected range, checked with the same
              rules the costing sheet and the quote already use. The value
              beside each count is the total of the quotes affected, not an
              estimate of the error. {scanned} project
              {scanned === 1 ? "" : "s"} checked.
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-1">
        {clean ? (
          <div
            className={cn(
              "flex items-center gap-2 rounded-md border px-3 py-3 text-xs",
              TONE.good.border,
              TONE.good.bg,
            )}
          >
            <IconCircleCheck
              className={cn("size-4 shrink-0", TONE.good.text)}
            />
            <span>
              <span className="font-medium">Nothing flagged.</span> None of the
              six checks found anything on the {scanned} project
              {scanned === 1 ? "" : "s"} in this range.
            </span>
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {findings.map((finding) => (
              <FindingCard
                key={finding.id}
                finding={finding}
                onSelect={onSelect}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function FindingCard({
  finding,
  onSelect,
}: {
  finding: QualityFinding;
  onSelect: (finding: QualityFinding) => void;
}) {
  const tone = TONE[finding.tone];
  const empty = finding.count === 0;
  const Icon = ICON[finding.id] ?? IconAlertTriangle;

  // A finding with nothing in it is shown, greyed and unclickable, rather
  // than hidden: "no duplicate material anywhere" is itself worth knowing,
  // and a list whose length changes between loads is a list nobody learns.
  const Wrapper = empty ? "div" : "button";

  return (
    <Wrapper
      {...(empty
        ? {}
        : {
            type: "button" as const,
            onClick: () => onSelect(finding),
            title: `Open the ${finding.count} affected project${finding.count === 1 ? "" : "s"} in the projects list`,
          })}
      className={cn(
        "flex w-full flex-col rounded-lg border px-3 py-2.5 text-left transition-colors",
        empty
          ? "border-border bg-muted/20"
          : cn(
              tone.border,
              tone.bg,
              "hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            ),
      )}
    >
      <div className="flex items-center gap-1.5">
        <Icon
          className={cn(
            "size-3.5 shrink-0",
            empty ? "text-muted-foreground" : tone.text,
          )}
        />
        <span
          className={cn(
            "text-[11px] font-semibold uppercase tracking-wide",
            empty ? "text-muted-foreground" : tone.text,
          )}
        >
          {finding.label}
        </span>
        {!empty && (
          <>
            {/* The word, so the tone is never carried by colour alone. */}
            <span
              className={cn(
                "ml-auto rounded-full border px-1.5 py-0.5 text-[10px] font-semibold",
                tone.border,
                tone.text,
              )}
            >
              {tone.word}
            </span>
            <IconArrowUpRight className="size-3 shrink-0 text-muted-foreground" />
          </>
        )}
      </div>
      <div className="mt-1.5 flex items-baseline gap-2">
        <span
          className={cn(
            "text-xl font-bold tabular-nums",
            empty ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {finding.count}
        </span>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {empty ? "none found" : `${formatUsd(finding.value)} at stake`}
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
        {finding.description}
      </p>
    </Wrapper>
  );
}
