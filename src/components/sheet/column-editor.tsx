/**
 * src/components/sheet/column-editor.tsx
 *
 * The one place a sheet column is created or edited.
 *
 * Why it exists: writing a formula meant typing identifiers from memory into a
 * bare text box, with the available names printed underneath as a
 * comma-separated string. Todd, on the call: "it's like grabbing row names. We
 * don't really know how to do it. We figured it out." Copying a project works
 * around that; this removes it — and once, for every sheet in the app, rather
 * than for the one screen he happened to be on.
 *
 * What does the removing:
 *   - Every referenceable column is a CHIP showing its label and the name to
 *     use. Clicking inserts that name at the cursor. Nobody has to know that
 *     "Labor Min/fixture" is `labor_minutes`.
 *   - Operator buttons, so `+ − × ÷ ( )` are also a click.
 *   - A live preview against the first row that HAS values, or the precise
 *     parse error — so a broken formula is refused while it is being written
 *     instead of showing up later as blank cells.
 *   - An example written in this sheet's own column names.
 *
 * It is input assistance only. Everything about the stored shape and the
 * evaluation comes from `@/lib/sheetColumns` and `@/lib/formula`, unchanged.
 */

import { useId, useRef } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
  IconRestore,
  IconTrash,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { explainFormula, formulaIdentifiers } from "@/lib/formula";
import {
  COLUMN_KIND_HINT,
  COLUMN_KIND_LABEL,
  ROLE_DESCRIPTION,
  ROLE_IDENTIFIER,
  SHEET_COLUMN_KINDS,
  type FormulaReference,
  type SheetColumn,
  type SheetColumnKind,
  applyColumnKind,
  columnKind,
  defaultFormulaForRole,
} from "@/lib/sheetColumns";

/** Operators a formula can use, as buttons. `×` and `÷` insert `*` and `/`. */
const OPERATORS: { label: string; insert: string; title: string }[] = [
  { label: "+", insert: " + ", title: "Add" },
  { label: "−", insert: " - ", title: "Subtract" },
  { label: "×", insert: " * ", title: "Multiply" },
  { label: "÷", insert: " / ", title: "Divide" },
  { label: "(", insert: "(", title: "Open bracket" },
  { label: ")", insert: ")", title: "Close bracket" },
];

export type ColumnEditorPreview = {
  /** Named values a formula on this sheet can use, for the live preview. */
  scope: Record<string, number>;
  /** Which row the preview is calculated from, 1-based, for the caption. */
  rowNumber: number;
  /** How to show a currency result, so the preview matches the sheet. */
  formatCurrency: (value: number) => string;
};

export function ColumnEditor({
  column,
  references,
  onChange,
  onRemove,
  preview,
  readOnly = false,
  className,
}: {
  column: SheetColumn;
  /** Every name a formula here can use — from `formulaReferences(columns)`. */
  references: FormulaReference[];
  onChange: (patch: Partial<SheetColumn>) => void;
  onRemove?: () => void;
  /** Absent when the sheet has no row with values to calculate against. */
  preview?: ColumnEditorPreview | null;
  /** The quote page shows a column's setup without letting it be changed. */
  readOnly?: boolean;
  className?: string;
}) {
  const formulaRef = useRef<HTMLInputElement>(null);
  const formulaId = useId();
  const kind = columnKind(column);
  const standardFormula = column.role ? defaultFormulaForRole(column.role) : "";
  /**
   * An example in this sheet's own names, never the column being edited — a
   * formula that refers to itself is the one suggestion guaranteed to be wrong.
   */
  const selfIdentifier = identifierOf(column, references);
  const exampleNames = references
    .filter((ref) => !ref.sheetLevel && ref.identifier !== selfIdentifier)
    .map((ref) => ref.identifier);
  const example =
    exampleNames.length >= 2
      ? `${exampleNames[0]} * ${exampleNames[1]}`
      : exampleNames.length === 1
        ? `${exampleNames[0]} * 1.1`
        : null;

  /**
   * Inserts text where the cursor is, not at the end.
   *
   * Building `(a + b) * c` by clicking is only possible if a chip lands where
   * you are, and the caret has to end up after what was inserted or every
   * second click goes to the wrong place.
   */
  const insert = (text: string) => {
    if (readOnly) return;
    const input = formulaRef.current;
    const current = column.formula ?? "";
    if (!input) {
      onChange({ formula: `${current}${text}` });
      return;
    }
    const start = input.selectionStart ?? current.length;
    const end = input.selectionEnd ?? current.length;
    const next = `${current.slice(0, start)}${text}${current.slice(end)}`;
    onChange({ formula: next });
    const caret = start + text.length;
    // After React has written the new value back into the box.
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  };

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {/* What this column is */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <p className="text-xs font-medium">
            {column.label || "Untitled column"}
          </p>
          <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
            {COLUMN_KIND_LABEL[kind]}
          </Badge>
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {column.role
            ? ROLE_DESCRIPTION[column.role]
            : "Your own column. Kept with the project and shown on the quote's detail sheet."}
        </p>
        <p className="text-[11px] text-muted-foreground">
          Other formulas can use it as{" "}
          <span className="font-mono">{selfIdentifier}</span>
          {column.role && ROLE_IDENTIFIER[column.role] !== selfIdentifier && (
            <>
              {" or "}
              <span className="font-mono">{ROLE_IDENTIFIER[column.role]}</span>
            </>
          )}
          .
        </p>
      </div>

      <Separator />

      {/* Name */}
      {!readOnly && (
        <div className="flex flex-col gap-1.5">
          <Label className="text-xs" htmlFor={`${formulaId}-name`}>
            Column name
          </Label>
          <Input
            id={`${formulaId}-name`}
            value={column.label}
            placeholder="Column name"
            className="h-8 text-xs"
            onChange={(e) => onChange({ label: e.target.value })}
          />
        </div>
      )}

      {/* Kind — one decision where there used to be two dropdowns. */}
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">Column type</Label>
        {readOnly ? (
          <p className="text-xs text-muted-foreground">
            {COLUMN_KIND_LABEL[kind]} — {COLUMN_KIND_HINT[kind]}
          </p>
        ) : (
          <Select
            value={kind}
            onValueChange={(value) =>
              onChange(applyColumnKind(column, value as SheetColumnKind))
            }
          >
            <SelectTrigger className="h-8 w-full text-xs">
              <SelectValue>
                {(value: SheetColumnKind) => COLUMN_KIND_LABEL[value]}
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              alignItemWithTrigger={false}
              className="w-(--anchor-width) min-w-fit p-1"
            >
              {SHEET_COLUMN_KINDS.map((option) => (
                <SelectItem key={option} value={option} className="text-xs">
                  <span className="flex flex-col items-start">
                    <span>{COLUMN_KIND_LABEL[option]}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {COLUMN_KIND_HINT[option]}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {/* The formula builder */}
      {kind === "formula" && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs" htmlFor={formulaId}>
              Formula
            </Label>
            {!readOnly &&
              standardFormula &&
              column.formula !== standardFormula && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 gap-1 px-1.5 text-[11px] text-primary"
                  onClick={() => onChange({ formula: standardFormula })}
                >
                  <IconRestore className="size-3" />
                  Restore standard
                </Button>
              )}
          </div>

          <Input
            id={formulaId}
            ref={formulaRef}
            value={column.formula}
            readOnly={readOnly}
            placeholder={example ? `e.g. ${example}` : "e.g. qty * 1.1"}
            className="h-8 font-mono text-xs"
            onChange={(e) => onChange({ formula: e.target.value })}
          />

          {!readOnly && (
            <>
              {/* Operators */}
              <div className="flex flex-wrap items-center gap-1">
                {OPERATORS.map((op) => (
                  <Button
                    key={op.label}
                    type="button"
                    size="sm"
                    variant="outline"
                    title={op.title}
                    aria-label={op.title}
                    className="h-7 w-8 p-0 font-mono text-xs"
                    onClick={() => insert(op.insert)}
                  >
                    {op.label}
                  </Button>
                ))}
              </div>

              {/* The columns, as chips. This is the part that removes the pain. */}
              <div className="flex flex-col gap-1">
                <p className="text-[11px] text-muted-foreground">
                  Click a column to put it in the formula:
                </p>
                <div className="flex flex-wrap gap-1">
                  {references
                    // Never offer the column being edited: a formula that
                    // references itself can never resolve.
                    .filter((ref) => ref.identifier !== selfIdentifier)
                    .map((ref) => (
                      <button
                        key={ref.key}
                        type="button"
                        // The chip shows two things (what the column is
                        // called, and the name to use); the label says what
                        // clicking it does.
                        aria-label={`Insert ${ref.identifier}`}
                        title={
                          ref.sheetLevel
                            ? `${ref.label} — always available as ${ref.identifier}`
                            : `Insert ${ref.identifier}`
                        }
                        onClick={() => insert(ref.identifier)}
                        className={cn(
                          "group flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors",
                          "hover:border-primary hover:bg-primary/10",
                          ref.sheetLevel
                            ? "border-dashed text-muted-foreground"
                            : "bg-card",
                        )}
                      >
                        <span className="truncate font-medium text-foreground">
                          {ref.label}
                        </span>
                        <span className="font-mono text-muted-foreground">
                          {ref.identifier}
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            </>
          )}

          <FormulaFeedback
            formula={column.formula}
            references={references}
            preview={preview}
          />
        </div>
      )}

      {onRemove && !readOnly && (
        <>
          <Separator />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 justify-start gap-1.5 px-1.5 text-xs text-muted-foreground hover:text-destructive"
            onClick={onRemove}
          >
            <IconTrash className="size-3.5" />
            Remove this column
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * What the formula currently works out to, or what is wrong with it.
 *
 * Shown while typing, because the alternative — saving and finding blank cells
 * later — is precisely the experience being fixed. An unknown name is called
 * out by name, since that is the mistake the chips exist to prevent and the
 * one people make when they type instead.
 */
function FormulaFeedback({
  formula,
  references,
  preview,
}: {
  formula: string;
  references: FormulaReference[];
  preview?: ColumnEditorPreview | null;
}) {
  const trimmed = (formula ?? "").trim();
  if (!trimmed) {
    return (
      <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
        <IconInfoCircle className="mt-0.5 size-3.5 shrink-0" />
        Click the columns and operators above, or type a formula. It shows what
        it works out to as you go.
      </p>
    );
  }

  /**
   * Both names a column answers to count as known.
   *
   * A seeded column is reachable by the slug of its label AND by its role
   * name — "Labor Min/fixture" is both `labor_min_fixture` and
   * `labor_minutes` — and the standard formulas that ship with the sheet are
   * written with the role names. Checking only the labels reported the
   * app's own formulas as mistakes.
   */
  const known = new Set<string>();
  for (const ref of references) {
    known.add(ref.identifier);
    if (ref.alias) known.add(ref.alias);
  }
  const unknown = formulaIdentifiers(trimmed).filter(
    (name) => !known.has(name),
  );

  if (unknown.length > 0) {
    return (
      <Feedback
        tone="error"
        text={
          <>
            {unknown.length === 1
              ? "There is no column called "
              : "No columns called "}
            <span className="font-mono">{unknown.join(", ")}</span>. Use the
            buttons above to insert a name exactly as the sheet knows it.
          </>
        }
      />
    );
  }

  // Every name exists, so anything left is the expression's own shape — and
  // `explainFormula` reports it in the engine's own words.
  const scope = preview?.scope ?? scopeOfOnes(references);
  const result = explainFormula(trimmed, scope);

  if (!result.ok) {
    return <Feedback tone="error" text={result.message} />;
  }

  if (!preview) {
    return (
      <Feedback
        tone="ok"
        text="This formula reads correctly. Enter a row of values to see what it works out to."
      />
    );
  }

  const shown = Number.isInteger(result.value)
    ? result.value.toLocaleString()
    : preview.formatCurrency(result.value);

  return (
    <Feedback
      tone="ok"
      text={
        <>
          On row {preview.rowNumber} this works out to{" "}
          <span className="font-medium text-foreground">{shown}</span>.
        </>
      }
    />
  );
}

function Feedback({
  tone,
  text,
}: {
  tone: "ok" | "error";
  text: React.ReactNode;
}) {
  return (
    <p
      data-formula-feedback={tone}
      className={cn(
        "flex items-start gap-1.5 rounded-md px-2 py-1.5 text-[11px] leading-snug",
        tone === "ok"
          ? "bg-muted text-muted-foreground"
          : "bg-destructive/10 text-destructive",
      )}
    >
      {tone === "ok" ? (
        <IconCircleCheck className="mt-0.5 size-3.5 shrink-0" />
      ) : (
        <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      )}
      <span>{text}</span>
    </p>
  );
}

/** The name this column answers to, from the reference list built for it. */
function identifierOf(
  column: SheetColumn,
  references: FormulaReference[],
): string {
  return (
    references.find((ref) => ref.key === column.key)?.identifier ??
    (column.role ? ROLE_IDENTIFIER[column.role] : column.key)
  );
}

/**
 * A scope where every name is 1.
 *
 * Only used when the sheet has no row with values yet: it lets the expression
 * be checked for shape without pretending to show a real result — the caption
 * says so rather than printing a number nobody should trust.
 */
function scopeOfOnes(references: FormulaReference[]): Record<string, number> {
  const scope: Record<string, number> = {};
  for (const ref of references) {
    scope[ref.identifier] = 1;
    if (ref.alias) scope[ref.alias] = 1;
  }
  return scope;
}
