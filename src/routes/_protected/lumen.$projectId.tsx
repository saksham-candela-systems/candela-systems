import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  IconArrowLeft,
  IconBolt,
  IconBuilding,
  IconMapPin,
  IconPackage,
  IconTool,
  IconChartBar,
  IconCurrencyDollar,
  IconFlame,
  IconSparkles,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { useCapabilities } from "@/hooks/useCapabilities";
import { getQuotePageData } from "@/services/db/quotePageService";
import { formatKw } from "@/lib/round";
import { askLumen } from "@/services/ai/lumenChat";
import { LumenChatPanel } from "@/components/lumen/chat-panel";
import type {
  ChatAdapter,
  StoredConversationAdapter,
} from "@/components/lumen/types";
import { wattageCoverage, withWattageCoverage } from "@/lib/pricing";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_protected/lumen/$projectId")({
  component: LumenPage,
});

// ─────────────────────────────────────────────────────────────────────────────
// Formatters
// ─────────────────────────────────────────────────────────────────────────────

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const INT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function fmtK(n: number) {
  return USD.format(n);
}
/** Shared with the quote document, so the two never print different kW. */
const fmtKw = formatKw;

// ─────────────────────────────────────────────────────────────────────────────
// Starter questions
// ─────────────────────────────────────────────────────────────────────────────

const STARTERS = [
  "What would happen if labor runs 10% higher?",
  "Bump material markup to 20% — what's the new net?",
  "How long is the payback period at current rates?",
  "What are the top cost drivers on this project?",
  "What does the ComEd incentive cover exactly?",
  "If we cut 5 fixtures, how does the net change?",
];

// ─────────────────────────────────────────────────────────────────────────────
// Recap card — project snapshot shown at the top of every session
// ─────────────────────────────────────────────────────────────────────────────

function RecapCard({
  data,
}: {
  data: NonNullable<Awaited<ReturnType<typeof getQuotePageData>>>;
}) {
  const { project, quote, summary } = data;
  const isTurnkey = project.model === "turnkey";
  const fixtureQty = data.lineItems
    .filter((li) => li.kind === "fixture")
    .reduce((s, li) => s + li.qty, 0);

  const metrics = [
    {
      icon: IconCurrencyDollar,
      label: "Net investment",
      value: fmtK(summary.net),
      highlight: true,
    },
    {
      icon: IconBuilding,
      label: "Fixtures",
      value: INT.format(fixtureQty),
    },
    ...(isTurnkey
      ? [
          {
            icon: IconFlame,
            label: "Load reduction",
            // Reads "—" rather than "0.0 kW" when no fixture line has its
            // wattage, and says how many lines are missing it.
            value: withWattageCoverage(
              fmtKw(summary.wattsReduced),
              wattageCoverage(summary),
            ),
          },
          {
            icon: IconChartBar,
            label: "Incentive",
            value: fmtK(summary.incentive),
          },
          {
            icon: IconSparkles,
            label: "Payback",
            value:
              summary.simplePaybackYears != null
                ? `${summary.simplePaybackYears.toFixed(1)} yr`
                : "—",
          },
        ]
      : []),
  ];

  return (
    <div className="rounded-xl border bg-card p-5 space-y-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground leading-tight">
            {project.name}
          </h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            {project.customer}
          </p>
        </div>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold",
            isTurnkey
              ? "border-blue-200 bg-blue-50 text-blue-700"
              : "border-border bg-muted text-muted-foreground",
          )}
        >
          {isTurnkey ? (
            <IconPackage className="size-3" />
          ) : (
            <IconTool className="size-3" />
          )}
          {isTurnkey ? "Turnkey" : "Labor-only"}
        </span>
      </div>

      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <IconMapPin className="size-3.5 shrink-0" />
        <span>
          {project.address}, {project.city}, {project.state}
        </span>
      </div>

      <Separator />

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {metrics.map((m) => {
          const Icon = m.icon;
          return (
            <div key={m.label} className="space-y-0.5">
              <p className="text-[11px] text-muted-foreground uppercase tracking-wide font-medium flex items-center gap-1">
                <Icon className="size-3" />
                {m.label}
              </p>
              <p
                className={cn(
                  "text-sm font-semibold",
                  m.highlight ? "text-primary" : "text-foreground",
                )}
              >
                {m.value}
              </p>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-muted-foreground border-t pt-3">
        Quote {quote.quoteNumber} · {project.utilityCompany ?? "ComEd"}
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Message bubble
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

function LumenPage() {
  const navigate = useNavigate();
  const { projectId } = Route.useParams();
  const pid = Number(projectId);

  const { data: caps, isLoading: capsLoading } = useCapabilities();

  const { data, isLoading: dataLoading } = useQuery({
    queryKey: ["quote-page", pid],
    queryFn: () => getQuotePageData({ data: pid }),
    enabled: caps?.databaseEnabled === true,
  });

  /**
   * The shared Lumen chat (`LumenChatPanel`) on a full page. This page has
   * always been ask-only: answers come from `askLumen`, history is the
   * quote's proposal conversation, and nothing is staged here.
   */
  const adapter: (ChatAdapter & StoredConversationAdapter) | null = useMemo(
    () =>
      data
        ? {
            surface: "proposal",
            subtitle: "Quote questions",
            badge: data.quote.quoteNumber,
            historyKey: { surface: "proposal", quoteId: data.quote.id },
            ask: async (
              messages: { role: "user" | "assistant"; content: string }[],
            ) => ({
              type: "answer",
              text: await askLumen({ data: { projectId: pid, messages } }),
            }),
            stage: async () => undefined,
            starters: STARTERS.slice(0, 4),
            insights: [],
            showInsights: false,
            canEdit: true,
            emptyHint:
              "What-if scenarios, cost drivers, incentive details — try a starter below.",
            placeholder: "Ask a question about this quote…",
          }
        : null,
    [data, pid],
  );

  const isLoading = capsLoading || dataLoading;

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      {/* Back button */}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          className="gap-1.5 -ml-2"
          onClick={() =>
            navigate({
              to: "/quote/$projectId",
              params: { projectId },
            })
          }
        >
          <IconArrowLeft className="size-4" />
          Back to quote
        </Button>
        <Separator orientation="vertical" className="h-4" />
        <div className="flex items-center gap-1.5">
          <div className="flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <IconBolt className="size-3" />
          </div>
          <span className="text-sm font-semibold">Lumen AI</span>
        </div>
      </div>

      {/* Recap card */}
      {isLoading ? (
        <Skeleton className="h-48 w-full rounded-xl" />
      ) : data ? (
        <RecapCard data={data} />
      ) : (
        <div className="rounded-xl border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
          Project data not available.
        </div>
      )}

      {/* Chat area — the shared panel in a full-page wrapper */}
      {adapter ? (
        <div className="h-[36rem]">
          <LumenChatPanel
            adapter={adapter}
            title={data?.project.name ?? ""}
            className="rounded-xl overflow-hidden"
          />
        </div>
      ) : (
        !isLoading && (
          <p className="text-sm text-muted-foreground">
            Lumen needs this project's quote to answer questions.
          </p>
        )
      )}
    </div>
  );
}
