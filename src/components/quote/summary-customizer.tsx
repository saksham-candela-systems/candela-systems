/**
 * src/components/quote/summary-customizer.tsx
 *
 * "Customize summary" — decides what the customer sees on the one-page
 * client-facing Proposal Summary for one quote, beside a live preview.
 *
 * Three things can be changed here, and all three were asked for together:
 * which rows appear, what each row is called, and any extra rows this one
 * proposal needs ("there might be something unique in this one we just want
 * to hard key").
 *
 * The preview is injected by the caller (`renderPreview`) rather than imported
 * here: the summary is rendered by `SummaryDoc` inside `quote.$projectId.tsx`,
 * and importing it back would be a circular import. Passing it in also
 * guarantees the preview is the *same component* that gets printed, so what the
 * user sees here cannot drift from what the customer receives.
 *
 * Flags, labels, presets and the stored shape all come from
 * `@/lib/summaryOptions` — the single source of truth shared with the PDF.
 */

import { type ReactNode, useEffect, useState } from "react";
import {
  IconDownload,
  IconEye,
  IconEyeOff,
  IconLoader2,
  IconPencil,
  IconPlus,
  IconRestore,
  IconTrash,
} from "@tabler/icons-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SUMMARY_LABELS,
  DEFAULT_SUMMARY_OPTIONS,
  MAX_CUSTOM_ROWS,
  SUMMARY_OPTION_GROUPS,
  SUMMARY_PRESETS,
  countHiddenSummaryOptions,
  describePresentation,
  matchingPresetId,
  newCustomRowId,
  type ProposalPresentation,
  type SummaryCustomRow,
  type SummaryLabelKey,
  type SummaryOptionKey,
} from "@/lib/summaryOptions";

/** Rows that always print and so have no switch, but can still be reworded. */
const ALWAYS_ON_LABELS: { key: SummaryLabelKey; hint: string }[] = [
  { key: "customer", hint: "Always printed." },
  { key: "net", hint: "The final figure. Always printed." },
  { key: "investmentSection", hint: "Heading above the price breakdown." },
];

export function SummaryCustomizerDialog({
  open,
  onOpenChange,
  savedPresentation,
  onSave,
  onDownload,
  saving,
  downloading,
  renderPreview,
  isTurnkey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is currently stored on the quote. */
  savedPresentation: ProposalPresentation;
  onSave: (presentation: ProposalPresentation) => Promise<void> | void;
  onDownload: (presentation: ProposalPresentation) => Promise<void> | void;
  saving: boolean;
  downloading: boolean;
  renderPreview: (presentation: ProposalPresentation) => ReactNode;
  isTurnkey: boolean;
}) {
  // Local draft so every change is instant and nothing is written until Save.
  const [draft, setDraft] = useState<ProposalPresentation>(savedPresentation);
  /** Which row's rename box is currently open. */
  const [renaming, setRenaming] = useState<SummaryLabelKey | null>(null);

  // Re-seed whenever the dialog opens, so it always reflects what is really
  // stored (e.g. after a save in another tab) rather than a stale draft.
  useEffect(() => {
    if (open) {
      setDraft(savedPresentation);
      setRenaming(null);
    }
  }, [open, savedPresentation]);

  const hiddenCount = countHiddenSummaryOptions(draft.options);
  const changes = describePresentation(draft);
  const activePreset =
    Object.keys(draft.labels).length === 0 && draft.customRows.length === 0
      ? matchingPresetId(draft.options)
      : null;
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(savedPresentation) ||
    // Ordering inside `labels` can differ without meaning anything, so fall
    // back to a field-by-field comparison before calling it clean.
    (Object.keys(DEFAULT_SUMMARY_OPTIONS) as SummaryOptionKey[]).some(
      (key) => draft.options[key] !== savedPresentation.options[key],
    );

  const toggle = (key: SummaryOptionKey) =>
    setDraft((prev) => ({
      ...prev,
      options: { ...prev.options, [key]: !prev.options[key] },
    }));

  const rename = (key: SummaryLabelKey, value: string) =>
    setDraft((prev) => {
      const labels = { ...prev.labels };
      const trimmed = value.trim();
      // Typing the standard wording back in is the same as never renaming it.
      if (!trimmed || trimmed === DEFAULT_SUMMARY_LABELS[key])
        delete labels[key];
      else labels[key] = trimmed;
      return { ...prev, labels };
    });

  const addCustomRow = () =>
    setDraft((prev) =>
      prev.customRows.length >= MAX_CUSTOM_ROWS
        ? prev
        : {
            ...prev,
            customRows: [
              ...prev.customRows,
              {
                id: newCustomRowId(),
                label: "",
                value: "",
                position: "before_total",
              },
            ],
          },
    );

  const updateCustomRow = (id: string, patch: Partial<SummaryCustomRow>) =>
    setDraft((prev) => ({
      ...prev,
      customRows: prev.customRows.map((r) =>
        r.id === id ? { ...r, ...patch } : r,
      ),
    }));

  const removeCustomRow = (id: string) =>
    setDraft((prev) => ({
      ...prev,
      customRows: prev.customRows.filter((r) => r.id !== id),
    }));

  /** One row of the controls list: label + rename + optional switch. */
  const renderRow = (opts: {
    labelKey: SummaryLabelKey;
    hint?: string;
    switchKey?: SummaryOptionKey;
    notApplicable?: boolean;
    notApplicableHint?: string;
  }) => {
    const { labelKey, switchKey, notApplicable } = opts;
    const id = `summary-opt-${labelKey}`;
    const current = draft.labels[labelKey] ?? DEFAULT_SUMMARY_LABELS[labelKey];
    const renamed = Boolean(draft.labels[labelKey]);
    const isRenaming = renaming === labelKey;

    return (
      <div
        key={labelKey}
        className={cn(
          "group rounded-md px-2 py-1.5 transition-colors",
          notApplicable ? "opacity-50" : "hover:bg-muted",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col">
            <Label
              htmlFor={switchKey ? id : undefined}
              className="text-sm font-normal leading-snug"
            >
              {current}
              {renamed && (
                <span className="ml-1.5 text-[10px] text-muted-foreground">
                  renamed
                </span>
              )}
            </Label>
            {(opts.hint || notApplicable) && (
              <span className="text-xs text-muted-foreground">
                {notApplicable ? opts.notApplicableHint : opts.hint}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Rename "${current}"`}
              disabled={notApplicable}
              className={cn(
                "size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100",
                (isRenaming || renamed) && "opacity-100",
              )}
              onClick={() => setRenaming(isRenaming ? null : labelKey)}
            >
              <IconPencil className="size-3.5" />
            </Button>
            {switchKey && (
              <Switch
                id={id}
                checked={draft.options[switchKey]}
                disabled={notApplicable}
                onCheckedChange={() => toggle(switchKey)}
              />
            )}
          </div>
        </div>
        {isRenaming && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <Input
              autoFocus
              className="h-7 text-xs"
              value={current}
              placeholder={DEFAULT_SUMMARY_LABELS[labelKey]}
              maxLength={80}
              onChange={(e) => rename(labelKey, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === "Escape") setRenaming(null);
              }}
            />
            {renamed && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => rename(labelKey, "")}
              >
                Reset
              </Button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex flex-col gap-0 p-0"
        style={{
          width: "min(96vw, 1240px)",
          maxWidth: "min(96vw, 1240px)",
          height: "min(92vh, 880px)",
          maxHeight: "min(92vh, 880px)",
        }}
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4">
          <DialogTitle className="text-base font-medium">
            Customize proposal summary
          </DialogTitle>
          <DialogDescription className="text-xs">
            Choose what the customer sees, rename any row, and add rows just for
            this proposal. The detailed quote and the job costing sheet always
            keep every figure.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* ── Controls ─────────────────────────────────────────────── */}
          <div className="flex w-full min-h-0 flex-col border-b lg:w-[380px] lg:shrink-0 lg:border-r lg:border-b-0">
            <div className="flex flex-col gap-2 border-b px-4 py-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">
                  Start from
                </p>
                {changes && (
                  <Badge variant="secondary" className="text-[10px]">
                    {changes}
                  </Badge>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                {SUMMARY_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        options: { ...preset.options },
                      }))
                    }
                    className={cn(
                      "rounded-md border px-3 py-2 text-left transition-colors",
                      activePreset === preset.id
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-muted",
                    )}
                  >
                    <p className="text-sm font-medium">{preset.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {preset.description}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
              {SUMMARY_OPTION_GROUPS.map((group) => (
                <div key={group.title} className="flex flex-col gap-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {group.title}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {group.hint}
                    </p>
                  </div>
                  <div className="flex flex-col gap-1">
                    {group.items.map((item) =>
                      renderRow({
                        labelKey: item.key,
                        switchKey: item.key,
                        hint: item.hint,
                        // Materials never appears on a labor-only quote, so
                        // offering the switch would be misleading.
                        notApplicable:
                          item.key === "showMaterials" && !isTurnkey,
                        notApplicableHint: "Not applicable — labor-only quote.",
                      }),
                    )}
                  </div>
                  <Separator />
                </div>
              ))}

              {/* Rows that always print, but can still be reworded. */}
              <div className="flex flex-col gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Always shown
                  </p>
                  <p className="text-xs text-muted-foreground">
                    These can't be hidden, but you can change the wording.
                  </p>
                </div>
                <div className="flex flex-col gap-1">
                  {ALWAYS_ON_LABELS.map((row) =>
                    renderRow({ labelKey: row.key, hint: row.hint }),
                  )}
                </div>
                <Separator />
              </div>

              {/* One-off rows for this proposal. */}
              <div className="flex flex-col gap-2">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Extra rows
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Anything this proposal needs that isn't on the costing
                    sheet. These print exactly as typed and don't change the
                    total.
                  </p>
                </div>
                <div className="flex flex-col gap-2">
                  {draft.customRows.map((row) => (
                    <div
                      key={row.id}
                      className="flex flex-col gap-1.5 rounded-md border p-2"
                    >
                      <div className="flex items-center gap-1.5">
                        <Input
                          className="h-7 text-xs"
                          value={row.label}
                          placeholder="Row name, e.g. Permit fee"
                          maxLength={80}
                          onChange={(e) =>
                            updateCustomRow(row.id, { label: e.target.value })
                          }
                        />
                        <Input
                          className="h-7 w-28 text-xs"
                          value={row.value}
                          placeholder="e.g. $450"
                          maxLength={120}
                          onChange={(e) =>
                            updateCustomRow(row.id, { value: e.target.value })
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 shrink-0"
                          aria-label={`Remove ${row.label || "row"}`}
                          onClick={() => removeCustomRow(row.id)}
                        >
                          <IconTrash className="size-3.5" />
                        </Button>
                      </div>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            ["before_total", "With the costs"],
                            ["after_total", "Below the total"],
                          ] as const
                        ).map(([position, label]) => (
                          <Button
                            key={position}
                            type="button"
                            variant={
                              row.position === position ? "secondary" : "ghost"
                            }
                            size="sm"
                            className="h-6 px-2 text-[11px]"
                            onClick={() =>
                              updateCustomRow(row.id, { position })
                            }
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={draft.customRows.length >= MAX_CUSTOM_ROWS}
                    onClick={addCustomRow}
                  >
                    <IconPlus className="size-3.5" />
                    Add a row
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* ── Live preview ─────────────────────────────────────────── */}
          <div className="flex min-h-0 flex-1 flex-col bg-muted/30">
            <div className="flex shrink-0 items-center gap-2 border-b bg-card px-4 py-2">
              <IconEye className="size-3.5 text-muted-foreground" />
              <p className="text-xs font-medium">
                Preview — exactly what the customer receives
              </p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-3xl rounded-lg border bg-card p-8 shadow-sm">
                {renderPreview(draft)}
              </div>
            </div>
          </div>
        </div>

        {/* ── Footer ─────────────────────────────────────────────────── */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-6 py-3">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setDraft({
                  options: { ...DEFAULT_SUMMARY_OPTIONS },
                  labels: {},
                  customRows: [],
                })
              }
              disabled={!changes}
            >
              <IconRestore className="size-4" />
              Start over
            </Button>
            {hiddenCount > 0 && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <IconEyeOff className="size-3.5" />
                {hiddenCount} row{hiddenCount === 1 ? "" : "s"} hidden
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void onDownload(draft)}
              disabled={downloading}
            >
              {downloading ? (
                <IconLoader2 className="size-4 animate-spin" />
              ) : (
                <IconDownload className="size-4" />
              )}
              Download summary
            </Button>
            <Button
              size="sm"
              onClick={() => void onSave(draft)}
              disabled={saving || !dirty}
            >
              {saving && <IconLoader2 className="size-4 animate-spin" />}
              Save for this quote
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
