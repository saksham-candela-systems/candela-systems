/**
 * Editable numeric cell with arithmetic entry. The cell keeps showing what
 * the user typed ("1+1"); the server stores and calculates with the value.
 * Invalid or incomplete text is never saved: it stays in the cell, marked
 * unsaved, with an inline explanation.
 */
import { useState } from "react";
import { Input } from "@/components/ui/input";
import {
  displayFromStored,
  evaluateCell,
  formatValue,
  type NumericFieldSpec,
} from "@/lib/numericExpression";
import { cn } from "@/lib/utils";

export function ExpressionCell({
  value,
  raw,
  spec,
  onCommit,
  label,
  placeholder,
  className,
  disabled,
  onPaste,
}: {
  /** Stored value (storage contract, e.g. 0.15 for 15%). */
  value: number | null;
  /** Saved raw entry still valid for `value`; null = show the number. */
  raw: string | null;
  spec: NumericFieldSpec;
  /** Saves raw text; reject (throw) to keep the draft as unsaved. */
  onCommit: (raw: string) => Promise<unknown>;
  label: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
}) {
  const saved = raw ?? displayFromStored(value, spec);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const text = draft ?? saved;
  const preview = draft !== null ? evaluateCell(draft, spec) : null;
  const shownRaw = draft ?? raw;
  const isExpr =
    !!shownRaw &&
    evaluateCell(shownRaw, spec).ok &&
    (evaluateCell(shownRaw, spec) as { isExpression: boolean }).isExpression;

  const commit = async () => {
    if (draft === null || draft.trim() === saved.trim()) {
      setDraft(null);
      setError(null);
      return;
    }
    const r = evaluateCell(draft, spec);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setSaving(true);
    try {
      await onCommit(draft);
      setDraft(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  const hint =
    error ??
    (preview && !preview.ok && draft !== null
      ? preview.error
      : isExpr
        ? `Calculated: ${formatValue(
            draft !== null && preview?.ok ? preview.stored : value,
            spec,
          )}${draft !== null ? " (not saved yet)" : ""}`
        : null);

  const input = (
    <Input
      aria-label={label}
      aria-invalid={!!error || undefined}
      aria-describedby={undefined}
      title={hint ?? undefined}
      disabled={disabled || saving}
      className={cn(
        "h-8 text-right tabular-nums",
        draft !== null && "border-amber-400",
        error && "border-destructive",
        className,
      )}
      inputMode="decimal"
      placeholder={placeholder}
      value={text}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        setDraft(e.target.value);
        setError(null);
      }}
      onBlur={() => void commit()}
      onPaste={onPaste}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void commit();
        }
        if (e.key === "Escape") {
          setDraft(null);
          setError(null);
        }
      }}
    />
  );
  return (
    <div className="flex min-w-20 flex-col gap-0.5">
      {input}
      {(error || (draft !== null && preview && !preview.ok)) && (
        <span role="alert" className="text-left text-[11px] text-destructive">
          {error ?? (preview && !preview.ok ? preview.error : "")} — not saved
        </span>
      )}
      {!error && saving && (
        <span className="text-left text-[11px] text-muted-foreground">
          Saving…
        </span>
      )}
      {!error && !saving && isExpr && draft === null && (
        <span className="text-left text-[11px] text-muted-foreground">
          = {formatValue(value, spec)}
        </span>
      )}
    </div>
  );
}
