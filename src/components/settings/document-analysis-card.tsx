/**
 * src/components/settings/document-analysis-card.tsx
 *
 * The AI document reading switches on the Settings page.
 *
 * Two deliberate decisions:
 *
 * **Rendered from the registry.** The switches, their wording, their defaults
 * and which depends on which all come from `@/lib/documentSettings`. Adding a
 * fourth switch is one entry there — this file doesn't change.
 *
 * **Saved the instant they're flipped.** They previously sat inside the page's
 * shared "Save all settings" form and the switch didn't mark it dirty, so the
 * Save button stayed disabled and the setting could never be saved at all.
 * Rather than fix that one wiring bug, a switch now writes immediately: a
 * toggle reads as an action, not as a form field you go on to commit, and
 * there is nothing left to forget. The pricing fields keep the shared Save
 * button, because those genuinely want reviewing before they take effect.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconLoader2,
  IconRefresh,
  IconSparkles,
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
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useCapabilities } from "@/hooks/useCapabilities";
import { PRICING_SETTINGS_KEY } from "@/hooks/useDocumentSettings";
import {
  childToggles,
  isDocumentFeatureOn,
  resolveDocumentSettings,
  rootToggles,
  type DocumentSettings,
  type DocumentToggle,
  type DocumentToggleKey,
} from "@/lib/documentSettings";
import {
  getPricingSettings,
  getStorageHealth,
  savePricingSettings,
} from "@/services/db/pricingService";

function ToggleRow({
  toggle,
  settings,
  saving,
  onChange,
  nested = false,
}: {
  toggle: DocumentToggle;
  settings: DocumentSettings;
  saving: DocumentToggleKey | null;
  onChange: (key: DocumentToggleKey, value: boolean) => void;
  nested?: boolean;
}) {
  const id = `doc-toggle-${toggle.key}`;
  // A sub-switch keeps its own stored value while its parent is off, so
  // turning the parent back on restores what the workspace chose rather than
  // silently rewriting it. It just can't be changed meanwhile.
  const parentOn = toggle.dependsOn
    ? isDocumentFeatureOn(settings, toggle.dependsOn)
    : true;

  return (
    <div
      className={cn(
        "flex items-start justify-between gap-4 rounded-lg border p-4",
        nested && "ml-6",
        !parentOn && "opacity-55",
      )}
    >
      <div className="min-w-0">
        <Label htmlFor={id} className="text-sm font-medium">
          {toggle.label}
        </Label>
        <p className="mt-1 text-xs text-muted-foreground">
          {toggle.description}
        </p>
        {toggle.note && (
          <p className="mt-1.5 text-xs text-muted-foreground">{toggle.note}</p>
        )}
        {!parentOn && (
          <p className="mt-1.5 text-xs text-muted-foreground italic">
            Unavailable while AI document reading is off.
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        {saving === toggle.key && (
          <IconLoader2 className="size-3.5 animate-spin text-muted-foreground" />
        )}
        <Switch
          id={id}
          checked={settings[toggle.key]}
          disabled={!parentOn || saving !== null}
          onCheckedChange={(v) => onChange(toggle.key, v === true)}
        />
      </div>
    </div>
  );
}

/**
 * Whether uploads can actually be stored.
 *
 * Separate from the switches because it is a *fact about the environment*, not
 * a choice — but it belongs in the same card, since a workspace with broken
 * storage has no working document analysis no matter how the switches are set.
 */
function StorageStatus() {
  const { data: caps } = useCapabilities();
  const {
    data: health,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["storage-health"],
    queryFn: () => getStorageHealth(),
    enabled: caps?.databaseEnabled === true,
    // Credentials expire; a cached "ok" from an hour ago is worthless.
    staleTime: 30_000,
    retry: false,
  });

  if (isLoading) return <Skeleton className="h-14 w-full" />;
  if (!health) return null;

  const ok = health.status === "ok";
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-lg border p-3",
        ok
          ? "border-emerald-200 bg-emerald-50/60"
          : "border-amber-300 bg-amber-50",
      )}
    >
      {ok ? (
        <IconCircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
      ) : (
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
      )}
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "text-sm font-medium",
            ok ? "text-emerald-900" : "text-amber-900",
          )}
        >
          {ok ? "File storage is working" : "File storage problem"}
        </p>
        <p
          className={cn(
            "mt-0.5 text-xs",
            ok ? "text-emerald-800" : "text-amber-900",
          )}
        >
          {health.message}
        </p>
        {health.detail && (
          <p className="mt-1 font-mono text-[11px] break-all text-amber-800">
            {health.detail}
          </p>
        )}
      </div>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 shrink-0 gap-1 px-2 text-xs"
        disabled={isFetching}
        onClick={() => void refetch()}
      >
        {isFetching ? (
          <IconLoader2 className="size-3.5 animate-spin" />
        ) : (
          <IconRefresh className="size-3.5" />
        )}
        Re-check
      </Button>
    </div>
  );
}

export function DocumentAnalysisCard() {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();
  const [saving, setSaving] = useState<DocumentToggleKey | null>(null);

  const { data: row, isLoading } = useQuery({
    queryKey: PRICING_SETTINGS_KEY,
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });
  const settings = resolveDocumentSettings(row);

  const save = useMutation({
    mutationFn: (patch: Partial<DocumentSettings>) =>
      savePricingSettings({ data: patch }),
    onSuccess: (_r, patch) => {
      qc.invalidateQueries({ queryKey: PRICING_SETTINGS_KEY });
      const [[key, value]] = Object.entries(patch) as [
        [DocumentToggleKey, boolean],
      ];
      const label =
        [...rootToggles(), ...childToggles("documentAiEnabled")].find(
          (t) => t.key === key,
        )?.label ?? "Setting";
      toast.success(`${label} ${value ? "turned on" : "turned off"}`);
    },
    onError: () => {
      // The switch is bound to the server's value, so a failed write simply
      // leaves it where it was once the query refetches — no stale UI.
      qc.invalidateQueries({ queryKey: PRICING_SETTINGS_KEY });
      toast.error("Couldn't save that setting", {
        description: "Please try again.",
      });
    },
    onSettled: () => setSaving(null),
  });

  const onChange = (key: DocumentToggleKey, value: boolean) => {
    setSaving(key);
    save.mutate({ [key]: value } as Partial<DocumentSettings>);
  };

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <IconSparkles className="size-4" />
          Document analysis
        </CardTitle>
        <CardDescription>
          How uploaded audits, emails and distributor quotes get read. These
          save as soon as you change them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Uploads have to reach storage before any of the switches below
            matter, so the state of that is shown first. */}
        <StorageStatus />
        {isLoading ? (
          <>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="ml-6 h-20 w-[calc(100%-1.5rem)]" />
          </>
        ) : (
          rootToggles().map((root) => (
            <div key={root.key} className="space-y-3">
              <ToggleRow
                toggle={root}
                settings={settings}
                saving={saving}
                onChange={onChange}
              />
              {childToggles(root.key).map((child) => (
                <ToggleRow
                  key={child.key}
                  toggle={child}
                  settings={settings}
                  saving={saving}
                  onChange={onChange}
                  nested
                />
              ))}
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
