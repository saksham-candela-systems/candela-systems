/**
 * src/components/quote/header-fields-editor.tsx
 *
 * The editor for the block in the top-left of the quote — one list of lines
 * the customer reorders, renames, edits, hides, deletes and adds to.
 *
 * Built ONCE and used in both places it is needed: Settings → Company
 * Identity (editing the workspace default) and a quote's own edit mode
 * (editing that quote's override). Two editors would drift, and the whole
 * point of this change is that changing a line is no longer a code change.
 *
 * It is a controlled component: it owns no state and writes nothing. The
 * caller holds the draft list and decides when it is saved, which is what lets
 * Settings save it with the rest of the form and the quote save it with the
 * rest of edit mode.
 *
 * The preview beside the list is the real `LetterheadBlock`, resolved against
 * the same context the document uses — so what is shown here is literally
 * what prints.
 */

import type { ReactNode } from "react";
import {
  IconArrowDown,
  IconArrowUp,
  IconBracketsContain,
  IconEye,
  IconEyeOff,
  IconInfoCircle,
  IconPlus,
  IconRestore,
  IconTrash,
} from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { LetterheadBlock } from "@/components/quote/letterhead-block";
import {
  HEADER_TOKENS,
  MAX_HEADER_FIELDS,
  type HeaderContext,
  type HeaderField,
  defaultHeaderFields,
  moveHeaderField,
  newHeaderFieldId,
  resolveHeaderFields,
} from "@/lib/documentHeader";

export function HeaderFieldsEditor({
  fields,
  onChange,
  context,
  /** Shown above the list — e.g. the quote's "Customized for this quote" state. */
  statusSlot,
  /** Extra buttons beside "Add line" — e.g. "Use workspace default". */
  actionsSlot,
  previewTitle = "Preview",
  disabled = false,
  className,
}: {
  fields: HeaderField[];
  onChange: (fields: HeaderField[]) => void;
  context?: HeaderContext;
  statusSlot?: ReactNode;
  actionsSlot?: ReactNode;
  previewTitle?: string;
  disabled?: boolean;
  className?: string;
}) {
  const atCap = fields.length >= MAX_HEADER_FIELDS;
  const printed = resolveHeaderFields(fields, context);

  const update = (id: string, patch: Partial<HeaderField>) =>
    onChange(
      fields.map((field) => (field.id === id ? { ...field, ...patch } : field)),
    );

  const addLine = (kind: HeaderField["kind"], value = "") => {
    if (atCap) return;
    onChange([
      ...fields,
      {
        id: newHeaderFieldId(),
        label: kind === "token" ? "New value" : "New line",
        value,
        visible: true,
        kind,
      },
    ]);
  };

  return (
    /**
     * `@container/header-editor` — this editor is deliberately shared between
     * two hosts of very different widths (the wide Settings card and the quote
     * dialog), so every breakpoint below measures THIS box, never the window.
     * A `lg:` here would split into two columns inside a narrow dialog just
     * because the screen behind it happens to be wide.
     */
    <div
      className={cn("@container/header-editor flex flex-col gap-4", className)}
    >
      {statusSlot}

      <div className="grid grid-cols-1 @2xl/header-editor:grid-cols-[minmax(0,1fr)_260px] gap-6 items-start">
        {/* ── The list ──────────────────────────────────────────────────── */}
        <div className="flex flex-col gap-2 min-w-0">
          {fields.length === 0 ? (
            <Empty className="border rounded-md py-8">
              <EmptyHeader>
                <EmptyTitle className="text-sm">No header lines</EmptyTitle>
                <EmptyDescription className="text-xs">
                  The top-left of the document will be blank. Add a line to
                  start.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            fields.map((field, index) => (
              <HeaderFieldRow
                key={field.id}
                field={field}
                index={index}
                total={fields.length}
                context={context}
                disabled={disabled}
                onUpdate={(patch) => update(field.id, patch)}
                onMove={(direction) =>
                  onChange(moveHeaderField(fields, index, direction))
                }
                onRemove={() =>
                  onChange(fields.filter((row) => row.id !== field.id))
                }
              />
            ))
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    disabled={disabled || atCap}
                  >
                    <IconPlus className="size-3.5" />
                    Add line
                  </Button>
                }
              />
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuItem
                  className="gap-2 text-xs"
                  onClick={() => addLine("text")}
                >
                  <IconPlus className="size-3.5 text-muted-foreground" />
                  Text line
                  <span className="ml-auto text-[10px] text-muted-foreground">
                    Typed once
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {/* The label has to live inside a Group — Base UI's
                    GroupLabel throws when it has no group to name. */}
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-[10px] uppercase tracking-widest text-muted-foreground">
                    Value from the quote
                  </DropdownMenuLabel>
                  {HEADER_TOKENS.map((token) => (
                    <DropdownMenuItem
                      key={token.token}
                      className="gap-2 text-xs"
                      onClick={() => addLine("token", token.template)}
                    >
                      <IconBracketsContain className="size-3.5 text-muted-foreground" />
                      {token.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 gap-1.5 text-xs text-muted-foreground"
              disabled={disabled}
              onClick={() => onChange(defaultHeaderFields())}
            >
              <IconRestore className="size-3.5" />
              Reset to default
            </Button>

            {actionsSlot}

            <span className="ml-auto text-[11px] text-muted-foreground">
              {fields.length} of {MAX_HEADER_FIELDS} lines
            </span>
          </div>

          <div className="flex items-start gap-1.5">
            <IconInfoCircle className="size-3.5 text-muted-foreground mt-0.5 shrink-0" />
            <p className="text-[11px] text-muted-foreground leading-snug">
              A line with no value is not printed and leaves no gap, so hiding
              and deleting read the same on the document. Labels name the line
              here only — they are never printed.
            </p>
          </div>
        </div>

        {/* ── Live preview ──────────────────────────────────────────────── */}
        <div className="flex flex-col gap-2 w-full">
          <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            {previewTitle}
          </span>
          <div className="rounded-md border bg-card p-4">
            {printed.length === 0 ? (
              <p className="text-xs text-muted-foreground italic">
                Nothing will be printed.
              </p>
            ) : (
              <LetterheadBlock fields={fields} context={context} />
            )}
          </div>
          <p className="text-[11px] text-muted-foreground leading-snug">
            Exactly what the quote, the one-page summary and both PDFs print.
            The first line is the large one.
          </p>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// One row
// ─────────────────────────────────────────────────────────────────────────────

function HeaderFieldRow({
  field,
  index,
  total,
  context,
  disabled,
  onUpdate,
  onMove,
  onRemove,
}: {
  field: HeaderField;
  index: number;
  total: number;
  context?: HeaderContext;
  disabled: boolean;
  onUpdate: (patch: Partial<HeaderField>) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  /** What this one row resolves to right now — blank means it won't print. */
  const [resolved] = resolveHeaderFields(
    [{ ...field, visible: true }],
    context,
  );

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md border bg-card p-2 transition-colors",
        !field.visible && "bg-muted/50",
      )}
    >
      {/* Reorder — side by side, so a row is one line tall whatever the
          width. Stacked, these doubled the height of every row. */}
      <div className="flex items-center gap-0.5 shrink-0">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={`Move ${field.label || "line"} up`}
          disabled={disabled || index === 0}
          onClick={() => onMove(-1)}
        >
          <IconArrowUp className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={`Move ${field.label || "line"} down`}
          disabled={disabled || index === total - 1}
          onClick={() => onMove(1)}
        >
          <IconArrowDown className="size-3.5" />
        </Button>
      </div>

      {/* Label + value. Container variants of the SAME container as the
          split above: a row must never be laid out by screen width. Below
          `@md` the two boxes stack rather than being crushed side by side. */}
      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
        <div className="flex flex-col @md/header-editor:flex-row gap-1.5">
          <Input
            className="h-8 text-xs w-full min-w-0 @md/header-editor:w-40 @md/header-editor:shrink-0"
            aria-label="Line name"
            placeholder="Line name"
            value={field.label}
            disabled={disabled}
            onChange={(e) => onUpdate({ label: e.target.value })}
          />
          <div className="flex-1 flex items-center gap-1.5 min-w-0">
            <Input
              className="h-8 text-xs flex-1 min-w-0"
              aria-label={`${field.label || "Line"} value`}
              placeholder={
                field.kind === "token"
                  ? "{{estimator.email}}"
                  : "What this line prints"
              }
              value={field.value}
              disabled={disabled}
              onChange={(e) => onUpdate({ value: e.target.value })}
            />
            {field.kind === "token" && (
              <TokenPicker
                disabled={disabled}
                onPick={(template) => onUpdate({ value: template })}
              />
            )}
          </div>
        </div>

        {/* Token rows say what they currently resolve to, because the value
            box shows the template rather than the text that prints. */}
        {field.kind === "token" && (
          <p className="text-[11px] text-muted-foreground truncate">
            {resolved?.text ? (
              <>
                Prints as{" "}
                <span className="text-foreground">{resolved.text}</span>
              </>
            ) : (
              "Nothing to print for this quote — the line is skipped."
            )}
          </p>
        )}
      </div>

      {/* Kind, hide, delete */}
      {/* `shrink-0` + `whitespace-nowrap`: at the narrow size these must stay
          on the row's one line and must not be pushed outside the box. */}
      <div className="flex items-center gap-1 shrink-0">
        {field.kind === "token" && (
          <Badge
            variant="secondary"
            className="text-[10px] h-5 px-1.5 whitespace-nowrap"
          >
            From quote
          </Badge>
        )}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={field.visible ? "Hide line" : "Show line"}
          title={field.visible ? "Hide this line" : "Show this line"}
          disabled={disabled}
          onClick={() => onUpdate({ visible: !field.visible })}
        >
          {field.visible ? (
            <IconEye className="size-3.5" />
          ) : (
            <IconEyeOff className="size-3.5 text-muted-foreground" />
          )}
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7 text-muted-foreground hover:text-destructive"
          aria-label={`Delete ${field.label || "line"}`}
          title="Delete this line"
          disabled={disabled}
          onClick={onRemove}
        >
          <IconTrash className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

function TokenPicker({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (template: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8 shrink-0"
            aria-label="Choose a value from the quote"
            title="Choose a value from the quote"
            disabled={disabled}
          >
            <IconBracketsContain className="size-3.5" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-[10px] uppercase tracking-widest text-muted-foreground">
            Value from the quote
          </DropdownMenuLabel>
          {HEADER_TOKENS.map((token) => (
            <DropdownMenuItem
              key={token.token}
              className="flex-col items-start gap-0.5 text-xs"
              onClick={() => onPick(token.template)}
            >
              <span>{token.label}</span>
              <span className="text-[10px] text-muted-foreground">
                {token.hint}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
