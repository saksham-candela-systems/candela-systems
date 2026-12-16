import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import {
  IconBolt,
  IconSearch,
  IconArrowUpRight,
  IconMapPin,
  IconPackage,
  IconTool,
  IconX,
  IconMessageCircle,
  IconSparkles,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { useCapabilities } from "@/hooks/useCapabilities";
import { getDashboardStats } from "@/services/db/dashboardService";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_protected/lumen-ai")({
  component: LumenAIPage,
});

// ─────────────────────────────────────────────────────────────────────────────
// Starter prompts shown when no project is selected
// ─────────────────────────────────────────────────────────────────────────────

/** Stable keys for the fixed-length loading skeleton rows. */
const SKELETON_ROWS = ["s1", "s2", "s3", "s4"] as const;

const STARTERS = [
  "What would happen if labor runs 10% higher?",
  "Which fixture type drives the most cost?",
  "How many years until this project pays back?",
  "What's the total ComEd incentive on this quote?",
  "Bump material markup to 20% — new net investment?",
  "Summarise this quote for a customer email.",
];

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

function LumenAIPage() {
  const navigate = useNavigate();
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const [search, setSearch] = useState("");

  const { data, isLoading: dataLoading } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => getDashboardStats(),
    enabled: caps?.databaseEnabled === true,
  });

  const projects = (data?.projects ?? []) as Array<{
    id: number;
    name: string;
    customer: string;
    referenceCode: string;
    city: string;
    state: string;
    model: string;
    status: string;
    net: number;
  }>;

  const isLoading = capsLoading || dataLoading;

  const q = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      projects.filter((p) =>
        q
          ? `${p.name} ${p.customer} ${p.referenceCode} ${p.city}`
              .toLowerCase()
              .includes(q)
          : true,
      ),
    [projects, q],
  );

  const fmt = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });

  return (
    <div className="max-w-screen-lg space-y-8 page-enter">
      {/* Header */}
      <div className="flex items-start gap-4">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <IconBolt className="size-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Lumen AI</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Ask Lumen about any project — what-if scenarios, cost drivers,
            incentive calculations, and more.
          </p>
        </div>
      </div>

      {/* What Lumen can do */}
      <div className="rounded-xl border bg-muted/30 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <IconSparkles className="size-4 text-primary" />
          <p className="text-sm font-semibold">What you can ask Lumen</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
          {STARTERS.map((s) => (
            <div
              key={s}
              className="rounded-lg border bg-card px-3 py-2 text-xs text-muted-foreground leading-relaxed"
            >
              "{s}"
            </div>
          ))}
        </div>
      </div>

      {/* Project selector */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">
            Select a project to get started
          </p>
          <span className="text-xs text-muted-foreground">
            {projects.length} project{projects.length !== 1 ? "s" : ""}
          </span>
        </div>

        {/* Search */}
        <div className="relative max-w-xs">
          <IconSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search projects…"
            className="h-8 pl-8 pr-7 text-xs bg-muted border-transparent focus-visible:border-border focus-visible:bg-card"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <IconX className="size-3.5" />
            </button>
          )}
        </div>

        {/* Project list */}
        {isLoading ? (
          <div className="space-y-2">
            {SKELETON_ROWS.map((rowKey) => (
              <Skeleton key={rowKey} className="h-16 w-full rounded-xl" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <Card className="shadow-none">
            <CardContent className="flex flex-col items-center justify-center py-12 text-center">
              <IconMessageCircle className="size-8 text-muted-foreground/40 mb-2" />
              <p className="text-sm font-medium">
                {q ? "No matching projects" : "No projects yet"}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                {q
                  ? `No results for "${search}".`
                  : "Create a project first, then come back to chat with Lumen."}
              </p>
              {!q && (
                <Button
                  size="sm"
                  className="mt-3 gap-1.5"
                  onClick={() => navigate({ to: "/new-quote" })}
                >
                  Create first project
                </Button>
              )}
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 item-enter-stagger">
            {filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() =>
                  navigate({
                    to: "/lumen/$projectId",
                    params: { projectId: String(p.id) },
                  })
                }
                className={cn(
                  "group flex items-center gap-3 rounded-xl border bg-card p-4 text-left transition-all",
                  "hover:border-primary/40 hover:bg-primary/5 hover:shadow-sm",
                )}
              >
                {/* Avatar */}
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary font-bold text-xs group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                  {p.name.slice(0, 2).toUpperCase()}
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate">{p.name}</p>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <IconMapPin className="size-3 text-muted-foreground shrink-0" />
                    <p className="text-xs text-muted-foreground truncate">
                      {p.city}, {p.state}
                    </p>
                    <span className="text-muted-foreground/40 text-xs">·</span>
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                      {p.model === "turnkey" ? (
                        <IconPackage className="size-3" />
                      ) : (
                        <IconTool className="size-3" />
                      )}
                      {p.model === "turnkey" ? "Turnkey" : "Labor"}
                    </span>
                  </div>
                </div>

                {/* Net */}
                <div className="shrink-0 text-right">
                  <p className="text-xs font-semibold tabular-nums">
                    {p.net > 0 ? fmt.format(p.net) : "—"}
                  </p>
                  <p className="text-[10px] text-muted-foreground">net</p>
                </div>

                <IconArrowUpRight className="size-4 text-muted-foreground group-hover:text-primary transition-colors shrink-0" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
