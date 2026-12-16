/**
 * Quick Quote "Additional costs": named charges kept apart from fixture lines
 * (recycling, disposal, lift rental, permits, miscellaneous materials). Each
 * has a description, amount, basis, the fixture lines it covers, a calculated
 * total and where it came from. They never add fixtures or need labor.
 */

import { IconPlus, IconTrash } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  ADDITIONAL_COST_BASIS_LABEL,
  type AdditionalCost,
  type AdditionalCostBasis,
  type QuickQuoteIntake,
  appliesToLines,
  emptyAdditionalCost,
} from "@/lib/quickQuote";
import { additionalCostTotal } from "@/lib/quickQuoteProposal";

const fmt = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

const parseNum = (v: string): number | null => {
  const t = v.replace(/[$,\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function AdditionalCostsEditor({
  intake,
  update,
  badge,
}: {
  intake: QuickQuoteIntake;
  update: (fn: (i: QuickQuoteIntake) => QuickQuoteIntake) => void;
  /** Renders the provenance badge (shared with the rest of the review). */
  badge: (c: AdditionalCost) => ReactNode;
}) {
  const costs = intake.additionalCosts ?? [];
  const lines = intake.lines;
  const setCost = (id: string, fn: (c: AdditionalCost) => AdditionalCost) =>
    update((i) => ({
      ...i,
      additionalCosts: (i.additionalCosts ?? []).map((c) =>
        c.id === id ? { ...fn(c), edited: true, source: "user" } : c,
      ),
    }));
  const lineName = (id: string) => {
    const idx = lines.findIndex((l) => l.id === id);
    const l = lines[idx];
    return l ? (l.product ?? l.existingFixture ?? `Line ${idx + 1}`) : "";
  };

  return (
    <div className="space-y-2" data-testid="qq-additional-costs">
      <div className="flex items-center justify-between">
        <div>
          <Label>Additional costs</Label>
          <p className="text-xs text-muted-foreground">
            Other project charges (permits, freight, …) — charged on top of the
            fixture lines, never as a product. Per-fixture misc and recycling
            live on their line; flat equipment, dumpster, sample and misc
            charges go in the project budgets.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-1"
          onClick={() =>
            update((i) => ({
              ...i,
              additionalCosts: [
                ...(i.additionalCosts ?? []),
                emptyAdditionalCost(),
              ],
            }))
          }
        >
          <IconPlus className="size-3.5" /> Add cost
        </Button>
      </div>
      {costs.length === 0 && (
        <p className="text-sm text-muted-foreground">No additional costs.</p>
      )}
      {costs.map((c, idx) => {
        const { quantity, total } = additionalCostTotal(c, lines);
        const covered = appliesToLines(c, lines);
        const picked = Array.isArray(c.appliesTo) ? c.appliesTo : [];
        return (
          <div key={c.id} className="space-y-2 rounded-md border p-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-48 flex-1 space-y-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    Description
                  </span>
                  {badge(c)}
                </div>
                <Input
                  aria-label={`Additional cost ${idx + 1} description`}
                  className="h-8"
                  value={c.description}
                  placeholder="e.g. Recycling, Lift rental"
                  onChange={(e) =>
                    setCost(c.id, (x) => ({
                      ...x,
                      description: e.target.value,
                    }))
                  }
                />
              </div>
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Amount</span>
                <Input
                  aria-label={`Additional cost ${idx + 1} amount`}
                  inputMode="decimal"
                  placeholder="$ —"
                  className="h-8 w-24"
                  value={c.amount ?? ""}
                  onChange={(e) =>
                    setCost(c.id, (x) => ({
                      ...x,
                      amount: parseNum(e.target.value),
                    }))
                  }
                />
              </div>
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Basis</span>
                <NativeSelect
                  aria-label={`Additional cost ${idx + 1} basis`}
                  className="h-8"
                  value={c.basis ?? ""}
                  onChange={(e) =>
                    setCost(c.id, (x) => ({
                      ...x,
                      basis: (e.target.value ||
                        null) as AdditionalCostBasis | null,
                    }))
                  }
                >
                  <NativeSelectOption value="">Basis…</NativeSelectOption>
                  {(
                    Object.keys(
                      ADDITIONAL_COST_BASIS_LABEL,
                    ) as AdditionalCostBasis[]
                  ).map((b) => (
                    <NativeSelectOption key={b} value={b}>
                      {ADDITIONAL_COST_BASIS_LABEL[b]}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              {c.basis === "per_fixture" && lines.length > 1 && (
                <div className="space-y-1">
                  <span className="text-xs text-muted-foreground">
                    Applies to
                  </span>
                  <NativeSelect
                    aria-label={`Additional cost ${idx + 1} applies to`}
                    className="h-8"
                    value={
                      c.appliesTo === "all"
                        ? "all"
                        : Array.isArray(c.appliesTo)
                          ? "some"
                          : ""
                    }
                    onChange={(e) =>
                      setCost(c.id, (x) => ({
                        ...x,
                        appliesTo:
                          e.target.value === "all"
                            ? "all"
                            : e.target.value === "some"
                              ? Array.isArray(x.appliesTo)
                                ? x.appliesTo
                                : []
                              : null,
                      }))
                    }
                  >
                    <NativeSelectOption value="">Choose…</NativeSelectOption>
                    <NativeSelectOption value="all">
                      All fixture lines
                    </NativeSelectOption>
                    <NativeSelectOption value="some">
                      Only some lines
                    </NativeSelectOption>
                  </NativeSelect>
                </div>
              )}
              <div className="space-y-1 text-right">
                <span className="text-xs text-muted-foreground">Total</span>
                <p
                  className="h-8 text-sm font-medium leading-8 tabular-nums"
                  data-testid={`qq-cost-total-${idx}`}
                >
                  {total === null ? "—" : fmt(total)}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove additional cost ${idx + 1}`}
                onClick={() =>
                  update((i) => ({
                    ...i,
                    additionalCosts: (i.additionalCosts ?? []).filter(
                      (x) => x.id !== c.id,
                    ),
                    dismissedAdditionalCosts: c.description.trim()
                      ? [
                          ...(i.dismissedAdditionalCosts ?? []),
                          norm(c.description),
                        ]
                      : i.dismissedAdditionalCosts,
                  }))
                }
              >
                <IconTrash className="size-4" />
              </Button>
            </div>
            {c.basis === "per_fixture" &&
              lines.length > 1 &&
              Array.isArray(c.appliesTo) && (
                <div className="flex flex-wrap gap-3 text-sm">
                  {lines.map((l) => (
                    <div key={l.id} className="flex items-center gap-1.5">
                      <Checkbox
                        aria-label={`Applies to ${lineName(l.id)}`}
                        checked={picked.includes(l.id)}
                        onCheckedChange={(v) =>
                          setCost(c.id, (x) => {
                            const cur = Array.isArray(x.appliesTo)
                              ? x.appliesTo
                              : [];
                            return {
                              ...x,
                              appliesTo:
                                v === true
                                  ? [...cur, l.id]
                                  : cur.filter((id) => id !== l.id),
                            };
                          })
                        }
                      />
                      {lineName(l.id)}
                    </div>
                  ))}
                </div>
              )}
            <p className="text-xs text-muted-foreground">
              {c.amount === null
                ? "Enter the amount."
                : c.basis === null
                  ? "Is this per fixture or one lump sum?"
                  : c.basis === "lump_sum"
                    ? `${fmt(c.amount)} once, not per fixture.`
                    : covered
                      ? `${fmt(c.amount)} × ${quantity} fixtures (${covered.length === lines.length ? (lines.length === 1 ? "this fixture line" : "all fixture lines") : covered.map((l) => lineName(l.id)).join(", ")}). Doesn't add to the fixture count.`
                      : "Choose which fixture lines this applies to."}
            </p>
          </div>
        );
      })}
    </div>
  );
}
