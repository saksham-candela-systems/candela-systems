/**
 * src/components/sheet/sheet-suggest-cell.tsx
 *
 * A text cell of the Job Costing sheet that suggests as you type.
 *
 * Written by hand rather than with `@/components/ui/combobox` on purpose: the
 * combobox owns its own input, value and keyboard handling, and this cell is
 * already load-bearing for the sheet's arrow-key navigation, Tab flow, paste
 * and fill behaviour. Wrapping a combobox around it would mean re-implementing
 * all of that inside the combobox's model. So this stays a plain `Input` and
 * only intercepts keys while its list is actually open.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Input } from "@/components/ui/input";
import {
  rankFixtureSuggestions,
  suggestionSource,
  valueNumber,
  valueText,
  type FixtureSuggestion,
  type SuggestionField,
} from "@/lib/fixtureLibrary";
import {
  SuggestionEvidence,
  SuggestionSourceIcon,
} from "@/components/sheet/suggestion-evidence";
import { cn } from "@/lib/utils";

type Rect = { top: number; left: number; width: number; bottom: number };

/**
 * The headline figures a suggestion carries, as a short line.
 *
 * Every one is optional: a suggestion holds only what history could actually
 * teach, so a fixture nobody has timed shows its cost alone rather than a
 * confident "0 min". The wattage pair is worth showing because it is usually
 * the reason a line is worth accepting — it is what the energy saving and the
 * per-watt incentive are calculated from.
 */
function figuresLine(s: FixtureSuggestion): string {
  const minutes = valueNumber(s.value, "laborMinutes");
  const material = valueNumber(s.value, "materialCost");
  const before = valueNumber(s.value, "wattsBefore");
  const after = valueNumber(s.value, "wattsAfter");

  const parts: string[] = [];
  if (minutes != null) parts.push(`${minutes} min`);
  if (material != null) parts.push(`$${material}`);
  if (before != null && after != null) parts.push(`${before}→${after}W`);
  return parts.join(" · ");
}

export function SheetSuggestCell({
  value,
  onChange,
  onAccept,
  suggestions,
  field,
  placeholder,
  cellRef,
  onKeyDown,
  onPaste,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Chosen from the list — the parent decides what else to prefill. */
  onAccept: (suggestion: FixtureSuggestion) => void;
  suggestions: FixtureSuggestion[];
  /** Which side of a suggestion this cell holds. */
  field: SuggestionField;
  placeholder?: string;
  cellRef: (el: HTMLInputElement | null) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);

  const matches = open
    ? rankFixtureSuggestions(suggestions, value, { field, limit: 7 })
    : [];
  const visible = open && matches.length > 0;

  /**
   * The list is positioned against the viewport and rendered in a portal: the
   * sheet is a scroll container with a sticky header and footer, so a list
   * inside the cell would be clipped by it and painted under them.
   */
  const measure = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setRect({ top: r.top, left: r.left, width: r.width, bottom: r.bottom });
  }, []);

  useLayoutEffect(() => {
    if (visible) measure();
  }, [visible, measure]);

  // Follow the cell if anything scrolls (capture catches the sheet's own
  // scroll container, not just the window).
  useEffect(() => {
    if (!visible) return;
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [visible, measure]);

  const close = () => {
    setOpen(false);
    setHighlight(0);
  };

  const accept = (suggestion: FixtureSuggestion) => {
    onAccept(suggestion);
    close();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Alt+Down opens the list on demand, the way a spreadsheet's own
    // validation dropdown does, even when the cell already has a value.
    if (e.altKey && e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setHighlight(0);
      return;
    }

    if (visible) {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setHighlight((h) => (h + 1) % matches.length);
          return;
        case "ArrowUp":
          e.preventDefault();
          setHighlight((h) => (h - 1 + matches.length) % matches.length);
          return;
        case "Enter":
        case "Tab":
          // Enter takes the highlighted suggestion instead of moving down a
          // row; Tab takes it and then lets the sheet move on as usual.
          if (matches[highlight]) {
            if (e.key === "Enter") e.preventDefault();
            accept(matches[highlight]);
            if (e.key === "Enter") return;
          }
          break;
        case "Escape":
          e.preventDefault();
          close();
          return;
        default:
          break;
      }
    }
    // Everything else — cell navigation, Ctrl+D, Delete — belongs to the sheet.
    onKeyDown(e);
  };

  return (
    <>
      <Input
        ref={(el) => {
          inputRef.current = el;
          cellRef(el);
        }}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onKeyDown={handleKeyDown}
        onPaste={(e) => {
          close();
          onPaste(e);
        }}
        onBlur={close}
        className={className}
        autoComplete="off"
        role="combobox"
        aria-expanded={visible}
        aria-autocomplete="list"
      />
      {visible &&
        rect &&
        createPortal(
          <div
            // Above the sheet's sticky header/footer and its full-screen overlay.
            className="fixed z-[60] overflow-hidden rounded-md border bg-popover shadow-lg"
            style={{
              top: rect.bottom + 2,
              left: rect.left,
              minWidth: Math.max(rect.width, 280),
              maxWidth: 460,
            }}
          >
            <ul className="max-h-64 overflow-y-auto py-1">
              {matches.map((s, i) => (
                <li
                  key={`${s.source}:${valueText(s.value, "description")}`}
                  data-suggestion-row={s.source}
                  onMouseEnter={() => setHighlight(i)}
                  className={cn(
                    "px-2.5 py-1.5 transition-colors",
                    i === highlight ? "bg-accent" : "hover:bg-accent/60",
                  )}
                >
                  <div className="flex items-start gap-2">
                    <SuggestionSourceIcon
                      source={s.source}
                      className="mt-0.5 size-3.5"
                    />
                    <div className="min-w-0 flex-1">
                      {/* The value and its numbers accept on click. The
                       * evidence line below is NOT inside this button: it
                       * carries a link to the project the price came from,
                       * and a link inside a button is neither valid nor
                       * clickable. */}
                      <button
                        type="button"
                        // Keeps focus in the cell, so the blur handler can't
                        // close the list before the click lands.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => accept(s)}
                        className="block w-full text-left"
                        title={`Use this ${suggestionSource(s.source).label.toLowerCase()} suggestion`}
                      >
                        <span className="block truncate text-xs font-medium">
                          {field === "ledRetrofit"
                            ? valueText(s.value, "ledRetrofit")
                            : valueText(s.value, "description")}
                        </span>
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {field === "ledRetrofit"
                            ? `for ${valueText(s.value, "description")}`
                            : `→ ${valueText(s.value, "ledRetrofit")}`}
                          {figuresLine(s) && ` · ${figuresLine(s)}`}
                        </span>
                      </button>
                      {/* Where that price came from — the whole reason this
                       * list is trustworthy enough to accept. */}
                      <SuggestionEvidence suggestion={s} />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <p className="border-t bg-muted/50 px-2.5 py-1 text-[10px] text-muted-foreground">
              Enter to accept · Esc to dismiss · fills only empty cells
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}
