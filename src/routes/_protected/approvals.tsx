import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/spinner";
import {
  IconClipboardCheck,
  IconCheck,
  IconRefresh,
  IconArrowUpRight,
  IconClock,
  IconCircleCheck,
  IconAlertTriangle,
  IconUser,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  listApprovals,
  approveApproval,
  requestChangesApproval,
} from "@/services/db/approvalService";
import type { ApprovalRow } from "@/services/db/approvalService";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_protected/approvals")({
  component: ApprovalsPage,
});

// ---------------------------------------------------------------------------
// Status pill config
// ---------------------------------------------------------------------------

type ApprovalStatus = ApprovalRow["status"];

/** Stable keys for the fixed-length loading skeleton rows. */
const SKELETON_ROWS = ["s1", "s2", "s3", "s4"] as const;

const STATUS_CFG: Record<
  ApprovalStatus,
  {
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    className: string;
  }
> = {
  pending: {
    label: "Pending",
    icon: IconClock,
    className: "bg-amber-50 text-amber-700 border-amber-200",
  },
  approved: {
    label: "Approved",
    icon: IconCircleCheck,
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  changes: {
    label: "Changes requested",
    icon: IconAlertTriangle,
    className: "bg-red-50 text-red-700 border-red-200",
  },
};

function StatusPill({ status }: { status: ApprovalStatus }) {
  const cfg = STATUS_CFG[status];
  const Icon = cfg.icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-none",
        cfg.className,
      )}
    >
      <Icon className="size-3 shrink-0" />
      {cfg.label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Date formatter
// ---------------------------------------------------------------------------

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// ---------------------------------------------------------------------------
// Single approval row with actions
// ---------------------------------------------------------------------------

function ApprovalTableRow({
  row,
  onApprove,
  onRequestChanges,
  approvePending,
  changesPending,
}: {
  row: ApprovalRow;
  onApprove: () => void;
  onRequestChanges: () => void;
  approvePending: boolean;
  changesPending: boolean;
}) {
  const navigate = useNavigate();
  const isPending = row.status === "pending";

  return (
    <TableRow
      className={cn(
        "align-top transition-opacity duration-300",
        !isPending && "opacity-50",
      )}
    >
      {/* Customer / Site */}
      <TableCell className="py-3">
        <p className="font-medium text-sm text-foreground leading-snug">
          {row.customer}
        </p>
        <p className="text-[11px] text-muted-foreground mt-0.5">
          {row.city}, {row.state}
        </p>
        <p className="font-mono text-[10px] text-muted-foreground/70 mt-0.5">
          {row.referenceCode}
        </p>
      </TableCell>

      {/* Quote */}
      <TableCell className="py-3">
        <button
          type="button"
          onClick={() =>
            navigate({
              to: "/quote/$projectId",
              params: { projectId: String(row.projectId) },
            })
          }
          className="font-mono text-xs text-primary hover:underline underline-offset-2 flex items-center gap-1"
        >
          {row.quoteNumber}
          <IconArrowUpRight className="size-3" />
        </button>
      </TableCell>

      {/* Flagged by */}
      <TableCell className="py-3">
        <div className="flex items-center gap-1.5">
          <div className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted">
            <IconUser className="size-3 text-muted-foreground" />
          </div>
          <span className="text-xs text-foreground">{row.flaggedBy}</span>
        </div>
      </TableCell>

      {/* Note */}
      <TableCell className="py-3 max-w-xs">
        <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3">
          {row.note ?? "—"}
        </p>
      </TableCell>

      {/* Flagged date */}
      <TableCell className="py-3 whitespace-nowrap">
        <span className="text-xs text-muted-foreground">
          {fmtDate(row.createdAt)}
        </span>
        {row.resolvedAt && (
          <p className="text-[10px] text-muted-foreground/70 mt-0.5">
            Resolved {fmtDate(row.resolvedAt)}
          </p>
        )}
      </TableCell>

      {/* Status */}
      <TableCell className="py-3">
        <StatusPill status={row.status} />
      </TableCell>

      {/* Actions */}
      <TableCell className="py-3 text-right sticky right-0 bg-card shadow-[-8px_0_8px_-4px_rgba(0,0,0,0.04)]">
        {isPending ? (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-1.5 sm:gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 h-7 text-xs text-red-700 border-red-200 hover:bg-red-50"
              onClick={onRequestChanges}
              disabled={changesPending || approvePending}
            >
              {changesPending ? (
                <Spinner className="size-3.5" />
              ) : (
                <IconRefresh className="size-3.5" />
              )}
              {changesPending ? "Saving…" : "Request changes"}
            </Button>
            <Button
              size="sm"
              className="gap-1.5 h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white border-0"
              onClick={onApprove}
              disabled={approvePending || changesPending}
            >
              {approvePending ? (
                <Spinner className="size-3.5 text-white" />
              ) : (
                <IconCheck className="size-3.5" />
              )}
              {approvePending ? "Approving…" : "Approve"}
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="gap-1 h-7 text-xs text-muted-foreground"
            onClick={() =>
              navigate({
                to: "/quote/$projectId",
                params: { projectId: String(row.projectId) },
              })
            }
          >
            View quote
            <IconArrowUpRight className="size-3" />
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function ApprovalsPage() {
  const { data: caps, isLoading: capsLoading } = useCapabilities();
  const qc = useQueryClient();
  const [confirmApproveId, setConfirmApproveId] = useState<number | null>(null);

  const { data: rows = [], isLoading: rowsLoading } = useQuery({
    queryKey: ["approvals"],
    queryFn: () => listApprovals(),
    enabled: caps?.databaseEnabled === true,
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["approvals"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
  };

  // Track which row is mutating so each row can show its own spinner
  const approveMut = useMutation({
    mutationFn: (id: number) => approveApproval({ data: id }),
    onSuccess: (_, id) => {
      invalidate();
      const row = rows.find((r) => r.id === id);
      toast.success("Approved.", {
        description: row
          ? `${row.quoteNumber} for ${row.projectName} marked approved.`
          : undefined,
      });
    },
    /**
     * The real message. "Please try again" was actively wrong for the most
     * likely failure — not having permission — because trying again never
     * helps, and it made a boundary look like a flaky app.
     */
    onError: (err: Error) =>
      toast.error("Couldn't approve this quote", {
        description: err.message,
        duration: 8000,
      }),
  });

  const changesMut = useMutation({
    mutationFn: (id: number) => requestChangesApproval({ data: id }),
    onSuccess: (_, id) => {
      invalidate();
      const row = rows.find((r) => r.id === id);
      toast.success("Changes requested.", {
        description: row ? `${row.quoteNumber} reverted to draft.` : undefined,
      });
    },
    onError: (err: Error) =>
      toast.error("Couldn't request changes", {
        description: err.message,
        duration: 8000,
      }),
  });

  const isLoading = capsLoading || rowsLoading;

  const confirmRow =
    confirmApproveId != null
      ? rows.find((r) => r.id === confirmApproveId)
      : null;

  // Split into pending / resolved for display
  const pending = rows.filter((r) => r.status === "pending");
  const resolved = rows.filter((r) => r.status !== "pending");

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const { isError } = useQuery({
    queryKey: ["approvals"],
    queryFn: () => listApprovals(),
    enabled: caps?.databaseEnabled === true,
  });
  if (isError)
    return (
      <div className="page-enter flex flex-col items-center justify-center py-24 text-center">
        <IconAlertTriangle className="size-8 text-destructive mb-3" />
        <p className="text-sm font-medium">Failed to load approvals</p>
        <p className="text-xs text-muted-foreground mt-1">
          Refresh the page to try again.
        </p>
      </div>
    );

  return (
    <div className="space-y-8 max-w-screen-xl page-enter">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Approvals
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Review and act on quotes flagged for approval or changes
          </p>
        </div>
        {!isLoading && pending.length > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700">
            <IconClock className="size-3.5" />
            {pending.length} pending
          </span>
        )}
      </div>

      {/* ── Not configured ─────────────────────────────────────────────────── */}
      {!capsLoading && !caps?.databaseEnabled && (
        <Card className="shadow-none">
          <CardContent className="flex flex-col items-center justify-center py-20 text-center">
            <div className="flex size-12 items-center justify-center rounded-xl bg-muted mb-3">
              <IconClipboardCheck className="size-6 text-muted-foreground" />
            </div>
            <p className="text-sm font-medium text-foreground">
              Database not configured
            </p>
          </CardContent>
        </Card>
      )}

      {/* ── Loading ────────────────────────────────────────────────────────── */}
      {isLoading && (
        <Card className="shadow-none overflow-hidden">
          <div className="divide-y">
            {SKELETON_ROWS.map((rowKey) => (
              <div key={rowKey} className="flex items-center gap-4 px-6 py-4">
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-3 w-20" />
                </div>
                <Skeleton className="h-4 w-20 hidden sm:block" />
                <Skeleton className="h-4 w-24 hidden md:block" />
                <Skeleton className="h-4 w-20 hidden md:block" />
                <Skeleton className="h-5 w-16 rounded-full" />
                <div className="flex gap-2">
                  <Skeleton className="h-7 w-28 rounded-md" />
                  <Skeleton className="h-7 w-20 rounded-md" />
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* ── Empty ──────────────────────────────────────────────────────────── */}
      {!isLoading && caps?.databaseEnabled && rows.length === 0 && (
        <Card className="shadow-none">
          <CardContent className="flex flex-col items-center justify-center py-20 text-center">
            <div className="flex size-12 items-center justify-center rounded-xl bg-muted mb-3">
              <IconClipboardCheck className="size-6 text-muted-foreground" />
            </div>
            <p className="text-sm font-medium text-foreground">
              No approvals yet
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              When an estimator flags a quote for review it will appear here.
            </p>
          </CardContent>
        </Card>
      )}

      {/* ── Pending table ──────────────────────────────────────────────────── */}
      {!isLoading && pending.length > 0 && (
        <Card className="shadow-none overflow-hidden">
          <CardHeader className="py-4 px-6 border-b bg-amber-50/60">
            <div className="flex items-center gap-2">
              <IconClock className="size-4 text-amber-600" />
              <CardTitle className="text-sm font-semibold text-amber-800">
                Pending review
              </CardTitle>
              <span className="ml-auto rounded-full bg-amber-100 border border-amber-200 px-2 py-0.5 text-[11px] font-bold text-amber-700">
                {pending.length}
              </span>
            </div>
          </CardHeader>
          <ApprovalTable
            rows={pending}
            approveMut={approveMut}
            changesMut={changesMut}
            onRequestApprove={(id) => setConfirmApproveId(id)}
          />
        </Card>
      )}

      {/* ── Resolved table ─────────────────────────────────────────────────── */}
      {!isLoading && resolved.length > 0 && (
        <Card className="shadow-none overflow-hidden">
          <CardHeader className="py-4 px-6 border-b">
            <div className="flex items-center gap-2">
              <IconCircleCheck className="size-4 text-muted-foreground" />
              <CardTitle className="text-sm font-semibold text-muted-foreground">
                Resolved
              </CardTitle>
              <span className="ml-auto rounded-full bg-muted border border-border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                {resolved.length}
              </span>
            </div>
          </CardHeader>
          <ApprovalTable
            rows={resolved}
            approveMut={approveMut}
            changesMut={changesMut}
            onRequestApprove={(id) => setConfirmApproveId(id)}
          />
        </Card>
      )}

      {/* ── Approval confirm dialog ─────────────────────────────────────────── */}
      <Dialog
        open={!!confirmApproveId}
        onOpenChange={(open) => {
          if (!open) setConfirmApproveId(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Approve quote?</DialogTitle>
            <DialogDescription>
              {confirmRow
                ? `This will mark ${confirmRow.quoteNumber} for ${confirmRow.projectName} as approved and ready to send.`
                : "Confirm approval."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 mt-2">
            <Button variant="outline" onClick={() => setConfirmApproveId(null)}>
              Cancel
            </Button>
            <Button
              className="gap-1.5"
              disabled={approveMut.isPending}
              onClick={() => {
                if (confirmApproveId != null) {
                  approveMut.mutate(confirmApproveId, {
                    onSuccess: () => setConfirmApproveId(null),
                  });
                }
              }}
            >
              {approveMut.isPending ? (
                <Spinner className="size-4" />
              ) : (
                <IconCircleCheck className="size-4" />
              )}
              {approveMut.isPending
                ? "Approving…"
                : "Approve & mark ready to send"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared table body (used for both pending + resolved sections)
// ---------------------------------------------------------------------------

function ApprovalTable({
  rows,
  approveMut,
  changesMut,
  onRequestApprove,
}: {
  rows: ApprovalRow[];
  approveMut: ReturnType<typeof useMutation<unknown, unknown, number>>;
  changesMut: ReturnType<typeof useMutation<unknown, unknown, number>>;
  onRequestApprove: (id: number) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/30">
            <TableHead className="text-[11px] font-semibold uppercase tracking-wide py-2 w-56">
              Project
            </TableHead>
            <TableHead className="text-[11px] font-semibold uppercase tracking-wide py-2">
              Quote
            </TableHead>
            <TableHead className="text-[11px] font-semibold uppercase tracking-wide py-2">
              Flagged by
            </TableHead>
            <TableHead className="text-[11px] font-semibold uppercase tracking-wide py-2">
              Note
            </TableHead>
            <TableHead className="text-[11px] font-semibold uppercase tracking-wide py-2 whitespace-nowrap">
              Flagged date
            </TableHead>
            <TableHead className="text-[11px] font-semibold uppercase tracking-wide py-2">
              Status
            </TableHead>
            <TableHead className="py-2 sticky right-0 bg-card shadow-[-8px_0_8px_-4px_rgba(0,0,0,0.04)]" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <ApprovalTableRow
              key={row.id}
              row={row}
              onApprove={() => onRequestApprove(row.id)}
              onRequestChanges={() => changesMut.mutate(row.id)}
              approvePending={
                approveMut.isPending && approveMut.variables === row.id
              }
              changesPending={
                changesMut.isPending && changesMut.variables === row.id
              }
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
