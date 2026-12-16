/**
 * src/components/lumen/insights-panel.tsx
 *
 * The collapsible list at the top of either chat.
 *
 * Lifted out of `quote.$projectId.tsx` unchanged in behaviour, but taking a
 * neutral `ChatInsight[]` instead of a `QuoteAnalysis` — so the form's chat
 * can show pricing gaps (a fixture line with no wattage, a turnkey job with
 * no material cost) through the same component, rather than a second list
 * that would drift away from this one.
 */

import {
  IconAlertTriangle,
  IconBulb,
  IconChevronDown,
  IconChevronUp,
  IconInfoCircle,
  IconLoader2,
  IconShieldCheck,
  IconSparkles,
  IconTrendingUp,
} from "@tabler/icons-react";
import { useState } from "react";
import { ChatMarkdown } from "@/components/chat/ChatMarkdown";
import { cn } from "@/lib/utils";
import type { ChatInsight } from "./types";

const TONE: Record<
  ChatInsight["tone"],
  {
    icon: React.ComponentType<{ className?: string }>;
    color: string;
    box: string;
  }
> = {
  problem: {
    icon: IconAlertTriangle,
    color: "text-red-600",
    box: "border-red-200 bg-red-50/60",
  },
  warning: {
    icon: IconAlertTriangle,
    color: "text-amber-600",
    box: "border-amber-200 bg-amber-50/60",
  },
  opportunity: {
    icon: IconTrendingUp,
    color: "text-emerald-600",
    box: "border-emerald-200 bg-emerald-50/60",
  },
  info: {
    icon: IconInfoCircle,
    color: "text-blue-600",
    box: "border-border bg-muted/30",
  },
};

export function InsightsPanel({
  insights,
  healthyMessage,
}: {
  insights: ChatInsight[];
  /** What to say when there is nothing to report. Differs per surface. */
  healthyMessage: string;
}) {
  /**
   * Collapsed when the chat opens.
   *
   * Expanded by default, this list pushed the transcript — and, on the quote,
   * the approval area and the composer — down the panel before anybody had
   * asked anything, on a surface whose whole job is the conversation. The
   * count is still on the header, so nothing is hidden, only folded.
   *
   * Local state, and the panel unmounts with the chat: a deliberate expand
   * lasts as long as the chat stays open, and closing and reopening starts
   * folded again. This is NOT the pending-changes area's rule — that one does
   * open itself when something new is staged, because a staged change is an
   * event rather than a standing list.
   */
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState<string | null>(null);

  const act = async (insight: ChatInsight) => {
    if (!insight.action) return;
    setRunning(insight.id);
    try {
      await insight.action.run();
    } finally {
      setRunning(null);
    }
  };

  return (
    <div className="border-b shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-2.5 hover:bg-muted/40 transition-colors"
      >
        <IconBulb className="size-3.5 text-primary shrink-0" />
        <span className="text-xs font-semibold flex-1 text-left">
          Insights
          {insights.length > 0 && (
            <span className="ml-1.5 inline-flex items-center justify-center size-4 rounded-full bg-primary text-primary-foreground text-[9px] font-bold">
              {insights.length}
            </span>
          )}
        </span>
        {open ? (
          <IconChevronUp className="size-3.5 text-muted-foreground" />
        ) : (
          <IconChevronDown className="size-3.5 text-muted-foreground" />
        )}
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-2">
          {insights.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">
              <IconShieldCheck className="size-3.5 text-emerald-600 shrink-0" />
              <p className="text-xs text-emerald-700 font-medium">
                {healthyMessage}
              </p>
            </div>
          ) : (
            insights.map((insight) => {
              const tone = TONE[insight.tone];
              const Icon = tone.icon;
              const busy = running === insight.id;
              return (
                <div
                  key={insight.id}
                  className={cn(
                    "rounded-lg border p-3 space-y-1.5 text-xs",
                    tone.box,
                  )}
                >
                  <div className="flex items-start gap-2">
                    <Icon
                      className={cn("size-3.5 mt-0.5 shrink-0", tone.color)}
                    />
                    <p className="font-medium leading-snug flex-1 text-foreground">
                      <ChatMarkdown content={insight.headline} />
                    </p>
                  </div>
                  <p className="text-muted-foreground leading-snug pl-5">
                    {insight.detail}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pl-5">
                    {insight.evidence && (
                      <a
                        href={`/quote/${insight.evidence.projectId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
                      >
                        {insight.evidence.label}
                      </a>
                    )}
                    {insight.dismiss && (
                      <button
                        type="button"
                        onClick={() => insight.dismiss?.run()}
                        className="rounded-full border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
                      >
                        {insight.dismiss.label}
                      </button>
                    )}
                    {insight.action ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act(insight)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/15 transition-colors disabled:opacity-50"
                      >
                        {busy ? (
                          <IconLoader2 className="size-3 animate-spin" />
                        ) : (
                          <IconSparkles className="size-3" />
                        )}
                        {insight.action.label}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                        <IconInfoCircle className="size-3" />
                        Review manually
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
