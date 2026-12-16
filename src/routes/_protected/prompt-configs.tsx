import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import {
  IconBraces,
  IconDeviceFloppy,
  IconRefresh,
  IconAlertTriangle,
  IconCircleCheck,
  IconChevronRight,
  IconCpu,
  IconHash,
  IconToggleLeft,
  IconToggleRight,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  listPromptConfigs,
  updatePromptConfig,
  resetPromptToDefault,
  checkPromptAdminAccess,
} from "@/services/db/promptConfigService";
import type { PromptConfig } from "@/server/db/schema";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_protected/prompt-configs")({
  // Restricted page — these prompts carry pricing rules, wattage tables and
  // the company's own estimating logic, so they must never reach an ordinary
  // user. AiSquared staff only: the one place in this app where being a
  // signed-in workspace member is not enough. Checked server-side (auth
  // cookie -> platform email -> domain), never trusting the client, before
  // the page or its data load.
  beforeLoad: async () => {
    const access = await checkPromptAdminAccess().catch(() => ({
      allowed: false,
    }));
    if (!access.allowed) {
      throw redirect({ to: "/" });
    }
  },
  component: PromptConfigsPage,
});

// ─── label map ───────────────────────────────────────────────────────────────

const KEY_LABELS: Record<string, { color: string; stage: string }> = {
  audit_parser: {
    color: "bg-blue-500/10 text-blue-700 border-blue-200",
    stage: "File Upload",
  },
  lumen_chat: {
    color: "bg-violet-500/10 text-violet-700 border-violet-200",
    stage: "Quote Chat",
  },
  lumen_proposer: {
    color: "bg-amber-500/10 text-amber-700 border-amber-200",
    stage: "Lumen AI",
  },
  quote_content: {
    color: "bg-emerald-500/10 text-emerald-700 border-emerald-200",
    stage: "New Quote",
  },
};

// ─── page ─────────────────────────────────────────────────────────────────────

function PromptConfigsPage() {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();

  const { data: prompts, isLoading } = useQuery({
    queryKey: ["prompt-configs"],
    queryFn: () => listPromptConfigs(),
    enabled: caps?.databaseEnabled === true,
  });

  const [selected, setSelected] = useState<PromptConfig | null>(null);
  const [resetOpen, setResetOpen] = useState(false);

  // Select first prompt by default once loaded
  useEffect(() => {
    if (prompts && prompts.length > 0 && !selected) {
      setSelected(prompts[0]);
    }
  }, [prompts, selected]);

  /**
   * Keep the open prompt in sync after a mutation refetches the list.
   *
   * Keyed on the selected id rather than the selected object, and it only
   * writes when the row actually differs — depending on the object itself
   * would re-run this on the state it just set.
   */
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId == null || !prompts) return;
    const fresh = prompts.find((p) => p.id === selectedId);
    if (fresh) setSelected((cur) => (cur === fresh ? cur : fresh));
  }, [prompts, selectedId]);

  const invalidate = () =>
    qc.invalidateQueries({ queryKey: ["prompt-configs"] });

  const resetMut = useMutation({
    mutationFn: (id: number) => resetPromptToDefault({ data: id }),
    onSuccess: () => {
      invalidate();
      setResetOpen(false);
      toast.success("Prompt reset to default.");
    },
    onError: () => toast.error("Reset failed."),
  });

  if (!caps?.databaseEnabled) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground text-sm">
        Database not configured.
      </div>
    );
  }

  return (
    <div className="space-y-6 page-enter">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Prompt Configuration
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            The instructions the AI follows when it reads an audit file, answers
            questions about a quote, or writes quote wording. This is where your
            own estimating rules go. Changes take effect immediately — no
            redeploy needed.
          </p>
          <p className="text-xs text-muted-foreground mt-1.5">
            Only AiSquared staff can open this page.
          </p>
        </div>
      </div>

      {/* The one thing that is genuinely surprising about editing a prompt. */}
      {(prompts ?? []).some((p) => p.isCustomized) && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3">
          <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div className="space-y-0.5">
            <p className="text-sm font-medium">
              Edited prompts stop receiving product updates
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Once you save your own wording for a prompt, later improvements we
              ship to it are no longer applied — your version is kept exactly as
              written. Use{" "}
              <span className="font-medium text-foreground">
                Reset to default
              </span>{" "}
              to hand a prompt back and start receiving updates again.
            </p>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-[280px_1fr] gap-6">
          <div className="space-y-2">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-20 w-full rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-[600px] w-full rounded-lg" />
        </div>
      ) : (
        <div className="grid grid-cols-[280px_1fr] gap-6 items-start">
          {/* Left: prompt list */}
          <div className="space-y-1.5">
            {(prompts ?? []).map((p) => {
              const meta = KEY_LABELS[p.key] ?? {
                color: "bg-muted text-foreground border-border",
                stage: p.key,
              };
              const isSelected = selected?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelected(p)}
                  className={cn(
                    "w-full text-left rounded-lg border px-4 py-3 transition-colors",
                    isSelected
                      ? "bg-primary/5 border-primary/30 shadow-sm"
                      : "bg-card border-border hover:bg-muted/60",
                  )}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-sm font-medium truncate">
                      {p.name}
                    </span>
                    {isSelected && (
                      <IconChevronRight className="size-3.5 shrink-0 text-primary" />
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "text-[10px] font-medium px-1.5 py-0.5 rounded border",
                        meta.color,
                      )}
                    >
                      {meta.stage}
                    </span>
                    {p.isCustomized && (
                      <span
                        className="text-[10px] font-medium text-amber-700"
                        title="Edited here — no longer receives product updates"
                      >
                        edited
                      </span>
                    )}
                    {!p.isActive && (
                      <span className="text-[10px] text-muted-foreground">
                        disabled
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: editor */}
          {selected ? (
            <PromptEditor
              key={selected.id}
              prompt={selected}
              onSaved={invalidate}
              onReset={() => setResetOpen(true)}
            />
          ) : (
            <div className="flex items-center justify-center h-64 text-muted-foreground text-sm border rounded-lg bg-muted/30">
              Select a prompt to edit
            </div>
          )}
        </div>
      )}

      {/* Reset confirm */}
      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <IconAlertTriangle className="size-4" />
              Reset to default?
            </DialogTitle>
            <DialogDescription>
              This will overwrite your current edits to{" "}
              <strong>{selected?.name}</strong> with the original built-in
              prompt. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={resetMut.isPending}
              onClick={() => selected && resetMut.mutate(selected.id)}
              className="gap-1.5"
            >
              <IconRefresh className="size-3.5" />
              {resetMut.isPending ? "Resetting…" : "Reset to default"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Editor panel ─────────────────────────────────────────────────────────────

function PromptEditor({
  prompt,
  onSaved,
  onReset,
}: {
  prompt: PromptConfig;
  onSaved: () => void;
  onReset: () => void;
}) {
  const [content, setContent] = useState(prompt.content);
  const [model, setModel] = useState(prompt.model);
  const [maxTokens, setMaxTokens] = useState(String(prompt.maxTokens));
  const [isActive, setIsActive] = useState(prompt.isActive);
  const [saved, setSaved] = useState(false);

  const isDirty =
    content !== prompt.content ||
    model !== prompt.model ||
    String(prompt.maxTokens) !== maxTokens ||
    isActive !== prompt.isActive;

  const saveMut = useMutation({
    mutationFn: () =>
      updatePromptConfig({
        data: {
          id: prompt.id,
          content,
          model,
          maxTokens: Number(maxTokens) || prompt.maxTokens,
          isActive,
        },
      }),
    onSuccess: () => {
      onSaved();
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      toast.success("Prompt saved.", {
        description: "Changes are live immediately.",
      });
    },
    onError: () => toast.error("Failed to save prompt."),
  });

  const meta = KEY_LABELS[prompt.key] ?? {
    color: "bg-muted text-foreground border-border",
    stage: prompt.key,
  };

  return (
    <Card className="shadow-none">
      <CardHeader className="pb-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <CardTitle className="text-base flex items-center gap-2">
              <IconBraces className="size-4 shrink-0 text-muted-foreground" />
              {prompt.name}
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              {prompt.description}
            </CardDescription>
          </div>
          <span
            className={cn(
              "shrink-0 text-[10px] font-medium px-2 py-1 rounded border",
              meta.color,
            )}
          >
            {meta.stage}
          </span>
        </div>

        {/* Config row */}
        <div className="flex flex-wrap items-center gap-4 pt-2">
          {/* Model */}
          <div className="flex items-center gap-1.5">
            <IconCpu className="size-3.5 text-muted-foreground shrink-0" />
            <Label className="text-xs text-muted-foreground">Model</Label>
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="h-7 text-xs w-44 font-mono"
            />
          </div>

          {/* Max tokens */}
          <div className="flex items-center gap-1.5">
            <IconHash className="size-3.5 text-muted-foreground shrink-0" />
            <Label className="text-xs text-muted-foreground">Max tokens</Label>
            <Input
              type="number"
              value={maxTokens}
              onChange={(e) => setMaxTokens(e.target.value)}
              className="h-7 text-xs w-24 font-mono"
              min={100}
              max={32000}
            />
          </div>

          {/* Active toggle */}
          <div className="flex items-center gap-2 ml-auto">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-pressed={isActive}
                    aria-label={isActive ? "Disable prompt" : "Activate prompt"}
                    className="flex items-center gap-1.5 cursor-pointer"
                    onClick={() => setIsActive((v) => !v)}
                  />
                }
              >
                {isActive ? (
                  <IconToggleRight className="size-4 text-emerald-600" />
                ) : (
                  <IconToggleLeft className="size-4 text-muted-foreground" />
                )}
                <span
                  className={cn(
                    "text-xs font-medium",
                    isActive ? "text-emerald-700" : "text-muted-foreground",
                  )}
                >
                  {isActive ? "Active" : "Disabled"}
                </span>
              </TooltipTrigger>
              <TooltipContent className="text-xs">
                {isActive
                  ? "Prompt is live — AI uses this version"
                  : "Disabled — AI falls back to built-in default"}
              </TooltipContent>
            </Tooltip>
            <Switch
              checked={isActive}
              onCheckedChange={setIsActive}
              className="sr-only"
            />
          </div>
        </div>

        <Separator className="mt-3" />
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Prompt textarea */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label className="text-xs text-muted-foreground uppercase tracking-wide">
              Prompt text
            </Label>
            <span className="text-[10px] text-muted-foreground tabular-nums">
              {content.length.toLocaleString()} chars · ~
              {Math.ceil(content.length / 4).toLocaleString()} tokens
            </span>
          </div>
          <Textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="font-mono text-xs leading-relaxed min-h-[420px] resize-y"
            spellCheck={false}
          />
        </div>

        {/* Action row */}
        <div className="flex items-center justify-between gap-3 pt-1">
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs text-muted-foreground"
            onClick={onReset}
          >
            <IconRefresh className="size-3.5" />
            Reset to default
          </Button>

          <div className="flex items-center gap-2">
            {!isDirty && saved && (
              <span className="text-xs text-emerald-600 flex items-center gap-1">
                <IconCircleCheck className="size-3.5" />
                Saved
              </span>
            )}
            {isDirty && (
              <Badge
                variant="outline"
                className="text-[10px] border-amber-300 text-amber-700 bg-amber-50"
              >
                Unsaved changes
              </Badge>
            )}
            <Button
              size="sm"
              onClick={() => saveMut.mutate()}
              disabled={saveMut.isPending || !isDirty}
              className={cn(
                "gap-1.5 text-xs",
                saved &&
                  !isDirty &&
                  "bg-emerald-600 hover:bg-emerald-600 text-white",
              )}
            >
              <IconDeviceFloppy className="size-3.5" />
              {saveMut.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
