/**
 * Quick Quote review: the optional costing fields, grouped in expandable
 * sections that open by themselves when the request supplied any of them.
 * Every input binds to a stable intake key that maps 1:1 to the costing
 * sheet (`DraftPayload` / `DraftGridRow`) — never to a label or position.
 * Nothing here is required for a basic quote.
 */

import { IconChevronDown } from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  type Cost,
  type FieldSource,
  LINE_CHARGE_KEYS,
  LINE_CHARGE_LABEL,
  type LaborHours,
  type LineChargeKey,
  MISC_WORDS,
  type NumField,
  PROJECT_DETAIL_KEYS,
  PROJECT_DETAIL_LABEL,
  type ProjectDetailKey,
  QQ_BUDGET_KEYS,
  QQ_BUDGET_LABEL,
  type QuickQuoteIntake,
  type QuickQuoteLine,
  RATE_KEYS,
  RATE_LABEL,
  RECYCLE_WORDS,
  type UploadOrigin,
  laborHoursValue,
} from "@/lib/quickQuote";
import {
  lineChargePer,
  lineLaborTotal,
  lineMaterialTotal,
} from "@/lib/quickQuoteProposal";
import { cn } from "@/lib/utils";

export type BadgeFn = (source: FieldSource, upload?: UploadOrigin) => ReactNode;
type Update = (fn: (i: QuickQuoteIntake) => QuickQuoteIntake) => void;

const fmt = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** "" → null (unknown); "0" → 0 (a real value). */
const parseNum = (v: string): number | null => {
  const t = v.replace(/[$,%\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const numField = (v: number | null): NumField => ({
  value: v,
  source: v === null ? "missing" : "user",
  edited: true,
});

function Section({
  title,
  hint,
  filled,
  children,
  testId,
}: {
  title: string;
  hint: string;
  /** Opens by itself when the request supplied any of these fields. */
  filled: number;
  children: ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(filled > 0);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="rounded-md border"
      data-testid={testId}
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-muted/50">
        <IconChevronDown
          className={cn("size-4 transition-transform", !open && "-rotate-90")}
        />
        <span className="font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {filled > 0 ? `${filled} filled in` : hint}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t p-3">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function FieldLabel({
  htmlFor,
  label,
  badge,
}: {
  htmlFor: string;
  label: string;
  badge?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor} className="text-xs text-muted-foreground">
        {label}
      </Label>
      {badge}
    </div>
  );
}

// ── Project & customer details ──────────────────────────────────────────────

export function ProjectDetailsSection({
  intake,
  update,
  badge,
}: {
  intake: QuickQuoteIntake;
  update: Update;
  badge: BadgeFn;
}) {
  const filled = PROJECT_DETAIL_KEYS.filter(
    (k) => intake.project?.[k]?.value,
  ).length;
  const set = (k: ProjectDetailKey, v: string) =>
    update((i) => ({
      ...i,
      project: {
        ...(i.project ?? {}),
        [k]: {
          value: v.trim() ? v : null,
          source: v.trim() ? "user" : "missing",
          edited: true,
        },
      },
    }));
  return (
    <Section
      title="Site, address & contacts"
      hint="Optional — site, address, contact, building type, utility, estimator"
      filled={filled}
      testId="qq-project-details"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        {PROJECT_DETAIL_KEYS.map((k) => {
          const f = intake.project?.[k];
          const estimator = k === "estimatorName" || k === "estimatorEmail";
          return (
            <div
              key={k}
              className={cn(
                "space-y-1",
                k === "scopeSummary" && "sm:col-span-3",
              )}
            >
              <FieldLabel
                htmlFor={`qq-project-${k}`}
                label={PROJECT_DETAIL_LABEL[k]}
                badge={
                  f?.value
                    ? badge(f.source, f.upload)
                    : estimator
                      ? badge("default")
                      : null
                }
              />
              <Input
                id={`qq-project-${k}`}
                className="h-8"
                value={f?.value ?? ""}
                placeholder={
                  estimator
                    ? "You (signed-in user)"
                    : k === "scopeSummary"
                      ? "e.g. Retrofit 100 fluorescent fixtures to LED"
                      : "Not provided"
                }
                onChange={(e) => set(k, e.target.value)}
              />
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        The short scope is printed in the quote's Project Information; it is
        separate from the turnkey / labor-only choice above.
      </p>
    </Section>
  );
}

// ── Per-line details ────────────────────────────────────────────────────────

export function LaborTimeEditor({
  idx,
  hours,
  onChange,
  badge,
}: {
  idx: number;
  hours: LaborHours | undefined;
  onChange: (h: LaborHours) => void;
  badge: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">Labor time</span>
        {badge}
      </div>
      <div className="flex gap-1.5">
        <Input
          aria-label={`Line ${idx + 1} labor time`}
          inputMode="decimal"
          className="h-8 w-20"
          value={hours?.value ?? ""}
          onChange={(e) =>
            onChange({
              value: parseNum(e.target.value),
              basis: hours?.basis ?? "per_fixture",
              unit: hours?.unit ?? "hours",
            })
          }
        />
        <NativeSelect
          aria-label={`Line ${idx + 1} labor time unit`}
          className="h-8"
          value={hours?.unit ?? "hours"}
          onChange={(e) =>
            onChange({
              value: hours?.value ?? null,
              basis: hours?.basis ?? "per_fixture",
              unit: e.target.value as "hours" | "minutes",
            })
          }
        >
          <NativeSelectOption value="hours">hours</NativeSelectOption>
          <NativeSelectOption value="minutes">minutes</NativeSelectOption>
        </NativeSelect>
        <NativeSelect
          aria-label={`Line ${idx + 1} labor time basis`}
          className="h-8"
          value={hours?.basis ?? "per_fixture"}
          onChange={(e) =>
            onChange({
              value: hours?.value ?? null,
              basis: e.target.value as "per_fixture" | "total",
              unit: hours?.unit ?? "hours",
            })
          }
        >
          <NativeSelectOption value="per_fixture">
            per fixture
          </NativeSelectOption>
          <NativeSelectOption value="total">for the line</NativeSelectOption>
        </NativeSelect>
      </div>
    </div>
  );
}

function ChargeEditor({
  idx,
  k,
  cost,
  onChange,
  badge,
}: {
  idx: number;
  k: LineChargeKey;
  cost: Cost | undefined;
  onChange: (c: Cost) => void;
  badge: BadgeFn;
}) {
  const label = LINE_CHARGE_LABEL[k];
  const combined =
    k === "misc" &&
    !!cost?.label &&
    MISC_WORDS.test(cost.label) &&
    RECYCLE_WORDS.test(cost.label);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        {cost && cost.amount !== null && badge(cost.source, cost.upload)}
      </div>
      <div className="flex gap-1.5">
        <Input
          aria-label={`Line ${idx + 1} ${label.toLowerCase()} amount`}
          inputMode="decimal"
          placeholder="$ —"
          className="h-8 w-24"
          value={cost?.amount ?? ""}
          onChange={(e) => {
            const amount = parseNum(e.target.value);
            onChange({
              ...(cost ?? {}),
              amount,
              unit: amount === null ? null : (cost?.unit ?? "per_fixture"),
              source: amount === null ? "missing" : "user",
              edited: true,
            });
          }}
        />
        <NativeSelect
          aria-label={`Line ${idx + 1} ${label.toLowerCase()} unit`}
          className="h-8"
          value={cost?.unit ?? ""}
          disabled={!cost || cost.amount === null}
          onChange={(e) =>
            cost &&
            onChange({
              ...cost,
              unit: (e.target.value || null) as Cost["unit"],
              source: "user",
              edited: true,
            })
          }
        >
          <NativeSelectOption value="">Unit…</NativeSelectOption>
          <NativeSelectOption value="per_fixture">
            per fixture
          </NativeSelectOption>
          <NativeSelectOption value="total">line total</NativeSelectOption>
        </NativeSelect>
      </div>
      {cost?.label && cost.amount !== null && (
        <p className="max-w-56 text-xs text-muted-foreground">
          “{cost.label}”
          {combined && " — one combined charge; recycling is included here"}
        </p>
      )}
    </div>
  );
}

function NumEditor({
  id,
  label,
  field,
  onChange,
  badge,
  placeholder = "Unknown",
}: {
  id: string;
  label: string;
  field: NumField | undefined;
  onChange: (v: NumField) => void;
  badge: BadgeFn;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1">
      <FieldLabel
        htmlFor={id}
        label={label}
        badge={
          field && field.value !== null
            ? badge(field.source, field.upload)
            : null
        }
      />
      <Input
        id={id}
        inputMode="decimal"
        className="h-8 w-28"
        placeholder={placeholder}
        value={field?.value ?? ""}
        onChange={(e) => onChange(numField(parseNum(e.target.value)))}
      />
    </div>
  );
}

/** Calculated previews by the standard rules — not inputs. */
function linePreview(
  l: QuickQuoteLine,
  laborOnly: boolean,
  markupPct: number | null,
) {
  const qty = l.quantity ?? 0;
  if (qty <= 0) return null;
  const mat = laborOnly ? 0 : lineMaterialTotal(l);
  const lab = lineLaborTotal(l);
  if (mat === null || lab === null) return null;
  const markup = laborOnly ? 0 : (l.markupPct?.value ?? markupPct ?? 0);
  const sellPer = (mat / qty) * (1 + markup / 100);
  const laborPer = lab / qty;
  const misc = lineChargePer(l.misc, qty);
  const rec = lineChargePer(l.recycling, qty);
  const unit = sellPer + laborPer + misc.per + rec.per;
  const lumps = (misc.lump ?? 0) + (rec.lump ?? 0);
  return { sellPer, laborPer, unit, subtotal: unit * qty + lumps, lumps };
}

export function LineDetailsSection({
  line: l,
  idx,
  intake,
  updateLine,
  badge,
}: {
  line: QuickQuoteLine;
  idx: number;
  intake: QuickQuoteIntake;
  updateLine: (id: string, fn: (l: QuickQuoteLine) => QuickQuoteLine) => void;
  badge: BadgeFn;
}) {
  const laborOnly = intake.scope.value === "labor_only";
  const filled =
    LINE_CHARGE_KEYS.filter((k) => l[k]?.amount != null).length +
    (["wattsBefore", "wattsAfter", "markupPct"] as const).filter(
      (k) => l[k]?.value != null,
    ).length +
    (l.notes ? 1 : 0) +
    (l.labor.unit !== "per_hour" && laborHoursValue(l.laborHours) !== null
      ? 1
      : 0);
  const preview = linePreview(l, laborOnly, intake.pricing?.markupPct ?? null);
  const set = (fn: (x: QuickQuoteLine) => QuickQuoteLine) =>
    updateLine(l.id, fn);
  return (
    <div className="mt-3 space-y-2">
      {preview && (
        <dl
          className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-4"
          data-testid={`qq-line-preview-${idx}`}
        >
          {!laborOnly && (
            <div>
              <dt className="text-muted-foreground">Material sell / fixture</dt>
              <dd className="tabular-nums">{fmt(preview.sellPer)}</dd>
            </div>
          )}
          <div>
            <dt className="text-muted-foreground">Labor / fixture</dt>
            <dd className="tabular-nums">{fmt(preview.laborPer)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Unit price</dt>
            <dd className="tabular-nums">{fmt(preview.unit)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Line subtotal</dt>
            <dd className="font-medium tabular-nums">
              {fmt(preview.subtotal)}
              {preview.lumps > 0 && " (incl. lump sum)"}
            </dd>
          </div>
        </dl>
      )}
      <Section
        title="More line details"
        hint="Optional — misc, recycling, wattage, markup, incentive, notes"
        filled={filled}
        testId={`qq-line-details-${idx}`}
      >
        <div className="flex flex-wrap items-end gap-3">
          {LINE_CHARGE_KEYS.map((k) => (
            <ChargeEditor
              key={k}
              idx={idx}
              k={k}
              cost={l[k]}
              badge={badge}
              onChange={(c) => set((x) => ({ ...x, [k]: c }))}
            />
          ))}
          <NumEditor
            id={`qq-line-${idx}-wattsBefore`}
            label="Existing watts / fixture"
            field={l.wattsBefore}
            badge={badge}
            onChange={(v) => set((x) => ({ ...x, wattsBefore: v }))}
          />
          <NumEditor
            id={`qq-line-${idx}-wattsAfter`}
            label="Proposed watts / fixture"
            field={l.wattsAfter}
            badge={badge}
            onChange={(v) => set((x) => ({ ...x, wattsAfter: v }))}
          />
          {!laborOnly && (
            <NumEditor
              id={`qq-line-${idx}-markup`}
              label="Markup % (this line)"
              field={l.markupPct}
              badge={badge}
              placeholder="Overall"
              onChange={(v) => set((x) => ({ ...x, markupPct: v }))}
            />
          )}
          {l.labor.unit !== "per_hour" && (
            <LaborTimeEditor
              idx={idx}
              hours={l.laborHours}
              badge={null}
              onChange={(h) => set((x) => ({ ...x, laborHours: h }))}
            />
          )}
          <div className="min-w-56 flex-1 space-y-1">
            <FieldLabel htmlFor={`qq-line-${idx}-notes`} label="Line notes" />
            <Input
              id={`qq-line-${idx}-notes`}
              className="h-8"
              value={l.notes ?? ""}
              placeholder="Notes for this line"
              onChange={(e) =>
                set((x) => ({ ...x, notes: e.target.value || null }))
              }
            />
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Wattage left blank stays unknown (not 0). Misc and recycling are
          charged on this line at cost, not marked up.
          {l.labor.unit !== "per_hour" &&
            " Labor time here is for the record — labor is priced from the dollar amount."}
        </p>
      </Section>
    </div>
  );
}

// ── Project pricing, incentives, budgets, notes, format ─────────────────────

export function ProjectPricingDetails({
  intake,
  update,
  badge,
}: {
  intake: QuickQuoteIntake;
  update: Update;
  badge: BadgeFn;
}) {
  const p = intake.pricing;
  const rates = p?.rates ?? {};
  const filled =
    RATE_KEYS.filter((k) => rates[k]?.value != null).length +
    QQ_BUDGET_KEYS.filter((k) => intake.budgets?.[k]?.amount != null).length +
    (p?.incentiveProgramName?.value ? 1 : 0) +
    (p?.incentivesEnabled ? 1 : 0) +
    (intake.generalNotes?.length ? 1 : 0) +
    (intake.proposalFormat ? 1 : 0);
  const setPricing = (
    fn: (
      p: NonNullable<QuickQuoteIntake["pricing"]>,
    ) => NonNullable<QuickQuoteIntake["pricing"]>,
  ) =>
    update((i) => ({
      ...i,
      pricing: fn({
        markupPct: null,
        markupSource: "missing",
        salesTaxPct: null,
        ...i.pricing,
      }),
    }));
  return (
    <Section
      title="Incentives, energy, budgets & notes"
      hint="Optional — labor rate, incentives, energy, project budgets, format"
      filled={filled}
      testId="qq-project-pricing"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          {RATE_KEYS.map((k) => (
            <NumEditor
              key={k}
              id={`qq-rate-${k}`}
              label={RATE_LABEL[k]}
              field={rates[k]}
              badge={badge}
              placeholder={
                k === "internalLaborRate" ? "Form default" : "Workspace default"
              }
              onChange={(v) =>
                setPricing((x) => ({
                  ...x,
                  rates: { ...(x.rates ?? {}), [k]: v },
                }))
              }
            />
          ))}
          <div className="flex items-center gap-2 pb-1.5">
            <Checkbox
              id="qq-incentives-enabled"
              checked={
                p?.incentives === "none"
                  ? false
                  : (p?.incentivesEnabled ?? false)
              }
              onCheckedChange={(v) =>
                setPricing((x) => ({
                  ...x,
                  incentivesEnabled: v === true,
                  incentives: v === true ? null : x.incentives,
                }))
              }
            />
            <Label htmlFor="qq-incentives-enabled" className="text-sm">
              Incentives enabled
            </Label>
          </div>
          <div className="space-y-1">
            <FieldLabel
              htmlFor="qq-incentive-program"
              label="Incentive program"
              badge={
                p?.incentiveProgramName?.value
                  ? badge(p.incentiveProgramName.source)
                  : null
              }
            />
            <Input
              id="qq-incentive-program"
              className="h-8 w-56"
              placeholder="Not provided"
              value={p?.incentiveProgramName?.value ?? ""}
              onChange={(e) =>
                setPricing((x) => ({
                  ...x,
                  incentiveProgramName: {
                    value: e.target.value || null,
                    source: e.target.value ? "user" : "missing",
                    edited: true,
                  },
                }))
              }
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {QQ_BUDGET_KEYS.map((k) => {
            const b = intake.budgets?.[k];
            const setB = (patch: Partial<NonNullable<typeof b>>) =>
              update((i) => {
                const cur = i.budgets?.[k] ?? {
                  amount: null,
                  notes: "",
                  source: "missing" as const,
                };
                const next = { ...cur, ...patch, edited: true };
                return {
                  ...i,
                  budgets: {
                    ...(i.budgets ?? {}),
                    [k]: {
                      ...next,
                      source: next.amount === null ? "missing" : "user",
                    },
                  },
                };
              });
            return (
              <div key={k} className="space-y-1">
                <FieldLabel
                  htmlFor={`qq-budget-${k}`}
                  label={QQ_BUDGET_LABEL[k]}
                  badge={b && b.amount !== null ? badge(b.source) : null}
                />
                <div className="flex gap-1.5">
                  <Input
                    id={`qq-budget-${k}`}
                    inputMode="decimal"
                    className="h-8 w-28"
                    placeholder="$ —"
                    value={b?.amount ?? ""}
                    onChange={(e) => setB({ amount: parseNum(e.target.value) })}
                  />
                  <Input
                    aria-label={`${QQ_BUDGET_LABEL[k]} notes`}
                    className="h-8 flex-1"
                    placeholder="Notes"
                    value={b?.notes ?? ""}
                    onChange={(e) => setB({ notes: e.target.value })}
                  />
                </div>
              </div>
            );
          })}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <FieldLabel htmlFor="qq-general-notes" label="General notes" />
            <Textarea
              id="qq-general-notes"
              rows={2}
              placeholder="One per line"
              value={(intake.generalNotes ?? []).join("\n")}
              onChange={(e) =>
                update((i) => ({
                  ...i,
                  generalNotes: e.target.value.split("\n"),
                }))
              }
              onBlur={() =>
                update((i) => ({
                  ...i,
                  generalNotes: (i.generalNotes ?? [])
                    .map((s) => s.trim())
                    .filter(Boolean),
                }))
              }
            />
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor="qq-format" label="Requested proposal format" />
            <NativeSelect
              id="qq-format"
              className="w-full"
              value={intake.proposalFormat ?? ""}
              onChange={(e) =>
                update((i) => ({
                  ...i,
                  proposalFormat:
                    e.target.value === "one_page" ? "one_page" : null,
                }))
              }
            >
              <NativeSelectOption value="">Standard quote</NativeSelectOption>
              <NativeSelectOption value="one_page">
                One-page proposal
              </NativeSelectOption>
            </NativeSelect>
            <p className="text-xs text-muted-foreground">
              Every quote includes a one-page Proposal Summary; the full quote
              document isn't limited to one page.
            </p>
          </div>
        </div>
      </div>
    </Section>
  );
}
