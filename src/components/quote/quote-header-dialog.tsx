/**
 * src/components/quote/quote-header-dialog.tsx
 *
 * "Header lines" for ONE quote — the same `HeaderFieldsEditor` that Settings
 * uses, wrapped in the two things a single quote needs on top of it: a clear
 * statement of whether it is following the workspace default or carrying its
 * own header, and a way back to the default.
 *
 * Why a quote can differ at all: "whoever's sending the quote should probably
 * put their email down". Changing the workspace for one proposal is the wrong
 * shape, so a quote may hold its own copy of the list — and abandoning it is
 * one click, because a quote that has silently stopped tracking the workspace
 * is how headers drift apart again.
 */

import { IconBuilding, IconInfoCircle, IconRestore } from "@tabler/icons-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HeaderFieldsEditor } from "@/components/quote/header-fields-editor";
import {
  type HeaderContext,
  type HeaderField,
  describeHeaderFields,
} from "@/lib/documentHeader";

export function QuoteHeaderDialog({
  open,
  onOpenChange,
  fields,
  onChange,
  context,
  /** False = this quote is still following the workspace default. */
  customized,
  onUseWorkspaceDefault,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fields: HeaderField[];
  onChange: (fields: HeaderField[]) => void;
  context: HeaderContext;
  customized: boolean;
  onUseWorkspaceDefault: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* `sm:max-w-4xl`, not `max-w-4xl`: DialogContent's base class already
          carries `sm:max-w-sm`, and an unprefixed max-width does not override
          a `sm:`-prefixed one — tailwind-merge keeps both and the `sm:` rule
          wins on every viewport ≥640px. `max-h`/`overflow-y-auto` keep a long
          list scrolling inside the dialog instead of the page behind it. */}
      <DialogContent className="sm:max-w-4xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Header lines on this quote</DialogTitle>
          <DialogDescription>
            The block in the top-left of this quote, its one-page summary and
            both PDFs. Changes are saved with the rest of the quote.
          </DialogDescription>
        </DialogHeader>

        <HeaderFieldsEditor
          fields={fields}
          onChange={onChange}
          context={context}
          previewTitle="This quote's header"
          statusSlot={
            <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
              {customized ? (
                <>
                  <Badge variant="default" className="text-[10px] h-5 px-1.5">
                    Customized for this quote
                  </Badge>
                  <span className="text-[11px] text-muted-foreground">
                    {describeHeaderFields(fields)} — other quotes are not
                    affected.
                  </span>
                </>
              ) : (
                <>
                  <Badge variant="outline" className="text-[10px] h-5 px-1.5">
                    Using workspace default
                  </Badge>
                  <span className="text-[11px] text-muted-foreground">
                    Editing a line below makes this quote's own copy. Changes in
                    Settings keep reaching it until then.
                  </span>
                </>
              )}
            </div>
          }
          actionsSlot={
            customized ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5 text-xs text-muted-foreground"
                onClick={onUseWorkspaceDefault}
              >
                <IconRestore className="size-3.5" />
                Use workspace default
              </Button>
            ) : null
          }
        />

        <div className="flex items-start gap-1.5 border-t pt-3">
          <IconInfoCircle className="size-3.5 text-muted-foreground mt-0.5 shrink-0" />
          <p className="text-[11px] text-muted-foreground leading-snug">
            <span className="inline-flex items-center gap-1 text-foreground">
              <IconBuilding className="size-3" />
              Settings → Company Identity
            </span>{" "}
            sets the default every quote starts from. "Reset to default" here
            restores the standard block on this quote only.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
