import { IconBolt } from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import {
  type HeaderContext,
  type HeaderField,
  type HeaderLine,
  resolveHeaderFields,
} from "@/lib/documentHeader";

/**
 * A run of header lines, painted.
 *
 * It paints whatever it is given and nothing else: no field name appears here,
 * so a row the customer renames, reorders, hides or adds needs no change in
 * this file.
 *
 * The FIRST line is the one with the special treatment (larger, with the bolt
 * icon) — by position, not by id. Keying it off an id would mean a renamed or
 * reordered row silently lost its look.
 *
 * Takes either already-resolved `lines` (how `DocumentHeader` calls it, since
 * the slot layout has already worked out which lines belong in this block) or
 * `fields` + `context` to resolve itself.
 */
export function LetterheadBlock({
  fields,
  lines,
  context,
  className,
  centered = false,
  lead = true,
}: {
  fields?: HeaderField[] | null;
  lines?: HeaderLine[];
  context?: HeaderContext;
  className?: string;
  /** Centre the first line's icon + name row, for a centred slot. */
  centered?: boolean;
  /**
   * Is this the block that opens the document?
   *
   * Only the opening block's first line gets the company-name treatment. A
   * caption block under a centred logo is a run of ordinary lines — otherwise
   * "This is not an invoice" would print as a bolt icon and a 18px heading.
   */
  lead?: boolean;
}) {
  const printed = lines ?? resolveHeaderFields(fields, context);
  return (
    <div className={cn("flex flex-col gap-0.5", className)}>
      {printed.map((line, index) =>
        lead && index === 0 ? (
          <div
            key={line.id}
            className={cn(
              "flex items-center gap-2 mb-1",
              centered && "justify-center",
            )}
          >
            <div className="flex size-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <IconBolt className="size-4" />
            </div>
            <span className="font-bold text-lg tracking-tight">
              {line.text}
            </span>
          </div>
        ) : (
          <p key={line.id} className="text-xs text-muted-foreground">
            {line.text}
          </p>
        ),
      )}
    </div>
  );
}
