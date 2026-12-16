/**
 * src/components/quote/document-header.tsx
 *
 * The header of the quote and of the Proposal Summary: three slots, each an
 * ordered list of blocks, painted by one component per block kind.
 *
 * There is exactly ONE switch on block kind (`HeaderBlockView` below) and all
 * three renderers go through it — this one on screen for both documents, and
 * the jsPDF builder's own copy of the same switch. Adding a block kind later
 * touches those two switches and nothing else: no renderer knows about logos,
 * captions or slots.
 *
 * `meta` (the QUOTE / # / Date / Valid until column) is supplied by the
 * caller, because its contents legitimately differ between the two documents
 * — one is titled QUOTE and carries editable fields, the other is titled
 * PROPOSAL SUMMARY and carries the model badge. What the layout decides is
 * only WHERE it goes.
 */

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { LetterheadBlock } from "@/components/quote/letterhead-block";
import { isSvgAsset } from "@/lib/brandingAssets";
import {
  HEADER_SLOTS,
  type HeaderContext,
  type HeaderField,
  type HeaderLayout,
  type HeaderSlotName,
  type ResolvedHeaderBlock,
  resolveHeaderLayout,
} from "@/lib/documentHeader";

/** An asset the page has already loaded, ready to paint. */
export type HeaderAsset = {
  role: string;
  dataUrl: string;
  /** Intrinsic pixel size, recorded at upload. 0 means "unknown". */
  width: number;
  height: number;
  mimeType: string;
  filename: string;
};

const SLOT_ALIGN: Record<HeaderSlotName, string> = {
  left: "items-start text-left",
  center: "items-center text-center",
  right: "items-end text-right",
};

export function DocumentHeader({
  fields,
  layout,
  context,
  assets,
  meta,
  className,
}: {
  fields: HeaderField[];
  layout: HeaderLayout;
  context?: HeaderContext;
  /** Loaded assets by role. A role that isn't here simply isn't painted. */
  assets?: Record<string, HeaderAsset | null | undefined>;
  meta?: ReactNode;
  className?: string;
}) {
  const resolved = resolveHeaderLayout(layout, fields, context, {
    // An asset block whose image isn't configured (or failed to load) is
    // dropped here, so the slot collapses instead of leaving a hole.
    hasAsset: (role) => Boolean(assets?.[role]),
  });
  /**
   * The block that opens the document — the only one whose first line is
   * painted as the company name. With the default binding that is the left
   * catch-all, i.e. exactly today; a caption under a centred logo is never
   * mistaken for a letterhead heading.
   */
  const leadKey = leadBlockKey(resolved);

  return (
    <div className={cn("flex items-start justify-between gap-6", className)}>
      {HEADER_SLOTS.map((slot) => {
        const blocks = resolved[slot];
        // An empty slot renders nothing at all — with the default binding the
        // centre is empty and this is exactly today's two-column header.
        if (blocks.length === 0) return null;
        return (
          <div
            key={slot}
            data-header-slot={slot}
            className={cn(
              "flex flex-col gap-2 min-w-0",
              SLOT_ALIGN[slot],
              // The middle column is the one that should absorb spare width;
              // the outer two stay their natural size, as they do today.
              slot === "center" ? "flex-1" : "shrink-0",
            )}
          >
            {blocks.map((block) => (
              <HeaderBlockView
                key={block.key}
                block={block}
                slot={slot}
                assets={assets}
                meta={meta}
                lead={block.key === leadKey}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** Which resolved block opens the document, in reading order. */
export function leadBlockKey(
  resolved: ReturnType<typeof resolveHeaderLayout>,
): string | null {
  for (const slot of HEADER_SLOTS) {
    const first = resolved[slot].find((block) => block.kind === "lines");
    if (first) return first.key;
  }
  return null;
}

/** The one place that decides how a block kind is painted. */
function HeaderBlockView({
  block,
  slot,
  assets,
  meta,
  lead,
}: {
  block: ResolvedHeaderBlock;
  slot: HeaderSlotName;
  assets?: Record<string, HeaderAsset | null | undefined>;
  meta?: ReactNode;
  lead: boolean;
}) {
  switch (block.kind) {
    case "lines":
      return (
        <LetterheadBlock
          lines={block.lines}
          className={SLOT_ALIGN[slot]}
          centered={slot === "center"}
          lead={lead}
        />
      );
    case "asset": {
      const asset = assets?.[block.role];
      if (!asset) return null;
      return <HeaderAssetImage asset={asset} />;
    }
    case "meta":
      return <>{meta}</>;
  }
}

/**
 * The image, at its own aspect ratio.
 *
 * A max width and height with `h-auto`/`w-auto` rather than fixed dimensions:
 * the intrinsic size is known, so the browser needs no help, and a nearly
 * square mark (the customer's is 268 × 200) must never be stretched into a
 * letterbox. The caps mirror the PDF's 40 × 30 mm box, so the two media agree
 * about how prominent the logo is.
 */
function HeaderAssetImage({ asset }: { asset: HeaderAsset }) {
  return (
    <img
      src={asset.dataUrl}
      alt=""
      data-header-asset={asset.role}
      data-asset-svg={isSvgAsset(asset.mimeType) ? "true" : undefined}
      width={asset.width || undefined}
      height={asset.height || undefined}
      className="h-auto max-h-28 w-auto max-w-40 object-contain"
    />
  );
}
