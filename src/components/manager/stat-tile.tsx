/**
 * src/components/manager/stat-tile.tsx
 *
 * The four numbers at the top of the Manager View.
 *
 * ## No charts here, deliberately
 *
 * Each of these is a single number. A sparkline beside it would encode one
 * more fact in a form nobody can read precisely, and a donut of four would
 * make four unrelated quantities look like parts of one whole. Where a
 * single number is the answer, the answer is a number.
 *
 * ## Colour is the second signal, never the first
 *
 * Two of the four tiles cost money if ignored, and they are styled from the
 * status palette — but always with an icon AND a word, never with colour
 * alone. A reader who cannot distinguish the amber tile from the plain ones
 * still sees a warning triangle and the word "Expiring". The other two tiles
 * are plain on purpose: if everything is highlighted, nothing is.
 */

import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatTileTone = "plain" | "warning" | "serious";

const TONE: Record<
  StatTileTone,
  { card: string; chip: string; value: string }
> = {
  plain: {
    card: "border-border bg-card",
    chip: "text-muted-foreground",
    value: "text-foreground",
  },
  warning: {
    card: "border-status-warning-border bg-status-warning-bg",
    chip: "text-status-warning",
    value: "text-foreground",
  },
  serious: {
    card: "border-status-serious-border bg-status-serious-bg",
    chip: "text-status-serious",
    value: "text-foreground",
  },
};

export type StatTileProps = {
  label: string;
  value: string;
  /**
   * One supporting line, and only one.
   *
   * The count behind a value, the age of the oldest, the value at risk — the
   * single fact that makes the headline figure actionable. A tile with three
   * sub-lines is a table with a large font.
   */
  sub: ReactNode;
  tone?: StatTileTone;
  icon?: ComponentType<{ className?: string }>;
  /** Shown beside the icon so the state has a word, not just a colour. */
  flag?: string;
  /** Where clicking lands. Every count on this page is a way into the list. */
  onClick?: () => void;
  clickHint?: string;
};

export function StatTile({
  label,
  value,
  sub,
  tone = "plain",
  icon: Icon,
  flag,
  onClick,
  clickHint,
}: StatTileProps) {
  const style = TONE[tone];
  const body = (
    <>
      <div className="flex items-center gap-1.5 mb-2">
        {Icon && <Icon className={cn("size-3.5 shrink-0", style.chip)} />}
        <p
          className={cn(
            "text-[11px] font-semibold uppercase tracking-wide",
            style.chip,
          )}
        >
          {label}
        </p>
        {flag && (
          <span
            className={cn(
              "ml-auto rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
              tone === "warning" &&
                "border-status-warning-border text-status-warning",
              tone === "serious" &&
                "border-status-serious-border text-status-serious",
              tone === "plain" && "border-border text-muted-foreground",
            )}
          >
            {flag}
          </span>
        )}
      </div>
      <p
        className={cn(
          "text-2xl font-bold tracking-tight tabular-nums",
          style.value,
        )}
      >
        {value}
      </p>
      <p className="text-[11px] text-muted-foreground mt-1 leading-snug">
        {sub}
      </p>
    </>
  );

  if (!onClick) {
    return (
      <div className={cn("rounded-xl border px-4 py-3.5", style.card)}>
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title={clickHint}
      className={cn(
        "rounded-xl border px-4 py-3.5 text-left transition-colors hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        style.card,
      )}
    >
      {body}
    </button>
  );
}
