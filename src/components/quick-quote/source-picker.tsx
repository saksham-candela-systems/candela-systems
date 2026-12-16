/**
 * "Use a previous quote" inside Quick Quote: search, preview, explicitly
 * select and apply. Applying only changes the intake in the dialog (saved
 * like any other edit); it never creates a project or touches the source.
 */

import { useMutation } from "@tanstack/react-query";
import { IconHistory, IconSearch, IconX } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import type { QuickQuoteIntake } from "@/lib/quickQuote";
import {
  type SourceCandidate,
  type SourceChoices,
  type SourceSearch,
  SEPARATE,
  applySourcePlan,
  buildSourcePlan,
  choiceProblems,
  defaultChoices,
} from "@/lib/quickQuoteSource";
import { searchSourceQuotes } from "@/services/db/quickQuoteSourceService";

const money = (n: number | null) =>
  n === null
    ? "—"
    : n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) => iso.slice(0, 10);

const NEVER_COPIED =
  "Customer and address, approvals, signatures, sent status and chat history are never copied.";

export function SourcePicker({
  intake,
  ready,
  onApply,
  onContinueFromScratch,
}: {
  intake: QuickQuoteIntake;
  /** False while the request is still being read; auto-search waits for it. */
  ready: boolean;
  onApply: (next: QuickQuoteIntake) => void;
  onContinueFromScratch: () => void;
}) {
  const pendingRef =
    intake.sourceQuote?.status === "pending_selection"
      ? intake.sourceQuote.ref
      : null;
  const applied =
    intake.sourceQuote?.status === "applied" ? intake.sourceQuote : null;
  const [open, setOpen] = useState(pendingRef !== null);
  const [query, setQuery] = useState(pendingRef ?? "");
  const [results, setResults] = useState<SourceSearch | null>(null);
  const [preview, setPreview] = useState<SourceCandidate | null>(null);
  const [choices, setChoices] = useState<SourceChoices | null>(null);
  const autoSearched = useRef(false);

  const search = useMutation({
    mutationFn: (q: string) =>
      searchSourceQuotes({ data: { intake, query: q } }),
    onSuccess: (r) => {
      setResults(r);
      setPreview(null);
      setChoices(null);
    },
  });

  // A reference carried from Lumen is searched once, automatically. Even a
  // single exact hit still has to be previewed and applied by the user.
  useEffect(() => {
    if (pendingRef && ready && !autoSearched.current) {
      autoSearched.current = true;
      search.mutate(pendingRef);
    }
  }, [pendingRef, ready, search]);

  const plan = useMemo(
    () => (preview ? buildSourcePlan(intake, preview) : null),
    [intake, preview],
  );
  const problems = plan && choices ? choiceProblems(plan, choices) : [];

  const startPreview = (c: SourceCandidate) => {
    const p = buildSourcePlan(intake, c);
    setPreview(c);
    setChoices(defaultChoices(p));
  };
  const cancelPreview = () => {
    setPreview(null);
    setChoices(null);
  };

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-3 text-sm">
        <IconHistory className="size-4 text-muted-foreground" />
        <span className="flex-1">
          {applied ? (
            <>
              Based on previous quote <strong>{applied.quoteNumber}</strong> (
              {applied.projectName}, {applied.dateLabel} {day(applied.date)}).{" "}
              {applied.pricesConfirmed
                ? "Historical prices confirmed."
                : "Historical prices not used."}
            </>
          ) : (
            "Optional: start from a previous quote's lines and costing."
          )}
        </span>
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          {applied ? "Use another previous quote" : "Use a previous quote"}
        </Button>
      </div>
    );
  }

  return (
    <div
      className="space-y-3 rounded-md border p-3"
      data-testid="source-picker"
    >
      <div className="flex items-center gap-2">
        <IconHistory className="size-4 text-primary" />
        <p className="flex-1 text-sm font-medium">Use a previous quote</p>
        {!pendingRef && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={() => setOpen(false)}
          >
            <IconX className="size-4" />
          </Button>
        )}
      </div>
      {pendingRef && (
        <p className="text-sm text-muted-foreground">
          You referred to <strong>{pendingRef}</strong>. Preview and select the
          quote you meant, or continue from scratch.
        </p>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search.mutate(query);
        }}
      >
        <Input
          aria-label="Search previous quotes"
          placeholder="Quote number (Q-00018), project, customer or product — or leave empty for similar quotes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button
          type="submit"
          variant="secondary"
          className="gap-1.5"
          disabled={search.isPending}
        >
          {search.isPending ? (
            <Spinner className="size-4" />
          ) : (
            <IconSearch className="size-4" />
          )}
          Search
        </Button>
      </form>
      {search.isError && (
        <p className="text-sm text-destructive">
          {search.error instanceof Error
            ? search.error.message
            : "Search failed."}
        </p>
      )}

      {results && !preview && (
        <div className="space-y-2">
          {results.message && (
            <p className="text-sm text-muted-foreground">{results.message}</p>
          )}
          {results.candidates.map((c) => (
            <div key={c.quoteId} className="rounded-md border p-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{c.quoteNumber}</span>
                <span>{c.projectName}</span>
                <span className="text-xs text-muted-foreground">
                  {c.customer} · {c.dateLabel} {day(c.date)} ·{" "}
                  {c.model === "labor" ? "Labor-only" : "Turnkey"} ·{" "}
                  {c.lines.length} line
                  {c.lines.length === 1 ? "" : "s"}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto h-7"
                  onClick={() => startPreview(c)}
                >
                  Preview
                </Button>
              </div>
              {c.reasons.length > 0 && (
                <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
                  Why: {c.reasons.join(" · ")}
                </p>
              )}
              {c.differences.length > 0 && (
                <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-400">
                  Differences: {c.differences.join(" · ")}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {preview && plan && choices && (
        <div
          className="space-y-3 rounded-md bg-muted/40 p-3 text-sm"
          data-testid="source-preview"
        >
          <p className="font-medium">
            Preview: {preview.quoteNumber} · {preview.projectName} ·{" "}
            {preview.dateLabel} {day(preview.date)}
          </p>

          {plan.mappings.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                Your lines — your own values always win; the source only fills
                what's missing
              </p>
              {plan.mappings.map((m) => (
                <div
                  key={m.intakeLineId}
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="min-w-32">{m.label}</span>
                  <NativeSelect
                    aria-label={`Source line for ${m.label}`}
                    className="h-8"
                    value={choices.mappings[m.intakeLineId] ?? ""}
                    onChange={(e) =>
                      setChoices({
                        ...choices,
                        mappings: {
                          ...choices.mappings,
                          [m.intakeLineId]: e.target.value || null,
                        },
                      })
                    }
                  >
                    <NativeSelectOption value="">Choose…</NativeSelectOption>
                    {preview.lines.map((l) => (
                      <NativeSelectOption key={l.key} value={l.key}>
                        Based on “{l.description}” ×{l.qty}
                      </NativeSelectOption>
                    ))}
                    <NativeSelectOption value={SEPARATE}>
                      Keep as its own line
                    </NativeSelectOption>
                  </NativeSelect>
                  {m.needsChoice && !choices.mappings[m.intakeLineId] && (
                    <Badge
                      variant="outline"
                      className="border-amber-500/50 text-amber-700"
                    >
                      Which line?
                    </Badge>
                  )}
                </div>
              ))}
            </div>
          )}

          {plan.extraLines.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">
                Other lines on this quote
              </p>
              {plan.extraLines.map((l) => {
                const id = `src-line-${l.key}`;
                const mapped = Object.values(choices.mappings).includes(l.key);
                return (
                  <div key={l.key} className="flex items-center gap-2">
                    <Checkbox
                      id={id}
                      disabled={mapped}
                      checked={choices.includeLines.includes(l.key)}
                      onCheckedChange={(v) =>
                        setChoices({
                          ...choices,
                          includeLines: v
                            ? [...choices.includeLines, l.key]
                            : choices.includeLines.filter((k) => k !== l.key),
                        })
                      }
                    />
                    <Label htmlFor={id} className="font-normal">
                      Add “{l.description}” ×{l.qty}
                      {mapped && " (already tied to one of your lines)"}
                    </Label>
                  </div>
                );
              })}
            </div>
          )}

          {plan.canReuseScopeType && (
            <div className="flex items-center gap-2">
              <Checkbox
                id="src-scope"
                checked={choices.reuseScopeType}
                onCheckedChange={(v) =>
                  setChoices({ ...choices, reuseScopeType: v === true })
                }
              />
              <Label htmlFor="src-scope" className="font-normal">
                Use its project type:{" "}
                {preview.model === "labor" ? "labor-only" : "turnkey"}
              </Label>
            </div>
          )}

          {plan.priceRows.length > 0 && (
            <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-background p-2.5">
              <p className="text-xs font-medium">
                Historical prices from {preview.quoteNumber} (
                {preview.dateLabel} {day(preview.date)}), per fixture
              </p>
              <table className="w-full text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="text-left font-normal">Line</th>
                    <th className="text-right font-normal">Material cost</th>
                    <th className="text-right font-normal">Labor</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.priceRows.map((r) => (
                    <tr key={r.key}>
                      <td>{r.description}</td>
                      <td className="text-right tabular-nums">
                        {money(r.material)}
                      </td>
                      <td className="text-right tabular-nums">
                        {money(r.labor)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="src-prices"
                  checked={choices.usePrices}
                  onCheckedChange={(v) =>
                    setChoices({ ...choices, usePrices: v === true })
                  }
                />
                <Label htmlFor="src-prices" className="font-normal">
                  Use these historical prices where I haven't given one — I've
                  checked they still apply
                </Label>
              </div>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Not reused:{" "}
            {[
              ...plan.notInherited,
              "scope wording (rewritten from your facts)",
            ].join(", ")}
            . {NEVER_COPIED}
          </p>

          {problems.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-amber-700 dark:text-amber-400">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={cancelPreview}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={problems.length > 0}
              onClick={() => {
                onApply(applySourcePlan(intake, preview, plan, choices));
                cancelPreview();
                setResults(null);
                setOpen(false);
              }}
            >
              Apply to intake
            </Button>
          </div>
        </div>
      )}

      {!preview && (
        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onContinueFromScratch();
              setResults(null);
              setOpen(false);
            }}
          >
            Continue from scratch
          </Button>
        </div>
      )}
    </div>
  );
}
