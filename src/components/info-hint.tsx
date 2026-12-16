/**
 * src/components/info-hint.tsx
 *
 * A small "ⓘ" next to a heading or field label that explains, in plain
 * English, what the term means and how the number behind it is worked out.
 *
 * Why a component rather than a `title` attribute: the native browser tooltip
 * takes a second to appear, can't be styled, wraps badly for anything longer
 * than a few words, and is invisible to keyboard users. This uses the app's
 * Tooltip primitive, so it opens immediately on hover AND on keyboard focus.
 *
 * Two details that matter:
 *  - `TooltipTrigger` (Base UI) renders its own `<button>` and does NOT support
 *    `asChild`, so the icon goes *inside* it and never in a nested button.
 *  - `print:hidden` keeps the icons out of a printed/PDF'd quote — they're a
 *    screen-only aid, not part of the document.
 */

import { IconInfoCircle } from "@tabler/icons-react";
import type { ReactNode } from "react";

import { Label } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function InfoHint({
  text,
  label,
  side = "top",
  className,
  iconClassName,
}: {
  /** What the term means / how it is calculated. */
  text: ReactNode;
  /** The title this explains — used for the screen-reader name. */
  label?: string;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
  iconClassName?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        aria-label={label ? `What does "${label}" mean?` : "More information"}
        className={cn(
          "inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full align-middle text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 print:hidden",
          className,
        )}
      >
        <IconInfoCircle className={cn("size-3.5", iconClassName)} />
      </TooltipTrigger>
      <TooltipContent
        side={side}
        // `pre-line` so an explanation can put its formula on its own line.
        className="max-w-[280px] whitespace-pre-line text-left leading-relaxed"
      >
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * A form label with its explanation attached.
 *
 * The hint sits *beside* the `<label>` rather than inside it: a button nested
 * in a label would also toggle/focus the field it labels when clicked.
 */
export function LabelWithHint({
  htmlFor,
  hint,
  hintLabel,
  children,
  className,
  hintSide = "top",
}: {
  htmlFor?: string;
  hint?: ReactNode;
  /** Screen-reader name for the hint, when the label isn't plain text. */
  hintLabel?: string;
  children: ReactNode;
  className?: string;
  hintSide?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <Label htmlFor={htmlFor}>{children}</Label>
      {hint ? (
        <InfoHint
          text={hint}
          label={
            hintLabel ?? (typeof children === "string" ? children : undefined)
          }
          side={hintSide}
        />
      ) : null}
    </div>
  );
}
