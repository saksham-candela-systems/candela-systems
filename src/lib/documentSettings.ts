/**
 * src/lib/documentSettings.ts
 *
 * Which parts of AI document reading are switched on for this workspace.
 *
 * ## Why a registry rather than three booleans
 *
 * Each switch has to show up in four places — the settings card, the stored
 * defaults, the UI that hides itself when it's off, and the server check that
 * enforces it. Hard-coding them means adding a fourth switch later is an edit
 * in a settings page, two components and a service, and the one that gets
 * forgotten is always the server check (which is the one that matters). So the
 * switches are declared once, here, and everything else is derived.
 *
 * Adding a switch is: one entry below, one boolean column, one line in
 * `resolveDocumentSettings`. Nothing else changes.
 *
 * Pure — no React, no DB. Safe on both sides.
 */

export type DocumentToggleKey =
  | "documentAiEnabled"
  | "autoAnalyzeDocuments"
  | "manualAnalysisEnabled";

export type DocumentToggle = {
  key: DocumentToggleKey;
  label: string;
  description: string;
  /** A second line for the consequence — cost, risk, what it won't do. */
  note?: string;
  default: boolean;
  /**
   * This switch only means anything while its parent is on. The settings card
   * indents and disables it; `isDocumentFeatureOn` treats it as off.
   */
  dependsOn?: DocumentToggleKey;
};

export const DOCUMENT_TOGGLES: DocumentToggle[] = [
  {
    key: "documentAiEnabled",
    label: "AI document reading",
    description:
      "Let uploaded audits, emails and distributor quotes be read by the AI to draft costing lines.",
    note: "Turn this off and every Analyse and Scan button disappears, and nothing is queued or read. Documents can still be uploaded, previewed and downloaded as normal.",
    default: true,
  },
  {
    key: "manualAnalysisEnabled",
    label: "Allow reading on demand",
    description:
      "Show the Analyse and Scan buttons, so a document can be read when someone chooses to.",
    note: "With this off, documents are only read if the setting below queues them automatically.",
    default: true,
    dependsOn: "documentAiEnabled",
  },
  {
    key: "autoAnalyzeDocuments",
    label: "Read automatically on upload",
    description:
      "Queue every document to be read as soon as it's attached, instead of waiting for someone to press Analyse.",
    note: "Off by default because every read is a paid AI call. Nothing is ever added to a quote without review, whichever way it was read.",
    default: false,
    dependsOn: "documentAiEnabled",
  },
];

export type DocumentSettings = Record<DocumentToggleKey, boolean>;

export const DEFAULT_DOCUMENT_SETTINGS: DocumentSettings =
  DOCUMENT_TOGGLES.reduce((acc, t) => {
    acc[t.key] = t.default;
    return acc;
  }, {} as DocumentSettings);

const BY_KEY = new Map(DOCUMENT_TOGGLES.map((t) => [t.key, t]));

/**
 * Is this feature actually on?
 *
 * Walks the dependency chain, so a sub-switch left on while its parent is off
 * still reads as off. That means turning the master back on restores exactly
 * the sub-settings the workspace had chosen, instead of silently rewriting
 * them when it was turned off.
 */
export function isDocumentFeatureOn(
  settings: DocumentSettings | null | undefined,
  key: DocumentToggleKey,
): boolean {
  if (!settings) return DEFAULT_DOCUMENT_SETTINGS[key];
  const seen = new Set<DocumentToggleKey>();
  let current: DocumentToggleKey | undefined = key;
  while (current) {
    // Defensive: a dependency cycle would otherwise hang the render.
    if (seen.has(current)) return false;
    seen.add(current);
    if (!settings[current]) return false;
    current = BY_KEY.get(current)?.dependsOn;
  }
  return true;
}

/**
 * Reads the switches off a `pricing_settings` row.
 *
 * Forgiving on purpose: a row saved before a switch existed has `undefined`
 * for it and takes the default, so adding a switch never silently turns a
 * feature off for an existing workspace.
 */
export function resolveDocumentSettings(
  row: Partial<Record<DocumentToggleKey, boolean | null>> | null | undefined,
): DocumentSettings {
  const out = { ...DEFAULT_DOCUMENT_SETTINGS };
  if (!row) return out;
  for (const toggle of DOCUMENT_TOGGLES) {
    const value = row[toggle.key];
    if (typeof value === "boolean") out[toggle.key] = value;
  }
  return out;
}

/** Sub-switches of a given parent, in declaration order. */
export function childToggles(key: DocumentToggleKey): DocumentToggle[] {
  return DOCUMENT_TOGGLES.filter((t) => t.dependsOn === key);
}

/** Top-level switches (those with no parent). */
export function rootToggles(): DocumentToggle[] {
  return DOCUMENT_TOGGLES.filter((t) => !t.dependsOn);
}

/**
 * Why analysis is unavailable, in the words the estimator needs — or null when
 * it is available. Shared so every surface explains it the same way.
 */
export function documentAiOffReason(
  settings: DocumentSettings | null | undefined,
  mode: "manual" | "auto",
): string | null {
  if (!isDocumentFeatureOn(settings, "documentAiEnabled")) {
    return "AI document reading is switched off for this workspace. An admin can turn it on in Settings.";
  }
  const key =
    mode === "manual" ? "manualAnalysisEnabled" : "autoAnalyzeDocuments";
  if (!isDocumentFeatureOn(settings, key)) {
    return mode === "manual"
      ? "Reading documents on demand is switched off. An admin can turn it on in Settings."
      : "Documents aren't read automatically. An admin can turn that on in Settings.";
  }
  return null;
}
