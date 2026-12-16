/**
 * src/components/sheet/suggestion-evidence.tsx
 *
 * Where a suggested value came from, said in one line.
 *
 * "I'm not quite sure where it's coming from… eventually I'm hoping a note
 * comes up and says, hey, I pulled this from the ASA project." So a suggestion
 * names the job it was learned from, links to it, and says how many projects
 * stand behind it — and a generic library default says plainly that it is one,
 * because the difference between the company's own pricing and a starting
 * point has to be readable at a glance rather than inferred from wording.
 *
 * It renders whatever the registry in `@/lib/fixtureLibrary` declares about a
 * source, so a new source (a supplier price list, a scanned quote, a model's
 * answer) needs an entry and a producer — not a change here.
 */

import { IconHistory, IconSparkles } from "@tabler/icons-react";
import { cn } from "@/lib/utils";
import {
  type EvidenceItem,
  type SuggestedValue,
  suggestionSource,
} from "@/lib/fixtureLibrary";

const ICONS = {
  history: IconHistory,
  sparkles: IconSparkles,
} as const;

/** Short, unambiguous, and no year for something from this year. */
function shortDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** The icon and colour for a source — used by the list row as well. */
export function SuggestionSourceIcon({
  source,
  className,
}: {
  source: SuggestedValue<unknown>["source"];
  className?: string;
}) {
  const meta = suggestionSource(source);
  const Icon = ICONS[meta.icon];
  return (
    <Icon
      aria-hidden
      data-suggestion-source={meta.id}
      className={cn(
        "shrink-0",
        meta.tone === "own" ? "text-primary" : "text-muted-foreground",
        className,
      )}
    />
  );
}

export function SuggestionEvidence({
  suggestion,
  className,
}: {
  suggestion: SuggestedValue<unknown>;
  className?: string;
}) {
  const meta = suggestionSource(suggestion.source);
  const items = suggestion.evidence;

  return (
    <span
      data-suggestion-evidence={meta.id}
      className={cn(
        "block truncate text-[11px]",
        meta.tone === "own"
          ? "text-muted-foreground"
          : "text-muted-foreground/80",
        className,
      )}
    >
      {items.length === 0 ? (
        // No facts to show: the source label IS the explanation, which is
        // what a library default should say about itself.
        <span className={meta.tone === "generic" ? "italic" : undefined}>
          {meta.fallbackNote}
        </span>
      ) : (
        items.map((item, index) => (
          <span key={`${item.label}:${item.detail}`}>
            {index > 0 && <span aria-hidden> · </span>}
            <EvidenceFact item={item} />
          </span>
        ))
      )}
    </span>
  );
}

/**
 * One fact. A project becomes a link, because "name a project" is only half
 * of the ask — the estimator has to be able to open it and read the line.
 *
 * `stopPropagation` is what keeps that link usable inside a suggestion list:
 * the row's click accepts the suggestion, and following the link must not.
 * It opens in a new tab so the half-built sheet behind it is not lost.
 */
function EvidenceFact({ item }: { item: EvidenceItem }) {
  const date = item.occurredAt ? shortDate(item.occurredAt) : null;
  const text = date ? `${item.detail}, ${date}` : item.detail;

  // An empty label is allowed: some facts read as themselves ("$44–$52
  // across 3 projects") and a lead-in would only pad them.
  const lead = item.label.trim() ? (
    <span className="text-muted-foreground/70">{item.label} </span>
  ) : null;

  if (item.projectId == null) {
    return (
      <span>
        {lead}
        {text}
      </span>
    );
  }

  return (
    <span>
      {lead}
      <a
        href={`/quote/${item.projectId}`}
        target="_blank"
        rel="noreferrer"
        data-evidence-project={item.projectId}
        title={`Open ${item.detail}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        className="font-medium text-foreground underline decoration-dotted underline-offset-2 hover:text-primary"
      >
        {text}
      </a>
    </span>
  );
}
