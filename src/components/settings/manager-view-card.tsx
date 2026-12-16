/**
 * src/components/settings/manager-view-card.tsx
 *
 * The one switch that turns the Manager View off for the whole workspace.
 *
 * It saves the instant it is flipped, like the document-analysis switches next
 * to it and for the same reason: a toggle reads as an action, not as a form
 * field you go on to commit, so there is nothing left to forget.
 *
 * The wording is deliberately blunt about the blast radius. This build has no
 * roles, so there is no "admin only" to offer and no way to hide the page from
 * some people but not others — turning it off hides it from everybody, the
 * person flipping it included. Saying so here is cheaper than the support
 * ticket that follows from not saying so.
 *
 * The switch is bound to `canSeeManagerView`, the same function the sidebar,
 * the route guard and `getManagerReport` ask, so the control and the gate can
 * never disagree.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconChartBar, IconLoader2 } from "@tabler/icons-react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { useCapabilities } from "@/hooks/useCapabilities";
import { PRICING_SETTINGS_KEY } from "@/hooks/useDocumentSettings";
import { canSeeManagerView } from "@/lib/managerReport";
import {
  getPricingSettings,
  savePricingSettings,
} from "@/services/db/pricingService";

export function ManagerViewCard() {
  const qc = useQueryClient();
  const { data: caps } = useCapabilities();
  const [saving, setSaving] = useState(false);

  const { data: row, isLoading } = useQuery({
    queryKey: PRICING_SETTINGS_KEY,
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });
  const enabled = canSeeManagerView(row);

  const save = useMutation({
    mutationFn: (value: boolean) =>
      savePricingSettings({ data: { managerViewEnabled: value } }),
    onSuccess: (_r, value) => {
      // The sidebar reads this same cached row, so invalidating here is what
      // makes the link appear or vanish without a reload.
      qc.invalidateQueries({ queryKey: PRICING_SETTINGS_KEY });
      toast.success(
        value ? "Manager View turned on" : "Manager View turned off",
        {
          description: value
            ? "It is back in the sidebar for everyone."
            : "It is hidden from everyone in the workspace, including you.",
        },
      );
    },
    onError: () => {
      // The switch is bound to the server's value, so a failed write simply
      // leaves it where it was once the query refetches — no stale UI.
      qc.invalidateQueries({ queryKey: PRICING_SETTINGS_KEY });
      toast.error("Couldn't save that setting", {
        description: "Please try again.",
      });
    },
    onSettled: () => setSaving(false),
  });

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <IconChartBar className="size-4" />
          Manager View
        </CardTitle>
        <CardDescription>Saves as soon as you change it.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div className="min-w-0">
              <Label
                htmlFor="manager-view-enabled"
                className="text-sm font-medium"
              >
                Show the Manager View
              </Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Shows the Manager View in the sidebar: pipeline, who is carrying
                what, cycle times and the quality checks. Turning this off hides
                it from everyone in the workspace, including you, until it is
                turned back on here.
              </p>
              <p className="mt-1.5 text-xs text-muted-foreground">
                There are no roles in this app today, so any member can change
                this. Won / Lost / No decision keeps being recorded on the quote
                page either way — turn it back on and the outcomes from the
                meantime are all there.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2 pt-0.5">
              {saving && (
                <IconLoader2 className="size-3.5 animate-spin text-muted-foreground" />
              )}
              <Switch
                id="manager-view-enabled"
                checked={enabled}
                disabled={saving}
                onCheckedChange={(v) => {
                  setSaving(true);
                  save.mutate(v === true);
                }}
              />
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
