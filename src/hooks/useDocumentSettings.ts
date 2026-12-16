/**
 * src/hooks/useDocumentSettings.ts
 *
 * Whether AI document reading is available, for the UI that has to hide itself
 * when it isn't.
 *
 * Every surface asks the same question through here rather than reading the
 * booleans directly, so the dependency rule (a sub-switch means nothing while
 * its parent is off) is applied identically everywhere and a new switch is
 * picked up without touching any component.
 *
 * Note this is convenience, not enforcement: the server checks the same
 * settings before queueing or running anything, because a hidden button is not
 * a setting.
 */

import { useQuery } from "@tanstack/react-query";
import { getPricingSettings } from "@/services/db/pricingService";
import { useCapabilities } from "@/hooks/useCapabilities";
import {
  DEFAULT_DOCUMENT_SETTINGS,
  documentAiOffReason,
  isDocumentFeatureOn,
  resolveDocumentSettings,
  type DocumentSettings,
} from "@/lib/documentSettings";

export const PRICING_SETTINGS_KEY = ["pricing-settings"] as const;

export function useDocumentSettings() {
  const { data: caps } = useCapabilities();
  const { data: row, isLoading } = useQuery({
    queryKey: PRICING_SETTINGS_KEY,
    queryFn: () => getPricingSettings(),
    enabled: caps?.databaseEnabled === true,
  });

  const settings: DocumentSettings = row
    ? resolveDocumentSettings(row)
    : DEFAULT_DOCUMENT_SETTINGS;

  return {
    settings,
    isLoading,
    /** The master switch. */
    aiEnabled: isDocumentFeatureOn(settings, "documentAiEnabled"),
    /** Show Analyse / Scan buttons? */
    canAnalyseOnDemand: isDocumentFeatureOn(settings, "manualAnalysisEnabled"),
    /** Queue documents as they're uploaded? */
    autoAnalyse: isDocumentFeatureOn(settings, "autoAnalyzeDocuments"),
    /** Plain-English reason a mode is unavailable, or null. */
    reasonOff: (mode: "manual" | "auto") => documentAiOffReason(settings, mode),
  };
}
