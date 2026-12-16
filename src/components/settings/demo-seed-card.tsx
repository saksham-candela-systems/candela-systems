/**
 * src/components/settings/demo-seed-card.tsx
 *
 * "Demo data" — the Settings card that fills a workspace with a plausible
 * estimating business.
 *
 * ## One button, then a list of what to put in
 *
 * Seeding used to be a single all-or-nothing action behind an environment
 * flag. Both went: the flag meant the card did not exist where it was most
 * wanted, and all-or-nothing is the wrong shape for what people actually ask
 * for — "give me something in the approvals queue" is a far more common
 * request than "rebuild the entire workspace". So: press Seed demo data, tick
 * the pieces you want, confirm.
 *
 * The list is built from `DEMO_SEED_PART_OPTIONS`, which is derived from the
 * fixtures, so the dialog cannot offer three drafts and create two.
 *
 * ## Where the friction is, and where it deliberately is not
 *
 * Adding data to an empty workspace is reversible — every id is recorded and
 * "Remove demo data" takes exactly those rows back out — so it asks once and
 * runs. Clearing the workspace first is not reversible, so that one option is
 * off by default, styled as the destructive thing it is, and still requires
 * typing DEMO, matching the factory reset on the profile page.
 *
 * ## Things that depend on a project say so
 *
 * Approvals, versions, chat, staged changes and the audit trail are all keyed
 * by quote. When "Projects and quotes" is unticked they grey out rather than
 * silently seeding nothing, which is the same rule `normaliseDemoSeedParts`
 * enforces on the server.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconDatabaseSmile,
  IconInfoCircle,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  ALL_DEMO_SEED_PARTS,
  DEMO_SEED_PART_OPTIONS,
  anyDemoSeedPart,
  normaliseDemoSeedParts,
  type DemoSeedParts,
} from "@/lib/demoWorkspace";
import {
  getDemoStatus,
  removeDemoData,
  seedDemoWorkspace,
} from "@/services/db/demoSeedService";

const DEMO_STATUS_KEY = ["demo-seed-status"];
const CONFIRM_WORD = "DEMO";

/** The real message, not "please try again" — same rule as the reset dialog. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function DemoSeedCard() {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();

  const [seedOpen, setSeedOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [parts, setParts] = useState<DemoSeedParts>(ALL_DEMO_SEED_PARTS);
  const [clearFirst, setClearFirst] = useState(false);
  const [confirmText, setConfirmText] = useState("");

  const { data: status, isLoading } = useQuery({
    queryKey: DEMO_STATUS_KEY,
    queryFn: () => getDemoStatus(),
    enabled: caps?.databaseEnabled === true,
    staleTime: 0,
  });

  /**
   * Everything the demo touches, invalidated together.
   *
   * Seeding writes projects, quotes, approvals, drafts and the pricing
   * settings; leaving any of those caches in place means Settings reports a
   * seeded workspace while the projects list still shows an empty one.
   */
  const invalidateEverything = () => {
    for (const key of [
      DEMO_STATUS_KEY,
      ["projects"],
      ["dashboard"],
      ["drafts"],
      ["approvals"],
      ["pricing-settings"],
      ["manager-report"],
      ["files"],
      ["quote-page"],
    ]) {
      qc.invalidateQueries({ queryKey: key });
    }
  };

  const seed = useMutation({
    mutationFn: (input: { mode: "add" | "replace"; parts: DemoSeedParts }) =>
      seedDemoWorkspace({ data: input }),
    onSuccess: (result) => {
      invalidateEverything();
      closeAll();
      toast.success("Demo data added", {
        description: describeCreated(result.created),
        duration: 10_000,
      });
    },
    onError: (err: Error) =>
      toast.error("Couldn't seed the demo", {
        description: errorMessage(err),
        duration: 10_000,
      }),
  });

  const remove = useMutation({
    mutationFn: () => removeDemoData(),
    onSuccess: (result) => {
      invalidateEverything();
      closeAll();
      if (result.failures.length > 0) {
        toast.warning("Some demo projects are still here", {
          description: `${result.projectsDeleted} removed, ${result.failures.length} couldn't be: ${result.failures[0].message} Press Remove again to retry.`,
          duration: 15_000,
        });
        return;
      }
      toast.success("Demo data removed", {
        description: `${result.projectsDeleted} projects and ${result.draftsDeleted} drafts deleted.`,
      });
    },
    onError: (err: Error) =>
      toast.error("Couldn't remove the demo data", {
        description: errorMessage(err),
        duration: 10_000,
      }),
  });

  const busy = seed.isPending || remove.isPending;

  function openSeed() {
    setParts(ALL_DEMO_SEED_PARTS);
    setClearFirst(false);
    setConfirmText("");
    setSeedOpen(true);
  }
  function closeAll() {
    if (busy) return;
    setSeedOpen(false);
    setRemoveOpen(false);
    setConfirmText("");
  }

  // Nothing to seed into without a database, and nothing to say about it
  // either — the rest of Settings already explains that.
  if (caps?.databaseEnabled !== true) return null;

  /**
   * The projects themselves cannot be added on top of an existing workspace,
   * so the option is only live once the reset has been accepted. Everything
   * that hangs off a project follows it.
   */
  const projectsAvailable = status?.canAdd === true || clearFirst;
  const chosen = normaliseDemoSeedParts({
    ...parts,
    projects: parts.projects && projectsAvailable,
  });
  const nothingChosen = !anyDemoSeedPart(chosen);
  const confirmBlocked =
    busy || nothingChosen || (clearFirst && confirmText !== CONFIRM_WORD);

  return (
    <>
      <Card className="shadow-none border-dashed">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <IconDatabaseSmile className="size-4" />
            Demo data
          </CardTitle>
          <CardDescription>
            Fills this workspace with a worked example of an estimating
            business, so every part of the app has something real to show. Pick
            which pieces you want — and take them all back out again whenever
            you like.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5">
          <div className="flex items-start gap-2.5 rounded-lg border bg-muted/40 p-3">
            <IconInfoCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">
              The demo projects are ordinary projects — no “DEMO” on the
              reference codes, because that prints at the top of the customer's
              quote. A demo company's details and rates can be seeded too, but{" "}
              <strong className="text-foreground">no logo</strong>: upload one
              in Company Identity above if you want it on the quotes.
            </p>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border bg-muted/40 p-3">
            <IconInfoCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">
              Every customer, contact, site and estimator in the demo is
              invented, and every demo email address and phone number is a
              reserved one that cannot reach anybody — so sending a demo quote
              is safe. Seeded{" "}
              <strong className="text-foreground">before</strong> this change?
              The old names are already in this workspace's data:{" "}
              <strong className="text-foreground">Remove demo data</strong> and
              seed again to replace them.
            </p>
          </div>

          <Separator />

          {/* Current state */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-muted-foreground">
            <span>
              This workspace holds{" "}
              <strong className="text-foreground">
                {status?.projectCount ?? "…"}
              </strong>{" "}
              projects and{" "}
              <strong className="text-foreground">
                {status?.draftCount ?? "…"}
              </strong>{" "}
              drafts.
            </span>
            {status?.seeded && (
              <span>
                <strong className="text-foreground">
                  {status.demoProjectCount}
                </strong>{" "}
                of them came from a demo seed.
              </span>
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              className="gap-1.5"
              disabled={busy || isLoading}
              onClick={openSeed}
            >
              <IconSparkles className="size-3.5" />
              Seed demo data
            </Button>

            {status?.seeded && (
              <Button
                size="sm"
                variant="ghost"
                className="gap-1.5 text-muted-foreground"
                disabled={busy}
                onClick={() => setRemoveOpen(true)}
              >
                <IconTrash className="size-3.5" />
                Remove demo data
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* ── Pick what to seed ──────────────────────────────────────────── */}
      <Dialog
        open={seedOpen}
        onOpenChange={(open) => {
          if (!open) closeAll();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>What should we put in?</DialogTitle>
            <DialogDescription>
              Everything is selected to start with. Untick anything you don't
              want — you can come back and add the rest later.
            </DialogDescription>
          </DialogHeader>

          <div className="-mx-1 max-h-[45vh] space-y-1 overflow-y-auto px-1">
            {DEMO_SEED_PART_OPTIONS.map((option) => {
              const blocked =
                (option.key === "projects" && !projectsAvailable) ||
                (option.needsProjects && !chosen.projects);
              return (
                <label
                  key={option.key}
                  htmlFor={`demo-part-${option.key}`}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border border-transparent p-2.5 transition-colors hover:bg-muted/60",
                    blocked &&
                      "cursor-not-allowed opacity-50 hover:bg-transparent",
                  )}
                >
                  <Checkbox
                    id={`demo-part-${option.key}`}
                    className="mt-0.5"
                    checked={chosen[option.key]}
                    disabled={blocked}
                    onCheckedChange={(checked) =>
                      setParts((current) => ({
                        ...current,
                        [option.key]: checked === true,
                      }))
                    }
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="flex items-center gap-2 text-sm font-medium leading-none">
                      {/*
                       * The id matters: the checkbox points its
                       * `aria-labelledby` at `<id>-label`, so this span alone
                       * is the control's name. Without it the name becomes
                       * the whole row — title, count and description read out
                       * twice — which is what a wrapping <label> does.
                       */}
                      <span id={`demo-part-${option.key}-label`}>
                        {option.label}
                      </span>
                      {option.count !== null && (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
                          {option.count}
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {option.description}
                    </span>
                    {option.key === "projects" && !projectsAvailable && (
                      <span className="block text-xs text-destructive">
                        This workspace already has projects in it. Tick “Clear
                        the workspace first” below to replace them.
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>

          <Separator />

          {/* The one destructive option, kept apart from the rest. */}
          <label
            htmlFor="demo-clear-first"
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-lg border p-2.5 transition-colors",
              clearFirst
                ? "border-destructive/50 bg-destructive/5"
                : "hover:bg-muted/60",
            )}
          >
            <Checkbox
              id="demo-clear-first"
              className="mt-0.5"
              checked={clearFirst}
              onCheckedChange={(checked) => {
                setClearFirst(checked === true);
                setConfirmText("");
              }}
            />
            <span className="min-w-0 space-y-0.5">
              <span className="flex items-center gap-1.5 text-sm font-medium leading-none">
                <IconAlertTriangle className="size-3.5 text-destructive" />
                <span id="demo-clear-first-label">
                  Clear the workspace first
                </span>
              </span>
              <span className="block text-xs text-muted-foreground">
                Runs the factory reset before seeding — permanently deletes all{" "}
                {status?.projectCount ?? 0} projects, their quotes, line items,
                files and drafts. There is no undo.
              </span>
            </span>
          </label>

          {clearFirst && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                Type{" "}
                <span className="font-mono font-bold text-foreground">
                  {CONFIRM_WORD}
                </span>{" "}
                to confirm
              </p>
              <Input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value.toUpperCase())}
                placeholder={CONFIRM_WORD}
                className="font-mono"
                autoComplete="off"
              />
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={closeAll} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant={clearFirst ? "destructive" : "default"}
              disabled={confirmBlocked}
              onClick={() =>
                seed.mutate({
                  mode: clearFirst ? "replace" : "add",
                  parts: chosen,
                })
              }
            >
              {busy
                ? "Working…"
                : clearFirst
                  ? "Reset and seed"
                  : "Seed demo data"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Remove ─────────────────────────────────────────────────────── */}
      <Dialog
        open={removeOpen}
        onOpenChange={(open) => {
          if (!open) closeAll();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IconAlertTriangle className="size-4 text-destructive" />
              Remove the demo data?
            </DialogTitle>
            <DialogDescription>
              This deletes the{" "}
              <strong>{status?.demoProjectCount ?? 0} projects</strong> and{" "}
              <strong>{status?.demoDraftCount ?? 0} drafts</strong> that were
              created by seeding, and everything attached to them. Anything you
              made yourself is left alone. There is no undo.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={closeAll} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => remove.mutate()}
            >
              {busy ? "Working…" : "Remove demo data"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The toast line: only the pieces that actually produced something. */
function describeCreated(created: {
  projects: number;
  drafts: number;
  approvals: number;
  snapshots: number;
  chatMessages: number;
  auditEntries: number;
}): string {
  const bits = (
    [
      [created.projects, "projects"],
      [created.drafts, "drafts"],
      [created.approvals, "approvals"],
      [created.snapshots, "saved versions"],
      [created.chatMessages, "chat messages"],
      [created.auditEntries, "logged changes"],
    ] as [number, string][]
  )
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`);

  if (bits.length === 0) {
    return "Company details and rates updated. Upload a logo in Settings if you want one on the quotes.";
  }
  return `${bits.join(", ")}. Upload a logo in Settings if you want one on the quotes.`;
}
