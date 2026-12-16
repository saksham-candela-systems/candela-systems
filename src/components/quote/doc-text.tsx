import { ChatMarkdown } from "@/components/chat/ChatMarkdown";
import { groupTextBlocks, parseTextBlocks } from "@/lib/scopeText";
import { cn } from "@/lib/utils";

/**
 * A free-text box (Scope of Work, Terms, Internal Notes) as the document
 * shows it — bullets as a real list, typed line breaks preserved.
 *
 * The text is stored exactly as the estimator typed it, newlines included; a
 * plain `<p>` collapsed them, so a bulleted scope printed as one run-on
 * paragraph on the quote, in the Proposal Summary preview and in both PDFs.
 * The blocks come from `@/lib/scopeText`, which the PDF builder walks too —
 * never re-parse the text in a renderer.
 */
export function DocText({
  text,
  className,
  markdown = false,
}: {
  text: string | null | undefined;
  className?: string;
  /** Render each line through markdown, so `**bold**` still works. */
  markdown?: boolean;
}) {
  // Keys are assigned here rather than in the JSX: this is a read-only render
  // of one immutable string, so a block's position IS its identity.
  const groups = groupTextBlocks(parseTextBlocks(text)).map((group, i) => ({
    ...group,
    id: `${group.kind}-${i}`,
    items:
      group.kind === "bullets"
        ? group.items.map((value, j) => ({ id: `${i}-${j}`, text: value }))
        : [],
  }));
  if (groups.length === 0) return null;

  const line = (value: string) =>
    markdown ? (
      <ChatMarkdown content={value} className="text-inherit [&_p]:my-0" />
    ) : (
      value
    );

  return (
    <div
      className={cn("text-sm text-muted-foreground leading-relaxed", className)}
    >
      {groups.map((group) => {
        if (group.kind === "blank")
          // A typed blank line is a small gap, not an empty row of text.
          return <div key={group.id} className="h-2" aria-hidden="true" />;
        if (group.kind === "paragraph")
          return (
            <p key={group.id} className="[&+*]:mt-2">
              {line(group.text)}
            </p>
          );
        return (
          <ul key={group.id} className="[&+*]:mt-2 space-y-1">
            {group.items.map((item) => (
              // Flex rather than list-disc: the wrapped second line of a
              // bullet has to align under the text, not under the dot.
              <li key={item.id} className="flex gap-2">
                <span aria-hidden="true" className="shrink-0 select-none">
                  •
                </span>
                <span className="min-w-0 flex-1">{line(item.text)}</span>
              </li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}
