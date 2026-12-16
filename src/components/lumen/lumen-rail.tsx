/**
 * Lumen's frame on the Quote and New/Edit Project screens: the rail that
 * holds the panel, the rule pages use to reserve room for it, and the
 * button that opens it. One file, so the screens can't drift apart.
 *
 * Layout rule
 *   - `xl` and up (≥1280px): a right rail flush to the viewport edge,
 *     directly below the 48px app header. 400px → 460px (≥1536) → 520px
 *     (≥1920).
 *   - below `xl`: a drawer filling the screen below the app header.
 *
 * Pages reserve the rail with `LUMEN_RAIL_OFFSET` on their outermost
 * element. Both pages sit inside the app's `<main>`, which pads 24px at `sm`
 * and up, so the offset is the rail width minus that padding: the page's
 * right edge then lands exactly on the rail's left edge.
 */
import { IconMessageCircle } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Literal class strings (Tailwind must see them whole). */
export const LUMEN_RAIL_WIDTH =
  "xl:w-[400px] 2xl:w-[460px] min-[1920px]:w-[520px]";
export const LUMEN_RAIL_OFFSET =
  "xl:mr-[376px] 2xl:mr-[436px] min-[1920px]:mr-[496px]";

export function LumenRail({
  children,
  elevated = false,
}: {
  children: ReactNode;
  /** Lift above a full-screen overlay (the project sheet, z-50). */
  elevated?: boolean;
}) {
  return (
    <div
      data-testid="lumen-rail"
      className={cn(
        "fixed print:hidden flex flex-col min-h-0 overflow-hidden",
        "inset-x-0 top-12 bottom-0",
        "xl:left-auto xl:right-0",
        LUMEN_RAIL_WIDTH,
        // The panel's own min-height would push the composer off a short
        // screen; inside the rail the transcript is what gives.
        "[&_[data-testid=lumen-chat]]:min-h-0",
        elevated ? "z-[60]" : "z-40",
      )}
    >
      {children}
    </div>
  );
}

export function LumenLauncher({
  onClick,
  label = "Ask Lumen AI",
  tooltip = "Ask Lumen AI",
  count = 0,
  elevated = false,
}: {
  onClick: () => void;
  label?: string;
  tooltip?: string;
  /** Items waiting in the chat (e.g. staged changes). */
  count?: number;
  elevated?: boolean;
}) {
  return (
    <div
      className={cn(
        "fixed bottom-4 right-4 sm:bottom-6 sm:right-6 print:hidden",
        elevated ? "z-[60]" : "z-40",
      )}
    >
      <div className="group relative">
        <div className="absolute -inset-1.5 rounded-full bg-primary/25 animate-ping pointer-events-none" />
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          className="relative size-12 sm:size-14 rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 transition-colors flex items-center justify-center"
        >
          <IconMessageCircle className="size-6" />
        </button>
        {count > 0 && (
          <span className="pointer-events-none absolute -top-1 -right-1 flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white shadow ring-2 ring-background">
            {count}
          </span>
        )}
        <span className="pointer-events-none absolute bottom-full right-0 mb-2 hidden whitespace-nowrap rounded-md bg-foreground px-2.5 py-1 text-xs font-medium text-background opacity-0 group-hover:opacity-100 transition-opacity duration-150 sm:block">
          {tooltip}
        </span>
      </div>
    </div>
  );
}

/** For full-screen overlays that should stop at the rail on desktop. */
export const LUMEN_RAIL_RIGHT_INSET =
  "xl:right-[400px] 2xl:right-[460px] min-[1920px]:right-[520px]";
