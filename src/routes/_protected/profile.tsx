/**
 * src/routes/_protected/profile.tsx
 *
 * Your own account, and the workspace danger zone.
 *
 * ## There is no password form here, deliberately
 *
 * This page used to change your password, because the app briefly owned
 * sign-in. It doesn't: your account and your password live in your AiSquared
 * workspace, which is also the only thing that decides whether you can open
 * this app. Offering a password form here would either write a second
 * credential nobody expects, or — as the earlier version did against
 * `PUT /api/v1/users/me`, which answers 404 to an app token — fail silently.
 * A link to where the change actually happens is worth more than a form that
 * can't complete.
 *
 * ## Reset workspace
 *
 * It `TRUNCATE`s the project tables, so it is behind a typed confirmation and
 * re-checked in `@/services/db/resetService` — a server function is reachable
 * without the button.
 */

import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import {
  IconUser,
  IconMail,
  IconAlertTriangle,
  IconRefresh,
  IconKey,
  IconLogout,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useNavigate } from "@tanstack/react-router";
import { useViewer } from "@/hooks/useViewer";
import { signOut } from "@/services/viewerService";
import { resetWorkspace } from "@/services/db/resetService";

export const Route = createFileRoute("/_protected/profile")({
  component: ProfilePage,
});

const RESET_CONFIRM_WORD = "RESET";

function ProfilePage() {
  const { data: viewer, isLoading } = useViewer();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const name = viewer?.name ?? "—";
  const email = viewer?.email ?? "—";
  const initials =
    name !== "—"
      ? name
          .split(" ")
          .filter(Boolean)
          .map((n: string) => n[0])
          .join("")
          .toUpperCase()
          .slice(0, 2)
      : "?";

  // ── Reset workspace ────────────────────────────────────────────────────────
  const [resetOpen, setResetOpen] = useState(false);
  const [resetInput, setResetInput] = useState("");

  const resetMut = useMutation({
    mutationFn: () => resetWorkspace(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["pricing-settings"] });
      setResetOpen(false);
      setResetInput("");
      toast.success("Workspace reset", {
        description:
          "All projects and quotes have been deleted. Pricing settings restored to defaults.",
      });
    },
    // The real message, not "Please try again": a boundary dressed up as a
    // glitch is what makes people press a button a second time.
    onError: (err: Error) =>
      toast.error("Reset failed", { description: err.message }),
  });

  const signOutMut = useMutation({
    mutationFn: () => signOut(),
    onSettled: () => {
      qc.clear();
      void navigate({ to: "/sign-in" });
    },
  });

  return (
    <div className="max-w-2xl space-y-8 page-enter">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">My profile</h1>
        <p className="text-sm text-muted-foreground mt-1">
          The workspace account you're signed in with
        </p>
      </div>

      {/* Account info card */}
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <IconUser className="size-4" />
            Account information
          </CardTitle>
          <CardDescription>
            Signed in through your AiSquared workspace
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-10 w-3/4" />
            </div>
          ) : (
            <div className="flex items-start gap-5">
              <div className="flex size-14 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary font-bold text-lg select-none">
                {initials}
              </div>

              <div className="flex-1 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <p className="text-[11px] text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                      <IconUser className="size-3" />
                      Full name
                    </p>
                    <p className="text-sm font-medium">{name}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-[11px] text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                      <IconMail className="size-3" />
                      Email
                    </p>
                    <p className="text-sm font-medium break-all">{email}</p>
                  </div>
                </div>

                <Alert>
                  <IconKey />
                  <AlertDescription>
                    Your name, email and password are managed in your AiSquared
                    workspace, not here. Everyone in the workspace can use this
                    app; to add or remove someone, change them there.
                  </AlertDescription>
                </Alert>

                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={signOutMut.isPending}
                  onClick={() => signOutMut.mutate()}
                >
                  <IconLogout className="size-3.5" />
                  {signOutMut.isPending ? "Signing out…" : "Sign out"}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Danger zone */}
      <Card className="shadow-none border-destructive/30">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2 text-destructive">
            <IconAlertTriangle className="size-4" />
            Danger zone
          </CardTitle>
          <CardDescription>
            Irreversible actions that affect the entire workspace
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-start justify-between gap-6">
            <div className="space-y-1">
              <p className="text-sm font-medium">Reset workspace</p>
              <p className="text-xs text-muted-foreground">
                Permanently deletes all projects, quotes, line items, and files,
                and restores pricing settings to factory defaults. This cannot
                be undone.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive hover:text-destructive-foreground gap-1.5"
              onClick={() => {
                setResetInput("");
                setResetOpen(true);
              }}
            >
              <IconRefresh className="size-3.5" />
              Reset workspace
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Reset confirm dialog */}
      <Dialog
        open={resetOpen}
        onOpenChange={(v) => {
          setResetOpen(v);
          setResetInput("");
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <IconAlertTriangle className="size-4" />
              Reset workspace?
            </DialogTitle>
            <DialogDescription>
              This will permanently delete{" "}
              <strong>all projects, quotes, line items, and files</strong> and
              reset pricing settings to defaults. There is no undo.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Type{" "}
              <span className="font-mono font-bold text-foreground">
                {RESET_CONFIRM_WORD}
              </span>{" "}
              to confirm
            </p>
            <Input
              value={resetInput}
              onChange={(e) => setResetInput(e.target.value.toUpperCase())}
              placeholder={RESET_CONFIRM_WORD}
              className="font-mono"
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setResetOpen(false)}
              disabled={resetMut.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={resetInput !== RESET_CONFIRM_WORD || resetMut.isPending}
              onClick={() => resetMut.mutate()}
              className="gap-1.5"
            >
              <IconRefresh className="size-3.5" />
              {resetMut.isPending ? "Resetting…" : "Reset everything"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
