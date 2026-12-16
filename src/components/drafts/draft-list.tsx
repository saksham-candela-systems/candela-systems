/**
 * src/components/drafts/draft-list.tsx
 *
 * Shared pieces for showing unfinished New Project forms (drafts).
 *
 * Used by BOTH the Drafts page (`/drafts`, sidebar) and the compact Drafts card
 * on the Projects home page, so the two can never drift apart — the row layout,
 * the wording and the delete behaviour live here once.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { IconArrowUpRight, IconLoader2, IconTrash } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  deleteDraft,
  listDrafts,
  type DraftSummary,
} from "@/services/db/draftService";

/** Query key for the signed-in user's drafts. Invalidate after any change. */
export const DRAFTS_QUERY_KEY = ["project-drafts"] as const;

/** "3 min ago" / "2 days ago" — a draft's last-saved time. */
export function fmtAgo(value: Date | string): string {
  const at = value instanceof Date ? value : new Date(value);
  const mins = Math.max(0, Math.round((Date.now() - at.getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs > 1 ? "s" : ""} ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days} day${days > 1 ? "s" : ""} ago`;
  return at.toLocaleDateString();
}

/** Loads the user's drafts and exposes a delete action. */
export function useDrafts() {
  const queryClient = useQueryClient();
  const { data: caps } = useCapabilities();
  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);

  const query = useQuery({
    queryKey: DRAFTS_QUERY_KEY,
    queryFn: () => listDrafts(),
    enabled: caps?.databaseEnabled === true,
    // The app sets a global 5-minute `staleTime` (see src/router.tsx), which is
    // wrong for this list: a draft saved on /new-quote would not appear here
    // until that window expired, so the user sees "no drafts" right after
    // saving one. Drafts change while the user works, so always re-fetch.
    staleTime: 0,
    refetchOnMount: "always",
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteDraft({ data: { id } }),
    onSuccess: () => {
      toast.success("Draft deleted.");
      queryClient.invalidateQueries({ queryKey: DRAFTS_QUERY_KEY });
    },
    onError: () => toast.error("Couldn't delete that draft."),
    onSettled: () => setPendingDeleteId(null),
  });

  return {
    drafts: query.data?.drafts,
    isLoading: query.isLoading,
    isError: query.isError,
    databaseEnabled: caps?.databaseEnabled,
    pendingDeleteId,
    deleteDraft: (id: number) => {
      setPendingDeleteId(id);
      remove.mutate(id);
    },
    isDeleting: remove.isPending,
  };
}

/** One-line summary under a draft's title. */
function draftMeta(d: DraftSummary): string {
  return [
    d.customer && d.customer !== d.title ? d.customer : null,
    // Every workspace member sees every draft, so whose it is has to be on
    // the row — you are often continuing somebody else's.
    d.isOwn ? null : `by ${d.ownerName?.trim() || "another estimator"}`,
    `${d.lineItemCount} fixture row${d.lineItemCount === 1 ? "" : "s"}`,
    d.attachmentCount > 0
      ? `${d.attachmentCount} file${d.attachmentCount === 1 ? "" : "s"}`
      : null,
    `saved ${fmtAgo(d.updatedAt)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function DraftRows({
  drafts,
  pendingDeleteId,
  isDeleting,
  onDelete,
}: {
  drafts: DraftSummary[];
  pendingDeleteId: number | null;
  isDeleting: boolean;
  onDelete: (id: number) => void;
}) {
  const navigate = useNavigate();

  return (
    <ul className="divide-y">
      {drafts.map((d) => {
        const busy = isDeleting && pendingDeleteId === d.id;
        return (
          <li
            key={d.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{d.title}</p>
              <p className="text-xs text-muted-foreground">{draftMeta(d)}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() =>
                navigate({ to: "/new-quote", search: { draft: d.id } })
              }
            >
              Continue
              <IconArrowUpRight className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={`Delete draft ${d.title}`}
              disabled={busy}
              onClick={() => onDelete(d.id)}
            >
              {busy ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconTrash className="size-4 text-muted-foreground hover:text-destructive" />
              )}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
