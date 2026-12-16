import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, useMemo } from "react";
import { toast } from "sonner";
import { z } from "zod";
import {
  IconPlus,
  IconMapPin,
  IconTool,
  IconPackage,
  IconArrowUpRight,
  IconTable,
  IconCircleDot,
  IconCircleCheck,
  IconSend,
  IconClock,
  IconFile,
  IconDownload,
  IconSearch,
  IconX,
  IconTrash,
  IconAlertTriangle,
  IconLoader2,
  IconFolderOpen,
  IconFileDescription,
  IconCopy,
  IconFilter,
  IconMessageCircle,
} from "@tabler/icons-react";
import { Spinner } from "@/components/ui/spinner";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyMedia,
} from "@/components/ui/empty";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { useCapabilities } from "@/hooks/useCapabilities";
import { useViewer } from "@/hooks/useViewer";
import { getDashboardStats } from "@/services/db/dashboardService";
import { cloneProject } from "@/services/db/cloneProjectService";
import { deleteProject } from "@/services/db/projectService";
import { ANALYSIS_JOBS_KEY } from "@/hooks/useAnalysisQueue";
import { DraftRows, useDrafts } from "@/components/drafts/draft-list";
import { QUALITY_FINDING_LABEL } from "@/lib/managerReport";
import {
  BodyPortal,
  DashboardLumenChat,
} from "@/components/lumen/dashboard-chat";
import type { Project } from "@/server/db/schema";

/**
 * The projects list is also the Manager View's drill-through target.
 *
 * Every count and every bar on `/manager` links here with these parameters
 * rather than opening a second list — a manager view you cannot click out of
 * is a poster, and two lists of projects is two places for "how many are
 * there" to be answered differently.
 *
 * All four are optional and every one `.catch`es, so a hand-edited or stale
 * URL costs the filter and never the page.
 */
const projectSearchSchema = z.object({
  q: z.string().optional(),
  /** An `estimatorKey` — see `@/lib/managerReport`. */
  estimator: z.string().optional().catch(undefined),
  status: z
    .enum(["new", "draft", "flagged", "in_progress", "sent"])
    .optional()
    .catch(undefined),
  /**
   * A quality finding's id, used only to label the banner.
   *
   * The actual narrowing is `ids`, because the finding was computed on the
   * server from line items the list does not load. Re-deriving it here would
   * mean a second implementation, and the point of the drill-through is that
   * the list shows exactly what the tile counted.
   */
  flag: z.string().optional().catch(undefined),
  /** Comma-separated project ids. */
  ids: z.string().optional().catch(undefined),
});

export type ProjectSearch = z.infer<typeof projectSearchSchema>;

export const Route = createFileRoute("/_protected/")({
  component: ProjectsPage,
  validateSearch: projectSearchSchema,
});

// ── Status config ────────────────────────────────────────────────────────────

type StatusConfig = {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeClass: string;
};

/** Stable keys for the fixed-length loading skeletons. */
const SKELETON_KPIS = ["k1", "k2", "k3", "k4"] as const;
const SKELETON_LIST_ROWS = ["r1", "r2", "r3", "r4", "r5"] as const;

const STATUS: Record<Project["status"], StatusConfig> = {
  new: {
    label: "New",
    icon: IconCircleDot,
    badgeClass: "bg-muted text-muted-foreground border-border hover:bg-muted",
  },
  draft: {
    label: "Draft",
    icon: IconCircleDot,
    badgeClass: "bg-muted text-muted-foreground border-border hover:bg-muted",
  },
  flagged: {
    label: "Awaiting Approval",
    icon: IconClock,
    badgeClass: "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-50",
  },
  sent: {
    label: "Sent",
    icon: IconSend,
    badgeClass: "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-50",
  },
  in_progress: {
    label: "In Progress",
    icon: IconCircleCheck,
    badgeClass:
      "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-50",
  },
};

function StatusBadge({ status }: { status: Project["status"] }) {
  const cfg = STATUS[status] ?? STATUS.new;
  const Icon = cfg.icon;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-none ${cfg.badgeClass}`}
    >
      <Icon className="size-3 shrink-0" />
      {cfg.label}
    </span>
  );
}

function TypePill({ type }: { type: Project["model"] }) {
  return type === "turnkey" ? (
    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground font-medium">
      <IconPackage className="size-3" />
      Turnkey
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground font-medium">
      <IconTool className="size-3" />
      Labor Only
    </span>
  );
}

// ── KPI card ─────────────────────────────────────────────────────────────────

type KpiCardProps = {
  label: string;
  value: string | number;
  sub?: string;
};

function KpiCard({ label, value, sub }: KpiCardProps) {
  return (
    <Card className="shadow-none">
      <CardContent className="pt-5 pb-4 px-5">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
          {label}
        </p>
        <p className="text-3xl font-bold tracking-tight text-foreground">
          {value}
        </p>
        {sub && <p className="text-[11px] text-muted-foreground mt-1">{sub}</p>}
      </CardContent>
    </Card>
  );
}

// ── Project overview modal ────────────────────────────────────────────────────

type EnrichedProject = Project & {
  net: number;
  deposit: number;
  /** Set by `getDashboardStats`; see the drill-through note on the route. */
  estimatorKey?: string;
  estimatorName?: string | null;
  /** The quote Lumen's conversation for this project is keyed to. */
  quoteId?: number | null;
  quoteNumber?: string | null;
};

/**
 * Shared by the row action and the overview modal, so the two can't drift —
 * same invalidations, same wording, and the same real error message when it
 * fails (a generic "please try again" hid a foreign-key failure here for a
 * long time).
 */
function useDeleteProjectMutation(onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: { id: number; name: string }) =>
      deleteProject({ data: p.id }),
    onSuccess: (_r, p) => {
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["files"] });
      qc.invalidateQueries({ queryKey: ["project-files"] });
      qc.invalidateQueries({ queryKey: ANALYSIS_JOBS_KEY });
      toast.success("Project deleted", {
        description: `"${p.name}" has been permanently removed.`,
      });
      onDone?.();
    },
    onError: (err) =>
      toast.error("Couldn't delete this project", {
        description: err instanceof Error ? err.message : "Please try again.",
      }),
  });
}

function ProjectModal({
  project,
  onClose,
}: {
  project: EnrichedProject;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fmt = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });

  const deleteMut = useDeleteProjectMutation(onClose);

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle className="text-base font-bold">
          {project.name}
        </DialogTitle>
      </DialogHeader>
      <div className="space-y-4 text-sm">
        <div className="flex items-center gap-2 text-muted-foreground">
          <IconMapPin className="size-3.5 shrink-0" />
          <span>
            {project.city}, {project.state}
          </span>
          <Separator orientation="vertical" className="h-3" />
          <TypePill type={project.model} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide mb-0.5">
              Customer
            </p>
            <p className="font-medium">{project.customer}</p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide mb-0.5">
              Reference
            </p>
            <p className="font-mono text-xs">{project.referenceCode}</p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide mb-0.5">
              Fixtures
            </p>
            <p className="font-medium">{project.fixtureCount ?? "—"}</p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide mb-0.5">
              Net Investment
            </p>
            <p className="font-medium">
              {project.net > 0 ? fmt.format(project.net) : "—"}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground uppercase tracking-wide mb-0.5">
              Status
            </p>
            <StatusBadge status={project.status} />
          </div>
          {project.scope && (
            <div className="col-span-2">
              <p className="text-[11px] text-muted-foreground uppercase tracking-wide mb-0.5">
                Scope
              </p>
              <p className="text-xs">{project.scope}</p>
            </div>
          )}
        </div>

        <div className="flex gap-2 pt-2 flex-wrap">
          <Button
            size="sm"
            className="gap-1.5"
            onClick={() => {
              onClose();
              navigate({
                to: "/quote/$projectId",
                params: { projectId: String(project.id) },
              });
            }}
          >
            Open quote
            <IconArrowUpRight className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            onClick={() => {
              onClose();
              navigate({ to: "/new-quote", search: { project: project.id } });
            }}
            title="Reopen the New Project form for this project"
          >
            Edit form
            <IconArrowUpRight className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5"
            onClick={() => {
              onClose();
              navigate({
                to: "/lumen/$projectId",
                params: { projectId: String(project.id) },
              });
            }}
          >
            Open in Lumen
            <IconArrowUpRight className="size-4" />
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="gap-1.5 text-destructive hover:text-destructive hover:bg-destructive/10 ml-auto"
            onClick={() => setConfirmDelete(true)}
          >
            <IconTrash className="size-3.5" />
            Delete
          </Button>
        </div>

        {confirmDelete && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 space-y-2">
            <div className="flex items-center gap-2 text-destructive text-sm font-medium">
              <IconAlertTriangle className="size-4 shrink-0" />
              Delete "{project.name}"? This cannot be undone.
            </div>
            <p className="text-xs text-muted-foreground">
              The quote, its costing lines and every document attached to this
              project go with it.
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                className="gap-1.5"
                disabled={deleteMut.isPending}
                onClick={() =>
                  deleteMut.mutate({ id: project.id, name: project.name })
                }
              >
                {deleteMut.isPending ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <IconTrash className="size-3.5" />
                )}
                {deleteMut.isPending ? "Deleting…" : "Yes, delete"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirmDelete(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </DialogContent>
  );
}

// ── Greeting helper ───────────────────────────────────────────────────────────

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

// ── Drafts ───────────────────────────────────────────────────────────────────

/**
 * Compact "pick up where you left off" card. The full list lives on its own
 * page (`/drafts`, in the sidebar); this is the same rows rendered inline so
 * drafts are visible without leaving the projects list.
 *
 * Renders nothing at all when the user has no drafts, so the page is unchanged
 * for anyone not using them. Drafts are deliberately NOT projects — they stay
 * out of the table below, the KPI counts and the CSV export.
 */
function DraftsCard() {
  const navigate = useNavigate();
  const { drafts, isLoading, pendingDeleteId, isDeleting, deleteDraft } =
    useDrafts();

  if (isLoading || !drafts || drafts.length === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <div className="flex size-8 items-center justify-center rounded-md bg-amber-500/10 text-amber-600">
            <IconFileDescription className="size-4" />
          </div>
          <div>
            <CardTitle className="text-base">Drafts</CardTitle>
            <p className="text-sm text-muted-foreground">
              Unfinished projects from across the team. Pick up any of them
              where they were left off.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto gap-1.5"
            onClick={() => navigate({ to: "/drafts" })}
          >
            View all
            <Badge variant="secondary">{drafts.length}</Badge>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <DraftRows
          drafts={drafts}
          pendingDeleteId={pendingDeleteId}
          isDeleting={isDeleting}
          onDelete={deleteDraft}
        />
      </CardContent>
    </Card>
  );
}

// ── Filter pills ─────────────────────────────────────────────────────────────

type Filter = "all" | "mine" | "turnkey" | "labor-only" | "needs-action";

const FILTER_LABELS: Record<Filter, string> = {
  all: "All",
  mine: "Mine",
  turnkey: "Turnkey",
  "labor-only": "Labor-only",
  "needs-action": "Needs action",
};

// ── Page ─────────────────────────────────────────────────────────────────────

function ProjectsPage() {
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {
    q: searchParam,
    estimator: estimatorParam,
    status: statusParam,
    flag: flagParam,
    ids: idsParam,
  } = Route.useSearch();
  const [searchInput, setSearchInput] = useState(searchParam ?? "");

  /**
   * The ids a quality finding sent us to, as a set.
   *
   * Empty string means "the finding matched nothing", which must narrow to
   * nothing rather than to everything — `""` split on a comma yields `[""]`,
   * so the blank is filtered out and the set stays empty either way.
   */
  const idFilter = useMemo(() => {
    if (idsParam == null) return null;
    const ids = idsParam
      .split(",")
      .map((v) => Number(v.trim()))
      .filter((v) => Number.isFinite(v));
    return new Set(ids);
  }, [idsParam]);

  const hasUrlFilter = Boolean(
    estimatorParam || statusParam || flagParam || idFilter,
  );

  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  /**
   * The dashboard's Lumen chat. Local state on purpose: opening or closing it
   * must not touch the URL, so the search, filters and page above stay put.
   * No project is passed in: the chat is general research, and project
   * context is only ever attached explicitly inside it.
   */
  const [chatOpen, setChatOpen] = useState(false);
  const closeChat = useCallback(() => setChatOpen(false), []);
  const PAGE_SIZE = 15;
  const [selectedProject, setSelectedProject] =
    useState<EnrichedProject | null>(null);
  const { data: viewer } = useViewer();
  /** The row awaiting delete confirmation, if any. */
  const [deleteTarget, setDeleteTarget] = useState<EnrichedProject | null>(
    null,
  );
  const deleteRowMut = useDeleteProjectMutation(() => setDeleteTarget(null));

  /**
   * Copying a project, from the row — where the customer asked for it, rather
   * than only from inside an open quote.
   *
   * The id of the row being copied doubles as the in-flight flag, so the
   * button that was clicked is the one that disables: a double click can't
   * produce two copies, and the other rows stay usable.
   */
  const [copyingId, setCopyingId] = useState<number | null>(null);
  const copyProject = async (project: EnrichedProject) => {
    if (copyingId !== null) return;
    setCopyingId(project.id);
    try {
      const copy = await cloneProject({
        data: { sourceProjectId: project.id, mode: "copy" },
      });
      await qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Project copied", {
        // The structure is the reason for copying, so the toast confirms it
        // came across instead of just saying "done".
        description: `${copy.referenceCode} — ${copy.lineItemCount} line item${
          copy.lineItemCount === 1 ? "" : "s"
        }${
          copy.customColumnCount > 0
            ? ` and ${copy.customColumnCount} custom column${
                copy.customColumnCount === 1 ? "" : "s"
              }`
            : ""
        }. Opening it now.`,
      });
      navigate({
        to: "/quote/$projectId",
        params: { projectId: String(copy.projectId) },
      });
    } catch (err) {
      toast.error("Couldn't copy that project", {
        description: err instanceof Error ? err.message : "Please try again.",
        // Long enough to read a permission refusal, which is the likeliest
        // reason this fails and the one worth passing on to an admin.
        duration: 8000,
      });
    } finally {
      setCopyingId(null);
    }
  };

  const { data, isLoading: dataLoading } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => getDashboardStats(),
    enabled: caps?.databaseEnabled === true,
    staleTime: 2 * 60 * 1000, // navigating back to dashboard uses cached data for 2 min
  });

  const isLoading = capsLoading || dataLoading;

  const userName = viewer?.name ?? "";
  const stats = data?.stats;
  const allProjects = (data?.projects ?? []) as EnrichedProject[];
  const recentFiles = data?.recentFiles ?? [];

  const fmt = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });

  const fmtBytes = (b: number) =>
    b < 1_000_000
      ? `${Math.round(b / 1000)} KB`
      : `${(b / 1_000_000).toFixed(1)} MB`;

  // Apply filter + search
  const q = searchInput.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      allProjects.filter((p) => {
        // URL filters first — they came from the Manager View and the count
        // it showed has to be the count that lands here.
        if (idFilter && !idFilter.has(p.id)) return false;
        if (estimatorParam && p.estimatorKey !== estimatorParam) return false;
        if (statusParam && p.status !== statusParam) return false;
        if (filter === "turnkey" && p.model !== "turnkey") return false;
        if (filter === "labor-only" && p.model !== "labor") return false;
        if (
          filter === "needs-action" &&
          p.status !== "new" &&
          p.status !== "flagged"
        )
          return false;
        if (filter === "mine") {
          // Match createdBy against logged-in user's name (case-insensitive partial match)
          if (!p.createdBy || !userName) return false;
          if (
            !p.createdBy.toLowerCase().includes(userName.toLowerCase()) &&
            !userName.toLowerCase().includes(p.createdBy.toLowerCase())
          )
            return false;
        }
        if (q) {
          const hay =
            `${p.name} ${p.customer} ${p.referenceCode} ${p.city} ${p.state}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    [allProjects, filter, q, userName, idFilter, estimatorParam, statusParam],
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  // Clamp page when filtered count changes
  const currentPage = Math.min(page, totalPages);
  const paginated = filtered.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );

  // CSV export
  const exportCsv = () => {
    const headers = [
      "Reference",
      "Project Name",
      "Customer",
      "City",
      "State",
      "Type",
      "Fixtures",
      "Net Investment",
      "Status",
      "Created",
    ];
    const rows = allProjects.map((p) => [
      p.referenceCode,
      p.name,
      p.customer,
      p.city,
      p.state,
      p.model === "turnkey" ? "Turnkey" : "Labor-only",
      p.fixtureCount ?? "",
      p.net > 0 ? p.net.toFixed(2) : "",
      p.status,
      new Date(p.createdAt).toLocaleDateString("en-US"),
    ]);
    const csv = [headers, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `candela-systems-projects-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Error state
  const { isError: dataError } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => getDashboardStats(),
    enabled: caps?.databaseEnabled === true,
  });

  if (dataError)
    return (
      <div className="page-enter flex flex-col items-center justify-center py-24 text-center">
        <IconAlertTriangle className="size-8 text-destructive mb-3" />
        <p className="text-sm font-medium">Failed to load projects</p>
        <p className="text-xs text-muted-foreground mt-1">
          Check your connection and refresh the page.
        </p>
      </div>
    );

  return (
    <div className="space-y-6 max-w-screen-xl page-enter">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {getGreeting()}
            {userName ? `, ${userName.split(" ")[0]}` : ""}
          </h1>
          {stats && (
            <p className="text-sm text-muted-foreground mt-1">
              {stats.pendingApprovals > 0
                ? `${stats.pendingApprovals} quote${stats.pendingApprovals > 1 ? "s" : ""} awaiting approval`
                : "No quotes awaiting approval"}{" "}
              ·{" "}
              {stats.auditFiles > 0
                ? `${stats.auditFiles} audit file${stats.auditFiles > 1 ? "s" : ""} on file`
                : "no audits on file"}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            className="gap-1.5 shadow-sm"
            onClick={() => navigate({ to: "/new-quote" })}
          >
            <IconPlus className="size-4" />
            New Project
          </Button>
        </div>
      </div>

      {/* ── KPI cards ──────────────────────────────────────────────────────── */}
      {isLoading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {SKELETON_KPIS.map((kpiKey) => (
            <Skeleton key={kpiKey} className="h-24 rounded-xl" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 item-enter-stagger">
          <KpiCard
            label="Open projects"
            value={stats?.open ?? 0}
            sub="new + draft"
          />
          <KpiCard label="In progress" value={stats?.inProgress ?? 0} />
          <KpiCard
            label="Awaiting approval"
            value={stats?.awaitingApproval ?? 0}
          />
          {/*
           * Open projects only — sent quotes are out.
           *
           * The figure and the sentence under it come from the same count
           * (`pipelineCount`), so the card cannot say "5 open projects" over
           * a total built from thirteen. That is exactly how the old card
           * read: "Pipeline (net) $529,620 · net investment" was every
           * project the workspace had ever quoted, won and lost included.
           */}
          <KpiCard
            label="Open pipeline (net)"
            value={stats ? fmt.format(stats.pipeline) : "—"}
            sub={
              stats
                ? `${stats.pipelineCount} open project${
                    stats.pipelineCount === 1 ? "" : "s"
                  } · excludes sent`
                : "excludes sent"
            }
          />
        </div>
      )}

      {/* ── Manager View drill-through ──────────────────────────────────── */}
      {hasUrlFilter && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
          <IconFilter className="size-3.5 shrink-0 text-primary" />
          <span className="text-xs text-foreground">
            Filtered from Manager View:{" "}
            <span className="font-medium">
              {[
                flagParam
                  ? (QUALITY_FINDING_LABEL[flagParam] ?? flagParam)
                  : null,
                estimatorParam
                  ? `estimator ${
                      allProjects.find((p) => p.estimatorKey === estimatorParam)
                        ?.estimatorName ?? estimatorParam
                    }`
                  : null,
                statusParam
                  ? `status ${STATUS[statusParam]?.label ?? statusParam}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {filtered.length} project{filtered.length === 1 ? "" : "s"}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto h-7 gap-1 text-xs"
            onClick={() => navigate({ to: "/", search: (s) => ({ q: s.q }) })}
          >
            <IconX className="size-3" />
            Clear
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 text-xs"
            onClick={() => navigate({ to: "/manager" })}
          >
            Back to Manager View
            <IconArrowUpRight className="size-3" />
          </Button>
        </div>
      )}

      {/* ── Drafts (only rendered when the user has some) ─────────────────── */}
      <DraftsCard />
      {/* ── Filter pills + search + export ──────────────────────────────────── */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 flex-wrap">
          {(Object.keys(FILTER_LABELS) as Filter[]).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                filter === f
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-card text-muted-foreground border-border hover:border-primary/40 hover:text-foreground"
              }`}
            >
              {FILTER_LABELS[f]}
            </button>
          ))}
          <div className="relative w-full sm:w-auto sm:ml-auto">
            <IconSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground pointer-events-none" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by name, customer, reference…"
              className="h-8 pl-8 pr-7 text-xs w-full sm:w-64 bg-muted border-transparent focus-visible:border-border focus-visible:bg-card"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <IconX className="size-3.5" />
              </button>
            )}
          </div>
          {!isLoading && allProjects.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 h-8"
              onClick={exportCsv}
            >
              <IconDownload className="size-3.5" />
              Export CSV
            </Button>
          )}
        </div>

        {isLoading ? (
          <Card className="shadow-none overflow-hidden">
            <div className="divide-y">
              {SKELETON_LIST_ROWS.map((rowKey, i) => (
                <div
                  key={rowKey}
                  className="flex items-center gap-4 px-4 py-3.5"
                  style={{ animationDelay: `${i * 40}ms` }}
                >
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                  <Skeleton className="h-3 w-24 hidden sm:block" />
                  <Skeleton className="h-5 w-16 rounded-full" />
                  <Skeleton className="h-4 w-10 text-right" />
                  <Skeleton className="h-4 w-20 text-right" />
                  <Skeleton className="h-5 w-16 rounded-full" />
                  <Skeleton className="h-7 w-14 rounded-md" />
                </div>
              ))}
            </div>
          </Card>
        ) : filtered.length === 0 ? (
          <Card className="shadow-none">
            <CardContent className="py-0">
              <Empty className="border-0 py-16">
                <EmptyMedia variant="icon">
                  <IconFolderOpen className="size-5 text-muted-foreground" />
                </EmptyMedia>
                <EmptyHeader>
                  <EmptyTitle>
                    {q ? "No matching projects" : "No projects yet"}
                  </EmptyTitle>
                  <EmptyDescription>
                    {q
                      ? `No results for "${searchInput}". Try a different search or clear the filter.`
                      : "Create your first LED retrofit quote to get started."}
                  </EmptyDescription>
                </EmptyHeader>
                {/* In the empty state there is nothing else on the page, so a
                    disabled button with a reason is the only thing that
                    explains why this workspace looks empty to them. */}
                {!q && (
                  <Button
                    size="sm"
                    className="gap-1.5"
                    onClick={() => navigate({ to: "/new-quote" })}
                  >
                    <IconPlus className="size-4" />
                    New Project
                  </Button>
                )}
                {q && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setSearchInput("")}
                  >
                    Clear search
                  </Button>
                )}
              </Empty>
            </CardContent>
          </Card>
        ) : (
          <Card className="shadow-none overflow-hidden py-0">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40">
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide">
                      Project
                    </TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide">
                      Reference
                    </TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide">
                      Type
                    </TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-right">
                      Fixtures
                    </TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-right">
                      Net
                    </TableHead>
                    <TableHead className="text-[11px] font-semibold uppercase tracking-wide">
                      Status
                    </TableHead>
                    <TableHead className="sticky right-0 bg-card shadow-[-8px_0_8px_-4px_rgba(0,0,0,0.04)] before:absolute before:inset-0 before:bg-muted/40" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginated.map((p) => (
                    <TableRow
                      key={p.id}
                      className="cursor-pointer hover:bg-muted/30"
                      onClick={() => setSelectedProject(p)}
                    >
                      <TableCell className="whitespace-normal align-top max-w-[420px]">
                        <div>
                          <p className="font-medium text-sm text-foreground">
                            {p.name}
                          </p>
                          <p className="flex items-start gap-1 text-[11px] text-muted-foreground mt-0.5 leading-snug">
                            <IconMapPin className="size-3 shrink-0 mt-0.5" />
                            <span>
                              {p.city}
                              {p.scope ? ` · ${p.scope}` : ""}
                            </span>
                          </p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="font-mono text-xs text-muted-foreground">
                          {p.referenceCode}
                        </span>
                      </TableCell>
                      <TableCell>
                        <TypePill type={p.model} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm">
                        {p.fixtureCount ?? "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-sm font-medium">
                        {p.net > 0 ? fmt.format(p.net) : "—"}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={p.status} />
                      </TableCell>
                      <TableCell className="sticky right-0 bg-card shadow-[-8px_0_8px_-4px_rgba(0,0,0,0.04)]">
                        <div className="flex items-center justify-end gap-1">
                          {/* Straight back to the intake form, without having
                           * to open the quote first. */}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="gap-1 text-xs h-7"
                            title="Reopen the New Project form for this project"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate({
                                to: "/new-quote",
                                search: { project: p.id },
                              });
                            }}
                          >
                            <IconTable className="size-3" />
                            Form
                          </Button>
                          {/* Copy the whole project — its sheet columns,
                           * formulas and line items — as a fresh draft. */}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="gap-1 text-xs h-7"
                            title={`Copy ${p.name} as a new draft`}
                            disabled={copyingId !== null}
                            onClick={(e) => {
                              e.stopPropagation();
                              void copyProject(p);
                            }}
                          >
                            {copyingId === p.id ? (
                              <IconLoader2 className="size-3 animate-spin" />
                            ) : (
                              <IconCopy className="size-3" />
                            )}
                            Copy
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="gap-1 text-xs h-7"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate({
                                to: "/quote/$projectId",
                                params: { projectId: String(p.id) },
                              });
                            }}
                          >
                            View
                            <IconArrowUpRight className="size-3" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                            title={`Delete ${p.name}`}
                            aria-label={`Delete ${p.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteTarget(p);
                            }}
                          >
                            <IconTrash className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Card>
        )}

        {/* Pagination */}
        {!isLoading && totalPages > 1 && (
          <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
            <span>
              {filtered.length} projects · page {currentPage} of {totalPages}
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-border hover:bg-muted disabled:opacity-40 transition-colors"
              >
                ‹ Prev
              </button>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded border border-border hover:bg-muted disabled:opacity-40 transition-colors"
              >
                Next ›
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── Recent audits & files ───────────────────────────────────────────── */}
      {!isLoading && recentFiles.length > 0 && (
        <Card className="shadow-none">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">
              Recent audits &amp; files
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="space-y-1.5">
              {recentFiles.map((f) => (
                <div
                  key={f.id}
                  className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted/40 transition-colors"
                >
                  <IconFile className="size-4 text-muted-foreground shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{f.filename}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {f.projectName ?? "No project"} · {fmtBytes(f.size)}
                    </p>
                  </div>
                  <Badge variant="outline" className="text-[10px] shrink-0">
                    {f.type}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Project modal ──────────────────────────────────────────────────── */}
      <Dialog
        open={!!selectedProject}
        onOpenChange={(open) => {
          if (!open) setSelectedProject(null);
        }}
      >
        {selectedProject && (
          <ProjectModal
            project={selectedProject}
            onClose={() => setSelectedProject(null)}
          />
        )}
      </Dialog>

      {/* ── Delete confirmation for the row action ─────────────────────────── */}
      <Dialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open && !deleteRowMut.isPending) setDeleteTarget(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this project?</DialogTitle>
            <DialogDescription>
              <span className="font-medium text-foreground">
                "{deleteTarget?.name}"
              </span>{" "}
              will be permanently removed, along with its quote, its costing
              lines and every document attached to it. This can't be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleteRowMut.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="gap-1.5"
              disabled={deleteRowMut.isPending}
              onClick={() => {
                if (deleteTarget)
                  deleteRowMut.mutate({
                    id: deleteTarget.id,
                    name: deleteTarget.name,
                  });
              }}
            >
              {deleteRowMut.isPending ? (
                <Spinner className="size-4" />
              ) : (
                <IconTrash className="size-4" />
              )}
              {deleteRowMut.isPending ? "Deleting…" : "Delete project"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Ask Lumen AI ─────────────────────────────────────────────────────
          Same look as the quote page's floating button. The panel beside the
          dashboard is general research with optional project context. */}
      <BodyPortal>
        {chatOpen ? (
          <DashboardLumenChat
            databaseEnabled={caps?.databaseEnabled === true}
            onClose={closeChat}
          />
        ) : (
          <div className="fixed bottom-6 right-6 z-50 print:hidden">
            <div className="group relative">
              <div className="absolute -inset-1.5 rounded-full bg-primary/25 animate-ping pointer-events-none" />
              <button
                type="button"
                onClick={() => setChatOpen(true)}
                aria-label="Ask Lumen AI"
                className="relative size-14 rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 transition-colors flex items-center justify-center"
              >
                <IconMessageCircle className="size-6" />
              </button>
              <span className="pointer-events-none absolute bottom-full right-0 mb-2 whitespace-nowrap rounded-md bg-foreground px-2.5 py-1 text-xs font-medium text-background opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                Ask Lumen AI
              </span>
            </div>
          </div>
        )}
      </BodyPortal>
    </div>
  );
}
