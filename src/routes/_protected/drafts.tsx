import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  IconAlertTriangle,
  IconFileDescription,
  IconPlus,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { DraftRows, useDrafts } from "@/components/drafts/draft-list";

export const Route = createFileRoute("/_protected/drafts")({
  component: DraftsPage,
});

function DraftsPage() {
  const navigate = useNavigate();
  const {
    drafts,
    isLoading,
    isError,
    databaseEnabled,
    pendingDeleteId,
    isDeleting,
    deleteDraft,
  } = useDrafts();

  return (
    <div className="space-y-6 max-w-screen-xl page-enter">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Drafts</h1>
          <p className="text-sm text-muted-foreground">
            Projects that have been started but not created yet. Everyone in the
            workspace can see and continue them.
          </p>
        </div>
        <Button
          className="gap-1.5"
          onClick={() => navigate({ to: "/new-quote" })}
        >
          <IconPlus className="size-4" />
          New Project
        </Button>
      </div>

      {databaseEnabled === false ? (
        <Card>
          <CardContent className="py-10">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconAlertTriangle className="size-5" />
                </EmptyMedia>
                <EmptyTitle>Drafts aren't available</EmptyTitle>
                <EmptyDescription>
                  The database isn't configured for this app yet, so drafts
                  can't be saved or listed.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </CardContent>
        </Card>
      ) : isError ? (
        <Card>
          <CardContent className="py-10">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconAlertTriangle className="size-5" />
                </EmptyMedia>
                <EmptyTitle>Couldn't load drafts</EmptyTitle>
                <EmptyDescription>
                  Something went wrong fetching them. Refresh the page to try
                  again.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </CardContent>
        </Card>
      ) : isLoading ? (
        <Card>
          <CardHeader className="pb-3">
            <Skeleton className="h-5 w-32" />
          </CardHeader>
          <CardContent className="space-y-3 pt-0">
            {["a", "b", "c"].map((k) => (
              <Skeleton key={k} className="h-12 w-full rounded-md" />
            ))}
          </CardContent>
        </Card>
      ) : !drafts || drafts.length === 0 ? (
        <Card>
          <CardContent className="py-10">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <IconFileDescription className="size-5" />
                </EmptyMedia>
                <EmptyTitle>No drafts yet</EmptyTitle>
                <EmptyDescription>
                  Start filling in a new project and it's saved here
                  automatically — you can also press "Save Draft" at any point
                  and finish it later.
                </EmptyDescription>
              </EmptyHeader>
              <Button
                className="gap-1.5"
                onClick={() => navigate({ to: "/new-quote" })}
              >
                <IconPlus className="size-4" />
                Start a project
              </Button>
            </Empty>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <div className="flex size-8 items-center justify-center rounded-md bg-amber-500/10 text-amber-600">
                <IconFileDescription className="size-4" />
              </div>
              <div>
                <CardTitle className="text-base">Unfinished projects</CardTitle>
                <CardDescription>
                  Pick up any of these exactly where they were left off — every
                  field, the costing grid and any attached files are kept.
                </CardDescription>
              </div>
              <Badge variant="secondary" className="ml-auto">
                {drafts.length}
              </Badge>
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
      )}
    </div>
  );
}
